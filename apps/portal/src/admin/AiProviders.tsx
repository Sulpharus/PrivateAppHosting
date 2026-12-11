import { useCallback, useEffect, useRef, useState } from 'react';
import { useStepUp } from '../auth/StepUp.tsx';
import { runtimeConfig } from '../config.ts';
import { platform, supabase } from '../lib/supabase.ts';

// ADR 0036: providers that speak the OpenAI chat protocol, and the admin's own model aliases.

interface ProviderRow {
  id: string;
  name: string;
  base_url: string;
  secret_name: string;
  enabled: boolean;
  last_sync_at: string | null;
  last_sync_error: string | null;
}

/** A model a provider lists (filled by the proxy's nightly pull); USD per million tokens. */
interface CatalogRow {
  provider_id: string;
  model_id: string;
  name: string | null;
  input_per_mtok: number | string | null;
  output_per_mtok: number | string | null;
  free: boolean;
}

interface Draft {
  key: number;
  provider: string;
  model: string;
  alias: string;
  input: string;
  output: string;
  tier: AliasRow['tier'];
}

interface AliasRow {
  alias: string;
  model_id: string;
  input_eur_per_mtok: number | string;
  output_eur_per_mtok: number | string;
  provider_id: string;
  tier: 'free' | 'cheap' | 'paid';
  fallback_alias: string | null;
  enabled: boolean;
}

/** Key slots the deploy uploads to the AI proxy (`.github/workflows/deploy.yml`). */
export const KEY_SLOTS = [
  'AI_KEY_OPENROUTER',
  'AI_KEY_GROQ',
  'AI_KEY_CEREBRAS',
  'AI_KEY_DEEPSEEK',
  'AI_KEY_MISTRAL',
  'AI_KEY_TOGETHER',
  'AI_KEY_CUSTOM1',
  'AI_KEY_CUSTOM2',
];

/** Addresses of well-known providers, to copy; check them against the provider's documentation. */
const PRESETS: [string, string, string][] = [
  [
    'openrouter',
    'OpenRouter (viele Modelle, auch kostenlose mit „:free“)',
    'https://openrouter.ai/api/v1',
  ],
  ['groq', 'Groq (sehr schnell, großzügiges Gratis-Kontingent)', 'https://api.groq.com/openai/v1'],
  ['cerebras', 'Cerebras (schnell, Gratis-Kontingent)', 'https://api.cerebras.ai/v1'],
  ['deepseek', 'DeepSeek (günstig)', 'https://api.deepseek.com'],
  ['mistral', 'Mistral', 'https://api.mistral.ai/v1'],
  ['together', 'Together', 'https://api.together.xyz/v1'],
];

const TIERS: [AliasRow['tier'], string][] = [
  ['free', 'Gratis (mit Fallback)'],
  ['cheap', 'Günstig'],
  ['paid', 'Bezahlt (Flaggschiff)'],
];

const ALIAS = /^[a-z][a-z0-9-]{1,30}$/;
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{1,99}$/;
const BUILTIN = ['gemini-flash', 'gemini-pro', 'claude-haiku', 'claude-sonnet'];

const SHOWN = 30;

/** A short alias from a model id (`meta/llama-3.3-70b:free` → `llama-3-3-70b`); empty if it would not fit. */
export function suggestAlias(modelId: string, taken: string[]): string {
  const last = modelId.split('/').pop() ?? '';
  const alias = last
    .toLowerCase()
    .replace(/:.*$/, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30)
    .replace(/-+$/, '');
  return ALIAS.test(alias) && !taken.includes(alias) ? alias : '';
}

const decimal = (value: number | string | null) =>
  value === null || value === '' ? '' : String(Number(value)).replace('.', ',');

const price = (form: FormData, name: string) => {
  const text = String(form.get(name) ?? '')
    .trim()
    .replace(',', '.');
  return text === '' ? Number.NaN : Number(text);
};

