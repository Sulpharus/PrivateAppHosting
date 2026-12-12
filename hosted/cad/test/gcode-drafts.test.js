import { describe, expect, it } from 'vitest';
import { hasDraft, keepDraft, leftoverDraft, takeDraft } from '../js/gcode/drafts.js';

const snap = {
  fileId: null,
  name: 'Teil',
  text: 'G0 X1\n',
  machineId: 'bambu-a2l',
  dialect: 'bambu',
};

describe('leftoverDraft', () => {
  it('keeps nothing when nothing was unsaved or the save worked', () => {
    expect(leftoverDraft(null, false, null)).toBeNull();
    expect(leftoverDraft(snap, true, 'f1')).toBeNull();
  });
  it('keeps the text of a failed save with the id the file has now', () => {
    expect(leftoverDraft(snap, false, null)).toEqual(snap);
    expect(leftoverDraft(snap, false, 'f1')).toEqual({ ...snap, fileId: 'f1' });
    expect(leftoverDraft({ ...snap, fileId: 'f0' }, false, null)?.fileId).toBe('f0');
  });
});

describe('draft store', () => {
  it('keeps one draft per project and hands it out once', () => {
    keepDraft('p1', snap);
    keepDraft('p2', { ...snap, text: 'M5\n' });
    expect(hasDraft('p1')).toBe(true);
    expect(takeDraft('p1')).toEqual(snap);
    expect(hasDraft('p1')).toBe(false);
    expect(takeDraft('p1')).toBeNull();
    expect(takeDraft('p2')?.text).toBe('M5\n');
  });
  it('copies the draft, so later changes to the snapshot do not leak in', () => {
    const s = { ...snap };
    keepDraft('p3', s);
    s.text = 'changed';
    expect(takeDraft('p3')?.text).toBe('G0 X1\n');
  });
});
