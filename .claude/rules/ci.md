---
paths:
  - ".github/**"
  - "osv-scanner.toml"
  - "scripts/addedNames*"
  - "scripts/advisories*"
  - "scripts/ffmpeg/**"
  - "scripts/launchCheck.sh"
  - "playwright.config.ts"
---
# CI

- Actions are pinned by full commit SHA, the version in a comment on the same line (Kevin, Dec 12): GitHub's own and
  the four outside ones (rust-toolchain, rust-cache, setup-msys2, tauri-action). A pin moves only on Kevin's word, to a
  release at least two weeks old. Every checkout has `persist-credentials: false`.
