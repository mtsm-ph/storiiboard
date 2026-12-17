---
paths:
  - "src-tauri/src/net.rs"
  - "src-tauri/src/services.rs"
  - "src-tauri/src/weather.rs"
  - "src-tauri/src/geocode.rs"
  - "src-tauri/src/hospital.rs"
  - "src-tauri/src/tiles.rs"
  - "src/core/net/**"
  - "src/core/storage/lookups.ts"
  - "src/app/servicesStatus.ts"
  - "src/app/mapTiles*.ts"
  - "src/app/tileQueue*.ts"
  - "src/app/forecastOnline.ts"
  - "src/app/addressSearch.ts"
  - "src/app/hospitalSearch.ts"
  - "src/app/preferences/OnlineServicesTab.tsx"
  - "src/app/preferences/TileProviderPanel.tsx"
  - "src/features/callsheets/forecast*.ts"
  - "src/features/locations/findHospitals*.ts"
  - "src/features/locations/findPlaces*.ts"
  - "src/features/locations/AddressSearch.tsx"
  - "src/features/locations/HospitalFinder.tsx"
  - "e2e/onlineServices.spec.ts"
---
# Network

- Network (Kevin, Nov 9): one HTTP client for every need, reqwest with rustls (ring, as Tauri's updater uses it), only
  in src-tauri/src/net.rs.
## Network rules
- Every request goes through src-tauri/src/net.rs (Kevin, Nov 9), only to hosts on its fixed list in the code, over
  HTTPS, with a generic app name in the User-Agent, never a person's name or email. A new host is added there with
  the rule it follows. Dependencies are pinned to a release at least two weeks old.
- Service switch (4.0, Kevin, Nov 9): a small JSON file in this repo, read through net.rs at most once a day and only
  just before an online service is used. It can turn a service off (with a message where the service is used) or move
  it to another server already on the code's list; it can never add a host. Unreadable: the last copy, then the
  defaults in code. Settings lists every online service the app may contact, what for and when; the README tells
  service operators what each is used for and to reach us through GitHub issues. Tests use a fixture, never GitHub.
  Built in 4.0: src-tauri/src/services.rs (a new service is one line in its `REGISTRY`, its host in net.rs and its
  words in src/app/servicesStatus.ts), Settings → Online services.
- Weather (Kevin, Nov 9): MET Norway's Locationforecast (api.met.no), free for any use, paid shoots included; credit
  "Data from MET Norway" (CC BY 4.0) on call sheets; coordinates cut to 4 decimals; never asked again before the
  answer's `Expires`; only when a call sheet is opened or refreshed. Not Open-Meteo (its free API is non-commercial).
- Map tiles (Kevin, Nov 9): OpenStreetMap's tile policy (tile.openstreetmap.org): the app's User-Agent, the credit
  always visible, cache headers honored (7 days when there are none), only the tiles being viewed, never a download
  for offline. A tile provider of one's own, set in Settings, adds that one host, and Settings says so where it's set.
- Nearest hospital (Kevin, Nov 9): Nominatim, only when the person presses Find, or typed by hand; never Google
  Places. Hospitals OSM marks with an emergency department first; the rest with a note to check for a 24-hour
  emergency room.
- Geocoding: Nominatim only when the user presses Search; at most 1 request per second;
  app name in the User-Agent; cache results in the .sbd; never autocomplete. Built in 3.4: Search address in the
  Locations tile (src-tauri/src/geocode.rs), cached in `lookups`; tests read a recorded answer, never the service.
- Google Maps only with the user's own key from Settings. A directions link that opens Google Maps (4.6) isn't a
  request: the app itself never contacts Google.
- Dropbox: a public folder link with dl=1 downloads as one zip.
- Google Drive: "anyone with the link" folders through the Drive API with a project API key.
- Cache every lookup in the .sbd with a fetched_at timestamp.
- Everything except lookups, cloud links and publishing works offline.

