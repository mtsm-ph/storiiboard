# The MCP server

Storiiboard's MCP server lets an AI assistant (Claude Desktop, Claude Code, any MCP client) read a project (its scenes,
frames, schedule, call sheets, people, gear, locations, bird's-eye plans and suggestions), run the project's checks, and
suggest changes. Built in 7.5 (reading) and 7.6 (checking and proposing; Phase 7, docs/PHASE7_DECISIONS.md decisions 1,
2, 3, 4, 5, 14, 15 and 16). It never changes the project: a suggestion is written as a change file beside it, and a
person applies or rejects each one in the app ("The one write", below).

**Everything the server returns goes to the assistant's maker** (Anthropic for Claude, and so on), as part of the
conversation. That is why it returns stored contact details only when the project's own switch, Let the assistant
read contact details, allows it, never returns a stored file, and reads only the project files it was started with.

## What it is

- A Node program in `mcp/` that shares the app's own code in `src/core` (the records, the readers, the sun, the field
  of view, the schedule's totals): nothing is worked out a second way. The desktop app carries it, built, as one file
  (Kevin, Dec 12), and never starts it: Claude Code does, with your own Node, 22.16 or later (`node:sqlite` needs no
  flag from 22.13, and the statement's `setReturnArrays` and `columns`, which the server reads with, came in 22.16).
  Phase 8 packs it as a Claude Desktop bundle (.mcpb) too.
- Its two packages, `@modelcontextprotocol/sdk` 1.32.2 and `zod` 4.6.7, are in `mcp/package.json` and
  `mcp/package-lock.json` only, never in the app's own code (a test fails if anything under `src/` imports them). The
  built server holds them and what they bring.
- The app's code never depends on `mcp/`: the app's TypeScript project, its lint and its tests leave `mcp/` out, and
  pass without `mcp/node_modules`. The app's build does, since the installed app carries the server ("Build and start",
  below). The server has its own checks (`mcp/tsconfig.json`, `mcp/eslint.config.js`, `mcp/vitest.config.ts`), run with
  the repo's own TypeScript, eslint and Vitest:

  ```sh
  npm run typecheck --prefix mcp
  npm run lint --prefix mcp
  npm test --prefix mcp
  ```
- Transports: stdio, where the assistant's app starts the server itself and talks to it over its standard input and
  output; and local HTTP (7.10), off until switched on in Settings → AI assistant, on 127.0.0.1 with the checks in
  "Local HTTP" below.
- It makes no request; it listens only when Local HTTP is switched on, on 127.0.0.1 (a test reads the source and the
  built file for it).

## Build and start

From the repo folder:

```sh
npm ci                       # the repo's own tools first: the build uses its Vite (Node 22.18, as the README says)
npm ci --prefix mcp          # the server's two packages
npm run build --prefix mcp   # bundles mcp/src, src/core and the packages into mcp/dist/server.js
```

The build uses the Vite the repo already has (no other tool): `src/core` imports without file extensions, as the app's
bundler reads it, so the server is bundled into one ES module for Node, with the SDK, zod and what they bring inside:
the file runs by itself, from any folder. Beside it the build writes `server-LICENSES.txt`, those packages' licences and
the bundler's own for the few lines it adds, and it stops at a package with no name, no licence file or a licence it
doesn't know. `mcp/dist/` is build output and never committed. After updating the repo, build the server again: a
project saved by a newer version is refused until you do ("Rebuild the server").

**In the installed app** (Kevin, Dec 12) the two files are among its resources, as `mcp/server.mjs` and
`mcp-server-LICENSES.txt` (src-tauri/tauri.conf.json). It is `.mjs` there because a `package.json` in a folder above the
app could make Node read a `.js` file as CommonJS. `tauri build` builds the server first; every other cargo command and
`tauri dev` need the two files to be there, so build it once before the first of them. The installer jobs check that
both are in the bundle, then start the bundled server and list its tools (scripts/mcpServerCheck.ts).

To start it by hand (an assistant's app does this for you):

```sh
node mcp/dist/server.js "/Users/robin/Shoots/Harbor Lights.sbd"
```

Give it one or more `.sbd` files. It reads only those: a tool asked for any other file is refused.

## Connect Claude Desktop

Settings → Developer → Edit Config opens `claude_desktop_config.json`. Add the server, with the full path to `node`,
to the built file and to each project (paths here are made up). Claude Desktop doesn't start a server from your
shell, so a bare `node` may not be found, or may be another Node: give the full path that `which node` prints in
Terminal (Mac) or `where node` in PowerShell or Command Prompt (Windows), and check `node --version` is 22.16 or later.
With the app installed, its own copy of the server does as well as the repo's: its path is in the command the app shows
("Connect Claude Code", below).

```json
{
  "mcpServers": {
    "storiiboard": {
      "command": "/opt/homebrew/bin/node",
      "args": ["/Users/robin/Code/storiiboard/mcp/dist/server.js", "/Users/robin/Shoots/Harbor Lights.sbd"]
    }
  }
}
```

On Windows, the same with Windows paths, each backslash doubled:

```json
{
  "mcpServers": {
    "storiiboard": {
      "command": "C:\\Program Files\\nodejs\\node.exe",
      "args": ["C:\\Users\\robin\\Code\\storiiboard\\mcp\\dist\\server.js", "C:\\Users\\robin\\Shoots\\Harbor Lights.sbd"]
    }
  }
}
```

Two projects of the same name in two folders are both fine: the server numbers them in the order its arguments give
them ("Harbor Lights (1)", "Harbor Lights (2)"), takes that label (or the path) as the project's name, and asks for one
of them when a call names only the shared name. A number whose label is another file's own name is skipped (with a
real `Harbor Lights (2).sbd` beside them, the two are `(1)` and `(3)`), and a path given twice is one project. It never
tells the assistant a folder's name, which can name a person or a client.

Quit Claude Desktop and open it again; the nineteen Storiiboard tools are listed under the tools button.

## Connect Claude Code

In the app (Kevin, Dec 12): **Connect Claude Code**, at the foot of the sidebar and in Settings → AI assistant, shows one
command for the open project, to paste once into PowerShell on Windows or Terminal on a Mac:

```sh
claude mcp add --scope user storiiboard-harbor-light-1a2b3c4d -- node '/Applications/Storiiboard.app/Contents/Resources/mcp/server.mjs' '/Users/robin/Shoots/Harbor Lights.sbd'
```

From then on Claude Code starts the server itself; `/mcp` lists it. One command is for one project: for another, open it
in the app and come back. The window also gives the command that takes the server away, and what the assistant can read
and suggest, from the list Settings uses. The app runs nothing and checks nothing: it shows text and copies it. When the
copy is refused, the command is selected, ready to copy by hand.

The project's name stands on a line of its own, at most 60 characters, without the characters that hide or reorder text,
so a name can't pass for something the window says.

On Windows the command is for Claude Code on Windows itself. Inside WSL the same files have other paths (`/mnt/c/…`), so
there it does no harm, but the server never starts.

**A project's name can come from someone else, and the command goes into a shell, so a name must never run anything**
(src/app/connectClaudeCode.ts):

- A command is offered only when both paths, the server's and the project's, are plain: letters, their marks and digits
  of any language, spaces, `.` `_` `-` `(` `)`, the path's own separators, and an apostrophe. The list says what may be
  there, never what may not.
- Each path is in single quotes, an apostrophe escaped the shell's way (`''` in PowerShell, `'\''` in zsh and bash).
  Never double quotes, and no command for Command Prompt.
- Nothing runs in the wrong shell either. Brackets are the one plain character that means something outside quotes
  (PowerShell and fish run what they hold), and an apostrophe escaped for one shell can end the quotes in another. So on
  a Mac no command holds both, and on Windows none holds brackets with an apostrophe right after a `\`.
- Any other path gets no command. The window gives the same server as JSON instead, for a `.mcp.json` file in the folder
  where Claude Code is opened. In it the apostrophe and every character that isn't plain are written as `\uXXXX`, so the
  text does nothing even when it is pasted into a shell.
- A path holding `${` gets neither: Claude Code would put an environment variable's value there.
- A Mac can run a downloaded app from a temporary place, gone when it quits. The window then says to move the app to
  Applications first.
- The server's name is `storiiboard-`, a little of the project's name, and eight digits that differ for each project:
  letters, digits and hyphens only, 33 characters at most, so each tool's full name (`mcp__<server>__<tool>`) stays
  within 64.
- Real shells try it (src/app/connectClaudeCode.shells.test.ts), with ordinary names and with names that would make a
  file if anything ran: bash and PowerShell 7 on every PR; at a checkpoint also the Mac's own bash and zsh, zsh with
  `RC_QUOTES` too, and Windows PowerShell 5.1, Command Prompt and Git Bash on Windows. None of those machines has fish:
  how it reads quotes is worked out by its rules instead (connectClaudeCode.test.ts).
- The server's own tests run on every PR a second time on Node 22.16.0, the oldest the window asks for.

From the repo, by hand:

```sh
claude mcp add storiiboard -- node /Users/robin/Code/storiiboard/mcp/dist/server.js "/Users/robin/Shoots/Harbor Lights.sbd"
```

`claude mcp list` shows it; in a session, `/mcp` shows its tools.

## Local HTTP

For an assistant that connects to a server by its address rather than starting it (Phase 7 decision 15). The same
server and the same tools as stdio, through the SDK's web-standard Streamable HTTP transport
(`@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js`, not the Node one, which would bring
`@hono/node-server`), in one module, `mcp/src/http.ts`: the only file in `mcp/` that imports `node:http` and
`node:crypto` (mcp/test/boundary.test.ts).

**The switch is this computer's, never the project's.** Settings → AI assistant → Local HTTP, off by default. On:

1. The page makes a token (32 random bytes from `crypto.getRandomValues`, as base64url: 43 characters), hashes it with
   SHA-256 and hands only the hash, with the port, to Rust (`mcp_http_write`, src-tauri/src/mcp_http.rs).
2. Rust first binds `127.0.0.1` at the port for a moment and lets it go (round 3): when it can't (taken, or in a block
   Windows reserves), it writes nothing and says so, and the page draws another random port (5 tries in all) or, for a
   port the person typed, says it is in use. Then it writes `mcp-http.json` in the app's data folder, beside
   `recent.json`, readable and writable by its owner only on macOS and Linux (0600):
   `{ "on": true, "port": <port>, "token_sha256": "<64 hex>" }`. The token itself is stored nowhere.
3. Settings shows the token once, with Copy ("Copy it now: it won't be shown again." and "Clear it from clipboard
   history after pasting."), the address (`http://127.0.0.1:<port>/mcp`, the only address: never `localhost`, which a
   client may resolve to `::1`, where something else could be listening) and the command that starts the server.
   Closing Settings forgets it.

