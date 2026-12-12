# Brief: the whole-pixel helper predicts the viewport (Dec 12)

## Why
`e2e/wholePixels.ts`'s `wholePixelCentre` resizes the viewport until a canvas's centre lands on a whole CSS pixel, so
screenshots and pointer maths are exact. It walks one pixel at a time. Since the tile accent's wider columns (#281),
the Setup workspace's plan centre moves by 333/704 px per px across and is whole only every ~74 px, so the walk took up
to ~174 steps and `e2e/planUnderlay.spec.ts:257` timed out twice on Linux at checkpoint dec09-b (`tries` had been
raised to 400). A timeout is never fixed by a longer timeout (CLAUDE.md).

## State
The working tree holds an unrun, unchecked draft (staged): `e2e/wholePixelSearch.ts` (a pure least-squares predictor:
fit centre = a × size + b from measurements, try the nearest size at or above the start where it crosses a whole
pixel; each miss adds a measurement), its Vitest `e2e/wholePixelSearch.test.ts`, a recorded fixture
`e2e/fixtures/wholePixels/setupCentres.json` (Chromium's real Setup centres in 128ths of a px), `e2e/wholePixels.ts`
using it, and `planUnderlay.spec.ts`'s `tries: 400` → `tries: 24` (this brief asks for that change).

## Do
1. Read the draft end to end, finish it and make it correct. The search must stay within the `tries` budget on every
   start size in the fixture, across and down; the Vitest test proves that against the fixture and against made-up
   layouts (slopes, offsets, sixty-fourth rounding).
2. Every other caller of `wholePixelCentre` keeps working: find them (`grep -rn wholePixelCentre e2e`), and set any
   `tries` above 24 to what the predictor needs, never higher than before. Name each in the report.
3. If a caller's start size, the viewport's limits or a caller's own resize make the predictor wrong, fall back to the
   old walk for the remaining tries, and say so in the report.

## Checks
- `npm run test:unit -- e2e/wholePixelSearch.test.ts` (never npx vitest).
- `npx playwright test e2e/planUnderlay.spec.ts --project=chromium` and every other spec that calls `wholePixelCentre`,
  in Chromium only, 4 workers (the default), one run at a time. Read the passed and failed counts. Then run
  planUnderlay.spec.ts three more times with `--repeat-each=3`; report each test's time for the whole-pixel step if the
  helper can log it to test-results/.
- `npm run lint`.

## Don't
- Never weaken, skip or delete an existing assertion; the only test change allowed is the `tries` values above.
- Don't touch screenshots or baselines, src/, src-tauri/, .claude/ or .github/. Never commit.
