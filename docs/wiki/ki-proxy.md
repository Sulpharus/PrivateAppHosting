---
title: KI-Proxy und Budgets
category: daten
order: 40
summary: Wie Apps KI nutzen, ohne Schlüssel im Browser, und wie Kosten begrenzt werden
---

Apps rufen KI **nicht** direkt auf. `mn.ai` geht zu `ai.{{domain}}` (`apps/ai-proxy`), das über **Cloudflare AI Gateway** zum Anbieter
(Gemini oder Claude) weiterleitet. Die Schlüssel bleiben beim Gateway und im Proxy-Worker.

## Was der Proxy prüft

- **Anmeldung und Freigabe** der aufrufenden App (die Adresse wird auf die App zurückgeführt);
- die **Modell-Liste** aus dem Manifest (`ai.models`: `gemini-flash`, `gemini-pro`, `claude-haiku`, `claude-sonnet`) und eine Obergrenze für `max_tokens`;
  welches Modell des Anbieters hinter einem Namen steht, stellst du unter Verwaltung → KI-Proxy → **Modelle** ein (siehe unten);
- das **Budget**: eine Datenbankfunktion **reserviert** vor dem Aufruf die schlimmstmöglichen Kosten und **verrechnet** danach die echten. Es gibt
  Grenzen global, je App, je Rolle und je Person; der Admin ist vom globalen Stopp ausgenommen.

```ts
const text = await mn.ai.chat('Fasse zusammen: …', { model: 'gemini-flash' });
for await (const chunk of mn.ai.stream(messages, { system: '…' })) render(chunk);
const data = await mn.ai.json<Recipe[]>('Drei Rezepte mit Reis', jsonSchema);
```

Fehler (`AiError`, Code `budget_exceeded`, `model_not_allowed` …) zeigt die App freundlich an.

## Websuche (ADR 0024)

Apps, die aktuelle Fakten brauchen (Wartungsintervalle, Teilenummern), dürfen das Modell im Web suchen lassen: `mn.ai.search(…)` liefert Text **und
Quellen**. Der Manifest-Eintrag `"ai": { …, "search": true }` schaltet das frei, sonst antwortet der Proxy mit „Die Websuche ist für diese App nicht
aktiviert“. Jede Suchanfrage reserviert und verrechnet pauschal 0,05 € zusätzlich zu den Token, damit das Monatsbudget weiter greift. Suche und
JSON-Schema gehen nicht in einem Aufruf: erst suchen, dann das Ergebnis mit `mn.ai.json` ordnen.

## Verwaltung → KI-Proxy

Kosten diesen Monat, Anfragen, Verbrauch je App und die **Budgets** zum Einstellen (in Euro). Ein Manifest kann `monthlyBudgetEur` vorschlagen.

### Modelle aktuell halten (ADR 0031)

Apps wählen einen der vier festen Namen `gemini-flash`, `gemini-pro`, `claude-haiku` und `claude-sonnet`. Unter **Modelle** legst du für jeden
fest, welches Modell der Anbieter wirklich aufruft:

| Feld | Bedeutung |
| --- | --- |
| **Modell-ID beim Anbieter** | z. B. `gemini-3.7-flash` oder `claude-haiku-5-5`; die aktuellen IDs stehen in den Modell-Listen von Google und Anthropic (Link neben jedem Modell) |
| **Eingabe / Ausgabe, € pro Mio. Tokens** | damit rechnen die Budgets; nimm die Listenpreise des Anbieters in Dollar als Euro, dann reicht ein Budget sicher |
| **Denkaufwand** (nur Claude) | „Niedrig“ passt für die kurzen Antworten der Apps; höher wird gründlicher, langsamer und teurer |

Speichern verlangt eine frische Anmeldung. Der KI-Proxy nutzt die Änderung nach spätestens einer Minute, für alle Apps. Eine falsch
geschriebene ID merkst du daran, dass KI-Anfragen dieses Modells fehlschlagen: dann die ID prüfen. Die Variable `MODEL_CATALOG` am
Proxy-Worker geht weiterhin vor (nur für Notfälle).

## Einrichten

GitHub-Geheimnisse `GEMINI_API_KEY` / `ANTHROPIC_API_KEY` (Anbieter-Schlüssel) und `AI_GATEWAY_TOKEN` (Gateway-Einstellungen), siehe `setup-cloudflare.md`.
Noch nicht möglich: Bilder und Scans durch die KI lesen lassen (der Proxy leitet nur Text weiter).

## Kostenlose, günstige und Flaggschiff-Modelle (ADR 0036)

Neben Gemini und Claude kann der Proxy jeden Anbieter mit **OpenAI-kompatibler Schnittstelle** nutzen: OpenRouter (auch dessen kostenlose Modelle mit
`:free` im Namen), Groq, Cerebras, DeepSeek, Mistral, Together. Unter Verwaltung → KI-Proxy → **Weitere Anbieter**:

1. **Anbieter hinzufügen**: Kennung, Adresse der Schnittstelle (die Vorschläge in der Liste vorher mit der Anleitung des Anbieters prüfen) und einen
   **Schlüssel-Platz** (`AI_KEY_OPENROUTER`, `AI_KEY_GROQ`, …). Den Schlüssel selbst trägst du als GitHub-Geheimnis mit genau diesem Namen ein und
   startest *Deploy*; in der Datenbank steht nur der Name des Platzes.
