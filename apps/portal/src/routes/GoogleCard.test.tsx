import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// "Dein Konto" → Google after "Freigeben": a refused hand-over must stay visible, also when it
// fails before the linked Google identity has loaded (it was replaced by "Google-Konto verbunden").
const state = {
  handOverError: null as string | null,
  connected: false,
  handOver: Promise.resolve(),
};

vi.mock('../auth/google.ts', () => ({
  GOOGLE_CONNECTED: 'mn:google-connected',
  GOOGLE_CONNECT_FAILED: 'mn:google-connect-failed',
  clearHandOverError: () => {
    state.handOverError = null;
  },
  connectGoogle: vi.fn(),
  disconnectGoogle: vi.fn(),
  googleHandOverDone: () => state.handOver,
  googleIdentity: async () => ({
    id: 'g',
    provider: 'google',
    identity_data: { email: 'lena@example.com' },
  }),
  googleProvider: async () => 'on',
  googleSection: () => 'card',
  googleServices: async () => ({ available: true, connected: state.connected }),
  grantedForOtherUser: () => false,
  grantGoogleServices: vi.fn(),
  lastHandOverError: () => state.handOverError,
  revokeGoogleServices: vi.fn(),
}));
vi.mock('../auth/AuthProvider.tsx', () => ({
  useAuth: () => ({ profile: { userId: 'u1', role: 'user' } }),
}));
vi.mock('../auth/StepUp.tsx', () => ({ useStepUp: () => ({ run: vi.fn() }) }));
vi.mock('react-router', () => ({ Link: () => null }));

const { GoogleCard } = await import('./AccountSecurity.tsx');

let root: Root;
let host: HTMLDivElement;
const messages: string[] = [];
const feedback = {
  ok: (m: string) => messages.push(`ok: ${m}`),
  fail: (m: string) => messages.push(`fail: ${m}`),
};

beforeEach(() => {
  vi.useFakeTimers();
  messages.length = 0;
  state.handOverError = null;
  state.connected = false;
  state.handOver = Promise.resolve();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

/** Like Account.tsx: `?linked=google` is cleared as soon as the card has shown its message. */
function Page() {
  const [linked, setLinked] = useState(true);
  const [clear] = useState(() => () => setLinked(false));
  return <GoogleCard feedback={feedback} linked={linked} onLinkedShown={clear} />;
}

async function render() {
  await act(async () => {
    root.render(<Page />);
  });
  // the delayed check after "Freigeben" waits three seconds for a late hand-over
  await act(async () => {
    await vi.advanceTimersByTimeAsync(3100);
  });
  // and the service check that follows it
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10);
  });
}

describe('GoogleCard after "Freigeben"', () => {
  it('ends with the reason when the hand-over failed before the identity loaded', async () => {
    state.handOverError =
      'Google-Dienste sind auf MiniNode nicht eingerichtet. (google_not_configured)';
    await render();
    expect(messages.at(-1)).toBe(
      'fail: Die Freigabe für Gmail und Kalender wurde nicht gespeichert: Google-Dienste sind auf MiniNode nicht eingerichtet. (google_not_configured)',
    );
  });

  it('says that Google sent no lasting grant when nothing was handed over', async () => {
    await render();
    expect(messages[0]).toBe('ok: Google-Konto verbunden.');
    expect(messages.at(-1)).toMatch(/^fail: Google hat keinen Dauerzugang geschickt/);
  });

  it('stays with the success message when the grant is stored', async () => {
    state.connected = true;
    state.handOverError = 'an older failure';
    await render();
    expect(messages).toEqual(['ok: Google-Konto verbunden.']);
  });
});