Off writes `{ "on": false }`. New token is off, then on: the old token stops working at its next request. There is no
fixed port (round 2): one is picked at random from 20000 to 32767 (`crypto.getRandomValues`) whenever the switch is
off, so each switch-on gets a fresh one, and New token picks a new one too. The range sits below every system's dynamic
(ephemeral) range (round 3: Linux's starts at 32768, Windows' and a Mac's at 49152), so an outgoing connection is never
handed the port. While the switch is off the person may type another (1024 to 65535).

**The token goes to whatever answers at that address, so switch Local HTTP off when the server isn't running.**

**You start the server; the app never does.** From the repo folder, after building it:

```sh
node mcp/dist/server.js --http '/Users/robin/Shoots/Harbor Lights.sbd'
```

Settings puts the open project's path in the command only when every character in it is on an allow-list (round 3):
letters and digits of any script, space, `. _ - , + ( ) [ ] @ = ~`, and the system's separators (`\`, `:` and `/` on
Windows; `/` elsewhere). Anything else (`& ^ % ! ' " $`, a backtick, `;`, `|`, `<`, `>`, `*`, `?`, `#`, a control,
format, bidi or zero-width character) shows the placeholder instead, with a line saying to type the path yourself in
quotes. With that set the path is quoted plainly: in double quotes on Windows, which PowerShell and Command Prompt both
read as one word (Settings says it is for PowerShell and works in Command Prompt too; a path ending in `\` is left out,
since it would escape the closing quote), and in single quotes on a Mac and Linux, for sh, bash, zsh, fish and pwsh.
Nothing in the quotes means anything to any of those shells, so nothing in a file name runs where it is pasted.

It finds `mcp-http.json` where Tauri keeps the app's data (`app.storiiboard.desktop` is the app's identifier):
`%APPDATA%\app.storiiboard.desktop` on Windows, `~/Library/Application Support/app.storiiboard.desktop` on a Mac,
`$XDG_DATA_HOME/app.storiiboard.desktop` (else `~/.local/share/…`) elsewhere. `--settings <path>` is a test-only
override that names the file instead: on macOS and Linux it is refused unless it exists, is not a link, belongs to the
user running the server and no group or other user can write it, as ssh judges its own files; it is read that way at
start-up and again on every request (round 3: opened with `O_NOFOLLOW`, judged by `fstat` of the open handle, read from
that handle), so one swapped for a link or made writable by others after the server started reads as off. On Windows,
node's stat gives no owner and only made-up mode bits, so there is nothing honest to check. It refuses to start while
the file says off, and binds `127.0.0.1` at the file's port, never `0.0.0.0`, `::` or a name to resolve. It says where
it listens on standard error, and nothing else: no token, no path. When something else already holds the port, or
Windows has reserved it (`EADDRINUSE` or `EACCES`), it says "Something else is using this port. Make a new token in
Settings (it picks a new port), then start the server again." and exits with 1.

The assistant sends `Authorization: Bearer <token>` with every request. Keep the token out of a command line (other
programs on the computer can read a process's arguments, and shells keep a history): give it to the assistant through
an environment variable its config expands. With Claude Code, set `STORIIBOARD_MCP_TOKEN` in the environment Claude
Code starts from, then add the server to your own user-scoped config, which holds only the variable's name:

```sh
claude mcp add-json --scope user storiiboard '{"type":"http","url":"http://127.0.0.1:<port>/mcp","headers":{"Authorization":"Bearer ${STORIIBOARD_MCP_TOKEN}"}}'
```

That line works as written in a Mac's or Linux's shell and in PowerShell 7.3 or later. Windows PowerShell 5.1 (the one
Windows comes with) drops the inner `"` on the way to a program, so there write each inner `"` as `\"`:

```powershell
claude mcp add-json --scope user storiiboard '{\"type\":\"http\",\"url\":\"http://127.0.0.1:<port>/mcp\",\"headers\":{\"Authorization\":\"Bearer ${STORIIBOARD_MCP_TOKEN}\"}}'
```

or keep the JSON in a file (`storiiboard-mcp.json`, holding the JSON above, which names the variable and never the
token) and pass its text:

```powershell
claude mcp add-json --scope user storiiboard ((Get-Content -Raw storiiboard-mcp.json) -replace '"', '\"')
```

Never put the token in a project-scoped config (a `.mcp.json` in a repo) or anything else that can be committed. A
wrong or old token is answered 401: make a new token in Settings and set the variable again.

**Every request**, before anything of MCP is read, reads the file again and is refused unless all of these hold:

| Check | Refused with | Why |
| --- | --- | --- |
| The connection comes from 127.0.0.1 (or `::ffff:127.0.0.1`) | 403 | Only this computer. |
| `Host` is exactly `127.0.0.1:<port>` | 403 | A web page that points its own name at 127.0.0.1 (DNS rebinding) sends its own name as the Host; `localhost` is refused too, so a client is never pointed at a name that may resolve to `::1`. |
| No `Origin` header at all | 403 | An assistant's app sends none; every request a web page makes carries one, whatever it says. |
| The file says on, at this server's port | 503 | Switched off (or the file gone, unreadable or of another shape): nothing is answered. |
| The bearer token's SHA-256 equals the file's hash, compared with `timingSafeEqual` | 401 | Only whoever copied the token from Settings; a new token ends the old one. |
| The request target is a path on this server (`/…`, not `//…`, `/\…`, absolute-form or `*`) | 400 | The URL handed to the transport is built with `new URL(target, base)` and must stay on `http://127.0.0.1:<port>`. |

Once the body is read, just before the transport sees the request, the file is read once more: switched off, moved to
another port or given a new token meanwhile, the request is refused with 503 (off means off mid-request). It is read
once more after the tool has run, just before its answer is written (round 3): changed while the tool ran, the answer
is dropped and 503 sent instead, so off means off for the answer too. What the tool did is not undone: a propose tool
may already have written its change file, so the review shows that suggestion once, and a client that retries the call
once Local HTTP is on again may add another (round 4). A session begun by a dropped initialize is closed and forgotten
at once, since no client ever learns its id. A refusal's body is a short fixed line, never anything from the request. POST carries the calls and DELETE ends a session; GET (a
standing event stream) is answered 405, and a body over 4 MiB 413. node:http's limits: at most 32 connections at once,
10 s for a request's headers, 30 s for the whole request. Sessions are kept in memory, at most 8, each with its own
server so a change file names the client that wrote it (as over stdio).

## Read-only, and how that is known

- The file is opened with SQLite's read-only flag (`node:sqlite`'s `readOnly`, SQLITE_OPEN_READONLY) and `query_only`
  on. Not `immutable`: the app may be saving to the file meanwhile, and a read-only connection still takes SQLite's
  shared lock, so a read never sees half a save. In the app's journal mode (DELETE) such a connection creates no file
  beside the project. A `file:` URI with `mode=ro` says the same, but Node 22's `DatabaseSync` doesn't document URIs,
  so the flag is used.
- Every call opens the file, reads the records, and closes it, so the assistant sees the project as it is now, and
  nothing is held open between calls. A call's reads (the schema version, the records, Seen marks, slate numbers) run
  in one read transaction (`BEGIN … COMMIT`), so they are one snapshot: a save can't land between two of them.
- A file in WAL mode (bytes 18 and 19 of its header are 2, read with `fs` before SQLite opens it) is refused, since a
  read-only connection to it would make `-wal` and `-shm` files beside it: "Open it in Storiiboard once". A file left
  mid-save (a hot journal, SQLite's `SQLITE_READONLY_ROLLBACK`) is refused in the same words; the journal is left for
  the app to roll back. While the app is saving (SQLite busy, after a 2 s wait): "saving right now, try again".
- No lock file is read or written, no backup is made, and no migration ever runs: a file of an older format is refused
  ("open it in Storiiboard once"), a newer one with "Rebuild the server (npm run build --prefix mcp) after updating
  Storiiboard".
- mcp/test/server.test.ts runs a session of every tool and checks the project's bytes and its folder's listing (names,
  sizes, times) are the same before, during and after; the WAL refusal is checked the same way. The test's own build
  goes to `test-results/7.5/dist-test/`, never over `mcp/dist`.

## The one write (7.6)

The propose tools are the server's first and only write (Phase 7 decision 3: the assistant never writes the .sbd).
Each call writes **one new change file** (`.sbdchanges`, docs/SBD_FORMAT.md "Change files") into the project's own
`<Project> Suggestions/` folder beside it, `<Project>` being the .sbd's file name less `.sbd` (as the app names it,
Rust's `file_stem`: `Harbor.Lights.sbd` has `Harbor.Lights Suggestions/`; the server reads only files whose names end in
`.sbd` with something before it), and nothing else anywhere: never the
.sbd (it is still opened read-only, as above), never another folder, never a file it didn't just make, never over an
existing file.

- **Bounds first** (round 2), before anything in the call is read: the whole arguments at most 256 KB as JSON, at most
  200 suggestions a call, at most 50 fields an update or a create, each field's name at most 100 characters and its
  value at most 10,000.
