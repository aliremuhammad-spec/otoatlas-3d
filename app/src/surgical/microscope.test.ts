import { describe, expect, it } from 'vitest';
import { overviewLabels } from './loadColour';
import {
  MAGNIFICATIONS,
  PAN_LIMIT_MM,
  TILT_LIMIT_RAD,
  WORKING_DISTANCE_MM,
  clampTilt,
  computeApproaches,
  dot,
  fieldDiameterMm,
  makeAxis,
  microscopeCamera,
  norm,
  openingState,
  orientationMarkers,
  sub,
  type Frame,
  type LabelGrid,
  type V3,
} from './microscope';

const deg = (r: number) => (r * 180) / Math.PI;
const angle = (a: V3, b: V3) => deg(Math.acos(Math.max(-1, Math.min(1, dot(norm(a), norm(b))))));
const dist = (a: V3, b: V3) => Math.hypot(...sub(a, b));

// A right ear in RAS-like axes: x lateral (right), y anterior, z superior.
const right: Frame = { lateral: [1, 0, 0], anterior: [0, 1, 0], superior: [0, 0, 1] };
const left: Frame = { lateral: [-1, 0, 0], anterior: [0, 1, 0], superior: [0, 0, 1] };
const structures = [
  { id: 'external_acoustic_meatus', value: 1 },
  { id: 'tympanic_membrane_anterosuperior', value: 2 },
  { id: 'tympanic_membrane_posteroinferior', value: 3 },
  { id: 'mastoid_antrum', value: 4 },
  { id: 'malleus', value: 5 },
];

/** 40 mm cube at 0.25 mm: a canal tilted 20 degrees toward anterior, the membrane at its medial end, an antrum behind. */
function synthetic(): { grid: LabelGrid; canalDir: V3; tmCentre: V3; antrum: V3 } {
  const n = 160, sp = 0.25;
  const data = new Uint8Array(n * n * n);
  const canalDir = norm([Math.cos((20 * Math.PI) / 180), Math.sin((20 * Math.PI) / 180), 0]);
  const tmCentre: V3 = [16, 20, 20];
  const antrum: V3 = [14, 8, 26];
  for (let z = 0; z < n; z++) {
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const p: V3 = [x * sp, y * sp, z * sp];
        const r = sub(p, tmCentre);
        const along = dot(r, canalDir);
        const radial = Math.hypot(...sub(r, [canalDir[0] * along, canalDir[1] * along, canalDir[2] * along]));
        const i = (z * n + y) * n + x;
        if (along > 0.5 && along < 18 && radial < 3.5) data[i] = 1;
        else if (Math.abs(along) < 0.4 && radial < 4.5) data[i] = r[2] > 0 ? 2 : 3;
        else if (dist(p, antrum) < 3) data[i] = 4;
        else if (dist(p, [12, 20, 20]) < 1.5) data[i] = 5;
      }
    }
  }
  return { grid: { dims: [n, n, n], spacingMm: sp, originMm: [0, 0, 0], data }, canalDir, tmCentre, antrum };
}

const box = { min: [0, 0, 0] as V3, max: [39.75, 39.75, 39.75] as V3 };

describe('computeApproaches', () => {
  const s = synthetic();
  const axes = computeApproaches(s.grid, structures, right, box);

  it('aims the transcanal axis along the canal at the centre of the membrane', () => {
    expect(axes.transcanal.computed).toBe(true);
    expect(angle(axes.transcanal.view, s.canalDir)).toBeLessThan(4);
    expect(dist(axes.transcanal.target, s.tmCentre)).toBeLessThan(0.5);
  });

  it('aims the postauricular axis from lateral at the antrum', () => {
    expect(axes.postauricular.computed).toBe(true);
    expect(angle(axes.postauricular.view, right.lateral)).toBeLessThan(0.01);
    expect(dist(axes.postauricular.target, s.antrum)).toBeLessThan(0.5);
  });

  it('keeps superior up in both views', () => {
    for (const a of [axes.transcanal, axes.postauricular]) {
      expect(Math.abs(dot(a.up, a.view))).toBeLessThan(1e-6);
      expect(dot(a.up, right.superior)).toBeGreaterThan(0.9);
    }
  });

  it('uses the membrane normal when the canal is not labelled', () => {
    const noCanal = computeApproaches(s.grid, structures.filter((x) => x.value !== 1), right, box);
    expect(noCanal.transcanal.computed).toBe(true);
    expect(angle(noCanal.transcanal.view, s.canalDir)).toBeLessThan(4);
  });

  it('falls back to lateral and the block centre without labels or without the structures', () => {
    for (const a of [computeApproaches(null, structures, right, box), computeApproaches(s.grid, [{ id: 'malleus', value: 5 }], right, box)]) {
      expect(a.transcanal.computed).toBe(false);
      expect(a.postauricular.computed).toBe(false);
      expect(angle(a.transcanal.view, right.lateral)).toBeLessThan(0.01);
      expect(dist(a.transcanal.target, [19.875, 19.875, 19.875])).toBeLessThan(1e-6);
    }
  });

  it('gives the same axes from the coarse copy the view keeps as from the whole volume', () => {
    const { grid } = synthetic();
    const whole = computeApproaches(grid, structures, right, box);
    const coarse = computeApproaches(overviewLabels(grid, 2), structures, right, box, 1);
    for (const a of ['transcanal', 'postauricular'] as const) {
      expect(angle(coarse[a].view, whole[a].view)).toBeLessThan(1e-6);
      expect(dist(coarse[a].target, whole[a].target)).toBeLessThan(1e-6);
    }
  });

  it('keeps targets inside the colour block', () => {
    const small = { min: [0, 0, 0] as V3, max: [10, 10, 10] as V3 };
    const a = computeApproaches(s.grid, structures, right, small);
    for (const k of [0, 1, 2]) expect(a.postauricular.target[k]).toBeLessThanOrEqual(10);
  });
});

