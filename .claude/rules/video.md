---
paths:
  - "src/features/video/**"
  - "src/core/media/video*.ts"
  - "src/core/media/mp4*.ts"
  - "src/core/media/timecode*.ts"
  - "src/core/media/lut*.ts"
  - "src/app/playback*.ts"
  - "src/app/video*.ts"
  - "src/app/luts.ts"
  - "src/app/project/PlaybackCopies.tsx"
  - "src-tauri/src/video.rs"
  - "src-tauri/src/playback.rs"
  - "e2e/video.spec.ts"
  - "e2e/player.spec.ts"
  - "e2e/lut.spec.ts"
  - "e2e/media.spec.ts"
---
# Video

- Video: play proxies, never originals. Comma and period step frames; I and O set in and out.
  - Crop, then grab a still or a short clip straight into a frame.
  - Proxies are H.264 from the hardware encoder (VideoToolbox on Mac, Media Foundation on Windows).
- Cloud links: one shared link per project; list, download and relink media.
- Missing media: flag it clearly and offer relink. Device-wide file search is a later phase.
