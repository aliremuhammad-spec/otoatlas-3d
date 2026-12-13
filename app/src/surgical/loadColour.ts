import { CONTENT_BASE, fetchBytes, fetchJson, gunzip, listSpecimens } from '../viewer/loadPackage';
import type { StructureNames } from '../viewer/content';
import { parseManifest, type Manifest, type ManifestColour, type ManifestColourVolume, type ManifestLabelVolume } from '../viewer/manifest';
import { decodeBricks, parseBrickIndex } from './bricks';
import type { VolumeData } from './VolumeRenderer';

/** One structure the surgical view can show or hide: it has a value in the label volume. */
export interface SurgicalStructure {
  id: string;
  value: number;
  names: StructureNames;
  /** 0xRRGGBB, the structure's colour in the atlas. */
  color: number;
  group: { id: string; names: StructureNames } | null;
}

/** A specimen that has true-colour data, with what the surgical view needs from its manifest. */
export interface ColourSpecimen {
  path: string;
  id: string;
  dataset: string | null;
  side: 'left' | 'right' | null;
  colour: ManifestColour;
  frame: Manifest['anatomicalFrame'];
  draft: boolean;
  /** Where each structure is in the volume; null when the package has no label volume (colour only). */
  labels: ManifestLabelVolume | null;
  structures: readonly SurgicalStructure[];
}

/** Installed specimens that have a colour volume. A package whose manifest cannot be read is skipped. */
export async function listColourSpecimens(base = CONTENT_BASE): Promise<ColourSpecimen[]> {
  const entries = await listSpecimens(base);
  const found = await Promise.all(
    entries.map(async (e): Promise<ColourSpecimen | null> => {
      try {
        const m = parseManifest(await fetchJson(`${base}/${e.path}/manifest.json`));
        if (!m.colour) return null;
        return {
          path: e.path,
          id: e.id,
          dataset: e.dataset,
          side: e.side,
          colour: m.colour,
          frame: m.anatomicalFrame,
          labels: m.labelVolume,
          structures: (m.labelVolume?.structures ?? []).flatMap((lv): SurgicalStructure[] => {
            const st = m.structures.find((x) => x.id === lv.id);
            return st ? [{ id: st.id, value: lv.value, names: st.names, color: st.color, group: st.group }] : [];
          }),
          draft: m.structures.some((s) => s.contentStatus === 'draft' || s.arStatus === 'unverified'),
        };
      } catch {
        return null;
      }
    }),
  );
  return found.filter((s): s is ColourSpecimen => s !== null);
}

export interface LoadProgress {
  /** 0 to 1 over the whole download and unpacking of this volume. */
  fraction: number;
}

/** Download first, then unpacking: the bar gives the download 85 percent and the unpacking the rest. */
const DOWNLOAD_SHARE = 0.85;

/**
 * Downloads and unpacks one bricked volume. This site's copy first, then the pinned Hugging Face copy.
 * `volume.dims` must agree with the brick index, or the file is refused.
 */
export async function loadColourVolume(
  path: string,
  volume: ManifestColourVolume,
  onProgress?: (p: LoadProgress) => void,
  base = CONTENT_BASE,
): Promise<VolumeData> {
  const root = `${base}/${path}`;
  const index = parseBrickIndex(await fetchJson(`${root}/${volume.index}`));
  if (index.dims.some((d, i) => d !== volume.dims[i])) throw new Error('brick index does not match the manifest');
  if (index.channels !== 4) throw new Error('colour volume must have four channels');
  const urls = [...(volume.onSite ? [`${root}/${volume.bricks}`] : []), ...(volume.url ? [volume.url] : [])];
  if (urls.length === 0) throw new Error('volume has no source');
  const failures: string[] = [];
  for (const url of urls) {
    try {
      const blob = await fetchBytes(url, (received, total) => {
        const expected = total ?? volume.bytes;
        onProgress?.({ fraction: DOWNLOAD_SHARE * Math.min(1, received / Math.max(1, expected)) });
      });
      const rgba = await decodeBricks(blob, index, (f) =>
        onProgress?.({ fraction: DOWNLOAD_SHARE + (1 - DOWNLOAD_SHARE) * f }),
      );
      return { dims: volume.dims, spacingMm: volume.spacingMm, originMm: volume.originMm, rgba };
    } catch (e) {
      failures.push(`${url.split('/').slice(0, 3).join('/')}: ${String(e)}`);
    }
  }
  throw new Error(failures.join('; '));
}

export interface LabelData {
  dims: readonly [number, number, number];
  spacingMm: number;
  originMm: readonly [number, number, number];
  /** uint8 [z][y][x]. */
  data: Uint8Array;
}

