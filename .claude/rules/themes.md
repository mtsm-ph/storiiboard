---
paths:
  - "src/ui/theme/**"
  - "src/app/theme/**"
  - "src/app/projectAppearance.tsx"
  - "src/core/media/makeCanvas.ts"
  - "src/core/media/canvas.ts"
  - "e2e/projectTheme.spec.ts"
  - "e2e/theme*.spec.ts"
  - "e2e/tileAccent.spec.ts"
---
# Project themes

- Project themes (Phase 1): colours come from the project's logo or key image, worked out on the device.
  - The accent is the most saturated usable colour, adjusted only as far as AA needs. Backgrounds come from 12
    curated hue families, light and dark, so no theme can be unreadable.
  - The theme's tokens are stored in the project record; a project without an image uses the default theme.
  - Run every generated theme through the axe checks, light and dark.
  - The image's accents are read in a Web Worker; when the worker can't start, dies, reports an error or takes too
    long, the page reads them itself, and a person sees an error only when the page fails too (6.27r, Kevin, Nov 20).
    No code calls `new OffscreenCanvas` directly: `makeCanvas` (src/core/media/makeCanvas.ts, re-exported by
    canvas.ts) falls back to a `<canvas>` where there is none (macOS 13.0 to 13.2).
