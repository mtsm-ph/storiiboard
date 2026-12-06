import type { SbdRecord } from '../model/record';
import { sceneNumberBetween } from '../model/shotNumbers';
import { isSceneNumber, sceneFields } from '../model/storyboard';
import { compareSceneNumbers } from '../ops/storyboardEdits';
import type { ScriptScene } from './script';

// The number a script import gives each of a script's scenes, and whether the board has that scene already (1.17's
// rule, moved here from src/features/script/importScript.ts in 7.8 so Suggest coverage finds a board scene's part of
// the kept script by the very same rule: src/core/model/coverage.ts). The import's plan (planImport) reads it; nothing
// here writes.

type Records = Readonly<Record<string, SbdRecord>>;

/**
 * What happens to a script's scene:
 * - `new`: imported;
 * - `same`: the board has this scene already (its number, INT/EXT and place), left as it is;
 * - `taken`: the board has a different scene with this number, so it's left out rather than renumbered off the slate;
 * - `trashed`: a scene with this number is in the Trash; restoring it would clash, so this one is left out.
 */
export type PlannedStatus = 'new' | 'same' | 'taken' | 'trashed';

export interface NumberedScene {
  /** The number it gets: the script's own, or for one the script doesn't number, the one the script would give it. */
  number: string;
  status: PlannedStatus;
  /** Its printed number as the slate has it, null for none or one that can't be a number. */
  own: string | null;
  /** Whether its printed number is the one it gets (false for none, one that can't be a number, or one printed twice). */
  kept: boolean;
}

/** A scene as the board would match it: INT/EXT and the place, whatever the case. */
export const sceneKey = (intExt: string | null, name: string): string => `${intExt ?? ''}|${name.trim().replace(/\s+/g, ' ').toLowerCase()}`;

/** The scene's name as the board shows it after INT/EXT: its place, and a time of day the board has no value for. */
export function scriptSceneName(scene: ScriptScene): string {
  const place = scene.location.trim();
  // Stored as the scene's name, so it's the script's own words, never the app's language.
  return scene.otherTime ? `${place} — ${scene.otherTime}` : place;
}

/**
 * A printed number as the slate has it: a space or dash between its digits and letters goes (`1-a` and `4 A` are 1A
 * and 4A), but not between two numbers (`12-14`, scenes combined, isn't 1214). Null for one that can't be a number.
 */
export function slateNumber(printed: string | null): string | null {
  const tidy = (printed ?? '').toUpperCase().trim().replace(/(\d)[\s-]+([A-Z])/g, '$1$2').replace(/([A-Z])[\s-]+(\d)/g, '$1$2');
  return isSceneNumber(tidy) ? tidy : null;
}

/** Each of the script's scenes, in its order: the number an import gives it and what the import does with it. */
export function numberScriptScenes(records: Records, projectId: string, scenes: readonly ScriptScene[]): NumberedScene[] {
  const board = new Map<string, { key: string; trashed: boolean }>();
  for (const record of Object.values(records)) {
    if (record.type !== 'scene' || record.parentId !== projectId) continue;
    const fields = sceneFields(record.props);
    if (fields.number !== '') board.set(fields.number.toUpperCase(), { key: sceneKey(fields.intExt, fields.name), trashed: record.trashedAt !== null });
  }
  // The script's own numbers are kept, exactly; one it prints twice keeps the first.
  const printed = scenes.map((scene) => slateNumber(scene.number));
  const first = new Map<string, number>();
  printed.forEach((number, index) => {
    if (number !== null && !first.has(number)) first.set(number, index);
  });
  const scriptNumbers = [...first.keys()];
  // The board's live scenes by heading, in board number order, leaving out the numbers the script prints itself: what
  // an unnumbered scene can be matched to, so a draft imported again is found wherever its scenes were numbered.
  const byHeading = new Map<string, string[]>();
  for (const [number, scene] of [...board].sort((a, b) => compareSceneNumbers(a[0], b[0]))) {
    if (scene.trashed || first.has(number)) continue;
    byHeading.set(scene.key, [...(byHeading.get(scene.key) ?? []), number]);
  }
  const claim = (key: string, number: string) => {
    byHeading.set(key, (byHeading.get(key) ?? []).filter((n) => n !== number));
  };

  const planned: NumberedScene[] = [];
  scenes.forEach((scene, index) => {
    const own = printed[index] ?? null;
    const key = sceneKey(scene.intExt, scriptSceneName(scene));
    let number: string;
    let status: PlannedStatus;
    const kept = own !== null && first.get(own) === index;
    if (kept) {
      // A printed number is the slate's: kept, and never moved to make room.
      number = own;
      const there = board.get(number);
      status = !there ? 'new' : there.trashed ? 'trashed' : there.key === key ? 'same' : 'taken';
    } else {
      // Numbered as the script would be: after the scene before it and before the next number it prints (1, then 1A
      // before a printed 2), so importing the same draft again finds its scenes on the board.
      const before = planned.at(-1)?.number ?? null;
      const after = printed.slice(index + 1).find((n): n is string => n !== null && first.has(n)) ?? null;
      const scriptTaken = [...scriptNumbers, ...planned.map((p) => p.number)];
      number = sceneNumberBetween(before, after, scriptTaken);
      const there = board.get(number);
      const match = byHeading.get(key)?.[0];
      if (there && !there.trashed && there.key === key) {
        status = 'same';
        claim(key, number);
      } else if (match !== undefined) {
        // On the board already under another number (an import numbered round hand-made scenes): that one.
        number = match;
        status = 'same';
        claim(key, match);
      } else {
        // No slate number to keep: a number the board has for another scene (or in the Trash) is passed over.
        if (there) number = sceneNumberBetween(before, after, [...scriptTaken, ...board.keys()]);
        status = 'new';
      }
    }
    planned.push({ number, status, own, kept });
  });
  return planned;
}
