import { useCallback, useEffect, useState } from 'react';
import { useStepUp } from '../auth/StepUp.tsx';
import { platform } from '../lib/supabase.ts';

// ADR 0036: providers that speak the OpenAI chat protocol, and the admin's own model aliases.

interface ProviderRow {
  id: string;
  name: string;
  base_url: string;
  secret_name: string;
  enabled: boolean;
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

  const load = useCallback(async () => {
    const [p, a] = await Promise.all([
      platform()
        .from('ai_providers')
        .select('id, name, base_url, secret_name, enabled')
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

  const allAliases = [...BUILTIN, ...aliases.map((a) => a.alias)];

  return (
    <section className="card" aria-labelledby="providers-title">
      <h2 id="providers-title" className="section-title">
        Weitere Anbieter und eigene Modelle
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
          </span>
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
          className="model-fields"
          onSubmit={(event) => {
            event.preventDefault();
            void addAlias(new FormData(event.currentTarget));
          }}
        >
          <label className="field">
            <span>Name in der App</span>
            <input name="alias" placeholder="free" autoComplete="off" spellCheck={false} required />
          </label>
          <label className="field">
            <span>Anbieter</span>
            <select name="provider">
              {providers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Modell-ID beim Anbieter</span>
            <input name="model" autoComplete="off" spellCheck={false} required />
          </label>
          <label className="field">
            <span>Eingabe, € pro Mio. Tokens</span>
            <input name="input" inputMode="decimal" required />
          </label>
          <label className="field">
            <span>Ausgabe, € pro Mio. Tokens</span>
            <input name="output" inputMode="decimal" required />
          </label>
          <label className="field">
            <span>Stufe</span>
            <select name="tier" defaultValue="free">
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
