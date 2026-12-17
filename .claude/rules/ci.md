---
paths:
  - ".github/**"
  - "osv-scanner.toml"
  - "scripts/addedNames*"
  - "scripts/advisories*"
  - "scripts/ffmpeg/**"
  - "scripts/launchCheck.sh"
---
# CI

- CI (Kevin, Nov 4): every PR runs quick checks on Linux (lint, types, unit tests, Rust tests); a newer push cancels
  the outdated run. A checkpoint run (.github/workflows/checkpoint.yml) adds the end-to-end smoke set
  (e2e/smoke.spec.ts) on Linux, the whole end-to-end suite in WebKit on a Mac (Kevin, Nov 14) and in Chromium on
  Linux at one worker per core (`--workers=100%`, Kevin, Nov 18: 4 cores while the repo is public, 2 once private;
  if timeouts still show, the default, never a longer timeout), and the Mac and Windows installers, each listing what
  its bundle carries and then starting the app it just built in its launch check (below). A job red only because of
  GitHub's machine is rerun, never waved through, and the report says so; red twice for the same cause goes to Kevin.
- Actions are pinned by full commit SHA, the version in a comment on the same line (Kevin, Dec 12): GitHub's own and
  the four outside ones (rust-toolchain, rust-cache, setup-msys2, tauri-action). A pin moves only on Kevin's word, to a
  release at least two weeks old. Every checkout has `persist-credentials: false`.
