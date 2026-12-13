import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ColourSpecimen } from './loadColour';
import { CONTENT_CACHE, MANIFEST_CACHE, cacheFor, keepOffline, offlineFiles, offlineStatus } from './offline';

const vol = (mm: number, onSite: boolean) => ({
  spacingMm: mm,
  dims: [4, 4, 4] as const,
  originMm: [0, 0, 0] as const,
  index: `colour/c_${mm}.json`,
  bricks: `colour/c_${mm}.bricks`,
  bytes: 10,
  onSite,
  url: onSite ? null : 'https://huggingface.co/x',
});

const specimen = {
  path: 'SPEC',
  id: 'SPEC',
  dataset: null,
  side: 'right',
  colour: {
    alphaSource: 'colour',
    levelled: true,
    shiftMm: [0, 0, 0],
    brick: 64,
    tiers: [vol(0.1, false), vol(0.15, true), vol(0.2, true)],
    normals: vol(0.4, true),
  },
  frame: null,
  draft: true,
  labels: { file: 'labels.u8.gz', bytes: 77, dims: [2, 2, 2], spacingMm: 0.125, originMm: [0, 0, 0], structures: [], excludedSchematic: [] },
  structures: [],
} as unknown as ColourSpecimen;

/** A minimal Cache Storage: one map per cache name. */
function fakeCaches(failOn?: string) {
  const stores = new Map<string, Map<string, Response>>();
  const open = vi.fn(async (name: string) => {
    const m = stores.get(name) ?? new Map<string, Response>();
    stores.set(name, m);
    return {
      match: async (url: string) => m.get(url),
      add: async (url: string) => {
        if (failOn && url.includes(failOn)) throw new Error('network');
        m.set(url, new Response('x'));
      },
    };
  });
  vi.stubGlobal('caches', { open });
  return stores;
}

describe('offline copy of a specimen', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('lists every file the view reads, at the loaders’ addresses, without the Hugging Face tier', () => {
    expect(offlineFiles(specimen, './content')).toEqual([
      './content/index.json',
      './content/SPEC/manifest.json',
      './content/SPEC/colour/c_0.15.json',
      './content/SPEC/colour/c_0.15.bricks',
      './content/SPEC/colour/c_0.2.json',
      './content/SPEC/colour/c_0.2.bricks',
      './content/SPEC/colour/c_0.4.json',
      './content/SPEC/colour/c_0.4.bricks',
      './content/SPEC/labels.u8.gz?v=77',
    ]);
  });

  it('puts each file in the cache the service worker uses for it', () => {
    expect(cacheFor('./content/SPEC/manifest.json')).toBe(MANIFEST_CACHE);
    expect(cacheFor('./content/SPEC/colour/c_0.2.bricks')).toBe(CONTENT_CACHE);
    expect(cacheFor('./content/SPEC/labels.u8.gz?v=77')).toBe(CONTENT_CACHE);
  });

  it('keeps every file, reports progress, and then reads as kept', async () => {
    const stores = fakeCaches();
    vi.stubGlobal('navigator', { storage: { persisted: async () => false, persist: async () => true } });
    expect(await offlineStatus(specimen)).toEqual({ kind: 'missing' });
    const steps: number[] = [];
    expect(await keepOffline(specimen, (done) => steps.push(done))).toEqual({ kind: 'saved', persisted: true });
    expect(steps).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(stores.get(MANIFEST_CACHE)?.size).toBe(5);
    expect(stores.get(CONTENT_CACHE)?.size).toBe(4);
    vi.stubGlobal('navigator', { storage: { persisted: async () => true } });
    expect(await offlineStatus(specimen)).toEqual({ kind: 'saved', persisted: true });
  });

  it('says when a download fails', async () => {
    fakeCaches('c_0.2.bricks');
    expect((await keepOffline(specimen)).kind).toBe('failed');
  });

  it('says when the browser has no cache storage', async () => {
    vi.stubGlobal('caches', undefined);
    expect((await offlineStatus(specimen)).kind).toBe('unsupported');
  });
});
