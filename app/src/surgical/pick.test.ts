import { describe, expect, it } from 'vitest';
import { alphaAt, nearestLabel, pickAlongRay, rayDirection, type PickColour, type PickLabels, type V3 } from './pick';

const R = 3; // ball radius, mm
const CORE = 1.4;

function ballColour(spacing: number): PickColour {
  const n = Math.ceil((2 * R + 2) / spacing);
  const origin = -((n - 1) * spacing) / 2;
  const rgba = new Uint8Array(n * n * n * 4);
  for (let z = 0; z < n; z++) {
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const r = Math.hypot(origin + x * spacing, origin + y * spacing, origin + z * spacing);
        const i = ((z * n + y) * n + x) * 4;
        rgba[i] = 200;
        rgba[i + 3] = r <= R ? 255 : 0;
      }
    }
  }
  return { dims: [n, n, n], spacingMm: spacing, originMm: [origin, origin, origin], rgba };
}

function ballLabels(): PickLabels {
  const s = 0.125;
  const n = Math.ceil((2 * R + 2) / s);
  const origin = -((n - 1) * s) / 2;
  const data = new Uint8Array(n * n * n);
  for (let z = 0; z < n; z++) {
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const r = Math.hypot(origin + x * s, origin + y * s, origin + z * s);
        data[(z * n + y) * n + x] = r <= CORE ? 2 : r <= R ? 1 : 0;
      }
    }
  }
  return { dims: [n, n, n], spacingMm: s, originMm: [origin, origin, origin], data };
}

function directions(count: number): V3[] {
  // Points spread over the sphere (golden spiral).
  const out: V3[] = [];
  for (let i = 0; i < count; i++) {
    const z = 1 - (2 * (i + 0.5)) / count;
    const r = Math.sqrt(1 - z * z);
    const phi = i * Math.PI * (3 - Math.sqrt(5));
    out.push([r * Math.cos(phi), r * Math.sin(phi), z]);
  }
  return out;
}

const all = () => true;

describe('picking', () => {
  it('meets the surface of a ball within 0.2 mm from every side, at both detail levels', () => {
    for (const spacing of [0.15, 0.2]) {
      const colour = ballColour(spacing);
      const labels = ballLabels();
      for (const d of directions(40)) {
        const eye: V3 = [d[0] * 40, d[1] * 40, d[2] * 40];
        const hit = pickAlongRay(eye, [-d[0], -d[1], -d[2]], colour, labels, all, 0);
        expect(hit).not.toBeNull();
        const r = Math.hypot(...(hit?.point ?? [0, 0, 0]));
        expect(Math.abs(r - R)).toBeLessThan(0.2);
        expect(hit?.value).toBe(1);
      }
    }
  });

  it('passes through a hidden structure to the one inside it', () => {
    const colour = ballColour(0.15);
    const labels = ballLabels();
    const hit = pickAlongRay([0, 0, 40], [0, 0, -1], colour, labels, (v) => v !== 1, 0);
    expect(hit?.value).toBe(2);
    expect(Math.abs((hit?.point[2] ?? 0) - CORE)).toBeLessThan(0.2);
  });

  it('starts where the cut starts', () => {
    const colour = ballColour(0.15);
    // The block is about 8 mm deep along z; a cut of 0.5 starts at its middle, inside the ball.
    const hit = pickAlongRay([0, 0, 40], [0, 0, -1], colour, ballLabels(), all, 0.5);
    expect(hit).not.toBeNull();
    expect(Math.abs(hit?.point[2] ?? 99)).toBeLessThan(0.3);
  });

  it('misses beside the ball, and outside the block', () => {
    const colour = ballColour(0.15);
    expect(pickAlongRay([3.9, 3.9, 40], [0, 0, -1], colour, null, all, 0)).toBeNull();
    expect(pickAlongRay([0, 50, 40], [0, 0, -1], colour, null, all, 0)).toBeNull();
  });

  it('names the nearest labelled structure up to 1 mm away, and says how far it is', () => {
    const colour = ballColour(0.15);
    const labels = ballLabels();
    // Labels only for the core: the shell surface at 3 mm is 1.6 mm from the core, too far.
    const coreOnly = { ...labels, data: labels.data.map((v) => (v === 2 ? 2 : 0)) };
    expect(pickAlongRay([0, 0, 40], [0, 0, -1], colour, coreOnly, all, 0)?.value).toBe(0);
    // Labels that stop 0.6 mm short of the colour surface.
    const shrunk = ballLabels();
    const n = shrunk.dims[0];
    const o = shrunk.originMm[0];
    for (let z = 0; z < n; z++)
      for (let y = 0; y < n; y++)
        for (let x = 0; x < n; x++) {
          const r = Math.hypot(o + x * 0.125, o + y * 0.125, o + z * 0.125);
          if (r > R - 0.6) shrunk.data[(z * n + y) * n + x] = 0;
        }
    const hit = pickAlongRay([0, 0, 40], [0, 0, -1], colour, shrunk, all, 0);
    expect(hit?.value).toBe(1);
    expect(hit?.labelOffsetMm).toBeGreaterThan(0.4);
    expect(hit?.labelOffsetMm).toBeLessThan(0.8);
  });

  it('borrows the nearest label when the surface voxel has none, but not from far away', () => {
    const labels = ballLabels();
    expect(nearestLabel(labels, [0, 0, R + 0.1], all).value).toBe(1);
    expect(nearestLabel(labels, [0, 0, R + 0.6], all).value).toBe(0);
  });

  it('samples opacity like the graphics card (trilinear, clamped)', () => {
    const c: PickColour = {
      dims: [2, 1, 1],
      spacingMm: 1,
      originMm: [0, 0, 0],
      rgba: Uint8Array.from([0, 0, 0, 0, 0, 0, 0, 255]),
    };
    expect(alphaAt(c, [0.5, 0, 0])).toBeCloseTo(0.5);
    expect(alphaAt(c, [-3, 0, 0])).toBe(0);
    expect(alphaAt(c, [5, 0, 0])).toBe(1);
  });

  it('turns a point of the picture into a ray', () => {
    const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    expect(rayDirection(identity, [0, 0, 0], 0, 0)).toEqual([0, 0, 1]);
  });
});
