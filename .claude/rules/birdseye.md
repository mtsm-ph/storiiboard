---
paths:
  - "src/features/birdseye/**"
  - "src/core/model/plan*.ts"
  - "src/core/model/length*.ts"
  - "src/core/model/openings*.ts"
  - "src/core/model/setup*.ts"
  - "src/core/model/cameraGear*.ts"
  - "src/core/model/cameraLinks*.ts"
  - "src/core/model/fieldOfView*.ts"
  - "src/core/model/sensorModes*.ts"
  - "src/core/model/sunPath*.ts"
  - "src/core/model/sunSources*.ts"
  - "src/core/model/windowSun*.ts"
  - "src/core/model/coordinates*.ts"
  - "src/core/model/measurementSystem*.ts"
  - "src/core/model/recordIndex*.ts"
  - "src/core/model/recordsCaches.test.ts"
  - "src/core/checks/planLens.ts"
  - "src/core/ops/planEdits.ts"
  - "src/core/ops/copyPlanRows.test.ts"
  - "src/features/export/plan*"
  - "src/app/planUnits.ts"
  - "src/ui/icons/plan/**"
  - "scripts/planIconBoxes.ts"
  - "e2e/plan*.spec.ts"
  - "e2e/setups.spec.ts"
  - "e2e/quickSun.spec.ts"
  - "e2e/windowSun.spec.ts"
  - "e2e/bodiesLenses.spec.ts"
  - "e2e/library.spec.ts"
  - "e2e/perf.spec.ts"
  - "docs/PHASE6_DECISIONS.md"
  - "src/ui/canvas/**"
  - "src/app/shell/docking/layoutStore*.ts"
---
# Bird's-eye view

