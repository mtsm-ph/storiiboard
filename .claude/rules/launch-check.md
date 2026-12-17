---
paths:
  - "src-tauri/src/launch_check.rs"
  - "src/app/launchCheck/**"
  - "scripts/launchCheck*"
  - "docs/briefs/launch-check*.md"
  - "src/app/pdfjsUse.test.ts"
  - "src/features/script/readPdf.ts"
  - "src/core/media/makeCanvas.ts"
  - "src-tauri/src/lib.rs"
  - "e2e/macWebKit.spec.ts"
---
# Launch check

- The launch check (6.27l, Kevin, Nov 20): with `STORIIBOARD_LAUNCH_CHECK=1` in the environment, and only then, the
  app starts in a self-check mode (src-tauri/src/launch_check.rs, src/app/launchCheck). It makes the main window,
  loads the page, breaks the page's policy once on purpose to see it refused and reported, reads a built-in PDF
  through the PDF worker, fetches both worker scripts and reads their policy, sees no other violation, and only then
  reads a built-in picture through the accent reader's worker (the one step that needs a canvas, so everything else is
  proven first on every machine; Kevin, Dec 6), looks once more for violations, then quits with 0. A step that fails is named on stdout and by the exit code (10 + n; 30 + n
  when the 90 s limit ends; 3 for a quit before the end). The mode does nothing else: none of the app's own start-up
  work, no project, no request (net.rs refuses every one). Both installer jobs run it on the app just built
  (scripts/launchCheck.sh). What it can and can't prove is in docs/briefs/launch-check.md. It is the one test that
  runs in the real webviews: Playwright's WebKit is newer than any Safari, so an end-to-end test can pass where the
  Mac app fails. Its first run on a Mac found one (6.27p): pdf.js's `getTextContent` reads a stream with `for await`,
  which Safari's engine lacks, so the Mac app could not read a PDF; src/features/script/readPdf.ts reads through
  `streamTextContent` and a reader instead, and src/app/pdfjsUse.test.ts keeps it so. Its accents step asks the
  worker alone. When the worker fails at its canvas (not at decoding the picture) and the page reads the same picture,
  the step passes by the page and says so, and scripts/launchCheck.sh refuses such a pass unless it is given
  `--accents-by-page-ok`, which only the Mac installer job gives (6.27r, Kevin, Nov 20: GitHub's Mac has a virtual
  GPU; Windows and a real Mac stay strict). The verdict is the page's own read (Kevin, Dec 6): when the page itself
  reads no canvas back, whatever the worker did, the step says "can't be checked on this machine", which the flag lets
  through with `launch check: canvas: can't be checked on this machine` in the log and the job summary (each report
  counts those runs) and which is red without it. A branch named `checkpoint/launch-<name>` runs only the ffmpeg sources
  and the two installers, launch check included: about a quarter of an hour. It is a checkpoint to merge on only for a
  PR that changes the launch check alone (its page file, its Rust module, its script, their tests, docs; Kevin, Nov 21),
  since no other run exercises it; for anything else, never.
