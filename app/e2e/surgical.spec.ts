import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';

/**
 * The surgical view has its own entry and its own screen. The package here carries a tiny true-colour
 * volume (a pink ball with a dark core, made with the pipeline's own brick writer), so the whole path
 * runs in a real browser: manifest, download, unpacking, 3D textures, ray-marching.
 */
const HERE = path.dirname(fileURLToPath(import.meta.url));

async function serve(page: Page, folder: 'content' | 'content-colour'): Promise<void> {
  await page.route('**/content/**', async (route) => {
    const relative = new URL(route.request().url()).pathname.split('/content/')[1] ?? '';
    try {
      const body = await readFile(path.join(HERE, 'fixtures', folder, relative));
      const type = relative.endsWith('.json') ? 'application/json' : 'application/octet-stream';
      await route.fulfill({ body, contentType: type });
    } catch {
      await route.fulfill({ status: 404, body: 'not found' });
    }
  });
}

/** Colour of one pixel of a PNG screenshot, read back through a canvas in the page. */
async function pixelAt(page: Page, png: Buffer, fx: number, fy: number): Promise<[number, number, number]> {
  return page.evaluate(
    async ({ b64, fx, fy }) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext('2d');
      if (!ctx) throw new Error('no 2d canvas');
      ctx.drawImage(img, 0, 0);
      const d = ctx.getImageData(Math.floor(img.width * fx), Math.floor(img.height * fy), 1, 1).data;
      return [d[0] ?? 0, d[1] ?? 0, d[2] ?? 0] as [number, number, number];
    },
    { b64: png.toString('base64'), fx, fy },
  );
}

/** Mean absolute difference per channel (0 to 255) between two PNG screenshots; Infinity when their sizes differ. */
async function meanDiff(page: Page, a: Buffer, b: Buffer): Promise<number> {
  return page.evaluate(
    async ({ a64, b64 }) => {
      const read = async (src: string) => {
        const img = new Image();
        img.src = `data:image/png;base64,${src}`;
        await img.decode();
        const c = document.createElement('canvas');
        c.width = img.width;
        c.height = img.height;
        const ctx = c.getContext('2d');
        if (!ctx) throw new Error('no 2d canvas');
        ctx.drawImage(img, 0, 0);
        return ctx.getImageData(0, 0, img.width, img.height);
      };
      const [x, y] = [await read(a64), await read(b64)];
      if (x.width !== y.width || x.height !== y.height) return Infinity;
      let sum = 0;
      for (let i = 0; i < x.data.length; i += 4) {
        for (let k = 0; k < 3; k++) sum += Math.abs((x.data[i + k] ?? 0) - (y.data[i + k] ?? 0));
      }
      return sum / ((x.data.length / 4) * 3);
    },
    { a64: a.toString('base64'), b64: b.toString('base64') },
  );
}

/** Fraction of a PNG screenshot's pixels that are tissue (brighter than the dark background). */
async function tissueShare(page: Page, png: Buffer): Promise<number> {
  return page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const ctx = c.getContext('2d');
    if (!ctx) throw new Error('no 2d canvas');
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, img.width, img.height).data;
    let tissue = 0;
    for (let i = 0; i < d.length; i += 4) if (Math.max(d[i] ?? 0, d[i + 1] ?? 0, d[i + 2] ?? 0) > 60) tissue += 1;
    return tissue / (d.length / 4);
  }, png.toString('base64'));
}

