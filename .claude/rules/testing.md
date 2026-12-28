---
paths:
  - "e2e/**"
  - "playwright.config.ts"
  - "vite.config.ts"
  - "src-tauri/worker-csp.txt"
  - "src-tauri/src/worker_csp.rs"
  - "scripts/e2eCsp*"
  - "scripts/vitest*"
  - "scripts/failedTests*"
  - "src/app/fileAccess.ts"
  - "src/app/cspFetch.test.ts"
  - "src/core/storage/memoryDriver*.ts"
---
# Testing

- Tests: Vitest (unit), Playwright (end to end). Dev builds opened with `?files=memory` keep real projects in the page
  (sql.js, dev only, src/app/fileAccess.ts), so end-to-end tests can create, edit, reload and reopen projects. The
  tests' server has no hot reload and its page opens no socket (Kevin, Nov 11; `noDevSocket` in vite.config.ts), so
  no console error is ever filtered.
- The end-to-end tests run under the installed app's content security policy (6.13): a violation fails the test.
  Every worker runs under its own, stricter policy (src-tauri/worker-csp.txt, 6.27i: no network, no eval), which the
  app sends on every JavaScript response (src-tauri/src/worker_csp.rs) and the test server likewise; Tauri puts the
  page's policy only on .html, and a worker never inherits it.
- The unit suite's node driver doesn't sync each commit (src/core/storage/testNoSync.ts). A test about what reaches
  the disk (journals, lock files, staged renames, backups' copy and check, migration backups, a file's raw bytes) opts
  back in with `setSyncForTests(true)` in `beforeAll` and `false` in `afterAll` (Kevin, Dec 18).
- A test that holds a font's file back (Dec 28): open or reload the page with `{ waitUntil: 'commit' }`, since WebKit
  asks for the font before the page's load event, which then waits for it. Read whether the font is there from the
  face's own `status` (in `document.fonts`), never from `document.fonts.check()`: WebKit says true of a face that is
  still on its way.
