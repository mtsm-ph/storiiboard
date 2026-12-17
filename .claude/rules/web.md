---
paths:
  - "web/**"
---
# Web companion

## Web companion
- Read-only views: call sheets, compressed storyboard (images only, no video, no tools), latest bird's-eye plans.
- Interactive: comments, suggestions, availability (whole dates only, no hours).
- Main navigation includes Calendar, Notifications and Trash.
  - Cast and crew see only their own days and updates.
  - Team members with Trash access see the full Trash. A restore from the web is a suggestion for the desktop.
- The desktop app publishes a review copy: compressed, read-only, in the project's theme. The web never edits the .sbd.
- Team members with reviewer access can suggest deleting a shot or scene; it shows grayed out until decided.
- Suggestions and comments come back to the desktop as a change file the producer downloads and imports.
- Access by per-person invite link (magic link). The one exception is an optional view-only link per project: off by
  default; storyboard and bird's-eye plans only; never call sheets or contact details; no suggestions or comments; it
  expires with the review copy.
- Contact details are visible only to people on that call sheet.
- Supabase row-level security on every table, with tests for each policy.
- Company workspaces: roles owner, approver (CEO, marketing), creator, crew, editor, cast, client.
- Published review copies expire 30 days after the last shoot day by default.

