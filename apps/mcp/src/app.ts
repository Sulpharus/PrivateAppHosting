// mcp.<domain>: the MCP server for agents (ADR 0035). A personal token (Dein Konto → Agenten)
// is the only credential. Per request: bearer token → SHA-256 → platform.agent_token_verify
// (revoked, expired, owner gone: nothing) → the tools that token's scope allows.

import { createClient } from '@supabase/supabase-js';
import { Hono } from 'hono';
import { handleMessage, type Principal, type Tool, visibleTools } from './rpc.ts';
import { coreTools, type Directory } from './tools.ts';

export interface McpEnv extends Env {
  SUPABASE_SECRET_KEY: string;
}

export interface Deps {
  /** The principal behind a token hash, or null. */
  verify(hash: string, client: string | null): Promise<Principal | null>;
  directory: Directory;
  appTools: Tool[];
}

/** Hex SHA-256 of the token, the form the database stores. */
export async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const TOKEN = /^mnk_[A-Za-z0-9_-]{43}$/;
const MAX_BODY = 200_000;
/** A batch is an old-protocol feature; more messages than this are refused. */
const MAX_BATCH = 10;

/** Calls per token and minute (per isolate): a guard against runaway loops, not a quota. */
const RATE = 120;
let window = { minute: 0, calls: new Map<string, number>() };
export function allowed(key: string, now = Date.now()): boolean {
  const minute = Math.floor(now / 60_000);
  if (window.minute !== minute) window = { minute, calls: new Map() };
  const count = (window.calls.get(key) ?? 0) + 1;
  window.calls.set(key, count);
  return count <= RATE;
}

const unauthorized = () =>
  Response.json(
    { error: 'unauthenticated', message: 'Missing or invalid token.' },
    { status: 401, headers: { 'WWW-Authenticate': 'Bearer realm="mininode"' } },
  );

export function createApp(depsFor: (env: McpEnv) => Deps) {
  const app = new Hono<{ Bindings: McpEnv }>();

  app.get('/health', (c) => c.json({ ok: true }));

  // No server-initiated stream and no sessions: the transport allows answering 405.
  app.get('/mcp', (c) => c.body(null, 405, { Allow: 'POST' }));
  app.delete('/mcp', (c) => c.body(null, 405, { Allow: 'POST' }));

  app.post('/mcp', async (c) => {
    const deps = depsFor(c.env);
    const header = c.req.header('Authorization') ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    // A malformed token never reaches the database.
    if (!TOKEN.test(token)) return unauthorized();
    const hash = await hashToken(token);
    let principal: Principal | null;
    try {
      principal = await deps.verify(hash, c.req.header('User-Agent')?.slice(0, 80) ?? null);
    } catch {
      // The database is unreachable: not the caller's fault, and not a reason to drop the token.
      return c.json({ error: 'unavailable', message: 'Try again shortly.' }, 503, {
        'Retry-After': '10',
      });
    }
    if (!principal) return unauthorized();
    const who = principal;

    const text = await readCapped(c.req.raw, MAX_BODY);
    if (text === null) return c.json({ error: 'too_large' }, 413);
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return c.json(
        { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } },
        400,
      );
    }
    // Batches were dropped in protocol 2025-06-18; older clients may still send one.
    const messages: unknown[] = Array.isArray(body) ? body : [body];
    if (messages.length > MAX_BATCH)
      return c.json(
        { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Batch too large' } },
        400,
      );
    // Every message counts, so a batch cannot get around the limit.
    if (!messages.every(() => allowed(who.tokenId)))
      return Response.json(
        { error: 'rate_limited', message: 'Too many calls.' },
        { status: 429, headers: { 'Retry-After': '30' } },
      );
    const tools = [...coreTools(deps.directory, () => deps.appTools), ...deps.appTools];
    const replies = (
      await Promise.all(messages.map((message) => handleMessage(message, who, tools)))
    ).filter((reply) => reply !== null);
    if (replies.length === 0) return c.body(null, 202);
    return c.json(Array.isArray(body) ? replies : replies[0]);
  });

  return app;
}

/** The request body as text, or null when it is longer than `max` bytes (whatever its headers say). */
export async function readCapped(request: Request, max: number): Promise<string | null> {
  const reader = request.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.byteLength;
  }
  return new TextDecoder().decode(all);
}

/** Lists what a token sees, for tests and logs. */
export const toolNames = (tools: Tool[], principal: Principal) =>
  visibleTools(tools, principal).map((t) => t.name);

export function supabaseDeps(env: McpEnv, appTools: Tool[]): Deps {
  const db = createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return {
    appTools,
    async verify(hash, client) {
      const { data, error } = await db.schema('platform').rpc('agent_token_verify', {
        p_hash: `\\x${hash}`,
        p_client: client,
      });
      if (error) {
        console.error(JSON.stringify({ event: 'verify_failed', error: error.message }));
        return null;
      }
      const row = (data as Record<string, unknown>[] | null)?.[0];
      if (!row) return null;
      return {
        tokenId: String(row.token_id),
        userId: String(row.user_id),
        role: row.role as Principal['role'],
        name: String(row.name),
        scope: row.scope as Principal['scope'],
      };
    },
    directory: {
      async describe(slugs) {
        if (slugs.length === 0) return [];
        const { data } = await db
          .schema('platform')
          .from('apps')
          .select('slug, name, description')
          .in('slug', slugs);
        return (data as { slug: string; name: string; description: string }[] | null) ?? [];
      },
    },
  };
}
