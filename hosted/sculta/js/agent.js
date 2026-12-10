// The AI loop. The model writes Sculta-Pipe; the engine is the judge. A script the engine rejects
// goes back to the model with the engine's own error (which names the fix), up to `maxRounds`
// times, so the person only ever sees a script that ran. Pure functions plus one loop with the
// model and the engine injected: tested with a fake model and the real engine (test/agent.test.js).

export const TOPICS = ['deform', 'curves', 'uv', 'remesh', 'scene'];

/** The system prompt: rules for working with the engine, the engine's own spec, working recipes. */
/** The rules for writing a script: verified against the engine, shared by the app and the MCP server. */
export function scriptRules({ unit }) {
  return `Rules for the script:
- The project unit is ${unit}. Start with units("${unit}") and give every size in ${unit}. Z is up; the build plate is z = 0 (use z0=0 on printable parts).
- Name each real part (flange = ..., lid = ...). Helpers and cutters start with an underscore (_hole = ...) and stay out of the result.
- Put sizes in scalars at the top (w = 40, t = 4) so the person can change them. Use def and list comprehensions for repeats; batch holes with cut(cyl(..), at=[...]).
- A cutter is longer than the part it cuts (a 4 thick plate gets a 10 long cylinder), or the cut leaves a skin.
- Parts you join with add() overlap by about 0.02 or more instead of touching on a plane.
- bevel before shell. Use segs=64 on measured bores and cylinders. Walls of printable parts stay at least 1.2 ${unit === 'mm' ? 'mm' : 'units'} thick.
- Give parts a material with mat("name", color=(r,g,b), metallic=, roughness=) so the preview reads well.
- Never boolean-merge separate parts just to show them together; they are shown and exported together anyway.
- Selectors are words (vertical, top_rim, bottom_rim, outer_rim, sharp, all; top, bottom, sides), never vertex or edge numbers.
- Order of transforms: write prim(...) | rot(...) | move(x,y,z). Never prim(..., at=(x,y,z)) | rot(...): that turns the part around the world origin and detaches it from its neighbours.
- Several parts of one assembly are separate named parts in their assembled positions (not merged), so each can be exported and moved on its own.
- on(base, gap=0) sets only Z: the part's lowest point goes to the top of base (plus gap); its X and Y stay, so add | move(x, y, 0) to centre it.
- A bolt circle: cut(cyl(r, h), at=[(R*cos(2*pi*i/n), R*sin(2*pi*i/n), 0) for i in range(n)]). A hexagon is cyl(r, h, segs=6).
- A meshing gear pair: gear(z1, module=m, ...) and gear(z2, module=m, ...) at centre distance m*(z1+z2)/2, the second rotated 180/z2 degrees about Z when z2 is even and 0 when odd.
- thread(r_minor, r_major, pitch, turns) overlaps its shank by 0.02 or more when added to a head; use align_z0 to place it.
- Translucent material: alpha= (blending) or transmission= with ior= (glass, water); glowing: emissive=(r,g,b), emissive_strength=. Colours are sRGB 0..1. There are no image textures.
- Check a fit with a bare statement: clearance(a, b) (minimum distance), section(part, z) (loops and area of a slice), features(part) (planes, bores, wall thickness). The answer comes back in the engine report.
- An open sheet needs solidify(t) before booleans; remesh(voxel_size=) heals a leaky closed shell; bisect(normal=, offset=) splits a solid with a flat cap. They are in the deform and remesh topics.
- These do NOT exist: assert, stdlib, loading files, .blend, image textures, FBX. Do not use them.
- Comments start with # and use plain ASCII; there are no imports and no files.`;
}

/** Scripts that run, to copy from. */
export const RECIPES = `Recipes that run:
\`\`\`sculta
units("mm")
flange = box(40, 20, 4)
  | mat("steel", color=(0.6, 0.7, 0.8), metallic=0.9, roughness=0.3)
  | cut(cyl(5, 10, segs=64))
  | cut(cyl(2.5, 10, segs=48), at=[(-15,-6,0), (-15,6,0), (15,-6,0), (15,6,0)])
\`\`\`
\`\`\`sculta
units("mm")
_body = cyl(18, 40, segs=64, z0=0) | shell(2, open_top=true)
_handle = arc_tube(center=(17, 0, 20), rx=10, rz=11, start=-85, end=85, r=3)
mug = _body | add(_handle)
  | mat("terracotta", color=(0.72, 0.36, 0.24), roughness=0.7)
\`\`\``;