/** Downloads the label volume of a package: this site's copy only (it is small and ships with the package). */
export async function loadLabelVolume(
  path: string,
  block: ManifestLabelVolume,
  onProgress?: (p: LoadProgress) => void,
  base = CONTENT_BASE,
): Promise<LabelData> {
  // The file keeps its name when it is rebuilt, and the content cache answers with its old copy first
  // (stale-while-revalidate); the size in the query makes a rebuilt file a new address, so a fresh manifest
  // is never paired with old labels.
  const compressed = await fetchBytes(`${base}/${path}/${block.file}?v=${block.bytes}`, (received, total) => {
    const expected = total ?? block.bytes;
    onProgress?.({ fraction: 0.8 * Math.min(1, received / Math.max(1, expected)) });
  });
  const data = await gunzip(compressed);
  const expected = block.dims[0] * block.dims[1] * block.dims[2];
  if (data.length !== expected) throw new Error('label volume has the wrong size');
  onProgress?.({ fraction: 1 });
  return { dims: block.dims, spacingMm: block.spacingMm, originMm: block.originMm, data };
}

/** Voxel bounds (inclusive) of a box in mm inside a label grid, plus one voxel around it; null when they miss. */
function cropBounds(
  l: { dims: readonly [number, number, number]; spacingMm: number; originMm: readonly [number, number, number] },
  min: readonly [number, number, number],
  max: readonly [number, number, number],
): { lo: [number, number, number]; dims: [number, number, number] } | null {
  const lo = [0, 1, 2].map((k) => Math.max(0, Math.floor(((min[k] ?? 0) - (l.originMm[k] ?? 0)) / l.spacingMm) - 1));
  const hi = [0, 1, 2].map((k) =>
    Math.min((l.dims[k] ?? 1) - 1, Math.ceil(((max[k] ?? 0) - (l.originMm[k] ?? 0)) / l.spacingMm) + 1),
  );
  const [x0 = 0, y0 = 0, z0 = 0] = lo;
  const [x1 = 0, y1 = 0, z1 = 0] = hi;
  if (x1 < x0 || y1 < y0 || z1 < z0) return null;
  return { lo: [x0, y0, z0], dims: [x1 - x0 + 1, y1 - y0 + 1, z1 - z0 + 1] };
}

/**
 * The part of a label volume inside a box (mm, voxel centres), plus one voxel around it. The published label
 * volume covers every mask of the specimen (ZETA: 641 x 579 x 475 voxels, 176 MB as a texture), far more than
 * the colour block; only the part the colour can show is sent to the graphics card.
 */
export function cropLabels(l: LabelData, min: readonly [number, number, number], max: readonly [number, number, number]): LabelData {
  const b = cropBounds(l, min, max);
  if (!b) return { ...l, dims: [1, 1, 1], data: new Uint8Array(1) };
  const d = b.dims;
  const [x0, y0, z0] = b.lo;
  if (d[0] === l.dims[0] && d[1] === l.dims[1] && d[2] === l.dims[2]) return l;
  const [nx, ny] = l.dims;
  const out = new Uint8Array(d[0] * d[1] * d[2]);
  for (let z = 0; z < d[2]; z++) {
    for (let y = 0; y < d[1]; y++) {
      const from = ((z0 + z) * ny + y0 + y) * nx + x0;
      out.set(l.data.subarray(from, from + d[0]), (z * d[1] + y) * d[0]);
    }
  }
  const s = l.spacingMm;
  return { dims: d, spacingMm: s, originMm: [l.originMm[0] + x0 * s, l.originMm[1] + y0 * s, l.originMm[2] + z0 * s], data: out };
}

/** Every `stride`-th voxel on each axis, starting at voxel 0: a coarse copy of the whole label volume. */
export function overviewLabels(l: LabelData, stride: number): LabelData {
  const [nx, ny, nz] = l.dims;
  const d: [number, number, number] = [Math.ceil(nx / stride), Math.ceil(ny / stride), Math.ceil(nz / stride)];
  const out = new Uint8Array(d[0] * d[1] * d[2]);
  for (let z = 0; z < d[2]; z++) {
    for (let y = 0; y < d[1]; y++) {
      const row = (z * stride * ny + y * stride) * nx;
      const to = (z * d[1] + y) * d[0];
      for (let x = 0; x < d[0]; x++) out[to + x] = l.data[row + x * stride] ?? 0;
    }
  }
  return { dims: d, spacingMm: l.spacingMm * stride, originMm: l.originMm, data: out };
}

/**
 * Takes the unpacked label bytes as they arrive and keeps only two things: the part inside the colour box at full
 * resolution, and a coarse copy of the whole volume (every `stride`-th voxel) for the approach axes. The whole
 * volume is never held in memory: ZETA's is 176 MB, too much for a phone next to the colour volume.
 */
export class LabelStream {
  readonly cropped: LabelData;
  readonly overview: LabelData;
  private slice: Uint8Array;
  private filled = 0;
  private z = 0;
  private bounds: { lo: [number, number, number]; dims: [number, number, number] } | null;

