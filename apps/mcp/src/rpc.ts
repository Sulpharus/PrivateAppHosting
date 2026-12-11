// The MCP protocol over Streamable HTTP, stateless: one JSON-RPC message per POST, answered with
// JSON. No sessions, no server-initiated stream, so any Worker isolate can answer any call.

import { z } from 'zod';

export const SUPPORTED = ['2025-06-18', '2025-03-26', '2024-11-05'] as const;

export interface Principal {
  tokenId: string;
  userId: string;
  role: 'admin' | 'trusted' | 'user';
  name: string;
  scope: {
    apps: { slug: string; mode: 'read' | 'write' }[];
    records: { type: string; mode: 'read' | 'write' }[];
    builder: boolean;
  };
}

export type Content =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string };

export interface ToolResult {
  content: Content[];
  isError?: boolean;
}

export interface Tool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean; openWorldHint?: boolean; idempotentHint?: boolean };
  /** The app a token must have in its scope to see and call this tool; none: always. */
  app?: string;
  run(args: Record<string, unknown>, principal: Principal): Promise<ToolResult>;
}

const messageSchema = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
});

type Reply =
  | { jsonrpc: '2.0'; id: string | number | null; result: unknown }
  | {
      jsonrpc: '2.0';
      id: string | number | null;
      error: { code: number; message: string };
    };

const fail = (id: string | number | null, code: number, message: string): Reply => ({
  jsonrpc: '2.0',
  id,
  error: { code, message },
});

/** The tools this token may see: tools without an app, and tools of apps in its scope. */
export function visibleTools(tools: Tool[], principal: Principal): Tool[] {
  const apps = new Set(principal.scope.apps.map((a) => a.slug));
  return tools.filter((tool) => !tool.app || apps.has(tool.app));
}

export const INSTRUCTIONS =
  "MiniNode: the owner's private apps. Call `apps` first to see which apps this token may use and what their tools do. Tools are named <app>_<action>.";

/**
 * Answers one JSON-RPC message. Returns null for a notification (the caller answers 202).
 * Tool errors are results with `isError` (the model can read them); only protocol errors are
 * JSON-RPC errors.
 */
export async function handleMessage(
  raw: unknown,
  principal: Principal,
  tools: Tool[],
): Promise<Reply | null> {
  // A JSON-RPC response from the client (the server never asks for one) is acknowledged only.
  if (raw && typeof raw === 'object' && !('method' in raw) && ('result' in raw || 'error' in raw))
    return null;
  const parsed = messageSchema.safeParse(raw);
  if (!parsed.success) return fail(null, -32600, 'Invalid request');
  const { id, method, params } = parsed.data;
  if (id === undefined) return null; // notification, e.g. notifications/initialized

  switch (method) {
    case 'initialize': {
      const asked = typeof params?.protocolVersion === 'string' ? params.protocolVersion : '';
      const version = (SUPPORTED as readonly string[]).includes(asked) ? asked : SUPPORTED[0];
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: version,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'mininode', version: '0.1.0' },
          instructions: INSTRUCTIONS,
        },
      };
    }
    case 'ping':
      return { jsonrpc: '2.0', id, result: {} };
    case 'tools/list':
      return {
        jsonrpc: '2.0',
        id,
        result: {
          tools: visibleTools(tools, principal).map(
            ({ name, description, inputSchema, annotations }) => ({
              name,
              description,
              inputSchema,
              ...(annotations ? { annotations } : {}),
            }),
          ),
        },
      };
    case 'tools/call': {
      const name = typeof params?.name === 'string' ? params.name : '';
      const tool = visibleTools(tools, principal).find((t) => t.name === name);
      if (!tool) return fail(id, -32602, `Unknown tool: ${name}`);
      const args =
        params?.arguments && typeof params.arguments === 'object'
          ? (params.arguments as Record<string, unknown>)
          : {};
      try {
        return { jsonrpc: '2.0', id, result: await tool.run(args, principal) };
      } catch (error) {
        console.error(JSON.stringify({ event: 'tool_error', tool: name, error: String(error) }));
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: 'The tool failed. Try again or change the input.' }],
            isError: true,
          },
        };
      }
    }
    default:
      return fail(id, -32601, `Method not found: ${method}`);
  }
}
