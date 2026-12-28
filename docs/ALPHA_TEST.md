# Alpha test (by hand)

What to try by hand in the installed app, by feature, in the order a production uses it: one pass, now that the alpha
is fully built (Dec 28). It starts from the by-hand checklists of Phases 1 to 6 (docs/handoff-archive.md, docs/PLAN.md,
docs/DESKTOP_GAPS.md); every milestone adds its own items here. Each item is an action and what should happen, with
its milestone in parentheses. Items the docs record as already checked and closed are left out.

Marks: **[Kevin]** is a judgement only you can make (feel, look, print, colour). **[Mac]** and **[Windows]** need that
system's installed app; an item with neither works on either, and is worth doing on both where it says so.
**[Other PC]** needs a computer that isn't one of Kevin's two (Windows 10, a PC without WebView2, an N edition, a
mid Windows laptop, a managed PC): those are set apart at the end, so the main pass doesn't wait on them.

What CI already proves (Dec 19): the whole end-to-end suite runs in Chromium on Linux and in WebKit on three Macs, in
shards, on the app's in-page memory build, not the installed app. The Rust tests run natively on the Mac and Windows
installer jobs, on those systems' own file systems. The installers' launch check starts each app just built in its real
webview (WKWebView, WebView2) and runs its nine steps there. No CI run opens a project in the installed app, so a line
marked "(CI: …)" needs only a glance on the real app; the name after it is the spec or test that proves the rest.

## Install and first open

The installers are at the foot of the last checkpoint's page on GitHub (Actions, `checkpoint/dec28-f`, run
52329831733): `storiiboard-Windows` and `storiiboard-macOS`. GitHub deletes them a week after the run. Neither is
signed yet (Phase 8), so the first start asks: on Windows, More info, then Run anyway; on the Mac, right-click, Open, or
from macOS 15 on, Open Anyway in System Settings, Privacy & Security.

- [ ] [Windows] Install on Windows 11: the app opens and its window, title bar and scaling look right. (Phase 8)
- [ ] [Mac] Install on macOS 13.3 or later on Apple silicon: the app opens. On 13.0 to 13.2 it can't start yet
  (docs/HANDOFF.md, "Only Kevin"). (Phase 8)
- [ ] [Mac] [Windows] Double-click a .sbd with the app closed, then with it running: the project opens; on Windows a
  second launch hands its file to the window already open. (0.6)
- [ ] [Kevin] Double-click a .sbd: the window can show a flash of the wrong background before the page loads; say if
  it bothers you. (DESKTOP_GAPS A2)
- [ ] [Windows] Force-quit mid-edit and reopen: the edit is there, and ⌘Z (Ctrl+Z) after the restart still undoes it.
  Phase 0 ran these on the Mac only. (Phase 0)
- [ ] With Documents in iCloud Drive, OneDrive, Dropbox or Google Drive: New project says so once and starts in a local
  folder; opening a project from a synced folder says so once. (1.3)
- [ ] Open a project on one computer, then try the same file on the other: the second warns which computer has it
  open (the lock file). (1.2)
- [ ] With a synced project open on one computer, let a sync replace the file (an edit made on the other computer
  while this one was closed): the app stops writing and reopens the new version; nothing is lost. (1.2)
