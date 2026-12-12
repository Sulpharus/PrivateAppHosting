// Programs whose last save failed when the workspace closed (offline, storage error). They stay
// here, per project, until the workspace mounts again for that project, which shows the text as
// an unsaved draft and saves it again. Only for this page: a reload loses them, so the workspace
// asks before the page unloads with unsaved changes.

/**
 * @typedef {{ fileId: string|null, name: string, text: string, machineId: string, dialect: string }} Draft
 */

/** @type {Map<string, Draft>} */
const drafts = new Map();

/** @param {string} projectId @param {Draft} draft */
export function keepDraft(projectId, draft) {
  drafts.set(projectId, { ...draft });
}

/** @param {string} projectId */
export const hasDraft = (projectId) => drafts.has(projectId);

/** The project's draft, removed from the store (the workspace keeps it again if it fails again). */
export function takeDraft(projectId) {
  const d = drafts.get(projectId) ?? null;
  drafts.delete(projectId);
  return d;
}

/**
 * What a closing workspace keeps: nothing when there was nothing to save or the final save took
 * it, else the text as it was when the workspace closed. `fileId` is the id the file has now (an
 * earlier save of a new program may have given it one).
 * @param {Draft | null} snapshot @param {boolean} saved @param {string|null} fileId
 * @returns {Draft | null}
 */
export function leftoverDraft(snapshot, saved, fileId) {
  if (!snapshot || saved) return null;
  return { ...snapshot, fileId: fileId ?? snapshot.fileId };
}
