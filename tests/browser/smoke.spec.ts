import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

const errors = new WeakMap<Page, string[]>();
const syntheticContextLoss = new WeakSet<Page>();
const scene = (page: Page) => page.locator('.scene-host');
const slider = (page: Page) => page.getByRole('slider');
const language = (page: Page) => page.locator('.language-control select');
const profile = (page: Page) => page.locator('.model-control select');
const speed = (page: Page) => page.locator('.speed select');
const play = (page: Page) => page.locator('.play-button');
const stageButton = (page: Page, stage: number) => page.locator('.process-rail .process-step').nth(stage);

test.beforeEach(({ page }) => {
  const collected: string[] = [];
  errors.set(page, collected);
  page.on('pageerror', error => collected.push(`pageerror: ${error.message}`));
  page.on('console', message => {
    if (message.type() !== 'error') return;
    const text = message.text();
    // Only the deliberate loss test may produce these specific browser/Three
    // messages. Initialization, shader and other WebGL errors still fail.
    const expectedLoss = /^(?:THREE\.WebGLRenderer: Context (?:Lost|Restored)\.?|WebGL: CONTEXT_LOST_WEBGL: loseContext: context lost)$/u;
    if (syntheticContextLoss.has(page) && expectedLoss.test(text)) return;
    collected.push(`console: ${text}`);
  });
});

test.afterEach(({ page }) => {
  expect.soft(errors.get(page) ?? [], 'no unexpected browser/runtime errors').toEqual([]);
});

async function readyScene(page: Page) {
  await expect(scene(page)).toHaveAttribute('data-ready', 'true');
  await expect(page.locator('canvas')).toHaveCount(1);
  await expect(scene(page).locator('canvas')).toBeVisible();
  await expect(scene(page).getByRole('alert')).toHaveCount(0);
}

async function counter(page: Page, name: 'render-frames' | 'shadow-updates') {
  return Number(await scene(page).getAttribute(`data-${name}`) ?? Number.NaN);
}

async function settledFrames(page: Page, timeout = 15_000) {
  let previous = -1;
  let stableObservations = 0;
  await expect.poll(async () => {
    const current = await counter(page, 'render-frames');
    stableObservations = current > 0 && current === previous ? stableObservations + 1 : 0;
    previous = current;
    return stableObservations;
  }, { message: 'paused scene stops requesting frames', intervals: [100], timeout }).toBeGreaterThanOrEqual(3);
  return previous;
}

async function openWithControlledClock(page: Page) {
  // Keep real WebGL events, but make playback time an explicit test input so
  // language/theme assertions cannot accidentally cross a six-second stage.
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  await page.goto('/?perf=1');
  await readyScene(page);
  await page.clock.pauseAt(new Date('2026-01-01T01:00:00Z'));
}

test('fresh defaults and display switches preserve playback; a factory switch resets the workspace', async ({ page }) => {
  const micronRequests: string[] = [];
  page.on('request', request => {
    if (/\/assets\/micron-.*\.js$/u.test(request.url())) micronRequests.push(request.url());
  });
  await openWithControlledClock(page);
  expect(micronRequests).toHaveLength(0);
  await expect(page.locator('html')).toHaveAttribute('lang', 'ja');
  await expect(page.locator('html')).toHaveAttribute('data-model', 'kioxia');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'day');
  await expect(page.getByRole('heading', { name: 'キオクシア 四日市', exact: true })).toBeVisible();
  await expect(stageButton(page, 2)).toHaveAttribute('aria-current', 'step');
  await expect(play(page)).toHaveAttribute('aria-label', '再生');
  const originalCanvas = await scene(page).locator('canvas').elementHandle();
  expect(originalCanvas).not.toBeNull();

  await stageButton(page, 7).click();
  await speed(page).selectOption('2');
  await play(page).click();
  await page.clock.runFor(160);
  const progressBeforeDisplayChanges = await slider(page).inputValue();
  await language(page).selectOption('en');
  await page.locator('.theme-control').getByRole('button', { name: 'Night', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'night');
  await expect(stageButton(page, 7)).toHaveAttribute('aria-current', 'step');
  await expect(play(page)).toHaveAttribute('aria-label', 'Pause');
  await expect(speed(page)).toHaveValue('2');
  await expect(slider(page)).toHaveValue(progressBeforeDisplayChanges);
  expect(await originalCanvas!.evaluate(element => element.isConnected)).toBe(true);

  await page.locator('.view-tabs button').nth(1).click();
  await page.locator('.label-toggle').click();
  await profile(page).selectOption('micron');
  await expect(page.locator('html')).toHaveAttribute('data-model', 'micron');
  await readyScene(page);
  expect(micronRequests).toHaveLength(1);
  await page.clock.runFor(32);
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'night');
  await expect(stageButton(page, 2)).toHaveAttribute('aria-current', 'step');
  await expect(play(page)).toHaveAttribute('aria-label', 'Play');
  await expect(speed(page)).toHaveValue('1');
  await expect(page.locator('.view-tabs button').first()).toHaveClass(/active/u);
  await expect(page.locator('.label-toggle')).toHaveAttribute('aria-pressed', 'true');
  expect(await originalCanvas!.evaluate(element => element.isConnected)).toBe(false);
  expect(Number(await slider(page).inputValue())).toBeCloseTo((2 + 1.8 / 6) / 16 * 100, 0);

  await page.clock.resume();
  await page.reload();
  await readyScene(page);
  await expect(profile(page)).toHaveValue('micron');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'night');
});