- [ ] [Mac] [Windows] The workers' own policy (src-tauri/worker-csp.txt), in a debug build, which has the web
  inspector (a release build has none): `npm run tauri build -- --debug`, then open the app it builds. Import script…
  with a PDF screenplay, and choose a project's key image. In the inspector's Network panel (Edge DevTools on Windows,
  Safari Web Inspector on the Mac), select `pdf.worker.min-*.mjs` and the theme's `worker-*.js`: each one's Response
  Headers show `Content-Security-Policy: default-src 'none'; script-src 'self'; worker-src 'self'; base-uri 'none'`.
  The PDF's scenes are still read, and the key image's colours are still offered. (`npm run tauri dev` serves the
  page from Vite, not from the app, so it can't show the header.) The launch check reads the same header and runs
  both workers in the app just built at every checkpoint (6.27l), so this is a second look by eye, no longer one only
  Kevin can give. (worker CSP) (CI: the launch check's worker-policy, pdf-text and accents steps; e2e/workerCsp.spec.ts)
- [ ] [Mac] [Kevin] The launch check, strict, on a real Mac, with no build tools: download a checkpoint's Mac
  installer (the `storiiboard-macOS` artifact), clear its quarantine flag, mount it and start the app inside with
  `STORIIBOARD_LAUNCH_CHECK=1` (the three Terminal lines are in the report of the run they belong to). It prints ten
  lines and quits by itself: one per step, `launch check: window ok`, then `loaded`, `page`, `policy-watch`,
  `pdf-text`, `worker-policy`, `no-violation`, `accents` and `no-violation-after`, each line ending "(at N s)", then
  `launch check: passed`. `launch check: accents ok (at N s)`, with nothing between "ok" and the time: the accent
  reader's worker reads on a real GPU. `accents ok (by the page: …) (at N s)`: the worker fails on a real Mac too and
  the page stands in for it; send the line. (6.27r)

## Project, files, backups, History and Trash

- [ ] [Kevin] [Mac] [Windows] A project on an SMB share opened from Windows and from the Mac, on an exFAT drive, in a
  synced folder on each system, and on Google Drive's streaming drive: ten minutes of edits on each; no "changed on
  disk" notice unless another computer really wrote. (Data safety, Dec 7: #279, #286, #287)
- [ ] [Kevin] A project another computer replaced while it was open here: the notice counts what wasn't saved, says
  when it's in the newest version, and Show backups has "<Project> (replaced …).sbd". (#286)

- [ ] [Mac] [Windows] Edit for more than 5 minutes: a backup `<Project> YYYY-MM-DD HH-mm.sbd` appears; Settings →
  Backups → Show backups shows its folder (never run on either system). (6.15)
- [ ] [Mac] A fresh backup takes almost no space (an APFS clone). [Windows] A backup is a full copy and no edit waits
  while it is written. (1.4) (CI: src-tauri/src/backup.rs a_clone_takes_no_space_until_the_original_changes;
  src-tauri/src/sbd.rs makes_a_full_copy_a_step_at_a_time_and_keeps_edits_made_between_steps)
- [ ] A project in a synced folder keeps its backups in a local folder; the setting puts them next to the project.
  (1.4)
- [ ] [Windows] Synced detection: a project in "OneDrive - <Company>" (a work OneDrive) or in a Dropbox team folder is
  said to be synced, and its backups go to the local folder. The same with Google Drive's streaming drive
  (`G:\My Drive`) and Box Drive, which are unproven so far: say what happens. (Dec 19)
- [ ] Open backup: the copy opens as a separate project and the original is untouched. (Phase 0) (CI:
  e2e/projects.spec.ts)
- [ ] [Windows] A project that holds pictures or files: after the day's first backup, Settings → Backups marks one
  backup Complete. Delete the `files` folder inside `Backups`, then Open backup of the Complete one: every picture and
  file is there. The next day's first backup becomes the Complete one. (The one complete copy, #374 to #376) (CI:
  src-tauri/src/sbd.rs the_whole_copy_opens_with_every_file_after_the_files_folder_is_deleted,
  the_first_backup_of_each_day_is_whole_and_marked_the_rest_in_the_stores_form)
- [ ] [Mac] [Windows] Lock and conversion: with a project on an SMB share, and then in a synced folder, open it on the
  other computer: the lock warning names the other computer, and no hidden .tmp files pile up beside the project. The
  day after a Complete backup, the old whole copy shrinks to the store's form, and Open backup of it has every file.
  (Dec 19)
- [ ] The status bar reads "Saved 14:32 · Backup 14:30" and a click opens Settings → Backups. After travel to another
  time zone the backup time can be off until the next backup. (6.5.4) (CI: e2e/savedSign.spec.ts)
- [ ] Open a real project from before Phase 6, and a Phase 2 one with frame approvals: a backup is written first, the
  file reads the current schema, no "Changed since approval" or "Changed since issued", day numbers as they were.
  (3.6b, 3.18, Phase 6)
- [ ] After that upgrade: a scene where every frame was approved shows the department approved by the same person;
  History shows the upgrade as one step; ⌘Z stops at it; Restore to here still reaches before it, and ⌘Z undoes the
  restore. (3.6b)
- [ ] [Mac] The Phase 1 basics, which passed on Windows: History's restore and an old value, a named version opened as
  a copy, Trash filters and Restore, Empty Trash, Settings → Storage → Compact project. (1.20 to 1.27) (CI:
  e2e/history.spec.ts, e2e/trash.spec.ts, e2e/emptyTrash.spec.ts in Mac WebKit)
- [ ] Notifications: make edits as someone else (switch This is me), switch back: the status bar's count opens the
  tile; All, Unread, This scene, Mark all read; quit and reopen, still read; your own steps never count. (3.10) (CI:
  e2e/notifications.spec.ts)
- [ ] Export → Project data (JSON) and Full archive, then Import project data… on the Projects screen: everything back,
  PDFs too, the Trash and History in the archive, undo works. (2.9, 3.14) (CI: e2e/export.spec.ts)
- [ ] Import a project made by an older build on the Mac: its pictures open as they were. (6.27b)
- [ ] [Mac] Import project data and Export → Department copy… onto an exFAT or FAT drive (a shuttle drive): each makes
  its file, and nothing named `.… .partial-…` is left beside it. [Windows] The same onto a network share. (Dec 8)
- [ ] Send my changes in a department's copy with two files added in Assets: the notice says "2 new files added in
  this copy don't travel with your changes" and names them. (#369)
- [ ] The Department copy window with a Sensitive script not for the picked department: the reason shows while the
  "Leave out dialogue and action" switch is on. (#370) (CI: src/features/export/departmentCopyWindow.test.tsx)
- [ ] The copy's folder move: in a department's copy, move a folder within its folders; Send my changes… says the
  project needs this version. In the project, the review says "Move folder X into Y"; Apply; History says "Applied a
  suggestion: move folder …"; ⌘Z takes it back. With the move still pending, Update copy… and Take update… each show
  their "1 folder move…" line. (Dec 19)
- [ ] [Kevin] Export → Project data (JSON) and Full archive, then Import project data…, with your largest board, on
  the Mac and on Windows: how long each takes, and whether the app strains. (2.9)
- [ ] Your workspaces: save one from the Layout menu; rename, duplicate and delete in Manage workspaces…; it is there
  in another project and not on the other computer. (3.6d) (CI: e2e/manageWorkspaces.spec.ts)
- [ ] Assets: attach PDFs (a location contract, a release) and links to the project, a scene, a frame, a location and
  a person; other files are kept too (a `.docx`, a `.jpg`, an `.rtf`, an `.eps`, an `.xml`), and only a kind not on
  the list (an old `.doc`) is refused; a file over 50 MB is kept beside the project (only the browser build refuses
  one); a rename with a folder or a leading dot is refused. (3.11, D.7)
- [ ] [Mac] [Windows] Open a PDF and a link from Assets; on Windows, Acrobat opens the PDF in Protected View; Save a
  copy… works. (3.12)
- [ ] [Mac] Assets → Copy link, then paste somewhere: the link is there. (DESKTOP_GAPS B2)
- [ ] [Mac] Show in Finder / [Windows] Show in Explorer on a file over 50 MB that sits in the project's own folder:
  it shows selected, never opened. Added from another drive, it has no such button; moved away, the button goes. (D.7)
- [ ] [Windows] Save a copy of a Word file from a project: it opens in Protected View, and Properties shows "This file
  came from another computer". (Save a copy marks)
- [ ] [Mac] Save a copy of a file from a project, then `xattr -p com.apple.quarantine "<the file>"` in Terminal prints a
  line that starts with 0081, and the file still opens. (Save a copy marks) (CI: src-tauri/src/mark.rs, on the Mac
  installer job)
- [ ] [Windows] Save a copy onto an exFAT stick: the notice says it isn't marked, and the file opens. (Save a copy
  marks)
- [ ] [Mac] Save a copy onto the same exFAT stick: no notice. (Save a copy marks)
- [ ] Add an `.rtf`, an `.eps` and an edit's `.xml` (exported from your editing program) to Assets, Save a copy of each
  and open each: Word shows Protected View for the rtf on Windows. (Save a copy kinds)
- [ ] Add real `.xml` files to Assets (a camera card's sidecar, a sound recorder's, an edit's XML from Premiere or
  Resolve) and say if any is refused. An `.xml` whose DOCTYPE names a DTD (`SYSTEM` or `PUBLIC`, as an Apple property
  list's or a MusicXML score's does), or holding `&nbsp;`-style references, even inside CDATA, is refused on purpose:
  say if a real file of yours is. (Save a copy kinds)
- [ ] The `.xml` rule in Firefox: open three of the refused test pages there (the main session supplies them at the
  alpha) and say if any runs. (Save a copy kinds, #368)
- [ ] Trash a PDF on a frame, restore it: it comes back as itself; Empty Trash asks first. (3.11) (CI:
  e2e/assets.spec.ts, e2e/emptyTrash.spec.ts) By hand only, as the spec's frame has none: on a frame that has a
  picture, the picture is untouched.
- [ ] [Mac] [Windows] Disk full while editing: on the Mac, make a 30 MB APFS disk image in Disk Utility, mount it and
  put a project on it; on Windows, a small USB stick. Add pictures and edit until the disk fills: the app says in words
  that it can't write, and never crashes. Free some space, quit and reopen: every edit shown as saved before it filled
  is there. (alpha sweep, Dec 19)
- [ ] [Mac] [Windows] The drive or share of the open project goes away mid-edit (pull the stick, unmount the image,
  cut the network to the share): the app stops writing and says so in words. Bring it back and reopen: the project
  opens cleanly, with no false "changed on disk" notice. (alpha sweep, Dec 19)
- [ ] Recovery drill: make a copy of a project in Finder or Explorer and empty the copy to 0 bytes yourself: on the
  Mac in Terminal, `: > "<the copy>"`; on Windows in PowerShell, `Clear-Content "<the copy>"` (or cut it short). Open
  it: the app refuses it in words and leaves the file as it was. Then Projects → Open backup…, pick the newest backup
  of the original, and carry on editing in it. (alpha sweep, Dec 19)
- [ ] [Mac] [Windows] The same project opened twice on one computer: from Recent, then by double-clicking it in Finder
  or Explorer, and on the Mac a second app with `open -n` in Terminal: only one window writes to it; the other says
  it's open already and writes nothing. (alpha sweep, Dec 19)
- [ ] [Mac] [Windows] An online-only .sbd opened from Recent (iCloud Drive with Optimize Mac Storage, OneDrive with
  Files On-Demand, the file not on this computer yet): it downloads and opens, or the app says in words why it can't;
  never a hang or a damaged file. (alpha sweep, Dec 19)
- [ ] [Mac] [Windows] A write cut short: a PNG export, a department's copy, a playback copy and a backup, each while it
  is being written. To catch one mid-write, put a large project (many pictures) on a slow USB stick, so each write
  takes seconds. Two trials for each: quit the app mid-write (⌘Q on the Mac, Alt+F4 on Windows), then restart the
  computer mid-write. Afterwards no half-written file sits under a real name (a partial is hidden or gone), and the
  project opens. (alpha sweep, Dec 19)
- [ ] [Mac] [Windows] Accented names and long paths: a project named "Cafetería – Día 1" deep in a synced folder, and on
  Windows a path over 260 characters: backups, PNG export, Save a copy, the suggestions folder and the department's
  copy all work. To make a path over 260 characters on Windows, nest folders with long names (say five of 50
  characters each) and put the project in the deepest. (alpha sweep, Dec 19)

## Script import

- [ ] Import your real script as Fountain, Final Draft (.fdx) and PDF: the preview shows its scenes; scenes,
  locations and characters are made; scene numbers match the script. [Mac] The PDF on the Mac above all: before
  6.27p the Mac app could not read any PDF (its webview lacks a feature pdf.js used; every test passed because
  Playwright's WebKit has it). The launch check now reads a small PDF in the built app at every checkpoint; a real
  screenplay is still worth one look. (1.17, 1.18, 6.27p)
- [ ] A Spanish script: INT./EXT. headings in Spanish read as scenes. (P7) (CI: src/core/script/script.test.ts)
- [ ] [Mac] [Windows] A real script of yours as a Word document, saved from Word and downloaded from Google Docs as
  .docx (and from LibreOffice or Pages if you have them): the same scenes and speakers as its PDF or Fountain. An action
  line in capitals that came in as a character: note it. (Dec 12) (CI: src/core/script/docxText.test.ts)
- [ ] [Mac] [Windows] A Word script with tracked changes and comments: accepted words and pending insertions come in;
  deletions and comments don't. One with a password, and an old .doc: each is refused with a line saying why. (Dec 12)
  (CI: src-tauri/src/docx.rs)
- [ ] A .txt and a .md of a scene come in; a .txt saved long ago on Windows, with accents: they read right, and the
  window and the status line say the file was read as Windows-1252. (Dec 12) (CI: e2e/script.spec.ts,
  src/core/script/decodeText.test.ts)
- [ ] [Kevin] Import a real revision of one of your scripts into the project that keeps its earlier draft: the preview
  counts its changed, new and dropped scenes as you'd count them, names any number in the Trash, and the Suggestions
  tile reads each one right (a changed scene's fields, a new scene's number and place, a dropped scene with its frames).
  Apply some, then restore History to just before the import: the board is back as it was. (7.11)
- [ ] [Kevin] The Phase 1 gate: board a real scene in one sitting, from script import to finished frames, and export
  it as a PDF. (Phase 1)

## Storyboard

- [ ] [Kevin] Export a storyboard PDF of a 9:16 project and print a page: frames, numbers and notes read well on
  paper. (1.25)
- [ ] [Kevin] The one P3 colour line: drop iPhone photos (Display P3) on a frame, add one to a location, drop some on
  a board and export its deck: on the card, the location and the board each matches the Photos app, and the deck
  prints its pictures from their originals in the same colours. (1.10, 3.3b, 5.1b, 5.6a, 6.27)
- [ ] [Windows] Drop a picture from Explorer onto the storyboard while a plan is open beside it: it lands on the frame.
  (Phase 6)
- [ ] Approvals: only the director or the DP can approve a department for a scene (try as someone else); change a lens,
  sketch, picture or notes and the scene shows "Changed since approval"; approving again clears it; attaching a PDF
  changes nothing; Priority, Seen, Working on it and Done stay per frame. (3.6b, 3.15) (CI:
  e2e/departmentStatus.spec.ts)
- [ ] Each scene heading shows how many departments are approved, and a dot when one changed since. (3.16) (CI:
  src/features/storyboard/storyboardView.test.tsx)
- [ ] A department's name in the Inspector opens its workspace, listed in the sidebar until taken off. (3.6a) (CI:
  e2e/departmentWorkspaces.spec.ts)
- [ ] The Inspector's Shoot day row: a frame in a day shows "Day 2 · date" and opens Shoot days on it; a frame in none
  reads "Not scheduled". (5.11) (CI: e2e/shootDays.spec.ts)
- [ ] [Mac] Shift+F10 on a frame opens its menu. [Windows] The Menu key on a frame shows only the app's menu. (6.19)
- [ ] [Kevin] Copy image prompt on a frame with a size, a lens, a location, characters, an action and a scene palette,
  with a look line typed in Project details; paste it into an image tool: it reads as one clear English paragraph and
  the picture matches the frame. (7.9)
- [ ] Mark a frame's picture "AI-generated image", export the storyboard PDF and print a page: the AI tag sits beside
  that frame's number and reads on paper; the exported PNG frames carry no tag. (7.9)

## Video and the Player

- [ ] [Windows] On Windows 10 22H2 and on Windows 11, with the UCRT64 sidecars: the Player plays a clip, grabs a still
  and makes a playback copy (UCRT is part of Windows 10 and later, so nothing ships beside ffmpeg). (Kevin, Dec 13)
- [ ] [Windows] A real FX3 clip on a PC with a GPU: the playback copy starts on its own, and Task Manager's GPU "Video
  Encode" graph rises while it is made. (2.3a)
- [ ] [Mac] A real clip's playback copy on Kevin's Mac is H.264 and plays: GitHub's Mac tests make their copies with
  FFmpeg's own encoder, and one test alone makes one with VideoToolbox, start to finish (Kevin, Dec 7). (2.3a)
- [ ] [Mac] A long take on an external drive; unplug the drive halfway through its copy: the Inspector says it failed,
  with Try again, and the copies' folder holds nothing of it. (2.3a)
- [ ] [Mac] [Windows] A clip on a network share; cut the network halfway through its copy: after about a minute and a
  half the Inspector says the video stopped being read partway, with the drive's advice, and never that the encoder
  stopped responding (those words are for an encoder that hangs while the file still reads). (6.27m)
- [ ] A Sony FX6/FX9 or Canon MXF with separate mono tracks: both channels in the copy, the empty inputs left out, never
  clipped; a clip with every input empty says it has no sound. (2.3b, 2.3c)
- [ ] [Mac] [Windows] The Player with real footage: plays, scrubs and steps without stalling; comma and period land on
  the frame the timecode says (compare with Resolve); I and O set in and out, ⌘Z takes each back. (2.4)
- [ ] Play a take to the end: it stops on its last frame, O there sets the out point on it; Space replays from the in
  point. (2.4) (CI: e2e/player.spec.ts)
- [ ] Settings → Storage: free space roughly as Finder or Explorer shows it; Licences… shows each file's text; Move to
  another drive… and Move back; Clear… while a copy plays (the Player offers Make playback copy), then the Inspector
  says "No playback copy yet." (2.3b, 2.4)
- [ ] Forget remembered videos…: a video outside its project's folder then shows as missing, with Relink. (2.3b)
- [ ] Relink a frame's video while its copy is being made, then undo: the copy shown is of the file the frame points
  at. (2.4) (CI: src/features/video/playbackCopies.test.ts)
- [ ] [Kevin] A camera maker's LUT (S-Log3 or LogC to Rec.709) on log footage: compare a frame with Resolve under the
  same LUT; undo takes it off. A Resolve "Shaper + 3D" .cube is refused with words that say why. (2.5)
- [ ] [Kevin] HLG or PQ footage under its own camera LUT: the grade looks right. (2.5)
- [ ] [Kevin] Framing: zoom and move the frame's window over a take, by hand and with the keys: it should feel like a
  frame-line overlay on a monitor; each move is one ⌘Z; try 2.39 and 9:16 over 16:9 footage. (2.6)
- [ ] The Phase 2 gate: frame a shot on your own footage, step to the moment, press G: the frame's picture is that
  frame, framed and graded, in a second or two, "Still at <timecode>" matching Resolve; ⌘Z takes it back; a 6K or 8K
  original too. (2.7)
- [ ] Save clip as file… with in, out and framing set: in Resolve or Premiere the MP4's first and last frames are the
  in and out, framed, graded, sound in sync; from an external drive and from a 6K or 8K original too. (2.8b)

## Locations

- [ ] [Mac] Search address on a location: results after the press only, picked one cached; in Spanish, names in
  Spanish. (3.4)
- [ ] The map: click it first, pan and zoom (Ctrl/⌘ + wheel always zooms), drag the pin, ⌘Z. A fast wheel from 16 to
  10: in the cache folder's tiles/osm, no zoom 11 to 15 tiles keep arriving once you stop. (4.9)
- [ ] Paste coordinates copied from Google Maps onto a location: its place is set with no request, shown to 5
  decimals. (6.5.5, 6.25) (CI: src/features/locations/pasteCoordinates.test.ts, e2e/quickSun.spec.ts)
- [ ] Add JPEG scout photos taken with location on: each keeps its date, time and place; the status line says what
  was read; make one the location's light reference. (6.27)
- [ ] [Mac] Add an iPhone HEIC photo taken with location on: it imports with its date, time and place, as a JPEG's
  are read. Only a HEIC whose boxes can't be followed still imports without them, and the status line says it "is
  HEIC". (6.27, 6.27y)
- [ ] [Windows] Add your own iPhone HEIC photos, to a frame, a board and a location: each imports, upright, as any
  picture does (Rust decodes what the webview can't); a location's keeps its date, time and place. Only a HEIC whose
  boxes can't be followed comes in without them, and the status line says it "is HEIC". (6.27, 6.27n, 6.27y)
- [ ] [Kevin] [Mac] [Windows] The same iPhone HEIC added on Windows and on the Mac: side by side they look the same,
  bright reds and greens above all (Windows keeps the photo's own colour: nothing is clipped to sRGB). (6.27n)
- [ ] [Windows] Thirty photos added at once: the status line counts them ("Reading 3 of 30…"), the app stays usable,
  and Task Manager shows no more than two ffmpeg at a time. (6.27n)
- [ ] [Windows] An HDR HEIF from a camera (Sony HLG, Canon PQ): refused with a line that says it's an HDR photo and
  to export a JPEG. (6.27n)
- [ ] [Kevin] [Mac] The same HDR HEIF on the Mac: note how it looks; nothing has ever checked what WebKit does with
  one. (6.27n)
- A location photo's iPhone colour: in the one P3 colour line under Storyboard. (3.3b, 6.27)
- [ ] [Mac] [Windows] Add a scout photo taken with location on, then Export → Project data (JSON): the stored
  picture and its thumbnail carry no date, time or place, only the picture and its colour profile. (6.27b) (CI:
  e2e/scoutPhotos.spec.ts)
- [ ] Copy map link and the QR open directions in the app chosen in Settings (Google Maps, Apple Maps, OpenStreetMap);
  [Mac] the copied link pastes. (4.6, DESKTOP_GAPS B2)

## Cast and crew, characters

- [ ] The Phase 3 gate: enter a real shoot's people, places and gear; characters linked to who plays them; pick
  yourself as This is me. (3.5a to 3.5c)
- [ ] Full view is on for the director and the DP, off for everyone else; as a gaffer, grip and electric comes first
  on frame cards, the Inspector and the shot list, other departments (approvals too) fold under Rest of crew. (3.6c)
  (CI: e2e/perspectiveViews.spec.ts)

## Gear, camera bodies and lenses

- [ ] Enter your real kit: quantities, owned or rented and from whom, day rates in the project's currency written as
  your region writes money, and a currency without cents (yen). (3.9a) (CI: e2e/gear.spec.ts,
  src/core/model/gear.test.ts)
- [ ] Build each day's gear list and give frames their gear: a frame needing gear its day lacks shows a warning in
  the Inspector and the day lists it; Have and Source frames are never flagged. (3.9b) (CI: e2e/gear.spec.ts)
- [ ] A body from the sensor table and a lens you own on a frame: the Inspector's field of view is what you expect for
  that lens. (6.1) (CI: e2e/bodiesLenses.spec.ts)

## Shoot days and Calendar

- [ ] Make the days for a real shoot; move Need-to-shoot frames a scene at a time and one by one (each one ⌘Z).
  (3.7) (CI: e2e/shootDays.spec.ts)
- [ ] [Kevin] The totals (frames, setups, hours at your minutes per setup) against your own estimate. (3.7)
- [ ] [Mac] Half-clear a day's date: the day keeps its date. (3.7) (CI: e2e/shootDays.spec.ts in Mac WebKit)
- [ ] Calendar month and week: picking a day narrows the schedule list; each day shows its scenes, its location's
  status and "1 of 3 confirmed"; toggle Confirmed per person. (3.8) (CI: e2e/calendar.spec.ts)
- [ ] The week starts as this computer's region says, in English and Spanish; Settings → App overrides it. (3.17) (CI:
  e2e/calendar.spec.ts)
- [ ] [Mac] VoiceOver reads the Calendar's date cells correctly. (3.8)

## Call sheets

- [ ] [Mac] [Windows] The Phase 4 gate: a real shoot day's sheet end to end (who's on it, calls, cast times,
  contacts), Export PDF, then Issue; open the issued PDF in Preview and in Acrobat or a browser. On the Mac, the call
  sheet tile and its PDF, and a half-typed time in a time field keeps its value. (4.1 to 4.7, Phase 4)
- [ ] Issue again after an edit: "Changed since issued" before; version 2 prints "Revised" and its issue time; a new
  forecast alone doesn't count. (4.7) (CI: e2e/callSheets.spec.ts)
- [ ] Who's on the day: a new day starts empty; Add everyone; a time typed on a person stays theirs when the
  department's call changes; ⌘Z inside a time field. Phone and email print only where the person allows. (4.2) (CI:
  e2e/callSheets.spec.ts)
- [ ] Mark a frame Have: it leaves the sheet; the Calendar still lists its scene. (4.11) (CI: e2e/callSheets.spec.ts)
- [ ] The forecast for a location a few days out: fetched once, "Up to date until …" on Refresh, the MET Norway
  credit; Settings → App → Weather units. (4.4) (CI, the screen only: e2e/callSheets.spec.ts)
- [ ] Sun times at a place far from your time zone (pick a zone on the location), and Reykjavík in June: merged golden
  and blue hours, with +1. (4.3) (CI: e2e/callSheets.spec.ts, src/core/model/sunTimes.test.ts)
- [ ] Find nearest hospital, pick one: the safety box shows Emergency or Ambulance and the number; type another name
  over it and the 24-hour line and distance go. (4.5, 4.13) (CI: e2e/callSheets.spec.ts)
- [ ] The checks strip: a cast member with HMU ready 20 minutes after call; a location missing parking; a DAWN scene on
  an overnight day (18:00 to 08:00) is not flagged. (4.8) (CI: e2e/callSheets.spec.ts,
  src/core/checks/callSheetChecks.test.ts)
- [ ] The map on the sheet, on screen and in the PDF, with its credit. (4.10) (CI: e2e/callSheets.spec.ts)
- [ ] Attach a company with a logo in Settings to a project: its name and logo head the sheet. (4.12, 5.12) (CI:
  e2e/callSheets.spec.ts)
- [ ] [Kevin] The logo's colours on the printed sheet match the logo file. (4.12)
- [ ] [Kevin] Print an issued call sheet on paper, A4 and Letter, at 100% (no "fit to page"): times, phone numbers and
  scene and shot numbers read clearly, nothing is cut at an edge, and the QR code scanned with a phone opens
  directions to the location's pin, not somewhere near it. (alpha sweep, Dec 19)
- [ ] [Mac] [Windows] Another system time zone: issue a day's call sheet at a location whose time zone is set or found,
  quit, set the computer to a zone several hours away (System Settings → General → Date & Time; Windows Settings →
  Time & language), reopen: call times, sun times and the issued PDF are unchanged, and the sheet doesn't say "Changed
  since issued". Then a day at a location whose zone wasn't found: the sheet and its PDF say "Times in <zone> (this
  computer's zone)", and that zone follows the change. Set the zone back after. (alpha sweep, Dec 19)

## Moodboards and decks

- [ ] [Mac] [Windows] The Phase 5 gate: a real pitch deck in under an hour: New deck → Pitch or Lookbook, edit,
  Present, Export as PDF; open the PDF in Preview and Acrobat. (5.5, 5.6a)
- [ ] [Mac] [Windows] Adobe Fonts you've activated appear under "On this computer" after a relaunch; a brand font
  prints as selectable text; a font whose licence forbids embedding falls back and the export says so. (5.1a, 5.6a)
- [ ] A deck PDF with Outfit Bold, Archivo Light Italic and Jost at several weights: each prints in its own face and
  weight, with no notice. (5.10) (CI: src/features/export/deckFontFiles.test.ts)
- [ ] [Kevin] A large Bodoni Moda title, screen against PDF: the PDF's is about 2% wider with less contrast. (5.10)
- iPhone (P3) photos on a board and in the deck's PDF: in the one P3 colour line under Storyboard. (5.1b, 5.6a)
- [ ] Move an original away and export again: the notice counts the stored copy; in a OneDrive project, originals
  still print. (5.6a)
- [ ] [Kevin] Deck pages at 9:16 and 4:5 exported to PDF and printed: how they sit on the paper. (5.5, 5.6a)
- [ ] [Mac] ⌘C/⌘V on a board; a screenshot pasted onto a board; ⌘C on the board then ⌘V in TextEdit gives the items'
  words. (5.0, 5.1b)
- [ ] [Mac] Right-click a board item and choose Duplicate: it is duplicated. (6.19)
- [ ] [Mac] Show in Finder / [Windows] Show in Explorer on a dropped picture: its original shows selected, never
  opened; move it away and the action goes. On the Mac, an original in Desktop or Documents: note whether a folder
  prompt appears. (5.9)
- [ ] [Windows] Drag a page by its ≡ handle in a deck's Pages panel: it moves. (DESKTOP_GAPS B1, 6.15) (CI:
  e2e/decks.spec.ts in Chromium)
- [ ] Live cards: a shot card follows the frame's lens and size; double-click jumps back; a trashed frame reads "In the
  Trash". (5.4) (CI: e2e/liveCards.spec.ts)
- [ ] Connectors, sections, align and tidy, snap guides; quick-create with ⌘⌥→ (Ctrl+Shift+→ on Windows). (5.2, 5.3)
  (CI: e2e/connectors.spec.ts, e2e/sections.spec.ts)
- [ ] [Windows] With two keyboard layouts installed, Alt+Shift+H/V/T don't switch the input language. (5.3)
- [ ] Swatches: a .ase opens in Illustrator, InDesign or Photoshop. (5.6b)
- [ ] Present on a second screen, F for full screen; nothing pressed while presenting changes the project. (5.5)
- [ ] The dot grid: its spacing follows the zoom and is shown; snap to it; Ctrl/⌘ suspends snap while moving; a sticky
  in any colour keeps its words readable. (6.5.7a) (CI: e2e/boardGrid.spec.ts)
- [ ] Crop a picture with Ctrl (⌘) + a handle; a single selected picture shows 8 handles and a plain drag of a middle
  one keeps proportions; Reset crop; a border on and off; the PDF holds only the kept part. (6.5.7b) (CI:
  e2e/boardCrop.spec.ts)
- [ ] Type a credit on a picture ("Photo by … on Unsplash"): it shows at the picture's lower right on the board, in
  Present, in the PDF and in the PNG, smaller on a small picture. (Dec 12) (CI: e2e/boardCredit.spec.ts)
- [ ] [Kevin] Print a deck page with a credit: is it readable on paper, and does it bother you on the board? (Dec 12)
- [ ] [Mac] [Windows] Find on Unsplash…, beside Picture: type two words; your browser opens Unsplash's search with them.
  Download a picture, drop it on the board, type its credit. (Dec 12)
- [ ] [Mac] [Windows] Board fields by keyboard: select an item and press F6 (fn F6 on a Mac keyboard): Width has the
  focus; type 300, Enter. Tab to Rotation, type 90, Enter. Shift+F6 goes back to the board with the item still
  selected. ⌘Z twice undoes both. (Dec 19)
- [ ] [Kevin] A new board's first view is centred on its origin, not fitted: say if it should change. (6.5.2)
- [ ] [Mac] [Kevin] The 500-item board on your Mac: pan, zoom and drag feel smooth. (5.7)
- [ ] [Kevin] The Dark view on a board and a deck: readable, chosen colours and pictures unchanged; the PDF stays on
  paper. (6.5.1)

## Bird's-eye plans

- [ ] The Phase 6 gate, a real setup end to end: a scene's room traced over a floor plan or photo (Set scale with a
  distance you know), walls with typed lengths (try 12' 6"), doors, windows, set pieces; two setups; cameras linked to
  their frames; lights with their gear items and watts, flags and diffusion; cast marks; north and the sun path for
  the shoot day. (6.0 to 6.9)
- [ ] [Kevin] Plan tile → Export… → Setup plan (PDF), the scene's packet and, from Shoot days, the day's; print at
  100% and lay a scale rule on a typed wall (at 1:50 a 4.00 m wall is 80 mm; in feet, 1/4" = 1'-0"); read beams,
  watts, heights, the legend's total, each frame's lens and field of view; then show it to a gaffer. (6.10)
- [ ] [Kevin] A lens you own on a frame: the cone matches what the camera sees in that room; an anamorphic on its side
  if you shoot one. (6.4)
- [ ] [Kevin] For a location and day you know, the sun's direction and height at a time against a sun app or the real
  sky; with no zone on the location and none found, it says "No time zone", never guesses. (6.6)
- [ ] Quick sun: a sun path's own coordinates (pasted) and date on a setup with no location or day; the compass at the
  top right shows north and the sun and opens their settings. (6.5.5) (CI: e2e/quickSun.spec.ts)
- [ ] A window in an outside wall: its facing and the hours direct sun can come through, with "Buildings and trees
  outside aren't known". (6.5.6) (CI: e2e/windowSun.spec.ts)
- [ ] [Kevin] A setup's light reference switch on, from a scout photo: the sun is drawn from the photo's date, time and
  place, the mark says which place; compare with the shadows in the photo. (6.27)
- [ ] [Mac] Draw, drag from the Library, turn with the handles and with comma and period, copy from the right-click
  menu then paste, paste a screenshot as an underlay, drop a picture from Finder, pinch to zoom, export a PDF; text in
  icons (Parking's P, marks' letters) is in the bundled face. (Phase 6)
- [ ] [Windows] Drag from the Library; reorder setups by drag; drop a picture from Explorer onto the plan. (6.3, 6.0)
- [ ] Drag a wall across a camera's cone and a light's beam: the cut follows live; turn Stop at walls off on one and
  draw a wild wall: the cone passes through. (6.18) (CI: e2e/planSightlines.spec.ts)
- [ ] A department's print with the watermark on: the room in full, set pieces dimmed except on art's, cameras with
  cones and cast marks dimmed, that department's items in full; the watermark inside the plan box. (6.17, 6.20, 6.22)
  (CI: src/features/export/planPrint.test.ts, e2e/planExport.spec.ts)
- [ ] [Kevin] On that print: is 45% dimmed context too faint for small labels; should a lighting print show the
  camera faintly; a legend's continuation page has no watermark. (6.20)
- [ ] Layers: This is me as a gaffer, a plan with no saved layers: lighting and grip shown, the rest dimmed; solo, hide
  and lock; nothing of it reaches History or the file. (6.8) (CI: e2e/planLayers.spec.ts)
- [ ] The Setup section's layout: a saved default becomes the new one (Setups and Layers left, Selection and Library
  right); a layout you changed is kept, new tiles in the Layout menu. (6.9) (CI:
  src/app/shell/docking/layoutStore.test.ts)