  constructor(
    private block: { dims: readonly [number, number, number]; spacingMm: number; originMm: readonly [number, number, number] },
    min: readonly [number, number, number],
    max: readonly [number, number, number],
    private stride = 2,
  ) {
    const [nx, ny, nz] = block.dims;
    this.slice = new Uint8Array(nx * ny);
    this.bounds = cropBounds(block, min, max);
    const s = block.spacingMm;
    const b = this.bounds;
    this.cropped = b
      ? {
          dims: b.dims,
          spacingMm: s,
          originMm: [block.originMm[0] + b.lo[0] * s, block.originMm[1] + b.lo[1] * s, block.originMm[2] + b.lo[2] * s],
          data: new Uint8Array(b.dims[0] * b.dims[1] * b.dims[2]),
        }
      : { dims: [1, 1, 1], spacingMm: s, originMm: block.originMm, data: new Uint8Array(1) };
    const od: [number, number, number] = [Math.ceil(nx / stride), Math.ceil(ny / stride), Math.ceil(nz / stride)];
    this.overview = { dims: od, spacingMm: s * stride, originMm: block.originMm, data: new Uint8Array(od[0] * od[1] * od[2]) };
  }

  /** Bytes taken so far. */
  get received(): number {
    return this.z * this.slice.length + this.filled;
  }

  /** True once every voxel has arrived. */
  get complete(): boolean {
    return this.z === this.block.dims[2] && this.filled === 0;
  }

  push(chunk: Uint8Array): void {
    let at = 0;
    while (at < chunk.length) {
      if (this.z >= this.block.dims[2]) throw new Error('label volume is larger than stated');
      const take = Math.min(chunk.length - at, this.slice.length - this.filled);
      this.slice.set(chunk.subarray(at, at + take), this.filled);
      this.filled += take;
      at += take;
      if (this.filled === this.slice.length) {
        this.keep();
        this.filled = 0;
        this.z += 1;
      }
    }
  }

  private keep(): void {
    const nx = this.block.dims[0];
    const z = this.z;
    const b = this.bounds;
    if (b && z >= b.lo[2] && z < b.lo[2] + b.dims[2]) {
      const zz = z - b.lo[2];
      for (let y = 0; y < b.dims[1]; y++) {
        const from = (b.lo[1] + y) * nx + b.lo[0];
        this.cropped.data.set(this.slice.subarray(from, from + b.dims[0]), (zz * b.dims[1] + y) * b.dims[0]);
      }
    }
    const st = this.stride;
    if (z % st === 0) {
      const [ox, oy] = this.overview.dims;
      const oz = z / st;
      for (let y = 0; y < oy; y++) {
        const row = y * st * nx;
        const to = (oz * oy + y) * ox;
        for (let x = 0; x < ox; x++) this.overview.data[to + x] = this.slice[row + x * st] ?? 0;
      }
    }
  }
}

/** Unpacks gzip in pieces, handing each piece on as it comes; never holds the whole unpacked file. */
export async function gunzipInPieces(compressed: Uint8Array<ArrayBuffer>, onPiece: (piece: Uint8Array) => void): Promise<void> {
  if (typeof DecompressionStream === 'function') {
    const reader = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      onPiece(value);
    }
  }
  // iPadOS and iOS before 16.4 have no DecompressionStream.
  const { Gunzip } = await import('three/examples/jsm/libs/fflate.module.js');
  const g = new Gunzip((piece: Uint8Array) => onPiece(piece));
  const step = 1 << 16;
  for (let i = 0; i < compressed.length; i += step) g.push(compressed.subarray(i, i + step), i + step >= compressed.length);
}

/**
 * Downloads the label volume and keeps only the part inside the box plus a coarse copy of the whole (see
 * `LabelStream`). Same address as `loadLabelVolume`.
 */
export async function loadLabelsForView(
  path: string,
  block: ManifestLabelVolume,
  box: { min: readonly [number, number, number]; max: readonly [number, number, number] },
  onProgress?: (p: LoadProgress) => void,
  base = CONTENT_BASE,
  stride = 2,
): Promise<{ labels: LabelData; overview: LabelData }> {
  const compressed = await fetchBytes(`${base}/${path}/${block.file}?v=${block.bytes}`, (received, total) => {
    const expected = total ?? block.bytes;
    onProgress?.({ fraction: 0.8 * Math.min(1, received / Math.max(1, expected)) });
  });
  const stream = new LabelStream(block, box.min, box.max, stride);
  await gunzipInPieces(compressed, (piece) => stream.push(piece));
  if (!stream.complete) throw new Error('label volume has the wrong size');
  onProgress?.({ fraction: 1 });
  return { labels: stream.cropped, overview: stream.overview };
}

/** The box (voxel centres, mm) that any colour tier of a specimen covers. */
export function colourBox(colour: ManifestColour): { min: [number, number, number]; max: [number, number, number] } {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const t of colour.tiers) {
    for (const k of [0, 1, 2] as const) {
      min[k] = Math.min(min[k], t.originMm[k]);
      max[k] = Math.max(max[k], t.originMm[k] + (t.dims[k] - 1) * t.spacingMm);
    }
  }
  return { min, max };
}
