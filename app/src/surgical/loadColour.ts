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

/**
 * The part of a label volume inside a box (mm, voxel centres), plus one voxel around it. The published label
 * volume covers every mask of the specimen (ZETA: 641 x 579 x 475 voxels, 176 MB as a texture), far more than
 * the colour block; only the part the colour can show is sent to the graphics card.
 */
export function cropLabels(l: LabelData, min: readonly [number, number, number], max: readonly [number, number, number]): LabelData {
  const lo = [0, 1, 2].map((k) => Math.max(0, Math.floor(((min[k] ?? 0) - (l.originMm[k] ?? 0)) / l.spacingMm) - 1));
  const hi = [0, 1, 2].map((k) =>
    Math.min((l.dims[k] ?? 1) - 1, Math.ceil(((max[k] ?? 0) - (l.originMm[k] ?? 0)) / l.spacingMm) + 1),
  );
  const [x0 = 0, y0 = 0, z0 = 0] = lo;
  const [x1 = 0, y1 = 0, z1 = 0] = hi;
  if (x1 < x0 || y1 < y0 || z1 < z0) return { ...l, dims: [1, 1, 1], data: new Uint8Array(1) };
  const d: [number, number, number] = [x1 - x0 + 1, y1 - y0 + 1, z1 - z0 + 1];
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
