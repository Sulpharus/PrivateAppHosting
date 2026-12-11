// Test doubles shared by the proxy tests.
import type { UserKeys } from './index.ts';

/** No person has an own key (and the feature is on). */
export const noKeys: UserKeys = {
  enabled: true,
  list: async () => [],
  put: async () => {},
  remove: async () => {},
  get: async () => null,
};