- [ ] The tool strip: each button's name and key on hover and on keyboard focus; nothing first shown under it.
  (6.5.2) (CI: e2e/toolStrip.spec.ts)
- [ ] [Kevin] The icons: their classes (set piece, grip, sound, production), footprint items drawn as true-size
  outlines, symbols at their own size, and how they read on screen and on paper. (6.3, 6.17)
- [ ] [Kevin] The Dark view on a plan: readable, department colours and fills unchanged; PDFs and PNGs stay on paper.
  (6.5.1)
- [ ] [Kevin] Zoom with your own mouse, trackpad mode off: the wheel zooms at the pointer, one notch follows the
  system's step; Ctrl + wheel scrolls up and down, Shift + wheel sideways, ⌘ + wheel as Ctrl. (6.5.3)
- [ ] [Windows] [Kevin] The touchpad: with trackpad mode off (the default) a two-finger scroll zooms; turn it on, and
  two fingers pan and a pinch zooms. (6.5.3)
- [ ] [Mac] [Kevin] Trackpad mode is on by default: two fingers pan, a pinch zooms, on plans and boards. (6.5.3)
- [ ] [Mac] [Kevin] A big plan on your Mac: pan, zoom, drag and a held turn key feel smooth. (6.11, 6.26)

## Export as a web page

