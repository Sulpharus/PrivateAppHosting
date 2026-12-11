import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../auth/AuthProvider.tsx';
import { useStepUp } from '../auth/StepUp.tsx';
import { TopBar } from '../components/TopBar.tsx';
import { type AppRow, listApps } from '../lib/apps.ts';
import { platformDomain } from '../lib/host.ts';
import { platform } from '../lib/supabase.ts';

// "Dein Konto → Agenten" (ADR 0035): personal tokens for agents such as Claude. The secret is
// shown once, right after creating it; afterwards only name, last four characters and use.

interface Token {
  id: string;
  name: string;
  last4: string;
  scope: { apps: { slug: string; mode: 'read' | 'write' }[]; builder?: boolean };
  expires_at: string | null;
  revoked_at: string | null;
  last_used_at: string | null;
  last_used_client: string | null;
  created_at: string;
}

const EXPIRIES: [string, string][] = [
  ['', 'Läuft nie ab'],
  ['30', '30 Tage'],
  ['90', '90 Tage'],
  ['365', '1 Jahr'],
];

const when = (value: string | null) =>
  value
    ? new Date(value).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' })
    : null;

const mcpUrl = () => `https://mcp.${platformDomain()}/mcp`;

export function AccountAgents() {
  const { profile } = useAuth();
  const { run } = useStepUp();
  const [tokens, setTokens] = useState<Token[]>([]);
  const [apps, setApps] = useState<AppRow[]>([]);
  const [created, setCreated] = useState<{ name: string; secret: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const canBuild = profile?.role === 'admin' || profile?.role === 'trusted';

  const load = useCallback(async () => {
    const { data, error: failed } = await platform()
      .from('agent_tokens')
      .select(
        'id, name, last4, scope, expires_at, revoked_at, last_used_at, last_used_client, created_at',
      )
      .order('created_at', { ascending: false });
    if (failed) setError('Die Tokens konnten nicht geladen werden.');
    setTokens((data as Token[] | null) ?? []);
  }, []);

  useEffect(() => {
    void load();
    listApps().then(
      (rows) => setApps(rows.filter((row) => row.status !== 'disabled')),
      () => setApps([]),
    );
  }, [load]);

  const create = async (form: FormData) => {
    setError(null);
    setCreated(null);
    setCopied(false);
    const name = String(form.get('name') ?? '').trim();
    if (!name) return setError('Gib dem Token einen Namen, z. B. „Claude“.');
    const selected = apps.flatMap((app) => {
      const mode = String(form.get(`app:${app.slug}`) ?? '');
      return mode === 'read' || mode === 'write' ? [{ slug: app.slug, mode }] : [];
    });
    const days = Number(form.get('expiry') ?? '');
    const expires = days > 0 ? new Date(Date.now() + days * 86_400_000).toISOString() : null;
    setBusy(true);
    try {
      const row = await run(async () => {
        const { data, error: failed } = await platform().rpc('agent_token_create', {
          p_name: name,
          p_scope: { apps: selected, builder: canBuild && form.get('builder') === 'on' },
          p_expires_at: expires,
        });
        if (failed) throw failed;
        return (data as { id: string; token: string }[])[0];
      });
      if (row) setCreated({ name, secret: row.token });
      await load();
    } catch (failed) {
      const code = (failed as { code?: string } | null)?.code;
      setError(
        code === '53400'
          ? 'Du hast schon 20 gültige Tokens. Widerrufe eines, um ein neues anzulegen.'
          : code === '42501'
            ? 'Dafür fehlt dir die Berechtigung oder die frische Anmeldung. Versuche es noch einmal.'
            : code === '22023'
              ? 'Die Eingaben passen nicht: Name, Ablauf und Apps prüfen.'
              : 'Das Token konnte nicht angelegt werden.',
      );
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (token: Token) => {
    if (!confirm(`Token „${token.name}“ widerrufen? Agenten damit verlieren sofort den Zugang.`))
      return;
    setError(null);
    const { error: failed } = await platform().rpc('agent_token_revoke', { p_id: token.id });
    if (failed) setError('Das Token konnte nicht widerrufen werden.');
    await load();
  };

  const active = tokens.filter(
    (t) => !t.revoked_at && (!t.expires_at || new Date(t.expires_at) > new Date()),
  );

  return (
    <>
      <TopBar />
      <main className="page stack" style={{ gap: 20, maxWidth: 760 }}>
        <div className="stack" style={{ gap: 6 }}>
          <h1 style={{ fontSize: 36 }}>Agenten</h1>
          <p className="muted">
            Mit einem Token nutzt ein Agent wie Claude deine Apps, ohne dass du etwas installierst.
            Du legst fest, welche Apps er sieht und ob er nur lesen oder auch schreiben darf. Der
            Agent kann nie mehr als du selbst; verlierst du eine Freigabe, verliert sie auch das
            Token. Den Schlüssel siehst du nur einmal.
          </p>
        </div>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}

        {created && (
          <section
            className="card stack"
            aria-labelledby="secret-title"
            aria-live="polite"
            style={{ gap: 10 }}
          >
            <h2 id="secret-title" className="section-title">
              Token „{created.name}“ ist fertig
            </h2>
            <p>
              Kopiere es jetzt. Danach kannst du es nicht mehr ansehen, nur widerrufen und ein neues
              anlegen.
            </p>
            <input
              className="mono"
              readOnly
              value={created.secret}
              aria-label="Token"
              onFocus={(event) => event.currentTarget.select()}
            />
            <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
              <button
                type="button"
                className="button small"
                onClick={() =>
                  void (
                    navigator.clipboard?.writeText(created.secret).then(
                      () => setCopied(true),
                      () =>
                        setError(
                          'Kopieren ging nicht. Markiere das Token und kopiere es von Hand.',
                        ),
                    ) ??
                    setError(
                      'Kopieren geht hier nicht. Markiere das Token und kopiere es von Hand.',
                    )
                  )
                }
              >
                {copied ? 'Kopiert' : 'Kopieren'}
              </button>
              <button type="button" className="button small" onClick={() => setCreated(null)}>
                Habe ich gesichert
              </button>
            </div>
            <p className="muted" style={{ fontSize: 14 }}>
              Adresse des Servers: <code>{mcpUrl()}</code>, Kopfzeile{' '}
              <code>Authorization: Bearer …</code>. In Claude Code:{' '}
              <code>
                claude mcp add --transport http mininode {mcpUrl()} --header "Authorization: Bearer
                …"
              </code>
            </p>
          </section>
        )}

        <section className="card" aria-labelledby="new-title">
          <h2 id="new-title" className="section-title">
            Neues Token
          </h2>
          <form
            className="stack"
            style={{ gap: 12 }}
            onSubmit={(event) => {
              event.preventDefault();
              void create(new FormData(event.currentTarget));
            }}
          >
            <label className="field">
              <span>Name</span>
              <input name="name" maxLength={60} placeholder="Claude" autoComplete="off" required />
            </label>
            <label className="field">
              <span>Gültig</span>
              <select name="expiry" defaultValue="90">
                {EXPIRIES.map(([value, text]) => (
                  <option key={value} value={value}>
                    {text}
                  </option>
                ))}
              </select>
            </label>
            <fieldset className="stack" style={{ gap: 6, border: 0, padding: 0 }}>
              <legend>Welche Apps darf der Agent nutzen?</legend>
              {apps.length === 0 && <p className="muted">Keine Apps gefunden.</p>}
              {apps.map((app) => (
                <label key={app.slug} className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ flex: 1 }}>{app.name}</span>
                  <select
                    name={`app:${app.slug}`}
                    defaultValue=""
                    aria-label={`${app.name}: Zugriff`}
                  >
                    <option value="">Kein Zugriff</option>
                    <option value="read">Nur lesen</option>
                    <option value="write">Lesen und schreiben</option>
                  </select>
                </label>
              ))}
            </fieldset>
            {canBuild && (
              <label className="row" style={{ gap: 8 }}>
                <input type="checkbox" name="builder" />
                <span>Bauen: Der Agent darf Apps ändern (als Pull Request, nie direkt live)</span>
              </label>
            )}
            <button type="submit" className="button" disabled={busy}>
              Token anlegen
            </button>
          </form>
        </section>

        <section className="card stack" aria-labelledby="list-title" style={{ gap: 10 }}>
          <h2 id="list-title" className="section-title">
            Deine Tokens
          </h2>
          {tokens.length === 0 && <p className="muted">Noch keine.</p>}
          {tokens.map((token) => {
            const expired = token.expires_at && new Date(token.expires_at) < new Date();
            const state = token.revoked_at ? 'widerrufen' : expired ? 'abgelaufen' : 'gültig';
            return (
              <div key={token.id} className="stack" style={{ gap: 4 }}>
                <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
                  <strong style={{ flex: 1 }}>{token.name}</strong>
                  <span className="mono muted">…{token.last4}</span>
                  <span className={token.revoked_at || expired ? 'pill bad' : 'pill ok'}>
                    {state}
                  </span>
                  {state === 'gültig' && (
                    <button
                      type="button"
                      className="button small"
                      onClick={() => void revoke(token)}
                    >
                      Widerrufen
                    </button>
                  )}
                </div>
                <p className="muted" style={{ fontSize: 14 }}>
                  {token.scope.apps.length === 0
                    ? 'Keine Apps'
                    : token.scope.apps
                        .map((a) => `${a.slug} (${a.mode === 'write' ? 'schreiben' : 'lesen'})`)
                        .join(', ')}
                  {token.scope.builder ? ', Bauen' : ''} · angelegt {when(token.created_at)}
                  {token.expires_at ? ` · läuft ab ${when(token.expires_at)}` : ''}
                  {token.last_used_at
                    ? ` · zuletzt benutzt ${when(token.last_used_at)}${token.last_used_client ? ` (${token.last_used_client})` : ''}`
                    : ' · noch nie benutzt'}
                </p>
              </div>
            );
          })}
          {active.length > 0 && (
            <p className="muted" style={{ fontSize: 14 }}>
              {active.length} von 20 möglichen Tokens gültig.
            </p>
          )}
        </section>
      </main>
    </>
  );
}

/** A card in "Dein Konto" that leads here. */
export function AgentsCard() {
  return (
    <section className="card" aria-labelledby="agents-title">
      <h2 id="agents-title" className="section-title">
        Agenten
      </h2>
      <p className="muted">
        Lass Claude oder einen anderen Agenten mit einem eigenen Token deine Apps nutzen, nur mit
        den Rechten, die du auswählst.
      </p>
      <a className="button" href="/account/agents">
        Tokens verwalten
      </a>
    </section>
  );
}