- **Checked before anything is written**, in this order (round 4). First what the call alone decides: every
  suggestion's kind, type and fields against the assistant's scope row (outside it is refused), then the free-text rule
  on every value and note (one that reads as a phone number, an email, coordinates or a map link is refused: contact
  details are never suggested), then the row's checks that read no records (round 5: a value's length, its choices,
  its range and shape, in 7.0's own words: "HUGE" for a size, 25:00 for a crew call). Then a stored value already past
  its own stored bound (an action longer than 10,000 characters, a title or a scene name longer than 1,000, a gear list
  of more than 2,000 entries) is refused in fixed words, whatever was sent ("SC 12 · 12B: what the project holds in
  action is more than a suggestion can carry. Change it in Storiiboard."). That refusal (`storedProblems`) is a fixed
  property of the project, the same whatever the call sends, never a comparison with a guess. The stored bounds are what
  a person can store (round 6): a title or a scene name typed past 200 characters in the Inspector, a gear list that
  keeps every deleted item's id; what the assistant sends stays bounded at 200 characters and 500 ids. An entry of a
  stored list that isn't an id (a number, an object) is kept out of `before` rather than refused: it names no live
  record, so *changed since* reads the same. Then every size (round 5): the file as it would be with each `before`
  value at a fixed reserve, the largest its field's stored bound lets it be as UTF-8 JSON at its worst (`stored` in the
  scope row: a text's characters at 6 bytes each, a list of ids at 2,000 UUIDs, a short value at 20 characters; 7.7: a
  breakdown list at as many lines as it holds, each 200 characters at 3 bytes, the most a line within its rule can be,
  and the stored lines a suggested list starts with likewise), and
  the project's name at a fixed stand-in (round 6: 100 UTF-16 units at 6 bytes each, the most 7.1's reader takes, so the
  size never turns on the name's length), read by the app's own change-file reader (7.1, src/core/storage/changeFile.ts)
  within its bounds (5 MB, 256 KB a suggestion, 10,000 characters a string, 2,000 suggestions), so whether the call is
  too large is decided by what was sent and the reserves alone. Only then is the real file built; it can only be
  smaller, and the server asserts that the same reader passes it. A suggestion naming many long fields is counted at
  their reserves, so a call of more than about 80 changes to a frame's action is refused: "Counted with room for what
  each item already holds, this is more than one change file carries: suggest fewer changes at a time." A change to a
  frame's text fields at their full length (title, action and dialogue) can't carry a gear list in the same change
  (round 7): room is kept for what the frame already holds (a gear list at 2,000 ids, each text at its stored bound), and
  that passes one suggestion's 256 KB; the call is refused naming the frame, saying to send the gear list in a change of
  its own (round 8: only when the change carries a gear list; otherwise only to split long fields over two changes).
  A change split in two as the words advise shows the second as *changed since* once the first is applied (its record's
  time has moved on); Apply stays open. Then every suggestion is read by the
  app's own reader (`reviewSuggestion`, 7.0) under the assistant's scope row, beside the others of its file, against
  the project as it is, for its flags alone (round 5: no edit worked out, so the work never depends on whether a value
  equals the stored one): one with a flag (a value its field doesn't take, a focal length outside the lens picked, a frame that can't
  leave a locked scene) is refused, and so is the whole call. Two flags are let through: *waiting* on another
  suggestion of the same file (a new scene's frames, a frame after a new one), and *nothing to change* (round 4: the
  suggestion is written like any other; the review screen says the project already reads so, and Apply only marks it
  applied). A refusal says why in words and writes nothing, so the assistant can try again.
- **The rule** (rounds 4 and 5): no answer, refusal, count, later listing or timing depends on comparing what the
  assistant sent with a value it can't see; a check may compare with what the read tools show it (the view and the
  guard), never with the hidden stored text. One residual the server can't close: once a person applies a suggestion,
  what it sent is the project's own, and the read tools hide a stored contact in it as they hide any.
- **No contact oracle** (rounds 2 and 3). Nothing the assistant sends is matched against the values the project
  stores: the guard keeps stored contacts out of what goes *to* the assistant, and what it sends it holds already, so
  a match would protect nothing and its trace (a replacement, a bound crossed after one) would say which guess was
  stored. A value the project stores, typed again in a form the free-text rule can't recognise, is written exactly as
  sent, like any other: one build, one read, one answer, whatever the values. No answer repeats a value the assistant
  gave: it says what was written by counts and by labels made from the project's own records ("Change SC 12 · 12B: 2
  fields."), through the free-text rule and the guard; a name the call gave that matches nothing is refused without
  repeating it. A refusal that repeats the assistant's own argument (`There's no frame numbered "99Z"`) is a function
  of that argument alone. So nothing the assistant is told differs by whether a value it gave is one the project
  stores.
- **A name two records share** (round 2) is refused, never guessed: "Two gear items are named "SkyPanel S60": give its
  id (list_gear lists them)"; likewise people and locations, each record's name through the free-text rule and the
  guard. Each also takes its id. A name is compared with each record's name as list_gear, list_people and
  list_locations give it (round 4: the free-text rule and then the guard, so "SkyPanel [contact left out]" finds what
  list_gear lists so, and "Cam 5550123", whose digits are a stored phone's, finds nothing either way), and a name to
  look up that the free-text rule would change is refused without a look at any record ("A name to look up can't hold
  what reads as a phone number…: give the gear item's id"), so a phone typed in a record's name can't be confirmed by
  guessing it.
- **The file**: 7.1's format, `format: "storiiboard.changes"`, `version: 1`, a new `id` every call (a writer never adds
  to a file it wrote), `project_id` and `project_name` from the project as read, `created_by: "mcp"`, and one person,
  `{ "id": "a", "name": <the client's own name>, "role": "assistant" }`: the name the assistant's app gave itself in
  the MCP initialize request (its `title`, else its `name`, such as "Claude Desktop"), as text, cleaned and at most
  100 UTF-16 units, as 7.1's reader counts a name (round 6; the project's name likewise, so a name of emoji is cut,
  never refused). Each suggestion's `before` values come from the project as read, only for fields in the scope row
  (round 4); a call sheet's calls and times only for the keys named, each as the sheet reads it (round 5: "HH:MM" or
  null, what *changed since* compares, so their reserve is a function of the keys sent). Its name is
  `<YYYY-MM-DD HH-mm-ssZ> <client> <8 hex>.sbdchanges`: the time in UTC (round 2: never this computer's zone, which
  would say where it is), the client's name as the client names itself (Claude Desktop may say "claude-ai"), kept to
  letters, digits, spaces, dots, dashes and underscores (at most 40), and the first 8 hex digits of the file's id, so
  a name never repeats. The answer gives the file's id and the folder's name, never the file's name or path.
- **How it is written**: whole, as a temporary file in the same folder whose name the app's listing skips (it ends in
  `.writing`, not `.sbdchanges`), opened only if nothing of that name is there, flushed; then put in place under its
  name by a hard link, which fails if anything of that name is there, and the temporary name taken away. A volume with
  no hard links (exFAT, FAT, some network shares) gets a copy that fails if anything of the name is there
  (`COPYFILE_EXCL`), then the temporary file taken away; never a rename, which would replace a file. A write that
  fails takes its temporary file away.
- **The folder it checked** (round 2): once the temporary file is open, its real folder must be the real folder found
  with the same device and inode (round 3: on Windows too, where NTFS gives a volume serial and a file index), and again
  just before the link; a folder swapped for another or
  for a link meanwhile is refused ("The Suggestions folder changed while the file was being written").
- **Its own leftovers** (round 2): before it writes, the server takes away temporary files a crash left in the folder:
  only regular files named exactly as its own temporary files are
  (`.<YYYY-MM-DD HH-mm-ssZ> <client> <8 hex>.sbdchanges.<8 hex>.writing`) and over an hour old. Nothing else in the
  folder is ever removed.
- **Never past what the app reads** (rounds 2 and 3): a call is refused when the change files waiting in the folder,
  with the one it would write, would be more than 1,000 files or 50 MB, in words that say what the person can do
  ("1,000 change files are waiting in Harbor Lights Suggestions: bring them in (Bring in, in the status line) or move
  some out of the folder."). Only files not yet brought in count: the server reads the change-file ids the project's
  log names (the app's own `everBroughtIn`, and each suggestion's `change_file_id`) and knows a file by the 8 hex of a
  name it wrote, or else by the file's own `id` (each read within the app's 5 MB); a file it can't read counts as
  waiting. Only files of other names share a 50 MB read budget (round 8), charged with their own sizes alone. The app
  reads the files it hasn't brought in newest first, so a new one comes in even when old ones fill what one pass reads.
  The new file counts at its reserve (round 5), never its real size, which holds the stored `before` values; and a
  waiting file of a name the server wrote is read and counted with each `before` value at its reserve in place of the
  stored one, at the same indent (round 6, `waitingAtReserve`),
  so the room's answer is a function of what earlier calls sent, never of what the project held then; its project name
  and each target's time count at their reserves too (round 7). A file of a name the server wrote that isn't brought in
  is always read, whatever the read budget holds, and counted at its reserve (round 8); only one that can't be read, or
  that holds more entries than a change file may (2,000, round 9), counts at 5 MB, the most one change file can be,
  whatever it holds. Each text, short and id-list reserve's size is worked out once, so a count costs no more than the bytes read.
  Reading stops once the count passes 50 MB or 1,000 files. The folder is read in name order on every system, and only
  names that end in `.sbdchanges` count, as the app reads them. A file of any other name, which the server didn't
  write, counts at its real size.
- **A late failure leaves nothing** (round 2): when the marker or the file can't be written after this call made the
  folder, the call takes that folder away again with the marker it wrote (only a folder it made, only once empty), and
  answers in words.
- **The folder**: found as the app finds it (src-tauri/src/changes.rs): a real folder, not a link or a junction, whose
  real parent is the project's own folder. When there is none, it is made with its marker, `storiiboard-folder.json`
  (`{ "format": "storiiboard.suggestions-folder", "project_id", "project_name" }`), and nothing else. A folder of that
  name whose marker names another project is refused in words ("is for another project, Saltmarsh"), and so is a link,
  a junction or a file where the folder would be. A renamed project: with no `<Project> Suggestions/`, a folder beside
  it named `<anything> Suggestions` whose marker names this project (and with no `<anything>.sbd` beside it) is the
  project's folder, as the app finds it, and is written into; a second one is never made. The app asks to rename that
  folder before it brings its files in, and the answer says so.
