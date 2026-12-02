/**
 * Picking in the surgical view: which structure is under a point of the picture.
 * The ray is marched on the CPU with the same rules as the shader (same start, step, cut, trilinear opacity,
 * a sample counts as a surface when its opacity passes one half, hidden structures are passed through), so
 * the structure named is the one the person sees. Pure functions, so they can be tested without WebGL.
 */

export type V3 = readonly [number, number, number];

export interface PickColour {
  dims: V3;
  spacingMm: number;
  originMm: V3;
  /** RGBA, x fastest. */
  rgba: Uint8Array;
}

export interface PickLabels {
  dims: V3;
  spacingMm: number;
  originMm: V3;
  /** uint8, x fastest; 0 = no structure. */
  data: Uint8Array;
}

export interface PickHit {
  /** Where the ray meets the surface, in specimen millimetres. */
  point: V3;
  /** Label value of the structure there (0 when no labelled structure is within the search radius). */
  value: number;
  /** Distance from the surface point to the voxel whose label was used, in millimetres (0 when it is the same voxel). */
  labelOffsetMm: number;
}

/** Surface threshold of the shader (opaque mode stops at alpha > 0.5). */
const SURFACE = 0.5;
/** Colour and labels agree to about 0.15 mm (WP0); a surface voxel without a label borrows the nearest within this. */
export const LABEL_SEARCH_MM = 0.25;
/**
 * In the real specimens about a fifth of the opaque colour voxels have no label of their own (soft tissue on the
 * bone, thin septa, the colour reaching a little past the masks); most lie within 1 mm of a labelled structure.
 * A pick there names the nearest labelled structure within this distance and says how far it is.
 */
export const LABEL_NEAR_MM = 1;

/** Direction of the ray through a point of the picture (normalised device coordinates, y up). */
export function rayDirection(invVP: readonly number[], eye: V3, ndcX: number, ndcY: number): V3 {
  const m = (i: number) => invVP[i] ?? 0;
  const x = m(0) * ndcX + m(4) * ndcY + m(8) + m(12);
  const y = m(1) * ndcX + m(5) * ndcY + m(9) + m(13);
  const z = m(2) * ndcX + m(6) * ndcY + m(10) + m(14);
  const w = m(3) * ndcX + m(7) * ndcY + m(11) + m(15);
  const d: V3 = [x / w - eye[0], y / w - eye[1], z / w - eye[2]];
  const l = Math.hypot(d[0], d[1], d[2]) || 1;
  return [d[0] / l, d[1] / l, d[2] / l];
}

/** Trilinear alpha (0 to 1) at a point, as the GPU's LINEAR filter with clamp-to-edge would give. */
export function alphaAt(v: PickColour, p: V3): number {
  const [nx, ny, nz] = v.dims;
  const f = (k: 0 | 1 | 2, n: number) => {
    const g = (p[k] - v.originMm[k]) / v.spacingMm;
    const c = Math.max(0, Math.min(n - 1, g));
    const i = Math.min(n - 2 < 0 ? 0 : n - 2, Math.floor(c));
    return [i, n > 1 ? c - i : 0] as const;
  };
  const [x0, fx] = f(0, nx);
  const [y0, fy] = f(1, ny);
  const [z0, fz] = f(2, nz);
  const x1 = Math.min(nx - 1, x0 + 1);
  const y1 = Math.min(ny - 1, y0 + 1);
  const z1 = Math.min(nz - 1, z0 + 1);
  const a = (x: number, y: number, z: number) => v.rgba[((z * ny + y) * nx + x) * 4 + 3] ?? 0;
  const lx = (y: number, z: number) => a(x0, y, z) * (1 - fx) + a(x1, y, z) * fx;
  const ly = (z: number) => lx(y0, z) * (1 - fy) + lx(y1, z) * fy;
  return (ly(z0) * (1 - fz) + ly(z1) * fz) / 255;
}

