---
paths:
  - ".github/**"
  - "osv-scanner.toml"
  - "scripts/addedNames*"
  - "scripts/advisories*"
  - "scripts/ffmpeg/**"
  - "scripts/launchCheck.sh"
  - "scripts/shardCheck*"
  - "playwright.config.ts"
---
# CI

- Actions are pinned by full commit SHA, the version in a comment on the same line (Kevin, Dec 12): GitHub's own and
  the four outside ones (rust-toolchain, rust-cache, setup-msys2, tauri-action). A pin moves only on Kevin's word, to a
  release at least two weeks old. Every checkout has `persist-credentials: false`.
- The Checkpoint's WebKit run on the Mac is three shards (Kevin, Dec 18), each its own Mac job (`--shard=i/3`, report
  `e2e-test-report-macos-<i>`); the job "Mac shards hold the whole suite" lists the whole suite and each shard and
  fails, naming the tests, on one in no shard or in two (scripts/shardCheck.ts). A red shard is rerun alone: that
  shard's job, not the run.
