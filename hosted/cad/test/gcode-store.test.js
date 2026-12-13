import { describe, expect, it } from 'vitest';
import { createStore, gcodePath } from '../js/store.js';

const P = '11111111-2222-4333-8444-555555555555';
const F = '0b9f1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4';

/** In-memory tables and files; `failUpsert` makes gcode_files upserts throw. */
function fakeMn() {
  /** @type {Map<string, Map<string, any>>} */
  const tables = new Map();
  const files = new Map();
  const state = { failUpsert: false, removed: /** @type {string[]} */ ([]) };
  const table = (name) => {
    if (!tables.has(name)) tables.set(name, new Map());
    const rows = /** @type {Map<string, any>} */ (tables.get(name));
    return {
      newId: () => F,
      list: async () => [...rows.values()],
      get: async (id) => rows.get(id) ?? null,
      upsert: async (row) => {
        if (name === 'gcode_files' && state.failUpsert) throw new Error('offline');
        rows.set(row.id, structuredClone(row));
      },
      remove: async (id) => {
        rows.delete(id);
      },
    };
  };
  return {
    state,
    files,
    table,
    kv: { get: async () => null, set: async () => {} },
  };
}

function setup() {
  const fake = fakeMn();
  const mn = {
    table: fake.table,
    kv: fake.kv,
    files: {
      upload: async (path, blob) => {
        fake.files.set(path, await blob.text());
      },
      remove: async (path) => {
        fake.state.removed.push(path);
        fake.files.delete(path);
      },
      list: async () => [],
      url: async () => '',
    },
  };
  return { fake, store: createStore(mn) };
}

const save = (store, dialect, text = 'G0 X1\n') =>
  store.saveGcode({ id: F, projectId: P, name: 'Teil', machineId: null, dialect, text });

describe('saveGcode', () => {
  it('keeps the file when the dialect changes within the same extension', async () => {
    const { fake, store } = setup();
    await save(store, 'marlin');
    expect(gcodePath(P, F, 'marlin')).toBe(gcodePath(P, F, 'klipper'));
    await save(store, 'klipper', 'G0 X2\n');
    expect(fake.files.get(gcodePath(P, F, 'klipper'))).toBe('G0 X2\n');
    expect(fake.state.removed).toEqual([]);
  });

  it('removes only the old object when the extension changes', async () => {
    const { fake, store } = setup();
    await save(store, 'marlin');
    await save(store, 'fluidnc', 'G0 X3\n');
    const oldPath = gcodePath(P, F, 'marlin');
    const newPath = gcodePath(P, F, 'fluidnc');
    expect(oldPath).not.toBe(newPath);
    expect(fake.state.removed).toEqual([oldPath]);
    expect(fake.files.get(newPath)).toBe('G0 X3\n');
    expect(fake.files.has(oldPath)).toBe(false);
  });

  it('removes nothing when the row cannot be saved', async () => {
    const { fake, store } = setup();
    await save(store, 'marlin');
    fake.state.failUpsert = true;
    await expect(save(store, 'fluidnc', 'G0 X4\n')).rejects.toThrow('offline');
    expect(fake.state.removed).toEqual([]);
    // The row still points at the old object, which is still there.
    expect(fake.files.get(gcodePath(P, F, 'marlin'))).toBe('G0 X1\n');
  });
});
