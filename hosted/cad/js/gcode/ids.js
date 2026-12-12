// Pure id helpers for the G-code tables: which column a machine id belongs in, and which ids are
// ids of a saved row.

import { BUILTIN_MACHINES } from './machines.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isUuid = (v) => typeof v === 'string' && UUID.test(v);
export const isBuiltinMachineId = (v) => BUILTIN_MACHINES.some((m) => m.id === v);

/**
 * A caller's machine id to the two columns of gcode_files (at most one is set).
 * @param {string|null|undefined} id
 * @returns {{ machine_id: string|null, builtin_machine: string|null }}
 */
export function machineColumns(id) {
  if (isUuid(id)) return { machine_id: id, builtin_machine: null };
  if (isBuiltinMachineId(id)) return { machine_id: null, builtin_machine: id };
  return { machine_id: null, builtin_machine: null };
}

/** The two columns back to the caller's machine id. */
export const machineIdOf = (row) => row?.machine_id ?? row?.builtin_machine ?? null;

/** An id for a machine row: keep a uuid, otherwise (built-in copy, client id) make a new one. */
export const rowIdFor = (id, newId) => (isUuid(id) ? id : newId());

/**
 * The row saved for a G-code file: exactly the columns of gcode_files.
 * @param {{ id: string, projectId: string, name: string, machineId?: string|null, dialect: string,
 *   sizeBytes: number, createdAt: string, updatedAt: string }} f
 */
export const gcodeRow = (f) => ({
  id: f.id,
  project_id: f.projectId,
  name: f.name,
  ...machineColumns(f.machineId),
  dialect: f.dialect,
  size_bytes: f.sizeBytes,
  created_at: f.createdAt,
  updated_at: f.updatedAt,
});
