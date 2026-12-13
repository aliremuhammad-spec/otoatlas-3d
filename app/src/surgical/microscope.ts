/**
 * The operating microscope of the surgical view: a camera on an approach axis, at a working distance,
 * with discrete magnification steps, a circular field, limited tilt and limited sideways travel.
 *
 * The approach axes are computed per specimen from its label volume:
 * - transcanal: along the external acoustic meatus (its principal axis near the membrane), aimed at the
 *   centre of the tympanic membrane;
 * - postauricular: from lateral, aimed at the mastoid antrum.
 * When the structures needed are missing, the axis falls back to the anatomical lateral direction and the
 * centre of the colour block, and says so (`computed: false`).
 *
 * The working distance and magnification steps are draft defaults until the reviewer gives the values of
 * the microscope he teaches with (plan, "Decisions": 200, 250 or 300 mm).
 */

export type V3 = readonly [number, number, number];
export type Approach = 'transcanal' | 'postauricular';
export const APPROACHES: readonly Approach[] = ['transcanal', 'postauricular'];

/** Objective working distance, mm (draft default). */
export const WORKING_DISTANCE_MM = 250;
/** Total magnification steps of the microscope (draft default, a five-step changer). */
export const MAGNIFICATIONS: readonly number[] = [4, 6, 10, 16, 25];
/** The step each approach opens at. */
export const OPENING_STEP: Record<Approach, number> = { transcanal: 2, postauricular: 1 };
/** How far the microscope may tilt away from the approach axis. */
export const TILT_LIMIT_RAD = (35 * Math.PI) / 180;
/** How far the field may be moved sideways from the approach target, mm. */
export const PAN_LIMIT_MM = 12;

/**
 * Diameter of the field of view at a magnification, mm. A common rule for ear microscopes at 250 mm with
 * 12.5x eyepieces is about 200 mm divided by the total magnification (50 mm at 4x, 8 mm at 25x).
 */
export function fieldDiameterMm(magnification: number): number {
  return 200 / magnification;
}

export interface ApproachAxis {
  /** Point the microscope is aimed at, mm in the specimen frame. */
  target: V3;
  /** Unit vector from the target toward the microscope. */
  view: V3;
  /** Unit vector that is up in the picture (superior, made perpendicular to `view`). */
  up: V3;
  /** True when the axis came from the specimen's structures; false for the lateral fallback. */
  computed: boolean;
}

export interface MicroscopeState {
  approach: Approach;
  /** Index into MAGNIFICATIONS. */
  step: number;
  /** Tilt away from the axis, radians: toward the picture's right (x) and toward its top (y). */
  tilt: readonly [number, number];
  /** Sideways travel of the field, mm: to the picture's right (x) and up (y). */
  pan: readonly [number, number];
}

export interface MicroscopeCamera {
  eye: V3;
  /** The point in focus, at the centre of the field. */
  focus: V3;
  up: V3;
  /** Field of view across the shorter side of the picture, radians: the circular field fits it. */
  fieldAngle: number;
  /** Near and far planes for the projection, mm from the eye. */
  near: number;
  far: number;
}

export const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const scale = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const norm = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** `v` made perpendicular to the unit vector `n`; a fallback is used when they are nearly parallel. */
function perpendicular(v: V3, n: V3): V3 {
  const p = sub(v, scale(n, dot(v, n)));
  if (Math.hypot(...p) > 1e-3) return norm(p);
  const other: V3 = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0];
  return norm(sub(other, scale(n, dot(other, n))));
}

export function makeAxis(target: V3, view: V3, superior: V3, computed: boolean): ApproachAxis {
  const v = norm(view);
  return { target, view: v, up: perpendicular(superior, v), computed };
}

export interface LabelGrid {
  dims: V3;
  spacingMm: number;
  originMm: V3;
  /** uint8 [z][y][x] label values. */
  data: Uint8Array;
}

export interface Frame {
  lateral: V3;
  anterior: V3;
  superior: V3;
}

interface Moments {
  n: number;
  s: [number, number, number];
  ss: [number, number, number, number, number, number];
}

