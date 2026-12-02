// "Dein Konto": the authenticator app (second factor), the Google and the Apple connection.

import type { UserIdentity } from '@supabase/supabase-js';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../auth/AuthProvider.tsx';
import {
  APPLE_PASSWORDS_URL,
  type AppleAccount,
  appleAccount,
  connectApple,
  disconnectApple,
} from '../auth/apple.ts';
import {
  clearHandOverError,
  connectGoogle,
  disconnectGoogle,
  GOOGLE_CONNECT_FAILED,
  GOOGLE_CONNECTED,
  type GoogleProvider,
  type GoogleServices,
  googleHandOverDone,
  googleIdentity,
  googleProvider,
  googleSection,
  googleServices,
  grantedForOtherUser,
  grantGoogleServices,
  lastHandOverError,
  revokeGoogleServices,
} from '../auth/google.ts';
import {
  type AuthenticatorInfo,
  type Enrolment,
  finishEnrolment,
  listAuthenticators,
  mfaErrorMessage,
  removeAuthenticator,
  startEnrolment,
} from '../auth/mfa.ts';
import { useStepUp } from '../auth/StepUp.tsx';
import { Dialog } from '../components/Dialog.tsx';

interface Feedback {
  ok(message: string): void;
  fail(message: string): void;
}

