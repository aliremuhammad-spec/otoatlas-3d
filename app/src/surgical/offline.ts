import { CONTENT_BASE } from '../viewer/loadPackage';
import type { ColourSpecimen } from './loadColour';

/**
 * Keeping a specimen of the surgical view on the device, so it opens without a network.
 *
 * The service worker already keeps what has been opened (`vite.config.ts`: JSON in `specimen-manifests`,
 * everything else under /content/ in `specimen-content`). This puts every file the surgical view can ask for into
 * the same caches at the same addresses ahead of time: both on-site colour tiers, the lighting data and the labels,
 * so a change of quality or a first visit offline still works. The 0.1 mm tier is on Hugging Face only and never
 * chosen by the view, so it is not kept.
 */

export const MANIFEST_CACHE = 'specimen-manifests';
export const CONTENT_CACHE = 'specimen-content';

/** Every address the surgical view reads for this specimen, exactly as the loaders write them. */
export function offlineFiles(specimen: ColourSpecimen, base = CONTENT_BASE): string[] {
  const root = `${base}/${specimen.path}`;
  const files = [`${base}/index.json`, `${root}/manifest.json`];
  const volumes = [...specimen.colour.tiers.filter((t) => t.onSite), ...(specimen.colour.normals ? [specimen.colour.normals] : [])];
  for (const v of volumes) files.push(`${root}/${v.index}`, `${root}/${v.bricks}`);
  if (specimen.labels) files.push(`${root}/${specimen.labels.file}?v=${specimen.labels.bytes}`);
  return [...new Set(files)];
}

/** The same cache the service worker would use for this address. */
export function cacheFor(url: string): string {
  return /\.json(\?|$)/.test(url) ? MANIFEST_CACHE : CONTENT_CACHE;
}

export type OfflineState =
  | { kind: 'unsupported' }
  | { kind: 'checking' }
  | { kind: 'missing' }
  | { kind: 'saving'; done: number; total: number }
  | { kind: 'saved'; persisted: boolean }
  | { kind: 'failed' };

function supported(): boolean {
  return typeof caches !== 'undefined' && typeof caches.open === 'function';
}

/** Whether every file of the specimen is already kept on this device. */
export async function offlineStatus(specimen: ColourSpecimen, base = CONTENT_BASE): Promise<OfflineState> {
  if (!supported()) return { kind: 'unsupported' };
  const files = offlineFiles(specimen, base);
  for (const url of files) {
    const cache = await caches.open(cacheFor(url));
    if (!(await cache.match(url))) return { kind: 'missing' };
  }
  return { kind: 'saved', persisted: await isPersisted() };
}

async function isPersisted(): Promise<boolean> {
  try {
    return (await navigator.storage?.persisted?.()) ?? false;
  } catch {
    return false;
  }
}

/**
 * Downloads every file of the specimen into the caches, skipping those already kept, and asks the browser to keep
 * the site's storage when space runs low (some browsers decide by themselves, Firefox asks the person).
 */
export async function keepOffline(
  specimen: ColourSpecimen,
  onProgress?: (done: number, total: number) => void,
  base = CONTENT_BASE,
): Promise<OfflineState> {
  if (!supported()) return { kind: 'unsupported' };
  const files = offlineFiles(specimen, base);
  let done = 0;
  onProgress?.(done, files.length);
  try {
    for (const url of files) {
      const cache = await caches.open(cacheFor(url));
      if (!(await cache.match(url))) await cache.add(url);
      done += 1;
      onProgress?.(done, files.length);
    }
  } catch {
    return { kind: 'failed' };
  }
  let persisted = await isPersisted();
  if (!persisted) {
    try {
      persisted = (await navigator.storage?.persist?.()) ?? false;
    } catch {
      persisted = false;
    }
  }
  return { kind: 'saved', persisted };
}
