---
paths:
  - "mcp/**"
  - "docs/MCP.md"
  - "src/core/model/assistant*.ts"
  - "src-tauri/src/mcp_http.rs"
  - "src/app/mcpHttp*.ts"
  - "src/app/preferences/AssistantTab.tsx"
  - "src/app/preferences/LocalHttpPanel.tsx"
  - "scripts/mcpBoundary.test.ts"
  - "e2e/assistant*.spec.ts"
---
# MCP server

## MCP server
- Transports: stdio for Claude Desktop and Claude Code; local HTTP bound to 127.0.0.1 with an Origin check and a token.
- Read tools: project summary, scenes, shots, schedule, call sheets, people, gear, locations, plans, suggestions.
- Read tools leave out trashed records unless the call asks for them.
- Write tools only create suggestions. A person approves them in the app.
- The check tool runs src/core/checks and returns findings.
- The script tool (`read_script`) only reads the imported script, a part at a time, with the scene headings it finds;
  breakdown lines are suggested through `suggest_breakdown`.
- Checks:
  - Cast called on a day they marked unavailable.
  - A shot needs gear that is not on that day's list.
  - Golden-hour shot scheduled at midday; exterior on a day with rain forecast.
  - Location missing address, contact or parking note.
  - Department missing from a call sheet that needs it (for example, sound on dialogue scenes).
  - HMU time too short before a cast member's call.
  - Storyboard lens differs from the camera lens in the bird's-eye plan.
- Never send project data anywhere except the client that called the server.
- Built (7.5, 7.6; Nov 21): `mcp/`, a Node program (22.16 or later) with its own package.json, the only place the MCP SDK
  and zod live; the app's build, tests and lint never need it. It opens the project read-only (no lock, no journal, a
  WAL file refused) and writes only one new change file per propose call into `<Project> Suggestions/`. What the
  assistant is given goes through one table (src/core/model/assistantView.ts: every prop of every record type, given
  or left out; stored contact fields and coordinates only when the project's own switch, "Let the assistant read
  contact details", is on: it asks first and names what is sent, Kevin, Dec 7), a free-text scrub, and a last guard
  on typed text. Local HTTP built (7.10, Dec 7; mcp/src/http.ts): off until switched on in Settings → AI assistant,
  this computer's, a token shown once whose SHA-256 alone Rust writes (src-tauri/src/mcp_http.rs), 127.0.0.1 only,
  the switch read again on every request; the app never starts the server. No
  answer, refusal, count, listing or timing may depend on comparing what the assistant sent with a value it can't see.
  docs/MCP.md has the tools and what each returns or writes; Settings → AI assistant lists them from one list.
- `read_script` refuses a script the assistant may not read with "The script isn't shared with this assistant."
  (mcp/src/script.ts, `SCRIPT_NOT_OPEN`; #371).
- Optional in-app chat uses the user's own key (Anthropic, OpenAI, Gemini, OpenRouter) from the OS keychain.

