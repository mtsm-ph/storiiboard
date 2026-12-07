import { contactDetailsAllowed, contactGuard, isUuid, openedContactValues, rootProjectId, TAKEN_OUT, withoutStoredContacts, type ContactGuard } from '../../src/core/model/assistantView';
import type { Records } from './project';

// The server's last check before an answer leaves (7.5): every contact-shaped value the project holds (assistantView.ts's
// `contactGuard`: stored phones by their last 7 digits, emails, whole addresses, coordinates to 4 places; both sides
// normalised), looked for in the answer's typed text and replaced with "[contact left out]", as the free-text rule
// does. The tools never pick a contact prop, by the view; this catches one typed again in a frame's action, a note or a
// title in a form the free-text rule can't recognise.
//
// Round 3: it never refuses an answer (a refused answer is worse than useless on a shoot, and the stored props are
// already left out), and it never reads a key or a number.
//
// Round 4: what it skips, by the key a string sits under.
// - Slate and scene numbers (`number`, `scene`): skipped.
// - Names the view gives (`name`, `label`, `company`, `cast`, `characters`, `plays`, `file_name`): stored phones and
//   emails are still looked for; only addresses and coordinates are skipped (a place named as its address begins).
// - Ids (`id`, `*_id`, `*_ids`): skipped only when the value is a canonical UUID.
// - None of it inside a listed suggestion, but for its `id`, `status`, times and `number` (round 4 of the assistant props: its
//   note, its author, its target, its kind and source, its data, its flags' words all come from or name what a change
//   file wrote, which anyone could have written): all of it gets the full guard, whatever the contact switch.
// Past the depth limit a value is replaced, never returned unchecked.
//
// Round 5: with the switch on, a string under a key where a tool puts the values the switch opens (OPENED_KEYS) that is
// exactly one of those values as stored passes unchecked, even when a left-out field holds the same number written
// another way: the tool gave it on purpose. Typed text holding it is still checked.

/** Keys whose strings are slate or scene numbers. */
const NUMBERS = new Set(['number', 'scene']);
/** Keys whose strings are names the view gives. */
const NAMES = new Set(['name', 'label', 'company', 'cast', 'characters', 'plays', 'file_name']);
/** How deep an answer is read; anything deeper is replaced whole. */
const DEPTH = 32;
/**
 * A listed suggestion's fields that the project itself writes, never a change file: every other field is untrusted.
 * `number` is the app's own field: list_suggestions never writes a suggestion-level `number`, so one there is never a
 * change file's (and a slate number keeps its NUMBERS skip).
 */
const SUGGESTION_OWN = new Set(['id', 'status', 'suggested_at', 'decided_at', 'trashed_at', 'number']);
/**
 * The keys the tools put the values the contact switch opens under (tools.ts names them to `out`): a person's `phone`
 * and `email`, and a location's or the summary's `contact_details`, all of it.
 */
const OPENED_KEYS = new Set(['contact_details', 'phone', 'email']);

interface At {
  /** The key the value sits under (an array's items read as their array's key). */
  key: string | null;
  /** Inside what a change file wrote: no key is skipped. */
  untrusted: boolean;
  /** Inside a list of suggestions. */
  inSuggestions: boolean;
  /** Under one of OPENED_KEYS. */
  opened?: boolean;
}

/**
 * The guards an answer is checked with (round 3). `full` holds every stored contact value; `given` is the same with the
 * project's contact switch off, and with it on only the values the switch leaves out, less those an opened prop holds
 * exactly (contactGuard's `opened`). What a change file wrote is always checked with `full`: a suggestion never touches
 * contact details, switch or no switch.
 */
interface Guards {
  full: ContactGuard;
  given: ContactGuard;
  /** The values the switch opens, exactly as stored (round 5); empty with it off. */
  openedValues: ReadonlySet<string>;
}

