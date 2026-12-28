import { t } from '../../../core/i18n';
import type { SbdRecord } from '../../../core/model/record';
import { dayFrames } from '../../../core/model/shootDay';
import { SHOT_STATUS_LABELS, type ShotStatus } from '../../../core/model/shotStatus';
import { pageLabel, pictureIsAi, projectStoryboard, sceneFields, sceneLabel, shotFields, specLine, type SceneFields } from '../../../core/model/storyboard';
import { board } from '../../../core/ops/storyboardEdits';
import { headingOf } from '../../storyboard/ScenesView';
import { el, join, lines, picture, type EncodedPicture, type Markup } from './markup';
import { aspectClass, CLASS } from './style';

// The storyboard on the web page (Export as a web page): the board as the storyboard PDF prints it, from the page's own
// records: each scene under its heading and length, its frames three to a row on a wide screen, each with its picture,
// number, the AI mark, its status as a shape and a name, its specs, and its action and dialogue whole (the PDF cuts
// them; a page has room). No notes, no palettes, no department status. Every day: the board, each scene with its
// frames, a scene with none under its heading alone, as the PDF prints one. One day: that day's frames, by scene, in the
// order the day gives them. The pictures come in drawn (pictures.ts); this is pure.

type Records = Readonly<Record<string, SbdRecord>>;

/**
 * A frame's picture as drawn for the page: a JPEG and its size (`pictureMissing` when its picture is missing and its
 * sketch is drawn over the box that says so, as the PDF prints it), the box saying it's missing, or an empty box.
 */
export type FramePicture = { jpeg: Uint8Array | EncodedPicture; width: number; height: number; pictureMissing?: boolean } | 'missing' | 'empty';

/** A scene as the page prints it, with its frames in order. */
export interface PageScene {
  scene: SbdRecord;
  fields: SceneFields;
  shots: SbdRecord[];
}

/** The scenes and frames the storyboard section prints, in order: the board, or one day's frames grouped by scene. */
export function storyboardScenes(records: Records, projectId: string, dayId: string | null): PageScene[] {
  if (dayId === null) return board(records, projectId).map((scene) => ({ scene: scene.record, fields: scene.fields, shots: scene.shots.map((shot) => shot.record) }));
  const scenes: PageScene[] = [];
  for (const { scene, shot } of dayFrames(records, projectId, dayId)) {
    const last = scenes.at(-1);
    if (last?.scene.id === scene.id) last.shots.push(shot);
    else scenes.push({ scene, fields: sceneFields(scene.props), shots: [shot] });
  }
  return scenes;
}

/** The shapes the kit gives shot status, as the board and the PDF show them. */
const STATUS_SHAPE: Readonly<Record<ShotStatus, string>> = { have: '■', need: '□', source: '◩' };

function frameMarkup(records: Records, shot: SbdRecord, drawn: FramePicture | undefined, box: string): Markup {
  const fields = shotFields(shot.props);
  const spec = specLine(fields);
  // A frame with no number and no specs still has a name (an empty label on a role="img" box is refused by axe).
  const named = [fields.number, spec].filter((part) => part !== '').join(', ') || t('trash.unnumberedFrame');
  let shown: Markup | null = null;
  if (drawn !== undefined && drawn !== 'missing' && drawn !== 'empty') {
    // A sketch drawn over a missing picture says so in its alt too, as the drawing does.
    const alt = drawn.pictureMissing === true ? `${named}, ${t('export.pictureMissing')}` : named;
    shown = picture(drawn.jpeg, 'image/jpeg', { alt, width: drawn.width, height: drawn.height, class: `${CLASS.shot} ${box}` });
  }
  // A frame with nothing drawn is an empty ruled box in the project's shape; one whose picture couldn't be drawn says so.
  if (!shown) shown = el('div', { class: `${CLASS.blank} ${box}`, role: 'img', 'aria-label': named }, drawn === 'empty' ? null : t('export.pictureMissing'));
  const status = fields.status;
  return el(
    'figure',
    { class: CLASS.frame },
    shown,
    el(
      'figcaption',
      {},
      el(
        'p',
        { class: CLASS.row },
        fields.number === '' ? null : el('strong', { class: CLASS.mono }, fields.number),
        pictureIsAi(records, shot.props) ? el('span', { class: CLASS.ai, role: 'img', 'aria-label': t('board.aiImage') }, t('board.aiTag')) : null,
        el('span', { class: CLASS.status }, el('span', { 'aria-hidden': 'true' }, `${STATUS_SHAPE[status]} `), el('span', { class: CLASS.muted }, SHOT_STATUS_LABELS[status])),
      ),
      spec === '' ? null : el('p', { class: `${CLASS.mono} ${CLASS.muted}` }, spec),
      fields.action.trim() === '' ? null : el('p', {}, lines(fields.action)),
      fields.dialogue.trim() === '' ? null : el('p', { class: CLASS.muted }, lines(`“${fields.dialogue}”`)),
    ),
  );
}

/**
 * The storyboard section: every scene with its frames (or one day's), each frame's picture from `frames` by shot id.
 * Null when there is nothing to show.
 */
export function storyboardSection(records: Records, projectId: string, dayId: string | null, frames: ReadonlyMap<string, FramePicture>): Markup | null {
  const scenes = storyboardScenes(records, projectId, dayId);
  if (scenes.length === 0) return null;
  const box = aspectClass(projectStoryboard(records[projectId]?.props).aspectRatio);
  return join(
    ...scenes.map(({ fields, shots }) =>
      el(
        'div',
        { class: CLASS.board },
        el(
          'h3',
          {},
          el('span', { class: CLASS.mono }, sceneLabel(fields.number)),
          el('span', {}, headingOf(fields)),
          fields.pageEighths === null ? null : el('span', { class: `${CLASS.mono} ${CLASS.muted}` }, pageLabel(fields.pageEighths)),
        ),
        shots.length === 0 ? null : el('div', { class: CLASS.frames }, ...shots.map((shot) => frameMarkup(records, shot, frames.get(shot.id), box))),
      ),
    ),
  );
}
