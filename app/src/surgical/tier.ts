import type { ManifestColour, ManifestColourVolume } from '../viewer/manifest';

/** What the tier choice needs to know about the device. */
export interface DeviceProfile {
  /** Short side of the screen in CSS pixels. */
  shortSide: number;
  /** True for a touch screen without a mouse. */
  coarsePointer: boolean;
  /** `navigator.deviceMemory` in GB where the browser gives it (Chrome and Edge; not Safari or Firefox). */
  memoryGb?: number | null;
}

const MB = 1024 * 1024;

/**
 * How much memory the colour volume may take on this device: the decoded copy the page keeps (to rebuild the
 * picture after the graphics are reset) plus the texture on the graphics card. Phones and devices that report
 * 2 GB get 160 MB, devices that report 4 GB get 320 MB, others are limited only by the texture size.
 */
export function memoryBudgetBytes(d: DeviceProfile): number {
  const gb = d.memoryGb ?? null;
  if (isPhone(d) || (gb !== null && gb <= 2)) return 160 * MB;
  if (gb !== null && gb <= 4) return 320 * MB;
  return Infinity;
}

/** Memory a colour tier takes once loaded: four bytes a voxel, kept twice (page copy and texture). */
export function tierBytes(t: ManifestColourVolume): number {
  return t.dims[0] * t.dims[1] * t.dims[2] * 4 * 2;
}

export type Quality = 'auto' | 'fine' | 'standard';

/** A phone: small touch screen. Tablets and computers get the finer tier. */
export function isPhone(d: DeviceProfile): boolean {
  return d.coarsePointer && d.shortSide < 600;
}

export interface TierChoice {
  volume: ManifestColourVolume;
  /** Render scale to start at: 0.5 means half the device pixels on each side. */
  renderScale: number;
  /** True when a finer tier was passed over because it would not fit the device's memory. */
  limitedByMemory: boolean;
}

/** The finest tier that is published on the site (the 0.1 mm tier lives on the mirror only). */
function onSiteTiers(colour: ManifestColour): readonly ManifestColourVolume[] {
  return colour.tiers.filter((t) => t.onSite);
}

/**
 * Tier rule agreed at Gate 0: phones use 0.2 mm at half render scale; tablets and computers use 0.15 mm.
 * The 0.1 mm tier is never chosen here. "fine" picks 0.15 mm and "standard" 0.2 mm whatever the device.
 * A specimen that lacks the wanted tier gets the nearest one it has. A tier that would not fit the device's memory
 * (`memoryBudgetBytes`) is passed over for a coarser one; if none fits, the smallest is used.
 */
export function chooseTier(
  colour: ManifestColour,
  device: DeviceProfile,
  quality: Quality = 'auto',
  maxTextureSide = Infinity,
): TierChoice | null {
  // A tier larger than the device's 3D texture limit cannot be drawn: fall back to a coarser one, never to nothing
  // while a coarser one fits.
  const drawable = onSiteTiers(colour).filter((t) => Math.max(...t.dims) <= maxTextureSide);
  if (drawable.length === 0) return null;
  const budget = memoryBudgetBytes(device);
  const fits = drawable.filter((t) => tierBytes(t) <= budget);
  const smallest = drawable.reduce((a, t) => (tierBytes(t) < tierBytes(a) ? t : a));
  const tiers = fits.length > 0 ? fits : [smallest];
  const want = quality === 'fine' ? 0.15 : quality === 'standard' ? 0.2 : isPhone(device) ? 0.2 : 0.15;
  const nearest = (list: readonly ManifestColourVolume[]) =>
    list.reduce((a, t) => (Math.abs(t.spacingMm - want) < Math.abs(a.spacingMm - want) ? t : a));
  const best = nearest(tiers);
  return { volume: best, renderScale: isPhone(device) ? 0.5 : 1, limitedByMemory: best !== nearest(drawable) };
}

export const MIN_RENDER_SCALE = 0.35;
export const MAX_RENDER_SCALE = 1;
const SLOW_FPS = 30;
const FAST_FPS = 52;

/**
 * Adaptive render scale: below 30 frames per second the picture is made smaller, and when the view runs
 * comfortably fast it grows back toward the starting scale. `ceiling` is the scale the device starts at.
 * Returns the new scale (unchanged when the rate is fine).
 */
export function adaptScale(current: number, fps: number, ceiling: number): number {
  if (fps < SLOW_FPS && current > MIN_RENDER_SCALE) return Math.max(MIN_RENDER_SCALE, Math.round((current - 0.1) * 100) / 100);
  if (fps > FAST_FPS && current < ceiling) return Math.min(ceiling, Math.round((current + 0.05) * 100) / 100);
  return current;
}

/** Frame-rate checks in a row at the smallest render scale, still under 30 fps, before the view steps down a tier. */
export const SLOW_CHECKS_TO_STEP_DOWN = 3;

/**
 * Counts frame-rate checks that came in slow although the picture is already at its smallest scale. When the count
 * reaches `SLOW_CHECKS_TO_STEP_DOWN` the view moves to the coarser tier by itself (automatic quality only).
 */
export function slowStreak(streak: number, fps: number, scale: number): number {
  return fps < SLOW_FPS && scale <= MIN_RENDER_SCALE ? streak + 1 : 0;
}