test.describe('surgical view', () => {
  test.use({ locale: 'en-US' });

  test('has its own entry on the home screen and opens its own screen', async ({ page }) => {
    await serve(page, 'content-colour');
    await page.goto('/');
    await expect(page.getByTestId('home-anatomy')).toContainText('Anatomical models');
    await expect(page.getByTestId('home-surgical')).toContainText('Surgical view');
    await page.getByTestId('open-surgical').click({ timeout: 8000 });
    await expect(page.getByTestId('surgical-screen')).toBeVisible();
    // None of the anatomical viewer is on this screen.
    await expect(page.getByTestId('viewer-screen')).toHaveCount(0);
    await expect(page.getByTestId('specimen-select')).toHaveCount(0);
    await expect(page.getByTestId('surgical-specimen-select')).toHaveValue('TEST-COLOUR-01');
    // And the other way round: the viewer has no surgical controls.
    await page.getByRole('button', { name: 'Back' }).click();
    await page.getByRole('button', { name: 'Open the viewer' }).click();
    await expect(page.getByTestId('viewer-screen')).toBeVisible();
    await expect(page.getByTestId('surgical-screen')).toHaveCount(0);
    await expect(page.getByTestId('surgical-mode')).toHaveCount(0);
  });

  test('says so when no specimen has colour data', async ({ page }) => {
    await serve(page, 'content');
    await page.goto('/');
    await page.getByTestId('open-surgical').click({ timeout: 8000 });
    await expect(page.getByTestId('surgical-empty')).toContainText('No specimen with colour data');
  });

  test('draws the specimen in colour, and responds to the controls', async ({ page }, testInfo) => {
    await serve(page, 'content-colour');
    await page.goto('/');
    await page.getByTestId('open-surgical').click({ timeout: 8000 });
    const stage = page.getByTestId('surgical-stage');
    await expect(stage).toHaveAttribute('data-phase', 'ready', { timeout: 30_000 });
    await expect(page.getByTestId('surgical-hud')).toContainText('Drag to turn');
    // Let a few frames settle, then look at the middle of the picture: tissue is reddish, the background is dark blue-grey.
    await page.waitForTimeout(500);
    const canvas = page.getByTestId('surgical-canvas');
    const first = await canvas.screenshot();
    const [r, g, b] = await pixelAt(page, first, 0.5, 0.5);
    expect(r).toBeGreaterThan(g + 25);
    expect(r).toBeGreaterThan(b + 25);
    const [br, bg, bb] = await pixelAt(page, first, 0.02, 0.02);
    expect(Math.max(br, bg, bb)).toBeLessThan(60);
    await testInfo.attach('surgical.png', { body: first, contentType: 'image/png' });

    // Cutting into the block changes the picture.
    await page.getByTestId('surgical-cut').fill('0.5');
    await page.waitForTimeout(400);
    const cut = await canvas.screenshot();
    expect(Buffer.compare(first, cut)).not.toBe(0);

    // Crevice shading can be switched off, and that changes the picture.
    await page.getByTestId('surgical-ao').uncheck();
    await page.waitForTimeout(400);
    const flat = await canvas.screenshot();
    expect(Buffer.compare(cut, flat)).not.toBe(0);
    await page.getByTestId('surgical-ao').check();

    // The detail choice reloads the other tier and the view comes back.
    await expect(page.getByTestId('surgical-quality').locator('option')).toHaveCount(3);
    await page.getByTestId('surgical-quality').selectOption('standard');
    await expect(stage).toHaveAttribute('data-phase', 'ready', { timeout: 30_000 });
  });

  test('hides, isolates and tints structures with the label volume, on its own list', async ({ page }) => {
    await serve(page, 'content-colour');
    await page.goto('/');
    await page.getByTestId('open-surgical').click({ timeout: 8000 });
    await expect(page.getByTestId('surgical-stage')).toHaveAttribute('data-phase', 'ready', { timeout: 30_000 });
    const list = page.getByTestId('surgical-structures');
    await expect(list).toContainText('Structures (2 of 2 shown)');
    // Plain lighting, so the colours compared below are the tissue's, not the crevice shading's.
    await page.getByTestId('surgical-ao').uncheck();
    const canvas = page.getByTestId('surgical-canvas');
    await page.waitForTimeout(400);
    const all = await canvas.screenshot();

    // Hiding the outer shell shows what is inside it.
    await page.getByTestId('surgical-structure-malleus').uncheck();
    await expect(list).toContainText('1 of 2 shown');
    await page.waitForTimeout(400);
    const inner = await canvas.screenshot();
    expect(Buffer.compare(all, inner)).not.toBe(0);
    // What is left is the smaller structure inside: far less of the picture is tissue.
    expect(await tissueShare(page, inner)).toBeLessThan(0.7 * (await tissueShare(page, all)));

    // "Show all" brings the first picture back exactly.
    await page.getByTestId('surgical-show-all').click();
    await expect(list).toContainText('2 of 2 shown');
    await page.waitForTimeout(400);
    const back = await canvas.screenshot();
    expect(Buffer.compare(all, back)).toBe(0);

    // Keeping only one structure hides the other.
    await page.getByTestId('surgical-isolate-scala_tympani').click();
    await expect(page.getByTestId('surgical-structure-malleus')).not.toBeChecked();
    await expect(page.getByTestId('surgical-structure-scala_tympani')).toBeChecked();

    // Search narrows the list, in either language; "only these" keeps the matches.
    await page.getByTestId('surgical-show-all').click();
    const search = page.getByTestId('surgical-search');
    await search.fill('scala');
    await expect(page.getByTestId('surgical-structure-malleus')).toHaveCount(0);
    await expect(page.getByTestId('surgical-structure-scala_tympani')).toBeVisible();
    await page.getByTestId('surgical-isolate-matches').click();
    await expect(list).toContainText('1 of 2 shown');
    await search.fill('zzz');
    await expect(page.getByTestId('surgical-search-none')).toBeVisible();
    await search.fill('المطرقة');
    await expect(page.getByTestId('surgical-structure-malleus')).toBeVisible();
    await expect(page.getByTestId('surgical-structure-malleus')).not.toBeChecked();
    await search.fill('');
    await expect(page.getByTestId('surgical-structure-scala_tympani')).toBeVisible();

    // Tinting changes the colours.
    await page.getByTestId('surgical-show-all').click();
    await page.getByTestId('surgical-tint').check();
    await page.waitForTimeout(400);
    const tinted = await canvas.screenshot();
    expect(Buffer.compare(all, tinted)).not.toBe(0);

    // The anatomical viewer has none of this.
    await page.getByRole('button', { name: 'Back' }).click();
    await page.getByRole('button', { name: 'Open the viewer' }).click();
    await expect(page.getByTestId('surgical-structures')).toHaveCount(0);
  });

  test('names the structure under a click, passes through hidden ones, and closes on the background', async ({ page }) => {
    await serve(page, 'content-colour');
    await page.goto('/');
    await page.getByTestId('open-surgical').click({ timeout: 8000 });
    await expect(page.getByTestId('surgical-stage')).toHaveAttribute('data-phase', 'ready', { timeout: 30_000 });
    await expect(page.getByTestId('surgical-pick-hint')).toBeVisible();
    const canvas = page.getByTestId('surgical-canvas');
    const box = await canvas.boundingBox();
    if (!box) throw new Error('no canvas box');
    const centre = { x: box.width / 2, y: box.height / 2 };

    await canvas.click({ position: centre });
    await expect(page.getByTestId('surgical-card-name')).toHaveText('Malleus');

    // Hidden from the card: the next click at the same place reaches the core.
    await page.getByTestId('surgical-card-hide').click();
    await expect(page.getByTestId('surgical-structure-malleus')).not.toBeChecked();
    await expect(page.getByTestId('surgical-card')).toHaveCount(0);
    await canvas.click({ position: centre });
    await expect(page.getByTestId('surgical-card-name')).toHaveText('Scala tympani');

    // A click on the background clears the pick.
    await canvas.click({ position: { x: 4, y: 4 } });
    await expect(page.getByTestId('surgical-card')).toHaveCount(0);
    await expect(page.getByTestId('surgical-pick-hint')).toBeVisible();
  });

  test('looks through the operating microscope: approaches, magnification steps, circular field, markers', async ({ page }) => {
    await serve(page, 'content-colour');
    // Give the fixture an anatomical frame of a right ear, so the orientation markers have something to show.
    await page.route('**/TEST-COLOUR-01/manifest.json', async (route) => {
      const manifest = JSON.parse(
        await readFile(path.join(HERE, 'fixtures', 'content-colour', 'TEST-COLOUR-01', 'manifest.json'), 'utf8'),
      ) as Record<string, unknown>;
      manifest.anatomical_frame = { lateral: [1, 0, 0], anterior: [0, 1, 0], superior: [0, 0, 1] };
      await route.fulfill({ body: JSON.stringify(manifest), contentType: 'application/json' });
    });
    await page.goto('/');
    await page.getByTestId('open-surgical').click({ timeout: 8000 });
    const stage = page.getByTestId('surgical-stage');
    await expect(stage).toHaveAttribute('data-phase', 'ready', { timeout: 30_000 });
    await expect(page.getByTestId('surgical-view')).toHaveValue('free');
    await expect(page.getByTestId('surgical-markers')).toHaveCount(0);

    await page.getByTestId('surgical-view').selectOption('microscope');
    const status = page.getByTestId('surgical-scope-status');
    await expect(status).toContainText('10× · field 20 mm · working distance 250 mm');
    await expect(page.getByTestId('surgical-mag')).toHaveText('10×');
    // The fixture has neither canal nor membrane: the axis falls back to lateral and says so.
    await expect(page.getByTestId('surgical-hud')).toContainText('lacks the structures');

    // Markers on the rim: superior at the top, anterior to the right for a right ear.
    const canvas = page.getByTestId('surgical-canvas');
    const box = await canvas.boundingBox();
    if (!box) throw new Error('no canvas box');
    const centre = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const middle = async (id: string) => {
      const b = await page.getByTestId(id).boundingBox();
      if (!b) throw new Error(`no box for ${id}`);
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    };
    expect((await middle('surgical-marker-superior')).y).toBeLessThan(centre.y - 20);
    expect((await middle('surgical-marker-inferior')).y).toBeGreaterThan(centre.y + 20);
    expect((await middle('surgical-marker-anterior')).x).toBeGreaterThan(centre.x + 20);
    expect((await middle('surgical-marker-posterior')).x).toBeLessThan(centre.x - 20);

    // The circular field: black outside it.
    await page.waitForTimeout(400);
    const opening = await canvas.screenshot();
    const corner = await pixelAt(page, opening, 0.01, 0.02);
    expect(Math.max(...corner)).toBeLessThan(12);

    // Magnification moves in steps, from the buttons and the wheel, and stops at the last step.
    await page.getByTestId('surgical-mag-up').click();
    await expect(page.getByTestId('surgical-mag')).toHaveText('16×');
    await page.waitForTimeout(400);
    expect(Buffer.compare(opening, await canvas.screenshot())).not.toBe(0);
    await page.mouse.move(centre.x, centre.y);
    await page.mouse.wheel(0, -150);
    await expect(page.getByTestId('surgical-mag')).toHaveText('25×');
    await expect(page.getByTestId('surgical-mag-up')).toBeDisabled();

    // A drag tilts the microscope; the opening view brings the first picture back (the still picture is redrawn at
    // full scale, so only rounding may differ).
    await page.mouse.move(centre.x, centre.y);
    await page.mouse.down();
    await page.mouse.move(centre.x + 60, centre.y + 30, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(400);
    const tilted = await canvas.screenshot();
    await page.getByTestId('surgical-scope-reset').click();
    await expect(page.getByTestId('surgical-mag')).toHaveText('10×');
    await page.waitForTimeout(600);
    const back = await canvas.screenshot();
    const fromTilted = await meanDiff(page, tilted, back);
    const fromOpening = await meanDiff(page, opening, back);
    expect(fromTilted).toBeGreaterThan(1);
    expect(fromOpening).toBeLessThan(fromTilted / 4);

    // Picking works inside the field; a click outside it picks nothing.
    await canvas.click({ position: { x: box.width / 2, y: box.height / 2 } });
    await expect(page.getByTestId('surgical-card-name')).toHaveText('Malleus');
    await canvas.click({ position: { x: 3, y: 3 } });
    await expect(page.getByTestId('surgical-card')).toHaveCount(0);

    // The postauricular approach opens at its own magnification.
    await page.getByTestId('surgical-approach').selectOption('postauricular');
    await expect(page.getByTestId('surgical-mag')).toHaveText('6×');

    // Back to free turning: no field, no markers.
    await page.getByTestId('surgical-view').selectOption('free');
    await expect(page.getByTestId('surgical-markers')).toHaveCount(0);
    await expect(page.getByTestId('surgical-approach')).toHaveCount(0);
  });

  test('comes back after the device resets the graphics, and keeps a specimen for offline use', async ({ page }) => {
    await serve(page, 'content-colour');
    await page.goto('/');
    await page.getByTestId('open-surgical').click({ timeout: 8000 });
    const stage = page.getByTestId('surgical-stage');
    await expect(stage).toHaveAttribute('data-phase', 'ready', { timeout: 30_000 });
    const canvas = page.getByTestId('surgical-canvas');
    await page.waitForTimeout(500);
    expect(await tissueShare(page, await canvas.screenshot())).toBeGreaterThan(0.02);

    // Lose the graphics context the way a phone does under memory pressure, then give it back.
    await page.evaluate(() => {
      const c = document.querySelector<HTMLCanvasElement>('[data-testid="surgical-canvas"]');
      const ext = c?.getContext('webgl2')?.getExtension('WEBGL_lose_context');
      if (!ext) throw new Error('no WEBGL_lose_context');
      (window as unknown as { lose: WEBGL_lose_context }).lose = ext;
      ext.loseContext();
    });
    await expect(page.getByTestId('surgical-context-lost')).toBeVisible();
    await page.waitForTimeout(200);
    await page.evaluate(() => (window as unknown as { lose: WEBGL_lose_context }).lose.restoreContext());
    await expect(page.getByTestId('surgical-context-lost')).toHaveCount(0);
    await page.getByTestId('surgical-cut').fill('0.1');
    await page.waitForTimeout(500);
    expect(await tissueShare(page, await canvas.screenshot())).toBeGreaterThan(0.02);

    // Offline copy: every file of the specimen goes into the caches the service worker reads.
    const offline = page.getByTestId('surgical-offline');
    await expect(offline).toHaveAttribute('data-state', 'missing');
    await page.getByTestId('surgical-offline-keep').click();
    await expect(offline).toHaveAttribute('data-state', 'saved', { timeout: 15_000 });
    await expect(page.getByTestId('surgical-offline-status')).toContainText('opens without internet');
    const kept = await page.evaluate(async () => {
      const names = ['specimen-manifests', 'specimen-content'];
      const urls: string[] = [];
      for (const n of names) for (const r of await (await caches.open(n)).keys()) urls.push(new URL(r.url).pathname);
      return urls;
    });
    expect(kept.some((u) => u.endsWith('/TEST-COLOUR-01/manifest.json'))).toBe(true);
    expect(kept.some((u) => u.includes('/TEST-COLOUR-01/') && u.endsWith('.bricks'))).toBe(true);
    // Opening the screen again finds it kept.
    await page.getByRole('button', { name: 'Back' }).click();
    await page.getByTestId('open-surgical').click();
    await expect(page.getByTestId('surgical-offline')).toHaveAttribute('data-state', 'saved', { timeout: 15_000 });
  });

  test('is in Arabic, with the credit and the disclaimer', async ({ browser }) => {
    const context = await browser.newContext({ locale: 'ar-SY' });
    const page = await context.newPage();
    await serve(page, 'content-colour');
    await page.goto('/');
    await page.getByTestId('open-surgical').click({ timeout: 8000 });
    await expect(page.getByTestId('surgical-screen')).toContainText('الرؤية الجراحية');
    await expect(page.getByTestId('surgical-screen')).toContainText('تم تصميم التطبيق بإشراف د. علي ر. محمد');
    await expect(page.getByTestId('surgical-stage')).toHaveAttribute('data-phase', 'ready', { timeout: 30_000 });
    await context.close();
  });
});
