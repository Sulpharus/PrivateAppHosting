// Group calendars of the Kalender (ADR 0034). Only the Kalender's pages call these, for people
// who may use it; the SQL functions (platform.kal_*) enforce the roles.
//   GET    /kalender/groups                                 groups, shared events, invitations, hours
//   POST   /kalender/groups                                 create {name}
//   PATCH  /kalender/groups/:id                             rename {name}
//   DELETE /kalender/groups/:id                             delete (owner)
//   POST   /kalender/groups/:id/members                     add {userId}
//   PATCH  /kalender/groups/:id/members/:user               {role?, canCreate?, color?}
//   DELETE /kalender/groups/:id/members/:user               remove (or leave: your own id)
//   PUT    /kalender/groups/:id/shares                      what you show {shares: [{source, detail}]}
//   GET    /kalender/groups/:id/availability?from&to        members' hours and shared records
//   POST   /kalender/groups/:id/events                      create a shared event
//   PUT    /kalender/groups/:id/events/:event               change it
//   DELETE /kalender/groups/:id/events/:event               delete it
//   POST   /kalender/events/:event/rsvp                     {status: accepted | declined}
//   PUT    /kalender/hours                                  your available hours {hours, tz}
// The availability is gathered fresh on every request, so it never shows someone free who
// changed their plans in another app or in Google/Apple meanwhile; the Kalender expands series
// in the viewer's time zone.

import { type Context, Hono } from 'hono';
import { z } from 'zod';
import { type AppContext, problem, requireUser } from '../lib/auth.ts';
import { kalenderOnly, SOURCE_ID } from '../lib/calsync.ts';
import { adminClient } from '../lib/supabase.ts';

export const groups = new Hono<AppContext>();

const MAX_RANGE_DAYS = 42;
const uuid = z.string().uuid();
const COLOR = z.enum(['blue', 'green', 'violet', 'amber', 'rose', 'teal', 'gray']);

groups.use('*', requireUser(), async (c, next) => {
  const refused = await kalenderOnly(c);
  if (refused) return refused;
  await next();
});

const ERRORS: Record<string, [400 | 403 | 404, string]> = {
  forbidden: [403, 'Das darfst du in dieser Gruppe nicht.'],
  not_found: [404, 'Diesen Termin gibt es nicht mehr.'],
  not_a_kalender_user: [400, 'Diese Person nutzt den Kalender nicht.'],
  group_full: [400, 'Eine Gruppe hat höchstens 50 Mitglieder.'],
  owner_cannot_leave: [400, 'Übergib die Gruppe zuerst oder lösche sie.'],
};

/** Calls a kal_* function as the signed-in user; SQL refusals become problem responses. */
async function call<T>(
  c: Context<AppContext>,
  fn: string,
  args: Record<string, unknown>,
): Promise<{ data: T } | { response: Response }> {
  const { data, error } = await adminClient(c.env)
    .schema('platform')
    .rpc(fn, { p_actor: c.get('claims').sub, ...args });
  if (!error) return { data: data as T };
  const known = ERRORS[error.message];
  if (known) return { response: problem(known[0], error.message, known[1]) };
  if (
    error.code === '23514' ||
    error.code === '22023' ||
    error.code === '22P02' ||
    error.code === '22007'
  )
    return { response: problem(400, 'invalid_request', 'Ungültige Angaben.') };
  console.log(JSON.stringify({ event: 'kal_failed', fn, error: error.message }));
  return { response: problem(500, 'db_error', 'Das hat nicht geklappt.') };
}

const body = async <S extends z.ZodType>(c: Context<AppContext>, schema: S) => {
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  return parsed.success ? (parsed.data as z.infer<S>) : null;
};
const bad = () => problem(400, 'invalid_request', 'Ungültige Angaben.');
const ok = (c: Context<AppContext>) => c.json({ ok: true });

groups.get('/groups', async (c) => {
  const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const r = await call<unknown>(c, 'kal_overview', { p_since: since });
  return 'response' in r ? r.response : c.json(r.data);
});

const nameSchema = z.object({ name: z.string().trim().min(1).max(80) });

groups.post('/groups', async (c) => {
  const input = await body(c, nameSchema);
  if (!input) return bad();
  const r = await call<string>(c, 'kal_create_group', { p_name: input.name });
  return 'response' in r ? r.response : c.json({ id: r.data }, 201);
});

groups.patch('/groups/:id', async (c) => {
  const id = uuid.safeParse(c.req.param('id'));
  const input = await body(c, nameSchema);
  if (!id.success || !input) return bad();
  const r = await call(c, 'kal_rename_group', { p_group: id.data, p_name: input.name });
  return 'response' in r ? r.response : ok(c);
});

groups.delete('/groups/:id', async (c) => {
  const id = uuid.safeParse(c.req.param('id'));
  if (!id.success) return bad();
  const r = await call(c, 'kal_delete_group', { p_group: id.data });
  return 'response' in r ? r.response : ok(c);
});

groups.post('/groups/:id/members', async (c) => {
  const id = uuid.safeParse(c.req.param('id'));
  const input = await body(c, z.object({ userId: uuid }));
  if (!id.success || !input) return bad();
  const r = await call(c, 'kal_add_member', { p_group: id.data, p_user: input.userId });
  return 'response' in r ? r.response : ok(c);
});

const memberSchema = z
  .object({
    role: z.enum(['owner', 'coowner', 'member']).optional(),
    canCreate: z.boolean().optional(),
    color: COLOR.optional(),
  })
  .refine((m) => Object.keys(m).length === 1, 'one change at a time');

