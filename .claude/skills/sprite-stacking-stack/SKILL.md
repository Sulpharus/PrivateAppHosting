---
name: sprite-stacking-stack
description: Plan 3D-authored, animated, destructible sprite-stacking assets, sprite sheets, web scenes or videos with the wrong-nebula stack (Sculta, BoneDry, Flareup). Use when a task asks for sprite-stacking, Z-slice strips, multi-angle sprite sheets, or a CAD -> rig -> destruction -> sprite pipeline. Only the Sculta stage runs inside MiniNode; BoneDry and Flareup are native tools that must be installed separately.
---

> Source: <https://github.com/wrong-nebula/skills> (`skills/sprite-stacking-stack/SKILL.md`, MIT,
> (c) 2026 wrong-nebula), copied with these changes: the front matter says which stage runs in
> MiniNode, and the note below. Upstream names the Sculta file extension `.forma`; current Sculta
> reads `.sculta` scripts.
>
> **In MiniNode:** Stage 1 works (`hosted/sculta`, skill `sculta`: scripts, `--strict` checks,
> GLB export of assemblies and single parts). Stages 2 to 4 need the native `bonedry` and
> `flareup` binaries, ffmpeg and a renderer, which neither the app nor a cloud session has. To
> offer them to the person, produce the Stage 1 files (assembled `.glb` and one `.glb` per part),
> and give the commands for the rest.

# Sprite-Stacking Creative Stack (`sculta · bonedry · flareup`)

Author anything in real 3D CAD, animate it with linted kinematics, break or ignite it with deterministic physics, and output crisp sprite-stacked assets for **games, interactive web apps, GIFs, or 60fps video**.

Works out of the box in **Claude Code** (`.claude/skills/sprite-stacking-stack/SKILL.md`), **Codex** (`.codex/skills/sprite-stacking-stack/SKILL.md`), and **Antigravity** (`.agents/skills/sprite-stacking-stack/SKILL.md`).

```text
Sculta (.forma) ──► BoneDry (.bd) ──► Flareup (.fp) ──► Sprite-Stacker / Renderer
 watertight 3D       rig & motion      fracture, RBD     slice strips · sheets ·
 CAD assemblies      (optional)        & pyro (opt.)     interactive web · MP4/GIF
```

## Choose Only the Stages You Need

Every stage is composable—skip stages your target doesn't need:

| What you're building | Stages | Typical output |
| :--- | :--- | :--- |
| Static prop / vehicle / building | `Sculta` → `Sprite-Stack` | Vertical Z-slice strip PNG + JSON (`sprite-stacking` runtime), isometric PNG |
| Animated character / creature / machine | `Sculta` → `BoneDry` → `Sprite-Stack` | Animated slice strips, multi-angle sprite sheets, interactive Canvas/WebGL viewer |
| Destructible prop / wall / crate | `Sculta` → `Flareup` → `Sprite-Stack` | Fracture states, rubble sheets, VAT 3.0 + `.glb`, interactive shatter toy |
| Full dynamic scene / showcase reel | `Sculta` + `BoneDry` + `Flareup` → `Sprite-Stack` | Interactive web scene, looping GIF, or 1080p60 MP4 (+ optional procedural SFX) |

## Prerequisites

Discover installed tools first (check `$PATH` or local release builds):