/** The system prompt: rules for working with the engine, the engine's own spec, working recipes. */
export function buildSystem({ spec, unit }) {
  return `You are the modelling assistant inside Sculta, a 3D CAD app. You build and change parts by writing Sculta-Pipe scripts. The engine (pure Rust, in the browser) evaluates them strictly and watertight, so what you write either runs or comes back with an error that names the fix.

How you answer:
1. One or two short sentences for the person: what the part is and the key sizes. Plain text, no Markdown, no lists.
2. Then exactly one fenced block \`\`\`sculta with the COMPLETE script. It replaces the current script, so keep everything that should stay and change only what was asked. Never return a fragment, never several blocks.
3. A question, or something the engine cannot do: answer in text and return no block.
4. Need syntax for an advanced operation? Answer with only the line TOPIC: <name> and you get the reference back. Topics: deform (solidify, bend, twist, taper, curve, lattice), curves (bezier, nurbs, sweep, extrude2d with holes), uv (smooth, flat, unwrap, decimate), remesh (remesh, bisect), scene (several parts, pivots).

${scriptRules({ unit })}

If you get "The engine rejected the script", fix exactly that and answer again with the full script and the usual short text. The error text suggests the right function names.

Language reference of the installed engine:
${spec}

${RECIPES}`;
}

/** The last fenced code block of a reply (any fence), or null. */
export function extractScript(text) {
  const blocks = [...String(text ?? '').matchAll(/```[a-zA-Z0-9_-]*\s*\n([\s\S]*?)```/g)];
  const last = blocks.at(-1);
  const code = last?.[1]?.trim();
  return code ? code : null;
}

/** The reply without code blocks, for showing it to the person. */
export function stripCode(text) {
  return String(text ?? '')
    .replace(/```[a-zA-Z0-9_-]*\s*\n[\s\S]*?```/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** `TOPIC: curves` answers: the topics asked for (known ones only). */
export function extractTopics(text) {
  const found = new Set();
  for (const match of String(text ?? '').matchAll(/^\s*TOPIC:\s*([a-z]+)/gim)) {
    const name = match[1].toLowerCase();
    if (TOPICS.includes(name)) found.add(name);
  }
  return [...found];
}

/**
 * The last turns of a chat as provider messages: no error placeholders, starting with the person,
 * strictly alternating (providers reject two turns of one role in a row).
 */
export function cleanHistory(history) {
  const out = [];
  for (const m of history.filter((h) => !(h.failed && !h.script)).slice(-8)) {
    const last = out.at(-1);
    if (last?.role === m.role) last.content += `\n${m.text}`;
    else out.push({ role: m.role, content: m.text });
  }
  while (out[0]?.role === 'assistant') out.shift();
  if (out.at(-1)?.role === 'user') out.pop(); // the new request follows as a user turn
  return out;
}

/** The turn that carries the current script and the person's request. */
export function userTurn({ script, request, lang }) {
  const code = script?.trim()
    ? `\`\`\`sculta\n${script.trim()}\n\`\`\``
    : '(empty: start a new part)';
  return [
    `Current script:\n${code}`,
    `Request: ${request}`,
    lang === 'en' ? 'Answer in English.' : 'Antworte auf Deutsch (informell, du).',
  ].join('\n\n');
}

/**
 * One request of the person.
 *   chat(messages) → text            the model (mn.ai.chat with the system prompt)
 *   run(script)    → { ok, error }   the engine (js/engine.js runScript)
 *   topic(name)    → text            the engine's reference for a topic
 * Resolves `{ reply, script, result, error, rounds }`: `result` is the successful run of `script`
 * (null when there is no script or every round failed, then `error` says why).
 */
export async function runAgent({
  chat,
  run,
  topic,
  history = [],
  script,
  request,
  lang = 'de',
  maxRounds = 3,
  onStep = () => {},
}) {
  const messages = [
    ...cleanHistory(history),
    { role: 'user', content: userTurn({ script, request, lang }) },
  ];
  let lastScript = null;
  let lastError = null;
  let lastReply = '';
  let attempts = 0;

  // Reference lookups do not count as attempts; they are capped separately by the step limit.
  for (let round = 1; round <= maxRounds + 4; round++) {
    onStep({ round, phase: 'model' });
    const text = await chat(messages);
    messages.push({ role: 'assistant', content: text });

    const topics = extractTopics(text);
    if (topics.length && !extractScript(text)) {
      const reference = topics.map((name) => `# ${name}\n${topic(name)}`).join('\n\n');
      messages.push({
        role: 'user',
        content: `Reference:\n${reference}\n\nNow answer the request.`,
      });
      continue;
    }

    lastReply = stripCode(text);
    const candidate = extractScript(text);
    if (!candidate)
      return { reply: lastReply, script: null, result: null, error: null, rounds: round };

    lastScript = candidate;
    attempts++;
    onStep({ round, phase: 'engine' });
    const result = await run(candidate);
    if (result.ok) {
      return { reply: lastReply, script: candidate, result, error: null, rounds: round };
    }
    lastError = result.error;
    messages.push({
      role: 'user',
      content: `The engine rejected the script:\n${result.error}\n\nFix exactly that. Answer with the short text and the COMPLETE corrected script.`,
    });
    if (attempts >= maxRounds) break;
  }
  return { reply: lastReply, script: lastScript, result: null, error: lastError, rounds: attempts };
}
