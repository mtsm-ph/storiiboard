import { expect, test, type Page } from '@playwright/test';

// A measurement, never merged (Kevin, Dec 12): the ResizeObserver work the tiles cause in a browser, on load and while
// a column is dragged, run on the trees before and after the tile accent (#281) so the two can be compared. It never
// fails on the numbers, only when the page can't be driven. It relies on nothing but what both trees have: the app
// opened as e2e/docking.spec.ts opens it, the Sections navigation and the Storyboard workspace's "Resize Scenes and
// Storyboard" splitter.

interface Callback {
  /** performance.now() as the callback began. */
  at: number;
  entries: number;
  /** Of those, entries for a dock tile (a section with data-stack-id), which only #281's tiles observe. */
  tileEntries: number;
  ms: number;
}

interface Probe {
  constructions: number;
  observes: number;
  callbacks: Callback[];
}

type ProbeWindow = Window & { __resizeProbe?: Probe };

const QUIET_MS = 1_000;
const CAP_MS = 20_000;
const RUNS = 5;
const commit = process.env.GITHUB_SHA ?? 'local';

// Runs in the page before the app: wraps ResizeObserver to count its work, behaviour unchanged.
function installProbe() {
  const probe: Probe = { constructions: 0, observes: 0, callbacks: [] };
  (window as ProbeWindow).__resizeProbe = probe;
  const Original = window.ResizeObserver;
  if (typeof Original !== 'function') return;
  class CountingResizeObserver extends Original {
    constructor(callback: ResizeObserverCallback) {
      super((entries, observer) => {
        const at = performance.now();
        try {
          callback.call(observer, entries, observer);
        } finally {
          const tileEntries = entries.filter((entry) => entry.target.matches('section[data-stack-id]')).length;
          probe.callbacks.push({ at, entries: entries.length, tileEntries, ms: performance.now() - at });
        }
      });
      probe.constructions += 1;
    }

    override observe(target: Element, options?: ResizeObserverOptions) {
      probe.observes += 1;
      super.observe(target, options);
    }
  }
  window.ResizeObserver = CountingResizeObserver;
}

/** Waits in the page until no callback has fired for QUIET_MS (at most CAP_MS); the page's performance.now(). */
async function waitForQuiet(page: Page): Promise<{ now: number; quiet: boolean }> {
  return page.evaluate(
    async ({ quietMs, capMs }) => {
      const probe = (window as ProbeWindow).__resizeProbe;
      if (!probe) throw new Error('the ResizeObserver probe is not installed in the page');
      const start = performance.now();
      for (;;) {
        const now = performance.now();
        const last = probe.callbacks.at(-1)?.at ?? -Infinity;
        if (now - Math.max(last, start) >= quietMs) return { now, quiet: true };
        if (now - start >= capMs) return { now, quiet: false };
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    },
    { quietMs: QUIET_MS, capMs: CAP_MS },
  );
}

async function probeOf(page: Page): Promise<Probe> {
  const probe = await page.evaluate(() => (window as ProbeWindow).__resizeProbe ?? null);
  if (!probe) throw new Error('the ResizeObserver probe is not installed in the page');
  return probe;
}

/** The numbers for the callbacks from `from` on (and before `to`), settle measured from `from`. */
function summary(probe: Probe, from: number, to = Infinity) {
  const picked = probe.callbacks.filter((c) => c.at >= from && c.at < to);
  const last = picked.at(-1);
  return {
    callbacks: picked.length,
    entries: picked.reduce((sum, c) => sum + c.entries, 0),
    tileEntries: picked.reduce((sum, c) => sum + c.tileEntries, 0),
    msInCallbacks: Math.round(picked.reduce((sum, c) => sum + c.ms, 0) * 100) / 100,
    settleMs: last ? Math.round((last.at - from) * 100) / 100 : 0,
  };
}

function print(line: Record<string, unknown>) {
  console.log(`TILE-ACCENT-PROBE ${JSON.stringify(line)}`);
}

/** Opens the app clean, as e2e/docking.spec.ts does, with the probe installed before the app loads. */
async function open(page: Page) {
  await page.addInitScript(installProbe);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await page.evaluate(() => {
    window.localStorage.clear();
  });
  await page.reload();
  await expect(page.getByRole('navigation', { name: 'Sections' }), 'the Sections navigation never showed').toBeVisible();
  const ready = await page.evaluate(() => typeof (window as ProbeWindow).__resizeProbe === 'object');
  if (!ready) throw new Error('the ResizeObserver probe is not installed in the page');
}

for (let run = 1; run <= RUNS; run++) {
  test(`A: on load, run ${String(run)}`, async ({ page }) => {
    test.setTimeout(90_000);
    await open(page);
    const { quiet } = await waitForQuiet(page);
    const probe = await probeOf(page);
    // From navigation (performance.now()'s origin) to the last callback.
    print({
      scenario: 'A',
      run,
      ...summary(probe, 0),
      quiet,
      constructions: probe.constructions,
      observes: probe.observes,
      userAgent: await page.evaluate(() => navigator.userAgent),
      commit,
    });
  });

  test(`B: while a column is dragged, run ${String(run)}`, async ({ page }) => {
    test.setTimeout(90_000);
    await open(page);
    await waitForQuiet(page);

    const splitter = page.getByRole('separator', { name: 'Resize Scenes and Storyboard' });
    if ((await splitter.count()) !== 1) throw new Error('the "Resize Scenes and Storyboard" splitter is not on the page');
    const line = await splitter.boundingBox();
    if (!line) throw new Error('the "Resize Scenes and Storyboard" splitter has no box on screen');
    const x = line.x + line.width / 2;
    const y = line.y + line.height / 2;

    await page.mouse.move(x, y);
    const dragStart = await page.evaluate(() => performance.now());
    await page.mouse.down();
    // Held, as docking.spec.ts does, so the magnet never pulls the line onto another one: a straight 300 px drag.
    await page.keyboard.down('ControlOrMeta');
    for (let step = 1; step <= 30; step++) {
      await page.mouse.move(x + step * 10, y);
      await page.waitForTimeout(16);
    }
    const release = await page.evaluate(() => performance.now());
    await page.mouse.up();
    await page.keyboard.up('ControlOrMeta');
    const { quiet } = await waitForQuiet(page);
    const probe = await probeOf(page);

    // The drag window's numbers, settle from the press to its last callback; then the same after the release.
    print({
      scenario: 'B',
      run,
      ...summary(probe, dragStart, release),
      afterRelease: { ...summary(probe, release), quiet },
      constructions: probe.constructions,
      observes: probe.observes,
      userAgent: await page.evaluate(() => navigator.userAgent),
      commit,
    });
  });
}