describe('microscopeCamera', () => {
  const axis = makeAxis([10, 10, 10], [1, 0, 0], [0, 0, 1], true);

  it('opens on the axis at the working distance, with the field of the opening magnification', () => {
    const cam = microscopeCamera(axis, openingState('transcanal'));
    expect(dist(cam.eye, [10 + WORKING_DISTANCE_MM, 10, 10])).toBeLessThan(1e-6);
    expect(dist(cam.focus, [10, 10, 10])).toBeLessThan(1e-6);
    const field = 2 * WORKING_DISTANCE_MM * Math.tan(cam.fieldAngle / 2);
    expect(field).toBeCloseTo(fieldDiameterMm(MAGNIFICATIONS[2] ?? 0), 6);
    expect(cam.near).toBeLessThan(WORKING_DISTANCE_MM - 40);
    expect(cam.far).toBeGreaterThan(WORKING_DISTANCE_MM + 40);
  });

  it('narrows the field as the magnification goes up', () => {
    const fields = MAGNIFICATIONS.map((_, step) => microscopeCamera(axis, { ...openingState('transcanal'), step }).fieldAngle);
    for (let i = 1; i < fields.length; i++) expect(fields[i]).toBeLessThan(fields[i - 1] ?? 0);
    expect(fieldDiameterMm(4)).toBe(50);
    expect(fieldDiameterMm(25)).toBe(8);
  });

  it('tilts about the point in focus and never past the limit', () => {
    const cam = microscopeCamera(axis, { ...openingState('transcanal'), tilt: [2, 0] });
    expect(dist(cam.focus, [10, 10, 10])).toBeLessThan(1e-6);
    expect(dist(cam.eye, cam.focus)).toBeCloseTo(WORKING_DISTANCE_MM, 6);
    expect(angle(sub(cam.eye, cam.focus), axis.view)).toBeCloseTo(deg(TILT_LIMIT_RAD), 4);
    const [tx, ty] = clampTilt([0.3, 0.4]);
    expect(Math.hypot(tx, ty)).toBeCloseTo(0.5, 9);
  });

  it('moves the field sideways within the limit', () => {
    const cam = microscopeCamera(axis, { ...openingState('transcanal'), pan: [100, 0] });
    expect(dist(cam.focus, [10, 10, 10])).toBeCloseTo(PAN_LIMIT_MM, 6);
    expect(Math.abs(dot(sub(cam.focus, [10, 10, 10]), axis.view))).toBeLessThan(1e-6);
  });
});

describe('orientationMarkers', () => {
  const at = (frame: Frame) => {
    const axis = makeAxis([0, 0, 0], frame.lateral, frame.superior, true);
    const cam = microscopeCamera(axis, openingState('postauricular'));
    return Object.fromEntries(orientationMarkers(cam, frame).map((m) => [m.key, deg(m.angle)]));
  };

  it('puts superior at the top and anterior toward the face: right for a right ear', () => {
    const m = at(right);
    expect(m.superior).toBeCloseTo(90, 4);
    expect(m.inferior).toBeCloseTo(-90, 4);
    expect(m.anterior).toBeCloseTo(0, 4);
    expect(Math.abs(m.posterior ?? 0)).toBeCloseTo(180, 4);
  });

  it('mirrors a left ear: anterior on the left', () => {
    const m = at(left);
    expect(m.superior).toBeCloseTo(90, 4);
    expect(Math.abs(m.anterior ?? 0)).toBeCloseTo(180, 4);
    expect(m.posterior).toBeCloseTo(0, 4);
  });

  it('leaves out a direction along the line of sight', () => {
    const frame: Frame = { lateral: [1, 0, 0], anterior: [0, 1, 0], superior: [0, 0, 1] };
    const axis = makeAxis([0, 0, 0], [0, 0, 1], [0, 1, 0], true);
    const keys = orientationMarkers(microscopeCamera(axis, openingState('transcanal')), frame).map((m) => m.key);
    expect(keys).not.toContain('superior');
    expect(keys).toContain('anterior');
  });
});
