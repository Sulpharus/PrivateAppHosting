// Orbit camera projection for the toolpath view. Pure, tested in test/gcode-projection.test.js.
// Z is up. Orthographic: `zoom` is pixels per millimetre. Angles are in degrees.
//   yaw 0, pitch 0   front view (camera at -Y, +X right)
//   yaw 90, pitch 0  right view (camera at +X)
//   pitch 90         top view (+X right, +Y up on screen)

/**
 * @typedef {{ yaw: number, pitch: number, zoom: number, target: number[] }} Camera
 * @typedef {{ x: number, y: number, depth: number }} Projected
 */

export const VIEW_PRESETS = {
  iso: { yaw: 40, pitch: 30 },
  top: { yaw: 0, pitch: 90 },
  front: { yaw: 0, pitch: 0 },
  right: { yaw: 90, pitch: 0 },
};

const RAD = Math.PI / 180;

/**
 * Screen basis of a camera: `r` right, `u` up, `f` the direction the camera looks along.
 * @param {Camera} cam
 */
export function basis(cam) {
  const sy = Math.sin(cam.yaw * RAD);
  const cy = Math.cos(cam.yaw * RAD);
  const sp = Math.sin(cam.pitch * RAD);
  const cp = Math.cos(cam.pitch * RAD);
  return {
    r: [cy, sy, 0],
    u: [-sy * sp, cy * sp, cp],
    f: [-sy * cp, cy * cp, -sp],
  };
}

/**
 * @param {number[]} p point in mm
 * @param {Camera} cam
 * @param {{ w: number, h: number }} size canvas size in CSS pixels
 * @returns {Projected} screen position (y down) and distance along the view direction
 */
export function project(p, cam, size) {
  return projectWith(p, cam, size, basis(cam));
}

/** Same as `project` with a precomputed basis, for loops. @param {ReturnType<typeof basis>} b */
export function projectWith(p, cam, size, b) {
  const dx = p[0] - cam.target[0];
  const dy = p[1] - cam.target[1];
  const dz = p[2] - cam.target[2];
  return {
    x: size.w / 2 + cam.zoom * (b.r[0] * dx + b.r[1] * dy + b.r[2] * dz),
    y: size.h / 2 - cam.zoom * (b.u[0] * dx + b.u[1] * dy + b.u[2] * dz),
    depth: b.f[0] * dx + b.f[1] * dy + b.f[2] * dz,
  };
}