function formatDate(value: string): string {
  return new Date(value).toLocaleDateString('de-DE', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export function AuthenticatorCard({ feedback }: { feedback: Feedback }) {
  const [factors, setFactors] = useState<AuthenticatorInfo[]>([]);
  const [enrolment, setEnrolment] = useState<Enrolment | null>(null);
  const [code, setCode] = useState('');
  const [enrolError, setEnrolError] = useState<string | null>(null);
  const { run: stepUp } = useStepUp();

  const reload = useCallback(async () => {
    setFactors(await listAuthenticators().catch(() => []));
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  /** Runs `action`; when Supabase wants a confirmed session first, asks for the code and retries. */
  const guarded = async (action: () => Promise<void>) => {
    try {
      await stepUp(action);
    } catch (err) {
      if (!(err instanceof Error && err.message === 'Bestätigung abgebrochen.'))
        feedback.fail(mfaErrorMessage(err));
    }
  };

  const begin = () =>
    guarded(async () => {
      setCode('');
      setEnrolError(null);
      setEnrolment(await startEnrolment(`Authenticator ${new Date().toLocaleString('de-DE')}`));
    });

  const finish = async () => {
    if (!enrolment) return;
    setEnrolError(null);
    try {
      await finishEnrolment(enrolment.factorId, code);
      setEnrolment(null);
      feedback.ok(
        'Authenticator-App eingerichtet. Ab jetzt fragt die Anmeldung mit Passwort nach dem Code.',
      );
      await reload();
    } catch (err) {
      setEnrolError(mfaErrorMessage(err));
      setCode('');
    }
  };

  const remove = (factor: AuthenticatorInfo) => {
    if (
      !confirm(
        `„${factor.name}“ entfernen? Die Anmeldung mit Passwort fragt dann keinen Code mehr.`,
      )
    )
      return;
    void guarded(async () => {
      await removeAuthenticator(factor.id);
      feedback.ok('Authenticator-App entfernt.');
      await reload();
    });
  };

  return (
    <section className="card" aria-labelledby="totp-title">
      <div className="row">
        <h2 id="totp-title" className="section-title">
          Authenticator-App
        </h2>
        <span className="spacer" />
        {factors.length === 0 && (
          <button type="button" className="button small primary" onClick={() => void begin()}>
            Einrichten
          </button>
        )}
      </div>
      {factors.length === 0 ? (
        <p className="muted">
          Zusätzlicher Schutz für die Anmeldung mit Passwort oder Google: danach fragt MiniNode nach
          dem Code aus einer App wie Google Authenticator, Microsoft Authenticator oder 1Password.
          Passkeys brauchen keinen Code.
        </p>
      ) : (
        factors.map((factor) => (
          <div key={factor.id} className="row" style={{ flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: 180 }}>
              <strong>{factor.name}</strong>
              <p className="muted" style={{ fontSize: 13 }}>
                Eingerichtet {formatDate(factor.createdAt)} · Passwort- und Google-Anmeldungen
                fragen nach dem Code
              </p>
            </div>
            <button type="button" className="button small danger" onClick={() => remove(factor)}>
              Entfernen
            </button>
          </div>
        ))
      )}

      <Dialog
        open={enrolment !== null}
        title="Authenticator-App einrichten"
        onClose={() => setEnrolment(null)}
      >
        {enrolment && (
          <form
            className="stack"
            onSubmit={(event) => {
              event.preventDefault();
              void finish();
            }}
          >
            <p className="muted">
              1. Scanne den QR-Code mit deiner Authenticator-App (oder tippe den Schlüssel ab).
            </p>
            <img
              className="totp-qr"
              src={enrolment.qrCode}
              alt="QR-Code für die Authenticator-App"
            />
            <p className="muted">Schlüssel zum Abtippen:</p>
            <p className="mono totp-secret">{enrolment.secret.replace(/(.{4})/g, '$1 ').trim()}</p>
            <label className="field">
              <span>2. Gib den sechsstelligen Code aus der App ein</span>
              <input
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9 ]{6,7}"
                maxLength={7}
                required
                value={code}
                onChange={(event) => setCode(event.target.value)}
              />
            </label>
            <button
              type="submit"
              className="button primary wide"
              disabled={code.replace(/\s/g, '').length !== 6}
            >
              Einrichten
            </button>
            {enrolError && (
              <p className="error" role="alert">
                {enrolError}
              </p>
            )}
          </form>
        )}
      </Dialog>
    </section>
  );
}

/** Admin only, while the Google provider is off: the three steps that switch it on. */
function GoogleSetupCard() {
  return (
    <section className="card" id="google" aria-labelledby="google-title">
      <h2 id="google-title" className="section-title">
        Google
      </h2>
      <p className="muted">
        Google ist auf MiniNode noch nicht eingerichtet. Der Code für „Mit Google anmelden“, Gmail
        und Kalender in Apps und den Kalender-Sync ist da; es fehlen nur die Zugangsdaten:
      </p>
      <ol className="muted">
        <li>
          In der Google Cloud Console einen OAuth-Client (Webanwendung) mit Gmail- und
          Kalender-Zugriff anlegen.
        </li>
        <li>
          In GitHub (Umgebung <code>production</code>) die Geheimnisse <code>GOOGLE_CLIENT_ID</code>
          , <code>GOOGLE_CLIENT_SECRET</code> und <code>GOOGLE_TOKEN_KEY</code> anlegen.
        </li>
        <li>Einen Deploy starten. Danach erscheint hier „Verbinden“.</li>
      </ol>
      <p>
        <Link to="/admin/wiki/google">Anleitung im Wiki</Link>
      </p>
    </section>
  );
}

export function GoogleCard({
  feedback,
  linked,
  onLinkedShown,
}: {
  feedback: Feedback;
  linked: boolean;
  /** Clears `?linked=google`, so the message does not come back on reload. */
  onLinkedShown(): void;
}) {
  const { run: stepUp } = useStepUp();
  const { profile } = useAuth();
  const [provider, setProvider] = useState<GoogleProvider | null>(null);
  const [identity, setIdentity] = useState<UserIdentity | null>(null);
  const [services, setServices] = useState<GoogleServices | null>(null);

  // the check after "Freigeben" outlives its effect (`onLinkedShown` clears `linked` at once),
  // so it stops only when the card is gone
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const notSaved = useCallback(
    (reason: string) =>
      feedback.fail(`Die Freigabe für Gmail und Kalender wurde nicht gespeichert: ${reason}`),
    [feedback],
  );

  const reload = useCallback(async () => {
    setIdentity(await googleIdentity().catch(() => null));
    const now = await googleServices().catch(() => null);
    setServices(now);
    // a stored grant makes an older failure moot
    if (now?.connected) clearHandOverError();
    return now;
  }, []);

  useEffect(() => {
    let active = true;
    void googleProvider().then(setProvider);
    // a hand-over that failed before this page was open, unless the grant is there by now
    void reload().then((now) => {
      const reason = lastHandOverError();
      if (active && reason && now && !now.connected) notSaved(reason);
    });
    const refresh = () => void reload();
    const failed = () => {
      const reason = lastHandOverError();
      if (reason) notSaved(reason);
    };
    window.addEventListener(GOOGLE_CONNECTED, refresh);
    window.addEventListener(GOOGLE_CONNECT_FAILED, failed);
    return () => {
      active = false;
      window.removeEventListener(GOOGLE_CONNECTED, refresh);
      window.removeEventListener(GOOGLE_CONNECT_FAILED, failed);
    };
  }, [reload, notSaved]);

  useEffect(() => {
    if (!linked || !identity || !profile) return;
    if (grantedForOtherUser(profile.userId))
      feedback.fail(
        'Achtung: Du bist jetzt mit einem anderen MiniNode-Konto angemeldet, weil du bei Google ein anderes Konto gewählt hast.',
      );
    else {
      feedback.ok('Google-Konto verbunden.');
      // back from "Freigeben": Google must have handed over a lasting grant, or say so. This
      // runs after the message above and decides on the stored grant, so a failure is never
      // replaced by "verbunden", and an old failure does not hide a grant that was stored.
      void googleHandOverDone().then(async () => {
        // the hand-over may start a moment after this page: give it time before judging
        await new Promise((done) => setTimeout(done, 3000));
        await googleHandOverDone();
        if (!mounted.current) return;
        const now = await googleServices().catch(() => null);
        if (!mounted.current) return;
        setServices(now);
        if (!now?.available || now.connected) return;
        const later = lastHandOverError();
        if (later) notSaved(later);
        else
          feedback.fail(
            'Google hat keinen Dauerzugang geschickt. Unter myaccount.google.com → Sicherheit → Drittanbieter-Apps den Zugriff von MiniNode entfernen und dann noch einmal „Freigeben“ tippen.',
          );
      });
    }
    onLinkedShown();
  }, [linked, identity, feedback, onLinkedShown, profile, notSaved]);

  // Hidden while Google is switched off, unless an old connection is still there to remove. The
  // admin sees what is missing instead: otherwise Google looks like it was never built.
  const section = googleSection(provider, identity !== null, profile?.role === 'admin');
  if (section === 'setup') return <GoogleSetupCard />;
  if (section === 'none') return null;
  const googleEmail =
    typeof identity?.identity_data?.email === 'string' ? identity.identity_data.email : null;

  return (
    <section className="card" id="google" aria-labelledby="google-title">
      <div className="row" style={{ flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 200 }}>
          <h2 id="google-title" className="section-title">
            Google
          </h2>
          <p className="muted">
            {identity
              ? `Verbunden${googleEmail ? ` mit ${googleEmail}` : ''}. Du kannst dich mit „Mit Google anmelden“ anmelden.`
              : 'Verbinde dein Google-Konto, um dich mit „Mit Google anmelden“ anzumelden, auch wenn es eine andere Adresse hat.'}
          </p>
        </div>
        {identity ? (
          <button
            type="button"
            className="button small danger"
            onClick={async () => {
              if (!confirm('Google-Konto trennen?')) return;
              try {
                await stepUp(async () => {
                  if (services?.connected) await revokeGoogleServices();
                  await disconnectGoogle(identity);
                });
                feedback.ok('Google-Konto getrennt.');
                await reload();
              } catch {
                feedback.fail(
                  'Trennen hat nicht geklappt. Du brauchst noch eine andere Anmeldeart (Passwort).',
                );
              }
            }}
          >
            Trennen
          </button>
        ) : (
          <button
            type="button"
            className="button small"
            onClick={async () => {
              try {
                await connectGoogle();
              } catch {
                feedback.fail('Verbinden mit Google hat nicht geklappt.');
              }
            }}
          >
            Verbinden
          </button>
        )}
      </div>
      {identity && services?.available && (
        <div className="row" style={{ flexWrap: 'wrap' }}>
          <div style={{ flex: 1, minWidth: 200 }}>
            <strong>Gmail und Kalender in Apps</strong>
            <p className="muted" style={{ fontSize: 13 }}>
              {services.connected
                ? 'Freigegeben. Apps, die Google nutzen, lesen und schreiben Mails und Termine ohne eigene Anmeldung, jede nur so weit, wie sie es angemeldet hat.'
                : 'Noch nicht freigegeben. Apps für Mail oder Kalender brauchen einmal deine Zustimmung bei Google. Danach meldest du dich neu an (mit Code, falls du eine Authenticator-App nutzt).'}
            </p>
          </div>
          {services.connected ? (
            <button
              type="button"
              className="button small danger"
              onClick={async () => {
                if (!confirm('Den Apps den Zugriff auf Gmail und Kalender entziehen?')) return;
                try {
                  await revokeGoogleServices();
                  feedback.ok('Zugriff auf Gmail und Kalender entzogen.');
                  await reload();
                } catch {
                  feedback.fail('Das hat nicht geklappt. Bitte noch einmal versuchen.');
                }
              }}
            >
              Zugriff entziehen
            </button>
          ) : (
            <button
              type="button"
              className="button small primary"
              onClick={async () => {
                try {
                  await grantGoogleServices(profile?.userId ?? '', googleEmail);
                } catch {
                  feedback.fail('Die Freigabe bei Google hat nicht geklappt.');
                }
              }}
            >
              Freigeben
            </button>
          )}
        </div>
      )}
    </section>
  );
}

/** Apple Calendar for the Kalender: Apple ID plus an app-specific password (ADR 0033). */
export function AppleCard({ feedback }: { feedback: Feedback }) {
  const [account, setAccount] = useState<AppleAccount | null>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    setAccount(await appleAccount().catch(() => null));
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);

  if (!account?.available) return null;
  return (
    <section className="card" id="apple" aria-labelledby="apple-title">
      <h2 id="apple-title" className="section-title">
        Apple Kalender
      </h2>
      {account.connected ? (
        <div className="row" style={{ flexWrap: 'wrap' }}>
          <p className="muted" style={{ flex: 1, minWidth: 200 }}>
            Verbunden mit {account.email}. Im Kalender schaltest du unter „Apple Kalender“ ein, was
            abgeglichen wird.
          </p>
          <button
            type="button"
            className="button small danger"
            onClick={async () => {
              if (
                !confirm(
                  'Apple Kalender trennen? Der Abgleich hört auf, iCloud bleibt, wie es ist.',
                )
              )
                return;
              try {
                await disconnectApple();
                feedback.ok('Apple Kalender getrennt.');
                await reload();
              } catch {
                feedback.fail('Trennen hat nicht geklappt. Bitte noch einmal versuchen.');
              }
            }}
          >
            Trennen
          </button>
        </div>
      ) : (
        <>
          <p className="muted">
            Für den Abgleich mit dem Kalender auf iPhone, iPad und Mac. Apple verlangt dafür ein{' '}
            <a href={APPLE_PASSWORDS_URL} target="_blank" rel="noreferrer">
              app-spezifisches Passwort
            </a>{' '}
            (Anmelden und Sicherheit → App-spezifische Passwörter), nicht dein Apple-Passwort. Es
            bleibt verschlüsselt auf dem Server und lässt sich dort jederzeit widerrufen.
          </p>
          <form
            className="row"
            style={{ alignItems: 'flex-end', flexWrap: 'wrap' }}
            onSubmit={async (event) => {
              event.preventDefault();
              setBusy(true);
              try {
                await connectApple(email.trim(), password.trim());
                setPassword('');
                feedback.ok('Apple Kalender verbunden.');
                await reload();
              } catch (err) {
                feedback.fail(
                  err instanceof Error && err.message
                    ? err.message
                    : 'Verbinden hat nicht geklappt. Bitte noch einmal versuchen.',
                );
              } finally {
                setBusy(false);
              }
            }}
          >
            <label className="field" style={{ flex: 1, minWidth: 200 }}>
              <span>Apple-ID</span>
              <input
                type="email"
                autoComplete="username"
                value={email}
                required
                onChange={(event) => setEmail(event.target.value)}
              />
            </label>
            <label className="field" style={{ flex: 1, minWidth: 200 }}>
              <span>App-spezifisches Passwort</span>
              <input
                type="password"
                autoComplete="off"
                placeholder="abcd-efgh-ijkl-mnop"
                value={password}
                required
                minLength={8}
                onChange={(event) => setPassword(event.target.value)}
              />
            </label>
            <button type="submit" className="button primary" disabled={busy}>
              {busy ? 'Prüfe …' : 'Verbinden'}
            </button>
          </form>
        </>
      )}
    </section>
  );
}