- **Then**: Storiiboard brings the file in when the project opens, as one step that can be undone, or offers it (a
  line and Bring in) when its window comes back to the front. Each suggestion arrives in the Suggestions tile, in a
  group "From Claude Desktop, through the assistant", and a person applies or rejects each one; nothing changes until
  then.
- mcp/test/propose.test.ts runs every propose tool over stdio and checks each wrote exactly one file, that 7.1's reader
  accepts it and 7.0's reader reads its suggestions unflagged; that a refused value writes nothing (the folder isn't
  even made); that the project's bytes and everything else beside it are unchanged; that names and ids never repeat;
  that another project's folder is refused; and (mcp/test/writeAndChecks.test.ts) that a failed write leaves no
  temporary file and a file of the same name is never written over. Round 2 adds the probe (an answer alike whether or
  not a value given is stored), the bounds, names two records share, the folder named from the stem, the full folder,
  the leftovers, the folder made and taken away, a folder swapped mid-write, and (mcp/test/noHardLinks.test.ts) the
  copy on a volume with no hard links. Round 4 adds the review's probes: a phone the free-text rule hides, and a value
  the guard hides (in a frame's action and in a call sheet's notes), sent back exactly and a character off, answered,
  written and listed alike; a name the guard hides finding no single item, guessed right or wrong; and a field outside
  the scope row refused alike whatever is stored in it. Round 5 adds the review's probe of sizes: two projects whose
  hidden addresses differ by one character, the call sized so the real suggestion is 256 KB in one and a byte over in
  the other, answered alike; the real file within its reserve and passed by 7.1's reader for every tool; a stored value
  past its bound refused in fixed words whatever was sent; the row's record-free checks run first; the new file counted
  at its reserve in the room check; and the flags-only review giving the full review's flags but `no_change` on every
  earlier round's case, with no copy of the records whether a value equals the stored one or not. Round 6 adds the
  project's name at its stand-in (two names, one of 100 emoji, counted alike, the long one cut and read); the server's
  own waiting files counted alike whatever their `before` values held, and so in the room check; a frame whose stored
  title is 201 or 999 characters given a short title; a day whose gear list holds 600 entries, 450 of them deleted,
  taking a gear suggestion; and the words for a call too large for one file. Round 7 adds a full frame edit with gear
  refused in the server's words and taken split (in one call or two); a waiting file's name and target times counted
  alike whatever they were (an edited time of 38 characters too); a waiting server-written file that can't be read
  counted at 5 MB, whatever its `before` held; a brought-in server-written file still skipped; and a stored title of
  1,000 control characters taking a short title. Round 8 adds a change past 256 KB without a gear list named without the
  gear advice; a waiting server-written file read and counted alike whatever stored action it held, after other files
  took the read budget; and room beside ten small server-written files after 50 MB of other files. Round 9 adds a big
  `notes-sbdchanges` (no dot) left uncounted; each reserve's size kept per bound agreeing with it worked out afresh,
  for every bounded field kind; and a 5 MB server-written file of 85,000 entries counted at 5 MB well within 2 s.

## What is never returned, and why

Settings → AI assistant says it in one line (en and es): "Stored contact details (phone numbers, emails, addresses,
parking, coordinates) are never sent to the assistant; the server reads them only to keep them out of what it sends.
Sun times worked out from a location's place are sent. Text people type goes as typed, with phone numbers, emails,
coordinates and map links taken out where they can be recognised." With the project's contact switch on (below), the
line says so instead: "This project lets the assistant read its stored contact details (phone numbers, emails,
addresses, parking, coordinates), so they are sent as stored when it asks. Text people type is always sent with phone
numbers, emails, coordinates and map links taken out where they can be recognised. Still never sent: people's notes,
people's own fields, whether a person's contact prints on call sheets, a location's own fields, a frame's own fields,
the map's name of a place, a scout photo's date and time, a scout photo's time offset, a scout photo's GPS place, and a
sun path's own coordinates. Sun times worked out from a location's place are sent." (A test holds a phrase for each
entry of `LEFT_OUT_WITH_CONTACTS_ON`, in both languages.)

One function decides what an assistant may read of each record type: `assistantView` in
src/core/model/assistantView.ts. Every tool reads the project through it. Its table lists every prop of every record
type, given or left out with why; a test fails on a prop the app reads that the table doesn't list, so a new prop is
decided before an assistant can read it.

- **Contact details** (decision 14): a person's phone, email and notes, whether their contact prints on call sheets,
  their own custom fields; a location's address, contact name, phone and email, parking, its own custom fields; a
  frame's own custom fields (a custom field may hold a contact; left out to fail closed); the hospital's address and
  phone; the client's contact and the company's address, phone, email and website.
- **Places** (question 20): a location's place on the map, its coordinates and the map's name for it; the hospital's
  coordinates; a sun path's own coordinates; a scout photo's place and time. A sun or window hours worked out at a
  scout photo's place and time are left out too, since they would say them. The sun's and a window's bearings and
  altitudes are given to a whole degree and the hospital's distance to a whole kilometre, since finer numbers narrow
  down where the place is; sunrise, sunset and the hours stay `HH:mm`.
- **This computer's time zone**: the server looks no zone up, and a location with no zone typed gets
  `{ zone: null, missing: "noZone" }` and no sun times on a call sheet, never times in the zone of the computer the
  server runs on.
- **Text people type** (notes, action, dialogue, names, titles) goes to the assistant as typed, with phone numbers,
  emails, coordinates and map links taken out where they can be recognised; so does every string a tool returns (a
  reader's own words, a cast member's character names, a suggestion's values, a refusal's words). Stored contact
  fields are never sent (above): the server reads them only to keep them out of what it sends (the guard, below). The rule reads the text Unicode-aware: format characters (`\p{Cf}`: zero width
  spaces, soft hyphens) are dropped and the text normalised (NFKC), so full-width digits or a "＠" read as plain ones.
  Then, replaced with `[contact left out]`:
  - map links, with everything after them to the next whitespace (a place's name in one can hold an apostrophe or
    brackets: `St+Mary's+Church`, `Pier+9+(North)`; one closing bracket the link didn't open is the sentence's and
    stays): `maps.google.`, `google.<tld>/maps` (`www.google.com/maps/…!3d…!4d…`), `goo.gl/maps`, `maps.app.goo.gl`,
    `share.google`, `maps.apple.` and `maps.apple/`, `openstreetmap.org`, `osm.org`, `waze.com/ul`, `bing.com/maps`,
    what3words (`///word.word.word`, `w3w.co`), and plus codes (`849VCWC8+R9`, in capitals, with a letter in them, so
    `85mm+2x` stays);
  - emails, with an `@` or a lookalike: `＠`, `(at)` or `[at]`, ` at `, an `@` with a space on both sides, and ` dot `
    or `(dot)` for a dot (`name at example dot com`). A domain written with plain dots ends in any two or more
    letters; one with a spelled-out dot, or after a spaced `@` (where a dot is `.` or ` . `, never `. ` alone), ends in
    a common top-level domain (`COMMON_TLDS`: com, net, org, edu, gov, io, co, uk, es, fr, de, mx and others), never
    an English word (in, by, on, to, it, me, at, be, is, us, no, so, do, go, as), so `Eyeline at the dot on the
    C-stand` and `Crew call @ 0630. Shooting call @ 0730.` stay. After ` at `, the one exception is a sentence begun
    with no space after its full stop: one label of lower-case letters, `.`, then a capitalised word other than com,
    org, net, edu, gov, io, uk, biz, info, co or a country code that never opens a sentence (mx, fr, jp, cl and others;
    `NEVER_A_SENTENCE_WORD`), so `Mara looks at camera.Then turns` stays and `robin at gmail.Com`,
    `robin at productora.Mx`, `robin at Harbor.Studio` and `robin at mail.harbor.Studio` are taken out; a known leak,
    accepted, is a lower-case one-label domain with another capitalised ending (`robin at harbor.Studio` stays). An
    email in quotes or before `'s` is taken out, the quotes kept; the spelled ` at ` form never runs on into a
    possessive, an apostrophe with a letter after it (`Meet at St.Mary's` stays), but before a closing quote
    it is taken out (`'robin at gmail.com'`). A handle (`@harbor.lights`) stays;
  - coordinate pairs (two decimals of 4 or more places, one within 90 and the other within 180, either way round, so
    `-118.2437, 34.0522` is one and frame rates such as `23.976, 29.970` stay; a pair that isn't on Earth leaves its
    second number to pair with the next) and degrees-minutes-seconds;
  - phone numbers: 7 or more digits (any script's) in groups joined by a space (any `\p{Zs}`), two spaces, any dash or
    `−`, a dot, a slash, `·`, or a dash with a space each side; a letter right against the digits doesn't stop one
    (`Robin555-0123`). A phone has a leading `+` or `(`; or is one run of 10 or more digits, or of 9 starting with 6
    to 9 (`612345678`); or two groups, the first of 3 digits or fewer or starting with 0, the last of 4 or more
    (`555-0123`); or three or more groups ending in one of 4 or more, or of 9 or more digits starting with 0
    (`06 12 34 56 78`, `0475 12 34 56`), or of 9 digits starting with 5 to 9 in groups of 2 or 3, however grouped
    (Spain's and Poland's `612 34 56 78`, `91 123 45 67`, `512 345 678`). Never a date (`2026-11-18`, `18.11.2026`,
    with or without a time after it), two groups whose first has 4 or more digits and doesn't start with 0 (night
    hours `1830-0630`, `2026-004512`), a range (two groups joined by a dash, the second 0 to 999 above the first:
    `993-1104`), a decimal of 5 or more places (`1.777778`), a camera's ISO steps after "ISO" (`ISO 800 1600 3200`),
    or other groups whose last has under 4 digits (`101 102 103`, `1 250 000`, `555.0123.88`). Ids are never touched.
  - Text in which nothing is taken out comes back exactly as stored, not normalised. Every pattern's start is anchored,
    so one very long word can't make the rule slow (100 KB of one word is read in well under 100 ms).
