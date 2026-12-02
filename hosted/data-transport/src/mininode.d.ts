import type { Mininode } from '@mininode/sdk';

export interface MiniNodeUser {
  id: string;
  email?: string;
  user_metadata?: {
    display_name?: string;
  };
}

export interface MiniNodeConfig {
  appSlug: string;
  appName: string;
  portalUrl: string;
}

export interface RealtimeBroadcastEvent<T = unknown> {
  event: string;
  payload: T;
}

export interface RealtimeChannel {
  on<T = unknown>(
    type: 'broadcast',
    filter: { event: string },
    callback: (msg: RealtimeBroadcastEvent<T>) => void,
  ): RealtimeChannel;
  subscribe(callback?: (status: string) => void): RealtimeChannel;
  send(message: { type: 'broadcast'; event: string; payload: unknown }): Promise<string>;
  unsubscribe(): Promise<string>;
}

/** The platform client from `@mininode/sdk`. */
export type MiniNodeClient = Mininode;

export interface MiniNodeUi {
  sheet: {
    open: (
      content: Node | string,
      options?: {
        tall?: boolean;
        label?: string;
        modal?: boolean;
        onClose?: () => void;
      },
    ) => HTMLElement;
    close: () => void;
  };
  toast: (
    message: string,
    options?: {
      action?: {
        label: string;
        onClick: () => void;
      };
    },
  ) => void;
  theme: {
    get: () => 'light' | 'dark' | 'system';
    set: (value: 'light' | 'dark' | 'system') => void;
  };
  select: (button: HTMLElement) => void;
  date: {
    format: (value: string | Date) => string;
    readonly months: readonly string[];
  };
}

export type I18nParams = Record<string, string | number>;

export interface MiniNodeI18n {
  readonly ready: Promise<void>;
  readonly lang: 'de' | 'en';
  readonly locale: 'de-DE' | 'en-GB';
  t: (key: string, params?: I18nParams) => string;
  apply: (root?: Document | Element) => void;
  onChange: (cb: (lang: 'de' | 'en') => void) => () => void;
  setLang: (code: 'de' | 'en') => Promise<void>;
}

declare global {
  interface Window {
    mnui: MiniNodeUi;
    mnI18n: MiniNodeI18n;
    showDirectoryPicker?: (options?: {
      mode?: 'read' | 'readwrite';
    }) => Promise<FileSystemDirectoryHandle>;
    showSaveFilePicker?: (options?: { suggestedName?: string }) => Promise<FileSystemFileHandle>;
  }
}
