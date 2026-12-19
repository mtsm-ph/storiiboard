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
- The Checkpoint's WebKit run on the Mac is three shards (Kevin, Dec 18), each its own Mac job (`--shard=i/3`, report
  `e2e-test-report-macos-<i>`); the job "Mac shards hold the whole suite" lists the whole suite and each shard and
  fails, naming the tests, on one in no shard or in two (scripts/shardCheck.ts). A red shard is rerun alone: that
  shard's job, not the run.
