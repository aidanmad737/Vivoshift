// The Vivoshift MCP server: tools that act as the ONE person configured in the environment.
//
// Role checks happen here, server-side, by reading the configured person from the database through
// the API on every call. No tool accepts a role, and nothing the model says can change who the server
// is. The Vivoshift API then enforces the same rule again (403 for non-managers).
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { Person } from '../../shared/types';
import { ApiError, VivoshiftClient } from './vivoshiftClient';

const DAY_MS = 86_400_000;

export const TOOL_ROLES = {
  whoami: 'any',
  list_shifts: 'any',
  list_swap_requests: 'any (employees see only swaps they are part of)',
  approve_swap: 'manager',
} as const;

const text = (value: unknown, isError = false): CallToolResult => ({
  content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }],
  ...(isError ? { isError: true } : {}),
});

function failure(err: unknown): CallToolResult {
  if (err instanceof ApiError) return text(`Vivoshift API refused the request (${err.status}): ${err.message}`, true);
  return text(`Error: ${err instanceof Error ? err.message : String(err)}`, true);
}

export function refusalMessage(tool: string, me: Person): string {
  return (
    `Refused: ${tool} is a manager-only tool. This MCP server acts as ${me.name}, who is an employee ` +
    `(role read from the Vivoshift database, not from the request). No change was made.`
  );
}

const endOf = (startIso: string, hours: number) => new Date(Date.parse(startIso) + Math.round(hours * 60) * 60_000).toISOString();

export function createMcpServer(client: VivoshiftClient): McpServer {
  const server = new McpServer({ name: 'vivoshift', version: '1.0.0' });

  /** Loads the configured person fresh; throws if they no longer exist. */
  const loadMe = () => client.me();

  server.registerTool(
    'whoami',
    {
      title: 'Who am I',
      description: 'Shows which Vivoshift person this MCP server acts as, and their role. Any role.',
      inputSchema: {},
    },
    async () => {
      try {
        const me = await loadMe();
        return text({ id: me.id, name: me.name, role: me.isManager ? 'manager' : 'employee' });
      } catch (e) {
        return failure(e);
      }
    },
  );

  server.registerTool(
    'list_shifts',
    {
      title: 'List shifts',
      description:
        'Lists scheduled shifts (everyone on the team) that start in a date range. Times are UTC ISO-8601. Any role.',
      inputSchema: {
        from: z.string().date().optional().describe('First day, YYYY-MM-DD (UTC). Default: today.'),
        days: z.number().int().min(1).max(31).optional().describe('How many days to include (1-31). Default: 7.'),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ from, days }) => {
      try {
        await loadMe();
        const start = from ? new Date(`${from}T00:00:00Z`) : new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00Z');
        const end = new Date(start.getTime() + (days ?? 7) * DAY_MS);
        const [shifts, people, roles] = await Promise.all([client.shifts(start, end), client.people(), client.roles()]);
        const name = new Map(people.map((p) => [p.id, p.name]));
        const role = new Map(roles.map((r) => [r.id, r.name]));
        return text({
          from: start.toISOString(),
          to: end.toISOString(),
          count: shifts.length,
          shifts: shifts.map((s) => ({
            id: s.id,
            person: name.get(s.personId) ?? 'Former member',
            role: s.roleId != null ? (role.get(s.roleId) ?? null) : null,
            start: s.startTime,
            end: endOf(s.startTime, s.durationHours),
            hours: s.durationHours,
            description: s.description,
          })),
        });
      } catch (e) {
        return failure(e);
      }
    },
  );

  server.registerTool(
    'list_swap_requests',
    {
      title: 'List swap requests',
      description:
        'Lists shift-swap requests. Managers see all; employees only see requests they are part of. ' +
        'Status: employee_pending = waiting for the coworker, pending = coworker accepted and waiting for a manager.',
      inputSchema: {
        status: z.enum(['employee_pending', 'pending', 'approved', 'denied']).optional().describe('Only this status.'),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ status }) => {
      try {
        await loadMe();
        const [swaps, people] = await Promise.all([client.swaps(), client.people()]);
        const name = new Map(people.map((p) => [p.id, p.name]));
        return text(
          swaps
            .filter((s) => !status || s.status === status)
            .map((s) => ({
              id: s.id,
              status: s.status,
              from: name.get(s.fromPersonId) ?? 'Former member',
              to: name.get(s.toPersonId) ?? 'Former member',
              shift: { id: s.shiftId, start: s.shift.startTime, end: endOf(s.shift.startTime, s.shift.durationHours) },
            })),
        );
      } catch (e) {
        return failure(e);
      }
    },
  );

  server.registerTool(
    'approve_swap',
    {
      title: 'Approve a shift swap (manager only)',
      description:
        'Approves a swap request that the coworker has already accepted (status "pending"). The database then ' +
        'reassigns the shift. Manager only: the server checks the configured person\'s role in the database.',
      inputSchema: {
        swapId: z.string().uuid().describe('The swap request id (from list_swap_requests).'),
        message: z.string().max(500).optional().describe('Optional note to the employees.'),
      },
      annotations: { destructiveHint: false, idempotentHint: false },
    },
    async ({ swapId, message }) => {
      try {
        // Server-side role check: the role comes from the database row of the configured person.
        const me = await loadMe();
        if (!me.isManager) return text(refusalMessage('approve_swap', me), true);
        const swap = await client.approveSwap(swapId, message);
        return text({ approved: true, swapId: swap.id, status: swap.status, shiftId: swap.shiftId });
      } catch (e) {
        return failure(e);
      }
    },
  );

  return server;
}