test('static processing advances the clock without drawing and wakes on the next transfer', async ({ page }) => {
  await openWithControlledClock(page);
  await play(page).click();
  await page.clock.runFor(400);
  const frames = await counter(page, 'render-frames');
  const progress = Number(await slider(page).inputValue());
  expect(frames).toBeGreaterThan(0);
  await page.clock.runFor(3200);
  expect(Number(await slider(page).inputValue())).toBeGreaterThan(progress);
  expect(await counter(page, 'render-frames')).toBe(frames);
  const shadows = await counter(page, 'shadow-updates');
  await page.clock.runFor(850);
  await expect(stageButton(page, 3)).toHaveAttribute('aria-current', 'step');
  await page.clock.runFor(100);
  expect(await counter(page, 'render-frames')).toBeGreaterThan(frames);
  expect(await counter(page, 'shadow-updates')).toBeGreaterThan(shadows);
});

test('paused camera motion reuses shadows; a same-stage slider seek redraws the moved FOUP', async ({ page }) => {
  // Orbit damping takes a fixed number of frames. Mesa software rendering
  // on Linux CI can take substantially longer to present those frames.
  const softwareCI = process.env.CI && process.platform === 'linux';
  if (softwareCI) test.setTimeout(150_000);
  await page.goto('/?perf=1');
  await readyScene(page);
  await expect(scene(page)).toHaveAttribute('data-shadow-updates', /^\d+$/u);
  await page.locator('.label-toggle').click();
  const initialShadows = await counter(page, 'shadow-updates');
  await slider(page).focus();
  await slider(page).press('Home');
  await expect(stageButton(page, 0)).toHaveAttribute('aria-current', 'step');
  await expect(play(page)).toHaveAttribute('aria-label', '再生');
  // A slow GPU can present the initial seek after the React controls change.
  await expect.poll(() => counter(page, 'shadow-updates')).toBeGreaterThan(initialShadows);
  await settledFrames(page);
  const shadowBeforeOrbit = await counter(page, 'shadow-updates');
  expect(shadowBeforeOrbit).toBeGreaterThan(0);
  const framesBeforeOrbit = await counter(page, 'render-frames');

  const canvas = scene(page).locator('canvas');
  await canvas.scrollIntoViewIfNeeded();
  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();
  const x = box!.x + box!.width * .3;
  const y = box!.y + box!.height * .6;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 65, y - 24, { steps: 4 });
  await page.mouse.up();
  await expect.poll(() => counter(page, 'render-frames')).toBeGreaterThan(framesBeforeOrbit);
  await settledFrames(page, softwareCI ? 90_000 : 15_000);
  expect(await counter(page, 'shadow-updates')).toBe(shadowBeforeOrbit);

  const framesBeforeSeek = await counter(page, 'render-frames');
  await slider(page).focus();
  await slider(page).press('ArrowRight');
  await expect.poll(async () => Number(await slider(page).inputValue())).toBeCloseTo(.1, 4);
  await expect(stageButton(page, 0)).toHaveAttribute('aria-current', 'step');
  await expect.poll(() => counter(page, 'render-frames')).toBeGreaterThan(framesBeforeSeek);
  await expect.poll(() => counter(page, 'shadow-updates')).toBeGreaterThan(shadowBeforeOrbit);
  await settledFrames(page);
  const settledShadows = await counter(page, 'shadow-updates');
  await settledFrames(page);
  expect(await counter(page, 'shadow-updates')).toBe(settledShadows);
  await expect(play(page)).toHaveAttribute('aria-label', '再生');
});

interface ModelMetadata {
  modelType: string;
  profile: string;
  language: string;
  memoryType: string;
  processes: { id: number; sourceIds: string[] }[];
  sources: { id: string; url: string }[];
  transportSystems: { sourceIds: string[] }[];
}

function glbMetadata(bytes: Buffer): ModelMetadata {
  expect(bytes.length).toBeGreaterThan(20);
  expect(bytes.readUInt32LE(0)).toBe(0x46546c67);
  expect(bytes.readUInt32LE(4)).toBe(2);
  expect(bytes.readUInt32LE(8)).toBe(bytes.length);
  expect(bytes.readUInt32LE(16)).toBe(0x4e4f534a);
  const jsonLength = bytes.readUInt32LE(12);
  const json = JSON.parse(bytes.subarray(20, 20 + jsonLength).toString('utf8').trimEnd()) as { nodes: { extras?: ModelMetadata }[] };
  const model = json.nodes.find(node => node.extras?.modelType === 'public-information-schematic')?.extras;
  expect(model, 'download contains the app model metadata').toBeDefined();
  return model!;
}

