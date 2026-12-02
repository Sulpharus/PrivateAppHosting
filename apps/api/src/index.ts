import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { z } from 'zod';
import type { ApiEnv } from './env.ts';
import { type AppContext, problem, requireUser } from './lib/auth.ts';
import { adminClient } from './lib/supabase.ts';
import { acal, syncAppleDue } from './routes/acal.ts';
import { apis } from './routes/apis.ts';
import { backups } from './routes/backups.ts';
import { appExports } from './routes/exports.ts';
import { frameCheck } from './routes/frame-check.ts';
import { GCAL_CRON, gcal, syncDue } from './routes/gcal.ts';
import { google } from './routes/google.ts';
import { groups } from './routes/groups.ts';
import { hooks } from './routes/hooks.ts';
import { image } from './routes/image.ts';
import { confirmUrl, invites } from './routes/invites.ts';
import { library } from './routes/library.ts';
import { nucbox } from './routes/nucbox.ts';
import { deliverPushes, push } from './routes/push.ts';
import { controlHeaders, remote } from './routes/remote.ts';
import { setup } from './routes/setup.ts';
import { submissions } from './routes/submissions.ts';
import { uninstall } from './routes/uninstall.ts';
import { updates } from './routes/updates.ts';

export const app = new Hono<AppContext>();

// Browsers call the API from the portal and from hosted apps on *.<domain>.
app.use(
  '*',
  cors({
    origin: (origin, c) => {
      const portal = new URL(c.env.PORTAL_URL);
      try {
        const url = new URL(origin);
        const ok =
          url.protocol === portal.protocol &&
          (url.hostname === portal.hostname || url.hostname.endsWith(`.${portal.hostname}`));
        return ok ? origin : null;
      } catch {
        return null;
      }
    },
    allowHeaders: [
      'Authorization',
      'Content-Type',
      'Accept',
      'Accept-Language',
      // Uploads in Verwaltung (ADR 0013) send the file name and the program settings as headers.
      'X-Filename',
      'X-Runtime',
      'X-Slug',
      'X-Program',
      'X-Silent-Args',
    ],
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    // Marks the API proxy's own refusals, so the SDK can tell them from the external API's answers.
    exposeHeaders: ['X-MiniNode-Error'],
    maxAge: 600,
  }),
);

app.get('/health', (c) => c.json({ ok: true }));
app.route('/', apis);
app.route('/', nucbox);
app.route('/', library);
app.route('/', appExports);
app.route('/', backups);
app.route('/', uninstall);
app.route('/', updates);
app.route('/', submissions);
app.route('/', image);
app.route('/', frameCheck);
app.route('/google/calendar', gcal);
app.route('/google', google);
app.route('/apple', acal);
app.route('/kalender', groups);
app.route('/hooks', hooks);
app.route('/push', push);
app.route('/invites', invites);
app.route('/remote', remote);
app.route('/setup', setup);

app.delete('/admin/users/:id', requireUser({ role: 'admin', recentAuth: 600 }), async (c) => {
  const parsed = z.uuid().safeParse(c.req.param('id'));
  if (!parsed.success) return problem(400, 'invalid_request', 'Ungültige Nutzer-ID.');
  const id = parsed.data;
  if (id === c.get('claims').sub)
    return problem(400, 'invalid_request', 'Du kannst dich nicht selbst löschen.');
  const db = adminClient(c.env);
  const { data: found, error: userError } = await db.auth.admin.getUserById(id);
  if (userError || !found.user) return problem(404, 'not_found', 'Nutzer nicht gefunden.');
  const { data: profile } = await db
    .schema('platform')
    .from('profiles')
    .select('display_name')
    .eq('user_id', id)
    .maybeSingle();
  // Audit first: no account disappears without a record of who removed it. Only the display
  // name is kept, not the email address of someone who asked to be removed.
  const { data: entry, error: auditError } = await db
    .schema('platform')
    .from('audit_log')
    .insert({
      actor_id: c.get('claims').sub,
      action: 'user.deleted',
      detail: { user_id: id, display_name: profile?.display_name ?? null },
    })
    .select('id')
    .single();
  if (auditError) return problem(500, 'db_error', auditError.message);
  const { error } = await db.auth.admin.deleteUser(id);
  if (error) {
    await db.schema('platform').from('audit_log').delete().eq('id', entry.id);
    return problem(500, 'auth_error', error.message);
  }
  return c.body(null, 204);
});

