import type { CSSProperties, HTMLAttributes, MouseEvent, ReactNode, Ref } from 'react';
import { useDraggable } from '@dnd-kit/core';
import { Check, Copy } from 'lucide-react';
import type { Shift } from '../../../shared/types';
import { useSchedule } from '../ScheduleContext';
import { shiftBlockStyle } from '../../lib/colors';
import { useShiftMenu } from './ShiftContextMenu';
import { clicksSuppressed, useLongPress } from './useLongPress';
import { MERGED_STYLE } from './DragPreview';
import type { DragData } from './ScheduleDnd';

export interface ShiftBlockProps {
  /** One shift, or several for a merged block (identical start and end). */
  shifts: Shift[];
  /** Enables drag & drop (needs a surrounding ScheduleDnd). Unique per view. */
  dragId?: string;
  className?: string;
  /** Positioning (top/left/height...) merged over the color style. */
  style?: CSSProperties;
  /** Overnight continuation piece shown dimmed (Day Detail: 0.8). */
  dimmed?: boolean;
  title?: string;
  children: ReactNode;
}

/**
 * A clickable shift block with the spec interactions: click -> Edit (merged -> Select Shift),
 * select mode toggling (red highlight + checkbox), hover copy icon, right-click / long-press menu,
 * and optional drag.
 */
export function ShiftBlock(props: ShiftBlockProps) {
  return props.dragId ? <DraggableShiftBlock {...props} dragId={props.dragId} /> : <ShiftBlockInner {...props} />;
}

function DraggableShiftBlock(props: ShiftBlockProps & { dragId: string }) {
  const ctx = useSchedule();
  const data: DragData = { shifts: props.shifts };
  const { setNodeRef, listeners, attributes, isDragging } = useDraggable({ id: props.dragId, data, disabled: ctx.selectMode });
  return <ShiftBlockInner {...props} nodeRef={setNodeRef} dragProps={{ ...attributes, ...listeners }} isDragging={isDragging} draggable />;
}

function ShiftBlockInner({
  shifts,
  className,
  style,
  dimmed,
  title,
  children,
  nodeRef,
  dragProps,
  isDragging,
  draggable,
}: ShiftBlockProps & { nodeRef?: Ref<HTMLDivElement>; dragProps?: HTMLAttributes<HTMLDivElement>; isDragging?: boolean; draggable?: boolean }) {
  const ctx = useSchedule();
  const { openMenu } = useShiftMenu();
  const first = shifts[0];
  const merged = shifts.length > 1;
  const role = first.roleId != null ? ctx.rolesById.get(first.roleId) : undefined;
  const selected = ctx.selectMode && shifts.every((s) => ctx.selectedIds.has(s.id));
  const canMenu = !merged && !ctx.selectMode;
  // Draggable blocks get their touch long-press from the DnD layer (hold, release without moving).
  const longPress = useLongPress((x, y) => openMenu(first, x, y), canMenu && !draggable);

  const colorStyle: CSSProperties = merged ? MERGED_STYLE : shiftBlockStyle(first, role);
  const finalStyle: CSSProperties = {
    ...colorStyle,
    ...style,
    ...(selected ? { background: '#FEE2E2', border: '2px solid #EF4444' } : null),
    ...(isDragging ? { opacity: 0.4 } : dimmed ? { opacity: 0.8 } : null),
  };

  const activate = () => {
    if (ctx.selectMode) {
      const all = shifts.every((s) => ctx.selectedIds.has(s.id));
      for (const s of shifts) if (all || !ctx.selectedIds.has(s.id)) ctx.toggleSelected(s.id);
      return;
    }
    if (merged) {
      ctx.openSelectShift(shifts);
      return;
    }
    ctx.setFocusedShiftId(first.id);
    ctx.openEdit(first);
  };

  const onClick = (e: MouseEvent) => {
    e.stopPropagation();
    if (clicksSuppressed()) return;
    activate();
  };

  const onContextMenu = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const pointerType = (e.nativeEvent as PointerEvent).pointerType;
    if (pointerType === 'touch') return; // touch uses our own long-press handling
    if (canMenu) {
      ctx.setFocusedShiftId(first.id);
      openMenu(first, e.clientX, e.clientY);
    }
  };

  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();

  return (
    <div
      ref={nodeRef}
      {...dragProps}
      {...(draggable ? {} : longPress)}
      role="button"
      tabIndex={0}
      title={title}
      className={`sv-block ${merged ? 'merged' : ''} ${selected ? 'selected' : ''} ${ctx.focusedShiftId === first.id && !merged ? 'focused' : ''} ${className ?? ''}`}
      style={finalStyle}
      onClick={onClick}
      onFocus={() => {
        // Keyboard focus also "selects" the shift for Ctrl/Cmd+C.
        if (!merged && !ctx.selectMode) ctx.setFocusedShiftId(first.id);
      }}
      onContextMenu={onContextMenu}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          e.stopPropagation();
          activate();
        }
      }}
    >
      {ctx.selectMode && (
        <span className={`sv-check ${selected ? 'on' : ''}`} aria-hidden>
          {selected && <Check size={11} strokeWidth={3} />}
        </span>
      )}
      {!ctx.selectMode && !merged && (
        <button
          type="button"
          className="sv-copy"
          title="Copy shift"
          aria-label="Copy shift"
          onMouseDown={stop}
          onTouchStart={stop}
          onPointerDown={stop}
          onClick={(e) => {
            e.stopPropagation();
            ctx.copyShift(first);
          }}
        >
          <Copy size={12} />
        </button>
      )}
      {children}
    </div>
  );
}
