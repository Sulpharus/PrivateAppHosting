// Apple (iCloud) Calendar for the Kalender (ADR 0033): the Apple ID and an app-specific password
// go once to api.<domain>, which checks them against iCloud and keeps the password encrypted.
import { api } from '../lib/api.ts';

export interface AppleAccount {
  available: boolean;
  connected: boolean;
  email: string | null;
}

export const appleAccount = () => api<AppleAccount>('/apple');
export const connectApple = (email: string, password: string) =>
  api<{ connected: true; email: string }>('/apple', { method: 'POST', body: { email, password } });
export const disconnectApple = () => api<void>('/apple', { method: 'DELETE' });

/** Where Apple's app-specific passwords are made. */
export const APPLE_PASSWORDS_URL = 'https://account.apple.com/account/manage';
