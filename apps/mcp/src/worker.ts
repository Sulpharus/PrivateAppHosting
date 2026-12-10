// Entry point: the Sculta engine is imported as a WebAssembly module (Workers cannot compile
// bytes at run time) and handed to the tools.
import wasm from '../../../hosted/sculta/vendor/sculta.wasm';
import { createApp, type McpEnv, supabaseDeps } from './app.ts';
import { scultaTools } from './sculta.ts';

const appTools = scultaTools(() => wasm);
const app = createApp((env) => supabaseDeps(env, appTools));

export default { fetch: app.fetch } satisfies ExportedHandler<McpEnv>;