// Password reset without email: the admin creates a one-time link and shares it directly.
app.post(
  '/admin/users/:id/recovery-link',
  requireUser({ role: 'admin', recentAuth: 600 }),
  async (c) => {
    const id = z.uuid().safeParse(c.req.param('id'));
    if (!id.success) return problem(400, 'invalid_request', 'Ungültige Nutzer-ID.');
    const actor = c.get('claims').sub;
    if (id.data === actor)
      return problem(
        400,
        'invalid_request',
        'Dein eigenes Passwort änderst du unter „Dein Konto“.',
      );
    const db = adminClient(c.env);
    const { data: found, error: userError } = await db.auth.admin.getUserById(id.data);
    if (userError || !found.user?.email) return problem(404, 'not_found', 'Nutzer nicht gefunden.');
    // Audit first: no link leaves the API without a record of who created it.
    const { error: auditError } = await db
      .schema('platform')
      .from('audit_log')
      .insert({ actor_id: actor, action: 'user.recovery_link', detail: { user_id: id.data } });
    if (auditError) return problem(500, 'db_error', auditError.message);
    const { data: link, error } = await db.auth.admin.generateLink({
      type: 'recovery',
      email: found.user.email,
    });
    if (error) return problem(500, 'auth_error', error.message);
    return c.json({
      link: confirmUrl(
        c.env.PORTAL_URL,
        link.properties.hashed_token,
        'recovery',
        '/account?reset=1',
      ),
    });
  },
);

app.onError((error, c) => {
  console.error(JSON.stringify({ event: 'unhandled', path: c.req.path, error: String(error) }));
  return problem(500, 'internal', 'Unerwarteter Fehler.');
});

/**
 * Every 5 minutes (cron runs every minute, see `scheduled`): expire idle remote sessions, release stale AI reservations, tell the physical server
 * which runtimes are still needed, and touch the database so the free project never pauses.
 */
export async function maintenance(env: ApiEnv): Promise<void> {
  const db = adminClient(env);
  const [expired, released, active] = await Promise.all([
    db.schema('platform').rpc('remote_expire_idle', { p_idle: '15 minutes' }),
    db.schema('platform').rpc('ai_release_stale', { p_older_than: '15 minutes' }),
    db.schema('platform').from('remote_sessions').select('app_slug').eq('status', 'active'),
  ]);
  for (const result of [expired, released, active]) {
    if (result.error) throw new Error(result.error.message);
  }

  // No hardware server connected (cloud-only or desktop-only installation): nothing to tell.
  if (!env.NUCBOX_CONTROL_URL) return;
  const activeApps = [...new Set((active.data ?? []).map((row) => row.app_slug as string))];
  const sync = await fetch(`${env.NUCBOX_CONTROL_URL}/sessions/sync`, {
    method: 'POST',
    headers: controlHeaders(env),
    body: JSON.stringify({ activeApps }),
  }).catch((error: unknown) => error);
  if (sync instanceof Error || (sync instanceof Response && !sync.ok)) {
    console.warn(JSON.stringify({ event: 'nucbox_sync_failed', error: String(sync) }));
  }
}

export default {
  fetch: app.fetch,
  async scheduled(controller, env, ctx) {
    // Its own trigger (and so its own subrequest limit): one calendar sync, Google (ADR 0010)
    // or Apple (ADR 0033). Each gets the whole run; when both have someone due they take turns.
    if (controller.cron === GCAL_CRON) {
      const appleFirst =
        Math.floor(new Date(controller.scheduledTime).getUTCMinutes() / 5) % 2 === 1;
      ctx.waitUntil(
        (async () => {
          if (appleFirst ? await syncAppleDue(env) : await syncDue(env)) return;
          await (appleFirst ? syncDue(env) : syncAppleDue(env));
        })().catch((error: unknown) =>
          console.error(JSON.stringify({ event: 'gcal_cron_failed', error: String(error) })),
        ),
      );
      return;
    }
    // Every minute: push notifications. Every fifth minute: the maintenance below.
    ctx.waitUntil(
      deliverPushes(env).catch((error: unknown) =>
        console.error(JSON.stringify({ event: 'push_delivery_failed', error: String(error) })),
      ),
    );
    const at = new Date(controller.scheduledTime);
    if (at.getUTCMinutes() % 5 === 0) ctx.waitUntil(maintenance(env));
    // Once a day: suite records deleted more than 30 days ago are removed for good.
    if (at.getUTCHours() === 3 && at.getUTCMinutes() === 30)
      ctx.waitUntil(
        (async () => {
          const { error } = await adminClient(env).schema('platform').rpc('suite_purge_bin');
          if (error)
            console.error(JSON.stringify({ event: 'suite_purge_failed', error: error.message }));
        })(),
      );
  },
} satisfies ExportedHandler<ApiEnv>;
