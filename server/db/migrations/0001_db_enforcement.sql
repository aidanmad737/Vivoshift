-- 0001_db_enforcement: enforce the core scheduling rules in Postgres itself, not only in the API.
--
-- Session flags (set with set_config(name, 'on', true) inside a transaction; they reset at commit):
--   vivoshift.override_conflicts  a manager chose "Schedule Anyway": allow a shift during approved time off
--   vivoshift.restore             data restore/import: skip the swap state machine (rows are historical)
--   vivoshift.now                 (seed only) a simulated "current time" for the past-shift check
--
-- Custom SQLSTATEs raised here (mapped to HTTP responses in server/app.ts):
--   23P01  exclusion violation -> shifts_no_overlap (overlapping shift for the same person)
--   VSTOF  shift during approved time off without the override flag
--   VSPST  swap request for a shift that has already ended
--   VSSWP  invalid swap request (bad state change, wrong owner, deleting a decided request, ...)

CREATE EXTENSION IF NOT EXISTS btree_gist;
--> statement-breakpoint

-- The end of a shift is never stored: end = start + duration (rounded to the minute, matching the app).
-- Adding a minutes-only interval to a timestamptz does not depend on the session time zone, so the
-- function is genuinely immutable and can be used in an index / exclusion constraint.
CREATE OR REPLACE FUNCTION shift_period(p_start timestamptz, p_hours numeric)
RETURNS tstzrange
LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT tstzrange(p_start, p_start + make_interval(mins => round(p_hours * 60)::int), '[)') $$;
--> statement-breakpoint

-- Rule 1 (hard block): no two shifts of the same person may overlap. '[)' ranges, so back-to-back is fine.
ALTER TABLE "shifts" DROP CONSTRAINT IF EXISTS "shifts_no_overlap";
--> statement-breakpoint
ALTER TABLE "shifts" ADD CONSTRAINT "shifts_no_overlap"
  EXCLUDE USING gist ("person_id" WITH =, shift_period("start_time", "duration_hours") WITH &&);
--> statement-breakpoint

-- Rule 2 (soft block): a shift may not overlap the person's APPROVED time off unless the transaction
-- carries the manager override flag. Changes made by another trigger (swap approval) are not re-checked,
-- matching the app, where swap approval only re-checks rule 1.
CREATE OR REPLACE FUNCTION enforce_shift_time_off() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  hit record;
BEGIN
  IF coalesce(current_setting('vivoshift.override_conflicts', true), '') = 'on' THEN
    RETURN NEW;
  END IF;
  IF pg_trigger_depth() > 1 THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE'
     AND NEW.person_id = OLD.person_id
     AND NEW.start_time = OLD.start_time
     AND NEW.duration_hours = OLD.duration_hours THEN
    RETURN NEW; -- only description / role / tasks changed
  END IF;
  SELECT p.name, t.start_time, t.end_time INTO hit
    FROM time_off_requests t
    JOIN people p ON p.id = t.person_id
   WHERE t.person_id = NEW.person_id
     AND t.status = 'approved'
     AND tstzrange(t.start_time, t.end_time, '[)') && shift_period(NEW.start_time, NEW.duration_hours)
   LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION USING
      ERRCODE = 'VSTOF',
      MESSAGE = format('%s has approved time off during this shift.', hit.name),
      HINT = 'A manager can override: set vivoshift.override_conflicts = on for the transaction.';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "shifts_time_off_guard" ON "shifts";
--> statement-breakpoint
CREATE TRIGGER "shifts_time_off_guard"
  BEFORE INSERT OR UPDATE ON "shifts"
  FOR EACH ROW EXECUTE FUNCTION enforce_shift_time_off();
--> statement-breakpoint

