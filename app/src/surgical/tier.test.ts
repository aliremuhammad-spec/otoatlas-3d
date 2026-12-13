import type { ManifestColour, ManifestColourVolume } from '../viewer/manifest';
import {
  MIN_RENDER_SCALE,
  adaptScale,
  chooseTier,
  isPhone,
  memoryBudgetBytes,
  slowStreak,
  tierBytes,
} from './tier';

function volume(spacingMm: number, onSite: boolean): ManifestColourVolume {
  return {
    spacingMm,
    dims: [10, 10, 10],
    originMm: [0, 0, 0],
    index: `colour/x_${spacingMm}.json`,
    bricks: `colour/x_${spacingMm}.bricks`,
    bytes: 1000,
    onSite,
    url: onSite ? null : 'https://huggingface.co/datasets/u/r/resolve/' + 'a'.repeat(40) + '/x.bricks',
  };
}

const colour: ManifestColour = {
  alphaSource: 'colour',
  levelled: true,
  shiftMm: [0, 0, 0],
  brick: 64,
  tiers: [volume(0.1, false), volume(0.15, true), volume(0.2, true)],
  normals: null,
};

const phone = { shortSide: 393, coarsePointer: true };
const tablet = { shortSide: 820, coarsePointer: true };
const computer = { shortSide: 900, coarsePointer: false };

describe('tier choice', () => {
  it('recognises a phone only by a small touch screen', () => {
    expect(isPhone(phone)).toBe(true);
    expect(isPhone(tablet)).toBe(false);
    expect(isPhone({ shortSide: 400, coarsePointer: false })).toBe(false);
  });

  it('gives a phone 0.2 mm at half render scale', () => {
    const c = chooseTier(colour, phone);
    expect(c?.volume.spacingMm).toBe(0.2);
    expect(c?.renderScale).toBe(0.5);
  });

  it('gives tablets and computers 0.15 mm at full render scale', () => {
    for (const d of [tablet, computer]) {
      const c = chooseTier(colour, d);
      expect(c?.volume.spacingMm).toBe(0.15);
      expect(c?.renderScale).toBe(1);
    }
  });

  it('never picks the 0.1 mm tier, which is not on the site', () => {
    expect(chooseTier(colour, computer, 'fine')?.volume.spacingMm).toBe(0.15);
    expect(chooseTier({ ...colour, tiers: [volume(0.1, false)] }, computer)).toBeNull();
  });

  it('steps down to a coarser tier when the finer one is larger than the texture limit', () => {
    const big = { ...volume(0.15, true), dims: [400, 300, 300] as const };
    const small = { ...volume(0.2, true), dims: [300, 220, 220] as const };
    const c = { ...colour, tiers: [big, small] };
    expect(chooseTier(c, computer, 'auto', 2048)?.volume.spacingMm).toBe(0.15);
    expect(chooseTier(c, computer, 'fine', 350)?.volume.spacingMm).toBe(0.2);
    expect(chooseTier(c, computer, 'auto', 256)).toBeNull();
  });

  it('lets the user force a tier and falls back to the nearest one the specimen has', () => {
    expect(chooseTier(colour, phone, 'fine')?.volume.spacingMm).toBe(0.15);
    expect(chooseTier(colour, computer, 'standard')?.volume.spacingMm).toBe(0.2);
    expect(chooseTier({ ...colour, tiers: [volume(0.2, true)] }, computer)?.volume.spacingMm).toBe(0.2);
  });
});

describe('adaptive render scale', () => {
  it('lowers the scale under 30 frames per second, down to a floor', () => {
    expect(adaptScale(1, 24, 1)).toBeCloseTo(0.9);
    expect(adaptScale(MIN_RENDER_SCALE, 10, 1)).toBe(MIN_RENDER_SCALE);
  });

  it('grows back slowly when the view is fast, never above the starting scale', () => {
    expect(adaptScale(0.5, 60, 1)).toBeCloseTo(0.55);
    expect(adaptScale(0.5, 60, 0.5)).toBe(0.5);
  });

  it('leaves the scale alone in between', () => {
    expect(adaptScale(0.7, 40, 1)).toBe(0.7);
  });
});

describe('memory limits', () => {
  const MB = 1024 * 1024;
  const sized = (spacingMm: number, side: number): ManifestColourVolume => ({ ...volume(spacingMm, true), dims: [side, side, side] });
  // 0.15 mm: 300^3 x 4 x 2 = 206 MB; 0.2 mm: 220^3 x 4 x 2 = 81 MB.
  const big: ManifestColour = { ...colour, tiers: [sized(0.15, 300), sized(0.2, 220)] };

  it('gives phones and small-memory devices a smaller budget', () => {
    expect(memoryBudgetBytes(phone)).toBe(160 * MB);
    expect(memoryBudgetBytes({ ...computer, memoryGb: 2 })).toBe(160 * MB);
    expect(memoryBudgetBytes({ ...tablet, memoryGb: 4 })).toBe(320 * MB);
    expect(memoryBudgetBytes({ ...computer, memoryGb: 8 })).toBe(Infinity);
    expect(memoryBudgetBytes(computer)).toBe(Infinity);
  });

  it('counts four bytes a voxel, twice', () => {
    expect(tierBytes(sized(0.2, 10))).toBe(8000);
  });

  it('passes over a tier that would not fit, and says so', () => {
    const c = chooseTier(big, { ...computer, memoryGb: 2 }, 'fine');
    expect(c?.volume.spacingMm).toBe(0.2);
    expect(c?.limitedByMemory).toBe(true);
    expect(chooseTier(big, { ...computer, memoryGb: 8 }, 'fine')?.limitedByMemory).toBe(false);
    expect(chooseTier(big, phone)?.limitedByMemory).toBe(false);
  });

  it('uses the smallest tier when none fits, rather than nothing', () => {
    const huge: ManifestColour = { ...colour, tiers: [sized(0.15, 500), sized(0.2, 400)] };
    expect(chooseTier(huge, phone, 'fine')?.volume.spacingMm).toBe(0.2);
  });
});

describe('stepping down a tier', () => {
  it('counts slow checks only at the smallest scale', () => {
    expect(slowStreak(0, 20, MIN_RENDER_SCALE)).toBe(1);
    expect(slowStreak(2, 20, MIN_RENDER_SCALE)).toBe(3);
    expect(slowStreak(2, 20, 0.6)).toBe(0);
    expect(slowStreak(2, 45, MIN_RENDER_SCALE)).toBe(0);
  });
});