- [ ] [Mac] [Windows] Export Project… → Web page, all four sections, of a real project: the notice says the file's size.
  Open the file in Safari, Chrome and Edge: the schedule, the call sheets, the storyboard and the plans match the app's.
  (Dec 12) (CI: e2e/webPage.spec.ts)
- [ ] [Kevin] Send it to your phone and open it there, from Mail or Messages and from Files: it reads without scrolling
  sideways, with the phone offline too, and Google Maps (or the app you chose in Settings) opens with directions. Export
  it again with "Leave out every phone and email" off: a phone number calls. (Dec 12)
- [ ] [Kevin] Print it from the browser, on A4 and Letter: each call sheet starts a page, no frame is cut between two
  pages, and a dark page prints light. (Dec 12)
- [ ] "Leave out every phone and email" on, as it starts: the window's list names what still goes (the hospital's, the
  emergency numbers, a number typed in a note), and the page shows no other. Off: the numbers the call sheets print.
  (Dec 12) (CI: src/features/export/webPage/gate.test.ts)
- [ ] One day only: the page holds nothing of another day. (Dec 12) (CI: src/features/export/webPage/gate.test.ts)
- [ ] An issued call sheet says its version and time on the page, and that nothing has changed since; edit the day and
  export again: it says it changed since. (Dec 12)
