---
paths:
  - "src/features/callsheets/**"
  - "src/features/locations/**"
  - "src/core/model/callsheet*.ts"
  - "src/core/model/sunTimes*.ts"
  - "src/core/model/emergencyNumbers*.ts"
  - "src/core/model/directions*.ts"
  - "src/core/model/location*.ts"
  - "src/core/model/company*.ts"
  - "src/core/model/mercator*.ts"
  - "src/core/model/paper*.ts"
  - "src/core/model/countries*.ts"
  - "src/core/checks/callSheetChecks*.ts"
  - "src/core/ops/callsheetEdits.ts"
  - "src-tauri/src/weather.rs"
  - "src-tauri/src/hospital.rs"
  - "src-tauri/src/tiles.rs"
  - "src-tauri/src/timezone.rs"
  - "src/app/tileQueue*.ts"
  - "src/app/mapTiles*.ts"
  - "src/app/directionsApp.ts"
  - "src/app/weatherUnits.ts"
  - "src/app/timeZone.ts"
  - "src/app/company/**"
  - "e2e/callSheets.spec.ts"
  - "e2e/locations.spec.ts"
  - "docs/PHASE4_DECISIONS.md"
  - "src/core/storage/migrations/**"
  - "src/core/model/person*.ts"
  - "src/features/people/personEdits*.ts"
---
# Call sheets

- Call sheets: generated per shoot_day from linked records, with editable notes; PDF and web. Built in 4.1: the Call
  sheet tile in Production (src/core/model/callsheet.ts), a `callsheet` record under its day holding only its notes,
  never their text in History. Built in 4.2: who's on a day is the day's `people_ids` (a day without it, from before
  4.2, means everyone), calls and cast times on the `callsheet` record, and a person's `contact_on_sheet`. Built in
  4.3: sun times per location (src/core/model/sunTimes.ts), in the location's `time_zone` or the zone tzf-rs finds.
  Built in 4.4: the forecast per location (src-tauri/src/weather.rs, src/features/callsheets/forecast.ts), cached in
  `lookups` and in memory, renewed with If-Modified-Since; Settings → App, Weather units. Built in 4.5: Find nearest
  hospital (src-tauri/src/hospital.rs, sharing geocode.rs's queue), a safety box per location, the emergency number
  from src/core/model/emergencyNumbers.ts by the location's `country_code`. Built in 4.6: Export PDF… on the Call sheet
  tile (src/features/callsheets/callSheetPdf.ts), Paper by region or chosen, Settings → App, Directions open in.
  Built in 4.7: Issue keeps the PDF as a `media` record under the `callsheet`, locks the day's scenes in the same op
  group, and compares later sheets through a fingerprint recipe frozen per version (src/features/callsheets/
  fingerprint.ts: a new recipe is a new version; never edit an old one). Built in 4.8: `callSheetChecks` in
  src/core/checks (location details, departments, HMU, golden hour, rain), cached per records, saying which checks it
  skipped without a zone or forecast; a strip on the sheet, a count in Shoot days, an ask before issuing.
  Built in 4.9: the location map (src/features/locations/LocationMap.tsx), tiles through src-tauri/src/tiles.rs
  (cache in the app's cache folder, 200 MB, at most 2 requests, only the tiles in view via src/app/tileQueue.ts), the
  pin dragged or moved from the keyboard (`map_moved`), one's own tile server in Settings → Online services (asked
  natively by Rust, no key in the address).
  Built in 4.10: the map on the call sheet, on screen (read-only) and in the PDF, composed from the tiles into one
  image per location (src/features/callsheets/composeMap.ts, gatherSheetMaps.ts), with its credit.
  Built in 4.11 (Kevin, Nov 10): the sheet lists only Need-to-shoot frames (`sheetFrames`); the Calendar keeps all.
  Built in 4.12: the header prints the attached company's name and logo (the logo redrawn in sRGB for the PDF).
  Built in 4.13: each emergency number is an emergency line or ambulance only, labelled so; every entry names its
  official source in src/core/model/emergencyNumbers.ts.
  - Include call times, scenes, cast with character and HMU times, crew by department, locations with map and parking,
    nearest hospital, weather, sunrise and sunset, golden hour, gear and notes.
  - Answered Nov 9 (docs/PHASE4_DECISIONS.md): live while drafting; Issue keeps the PDF as sent and locks the day's
    shot numbers in the same step, then "Changed since issued" (a new forecast doesn't count); each issued PDF prints
    its version and issue time, "Revised" from version 2 (in Spanish "Emitir", "Emitida" and "Actualizada", never
    "Revisada", which reads as "checked": Kevin, Nov 11). Calls are overrides of the day's crew call per department
    and per person; cast call, HMU ready and on set. Only the people on the day ("Add everyone" for a small crew);
    phone and email print only where the person's record allows it (on by default for crew, off for cast). Times in
    the location's time zone, editable on the location. Sun: golden hour from 6° above to 4° below the horizon, blue
    hour 4° to 6° below. Weather units by region (°F and mph in the US, °C and km/h elsewhere), a Settings override;
    the sheet says when the forecast was fetched. Paper by region (Letter or A4), a choice in Export. The safety box
    prints the location's country's emergency number from an editable table in the code.
  - The map on paper: address, coordinates, link and QR (4.6), then a map image from the tile cache with its credit
    (4.10). The QR and Copy map link give directions in the app chosen in Settings: Google Maps (default), Apple Maps
    or OpenStreetMap. A link only; the app never contacts Google.
- Location map (4.9): drawn with react-konva from tiles fetched through Rust; the pin can be dragged to where the crew
  should go (an entrance, a basecamp), which saves the location's place.