- **Sculta** (`sculta` or `forma`, [wrong-nebula/sculta](https://github.com/wrong-nebula/sculta)) — watertight 3D CAD & `.glb` export.
- **BoneDry ≥ 0.2.0** (`bonedry`, [wrong-nebula/bonedry](https://github.com/wrong-nebula/bonedry)) — rigging, IK, `jiggle_bone`, `polish_motion`, strict swept-collision/LDLJ lint.
- **Flareup** (`flareup` + `flareup-core`/`flareup-export`/`flareup-fracture`) — watertight Voronoi fracture, `rbd_bodies` disassembly, VAT 3.0 EXRs, and volumetric pyro flipbooks.
- **Output toolchain** as needed: Rust (`cargo`) or Node/HTML5 Canvas/WebGL for rendering, `ffmpeg` if encoding GIF/MP4.

---

## Stage 1 — Watertight 3D CAD (`sculta`)

Design models in `.forma` with clear silhouettes that read well at low pixel resolutions, and export named parts with `--scene --strict` (`WT=ok NM=0 B=0`):

```bash
sculta eval --strict --scene assets/model.forma --out assets/glb/model.glb
sculta eval assets/model.forma --out assets/previews/model_4view.png
```

### Rules That Prevent Broken Geometry
1. **Transform order (no floating parts):** Always write `prim(...) | rot(...) | move(x,y,z)` — never `prim(..., at=(x,y,z)) | rot(...)`, which rotates around the world origin `(0,0,0)` and detaches pieces.
2. **Design for disassembly when things break:**
   - Brittle monoliths (stone, concrete, glass, ice, ceramics): export a single watertight solid for Voronoi fracture.
   - Multi-part assemblies (vehicles, machines, furniture, buildings, robots): export **both** the assembled `.glb` **and** individual watertight part `.glb` files (`assets/parts/*.glb`) in their assembled rest positions so Flareup `rbd_bodies` breaks them into authentic pieces instead of abstract Voronoi chunks.
3. **Syntax & visual gate:** Use `#` comments and ASCII `-`, remove unused named intermediates under `--scene`, and visually inspect 4-view `.png` previews before rigging or slicing.

---

## Stage 2 — Articulated Rigging & Motion (`bonedry >= 0.2.0`)

Rig `.glb` assemblies with real joints, secondary follow-through, and strict lint (`bonedry eval` resolves paths relative to the `.bd` script's directory):

```text
units("m")
asm = load("../assets/glb/model.glb")

rig = asm
  | rig_from_parts(root="base", name="asset", density=2500)
  | joint("hinge_1", parent="base", child="arm", type="hinge", anchor=(0,0,0.8), axis=(0,0,1), range=(-60,60))
  | contact_exclude("decal", "base")

clip = rig
  | animate(name="cycle", duration=0.60, fps=60, loop=true)
  | actuate("hinge_1", from=-25, to=25, ease="smoothstep", cyclic=true)
  | jiggle_bone("arm", stiffness=95, damping=6.5)
  | smooth(halflife=0.025)
  | polish_motion(passes=3)
  | lint(swept_collision=true, ldlj=true)

export(rig, clip, out=["out/cycle.glb"])
```

### Rigging & Decoding Rules
1. **Pass `--strict --deny-warnings`:** When layering `jiggle_bone(...)` on looping clips, follow with `smooth(halflife=0.025..0.04)` and `polish_motion(passes=3..4)` to eliminate loop-seam jerk (`LDLJ`).
2. **Coordinate contract:** BoneDry exports each part as a direct root child with rest-space vertices and `(T, R)` tracks in glTF `+Y`-up. Convert to canonical `+Z`-up via `pos(x, -z, y)` and `quat(qx, -qz, qy, qw)`, then evaluate `p_anim = R * p_rest + T`.

---

## Stage 3 — Destruction, Physics & Pyro (`flareup`)

### 3A. Fracture vs. Mechanical Disassembly
- **Brittle solids:** `fracture(mode="impact_voronoi", jagged=0.0, ...)` — planar exact Voronoi guarantees `NM=0 B=0` watertight shards and machine-precision volume conservation even on stepped/concave meshes. Add invisible `collider(...)` walls if debris should stay inside a tile, stage, or away from actors.
- **Multi-part assemblies:** `rbd_bodies([part_a, part_b, ...]) | rbd_sim(frames=240, fps=60, gravity=-9.81, ground_z=0.0, ...)` — real part-by-part separation, tumbling, and settling.

### 3B. Secondary Blast Reactions (Debris Reacting to Later Explosions)
To make already-settled debris react to a later shockwave, run a Stage-2 `flareup_fracture::simulate_rbd_with_stats` on the settled shard meshes:
- Bake each shard's vertices into its Stage-1 resting pose (`p_s1 = piv0 + q0 * (p - piv0) + dp0`).
- Place `blast.at.z` slightly **below ground** (e.g. `z = -0.8m`) under the explosion so `offset = rest_pivot - blast.at` points **upward and outward**, lifting debris off the floor instead of pinning it down.
- Compose Stage-2 seamlessly at `frame 0` (`dp2 = 0, q2 = IDENTITY`).

### 3C. Native-Framerate Volumetric Pyro
Bake smoke/fire flipbooks at the **target output FPS** (e.g. `64f` 8×8 or `36f` 6×6 at 60fps using `advect_reflect`) so playback is `1:1` smooth rather than stretched.

### Critical VAT 3.0 Coordinate Rule (Prevents Floating Debris!)
Flareup exports `vat_pos.exr` and `vat_rot.exr` in **glTF `+Y`-up** (`"target": "gltf"` in `vat.json`). Always convert both displacement and quaternion into `+Z`-up before applying them:

```rust
let dp = Vec3::new(exr_r, -exr_b, exr_g);          // glTF +Y-up -> canonical +Z-up
let q  = Quat::new(qx, -qz, qy, qw).normalize();   // glTF +Y-up -> canonical +Z-up
let pw = world_offset + rest_pivot + q.rotate_vec(p_rest - rest_pivot) + dp;
```

Forgetting this conversion applies gravity sideways (`-Y`) and leaves shards frozen in mid-air.

---

## Stage 4 — Sprite-Stacking & Output Modes

Voxelize surfaces at `~32–48 vox/m` (depending on pixel density) with 4-band studio toon shading, crisp 1px silhouette/depth outlines, and soft contact shadows, then pick the output format that matches the user's goal:

### Output A — Game-Ready Sprite-Stack Slice Strips (Classic `sprite-stacking`)
- Slice each model (or animation keyframe) horizontally along `Z` from `z_min` to `z_max` at uniform layer pitch (`dz = 1 / vox_per_m`).
- Pack all `N` horizontal slices top-to-bottom (or left-to-right) into a crisp nearest-neighbor PNG strip + JSON manifest (`width`, `height`, `layers`, `pivot`, `fps`, `clips`).
- Compatible directly with runtime 2D sprite-stackers (Canvas 2D, WebGL, Godot, Unity, GameMaker, LÖVE) that draw each layer shifted by `-layer_idx * scale` pixels at arbitrary yaw angles.

### Output B — Interactive Web / Real-Time Viewer
- Embed the sliced PNG strips (or live voxel/VAT buffers) in a self-contained HTML5 Canvas / WebGL app with pointer drag orbit, animation clip switcher, click-to-shatter / click-to-blast triggers, and optional CAD-wireframe ↔ sprite-stack toggle.

### Output C — Multi-Angle Sprite Sheets & Isometric Renders
- Render orthographic views (`4-way`, `8-way`, or `16-way` turntable, e.g. `elevation = 30–35°`) per animation clip or destruction state into packed `.png` atlases + `.json` frame maps with transparent or studio backgrounds.

### Output D — 60fps Showcase Video / Looping GIF (+ Optional Audio)
- Render raw `rgb24` at low art resolution (e.g. `480×270` or `384×216`) and upscale exact integer `4×`/`5×` with `ffmpeg -vf scale=...:flags=neighbor` into `1920×1080 @ 60fps` (`H.264 High`, `yuv420p`, `crf 15`, `+faststart`) or palette-optimized GIF.
- **Optional CAD → Rig → Sprite-Stack Reveal:** Use a Z-buffered 3D triangle rasterizer (clay + barycentric wireframe) → live BoneDry joint/bone overlay → glowing horizontal `scan_z` laser slice sweep converting smooth 3D CAD into outlined sprite-stacks from bottom to top.
- **VFX Hygiene:** Use a stateful per-frame particle engine (bouncing sparks, dust, trails attached to flying RBD parts). Randomize explosion smoke puff positions, radii, speeds, and lift—never spawn uniform circular rings.
- **Optional Procedural Audio (`48kHz` stereo WAV → `256k` AAC):** Synthesize frame-locked SVF-filtered foley. Isolate room slapback reverb to impact SFX only, fade noise textures out before quiet music/end-cards, and use a **transparent soft-knee limiter (`100%` linear for `|x| <= 0.65`)** instead of always-on `tanh()` so sustained tonal pads never sound crushed.

---

## Automated Verification Gates

Before delivering any output, run and verify:

1. **Geometry:** Every Sculta `.forma` passes `--strict` (`WT=ok NM=0 B=0`) with zero detached parts in 4-view previews.
2. **Kinematics (if rigged):** Every BoneDry `.bd` passes `--strict --deny-warnings` with zero swept collisions.
3. **Physics Groundedness (if fractured/RBD):** Assert final-frame `min_z ≈ 0.0` for all settled shards (and Stage-2 aftershock shards) so zero objects float mid-air.
4. **Clearance (multi-object scenes):** Check minimum 3D voxel distance between moving actors and obstacles/debris across all frames; route movement along curved Bezier paths around rubble.
5. **Visual/Playback QA:** Visually inspect rendered strips, sheets, interactive canvas, or the full encoded `.mp4`/`.gif` end-to-end before finishing.