const emptyMoments = (): Moments => ({ n: 0, s: [0, 0, 0], ss: [0, 0, 0, 0, 0, 0] });

function addPoint(m: Moments, x: number, y: number, z: number): void {
  m.n += 1;
  m.s[0] += x;
  m.s[1] += y;
  m.s[2] += z;
  m.ss[0] += x * x;
  m.ss[1] += x * y;
  m.ss[2] += x * z;
  m.ss[3] += y * y;
  m.ss[4] += y * z;
  m.ss[5] += z * z;
}

const centroid = (m: Moments): V3 => [m.s[0] / m.n, m.s[1] / m.n, m.s[2] / m.n];

/** Covariance of the points as a symmetric 3x3, row-major. */
function covariance(m: Moments): number[] {
  const [cx, cy, cz] = centroid(m);
  const xx = m.ss[0] / m.n - cx * cx, xy = m.ss[1] / m.n - cx * cy, xz = m.ss[2] / m.n - cx * cz;
  const yy = m.ss[3] / m.n - cy * cy, yz = m.ss[4] / m.n - cy * cz, zz = m.ss[5] / m.n - cz * cz;
  return [xx, xy, xz, xy, yy, yz, xz, yz, zz];
}

const mulMat = (c: number[], v: V3): V3 => [
  (c[0] ?? 0) * v[0] + (c[1] ?? 0) * v[1] + (c[2] ?? 0) * v[2],
  (c[3] ?? 0) * v[0] + (c[4] ?? 0) * v[1] + (c[5] ?? 0) * v[2],
  (c[6] ?? 0) * v[0] + (c[7] ?? 0) * v[1] + (c[8] ?? 0) * v[2],
];

/** Eigenvector of the largest eigenvalue (power iteration), and the ratio of the two largest eigenvalues. */
export function principalAxis(cov: number[], start: V3): { axis: V3; elongation: number } {
  let v = norm(start);
  for (let i = 0; i < 60; i++) v = norm(mulMat(cov, v));
  const l1 = dot(v, mulMat(cov, v));
  // Second eigenvalue: deflate and iterate again.
  const deflated = cov.map((c, i) => c - l1 * (v[Math.floor(i / 3)] ?? 0) * (v[i % 3] ?? 0));
  let w = perpendicular([0.31, 0.52, 0.79], v);
  for (let i = 0; i < 60; i++) w = norm(mulMat(deflated, w));
  const l2 = Math.max(1e-9, dot(w, mulMat(deflated, w)));
  return { axis: v, elongation: l1 / l2 };
}

/** Eigenvector of the smallest eigenvalue: the normal of a flat structure such as the membrane. */
export function smallestAxis(cov: number[], start: V3): V3 {
  const trace = (cov[0] ?? 0) + (cov[4] ?? 0) + (cov[8] ?? 0);
  // Largest eigenvector of (trace * I - cov) is the smallest of cov.
  const shifted = cov.map((c, i) => (i % 4 === 0 ? trace - c : -c));
  let v = norm(start);
  for (let i = 0; i < 80; i++) v = norm(mulMat(shifted, v));
  return v;
}

/** Fewer voxels than this (after sampling) and a structure is treated as missing. */
const MIN_VOXELS = 20;
/** Only the part of the canal this close to the membrane sets the axis: the bony, straight part. */
const CANAL_NEAR_MM = 15;
/** A computed axis further than this from lateral is not trusted. */
const MAX_FROM_LATERAL_RAD = (65 * Math.PI) / 180;

/**
 * Both approach axes for a specimen. `structures` maps label values to structure ids; `box` is the colour
 * block (voxel centres, mm): targets are kept inside it so the field always shows tissue.
 */