- Bird's-eye view (Phase 6; docs/PHASE6_DECISIONS.md, Kevin, Nov 13): top-down plan in real units. The file is
  always metres; the screen shows metres or feet by this computer's region (a Settings override), and lengths can be
  typed as "3.5m", "12ft" or 12' 6".
  - Items: walls, doors, windows, set pieces, cast marks and paths, cameras, lights, flags, diffusion. Each is a
    `plan_item` record under its `plan`, every change an op.
  - Three levels, each drawn once and shown live, never copied; an item's level is the `plan` it sits in:
    - The room (walls, doors, windows, set pieces, the underlay and its scale, north): a `plan` of kind `room` that
      scenes point to (`room_id`). A scene starts from a new room or one already drawn (its location's first); "Make
      a separate copy" gives a scene its own version.
    - Blocking (cast marks and paths): a `plan` of kind `blocking` under the scene, shown in each of its setups.
    - Cameras, lights, grip, sound and production items: a `plan` of kind `setup` under its setup. A new setup
      starts empty or from another setup's state, copied.
    - Anything can also be placed in one setup only (a cheated mark, an extra set piece).
    - Built in 6.2a: src/core/model/plan.ts (the readers; `scene.room_id` has one), src/core/model/length.ts, the
      plan host in src/features/birdseye/plan (1 canvas unit = 1 cm, converted only in planScale.ts; a wall is a
      rotated rectangle that snaps by its middle line's ends), the Plan and Selection tiles. The canvas core's
      scale, host tools and point-to-point runs (src/ui/canvas: scale.ts, pathRun.ts) are optional props: a board
      passes none and must behave exactly as before.
    - Built in 6.2b to 6.4: doors and windows sit in a wall (src/core/model/openings.ts); shared rooms and copies
      (planRooms.ts); the Library places the kit's icons, drawn as vectors from a generated table (scripts/
      planIconBoxes.ts writes iconBoxes.ts; never rasters); cameras (planCamera.ts, cameraLinks.ts: a frame is on
      one camera only), the Frames tile, the lens check (src/core/checks/planLens.ts). A deferred write (a wall run,
      a Library drop) carries the project it began in and writes nothing into another.
    - Built in 6.5 to 6.11: lights, flags and diffusion (planLight.ts), the legend (planLegend.ts), north and the
      sun (sunPath.ts, planSun.ts: the location's own zone only), marks and moves (planBlocking.ts: a mark's `order`
      numbers it, never its drawing order), layers (planLayers.ts: this computer's settings, never the project),
      underlay and measure, plans on paper (src/features/export/planPages.ts, planRender.tsx: to a round scale, every
      layer printed), and the 300-item performance test (e2e/perf.spec.ts, SB_PERF=1).
    - Built in 6.17 to 6.21 (Kevin, Nov 14 and 15): walls stop cones and beams (src/core/model/planSightlines.ts; a
      Stop at walls switch per camera and light, `stop_at_walls` stored only when false), and the cut follows a drag,
      a turn and a resize live, made by the drop's own function (liveSights.ts through the canvas core's optional
      `liveItems`); an icon with a real footprint is drawn as an outline at true size, a symbol at its own size;
      a department's print shows the room (walls, doors and windows in full), the set pieces, the cameras with their
      cones and the cast marks dimmed, and that department's items in full (set pieces in full on art's); the watermark on a plan sits inside the plan box
      (src/features/export/planStamp.ts), never over the legend or the title. The canvas keeps an item's drawing
      while its `draw` function is the same: a host hands a new `draw` whenever what it shows changes. Readers that
      tiles call on every edit read an index kept per records object (src/core/model/recordIndex.ts), never a scan. A
      reader that depends on only some records keeps its result by a token of those records (`unchangedToken`,
      6.26; the sun's list of record types is `SUN_TYPES` in sunSources.ts and a new reader's type joins it), and
      chrome that an edit doesn't concern doesn't redraw: src/features/birdseye/plan/editCost.test.ts counts the
      work one edit causes and fails when a per-edit reader appears.
  - Setups are numbered within the scene (Setup 1, 2, 3), never lettered: shot numbers use the letters (12A). The
    number comes from the order, never stored. Built in 6.0: src/core/model/setup.ts (`frameSetupId` is the one
    reader: a setup in another scene, in the Trash or gone reads as none), the Setups tile
    (src/features/birdseye), the frame menu and the Inspector's Setup row. A tile new to a built-in workspace is
    added once to a saved layout (`TILES_ADDED` in src/app/shell/docking/layoutStore.ts). Lists reorder by pointer
    events, never HTML5 drag and drop (it is off in the Windows app while file drop is on).
  - Camera bodies and lenses are `gear_item` records: a body has its recording mode's sensor width and height in mm
    (a short table from the makers' spec pages; phones use 36 × 24 mm, "Focal lengths as full-frame equivalents"); a
    lens has its focal range and squeeze.
  - Camera field of view = 2 * atan(width / (2 * focal_length)), where width is what the project's frame sees, not
    the whole sensor: the mode's area after de-squeeze (sensor_width × squeeze, by sensor_height), with the project's
    `aspect_ratio` fitted inside. An anamorphic lens on its side: the squeeze turns with the camera (Kevin, Nov 14),
    so "On its side" de-squeezes first, then turns the de-squeezed area; on a 35.6 × 20.0 mm mode with a 2× lens
    and a 2.39:1 frame, 50 mm on its side sees 20.0 mm of width, 22.6°. One
    function: src/core/model/fieldOfView.ts (6.1). Bodies, lenses and a frame's lens (`lens_id`; one reader,
    `frameLens`): src/core/model/cameraGear.ts; the sensor table: sensorModes.ts, each entry with its source.
    A camera reads its lens live from its frame, never a copy.
  - A light carries its watts (from its gear item, or typed); the legend totals the setup's watts. A height that's
    set shows as a small label by its item and in the legend.
  - North is one per room. The sun path draws the real sun for the frames' location and shoot day (SunCalc, the
    location's time zone); with no location, day or north it says what's missing and draws nothing.
    Quick sun (6.5.5): a sun path can hold its own coordinates and date for a setup with no location or shoot day;
    the setup's win where one frame gives both, a setup half is never paired with another frame's half, and the
    item says which it uses (one reader: src/core/model/sunSources.ts, what `get_plan` will return). Coordinates
    are typed or pasted in any form Google Maps copies (src/core/model/coordinates.ts), on a sun path and on a
    location (no address search, no request). A compass at the plan's top right shows north and the sun: chrome,
    never printed, never stored.
    Sun through the windows (6.5.6, src/core/model/windowSun.ts): for a window in an outside wall, its facing and
    the hours direct sun can come through on that date, always with "Buildings and trees outside aren't known";
    a rollup, never stored. Heights for the 3D set (planHeights.ts), optional, in metres: a room's ceiling, a
    window's sill and top (its height is top − sill when both are set), a door's height.
  - Layers per department: camera (DP), lighting (gaffer), grip, art, cast blocking. A focus view, not access control.
  - A plan never follows the app's theme, as boards: it is paper and ink, or the Dark view (Kevin, Nov 16, 6.5.1):
    a toggle on the canvas, remembered on this computer, never in the project. PDFs, PNGs and prints stay on paper.
  - Export: PDF and PNG per setup, and two packets, each one PDF: a scene (a page per setup) and a shoot day (every
    setup with a frame that day, in the day's order). Paper by region, as call sheets.
