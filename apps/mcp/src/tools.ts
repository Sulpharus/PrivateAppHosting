// The tools. A small core (`apps`) is always there; an app's tools appear only when the token's
// scope names that app, so the model sees exactly what it may use and nothing else.

import type { z } from 'zod';
import type { Principal, Tool } from './rpc.ts';

export interface AppInfo {
  slug: string;
  name: string;
  description: string;
}

export interface Directory {
  /** Name and description of the apps with these slugs. */
  describe(slugs: string[]): Promise<AppInfo[]>;
}

const text = (value: string) => ({ content: [{ type: 'text' as const, text: value }] });
export const failure = (value: string) => ({ ...text(value), isError: true });

/** Parses tool input; the first problem becomes the answer, so the model can fix its call. */
export function parse<T extends z.ZodType>(schema: T, args: unknown) {
  const result = schema.safeParse(args);
  if (result.success) return { ok: true as const, value: result.data as z.infer<T> };
  const issue = result.error.issues[0];
  return {
    ok: false as const,
    result: failure(`Invalid input: ${issue?.path.join('.') || 'arguments'}: ${issue?.message}`),
  };
}

/** `apps`: what this token may use. The apps' own tools are listed next to them. */
export function coreTools(directory: Directory, appTools: () => Tool[]): Tool[] {
  return [
    {
      name: 'apps',
      description:
        'List the MiniNode apps this token may use, with access (read or write) and the tools each one has. Call this first.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true },
      async run(_args, principal: Principal) {
        const slugs = principal.scope.apps.map((a) => a.slug);
        const info = new Map((await directory.describe(slugs)).map((a) => [a.slug, a]));
        if (slugs.length === 0)
          return text('This token has no apps. The owner adds them under Dein Konto → Agenten.');
        const tools = appTools();
        return text(
          principal.scope.apps
            .map((entry) => {
              const app = info.get(entry.slug);
              const names = tools.filter((t) => t.app === entry.slug).map((t) => t.name);
              return `- ${entry.slug} (${app?.name ?? entry.slug}, ${entry.mode}): ${app?.description ?? ''}${
                names.length ? ` Tools: ${names.join(', ')}.` : ' No agent tools yet.'
              }`;
            })
            .join('\n'),
        );
      },
    },
  ];
}