export function computeApproaches(
  labels: LabelGrid | null,
  structures: readonly { id: string; value: number }[],
  frame: Frame | null,
  box: { min: V3; max: V3 },
  /** Voxels skipped between samples; 1 for a grid that is already a coarse copy. */
  stride = 2,
): Record<Approach, ApproachAxis> {
  const lateral: V3 = frame ? norm(frame.lateral) : [1, 0, 0];
  const superior: V3 = frame ? norm(frame.superior) : [0, 0, 1];
  const centre: V3 = scale(add(box.min, box.max), 0.5);
  const clampToBox = (p: V3): V3 => [0, 1, 2].map((k) => Math.max(box.min[k] ?? 0, Math.min(box.max[k] ?? 0, p[k] ?? 0))) as unknown as V3;
  const fallback = makeAxis(centre, lateral, superior, false);
  if (!labels) return { transcanal: fallback, postauricular: fallback };

  const kind = new Uint8Array(256); // 1 membrane, 2 canal, 3 antrum, 4 other air cells
  for (const s of structures) {
    if (s.value < 1 || s.value > 255) continue;
    if (s.id.startsWith('tympanic_membrane')) kind[s.value] = 1;
    else if (s.id === 'external_acoustic_meatus') kind[s.value] = 2;
    else if (s.id === 'mastoid_antrum') kind[s.value] = 3;
    else if (s.id === 'temporal_bone_air_cells') kind[s.value] = 4;
  }
  const m = [emptyMoments(), emptyMoments(), emptyMoments(), emptyMoments(), emptyMoments()];
  const [nx, ny, nz] = labels.dims;
  const sp = labels.spacingMm;
  const o = labels.originMm;
  // By default every second voxel on each axis: the axes need the shape, not every voxel (8 times faster).
  const canalPoints: number[] = [];
  for (let z = 0; z < nz; z += stride) {
    for (let y = 0; y < ny; y += stride) {
      const row = (z * ny + y) * nx;
      for (let x = 0; x < nx; x += stride) {
        const k = kind[labels.data[row + x] ?? 0] ?? 0;
        if (k === 0) continue;
        const px = o[0] + x * sp, py = o[1] + y * sp, pz = o[2] + z * sp;
        addPoint(m[k] as Moments, px, py, pz);
        if (k === 2) canalPoints.push(px, py, pz);
      }
    }
  }
  const [, tm, canal, antrum, cells] = m as [Moments, Moments, Moments, Moments, Moments];

  const trustworthy = (v: V3): boolean => Math.acos(Math.min(1, Math.abs(dot(v, lateral)))) <= MAX_FROM_LATERAL_RAD;
  const toLateral = (v: V3): V3 => (dot(v, lateral) < 0 ? scale(v, -1) : v);

  // Transcanal.
  let transcanal = fallback;
  const tmTarget = tm.n >= MIN_VOXELS ? centroid(tm) : null;
  let view: V3 | null = null;
  if (canal.n >= MIN_VOXELS) {
    const near = emptyMoments();
    const ref = tmTarget ?? centroid(canal);
    for (let i = 0; i < canalPoints.length; i += 3) {
      const p: V3 = [canalPoints[i] ?? 0, canalPoints[i + 1] ?? 0, canalPoints[i + 2] ?? 0];
      if (!tmTarget || Math.hypot(...sub(p, ref)) <= CANAL_NEAR_MM) addPoint(near, p[0], p[1], p[2]);
    }
    const use = near.n >= MIN_VOXELS ? near : canal;
    const { axis, elongation } = principalAxis(covariance(use), lateral);
    const v = toLateral(axis);
    if (elongation > 1.5 && trustworthy(v)) view = v;
  }
  if (!view && tm.n >= MIN_VOXELS) {
    const v = toLateral(smallestAxis(covariance(tm), lateral));
    if (trustworthy(v)) view = v;
  }
  const tcTarget = tmTarget ?? (canal.n >= MIN_VOXELS ? centroid(canal) : null);
  if (tcTarget || view) transcanal = makeAxis(clampToBox(tcTarget ?? centre), view ?? lateral, superior, view !== null && tcTarget !== null);

  // Postauricular: from lateral, aimed at the antrum (or the air cells when the antrum is not labelled).
  const paSource = antrum.n >= MIN_VOXELS ? antrum : cells.n >= MIN_VOXELS ? cells : null;
  const postauricular = paSource ? makeAxis(clampToBox(centroid(paSource)), lateral, superior, true) : fallback;

  return { transcanal, postauricular };
}

