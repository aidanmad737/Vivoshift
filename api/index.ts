// Vercel serverless function: serves the whole Hono API (server/app.ts) under /api/*.
// vercel.json rewrites /api/(.*) here; Hono routes on the original path (basePath '/api').
// Requires DATABASE_URL to be a real Postgres/Neon URL in the Vercel project (embedded PGlite
// cannot run in a serverless function). NOT yet deployed or verified on Vercel; see DECISIONS.md.
import { handle } from 'hono/vercel';
import { app } from '../server/app';

const handler = handle(app);

export const GET = handler;
export const POST = handler;
export const PUT = handler;
export const PATCH = handler;
export const DELETE = handler;
export const OPTIONS = handler;
