import { parseFdx } from '../script/fdx';
import { parseFountain } from '../script/fountain';
import { pdfItemsOfText, screenplayPdfScenes } from '../script/pdfLayout';
import type { ScriptScene } from '../script/script';
import type { ScriptFormat } from './keptScript';
import { characterName, sceneCharacters } from './person';
import type { SbdRecord } from './record';
import { isSceneNumber, sceneFields, type ShotSize } from './storyboard';

// Suggest coverage (7.8, Phase 7 decision 11): a plain rule, no AI. For a scene it proposes a master, a medium, a single
// per speaking character (at most four) and one insert, in that order, each with its characters and shot size; the
// words each frame's action carries are in coverageTemplates.ts, so Kevin can reword them in one place. Pure: no page,
// no storage. The proposal becomes suggestions (src/core/ops/coverageSuggestions.ts) that a person applies one by one.
//
// Who speaks: the characters with a dialogue cue in the scene's part of the kept script (7.7a), read by the import's own
// parser (Fountain, Final Draft, or a PDF's kept text by the import's layout reader), in the order they first speak.
// With no kept script, no scene of it matching this one, or no cue in that scene that names one of the scene's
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

/** A scene as the import matches it: INT/EXT and its name, whatever the case and spacing. */
const sceneKey = (intExt: string | null, name: string): string => `${intExt ?? ''}|${tidy(name)}`;

/** A script scene's name as the import stores it: its place, and a time of day the board has no value for. */
const scriptSceneName = (scene: ScriptScene): string => (scene.otherTime ? `${scene.location.trim()} — ${scene.otherTime}` : scene.location.trim());

/** A printed number as the slate has it (as the import reads one): `1-a` and `4 A` are 1A and 4A; null for none. */
function slateNumber(printed: string | null): string | null {
  const number = (printed ?? '').toUpperCase().trim().replace(/(\d)[\s-]+([A-Z])/g, '$1$2').replace(/([A-Z])[\s-]+(\d)/g, '$1$2');
  return isSceneNumber(number) ? number : null;
}

/**
 * The kept script's scene that is this one: the one printing its number under the same heading (INT/EXT and name), else
 * the only one with that heading. Null when none is, or several are and none prints its number.
 */
export function matchScriptScene(scene: SbdRecord, scenes: readonly ScriptScene[]): ScriptScene | null {
  const fields = sceneFields(scene.props);
  const key = sceneKey(fields.intExt, fields.name);
  const same = scenes.filter((s) => sceneKey(s.intExt, scriptSceneName(s)) === key);
  const number = fields.number.toUpperCase();
  return same.find((s) => number !== '' && slateNumber(s.number) === number) ?? (same.length === 1 ? (same[0] ?? null) : null);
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
  const characters = sceneCharacters(records, scene);
  const everyone = characters.map((c) => c.id);
  const byName = new Map<string, string>();
  for (const character of characters) {
    const name = tidy(characterName(character));
    if (name !== '' && !byName.has(name)) byName.set(name, character.id);
  }
  const matched = script ? matchScriptScene(scene, scriptScenesOf(script)) : null;
  const cued = matched ? [...new Set(matched.characters.flatMap((name) => byName.get(tidy(name)) ?? []))] : [];
  const speakers = cued.length > 0 ? cued : everyone;
  const frame = (kind: CoverageKind, characterIds: string[]): CoverageFrame => ({ kind, size: COVERAGE_SIZE[kind], characterIds });
  return {
    frames: [
      frame('master', everyone),
      frame('medium', speakers.length > 0 ? speakers : everyone),
      ...speakers.slice(0, MAX_SINGLES).map((id) => frame('single', [id])),
      frame('insert', []),
    ],
    speakers: cued.length > 0 ? 'script' : 'stored',
  };
}