-- Swap requests: a status machine. The ONLY way a swap moves a shift is the manager's approval.
--   INSERT:  status must be 'employee_pending' (waiting on coworker) or 'pending' (waiting on manager);
--            the requester must own the shift; the shift must not have ended; target must differ.
--   UPDATE:  employee_pending -> pending        (coworker accepts)
--            pending          -> approved       (manager approves: THIS trigger reassigns the shift)
--            pending          -> denied         (manager denies: shift untouched)
--            anything else is refused; shift/requester/target never change.
CREATE OR REPLACE FUNCTION enforce_swap_request() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  s record;
BEGIN
  IF coalesce(current_setting('vivoshift.restore', true), '') = 'on' THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status NOT IN ('employee_pending', 'pending') THEN
      RAISE EXCEPTION USING ERRCODE = 'VSSWP',
        MESSAGE = format('A new swap request must start as employee_pending or pending, not %s.', NEW.status);
    END IF;
    IF NEW.from_person_id = NEW.to_person_id THEN
      RAISE EXCEPTION USING ERRCODE = 'VSSWP', MESSAGE = 'A shift cannot be swapped to the same person.';
    END IF;
    SELECT * INTO s FROM shifts WHERE id = NEW.shift_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'VSSWP', MESSAGE = 'Shift not found.';
    END IF;
    IF s.person_id <> NEW.from_person_id THEN
      RAISE EXCEPTION USING ERRCODE = 'VSSWP', MESSAGE = 'Only the person who owns the shift can offer it for a swap.';
    END IF;
    IF upper(shift_period(s.start_time, s.duration_hours))
       <= coalesce(nullif(current_setting('vivoshift.now', true), '')::timestamptz, now()) THEN
      RAISE EXCEPTION USING ERRCODE = 'VSPST', MESSAGE = 'This shift has already ended.';
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE
  IF NEW.shift_id <> OLD.shift_id OR NEW.from_person_id <> OLD.from_person_id OR NEW.to_person_id <> OLD.to_person_id THEN
    RAISE EXCEPTION USING ERRCODE = 'VSSWP', MESSAGE = 'A swap request''s shift and people cannot be changed.';
  END IF;
  IF NEW.status = OLD.status THEN
    RETURN NEW; -- e.g. manager_message / updated_at
  END IF;
  IF NOT ((OLD.status = 'employee_pending' AND NEW.status = 'pending')
       OR (OLD.status = 'pending' AND NEW.status IN ('approved', 'denied'))) THEN
    RAISE EXCEPTION USING ERRCODE = 'VSSWP',
      MESSAGE = format('Invalid swap status change: %s -> %s.', OLD.status, NEW.status);
  END IF;
  IF NEW.status = 'approved' THEN
    UPDATE shifts SET person_id = NEW.to_person_id, updated_at = now()
     WHERE id = NEW.shift_id AND person_id = NEW.from_person_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'VSSWP', MESSAGE = 'The shift no longer belongs to the requester.';
    END IF;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "swap_requests_state_machine" ON "swap_requests";
--> statement-breakpoint
CREATE TRIGGER "swap_requests_state_machine"
  BEFORE INSERT OR UPDATE ON "swap_requests"
  FOR EACH ROW EXECUTE FUNCTION enforce_swap_request();
--> statement-breakpoint

-- Cancelling = deleting. Only still-pending requests may be deleted directly. Deletes cascaded from a
-- deleted shift or person (foreign-key actions run as triggers, so depth > 1) are still allowed.
CREATE OR REPLACE FUNCTION guard_swap_delete() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF coalesce(current_setting('vivoshift.restore', true), '') = 'on' THEN
    RETURN OLD;
  END IF;
  IF pg_trigger_depth() > 1 THEN
    RETURN OLD;
  END IF;
  IF OLD.status IN ('approved', 'denied') THEN
    RAISE EXCEPTION USING ERRCODE = 'VSSWP',
      MESSAGE = format('A swap request that was %s cannot be cancelled or deleted.', OLD.status);
  END IF;
  RETURN OLD;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "swap_requests_delete_guard" ON "swap_requests";
--> statement-breakpoint
CREATE TRIGGER "swap_requests_delete_guard"
  BEFORE DELETE ON "swap_requests"
  FOR EACH ROW EXECUTE FUNCTION guard_swap_delete();
