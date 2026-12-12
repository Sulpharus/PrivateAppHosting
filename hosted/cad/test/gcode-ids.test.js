import { describe, expect, it } from 'vitest';
import { gcodeRow, machineColumns, machineIdOf, rowIdFor } from '../js/gcode/ids.js';

const U = '0b9f1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4';

describe('machineColumns', () => {
  it('maps a uuid to machine_id', () => {
    expect(machineColumns(U)).toEqual({ machine_id: U, builtin_machine: null });
  });
  it('maps a built-in id to builtin_machine', () => {
    expect(machineColumns('bambu-a2l')).toEqual({ machine_id: null, builtin_machine: 'bambu-a2l' });
    expect(machineColumns('lowrider-v4-fluidnc').builtin_machine).toBe('lowrider-v4-fluidnc');
  });
  it('maps null and unknown ids to neither', () => {
    const none = { machine_id: null, builtin_machine: null };
    expect(machineColumns(null)).toEqual(none);
    expect(machineColumns(undefined)).toEqual(none);
    expect(machineColumns('machine-abc-1')).toEqual(none);
  });
  it('maps back', () => {
    expect(machineIdOf(machineColumns(U))).toBe(U);
    expect(machineIdOf(machineColumns('bambu-a2l'))).toBe('bambu-a2l');
    expect(machineIdOf(machineColumns(null))).toBeNull();
  });
});

describe('rowIdFor', () => {
  it('keeps uuids and replaces everything else', () => {
    expect(rowIdFor(U, () => 'new')).toBe(U);
    expect(rowIdFor('bambu-a2l', () => 'new')).toBe('new');
    expect(rowIdFor('machine-x-1', () => 'new')).toBe('new');
    expect(rowIdFor(undefined, () => 'new')).toBe('new');
  });
});

describe('gcodeRow', () => {
  const base = {
    id: U,
    projectId: U,
    name: 'a',
    dialect: 'bambu',
    sizeBytes: 3,
    createdAt: 't',
    updatedAt: 't',
  };
  it('keeps a built-in machine in builtin_machine', () => {
    const row = gcodeRow({ ...base, machineId: 'bambu-a2l' });
    expect(row.builtin_machine).toBe('bambu-a2l');
    expect(row.machine_id).toBeNull();
    expect(Object.keys(row).sort()).toEqual([
      'builtin_machine',
      'created_at',
      'dialect',
      'id',
      'machine_id',
      'name',
      'project_id',
      'size_bytes',
      'updated_at',
    ]);
  });
  it('keeps a custom machine in machine_id', () => {
    expect(gcodeRow({ ...base, machineId: U }).machine_id).toBe(U);
  });
});