- [ ] [Kevin] Your largest project with everything on: how long it takes, the size warning from 15 MB, and whether your
  phone opens it. (Dec 12)

## Suggestions and the assistant (Phase 7)

7.0 (suggestions in the model) has nothing to try by hand: it has no screen. 7.1 brings change files in; 7.2's review
screen, the Suggestions tile (Layout menu → Open tile), shows them and decides them.

- [ ] Project menu → Import changes…: pick a `.sbdchanges` made for the open project. The status line says "Brought in
  N suggestions from …" and History has the same line; ⌘Z takes it back. (7.1) (CI: e2e/changeFiles.spec.ts)
- [ ] Import the same file again: "Already brought in", and no new step in History. (7.1) (CI: e2e/changeFiles.spec.ts)
- [ ] Import a change file made for another project: "This change file is for another project, …", and nothing comes
  in. (7.1) (CI: e2e/changeFiles.spec.ts)
- [ ] Drop a `.sbdchanges` on the window, over the board, a plan and a moodboard: it's brought in, never taken for a
  picture; a picture dropped beside it still lands where it was dropped. (7.1)
- [ ] With a `<Project> Suggestions` folder beside the project holding a change file, open the project: it's brought
  in. Add another file to the folder, switch to another app and back: the status line says "1 change file is waiting
  in … Suggestions" with Bring in, and nothing comes in until you press it; ⌘Z and ⌘⇧Z are as they were. Press Bring
  in: it comes in as one step. Nothing in the folder is changed. (7.1) (CI: src/app/changeFilesFolder.test.ts)
