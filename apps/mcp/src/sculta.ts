// Sculta for agents (ADR 0035): the same engine and rules the app uses (hosted/sculta), run in
// the Worker. Pure computation: no user data is read or written, so a token needs the app in its
// scope and nothing else. The WebAssembly module is passed in (Workers import it as a module).

import { z } from 'zod';
// The app's own code: one engine loader, one set of verified rules.
import { RECIPES, scriptRules, TOPICS } from '../../../hosted/sculta/js/agent.js';
import {
  describeRun,
  exportAll,
  getEngine,
  renderView,
  runScript,
  UNITS,
  VIEWS,
} from '../../../hosted/sculta/js/engine.js';
import type { Content, Tool } from './rpc.ts';
import { failure, parse } from './tools.ts';

const MAX_SCRIPT = 50_000;
/** Text exports go back inline; anything larger belongs in the app. */
const MAX_EXPORT_CHARS = 120_000;

const script = z.string().min(1).max(MAX_SCRIPT);
const unit = z.enum(UNITS as [string, ...string[]]).default('mm');

interface SculptEngine {
  spec(): string;
  specTopic(topic: string): string;
}

export function scultaTools(wasm: () => WebAssembly.Module | Promise<WebAssembly.Module>): Tool[] {
  const engine = async (): Promise<SculptEngine> => getEngine(await wasm());

  return [
    {
      name: 'sculta_help',
      description:
        'Sculta-Pipe reference: verified rules, recipes and the language spec. Read it once before writing a script. With `topic` (deform, curves, uv, remesh, scene) the spec of that area.',
      inputSchema: {
        type: 'object',
        properties: { topic: { type: 'string', enum: TOPICS } },
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true },
      app: 'sculta',
      async run(args) {
        const input = parse(
          z.object({ topic: z.enum(TOPICS as [string, ...string[]]).optional() }),
          args,
        );
        if (!input.ok) return input.result;
        const eng = await engine();
        if (input.value.topic)
          return { content: [{ type: 'text', text: eng.specTopic(input.value.topic) }] };
        return {
          content: [
            {
              type: 'text',
              text: `${scriptRules({ unit: 'mm' })}\n\nLanguage reference of the engine:\n${eng.spec()}\n\n${RECIPES}`,
            },
          ],
        };
      },
    },
    {
      name: 'sculta_run',
      description:
        'Evaluate a COMPLETE Sculta-Pipe script in a fresh strict session. Returns the engine report (parts, sizes, volume, lint) and a PNG render. Engine errors name the fix: correct the script and call again.',
      inputSchema: {
        type: 'object',
        properties: {
          script: { type: 'string', description: 'The whole script, starting with units("mm").' },
          unit: { type: 'string', enum: UNITS, default: 'mm' },
          view: { type: 'string', enum: VIEWS, default: 'iso' },
        },
        required: ['script'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
      app: 'sculta',
      async run(args) {
        const input = parse(
          z.object({ script, unit, view: z.enum(VIEWS as [string, ...string[]]).default('iso') }),
          args,
        );
        if (!input.ok) return input.result;
        await engine();
        const result = await runScript(input.value.script, { unit: input.value.unit });
        if (!result.ok) return failure(`The engine rejected the script: ${result.error}`);
        try {
          const png = renderView(result, { view: input.value.view });
          const content: Content[] = [{ type: 'text', text: describeRun(result) }];
          if (png)
            content.push({
              type: 'image',
              data: Buffer.from(png).toString('base64'),
              mimeType: 'image/png',
            });
          return { content };
        } finally {
          result.session.free();
        }
      },
    },
    {
      name: 'sculta_export',
      description:
        'Export the script as text: `svg` (technical drawing) or `obj` (mesh). For GLB, STL, STEP and 3MF the person uses the Sculta app, which also keeps the project.',
      inputSchema: {
        type: 'object',
        properties: {
          script: { type: 'string' },
          format: { type: 'string', enum: ['svg', 'obj'] },
          unit: { type: 'string', enum: UNITS, default: 'mm' },
        },
        required: ['script', 'format'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
      app: 'sculta',
      async run(args) {
        const input = parse(z.object({ script, unit, format: z.enum(['svg', 'obj']) }), args);
        if (!input.ok) return input.result;
        await engine();
        const result = await runScript(input.value.script, { unit: input.value.unit });
        if (!result.ok) return failure(`The engine rejected the script: ${result.error}`);
        try {
          const bytes: Uint8Array = exportAll(result, input.value.format);
          const out = new TextDecoder().decode(bytes);
          if (out.length > MAX_EXPORT_CHARS)
            return failure(
              `The ${input.value.format} export is ${out.length} characters, too large to send here. Open the script in the Sculta app to export it.`,
            );
          return { content: [{ type: 'text', text: out }] };
        } finally {
          result.session.free();
        }
      },
    },
  ];
}