groups.patch('/groups/:id/members/:user', async (c) => {
  const id = uuid.safeParse(c.req.param('id'));
  const user = uuid.safeParse(c.req.param('user'));
  const input = await body(c, memberSchema);
  if (!id.success || !user.success || !input) return bad();
  const r =
    input.role !== undefined
      ? await call(c, 'kal_set_role', { p_group: id.data, p_user: user.data, p_role: input.role })
      : input.canCreate !== undefined
        ? await call(c, 'kal_set_can_create', {
            p_group: id.data,
            p_user: user.data,
            p_can: input.canCreate,
          })
        : user.data === c.get('claims').sub
          ? await call(c, 'kal_set_color', { p_group: id.data, p_color: input.color })
          : { response: problem(403, 'forbidden', 'Die Farbe wählt jede Person selbst.') };
  return 'response' in r ? r.response : ok(c);
});

groups.delete('/groups/:id/members/:user', async (c) => {
  const id = uuid.safeParse(c.req.param('id'));
  const user = uuid.safeParse(c.req.param('user'));
  if (!id.success || !user.success) return bad();
  const r =
    user.data === c.get('claims').sub
      ? await call(c, 'kal_leave', { p_group: id.data })
      : await call(c, 'kal_remove_member', { p_group: id.data, p_user: user.data });
  return 'response' in r ? r.response : ok(c);
});

groups.put('/groups/:id/shares', async (c) => {
  const id = uuid.safeParse(c.req.param('id'));
  const input = await body(
    c,
    z.object({
      shares: z
        .array(z.object({ source: z.string().regex(SOURCE_ID), detail: z.boolean() }))
        .max(100),
    }),
  );
  if (!id.success || !input) return bad();
  const r = await call(c, 'kal_set_shares', { p_group: id.data, p_shares: input.shares });
  return 'response' in r ? r.response : ok(c);
});

groups.get('/groups/:id/availability', async (c) => {
  const id = uuid.safeParse(c.req.param('id'));
  const from = new Date(c.req.query('from') ?? '');
  const to = new Date(c.req.query('to') ?? '');
  if (
    !id.success ||
    Number.isNaN(from.getTime()) ||
    Number.isNaN(to.getTime()) ||
    to <= from ||
    to.getTime() - from.getTime() > MAX_RANGE_DAYS * 86_400_000
  )
    return bad();
  const r = await call<unknown>(c, 'kal_availability_rows', {
    p_group: id.data,
    p_from: from.toISOString(),
    p_to: to.toISOString(),
  });
  if ('response' in r) return r.response;
  c.header('Cache-Control', 'no-store');
  return c.json(r.data);
});

const eventSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    startsAt: z.iso.datetime({ offset: true }),
    endsAt: z.iso.datetime({ offset: true }),
    allDay: z.boolean().default(false),
    rrule: z
      .string()
      .max(500)
      .regex(/^FREQ=/i)
      .nullable()
      .default(null),
    exdates: z
      .array(z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/))
      .max(500)
      .default([]),
    place: z.string().trim().max(300).nullable().default(null),
    description: z.string().max(10_000).nullable().default(null),
    participants: z.array(uuid).max(50),
  })
  .refine((e) => new Date(e.endsAt) >= new Date(e.startsAt), 'ends before it starts');

async function saveEvent(c: Context<AppContext>, eventId: string | null) {
  const id = uuid.safeParse(c.req.param('id'));
  const input = await body(c, eventSchema);
  if (!id.success || !input) return bad();
  const r = await call<string>(c, 'kal_save_event', {
    p_group: id.data,
    p_event: eventId,
    p_fields: {
      title: input.title,
      starts_at: input.startsAt,
      ends_at: input.endsAt,
      all_day: input.allDay,
      rrule: input.rrule,
      exdates: input.exdates,
      place: input.place,
      description: input.description,
    },
    p_participants: input.participants,
  });
  return 'response' in r ? r.response : c.json({ id: r.data }, eventId ? 200 : 201);
}

groups.post('/groups/:id/events', (c) => saveEvent(c, null));

groups.put('/groups/:id/events/:event', (c) => {
  const event = uuid.safeParse(c.req.param('event'));
  return event.success ? saveEvent(c, event.data) : bad();
});

groups.delete('/groups/:id/events/:event', async (c) => {
  const event = uuid.safeParse(c.req.param('event'));
  if (!event.success) return bad();
  const r = await call(c, 'kal_delete_event', { p_event: event.data });
  return 'response' in r ? r.response : ok(c);
});

groups.post('/events/:event/rsvp', async (c) => {
  const event = uuid.safeParse(c.req.param('event'));
  const input = await body(c, z.object({ status: z.enum(['accepted', 'declined']) }));
  if (!event.success || !input) return bad();
  const r = await call<string | null>(c, 'kal_rsvp', {
    p_event: event.data,
    p_status: input.status,
  });
  return 'response' in r ? r.response : c.json({ recordId: r.data });
});

groups.put('/hours', async (c) => {
  const input = await body(
    c,
    z.object({
      hours: z
        .array(
          z
            .object({
              weekday: z.number().int().min(0).max(6),
              start: z.number().int().min(0).max(1439),
              end: z.number().int().min(1).max(1440),
            })
            .refine((h) => h.end > h.start, 'empty range'),
        )
        .max(70),
      tz: z
        .string()
        .max(60)
        .refine((tz) => {
          try {
            new Intl.DateTimeFormat('en', { timeZone: tz });
            return true;
          } catch {
            return false;
          }
        }, 'unknown time zone')
        .default('Europe/Berlin'),
    }),
  );
  if (!input) return bad();
  const r = await call(c, 'kal_set_hours', { p_hours: input.hours, p_tz: input.tz });
  return 'response' in r ? r.response : ok(c);
});
