import { parseFdx } from '../script/fdx';
import { parseFountain } from '../script/fountain';
import { numberScriptScenes } from '../script/importNumbers';
import { pdfItemsOfText, screenplayPdfScenes } from '../script/pdfLayout';
import type { ScriptScene } from '../script/script';
import type { ScriptFormat } from './keptScript';
import { characterName, sceneCharacters } from './person';
import type { SbdRecord } from './record';
import { sceneFields, type ShotSize } from './storyboard';

// Suggest coverage (7.8, Phase 7 decision 11): a plain rule, no AI. For a scene it proposes a master, a medium, a single
// per speaking character (at most four) and one insert, in that order, each with its characters and shot size; the
// words each frame's action carries are in coverageTemplates.ts, so Kevin can reword them in one place. Pure: no page,
// no storage. The proposal becomes suggestions (src/core/ops/coverageSuggestions.ts) that a person applies one by one.
//
// Who speaks: the characters with a dialogue cue in the scene's part of the kept script (7.7a), read by the import's own
// parser (Fountain, Final Draft, or a PDF's kept text by the import's layout reader), in the order they first speak;
// the scene's part is the one the import's numbering finds as this scene (matchScriptScene). With no kept script, no scene of it matching this one, or no cue in that scene that names one of the scene's
// characters, the scene's characters in their stored order count as speaking: an import stores them in the order they
// first speak, so for an imported scene that is the same order, and a scene typed by hand has no other.

type Records = Readonly<Record<string, SbdRecord>>;

export const COVERAGE_KINDS = ['master', 'medium', 'single', 'insert'] as const;
export type CoverageKind = (typeof COVERAGE_KINDS)[number];

/** Each kind's shot size: a master wide, a medium, a single in medium close-up, an insert. */
export const COVERAGE_SIZE: Readonly<Record<CoverageKind, ShotSize>> = { master: 'WS', medium: 'MS', single: 'MCU', insert: 'INSERT' };

/** Most singles one scene's coverage proposes. */
export const MAX_SINGLES = 4;

export interface CoverageFrame {
  kind: CoverageKind;
  size: ShotSize;
  /** The characters in the frame (ids of live `character` records), in the rule's order. */
  characterIds: string[];
}

export interface Coverage {
  frames: CoverageFrame[];
  /** Where "speaking" came from: the kept script's cues, or the scene's characters in their stored order. */
  speakers: 'script' | 'stored';
}

/** The kept script's text and format, as the project keeps it (7.7a). */
export interface KeptScriptText {
  text: string;
  format: ScriptFormat | null;
}

/** A kept script's scenes by its format's parser, each with its speaking characters in the order they first speak. */
export function scriptScenesOf(script: KeptScriptText): ScriptScene[] {
  if (script.format === 'fdx') return /<FinalDraft\b/.test(script.text) ? parseFdx(script.text).scenes : [];
  if (script.format === 'pdf') return screenplayPdfScenes(pdfItemsOfText(script.text)).script.scenes;
  return parseFountain(script.text).scenes;
}

const tidy = (text: string): string => text.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * The kept script's scene that is this one, by the import's own rule (src/core/script/importNumbers.ts): the script
 * scene an import of it would number as this scene and find on the board as this scene (`same`). A script scene that
 * prints another number, or that the import would number otherwise, isn't this one, whatever its heading. `records`
 * is the board the import would read: the scene's project's scenes; left out, the scene alone. Null when none is.
 */
export function matchScriptScene(scene: SbdRecord, scenes: readonly ScriptScene[], records: Records = { [scene.id]: scene }): ScriptScene | null {
  const number = sceneFields(scene.props).number.toUpperCase();
  if (number === '' || scene.parentId === null) return null;
  const numbered = numberScriptScenes(records, scene.parentId, scenes);
  const at = numbered.findIndex((s) => s.status === 'same' && s.number === number);
  return at === -1 ? null : (scenes[at] ?? null);
}

/**
 * What Suggest coverage proposes for a scene, in order: a master (WS, every character), a medium (MS, the speaking
 * characters, or every character when none speak), a single per speaking character (MCU, at most four, in the order
 * they first speak) and one insert. Characters are the scene's live ones (one in the Trash or gone is left out). Null
 * for a record that isn't a live scene.
 */
export function coverageFor(records: Records, sceneId: string, script: KeptScriptText | null): Coverage | null {
  const scene = Object.hasOwn(records, sceneId) ? records[sceneId] : undefined;
  if (scene?.type !== 'scene' || scene.trashedAt !== null) return null;
  // Each once: a hand-edited or merged file can list one twice in `character_ids`.
  const characters = [...new Map(sceneCharacters(records, scene).map((c) => [c.id, c])).values()];
  const everyone = characters.map((c) => c.id);
  const byName = new Map<string, string>();
  for (const character of characters) {
    const name = tidy(characterName(character));
    if (name !== '' && !byName.has(name)) byName.set(name, character.id);
  }
  const matched = script ? matchScriptScene(scene, scriptScenesOf(script), records) : null;
  const cued = matched ? [...new Set(matched.characters.flatMap((name) => byName.get(tidy(name)) ?? []))] : [];
  // With no cue found, everyone counts as speaking (the comment above), so the medium has everyone either way.
  const speakers = cued.length > 0 ? cued : everyone;
  const frame = (kind: CoverageKind, characterIds: string[]): CoverageFrame => ({ kind, size: COVERAGE_SIZE[kind], characterIds });
  return {
    frames: [
      frame('master', everyone),
      frame('medium', speakers),
      ...speakers.slice(0, MAX_SINGLES).map((id) => frame('single', [id])),
      frame('insert', []),
    ],
    speakers: cued.length > 0 ? 'script' : 'stored',
  };
}
