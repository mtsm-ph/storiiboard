---
paths:
  - "src-tauri/src/heic.rs"
  - "src-tauri/src/exif.rs"
  - "src-tauri/src/picture_door.rs"
  - "src-tauri/testdata/heic/**"
  - "src/core/media/image.ts"
  - "src/core/media/heic*.ts"
  - "src/core/media/cleanPicture*.ts"
  - "src/core/media/readablePicture*.ts"
  - "src/core/storage/picture*.ts"
  - "src/app/heicPicture*.ts"
  - "src/app/photoExif*.ts"
  - "src/app/pictures*.ts"
  - "src/core/model/scoutPhoto*.ts"
  - "src/core/model/sunPhoto*.ts"
  - "src/features/locations/LocationPhotos.tsx"
  - "src/features/locations/scoutPhoto*.ts"
  - "scripts/heicFixtures*.ts"
  - "scripts/fixturePhotos*.ts"
  - "e2e/scoutPhotos.spec.ts"
  - "e2e/pictures.spec.ts"
  - "e2e/heicStandIn.ts"
  - "src/core/media/canvas.ts"
  - "src-tauri/src/sbd.rs"
  - "src/core/storage/projectJson*.ts"
  - "src/app/projects/leftOutFiles*.ts"
  - "src/core/model/sunSources*.ts"
  - "src/core/model/planSun*.ts"
---
# Photos

- HEIC photos on Windows (6.27n, Kevin, Nov 19 and 20): WebView2 can't decode a HEIC, so when the page's own decode
  fails and the file looks like one (its type, its name or the HEIF brand in its first bytes), the page asks Rust
  (`heic_picture`, src-tauri/src/heic.rs, through src/core/media/image.ts and src/app/heicPicture.ts). ffmpeg decodes
  it, upright, fitted inside 2560 px, as a PNG tagged with the file's own colour: its ICC profile carried (at most
  64 KiB, else the photo is refused), else its four-number tag as cICP, else sRGB. The page then stores from it what
  a Mac stores. 64 MiB in at most, 10 s, two decodes at a time, an HDR photo refused with a line, and over 120
  megapixels refused before any decode (the picture, and its grid's tiles as ffmpeg counts them; 6.27v). A key image
  and a company logo come in the same way (`readablePicture` in image.ts, 6.27z). The Mac changes nothing: WebKit
  reads HEIC itself. While two or more files are being added the status line counts them ("Reading 3 of 30…").
    Scout photos (6.27, Kevin Nov 16 and 17): a location's photo keeps its EXIF date, time and GPS (read in Rust,
    src-tauri/src/exif.rs, which checks every block itself before the library reads it; a HEIC's block is found by
    heic.rs's own box reader, its Exif item through iinf and iloc, no library code copied: 6.27y; a refused photo,
    or a HEIC whose boxes can't be followed, still imports and the status line says so); one photo can be the
    location's light reference. Every picture the
    page encodes is cleaned in `canvasBlob` (6.27b, src/core/media/cleanPicture.ts): kept by a list, never removed by
    one, the colour profile at most 64 KiB as stored; Rust's door (picture_door.rs, sbd.rs) and the in-page build
    refuse anything else, both readers tested against one shared list of statements; an import leaves out a stored
    file whose bytes don't match its hash and says where. With a setup's
    "light reference" switch on (`at_photo`), the sun is drawn wholly from the photo, with or without a shoot
    day: its date and time, its own GPS or else its location's place, and the zone of the place used (the
    location's at its own pin); the mark and the Selection tile say which place.
