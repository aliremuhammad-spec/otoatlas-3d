// @vitest-environment node
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LabelStream, cropLabels, loadLabelVolume, loadLabelsForView, overviewLabels, type LabelData } from './loadColour';
import type { ManifestLabelVolume } from '../viewer/manifest';

const block = (bytes: number, dims: [number, number, number]): ManifestLabelVolume => ({
  file: 'labels.u8.gz',
  bytes,
  dims,
  spacingMm: 0.125,
  originMm: [0, 0, 0],
  structures: [{ id: 'malleus', value: 1 }],
  excludedSchematic: [],
});

function serve(body: Uint8Array<ArrayBuffer>): void {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(new Blob([body]))));
}

describe('loadLabelVolume', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('downloads and unpacks the labels of a package', async () => {
    const raw = Uint8Array.from({ length: 24 }, (_, i) => i % 3);
    const gz = new Uint8Array(gzipSync(raw)) as Uint8Array<ArrayBuffer>;
    serve(gz);
    const out = await loadLabelVolume('SPEC', block(gz.length, [2, 3, 4]), undefined, 'https://x/content');
    expect(Array.from(out.data)).toEqual(Array.from(raw));
    expect(vi.mocked(fetch).mock.calls[0]?.[0]).toBe(`https://x/content/SPEC/labels.u8.gz?v=${gz.length}`);
    expect(out.dims).toEqual([2, 3, 4]);
    expect(out.spacingMm).toBe(0.125);
  });

  it('refuses a file that does not match its stated size', async () => {
    const gz = new Uint8Array(gzipSync(new Uint8Array(10))) as Uint8Array<ArrayBuffer>;
    serve(gz);
    await expect(loadLabelVolume('SPEC', block(gz.length, [2, 3, 4]), undefined, 'https://x/content')).rejects.toThrow(
      /wrong size/,
    );
  });
});

describe('cropLabels', () => {
  it('keeps only the part inside a box, plus one voxel, with the right origin', () => {
    const data = Uint8Array.from({ length: 480 }, (_, i) => i % 251);
    const l: LabelData = { dims: [10, 8, 6], spacingMm: 0.5, originMm: [10, 20, 30], data };
    const c = cropLabels(l, [12, 21, 31], [13, 22, 32]);
    // x: voxels 4..6 plus one each side = 3..7; y: 2..4 -> 1..5; z: 2..4 -> 1..5
    expect(c.dims).toEqual([5, 5, 5]);
    expect(c.originMm).toEqual([11.5, 20.5, 30.5]);
    const at = (v: LabelData, x: number, y: number, z: number) => v.data[(z * v.dims[1] + y) * v.dims[0] + x];
    expect(at(c, 0, 0, 0)).toBe(at(l, 3, 1, 1));
    expect(at(c, 4, 4, 4)).toBe(at(l, 7, 5, 5));
  });

  it('returns the volume unchanged when the box covers it', () => {
    const l: LabelData = { dims: [2, 2, 2], spacingMm: 1, originMm: [0, 0, 0], data: new Uint8Array(8) };
    expect(cropLabels(l, [-5, -5, -5], [9, 9, 9])).toBe(l);
  });
});

describe('LabelStream', () => {
  const data = Uint8Array.from({ length: 11 * 9 * 7 }, (_, i) => (i * 7) % 253);
  const whole: LabelData = { dims: [11, 9, 7], spacingMm: 0.25, originMm: [1, 2, 3], data };

  it('keeps the same crop and coarse copy as cutting the whole volume, whatever the piece sizes', () => {
    const min: [number, number, number] = [1.6, 2.4, 3.3];
    const max: [number, number, number] = [2.4, 3.6, 4.2];
    for (const piece of [1, 5, 64, 99, 1000]) {
      const s = new LabelStream(whole, min, max, 2);
      for (let i = 0; i < data.length; i += piece) s.push(data.subarray(i, i + piece));
      expect(s.complete).toBe(true);
      const c = cropLabels(whole, min, max);
      expect(s.cropped.dims).toEqual(c.dims);
      expect(s.cropped.originMm).toEqual(c.originMm);
      expect(Array.from(s.cropped.data)).toEqual(Array.from(c.data));
      const o = overviewLabels(whole, 2);
      expect(s.overview.dims).toEqual([6, 5, 4]);
      expect(s.overview.spacingMm).toBe(0.5);
      expect(Array.from(s.overview.data)).toEqual(Array.from(o.data));
    }
  });

  it('refuses more bytes than the stated size and says when it is short', () => {
    const s = new LabelStream(whole, [0, 0, 0], [9, 9, 9]);
    s.push(data.subarray(0, 100));
    expect(s.complete).toBe(false);
    s.push(data.subarray(100));
    expect(() => s.push(new Uint8Array(1))).toThrow(/larger/);
  });
});

describe('loadLabelsForView', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('downloads the labels and keeps the crop and the coarse copy', async () => {
    const raw = Uint8Array.from({ length: 4 * 4 * 4 }, (_, i) => i % 5);
    const gz = new Uint8Array(gzipSync(raw)) as Uint8Array<ArrayBuffer>;
    serve(gz);
    const b = { ...block(gz.length, [4, 4, 4]), spacingMm: 1 };
    const out = await loadLabelsForView('SPEC', b, { min: [1, 1, 1], max: [1, 1, 1] }, undefined, 'https://x/content');
    expect(vi.mocked(fetch).mock.calls[0]?.[0]).toBe(`https://x/content/SPEC/labels.u8.gz?v=${gz.length}`);
    expect(out.labels.dims).toEqual([3, 3, 3]);
    expect(out.overview.dims).toEqual([2, 2, 2]);
    const l: LabelData = { dims: [4, 4, 4], spacingMm: 1, originMm: [0, 0, 0], data: raw };
    expect(Array.from(out.labels.data)).toEqual(Array.from(cropLabels(l, [1, 1, 1], [1, 1, 1]).data));
  });

  it('refuses a file shorter than its stated size', async () => {
    const gz = new Uint8Array(gzipSync(new Uint8Array(10))) as Uint8Array<ArrayBuffer>;
    serve(gz);
    await expect(
      loadLabelsForView('SPEC', block(gz.length, [2, 3, 4]), { min: [0, 0, 0], max: [1, 1, 1] }, undefined, 'https://x/content'),
    ).rejects.toThrow(/wrong size/);
  });
});