/** A string with the guard's values replaced, as the key it sits under says. */
function checked(guards: Guards, value: string, at: At): string {
  const { key } = at;
  if (at.untrusted) return withoutStoredContacts(guards.full, value);
  if (at.opened === true && guards.openedValues.has(value)) return value;
  const guard = guards.given;
  if (key === null) return withoutStoredContacts(guard, value);
  if (NUMBERS.has(key)) return value;
  if (key === 'id' || /_ids?$/.test(key)) return isUuid(value) ? value : withoutStoredContacts(guard, value);
  if (NAMES.has(key)) return withoutStoredContacts(guard, value, { name: true });
  return withoutStoredContacts(guard, value);
}

/** A value with the guard's values replaced in its strings. */
function guarded(guard: Guards, value: unknown, at: At, depth: number): unknown {
  if (depth > DEPTH) return TAKEN_OUT;
  if (typeof value === 'string') return checked(guard, value, at);
  if (typeof value !== 'object' || value === null) return value;
  if (Array.isArray(value)) return value.map((inner) => guarded(guard, inner, at, depth + 1));
  return Object.fromEntries(
    Object.entries(value).map(([key, inner]) => {
      // A suggestion's own field (the list's item): untrusted unless the project wrote it.
      const fromFile = at.inSuggestions && at.key === 'suggestions' && !SUGGESTION_OWN.has(key);
      const next: At = {
        key,
        untrusted: at.untrusted || fromFile,
        inSuggestions: at.inSuggestions || key === 'suggestions',
        opened: at.opened === true || OPENED_KEYS.has(key),
      };
      return [key, guarded(guard, inner, next, depth + 1)];
    }),
  );
}

/**
 * One typed text as the guard checks a string under a `text` key (7.7 round 3): read_script runs it on the whole script
 * before it cuts a part, so the check is this one, never a copy of it.
 */
export function guardText(records: Records, text: string): string {
  const full = contactGuard(records);
  return checked({ full, given: full, openedValues: new Set() }, text, { key: 'text', untrusted: false, inSuggestions: false });
}

/**
 * The answer as it leaves: the project's stored contact values replaced wherever they were typed again. `guardedWhole`
 * names top-level keys whose strings the tool has already put through this same check on a whole text before cutting a
 * part from it (read_script's `text`, 7.7 round 2): they are left as they are, since checking only the part could
 * redact differently by where the cut fell.
 */
export function guardedAnswer(records: Records, answer: unknown, guardedWhole: readonly string[] = [], projectId?: string): unknown {
  // The project lets the assistant read its contact details (Kevin, Dec 6; decision 14): the values the switch gives
  // aren't forbidden in an answer then, but those it leaves out (a person's notes and own fields, a location's and a
  // frame's own fields, a photo's and a sun path's place) still are, wherever they were typed again. Round 4: the view
  // scrubs typed text in both states, and this backs it up; an opened value is let through only where it matches
  // exactly, and only the opened project's client and company are opened. read_script checks its own text (guardText)
  // with every stored value, as before.
  const opened = projectId ?? rootProjectId(records);
  const full = contactGuard(records);
  const on = contactDetailsAllowed(records, opened);
  const guard: Guards = {
    full,
    given: on ? contactGuard(records, { opened: true, projectId: opened }) : full,
    openedValues: on ? openedContactValues(records, opened) : new Set(),
  };
  const root: At = { key: null, untrusted: false, inSuggestions: false };
  if (guardedWhole.length === 0 || typeof answer !== 'object' || answer === null || Array.isArray(answer)) return guarded(guard, answer, root, 0);
  return Object.fromEntries(
    Object.entries(answer).map(([key, inner]) =>
      guardedWhole.includes(key) && typeof inner === 'string' ? [key, inner] : [key, guarded(guard, inner, { key, untrusted: false, inSuggestions: key === 'suggestions', opened: OPENED_KEYS.has(key) }, 1)],
    ),
  );
}
