import { t, tn } from '../../../core/i18n';
import { dayDateFull } from '../../../core/model/callsheet';
import type { SbdRecord } from '../../../core/model/record';
import { dayLocations, dayScenes } from '../../../core/model/schedule';
import { dayFrames, dayTotals, durationLabel, setupMinutes, type ShootDay } from '../../../core/model/shootDay';
import { sceneFields, sceneLabel } from '../../../core/model/storyboard';
import { headingOf } from '../../storyboard/ScenesView';
import { el, join, jump, text, type Markup } from './markup';
import { CLASS } from './style';

// The schedule on the web page (Export as a web page): each of the page's days as the Shoot days tile and the Calendar
// show it, from the page's own records: "Day 2", its date, crew call and wrap, its scenes and locations, and the totals
// the tile works out (frames still to shoot, setups, the estimate at the project's minutes per setup); a link to its
// call sheet when that section is in. Nothing on who confirmed.

type Records = Readonly<Record<string, SbdRecord>>;

export interface ScheduleInput {
  records: Records;
  projectId: string;
  days: readonly ShootDay[];
  /** Each day's call sheet's id on the page, by the day's place among the page's days; null when that section isn't in. */
  sheetIds: readonly string[] | null;
}

const label = (words: string): Markup => el('span', { class: CLASS.label }, words);

function dayMarkup(input: ScheduleInput, day: ShootDay, index: number): Markup {
  const { records, projectId } = input;
  const frames = dayFrames(records, projectId, day.record.id);
  const totals = dayTotals(records, frames, setupMinutes(records[projectId]?.props));
  const scenes = dayScenes(records, projectId, day.record.id);
  const locations = dayLocations(records, projectId, day.record.id);
  const sheetId = input.sheetIds?.[index];
  return el(
    'div',
    { class: CLASS.day },
    el('h3', {}, el('span', { class: CLASS.mono }, t('shootDay.label', { number: day.number })), ' ', dayDateFull(day.fields.date) || t('trash.undatedDay')),
    el(
      'div',
      { class: CLASS.times },
      el('span', {}, label(t('callSheet.crewCall')), ' ', el('span', { class: `${CLASS.mono} ${CLASS.stamp}` }, day.fields.callTime || '—')),
      el('span', {}, label(t('days.wrap')), ' ', el('span', { class: `${CLASS.mono} ${CLASS.stamp}` }, day.fields.wrapTime || '—')),
    ),
    scenes.length === 0
      ? null
      : join(
          label(t('calendar.scenes')),
          el(
            'ul',
            {},
            ...scenes.map((scene) => {
              const fields = sceneFields(scene.props);
              return el('li', { class: CLASS.row }, el('span', { class: CLASS.mono }, sceneLabel(fields.number)), headingOf(fields));
            }),
          ),
        ),
    locations.length === 0
      ? null
      : join(label(t('calendar.locations')), el('ul', {}, ...locations.map((location) => el('li', {}, location.name || t('trash.unnamedLocation'))))),
    el(
      'p',
      { class: `${CLASS.totals} ${CLASS.mono}` },
      el('span', {}, tn('days.frames', totals.frames)),
      el('span', {}, tn('days.setups', totals.setups)),
      el('span', {}, t('days.estimate', { duration: durationLabel(totals.minutes) })),
    ),
    sheetId === undefined ? null : el('p', {}, jump(sheetId, text(t('callSheet.pdf.header')))),
  );
}

/** The schedule: each of the page's days, in their order. */
export function scheduleMarkup(input: ScheduleInput): Markup {
  return join(...input.days.map((day, index) => dayMarkup(input, day, index)));
}
