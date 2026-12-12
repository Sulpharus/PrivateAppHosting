import { describe, expect, it } from 'vitest';
import { project, VIEW_PRESETS } from '../js/gcode/projection3d.js';

const size = { w: 800, h: 600 };
const cam = (o = {}) => ({ yaw: 0, pitch: 90, zoom: 1, target: [10, 20, 5], ...o });

describe('project', () => {
  it('puts the target in the canvas centre', () => {
    for (const c of [cam(), cam({ yaw: 40, pitch: 30 }), cam({ pitch: 0 })]) {
      const p = project([10, 20, 5], c, size);
      expect(p.x).toBeCloseTo(400, 9);
      expect(p.y).toBeCloseTo(300, 9);
      expect(p.depth).toBeCloseTo(0, 9);
    }
  });

  it('top view: +X goes right, +Y goes up (smaller screen y)', () => {
    const c = cam();
    const o = project([10, 20, 5], c, size);
    const px = project([11, 20, 5], c, size);
    const py = project([10, 21, 5], c, size);
    expect(px.x).toBeGreaterThan(o.x);
    expect(px.y).toBeCloseTo(o.y, 9);
    expect(py.y).toBeLessThan(o.y);
    expect(py.x).toBeCloseTo(o.x, 9);
  });

  it('front view: +Z goes up, +X right', () => {
    const c = cam({ pitch: 0 });
    const o = project([10, 20, 5], c, size);
    expect(project([10, 20, 6], c, size).y).toBeLessThan(o.y);
    expect(project([11, 20, 5], c, size).x).toBeGreaterThan(o.x);
  });

  it('zoom doubles screen distances', () => {
    const a = project([14, 23, 9], cam({ yaw: 30, pitch: 40, zoom: 2 }), size);
    const b = project([14, 23, 9], cam({ yaw: 30, pitch: 40, zoom: 4 }), size);
    expect(b.x - 400).toBeCloseTo(2 * (a.x - 400), 9);
    expect(b.y - 300).toBeCloseTo(2 * (a.y - 300), 9);
  });

  it('a point further along the view direction has a larger depth', () => {
    // top view looks down: lower Z is further away
    const c = cam();
    expect(project([10, 20, 0], c, size).depth).toBeGreaterThan(
      project([10, 20, 9], c, size).depth,
    );
    // front view looks along +Y
    const f = cam({ pitch: 0 });
    expect(project([10, 30, 5], f, size).depth).toBeGreaterThan(
      project([10, 10, 5], f, size).depth,
    );
  });

  it('yaw 90, pitch 0 looks from +X along -X', () => {
    const c = cam({ yaw: 90, pitch: 0 });
    expect(project([0, 20, 5], c, size).depth).toBeGreaterThan(project([20, 20, 5], c, size).depth);
    expect(project([10, 21, 5], c, size).x).toBeGreaterThan(400);
  });

  it('has presets for the four views', () => {
    expect(Object.keys(VIEW_PRESETS).sort()).toEqual(['front', 'iso', 'right', 'top']);
    expect(VIEW_PRESETS.top.pitch).toBe(90);
  });
});