2. **Modell hinzufügen**: ein eigener Name (z. B. `free`, `cheap`, `flagship`), der Anbieter, die Modell-ID dort, die Preise, die **Stufe** (gratis, günstig,
   bezahlt) und ein **Ersatz-Modell**. Gratis-Modelle bekommen einen kleinen Preis (z. B. 0,01 €), nie 0: sonst würden Budgets nichts zählen.
3. Eine App nutzt es, wenn der Name in `mininode.json` unter `ai.models` steht, wie bei den vier festen Namen.

**Neue Modelle finden:** Jeder Anbieter nennt seine Modelle unter `<Adresse>/models`. Der Proxy ruft diese Liste **jede Nacht** (03:17 UTC) ab und auf
Knopfdruck (**Modelle abrufen** am Anbieter). Unter **Verfügbare Modelle** kannst du sie durchsuchen oder nur die kostenlosen zeigen und mit **Übernehmen**
das Formular für ein eigenes Modell vorausfüllen. Die Liste ist nur ein Vorschlag: ein Modell ist erst benutzbar, wenn du es als Namen anlegst, deshalb
verursacht ein neues Modell nie von allein Kosten. Preise nennt nur OpenRouter (US-Dollar je Million Tokens, als Euro übernommen, das ist die vorsichtige Seite);
bei den anderen Anbietern trägst du den Preis selbst ein. Fehlt der Schlüssel oder antwortet der Anbieter nicht, steht der Grund am Anbieter. Ein
Abruf pro Anbieter und Minute genügt, öfter wird übersprungen.

**Eigene Schlüssel (ADR 0037):** Wer ein Konto bei einem KI-Anbieter hat, hinterlegt unter *Konto → Eigene KI-Schlüssel* den API-Schlüssel für Gemini,
Claude oder einen deiner Anbieter. Aufrufe mit einem Modell dieses Anbieters laufen dann über den Schlüssel der Person, kosten das gemeinsame Budget nichts und
stehen mit Kosten 0 in der Nutzung. Der Schlüssel wird mit `VAULT_KEY` verschlüsselt, nie wieder angezeigt (nur die letzten vier Zeichen) und gilt nur für
diese Person und diesen Anbieter; ohne `VAULT_KEY` ist die Funktion aus. Lehnt der Anbieter den Schlüssel ab, kommt der Fehler `own_key_rejected`; der Proxy
weicht nie heimlich auf den gemeinsamen Topf aus (bei einem Claude-Aufruf mit Stream zeigt sich ein abgelehnter Schlüssel nur als abgebrochene Antwort). Ersatz-Modelle gelten nur, wenn die Person auch dafür einen Schlüssel hat. Ein **Abo** (ChatGPT Plus, Claude
Pro, Gemini Advanced) ist kein API-Schlüssel: dafür den MCP-Zugang nutzen ([Agenten und MCP-Server](wiki:agenten)). Bei **OpenRouter** gibt es zusätzlich „Mit OpenRouter anmelden“: Du meldest dich dort an, erlaubst MiniNode, einen Schlüssel für dich zu erzeugen, und kommst zurück,
ohne etwas zu kopieren. Den Schlüssel holt der Proxy selbst ab (der Browser sieht ihn nie); bei OpenRouter kannst du ihn jederzeit sperren oder mit einem Limit versehen.
Läuft die Anmeldung länger als 10 Minuten oder wird die Seite neu geladen, starte sie neu.

**Ersatz:** Ist ein Modell überlastet (Limit, Server-Fehler, nicht erreichbar), probiert der Proxy das Ersatz-Modell, höchstens zwei Schritte weit und nur
Modelle, die die App benutzen darf. Reserviert wird der Worst Case der ganzen Kette; reicht das Budget dafür nicht, wird nur das gewünschte Modell reserviert
und teurere Ersatz-Modelle entfallen. Abgerechnet wird, was geantwortet hat; die Antwort nennt es im Feld `model`.
Eine Ablehnung des Modells (422) löst keinen Ersatz aus.

Grenzen: **Websuche** (`search`) geht nur mit Gemini oder Claude. Eine Antwort im JSON-Format verlangt das Modell per Anweisung; kleine Gratis-Modelle halten
sich nicht immer daran, dann kommt `invalid_json`. Gratis-Anbieter drosseln und ändern ihre Bedingungen ohne Vorwarnung: für zuverlässige Antworten ein
günstiges Modell wählen. Die Aufrufe laufen direkt zum Anbieter, nicht über das AI Gateway. Ein Schlüssel-Platz wird an die Adresse des Anbieters geschickt, dem du ihn zuordnest: trage nur Adressen ein, denen du den Schlüssel anvertraust (Anlegen und Ändern verlangt eine frische Anmeldung). Eine **eigene Monatsgrenze für Flaggschiff-Modelle** gibt es noch nicht
(Budgets je Nutzer und App gelten); den Agenten-Zugang über MCP (ADR 0035) beschreibt [Agenten und MCP-Server](wiki:agenten). Stand: `docs/ai/ROADMAP.md`.