/** Nearest label value at a point (0 outside the label volume). */
export function labelAt(l: PickLabels, p: V3): number {
  const i = Math.floor((p[0] - l.originMm[0]) / l.spacingMm + 0.5);
  const j = Math.floor((p[1] - l.originMm[1]) / l.spacingMm + 0.5);
  const k = Math.floor((p[2] - l.originMm[2]) / l.spacingMm + 0.5);
  const [nx, ny, nz] = l.dims;
  if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) return 0;
  return l.data[(k * ny + j) * nx + i] ?? 0;
}

/** Nearest visible label within `radiusMm` of a point, with its distance. */
export function nearestLabel(
  l: PickLabels,
  p: V3,
  visible: (value: number) => boolean,
  radiusMm = LABEL_SEARCH_MM,
): { value: number; distanceMm: number } {
  const here = labelAt(l, p);
  if (here !== 0 && visible(here)) return { value: here, distanceMm: 0 };
  const r = Math.ceil(radiusMm / l.spacingMm);
  let best = { value: 0, distanceMm: Infinity };
  for (let dz = -r; dz <= r; dz++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        const d = Math.hypot(dx, dy, dz) * l.spacingMm;
        if (d > radiusMm || d >= best.distanceMm) continue;
        const q: V3 = [p[0] + dx * l.spacingMm, p[1] + dy * l.spacingMm, p[2] + dz * l.spacingMm];
        const v = labelAt(l, q);
        if (v !== 0 && visible(v)) best = { value: v, distanceMm: d };
      }
    }
  }
  return best.value === 0 ? { value: 0, distanceMm: 0 } : best;
}

/**
 * The first visible surface along a ray, or null when the ray leaves the block without meeting one.
 * `cut` is the fraction of the ray's path through the block that is skipped first, as in the shader.
 */
export function pickAlongRay(
  eye: V3,
  dir: V3,
  colour: PickColour,
  labels: PickLabels | null,
  visible: (value: number) => boolean,
  cut: number,
): PickHit | null {
  const s = colour.spacingMm;
  const min: V3 = [colour.originMm[0] - s / 2, colour.originMm[1] - s / 2, colour.originMm[2] - s / 2];
  const max: V3 = [min[0] + colour.dims[0] * s, min[1] + colour.dims[1] * s, min[2] + colour.dims[2] * s];
  let tn = 0;
  let tf = Infinity;
  for (const k of [0, 1, 2] as const) {
    const inv = 1 / dir[k];
    const a = (min[k] - eye[k]) * inv;
    const b = (max[k] - eye[k]) * inv;
    tn = Math.max(tn, Math.min(a, b));
    tf = Math.min(tf, Math.max(a, b));
  }
  if (!(tf > tn)) return null;
  let t = tn + (tf - tn) * Math.max(0, Math.min(0.8, cut));
  for (let i = 0; i < 4000 && t <= tf; i++, t += s) {
    const p: V3 = [eye[0] + dir[0] * t, eye[1] + dir[1] * t, eye[2] + dir[2] * t];
    const a = alphaAt(colour, p);
    if (a <= 0.04) continue;
    const here = labels ? labelAt(labels, p) : 0;
    if (here !== 0 && !visible(here)) continue;
    if (a <= SURFACE) continue;
    // Refine the crossing between the previous step and this one (bisection on the opacity).
    let lo = t - s;
    let hi = t;
    for (let k = 0; k < 6; k++) {
      const mid = (lo + hi) / 2;
      const q: V3 = [eye[0] + dir[0] * mid, eye[1] + dir[1] * mid, eye[2] + dir[2] * mid];
      if (alphaAt(colour, q) > SURFACE) hi = mid;
      else lo = mid;
    }
    const point: V3 = [eye[0] + dir[0] * hi, eye[1] + dir[1] * hi, eye[2] + dir[2] * hi];
    if (!labels) return { point, value: 0, labelOffsetMm: 0 };
    // Look a little inside the surface for the label: the outermost colour voxel can fall just outside a mask.
    const inside: V3 = [point[0] + dir[0] * s * 0.5, point[1] + dir[1] * s * 0.5, point[2] + dir[2] * s * 0.5];
    const near = nearestLabel(labels, inside, visible, LABEL_NEAR_MM);
    return { point, value: near.value, labelOffsetMm: near.distanceMm };
  }
  return null;
}