export function AiProviders() {
  const { run } = useStepUp();
  const [providers, setProviders] = useState<ProviderRow[]>([]);
  const [aliases, setAliases] = useState<AliasRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState('');
  const [catalog, setCatalog] = useState<CatalogRow[]>([]);
  const [shown, setShown] = useState('');
  const [search, setSearch] = useState('');
  const [onlyFree, setOnlyFree] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [pulling, setPulling] = useState(false);
  const aliasInput = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    const [p, a] = await Promise.all([
      platform()
        .from('ai_providers')
        .select('id, name, base_url, secret_name, enabled, last_sync_at, last_sync_error')
        .order('id'),
      platform()
        .from('ai_models')
        .select(
          'alias, model_id, input_eur_per_mtok, output_eur_per_mtok, provider_id, tier, fallback_alias, enabled',
        )
        .not('provider_id', 'is', null)
        .order('alias'),
    ]);
    setProviders((p.data as ProviderRow[] | null) ?? []);
    setAliases((a.data as AliasRow[] | null) ?? []);
    if (p.error || a.error) setError('Anbieter und Modelle konnten nicht geladen werden.');
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const catalogProvider = shown || providers[0]?.id || '';
  const [catalogTick, setCatalogTick] = useState(0);
  // One provider at a time: each can list up to a thousand models, more than one query returns.
  useEffect(() => {
    void catalogTick;
    if (!catalogProvider) return;
    let current = true;
    void platform()
      .from('ai_model_catalog')
      .select('provider_id, model_id, name, input_per_mtok, output_per_mtok, free')
      .eq('provider_id', catalogProvider)
      .order('first_seen_at', { ascending: false })
      .order('model_id')
      .limit(1000)
      .then(({ data, error: failed }) => {
        if (!current) return;
        setCatalog((data as CatalogRow[] | null) ?? []);
        if (failed) setError('Die Modell-Liste konnte nicht geladen werden.');
      });
    return () => {
      current = false;
    };
  }, [catalogProvider, catalogTick]);

  const change = async (message: string, work: () => Promise<{ error: unknown }>) => {
    setError(null);
    setSaved('');
    try {
      await run(async () => {
        const { error: failed } = await work();
        if (failed) throw failed;
      });
      await load();
      setSaved(message);
    } catch {
      setError(
        'Das konnte nicht gespeichert werden. Prüfe die Eingaben und melde dich ggf. neu an.',
      );
    }
  };

  const addProvider = (form: FormData) => {
    const id = String(form.get('id') ?? '').trim();
    const baseUrl = String(form.get('base_url') ?? '')
      .trim()
      .replace(/\/+$/, '');
    if (!/^[a-z][a-z0-9-]{1,30}$/.test(id) || ['anthropic', 'google'].includes(id))
      return setError('Die Kennung besteht aus Kleinbuchstaben, Ziffern und Bindestrichen.');
    if (!/^https:\/\//.test(baseUrl))
      return setError('Die Adresse beginnt mit https:// und endet vor „/chat/completions“.');
    return change(`Anbieter ${id} gespeichert.`, async () =>
      platform()
        .from('ai_providers')
        .insert({
          id,
          name: String(form.get('name') ?? '').trim() || id,
          base_url: baseUrl,
          secret_name: String(form.get('secret_name')),
        }),
    );
  };

  const addAlias = (form: FormData) => {
    const alias = String(form.get('alias') ?? '').trim();
    const modelId = String(form.get('model') ?? '').trim();
    const input = price(form, 'input');
    const output = price(form, 'output');
    if (!ALIAS.test(alias) || BUILTIN.includes(alias))
      return setError(
        'Der Name besteht aus Kleinbuchstaben, Ziffern und Bindestrichen, z. B. free.',
      );
    if (!MODEL_ID.test(modelId)) return setError('Die Modell-ID beim Anbieter ist ungültig.');
    // Never 0: a free model would not count against a budget, so the limits would not hold.
    if (!(input > 0 && input <= 1000 && output > 0 && output <= 1000))
      return setError(
        'Preise in Euro pro Million Tokens, größer als 0 (für Gratis-Modelle z. B. 0,01).',
      );
    return change(
      `Modell ${alias} gespeichert. Der KI-Proxy nutzt es spätestens in einer Minute.`,
      async () =>
        platform()
          .from('ai_models')
          .insert({
            alias,
            model_id: modelId,
            input_eur_per_mtok: input,
            output_eur_per_mtok: output,
            provider_id: String(form.get('provider')),
            tier: String(form.get('tier')),
            fallback_alias: String(form.get('fallback') ?? '') || null,
          }),
    );
  };

  /** "Modelle abrufen": the proxy pulls each provider's list now instead of tonight. */
  const pull = async (only?: string) => {
    setError(null);
    setSaved('');
    setPulling(true);
    try {
      const { data } = await supabase().auth.getSession();
      const token = data.session?.access_token;
      const base = runtimeConfig()?.aiUrl;
      if (!token || !base) throw new Error('no session');
      const response = await fetch(`${base}/v1/sync`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(only ? { provider: only } : {}),
      });
      if (!response.ok) throw new Error(String(response.status));
      const { results } = (await response.json()) as {
        results: { provider: string; ok: boolean; models?: number; skipped?: string }[];
      };
      const failed = results.filter((r) => !r.ok).map((r) => r.provider);
      await load();
      setCatalogTick((n) => n + 1);
      if (failed.length)
        setError(`Abruf fehlgeschlagen bei: ${failed.join(', ')} (Details am Anbieter).`);
      else if (results.length > 0 && results.every((r) => r.skipped === 'cooldown'))
        setSaved('Gerade erst abgerufen: in einer Minute geht es wieder.');
      else setSaved(`Modelle abgerufen (${results.reduce((n, r) => n + (r.models ?? 0), 0)}).`);
    } catch {
      setError('Der Abruf ist nicht gelungen. Melde dich ggf. neu an und versuche es noch einmal.');
    } finally {
      setPulling(false);
    }
  };

  const adopt = (row: CatalogRow) => {
    // The listed price is in US dollars; used as euros it is the safe side (a dollar is worth
    // less than a euro), and a free model gets 0,01 because 0 would switch the budgets off.
    const free = row.free;
    setDraft({
      key: Date.now(),
      provider: row.provider_id,
      model: row.model_id,
      alias: suggestAlias(row.model_id, allAliases),
      input: free ? '0,01' : decimal(row.input_per_mtok),
      output: free ? '0,01' : decimal(row.output_per_mtok),
      tier: free ? 'free' : 'paid',
    });
    setSaved('Modell übernommen: prüfe die Felder und klicke „Modell hinzufügen“.'); // The form is far below the list: move the keyboard there once it has the new values.
    setTimeout(() => aliasInput.current?.focus(), 0);
  };

  const needle = search.trim().toLowerCase();
  const matches = catalog.filter(
    (m) =>
      m.provider_id === catalogProvider &&
      (!onlyFree || m.free) &&
      (!needle || `${m.model_id} ${m.name ?? ''}`.toLowerCase().includes(needle)),
  );
  const have = new Set(aliases.map((a) => `${a.provider_id}/${a.model_id}`));

  const allAliases = [...BUILTIN, ...aliases.map((a) => a.alias)];

  return (
    <section className="card" aria-labelledby="providers-title">
      <h2 id="providers-title" className="section-title">
        Weitere Anbieter
      </h2>
      <p className="muted">
        Anbieter mit OpenAI-kompatibler Schnittstelle (OpenRouter, Groq, Cerebras, DeepSeek, …) für
        kostenlose und günstige Modelle. Den Schlüssel trägst du nicht hier ein, sondern als
        GitHub-Geheimnis mit dem Namen des gewählten Platzes (z. B. <code>AI_KEY_OPENROUTER</code>)
        und startest dann <em>Deploy</em>. Apps nutzen ein Modell, wenn sein Name in der{' '}
        <code>mininode.json</code> unter <code>ai.models</code> steht. Ist ein Modell überlastet,
        springt der Proxy auf das eingetragene Ersatz-Modell, nie auf ein teureres als reserviert
        wurde.
      </p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <p className="muted" role="status" aria-live="polite">
        {saved}
      </p>

      <h3>Anbieter</h3>
      {providers.length === 0 && <p className="muted">Noch keiner eingetragen.</p>}
      {providers.map((p) => (
        <div key={p.id} className="row" style={{ flexWrap: 'wrap' }}>
          <strong>{p.name}</strong>
          <span className="mono muted" style={{ flex: 1 }}>
            {p.id} · {p.base_url} · {p.secret_name}
            <br />
            {p.last_sync_error
              ? p.last_sync_error
              : p.last_sync_at
                ? `Modelle abgerufen am ${new Date(p.last_sync_at).toLocaleString('de-DE')}`
                : 'Modelle noch nicht abgerufen'}
          </span>
          <button
            type="button"
            className="button small"
            disabled={pulling || !p.enabled}
            onClick={() => void pull(p.id)}
          >
            Modelle abrufen
          </button>
          <button
            type="button"
            className="button small"
            onClick={() =>
              void change(`${p.name} ${p.enabled ? 'ausgeschaltet' : 'eingeschaltet'}.`, async () =>
                platform().from('ai_providers').update({ enabled: !p.enabled }).eq('id', p.id),
              )
            }
          >
            {p.enabled ? 'Ausschalten' : 'Einschalten'}
          </button>
          <button
            type="button"
            className="button small"
            onClick={() =>
              void change(`${p.name} gelöscht.`, async () =>
                platform().from('ai_providers').delete().eq('id', p.id),
              )
            }
          >
            Löschen
          </button>
        </div>
      ))}
      <form
        className="model-fields"
        onSubmit={(event) => {
          event.preventDefault();
          void addProvider(new FormData(event.currentTarget));
        }}
      >
        <label className="field">
          <span>Kennung</span>
          <input name="id" list="provider-presets" autoComplete="off" spellCheck={false} required />
          <datalist id="provider-presets">
            {PRESETS.map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </datalist>
        </label>
        <label className="field">
          <span>Name</span>
          <input name="name" autoComplete="off" />
        </label>
        <label className="field">
          <span>Adresse der Schnittstelle</span>
          <input
            name="base_url"
            inputMode="url"
            placeholder="https://openrouter.ai/api/v1"
            required
          />
        </label>
        <label className="field">
          <span>Schlüssel-Platz</span>
          <select name="secret_name" defaultValue={KEY_SLOTS[0]}>
            {KEY_SLOTS.map((slot) => (
              <option key={slot}>{slot}</option>
            ))}
          </select>
        </label>
        <button type="submit" className="button small">
          Anbieter hinzufügen
        </button>
      </form>

      {providers.length > 0 && (
        <>
          <h3>Verfügbare Modelle</h3>
          <p className="muted">
            Was der Anbieter anbietet, wird jede Nacht abgerufen. Neue Modelle sind nur Vorschläge:
            benutzbar wird eines erst, wenn du es unten übernimmst und als Namen für Apps anlegst.
            Preise sind US-Dollar je Million Tokens, wie sie der Anbieter nennt.
          </p>
          <div className="model-fields">
            <label className="field">
              <span>Anbieter</span>
              <select value={catalogProvider} onChange={(event) => setShown(event.target.value)}>
                {providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Suchen</span>
              <input
                type="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <label className="field">
              <span>Nur kostenlose</span>
              <input
                type="checkbox"
                checked={onlyFree}
                onChange={(event) => setOnlyFree(event.target.checked)}
              />
            </label>
          </div>
          {matches.length === 0 && (
            <p className="muted">
              Keine Modelle. Trage den Schlüssel ein, starte Deploy und klicke „Modelle abrufen“.
            </p>
          )}
          {matches.slice(0, SHOWN).map((m) => (
            <div key={m.model_id} className="row" style={{ flexWrap: 'wrap' }}>
              <span className="mono" style={{ flex: 1 }}>
                {m.model_id}
                <br />
                <span className="muted">
                  {m.name && m.name !== m.model_id ? `${m.name} · ` : ''}
                  {m.free
                    ? 'kostenlos'
                    : m.input_per_mtok === null
                      ? 'Preis unbekannt'
                      : `$${Number(m.input_per_mtok)} / $${Number(m.output_per_mtok)} je Mio.`}
                </span>
              </span>
              <button
                type="button"
                className="button small"
                disabled={have.has(`${m.provider_id}/${m.model_id}`)}
                onClick={() => adopt(m)}
              >
                {have.has(`${m.provider_id}/${m.model_id}`) ? 'Schon angelegt' : 'Übernehmen'}
              </button>
            </div>
          ))}
          {matches.length > SHOWN && (
            <p className="muted">{matches.length - SHOWN} weitere: grenze die Suche ein.</p>
          )}
        </>
      )}

      <h3>Eigene Modelle</h3>
      {aliases.length === 0 && <p className="muted">Noch keine eigenen Modelle.</p>}
      {aliases.map((a) => (
        <div key={a.alias} className="row" style={{ flexWrap: 'wrap' }}>
          <strong className="mono">{a.alias}</strong>
          <span className="muted" style={{ flex: 1 }}>
            {TIERS.find(([t]) => t === a.tier)?.[1]} · {a.provider_id}: {a.model_id} ·{' '}
            {Number(a.input_eur_per_mtok)}/{Number(a.output_eur_per_mtok)} € je Mio.
            {a.fallback_alias ? ` · Ersatz: ${a.fallback_alias}` : ''}
          </span>
          <button
            type="button"
            className="button small"
            onClick={() =>
              void change(
                `${a.alias} ${a.enabled ? 'ausgeschaltet' : 'eingeschaltet'}.`,
                async () =>
                  platform().from('ai_models').update({ enabled: !a.enabled }).eq('alias', a.alias),
              )
            }
          >
            {a.enabled ? 'Ausschalten' : 'Einschalten'}
          </button>
          <button
            type="button"
            className="button small"
            onClick={() =>
              void change(`${a.alias} gelöscht.`, async () =>
                platform().from('ai_models').delete().eq('alias', a.alias),
              )
            }
          >
            Löschen
          </button>
        </div>
      ))}
      {providers.length > 0 && (
        <form
          key={draft?.key ?? 0}
          className="model-fields"
          onSubmit={(event) => {
            event.preventDefault();
            void addAlias(new FormData(event.currentTarget));
          }}
        >
          <label className="field">
            <span>Name in der App</span>
            <input
              ref={aliasInput}
              name="alias"
              placeholder="free"
              defaultValue={draft?.alias ?? ''}
              autoComplete="off"
              spellCheck={false}
              required
            />
          </label>
          <label className="field">
            <span>Anbieter</span>
            <select name="provider" defaultValue={draft?.provider ?? providers[0]?.id}>
              {providers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Modell-ID beim Anbieter</span>
            <input
              name="model"
              defaultValue={draft?.model ?? ''}
              autoComplete="off"
              spellCheck={false}
              required
            />
          </label>
          <label className="field">
            <span>Eingabe, € pro Mio. Tokens</span>
            <input name="input" inputMode="decimal" defaultValue={draft?.input ?? ''} required />
          </label>
          <label className="field">
            <span>Ausgabe, € pro Mio. Tokens</span>
            <input name="output" inputMode="decimal" defaultValue={draft?.output ?? ''} required />
          </label>
          <label className="field">
            <span>Stufe</span>
            <select name="tier" defaultValue={draft?.tier ?? 'free'}>
              {TIERS.map(([value, text]) => (
                <option key={value} value={value}>
                  {text}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Ersatz bei Überlastung</span>
            <select name="fallback" defaultValue="">
              <option value="">keiner</option>
              {allAliases.map((alias) => (
                <option key={alias}>{alias}</option>
              ))}
            </select>
          </label>
          <button type="submit" className="button small">
            Modell hinzufügen
          </button>
        </form>
      )}
    </section>
  );
}