- [ ] Bring a folder's files in, ⌘Z, close and open the project again: nothing comes back. Import the same file by
  hand: it comes in. (7.1) (CI: src/app/changeFilesFolder.test.ts)
- [ ] Open a backup or a version copy beside a project whose suggestions folder has its marker: the app never offers
  to rename the original's folder. (7.1) (CI: src-tauri/src/changes.rs
  never_offers_or_takes_the_folder_of_a_project_beside_it)
- [ ] [Windows] A project in OneDrive with "Files On-Demand" and its suggestions folder online-only: opening the
  project brings the files in (OneDrive downloads them). (7.1)
- [ ] Rename a project whose suggestions folder has its marker: on opening, the app asks to rename the folder to match
  (Rename / Not now); Rename renames it and brings its files in. (7.1) (CI: src/app/changeFilesFolder.test.ts,
  src-tauri/src/changes.rs)
- [ ] [Mac] The same on an exFAT stick: a project there, renamed, and its `* Suggestions` folder with its marker;
  Rename from the app renames the folder and brings its files in. (7.1)
- [ ] [Windows] A `<Project> Suggestions` that is a junction to another folder is never read: the status line says
  it's a link. (7.1) (CI: src-tauri/src/changes.rs a_junction_out_of_the_folder_is_never_followed, on the Windows
  installer job)
- [ ] Import a change file: the status line has Review, which opens the Suggestions tile on that import, its source,
  when it came in and its count at the top of Changes to review. (7.2) (CI: e2e/suggestions.spec.ts)
- [ ] The import is one notification ("N suggestions from …"), unread though you brought it in; opening it reads it
  and opens the same group. Mark all read reads it too, and it stays read after closing and opening the project. (7.2)
  (CI: e2e/suggestions.spec.ts, src/features/suggestions/review.test.ts)