test('real GLB downloads describe the selected factory, language and evidence set @desktop', async ({ page }) => {
  await page.goto('/?perf=1');
  await readyScene(page);
  for (const selected of [
    { profile: 'kioxia', locale: 'en', sourceCount: 8, memoryType: '3D NAND', button: 'Save GLB' },
    { profile: 'micron', locale: 'zh', sourceCount: 13, memoryType: 'DRAM', button: '保存 GLB' },
  ]) {
    await profile(page).selectOption(selected.profile);
    await expect(page.locator('html')).toHaveAttribute('data-model', selected.profile);
    await language(page).selectOption(selected.locale);
    await readyScene(page);
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: selected.button, exact: true }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/\.glb$/u);
    expect(await download.failure()).toBeNull();
    const file = await download.path();
    expect(file).not.toBeNull();
    const bytes = await readFile(file!);
    expect(bytes.length).toBeLessThan(2_200_000);
    const metadata = glbMetadata(bytes);
    expect(metadata.profile).toBe(selected.profile);
    expect(metadata.language).toBe(selected.locale);
    expect(metadata.memoryType).toBe(selected.memoryType);
    expect(metadata.processes.map(process => process.id)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect(metadata.sources).toHaveLength(selected.sourceCount);
    const sourceIds = new Set(metadata.sources.map(source => source.id));
    expect(sourceIds.size).toBe(selected.sourceCount);
    expect(metadata.sources.every(source => source.id.startsWith(`${selected.profile}-`))).toBe(true);
    expect(metadata.processes.every(process => process.sourceIds.length > 0 && process.sourceIds.every(id => sourceIds.has(id)))).toBe(true);
    expect(metadata.transportSystems).toHaveLength(2);
    expect(metadata.transportSystems.every(item => item.sourceIds.length > 0 && item.sourceIds.every(id => sourceIds.has(id)))).toBe(true);
  }
});

test('real WebGL context loss freezes progress and recovery resumes the retained playback @desktop', async ({ page }) => {
  await openWithControlledClock(page);
  const canvas = scene(page).locator('canvas');
  const supportsLoss = await canvas.evaluate(element => {
    const canvas = element as HTMLCanvasElement;
    const context = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
    return Boolean(context?.getExtension('WEBGL_lose_context'));
  });
  test.skip(!supportsLoss, 'WEBGL_lose_context is unavailable; default canvas tests still require working WebGL.');
  await language(page).selectOption('en');
  await page.locator('.theme-control').getByRole('button', { name: 'Night', exact: true }).click();
  await speed(page).selectOption('2');
  await play(page).click();
  await page.clock.runFor(200);
  await expect(play(page)).toHaveAttribute('aria-label', 'Pause');
  syntheticContextLoss.add(page);
  await canvas.evaluate(element => {
    const canvas = element as HTMLCanvasElement;
    const context = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
    const extension = context?.getExtension('WEBGL_lose_context');
    if (!extension) throw new Error('WEBGL_lose_context disappeared before loss');
    (window as Window & { __fabSmokeLoss?: WEBGL_lose_context }).__fabSmokeLoss = extension;
    extension.loseContext();
  });
  await expect(scene(page).getByRole('alert')).toContainText('3D rendering was interrupted');
  // Let React publish the last pre-loss ref position before taking the frozen
  // UI baseline; this publication is not additional simulation time.
  await settledFrames(page);
  const frozenProgress = await slider(page).inputValue();
  const framesAtLoss = await counter(page, 'render-frames');
  await page.clock.runFor(500);
  await expect(slider(page)).toHaveValue(frozenProgress);
  expect(await counter(page, 'render-frames')).toBe(framesAtLoss);
  await expect(play(page)).toHaveAttribute('aria-label', 'Pause');
  await canvas.evaluate(() => {
    const harness = window as Window & { __fabSmokeLoss?: WEBGL_lose_context };
    if (!harness.__fabSmokeLoss) throw new Error('Missing smoke-test context extension');
    harness.__fabSmokeLoss.restoreContext();
    delete harness.__fabSmokeLoss;
  });
  await expect(scene(page).getByRole('alert')).toHaveCount(0);
  await page.clock.runFor(200);
  await expect.poll(() => counter(page, 'render-frames')).toBeGreaterThan(framesAtLoss);
  await expect.poll(async () => Number(await slider(page).inputValue())).toBeGreaterThan(Number(frozenProgress));
  await expect(stageButton(page, 2)).toHaveAttribute('aria-current', 'step');
  await expect(play(page)).toHaveAttribute('aria-label', 'Pause');
  await expect(speed(page)).toHaveValue('2');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'night');
  await expect(page.locator('canvas')).toHaveCount(1);
});