- **Suggestions' data**: each field is given or left out by the type of the record the suggestion acts on (its real
  target's type when the target is in the project), every value through the free-text rule; `fields_left_out` names a
  field only when it is a known prop, and counts the rest ("2 unknown fields"); its `type` only as text of at most 100
  characters, or null, and its `parent_id` and `after_id` only as UUIDs, or null. Its kind, target type and source are
  scrubbed and kept to 64 characters.
- **Files**: no picture, video, PDF or link, and no file path. A frame says only whether it has a picture, and whether
  that picture is marked AI-generated (`picture_ai`, 7.9). The one
  exception is the kept script's text (7.7), and only through `read_script`, scrubbed as any text (below).
- **The Trash**, unless a call asks with `include_trashed: true` (`list_scenes`, `list_shots`, `list_people`,
  `list_gear`, `list_locations`, `list_suggestions` and `read_script` take it; the other tools always leave the Trash
  out); each trashed item is then marked `trashed: true` with `trashed_at`, when it went to the Trash, as the record
  holds it.
- **Board items, sketches, settings presets and availability**: no tool returns them (run_checks reads availability
  for its own check, and says only who is called while away).
- **Department flags** (Kevin, Nov 21 and Dec 6): each department can say whether the assistant may read its files
  and folders; what's marked no, the assistant can't touch, except for the director and people given permission. The
  flag is stored (`assistant_may_read: false` on the department's `department` record, set from "The assistant may
  read this department's files" in the department's own view), and so is a person's permission
  (`assistant_all_departments: true`, "May let the assistant read every department", beside Full view in Cast and
  crew); docs/SBD_FORMAT.md has both.
  - **Built: stored and read.** The server reads the flags from the file it opened and passes them to every tool
    (`toolContext` in mcp/src/server.ts, through `departmentFlagsOf` in assistantView.ts): `hidden` = every live
    department record marked no.
  - **Who is asking.** The server opens the file read-only, and who is at the assistant (This is me) is this
    computer's setting, not the file's, so it can't tell. So `exempt` is empty: when it can't tell who is asking,
    flagged files and notes stay unread. A person's permission is kept for a reader that can tell (the in-app chat, later); the
    server never reads it.
  - **Files and folders only** (Kevin, Dec 6). A department marked no hides only its files and folders, what sits
    under them, and a suggestion whose target is one of them. One function says which records those are
    (`departmentFileOf` in assistantView.ts). A gear item, a frame, a note or a call sheet that carries a department,
    and a suggestion that names one, are given whatever the flag. A suggestion is also kept out (`hiddenSuggestion` in
    assistantView.ts) when a folder its data puts its record under (`parent_id`, or `folder_id` in its `props` or
    `before`) is one of them; and when its target isn't in the project (a new folder or file a copy sends, or one
    Empty Trash has since erased), a folder or `media` suggestion whose copy's scope is `department:<id>` of a
    department marked no. Kept out of the view, it is in no answer: not listed, not counted.
  - **A department's notes on a frame** (D.8, Kevin, Dec 12). The one exception: a department's own note on a frame
    (D.3d, in the frame's `department_status`) is its words, so a department marked no keeps its notes out of every
    answer, on the frame (`list_shots`) and in a suggestion's data (`list_suggestions`), with the same exemptions as its
    files (none in this server). Of its entry only its ticks and approvals are read (`priority`, `working`, `done`,
    `approvals`); an entry left empty goes, and `department_status` goes when nothing is left. Both of the view's
    readings drop them, so `list_suggestions` reviews a suggestion on a frame as if a hidden department's fields weren't
    there: its flags (`no_change`, `changed_since` among them) and `can_apply` never depend on a hidden note, and a
    suggestion whose only field was one lists no fields. In a suggestion's data, a note is given only within the app's
    bound (2,000 characters), and none in its `before` while the frame, or its scene, is in the Trash.
  - **A department's folders and files** (D.7, part 2a). `departmentFileOf` names a folder in Assets as its
    department's (its root's) and a file as its folder's department's; in no department's folder, none. So a department
    marked no hides its folders and the files in them, and a suggestion on one. No tool returns a folder or a file
    record: `list_suggestions` lists a suggestion on one only as "A folder" or "A file", without its name or props
    (below), and `read_script` refuses a kept script in one (D.7 part 2b). On a project with no department notes the
    flag changes no other answer (mcp/test/server.test.ts proves the flag is read and every answer is the same); with
    notes, only those notes go (D.8, above).