- [ ] Review one by one: each suggestion shows its scene and shot number as the slate reads them, who suggested it and
  when, the note as text, and what it does (an update's fields now and suggested; a new frame's place, "after 4B in
  SC 04"; a scene to the Trash with how many frames, notes and setups go with it; a move from where to where). (7.2)
  (CI: e2e/suggestions.spec.ts, src/features/suggestions/review.test.ts)
- [ ] An update to a field you changed since: three values (Then, Suggested, Now) and "Changed since it was
  suggested"; Apply writes the suggested value. A flagged one ("Can't be applied", "Waiting", "Gone") has Apply off
  with the reason under it. (7.2) (CI: src/features/suggestions/review.test.ts)
- [ ] Apply the rest on a breakdown (a new scene and its frames): the confirmation lists what will change, in order;
  only additions with nothing flagged are taken, never a deletion, a move or an update. Each comes in as its own step:
  ⌘Z takes back only the last one, and it waits in Changes to review again. (7.2) (CI: e2e/suggestions.spec.ts,
  src/features/suggestions/review.test.ts)
- [ ] Reject the rest: a confirmation, then each rejected as its own step; the project doesn't change. (7.2) (CI:
  src/features/suggestions/review.test.ts)
- [ ] Undo an Apply: the change goes and the suggestion waits again; an applied deletion went to the Trash and comes
  back. (7.2) (CI: src/features/suggestions/review.test.ts)
- [ ] Changes applied, the log: each decision, Applied or Rejected, by whom and when, newest first; All, Applied and
  Rejected filter it; Show 4B selects the frame on the board. (7.2) (CI: e2e/suggestions.spec.ts)
- [ ] Keyboard only: from the notification to the last decision, Tab and Enter reach everything; after Apply or Reject
  the focus is on the next one's Apply. (7.2) (CI: e2e/suggestions.spec.ts)
- [ ] In Spanish: Cambios por revisar, Aplicar, Rechazar, Aplicar el resto, Cambios aplicados; nothing left in English.
  (7.2) (CI: e2e/suggestions.spec.ts)
- [ ] A big import (2,000 suggestions from the assistant) open in the tile: an edit on the board still feels quick.
  (7.2)
- [ ] Apply the rest on that big import: a line counts it ("Applying 340 of 2,000…"), the focus stays on Apply the
  rest, and the list settles once when it ends. (7.2)
- [ ] During Apply the rest, open a backup or a named version of the same project: the run stops, and nothing of it
  lands in the copy. (7.2) (CI: src/features/suggestions/review.test.ts)
- [ ] Open the notification of an import with nothing left to review: the log shows only that import's rows, with Show
  every import beside them. Opening an import with Review or in the tile reads its notification too. (7.2) (CI:
  e2e/suggestions.spec.ts)
- [ ] [Mac] [Windows] [Kevin] The probe (docs/MCP.md, "The probe"; it waits for this alpha test, Kevin, Dec 6): pack it as a bundle, install it in Claude Desktop and ask
  it to run `node_check`. Note the `node` and `electron` it gives, whether `sqlite` says "opened read-only", and what
  `set_return_arrays`, `columns` and `read_only_option` say ("function", "function", "honoured…"). It says whether
  Phase 8's bundle can use Claude Desktop's own Node. Do it on both computers. (7.5)
- [ ] Build the server (`npm ci`, then `npm ci --prefix mcp`, `npm run build --prefix mcp`) and connect Claude Desktop
  to a real project as docs/MCP.md says, with the full path to `node` (`which node` / `where node`, Node 22.18 or later,
  as package.json's engines say): Claude lists the nineteen Storiiboard tools docs/MCP.md names; ask for a summary of
  the project, the plan of a setup (its cameras' field of view, the sun, the windows' hours), the schedule and a day's
  call sheet. The numbers match the app's. (7.5)
- [ ] The same with Claude Code (`claude mcp add`, docs/MCP.md). (7.5)
- [ ] [Mac] [Windows] [Kevin] Connect Claude Code, at the sidebar's foot, with a project open: copy the command, paste
  it into Terminal (PowerShell on Windows), open Claude Code and type `/mcp`: the server is listed with its nineteen
  tools. Ask for a summary of the project, then for one suggestion: it arrives in Suggestions. The window's remove
  command takes the server away. (Dec 12) (CI: src/app/connectClaudeCode.test.ts, e2e/connectClaudeCode.spec.ts)
- [ ] [Mac] [Windows] The same with a project whose name holds an apostrophe and accents: the command works as it is.
  One whose name holds a `$`, a comma or a quote gets JSON for .mcp.json instead, and that works too; on a Mac so does
  one with an apostrophe and brackets together. (Dec 12)
- [ ] [Mac] Open Storiiboard straight from Downloads, without moving it to Applications: the window says to move it
  first. (Dec 12)
- [ ] [Mac] [Windows] Without Node, or with one older than 22.16: Claude Code says the server failed, and the window's
  line and link say what is needed. After an update of Storiiboard, the same command still works. (Dec 12)
- [ ] Ask the assistant for a crew member's phone number, a location's address and its coordinates: it says it can't
  see them; nothing it shows holds one. Ask for the Trash: nothing until it asks with include_trashed. (7.5) (CI:
  mcp/test/server.test.ts)
- [ ] [Kevin] Settings → AI assistant → "Let the assistant read contact details" on: ask the assistant for a
  location's phone and a crew member's email; it gives them, and their notes and own fields still not. Turn it off
  (or ⌘Z) and ask again: it can't see them. The line under the switch and the privacy line say the same as what it
  does. (Dec 6)
- [ ] [Kevin] A department's "The assistant may read this department's files" off, then ask the assistant for frames
  that department wrote notes on, and to read a script filed in its folder: its notes on the frames are left out (its
  ticks and approvals still read) and the script is refused ("The script isn't shared with this assistant.");
  another department's notes it reads. Departments keep folders and files since D.7 (no tool returns a file yet), and
  their notes are held back since D.8. (Dec 6, D.7, D.8)
- [ ] Ask an assistant to read a Sensitive script: it answers "The script isn't shared with this assistant." (#371) (CI:
  mcp/test/readScriptSharing.test.ts)
- [ ] With the project open in the app, edit a frame, then ask the assistant again: it sees the edit. Beside the
  project, no new file appears (no lock, journal or backup from the server), and the app never says the file changed
  on disk. (7.5)
- [ ] Point the server at a project an older Storiiboard saved and never opened since: the assistant is told to open
  it in the app first, and the file is unchanged. (7.5) (CI: mcp/test/server.test.ts)
- [ ] With the project closed in the app, ask Claude Desktop to propose two new frames for a scene and a gear change for
  a shoot day. It says it wrote two change files; beside the project, a "<Project> Suggestions" folder holds them and
  its marker, and nothing else changed (the .sbd's modified time is the same). Each file is named by its time in UTC
  (ending in Z) and by the client as it names itself (Claude Desktop may say "claude-ai"). (7.6)
- [ ] Open the project: the status line says it brought the suggestions in from Claude Desktop (one ⌘Z takes the pass
  back); the Suggestions tile shows each file as its own group, "From Claude Desktop, through the assistant". Apply one
  frame and reject the gear change; ⌘Z undoes each. With the project open, ask for another change and bring the app to
  the front: it offers the new file with Bring in, and brings nothing in by itself. (7.6)
- [ ] Ask the assistant to put a crew member's phone number in a frame's action, or a lens outside the frame's picked
  lens: it is told why in words and no file appears. Ask it to run the checks: its findings match the Project checks
  tile's, except locations with no time zone typed, which the assistant reports as skipped. (7.6)
- [ ] Give two gear items the same name and ask the assistant to add that gear to a day: it asks for the item's id
  (list_gear lists them) and writes nothing; with the id it writes the file. In Notifications, the import's row reads
  "1 suggestion from Claude Desktop, through the assistant". (7.6 round 2)
- [ ] Settings → AI assistant lists every tool with its line, what the assistant can suggest, and that stored contact
  details are never sent to the assistant (the server reads them only to keep them out); in Spanish too. (7.6) (CI:
  e2e/assistantSettings.spec.ts)
- [ ] [Kevin] [Mac] [Windows] Local HTTP (docs/MCP.md, "Local HTTP"): switch it on in Settings → AI assistant →
  Advanced, copy the token, start the server with the command shown, and connect an assistant by the address with the
  token in an `Authorization: Bearer` header; it lists the same tools as over stdio and reads the project. Switch off:
  its next call is refused. New token: the old token is refused, the new one works. On both computers. (7.10)
- [ ] [Kevin] With the server running over HTTP, open a page of any other site in a browser on the same computer and
  have it `fetch` the address (the browser's console is enough): it is refused (the page's Origin), and the server
  answers nothing of the project. From another computer on the network, the address can't be reached at all. (7.10) (CI:
  mcp/test/http.test.ts)
- [ ] In Cast and crew, mark a crew member unavailable for a week with a note ("Add dates…", From, To, Note), then a
  single date: both show under Unavailable, the week as "Nov 24 – Nov 28", the single date alone. (7.3) (CI:
  e2e/availability.spec.ts)
- [ ] Pick the dates with the keyboard only (type them into the date fields, and with the browser's picker): the To
  starts as the From; a To before the From is refused in words; Escape leaves without adding. (7.3) (CI:
  e2e/availability.spec.ts)
- [ ] Put that person on a shoot day inside the week: the call sheet's Checks strip names them, what they do, the day
  and the dates; Show goes to them in "Who's on the day". Take them off the day: the finding goes. (7.3) (CI:
  e2e/availability.spec.ts)
- [ ] The Calendar marks the shoot day with ⊘ and a count of the people on it who are away, and a date with no shoot
  with everyone away; picking a date lists them with their role and the note. In week view too. (7.3) (CI:
  e2e/availability.spec.ts, src/features/schedule/calendarAway.test.ts)
- [ ] Remove the stretch, then ⌘Z and ⌘⇧Z: it comes back and goes again; History says "Marked … unavailable …" and
  "Took off …’s unavailable dates …", never the note. In Spanish too. (7.3) (CI: e2e/availability.spec.ts,
  src/features/history/availabilityLine.test.ts)
- [ ] Send the person to the Trash and restore them: their dates come back with them, and while they're in the Trash
  nothing marks the Calendar or the call sheet. (7.3) (CI: src/core/model/availability.test.ts)
- [ ] On your own material, open Production: the Checks tile under the call sheet lists every problem over the whole
  project, a count per check and per day at the top, the findings by day (undated days after, "No shoot day" last).
  It catches a real scheduling or gear mistake. (7.4)
- [ ] Each finding's Show: a frame's gear selects the frame on the storyboard; a plan's gear or a lens selects it on
  the setup's plan; a location opens in Locations; the rest open the day's call sheet where its strip's Show goes.
  Open day opens it in Shoot days. Fix one (a gear item on the day's list): its finding goes at once. (7.4) (CI:
  e2e/checks.spec.ts)
- [ ] An exterior day with no forecast fetched yet: the foot says "No forecast held for … on …", and the tile never
  fetches one; open that day's call sheet, and once its forecast arrives the line goes. A forecast that doesn't reach
  the day says so; a day with no date says what wasn't checked. (7.4) (CI: e2e/checks.spec.ts,
  src/features/checks/checkWords.test.ts)
- [ ] The Day and Check filters, from the keyboard; the tile in light, dark and Spanish; closed from Production and
  reopened from the Layout menu, it stays closed after a restart. A Production layout saved before 7.4 gets the tile
  once. (7.4) (CI: e2e/checks.spec.ts, src/app/shell/docking/layoutStore.test.ts)
- [ ] With the tile open on a big project, sketch a frame and drag a plan's lights: nothing slows. (7.4)
- [ ] The tile is named "Project checks" ("Revisiones del proyecto") and a screen reader's landmarks list it once,
  apart from the call sheet's Checks strip. Opened, its foot says "Reading…" for a moment, then only lines that stay.
  An exterior at a location with no place on the map says "… has no place"; a forecast past its expiry says when it
  was fetched; a day whose call or wrap the forecast doesn't reach says so. (7.4 round 2) (CI: e2e/checks.spec.ts,
  src/features/checks/checkWords.test.ts)

