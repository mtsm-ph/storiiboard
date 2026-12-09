import { boxFields, keyAfterLast, measureFields, openingFields, openingsOf, planItemFields, shownFields } from '../model/plan';
import { cameraMarks } from '../model/planBlocking';
import type { Props, SbdRecord } from '../model/record';
import type { Change } from './ops';

// The plan host's own edits that a department's change from its copy is applied through (D.3b), moved here from
// src/features/birdseye/plan/planItems.ts so the suggestion engine (src/core/model/suggestion.ts) reads the same ones the
// canvas does: the one check every plan write makes (unreadableAfter), and the Trash of plan items (a wall with its doors
// and windows, a camera with its later positions). planItems.ts re-exports both, so the canvas is unchanged.

type Records = Readonly<Record<string, SbdRecord>>;

/** The kinds of plan item an edit writes: each must still read (shownFields) once the edit is written. */
const WRITTEN_KINDS: readonly string[] = ['wall', 'door', 'window', 'icon', 'camera', 'light', 'flag', 'diffusion', 'north', 'sun', 'mark', 'underlay', 'measure'];

/**
 * Whether these changes would leave a wall, door, window, icon or camera unreadable (6.3 review, M5): past the plan's
 * reach or size (PLAN_REACH, PLAN_MAX_SIZE in src/core/model/plan.ts), where the reader keeps it unseen, so it would
 * vanish from the plan. The one check every write path of the plan makes (typed fields, nudges, drags, pastes, runs of
 * walls, placements, and since D.3b a department's change applied): refused, nothing is written.
 */
export function unreadableAfter(records: Records, changes: readonly Change[]): boolean {
  const after = new Map<string, Props>();
  const made: Props[] = [];
  for (const change of changes) {
    if (change.kind === 'create') {
      if (change.record.type !== 'plan_item') continue;
      const props = change.record.props ?? {};
      if (change.record.id === undefined) made.push(props);
      else after.set(change.record.id, props);
    } else if (change.kind === 'update') {
      const before = after.get(change.id) ?? (records[change.id]?.type === 'plan_item' ? records[change.id]?.props : undefined);
      if (before === undefined) continue;
      const gone = new Set(change.unset ?? []);
      after.set(change.id, Object.fromEntries(Object.entries({ ...before, ...change.set }).filter(([name]) => !gone.has(name))));
    }
  }
  return [...after.values(), ...made].some((props) => typeof props.kind === 'string' && WRITTEN_KINDS.includes(props.kind) && shownFields(props) === null);
}

/** A live plan item, or null. */
const livePlanItem = (records: Records, id: string): SbdRecord | null => {
  const record = Object.hasOwn(records, id) ? records[id] : undefined;
  return record?.type === 'plan_item' && record.trashedAt === null ? record : null;
};

/** A live wall. */
const liveWall = (records: Records, id: string): SbdRecord | null => {
  const record = livePlanItem(records, id);
  return record && planItemFields(record.props) ? record : null;
};

/** A live item with a box of its own: a wall, an icon, a camera, a measure… (a door or window takes its place from its wall). */
const liveBoxed = (records: Records, id: string): SbdRecord | null => {
  const record = livePlanItem(records, id);
  return record && (planItemFields(record.props) ?? boxFields(record.props) ?? measureFields(record.props)) ? record : null;
};

/** A live door or window in a live wall. */
const liveOpening = (records: Records, id: string): SbdRecord | null => {
  const record = livePlanItem(records, id);
  const fields = record ? openingFields(record.props) : null;
  return record && fields && liveWall(records, fields.wallId) ? record : null;
};

/**
 * The items to the Trash, in one group: a wall with the doors and windows in it, a camera with its later positions
 * (6.7), so a restore brings them back; an icon on its own.
 */
export function trashPlanItemsChanges(records: Records, ids: readonly string[]): Change[] {
  const going = new Set<string>();
  for (const id of ids) {
    if (!liveBoxed(records, id) && !liveOpening(records, id)) continue;
    going.add(id);
    if (liveWall(records, id)) for (const o of openingsOf(records, id)) going.add(o.record.id);
    if (records[id]?.props.kind === 'camera') for (const mark of cameraMarks(records, id)) going.add(mark.id);
  }
  return [...going].map((id): Change => ({ kind: 'trash', id }));
}

/**
 * A plan item placed in a plan as the Library places one: at the front of the plan's items (keyAfterLast), its props as
 * given; under `id` (a department's change names the id its copy made). The caller checks it with unreadableAfter.
 */
export function placePlanItemChange(records: Records, planId: string, id: string, props: Props): Change {
  return { kind: 'create', record: { id, type: 'plan_item', parentId: planId, sortKey: keyAfterLast(records, planId, 'plan_item'), props } };
}
