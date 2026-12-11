import { useCallback, useEffect, useState } from 'react';
import { TopBar } from '../components/TopBar.tsx';
import { runtimeConfig } from '../config.ts';
import { supabase } from '../lib/supabase.ts';

// "Dein Konto → Eigene KI-Schlüssel" (ADR 0037): a person's own key for Gemini, Claude or one of the
// admin's providers. The AI proxy encrypts it and uses it for that person's calls instead of the
// shared pool; the browser never gets it back, only its last four characters.

interface ProviderKey {
  id: string;
  name: string;
  last4?: string;
  createdAt?: string;
}

class KeysError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

async function aiFetch<T>(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  const { data } = await supabase().auth.getSession();
  const token = data.session?.access_token;
  const base = runtimeConfig()?.aiUrl;
  if (!token || !base) throw new KeysError('Nicht angemeldet.', 'unauthenticated');
  const response = await fetch(`${base}${path}`, {
    method: init.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const payload = (await response.json().catch(() => ({}))) as { error?: string; message?: string };
  if (!response.ok)
    throw new KeysError(payload.message ?? 'Unbekannter Fehler.', payload.error ?? 'error');
  return payload as T;
}

const HELP: Record<string, string> = {
  google:
    'Einen Schlüssel erzeugst du in Google AI Studio (aistudio.google.com → API-Schlüssel erstellen).',
  anthropic:
    'Einen Schlüssel erzeugst du in der Anthropic Console (console.anthropic.com → API Keys).',
};

export function AccountAiKeys() {
  const [providers, setProviders] = useState<ProviderKey[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const result = await aiFetch<{ providers: ProviderKey[] }>('/v1/keys');
      setProviders(result.providers);
      setError(null);
    } catch (caught) {
      setProviders([]);
      setError(
        caught instanceof KeysError && caught.code === 'keys_unavailable'
          ? 'Eigene Schlüssel sind noch nicht eingerichtet. Der Admin muss dafür das GitHub-Geheimnis VAULT_KEY setzen und Deploy starten.'
          : 'Die Schlüssel konnten nicht geladen werden.',
      );
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (message: string, work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    setSaved('');
    try {
      await work();
      await load();
      setSaved(message);
    } catch (caught) {
      setError(
        caught instanceof KeysError && caught.code === 'key_rejected'
          ? 'Der Anbieter hat diesen Schlüssel abgelehnt. Prüfe, ob du ihn ganz kopiert hast.'
          : caught instanceof KeysError && caught.code === 'invalid_request'
            ? 'Das ist kein gültiger Schlüssel (keine Leerzeichen, mindestens 8 Zeichen).'
            : 'Das hat nicht geklappt. Versuche es noch einmal.',
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <TopBar />
      <main className="page stack" style={{ gap: 20, maxWidth: 760 }}>
        <div className="stack" style={{ gap: 6 }}>
          <h1 style={{ fontSize: 36 }}>Eigene KI-Schlüssel</h1>
          <p className="muted">
            Hast du ein Konto bei einem KI-Anbieter, kannst du dessen Schlüssel hier hinterlegen.
            KI-Aufrufe mit einem Modell dieses Anbieters laufen dann über deinen Schlüssel und
            zählen nicht gegen das gemeinsame Budget; die Kosten trägst du beim Anbieter. Der
            Schlüssel wird verschlüsselt gespeichert und nie wieder angezeigt, nur die letzten vier
            Zeichen. Ein Abo wie ChatGPT Plus, Claude Pro oder Gemini Advanced ist kein
            API-Schlüssel und funktioniert hier nicht.
          </p>
        </div>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <p className="muted" role="status" aria-live="polite">
          {saved}
        </p>

        {providers === null && <p className="muted">Lädt …</p>}
        {providers?.map((p) => (
          <section
            key={p.id}
            className="card stack"
            aria-labelledby={`key-${p.id}`}
            style={{ gap: 10 }}
          >
            <h2 id={`key-${p.id}`} className="section-title">
              {p.name}
            </h2>
            {p.last4 ? (
              <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
                <span style={{ flex: 1 }}>
                  Eigener Schlüssel hinterlegt (…<span className="mono">{p.last4}</span>)
                </span>
                <button
                  type="button"
                  className="button small"
                  disabled={busy}
                  onClick={() =>
                    void act(`Schlüssel für ${p.name} entfernt.`, () =>
                      aiFetch(`/v1/keys/${p.id}`, { method: 'DELETE' }),
                    )
                  }
                >
                  Entfernen
                </button>
              </div>
            ) : (
              <form
                className="stack"
                style={{ gap: 10 }}
                onSubmit={(event) => {
                  event.preventDefault();
                  const form = event.currentTarget;
                  const key = String(new FormData(form).get('key') ?? '').trim();
                  void act(`Schlüssel für ${p.name} gespeichert.`, async () => {
                    await aiFetch(`/v1/keys/${p.id}`, { method: 'PUT', body: { key } });
                    form.reset();
                  });
                }}
              >
                {HELP[p.id] && <p className="muted">{HELP[p.id]}</p>}
                <label className="field">
                  <span>Schlüssel</span>
                  <input
                    name="key"
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    minLength={8}
                    maxLength={512}
                    required
                  />
                </label>
                <button type="submit" className="button small" disabled={busy}>
                  Speichern
                </button>
              </form>
            )}
          </section>
        ))}
      </main>
    </>
  );
}

export function AiKeysCard() {
  return (
    <section className="card" aria-labelledby="ai-keys-title">
      <h2 id="ai-keys-title" className="section-title">
        Eigene KI-Schlüssel
      </h2>
      <p className="muted">
        Nutze deinen eigenen Schlüssel für Gemini, Claude oder andere Anbieter: Die Aufrufe zählen
        dann nicht gegen das gemeinsame Budget.
      </p>
      <a className="button" href="/account/ai-keys">
        Schlüssel verwalten
      </a>
    </section>
  );
}