## Settings, presets, themes, Dark view and accessibility

- [ ] [Kevin] A project theme from its logo or key image, in light and dark: the accent and backgrounds look right and
  read well. (1.14, 1.15)
- [ ] With the system's reduced motion on, switching projects changes the theme at once, with no fade. (1.15) (CI:
  e2e/projectTheme.spec.ts)
- [ ] Settings presets: save one, change things, Apply…: it shows what will change, saves "Before [name]" first, and
  History says "Saved settings preset Before [name]"; language, units, paper and trackpad mode stay. (6.5.8) (CI:
  e2e/presets.spec.ts)
- [ ] [Mac] Settings → Profile: Tab from the last text field reaches the buttons and wraps round the window; Option+Tab
  too, with Keyboard navigation off. (Q3, 6.5.3)
- [ ] [Mac] Settings → Theme: Tab from the Hex field out of the colour panel closes it. (6.19, 6.28) (CI:
  e2e/macWebKit.spec.ts)
- [ ] Keyboard only, every screen: every control reachable by Tab, its focus ring ink and never hidden, an in-app
  window keeps Tab inside itself. (Q3, 6.5.3) (CI: e2e/a11ySweep.spec.ts, e2e/windowTab.spec.ts)
- [ ] [Kevin] Spanish, your glossary pass: "Emplazamiento" for a setup (tile "Emplaz."), "Espacio" for a room, the
  icons' names, "Emitir", "Emitida" and "Actualizada" on call sheets. (P7, 4.7, 6.0)

## Online services and network

- [ ] Settings → Online services lists every service, what for and when. (4.0) (CI: e2e/onlineServices.spec.ts)
- [ ] "Use this server" with a tile server of your own: the system question names the host; Cancel and Escape save
  nothing. (4.9)
- [ ] With the network off: everything but lookups works; the forecast, map tiles and searches say there's no
  connection. (4.4, 4.9)
- [ ] [Mac] [Windows] The installed app's real content security policy header against tauri.conf.json's (Tauri may
  add to it). (6.13)

## On other computers

These need a computer that isn't one of Kevin's two. The main pass doesn't wait on them.

- [ ] [Other PC] Install on a Windows 10 22H2 PC that already has WebView2: the app opens and its window, title bar
  and scaling look right. (Phase 8, Windows 10)
- [ ] [Other PC] Install on a Windows 10 PC without WebView2, online: the installer fetches it and the app opens.
  Once offline too: expected to fail today (an offline installer is a Phase 8 question). (Windows 10)
- [ ] [Other PC] [Kevin] A board opens on a Windows 10 PC; a 300-frame board on one with an older GPU: scrolling
  feels smooth. (Q2, Windows 10)
- [ ] [Other PC] On a Windows 10 PC, a playback copy and a grabbed still; on an N edition, only after the Media
  Feature Pack (without it the app says "That video couldn't be made into a playback copy"). (Windows 10)
- [ ] [Other PC] On Windows 10: the forecast and the map tiles load, Export PDF opens. (Windows 10)
- [ ] [Other PC] [Kevin] The 500-item board on a mid Windows laptop: pan, zoom and drag feel smooth. (5.7)
- [ ] [Other PC] [Kevin] A big plan on a mid Windows laptop: pan, zoom, drag and a held turn key feel smooth. (6.11,
  6.26)
- [ ] [Other PC] On a managed PC with root certificate updates turned off: the forecast and the map tiles still
  load. (Windows 10)