- **The project's contact switch** (Kevin, Dec 6; decision 14): "Let the assistant read contact details", in Settings →
  AI assistant, stored as `assistant_contact_details: true` on the project, off (absent) by default, a project edit
  with History. Turning it on asks first, naming what is sent (Kevin, Dec 7); turning it off asks nothing. ⌘Z, ⌘⇧Z
  and a History restore are project edits like any other, so they can turn it back on without the question; each
  shows in History. The server reads it from the file it opened (read-only, as everything). On, the view gives the props
  `CONTACT_SWITCH_GIVES` lists, as stored: a person's phone and email; a location's address, contact name, phone and
  email, parking and coordinates; the nearest hospital's address, phone and coordinates; the client's and the
  company's contact (the client's and the company's `name`, `company`, `address`, `phone`, `email` and `website`
  only, never the rest of what they hold). `list_people` adds each person's `phone` and `email`, `list_locations` each
  location's `contact_details`, and `project_summary` the project's `contact_details` (`client`, `company`). The switch
  opens those fields, never typed text (round 4): text people type (notes, names, action, dialogue, descriptions, a
  location's notes included) always goes through the free-text rule above, in both states, and only the opened
  fields' own values go as stored. The last check below backs the rule up. The switch is read from the project record
  the server opened (the file's first root project record), and only while it is live; only that record's client and
  company are opened.
  Still left out with it on, since decision 14 names only phone numbers, emails and street addresses (one list in
  code, `LEFT_OUT_WITH_CONTACTS_ON`, each entry here): a person's notes (`person.notes`); a person's own fields
  (`person.custom`); whether a person's contact prints on call sheets (`person.contact_on_sheet`); a location's own
  fields (`location.custom`); a frame's own fields (`shot.custom`); the map's name of a place (`location.map_name`); a
  scout photo's date and time (`media.taken_at`), its time offset (`media.taken_offset`) and its GPS place
  (`media.gps_latitude`, `media.gps_longitude`), and the sun worked out from them; a sun path's own coordinates
  (`plan_item.own_latitude`, `plan_item.own_longitude`). Always
  scrubbed, whatever the switch: a suggestion (its data and words came from a change file anyone could write), the
  check tool's words, a refusal, the kept script's text (`read_script` checks its own text as before), and what the
  propose tools write. `get_call_sheet` still returns no phone, email or address, and says where they are.

As a last check, the server looks in every answer's typed text for the contact-shaped values the project holds (with
the project's contact switch on, only those held in props the switch leaves out, less any value an opened prop holds
exactly (the same full digit string, number, email or address; never by a phone's last 7 digits or a coordinate's 4
places), with the emails and coordinates typed in that left-out text too, behind the free-text rule; every field of a
listed suggestion but its `id`, `status` and times is always checked for every stored value), and
replaces each it finds with `[contact left out]`, as the rule above does; it never refuses an answer. It never reads a
key or a number (a plan's positions are numbers). By the key a string sits under (mcp/src/guard.ts):

- slate and scene numbers (`number`, `scene`) are skipped;
- names the view gives (`name`, `label`, `company`, `cast`, `characters`, `plays`, `file_name`) are still searched for
  stored phones and emails; only addresses and coordinates are skipped there (a place may be named as its address
  begins);
- ids (`id`, `*_id`, `*_ids`) are skipped only when the value is a canonical UUID;
- nothing is skipped inside a listed suggestion but its `id`, `status` and times, and a suggestion-level `number`
  (the app's own field; list_suggestions never writes one): its note, author, target, kind, source, data and flags'
  words get the full guard, since a change file wrote them or they name what it wrote;
- past its depth limit (32), a value is replaced whole, never returned unchecked.

What it looks for, both sides normalised (NFKC, case-folded, whitespace collapsed, format characters dropped):

- each phone-shaped part of a stored phone field (`555-0123 / 555-0199` is two; an `x 45` tail left out; a run of two
  numbers with only a slash or a space between, `555-0107/555-0199` or `555 0107 555 0199`, keeps each one's), and
  each phone number typed in left-out text (a person's notes, a location's notes, own fields' values), by its last 7
  digits, against every run of digits in a text string, with ids and ISO dates and date-times blanked first (so
  `555–0123` with an en dash, `5 5 5 0 1 2 3`, or full-width digits are caught);
- a stored email, and a stored address whole, each only as a whole word (`1 Main St` isn't inside `21 Main Street`);
- a stored coordinate, written with 4 or more places, to 4 places.

A contact's name, a client's name, an address's first part and parking text are not matched (they would take words out
of ordinary answers that share them); their props stay left out.

Times and zones: a location's typed time zone is used for its sun. The desktop app looks a zone up from a place on the
map (tzf-rs, in Rust); the server looks nothing up, so a location with no zone typed has no sun in `get_plan`
(`missing: "noZone"`), and on a call sheet `zone: null, missing: "noZone"` and no sun times.

## The tools

Every tool takes `project`: the project's file name without `.sbd` ("Harbor Lights") or its path, one of those the
server was started with; leave it out when it reads one project. Every answer is one JSON text. A refusal (a scene
that isn't there, a file of another format, a bad argument) is a tool error in words, saying what there is instead;
a wrong argument says which and what it takes (`list_scenes: include_trashed is true or false.`), never zod's list.
An argument a tool doesn't define is not refused: its rules drop it unread (zod's default for an object) and the call
runs on the rest.
A refusal's words go through the free-text rule too, since they can repeat what the assistant asked for.
Lengths are metres, angles degrees, times `HH:mm` on a 24-hour clock in the place's zone, dates `YYYY-MM-DD`.

### project_summary

`{ project }` →

```
{ project: { id, file_name, title, state, stage, logline, format, runtime, notes, company, aspect_ratio, look,
             currency, minutes_per_setup, deliverables: [{ text, done }], schema_version,
             contact_details?: { client, company } },
  counts: { scenes, frames, frames_need_to_shoot, setups, shoot_days, people, characters, locations, gear_items,
            suggestions_pending },
  shoot_days: [{ id, number, date }],
  left_out: "<what these tools never return>" }
```

`look` (7.9) is the project's look line for image prompts (film stock, references, what to avoid), as typed, with
contacts taken out as from any text; `""` for none.

### list_scenes

`{ project, include_trashed? }` → `{ scenes: [{ id, number, label, name, int_ext, day_night, location: { id, name } |
null, pages, page_eighths, numbers_locked, characters: [{ id, name }], frames, setups: [{ id, number, name }],
breakdown: { props, wardrobe, vehicles, stunts, vfx }, trashed?, trashed_at? }] }`, in board order. `number` is the slate's ("12",
"4A"); `label` is the board's ("SC 12"). Each breakdown list (7.7) is its lines in order, as typed, with contacts taken
out as from any text; an empty list is `[]`.

### list_shots

`{ project, scene?, shoot_day?, include_trashed? }`: a scene by its number ("12", "SC 12"), a day by its date or its
number. → `{ shoot_day?, shots: [{ id, number, scene: { id, number, label }, title, size, lens_mm, lens: { id, name,
squeeze } | null, t_stop, support, height, move, status, action, dialogue, location, shoot_day: { id, number, date } |
null, setup: { id, number, name } | null, gear: [{ id, name }], departments: [{ department, states }], notes: [{
department, text }], has_picture, picture_ai, trashed?, trashed_at?, scene_trashed? }] }`. `status` is `have`, `need` or `source`;
`states` are `priority`, `seen`, `working`, `done`. `notes` (D.8, Kevin, Dec 12) are each department's own note on the
frame (D.3d), in call-sheet order and only of the departments this version knows, filtered and scrubbed as any typed text (contacts taken out, then the server's last
check), and left out for a department the assistant may not read (see "Department flags"); its ticks stay in
`departments`. A frame in the Trash, or in a trashed scene, lists no notes, even with `include_trashed`. `picture_ai` (7.9) is true when the frame's picture is marked AI-generated (only with a picture). A scene number finds a live scene first, then one in the Trash. With `include_trashed`, a live frame in a
trashed scene is marked `scene_trashed: true`.

### get_schedule

`{ project }` → `{ minutes_per_setup, days: [{ id, number, date, call_time, wrap_time, notes, totals: { frames, setups,
minutes }, scenes: [{ id, number, label }], frames: [{ id, number, status }], locations: [{ id, name, status }],
people: { called, confirmed, chosen }, gear: [{ id, name }] }], unscheduled_need_to_shoot: [{ id, number, scene }] }`.
Days in the app's order and numbering; totals are the app's (frames in one setup count once), and `called` and
`confirmed` are the app's own count (`dayCrew`). `project_summary`'s `state` is read as the app reads it
(`projectStateOf`: `draft`, `active` or `archived`).

### get_call_sheet

`{ project, day }`: the day's date or its number. → the sheet as the app builds it:

```
{ day: { id, number, of, date, call_time, wrap_time }, title,
  times_in: { zone, from } | { zone: null, missing: "noZone" } | null, nothing_left_to_shoot,
  scenes: [{ id, number, label, name, int_ext, day_night, pages, locations, frames,
             characters: [{ name, cast, on_day }] }],
  cast: [{ id, name, characters, call, hmu_ready, on_set }],
  crew: [{ department, call, people: [{ id, name, title, role, call }] }],
  people_chosen,
  locations: [{ id, name, status, power, notes, has_place,
                time_zone: { zone, from } | { zone: null, missing: "noZone" } | null,
                sun: { state, sunrise, sunset, golden_hour, blue_hour } | null,
                safety: { country_code, emergency_numbers: [{ kind, number }],
                          hospital: { name, emergency_department, distance_km } | null } }],
  notes: { general, safety }, issued: [{ version, issued_at }], left_out }
```

`title` is the sheet's own, as the app titles it: the project's title, else its name, else the project's file name.
No phone or email, even for people whose contact prints on the sheet; no address, parking, map or forecast. A
location with no zone typed has `{ zone: null, missing: "noZone" }` and `sun: null`; `distance_km` is whole.

### list_people

`{ project, include_trashed? }` → `{ people: [{ id, name, role, departments, title, full_view, plays, phone?, email?,
trashed?, trashed_at? }], characters: [{ id, name, cast: { id, name } | null, trashed?, trashed_at? }], left_out }`. `phone` and `email` (each
text or null) only with the project's contact switch on.

`project_summary`'s `contact_details` too, only with it on: `client` and `company`, each `{ name, company, address,
phone, email, website }` (text or null) or null.

### list_gear

`{ project, include_trashed? }` → `{ currency, gear: [{ id, name, kind, department, quantity, source, owner, day_rate,
notes, watts, body?: { letter, sensor_mode, sensor_width_mm, sensor_height_mm, focal_lengths_full_frame_equivalent },
lens?: { focal_min_mm, focal_max_mm, squeeze }, trashed?, trashed_at? }] }`. `kind` is `gear`, `camera_body` or `lens`.

### list_locations

`{ project, include_trashed? }` → `{ locations: [{ id, name, status, power, notes, time_zone, country_code, has_place,
pin_placed_by_hand, hospital: { name, emergency_department } | null, scenes, frames_shot_here, photos,
light_reference, contact_details?, trashed?, trashed_at? }], left_out }`. `contact_details`, only with the project's contact switch
on: `{ address, contact: { name, phone, email }, parking, latitude, longitude, hospital: { address, phone, latitude,
longitude } }`, each text, a number or null.

### get_plan

`{ project, scene, setup? }`: the setup by its number in the scene ("2") or its id; without one, the scene's room and
blocking. → a setup's plan in real units, as the plan draws it (Kevin's Nov 16 answer 16):

```
{ scene, setup: { id, number, name } | null, units,
  room: { id, name, location, ceiling_height_m } | null,
  north: { plan_rotation_deg, meaning } | null,
  walls: [{ id, level, name, start: { x_m, y_m }, end: { x_m, y_m }, length_m, thickness_m, height_m }],
  openings: [{ id, kind, level, name, wall_id, along_m, width_m, hinge?, swing?, height_m, sill_m?, top_m? }],
  cameras: [{ id, name, icon, x_m, y_m, width_m, depth_m, rotation_deg, letter,
              body: { id, name, is_project_default } | null, sensor_mode: { name, width_mm, height_mm } | null,
              lens: { from, focal_mm, squeeze, lens: { id, name } | null } | null, on_side,
              field_of_view: { horizontal_deg, frame_width_mm, focal_mm } | { missing } | null,
              height: { from: "frame", frame_height } | { from: "camera", metres } | null, frames: [{ id, number }],
              stops_at_walls }],
  lights: [{ id, name, icon, x_m, y_m, width_m, depth_m, rotation_deg, height_m, watts, watts_from, beam_deg,
             beam_direction_deg, gear }],
  watts: { total_known, lights, lights_without_watts },
  items: [{ id, kind, level, layer, name, x_m, y_m, width_m, depth_m, rotation_deg, icon?, height_m?,
            time?, sun?, character?, camera_id? }],
  windows: [{ id, wall_id, wall, facing: { bearing_deg, point } | null, missing, zone, hours: [{ from, to,
              altitude_deg?: { min, max } }] | null, left_out? }],
  windows_note, left_out }
```

- `level` is the plan an item sits in: `room`, `blocking` or `setup`. x runs right and y down the plan; a rotation is
  clockwise from up the plan; `north.plan_rotation_deg` is where north points, clockwise from up the plan; a bearing
  is clockwise from north.
- A camera's field of view is the app's (src/core/model/fieldOfView.ts): the lens of its shown frame (else its own),
  the body's mode de-squeezed and turned when on its side, the project's frame shape fitted inside. `missing` says what
  it lacks (`noBody`, `noSensor`, `noFocal`). `field_of_view` is `null` only when the camera can't be read as a live
  camera of the plan, so the app draws no cone for it.
- A sun path's `sun` is the app's reading (src/core/model/sunSources.ts): `{ place, date, zone, at, solar_noon,
  sunrise, sunset, day, golden_hour, blue_hour }`. `place` and `date` say where each comes from (`source`: `location`,
  `own`, `photo`; `shootDay`, `own`, `photo`), with the location (`{ id, name }`, not for an own place), the date and
  the shoot day; the `zone` is `{ zone, from }`; the sun `at` the item's time and at `solar_noon` are `{ time,
  bearing_deg, altitude_deg, up }`. `day` is the day's sun state: `normal` (it rises and sets), `up` (it doesn't set
  that day), `down` (it doesn't rise), or null when there is no path; `sunrise` and `sunset` are `HH:mm` only when
  `normal`, else null. Golden and blue hour are the app's bands (`{ allDay, morning, evening, whole }`, each stretch
  `{ start, end, … }`). When something is lacking: `{ missing, place, date }`, `missing` one of `noFrames`, `noDay`,
  `noDate`, `noLocation`, `noPlace`, `noNorth`, `noZone`. A reading drawn at a scout photo's place or time gives
  only `place`, `date` (its source, without the date itself) and `left_out`, never the sun's numbers, since they
  would say where and when the photo was taken. No coordinates; bearings and altitudes (the sun's, a window's facing
  and its hours') are whole degrees.
- A window's hours are the app's (src/core/model/windowSun.ts): for a window in an outside wall, its facing and the
  stretches of direct sun on that date. Buildings and trees outside aren't known. A window whose sun would be worked
  out at a scout photo's place or time has `zone` and `hours` null and a `left_out` saying why.
- `left_out` says what the plan never gives and why: the place's coordinates and a scout photo's place and time
  (contact details, question 20), the sun's and windows' bearings and altitudes only to a whole degree (finer would
  narrow down the place), and that no zone is looked up from the map, so a location needs its time zone typed for the
  sun to be worked out.

### list_suggestions

`{ project, status?, include_trashed? }`: `pending` (the default), `approved`, `rejected` or `all`. → `{ status,
suggestions: [{ id, kind, status, target: { id, type, label }, source, author: { name, role }, note, suggested_at,
decided_by, decided_at, data, fields_left_out, flags: [{ kind, words }], can_apply, trashed?, trashed_at? }], note }`. Each is read
by the app's own reader (`reviewSuggestion`); `data`'s fields are given or left out by the target's type (its real
type when the target is in the project), every value scrubbed, and `fields_left_out` names those left out that are
known props (a suggested phone number, say) and counts the rest (`"2 unknown fields"`). A suggestion on a folder or a
file in Assets (a department copy's create, update, trash or move) is labelled only "A folder" or "A file" (the
locale's `assistant.suggestionFolder` and `assistant.suggestionFile`), never with the label it came with, since a
folder's or a file's name can name a person. Its `data` keeps only `props` and `before`, each given by its type's row
in the table (a folder's row gives none of its props, a file's none), `parent_id` and `after_id`, and its `type` only
when it is the one it is (`folder`, `media`); and its flags' words name no field or item it carries ("Needs a newer
Storiiboard: a field this version doesn’t know.", "Outside what suggestions may change: a field of this item.", and
the like). Whether it is one is read from the project's records, the Trash included (a folder by its type; a file as a
`media` record of kind `file`, `pdf` or `link`, or one with a `folder_id`, in the target or in what the suggestion
carries); when its target isn't in the project, a department copy's suggestion on a `media` target reads "A file" and
one on any type but a frame or a scene reads "An item" (`assistant.suggestionItem`), its `data` given by the table's
row for the type it claims. A suggestion on a folder or a file of a department the assistant may not read isn't
listed at all ("Department flags", above). A person applies each one in the app.

Round 3: a suggestion from an assistant's change file (`created_by: "mcp"`, its `source` `mcp`) comes back without its
values, its note or its author: `{ id, kind, status, target: { id, type, label }, source, suggested_at, decided_at,
fields, flags: [{ kind, words }], can_apply, trashed?, trashed_at? }`, its `label` made from the project's records ("SC 12 · 12B",
"Call sheet, Day 1 · …", "New frame in SC 12") through the view and the guard, never the label the file gave, and
`fields` the names of its fields that are known props of the target's type, the rest counted. What the assistant sent
it holds already; a value read back after the app stored it could say which of its guesses the project holds. For
the same reason its `flags` never hold `no_change` (round 4): whether the project already reads as suggested would say
what a hidden value is, and Apply stays open either way. Round 5: such a suggestion is reviewed for its flags alone
(`reviewSuggestion`'s `flags` mode), without working out the edit Apply would make, so the flag is never made and the
work done (and so the time taken) never depends on whether a value it sent is the one stored; `can_apply` is whether
it is pending with every flag one a person may apply over, as the full review gives it.

### read_script

`{ project, offset?, limit?, include_trashed? }` (7.7, Phase 7 decisions 8 and 16): the script the project keeps
(docs/SBD_FORMAT.md "The kept script"), a part at a time. `offset` and `limit` are in characters (UTF-16 code units,
as JavaScript counts them): `offset` 0 when left out, `limit` 100,000 when left out and at most 200,000. →

```
{ kept: true, source_name, format, imported_at, byte_size, total_chars, offset, limit, next_offset, text,
  scenes: [{ number, heading, at }], trashed?, trashed_at? }
```

- The text is the script as the import read it: a Fountain file's text, a Final Draft file's XML (`format: "fdx"`), or
  a PDF's text laid out as the page sets it (`format: "pdf"`: each line at its column, a form feed alone on a line
  between pages), from its first scene heading on (round 2, decision 14: no street address in any read tool). The
  title page is never given: a Fountain file's key/value title block, a Final Draft file's `<TitlePage>` and a PDF's
  text before the first heading; the text starts at the start of the heading's line (a Final Draft heading at its
  `<Paragraph>` tag). Round 3: the text never starts before the parser's own body, so a title written like a heading
  (`INT. KITCHEN - NIGHT` or `.KITCHEN` as a title value) is never taken for the scene: a Fountain title page is found
  as the parser finds it (notes and the boneyard above it taken out first), and a PDF's text starts after its cover
  when the layout reader takes the first page for one (short, with no heading at the margin). A Final Draft file gives
  its raw XML from the first heading's `<Paragraph>` tag to its script's `</Content>`, found with the import's own tag
  scanner: no `<HeaderAndFooter>`, `<SmartType>`, revisions or anything after `</Content>`, and a `<TitlePage>` inside
  that stretch (nested ones too, to the outer one's end; round 4) is cut out however its tag or text is written. With
  no heading at all: the text after a Fountain title block or a PDF's cover, a Final Draft file's whole `<Content>`,
  else the whole text. Round 4: where the text starts, and the scenes, are decided on the text as stored, exactly as the
  import reads it (scrubbing first could make a title page's line blank and end it early); a Fountain title page ends
  no earlier than its first blank line as written, so a line holding only a note or the boneyard doesn't end it.
  `source_name` is the imported file's name, `imported_at` when (ISO), `byte_size` the UTF-8 bytes of the text
  returned (whole, scrubbed and guarded, not only this part).
- `format` is `fountain`, `fdx`, `pdf`, `txt`, `docx` or `md` (the last three Kevin, Dec 12; docs/SBD_FORMAT.md
  "The kept script"). The text kept from a plain text file, a Word document or a Markdown file is one Fountain's own
  rules read, so what is said here of a Fountain file (its title block, its headings, `scenes` and `at`) holds for
  the three: a Word document's text is its paragraphs as lines, a Markdown file's is without its marks. A value this
  version doesn't know is given as `fdx` when the text is Final Draft's XML, else as `fountain`.
- `scenes` is every scene heading the app's own import parser finds in the whole text, by rule (src/core/script/
  keptText.ts), in order: `number` the scene number the script prints (null when it prints none), `heading` as
  written, `at` the offset where it starts in the text returned (null when it can't be placed), so a part can start at
  a scene. `next_offset` is where the next part starts, null after the last.
- The whole text goes through the free-text rule and then the server's last guard (the stored contacts) once, before
  any part is cut from it, and the server doesn't guard the part again: the redaction is decided on the whole text, so
  a part is exactly that slice of the whole answer wherever it is cut, and its edge can never split a phone number,
  or make a stored address match or miss. `total_chars`, the offsets and `at` all count the text returned (a heading
  whose place can't be told once something is taken out has `at: null`); a scene's `number` and `heading` go through
  the same two rules. Parts are cut on code points: an `offset` inside a character written as two code units (an
  emoji) moves back to it, an end inside one moves back before it, or past it when that would give nothing, so
  `next_offset` always moves forward. An offset past the end gives `text: ""`.
- A script in the Trash is left out unless `include_trashed`; it is then read, marked `trashed` with its `trashed_at`,
  when no live one is there. With none kept (or none outside the Trash): `{ kept: false, note }`, never an error, the
  note reading "No script is kept in this project. Storiiboard keeps the script a person imports (Import script…:
  Fountain, Final Draft, PDF, Word, plain text or Markdown), and this tool reads it."; so too when the project names a
  script whose text the file doesn't hold as `text/plain` within 5 MB (a hash naming a PDF or a picture, say), the note
  then reading "The project names a script, but its text isn't in the project file (or is larger than 5 MB), so there is
  nothing to read.": the type and the stored length are asked of the file before any byte is read.
- From D.7 part 2b: the script read is the project's newest kept script over every record, never only those the
  assistant's view gives, so a script filed where the assistant can't read is never answered by an older one or one in
  the Trash in its place. It is refused, as an error answer, "The script isn't shared with this assistant.", when
  it is Sensitive (its own `sharing` or the one it inherits from its folder), held back by a Sensitive folder above it,
  or in the folder of a department the project marks "may not read" (`assistant_may_read: false`, its folder's
  department read by its raw parents, Trash included). Nothing is read of its text first.
- Nothing in the answer, its refusals or its timing depends on comparing what the call sent with the project: `offset`
  and `limit` only cut the text, and every call scrubs and parses the whole text.
- Left out: the text's hash (`file`) and anything not above; the text itself goes nowhere else (no other tool returns
  it).

### run_checks

`{ project }` → every check over the project, from the function the app's Project checks tile runs (`allChecks`,
src/core/checks/allChecks.ts), in the tile's own words (English):

```
{ findings: [{ id, kind, check, words, day: { id, number, date } | null,
               target: { kind: "frame", frame: { id, number }, scene: { id, number } }
                     | { kind: "plan", scene, setup: { id, number }, item_ids }
                     | { kind: "location", location: { id, name } }
                     | { kind: "call_sheet", day } }],
  skipped: [{ id, kinds, reason, words, day, location: { id, name } | null }],
  old_forecasts: [{ id, day, location, fetched_at, words }],
  note }
```

An unavailable person's words name the day they're called and the dates of their stretch ("Robin Vale is called on
Day 1 · Sat, Nov 16 but marked unavailable Nov 16"). `kind` is one of `unavailable-on-day`, `gear-not-on-day`, `golden-hour-midday`, `exterior-rain`,
`location-missing`, `department-missing`, `hmu-too-short`, `plan-lens-differs`; `reason` one of `no-zone`,
`no-place`, `no-forecast`, `forecast-not-covering`, `forecast-not-hours`, `no-date`. The rain check reads only the
forecasts the project already holds (its cache in the file): the server never fetches one. No zone is looked up: a
location with its time zone typed is read in it, one with none typed has its light and rain skipped (`no-zone`),
never read in the zone of the computer the server runs on. An old forecast's words leave out when it was fetched (the
time would be this computer's); `fetched_at` is UTC. Amounts are metric. The checks run on the records the assistant
view keeps (no Trash); only the words and targets above go out, every string through the free-text rule (round 2: a
phone typed in a location's, a person's or a gear item's name never comes back), then the guard as every answer.
Its findings match the Project checks tile's, except a location with no time zone typed, which the assistant reports
as skipped where the app would look its zone up.

### The propose tools

Each takes `project` and `note` (words for the person who reviews it, at most 2,000 characters), checks its
suggestions and writes them as one change file (The one write, above), and answers:

```
{ written: { folder, folder_made, change_file_id, suggestions },
  suggestions: [{ id, kind, target, says }], next }
```

Fields are named and valued as the app names and values them (the assistant's scope row,
src/core/model/suggestionScope.ts; docs/SBD_FORMAT.md "What a suggestion may touch"): a frame's `title`, `size`
(`EWS`, `WS`, `MS`, `MCU`, `CU`, `ECU`, `INSERT`), `lens_mm`, `t_stop`, `support`, `height`, `move`, `status`
(`have`, `need`, `source`), `action`, `dialogue`, `location_id`, `shoot_day_id`, `gear_ids`; a scene's `name`,
`int_ext`, `day_night`, `location_id`, `page_eighths` (and its breakdown lists: through `suggest_breakdown` for a
scene the project has, and on `suggest_new_shots`' new scene too, under the same line rule, each line kept once
ignoring case). Plain values are taken where a person would use them:
`location` (or `location_id`) by the location's name, `shoot_day` by a date or a day number, `gear` by the items'
names. Shot and scene numbers are never suggested: the project's own rule gives them.

### suggest_shot_changes

`{ project, changes: [{ frame: "12A", scene?, fields: { size: "CU", lens_mm: 85 } }], note? }`: an `update` for each
frame, its `before` the frame's values as read. A frame by its number; its scene too when two share it.

### suggest_new_shots

`{ project, scene?: "12", after?: "12B" | "start", new_scene?: { name, int_ext, day_night, location, page_eighths,
after?: "12" }, frames: [{ size, action, … }], note? }`: a `create` for each frame, in the order given, each after the
one before it; in an existing scene after the frame named, at the start, or (left out) at the end; or a `create` for
a new scene (after the scene named, else at the end of the board) with its frames under it.

The app has its own coverage rule (7.8, Phase 7 decision 11): Suggest coverage on a scene, in the app, proposes a master
(WS), a medium (MS), a single (MCU) per speaking character (up to four) and one insert, as suggestions made in the app
(`source` `app`), by rule and not by AI. No tool runs that rule: an assistant proposes coverage of its own through
`suggest_new_shots`, one frame per shot it has in mind, and a person reviews it as any other.

### suggest_reorder

`{ project, moves: [{ frame: "12B" } | { scene: "12", note: 1 }, with after: "12A" | "start", or after_note: 2, and
to_scene?: "13"], note? }`: a `reorder` for each frame or note (a note by its number among the scene's notes, from 1);
a frame can move to another scene, a note only within its own. Each move takes `after` or `after_note`; one with
neither is refused in words.

### suggest_gear_for_day

`{ project, day: "2026-11-18" | "1", add?: ["SkyPanel S60"], remove?: ["Boom kit Sennheiser"], note? }`: an
`update` of the day's gear list, items by name from the catalogue; added ones at the end, as the Gear picker adds them.

### suggest_call_sheet_notes

`{ project, day, notes?, safety_notes?, call_time?, wrap_time?, department_calls?: { sound: "06:30" },
person_times?: { "Sam Ortiz": { call?, hmu_ready?, on_set? } }, note? }`: an `update` of the day's call sheet (notes,
safety notes, department calls, people's times, a person by name), and one of the day itself for its crew call and
wrap. Times `HH:MM`; `null` clears one.

### suggest_trash

`{ project, items: [{ frame: "12A" } | { scene: "12" } | { scene: "12", note: 1 }], note? }`: a `trash` for each, never
a deletion; applied, it is the board's own move to the Trash.

### suggest_breakdown

7.7 (Phase 7 decisions 9 and 16). `{ project, scenes: [{ scene: "12" | "<scene id>", props?: ["Ticket stub"],
wardrobe?: [...], vehicles?: [...], stunts?: [...], vfx?: [...] }], note? }`: lines for the scenes' breakdown lists
(docs/SBD_FORMAT.md, Scene breakdown), at most 200 scenes a call. A scene by its number as on the slate, or its id; one
in the Trash, or not there, is refused as the other tools refuse it ("There's no scene numbered …"), and a scene named
twice is refused. An `update` for each scene and each list that gains a line, so a person can apply or reject a list
at a time: its `before` the list as stored, its `props` that list followed by the new lines. A line the list already
holds as `list_scenes` shows it (contacts taken out, as there), or given twice in the call, ignoring case, the
spaces around it and the joiners, isn't added again; a list that gains nothing makes no suggestion, and a call where none does is
refused ("Nothing to suggest."). Applied, it is the details' own edit, adding the lines at the end.

Answers as the other propose tools do; each suggestion `says` "Add 2 lines to SC 12’s props.".

Refused in words, nothing written, by what was sent alone, before any scene is looked up: a list that isn't a list of
text, more than 200 lines in one list, an empty line, a line longer than 200 characters (after trimming), a line with
a line break, another control character or a format character ("a line can't hold a control or format character (the
zero-width joiners aside)": U+200C and U+200D are text, which Persian, Devanagari and emoji sequences need; a bidi
control is refused), a line that reads as a contact detail, or no lines at all. Then, by what the tools show: a list
that would hold more than 200 lines with the new ones ("SC 12’s props would hold more than 200 lines (it holds 195):
suggest fewer."), a count `list_scenes` shows. A stored list that isn't a list of text (a newer version's: not a list,
or an entry that isn't text) is refused in fixed words, whatever was sent ("Nothing was written. SC 12:
breakdown_props was made by a newer version of Storiiboard and can't be changed here."), as the app never writes over
it. A stored list past its own bound (a hand-edited file: more than 200 lines, a line past 200 characters or holding a
control or format character) is refused in the fixed words of round 5, whatever was sent. Every size is decided from
what was sent and the reserves (The one write, above): a list's `before`, and the stored lines its `props` starts
with, count as many lines as the list holds, each at 200 characters of 3 bytes, so a stored line's text never decides
a size. The free-text rule reads only the new lines, so a contact a person typed into a list never stops the
assistant adding to it.

Round 4, the joiners: a sent line is trimmed of spaces and of joiners at its ends, as the app keeps it, so a line of
joiners alone is an empty line; and lines are the same (on the list or twice in the call) ignoring the joiners too.

## Later

- With the room review: `suggest_room` (plan items join the assistant's scope row then).
- With departments by file: `get_room_reference`, `list_files`, `read_file` and `suggest_file_organization`, each
  obeying a file's flag (Read, Details only, Never), and a department's own flag (`assistant_may_read`, stored since
  Dec 6, and already passed to every tool, exempt empty since the server can't tell who is asking). From D.7 part 2a
  `departmentFileOf` names a department's folders and the files in them, so a department marked no already hides them
  (see "Department flags" above).
- The in-app chat (later) knows who is asking (This is me), so it can honour a person's `assistant_all_departments`
  and the director's exemption; the MCP server never can. So the chat, unlike the server, would give the director and a
  person given permission a marked department's notes on a frame (D.8).
- Phase 8: the Claude Desktop bundle.
- The command Settings shows for local HTTP still names the repo's `mcp/dist/server.js`. It can name the app's own copy
  now, by the rules above.

## The probe

Kevin's check (Phase 7 answer 1): does the Node inside Claude Desktop have `node:sqlite`? If it does, the Phase 8
bundle can use Claude Desktop's own Node; if not, the bundle carries its own SQLite reader. `mcp/probe/probe.mjs` is a
small server with one tool, `node_check`, which returns `process.version`, `process.versions.electron`, whether
`node:sqlite` loads and opens a file read-only (a small file it makes in a fresh folder of the system's temp space and
deletes after), and what the server needs of it as the probe finds them: `typeof` a statement's `setReturnArrays` and
`columns` (`"function"` from Node 22.16), and whether the `readOnly` option holds (a write on that connection is
refused). Errors come back by their codes only, never their messages, which can name a path. It needs no package, so
it runs as a bundle with `mcp/probe/manifest.json` alone.

Claude Desktop runs a bundle (.mcpb) on the Node it brings; a server in `claude_desktop_config.json` with `"command":
"node"` runs on yours. The question is about the first, so pack the probe as a bundle, a zip of its two files:

- Mac: in Terminal, `cd` to the repo's `mcp/probe` folder, then `zip storiiboard-probe.mcpb manifest.json probe.mjs`.
- Windows: in PowerShell, in `mcp\probe`, `Compress-Archive manifest.json, probe.mjs storiiboard-probe.zip`, then
  rename the zip to `storiiboard-probe.mcpb`.

Open the `.mcpb` (or drag it onto Settings → Extensions), install it, and in a chat ask Claude to run `node_check`.
Note the `node`, `electron`, `sqlite`, `set_return_arrays`, `columns` and `read_only_option` it says, on the Mac and
on Windows; then remove the extension. Leave the `.mcpb` out of the repo (`.gitignore` has `*.mcpb`). The manifest's format is the one Claude Desktop's bundles used on Nov 21; if Claude Desktop
refuses it, say what it says.

For a quick look with your own Node instead (not the question, but it shows the probe works):

```json
{
  "mcpServers": {
    "storiiboard-probe": { "command": "node", "args": ["/Users/robin/Code/storiiboard/mcp/probe/probe.mjs"] }
  }
}
```
