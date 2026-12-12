// Runs `analyze` and `lint` off the page. A request is { id, text, machine }; the answer carries
// the same id, so the page can drop answers to requests it has already replaced. Moves travel as
// typed arrays (transferred, not copied): a large program has hundreds of thousands of them.

import { analyzeProgram } from './analysis.js';

self.addEventListener('message', (e) => {
  const { id, text, machine } = e.data ?? {};
  try {
    const result = analyzeProgram(String(text ?? ''), machine);
    const m = result.packed;
    self.postMessage({ id, ok: true, result }, [
      m.pos.buffer,
      m.feed.buffer,
      m.line.buffer,
      m.layer.buffer,
      m.kind.buffer,
    ]);
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(err?.message ?? err) });
  }
});