/** Rotate `v` about the unit axis `k` by `angle` (Rodrigues). */
function rotate(v: V3, k: V3, angle: number): V3 {
  const c = Math.cos(angle), s = Math.sin(angle);
  return add(add(scale(v, c), scale(cross(k, v), s)), scale(k, dot(k, v) * (1 - c)));
}

/** Tilt kept within the cone of TILT_LIMIT_RAD around the axis. */
export function clampTilt(t: readonly [number, number]): [number, number] {
  const r = Math.hypot(t[0], t[1]);
  return r <= TILT_LIMIT_RAD ? [t[0], t[1]] : [(t[0] * TILT_LIMIT_RAD) / r, (t[1] * TILT_LIMIT_RAD) / r];
}

/** Sideways travel kept within PAN_LIMIT_MM of the target. */
export function clampPan(p: readonly [number, number]): [number, number] {
  const r = Math.hypot(p[0], p[1]);
  return r <= PAN_LIMIT_MM ? [p[0], p[1]] : [(p[0] * PAN_LIMIT_MM) / r, (p[1] * PAN_LIMIT_MM) / r];
}

export function clampStep(step: number): number {
  return Math.max(0, Math.min(MAGNIFICATIONS.length - 1, Math.round(step)));
}

/** The opening view of an approach: on its axis, no tilt, no travel, at its opening magnification. */
export function openingState(approach: Approach): MicroscopeState {
  return { approach, step: OPENING_STEP[approach], tilt: [0, 0], pan: [0, 0] };
}

/** Where the microscope is for an axis and a state. The tilt pivots about the point in focus. */
export function microscopeCamera(axis: ApproachAxis, state: MicroscopeState, workingDistance = WORKING_DISTANCE_MM): MicroscopeCamera {
  const right = norm(cross(axis.up, axis.view));
  const [px, py] = clampPan(state.pan);
  const focus = add(axis.target, add(scale(right, px), scale(axis.up, py)));
  const [tx, ty] = clampTilt(state.tilt);
  // Tilting toward the picture's right swings the microscope about the up axis; toward the top, about the right axis.
  let view = rotate(axis.view, axis.up, tx);
  let up = axis.up;
  const right2 = norm(cross(up, view));
  view = rotate(view, right2, -ty);
  up = rotate(up, right2, -ty);
  const eye = add(focus, scale(view, workingDistance));
  const field = fieldDiameterMm(MAGNIFICATIONS[clampStep(state.step)] ?? 10);
  return {
    eye,
    focus,
    up: norm(up),
    fieldAngle: 2 * Math.atan(field / 2 / workingDistance),
    near: Math.max(1, workingDistance - 120),
    far: workingDistance + 120,
  };
}

export type MarkerKey = 'superior' | 'inferior' | 'anterior' | 'posterior';
export interface Marker {
  key: MarkerKey;
  /** Angle on the rim of the field, radians: 0 = right, pi/2 = top (counter-clockwise, as on a clock face turned). */
  angle: number;
}

/**
 * Orientation markers for the rim of the circular field: where superior, inferior, anterior and posterior
 * point in the picture. A direction that points nearly along the line of sight is left out.
 */
export function orientationMarkers(cam: MicroscopeCamera, frame: Frame): Marker[] {
  const forward = norm(sub(cam.focus, cam.eye));
  const right = norm(cross(forward, cam.up));
  const up = cross(right, forward);
  const dirs: [MarkerKey, V3][] = [
    ['superior', frame.superior],
    ['inferior', scale(frame.superior, -1)],
    ['anterior', frame.anterior],
    ['posterior', scale(frame.anterior, -1)],
  ];
  return dirs.flatMap(([key, d]) => {
    const x = dot(d, right), y = dot(d, up);
    return Math.hypot(x, y) < 0.35 ? [] : [{ key, angle: Math.atan2(y, x) }];
  });
}
