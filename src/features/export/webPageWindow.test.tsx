import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { setLocale } from '../../core/i18n';
import type { SbdRecord } from '../../core/model/record';
import { exportTitle } from './names';
import { useWebPageOptions, WebPageOptions, type WebPageInitial } from './WebPageOptions';
import { fixtureRecord, harborLights, IDS } from './webPage/webPageFixture';

// The web page's part of the Export window, rendered as the window shows it: each section's switch, the day,
// "Leave out every phone and email" with each exception named, contacts kept, the dialogue switch shown, hidden and
// starting on for a Sensitive script, nothing chosen, and no shoot day.

const p = IDS.project;
type Records = Readonly<Record<string, SbdRecord>>;

function Window({ records, initial }: { records: Records; initial: WebPageInitial }) {
  const state = useWebPageOptions(records, p, true, exportTitle(records[p]?.props, 'harbor-lights'), initial);
  return <WebPageOptions state={state} disabled={false} />;
}

const render = (records: Records, initial: WebPageInitial = {}) =>
  renderToStaticMarkup(<Window records={records} initial={{ sections: ['schedule', 'callSheets', 'storyboard', 'plans'], leaveOutContacts: true, ...initial }} />);

/** The list's line for a key, or null. */
const line = (html: string, key: string): string | null => new RegExp(`<li data-web-page-line="${key}">([^<]*)</li>`).exec(html)?.[1] ?? null;
/** Whether the switch labelled `label` is on, or null when there is none. */
const switchOn = (html: string, label: string): boolean | null => {
  const at = html.indexOf(`>${label}</span>`);
  if (at < 0) return null;
  return /^[^]*?aria-checked="(true|false)"/.exec(html.slice(at))?.[1] === 'true';
};

/** Harbor Lights with the pier's hospital phone, country and a typed phone in the first sheet's notes, as chosen. */
function project({ hospital, emergency, typed }: { hospital: boolean; emergency: boolean; typed: boolean }): Record<string, SbdRecord> {
  const records = harborLights();
  const pier = records[IDS.pier] as SbdRecord;
  const props = { ...pier.props };
  if (!hospital) delete props.hospital_phone;
  if (!emergency) delete props.country_code;
  records[IDS.pier] = { ...pier, props };
  if (typed) {
    const sheet = records.cs1 as SbdRecord;
    records.cs1 = { ...sheet, props: { ...sheet.props, notes: 'Gate code: call 555-0177.' } };
  }
  return records;
}

afterEach(() => {
  setLocale('en');
});

describe('the web page in the Export window', () => {
  it('shows the four sections in the page’s order, each off as chosen, and leaves its line out of the list', () => {
    const all = render(harborLights());
    const order = ['Schedule', 'Call sheets', 'Storyboard', 'Plans'].map((label) => all.indexOf(`>${label}</span>`));
    expect(order.every((at, i) => at > 0 && (i === 0 || at > (order[i - 1] ?? 0)))).toBe(true);
    for (const [label, key, rest] of [
      ['Schedule', 'schedule', ['callSheets', 'storyboard', 'plans']],
      ['Call sheets', 'callSheets', ['schedule', 'storyboard', 'plans']],
      ['Storyboard', 'storyboard', ['schedule', 'callSheets', 'plans']],
      ['Plans', 'plans', ['schedule', 'callSheets', 'storyboard']],
    ] as const) {
      const html = render(harborLights(), { sections: rest });
      expect(switchOn(html, label), label).toBe(false);
      expect(line(html, key), label).toBeNull();
      for (const other of rest) expect(line(html, other), other).not.toBeNull();
    }
    expect(line(all, 'readable')).toBe('Anyone who has this file can read everything in it.');
  });

  it('offers every day, then each live day by the app’s label, and counts one day picked', () => {
    const every = render(harborLights());
    expect(every).toContain('<option value="" selected="">Every day</option>');
    expect(every).toContain('Day 2 · Tue, Dec 15</option>');
    const one = render(harborLights(), { dayId: IDS.day2 });
    expect(one).toMatch(/<option value="d2" selected="">Day 2 · Tue, Dec 15<\/option>/);
    expect(line(one, 'schedule')).toBe('1 shoot day');
    // A day no longer there reads as every day.
    expect(line(render(harborLights(), { dayId: 'gone' }), 'schedule')).toBe('3 shoot days');
  });

  it('says what is left out of the contacts, naming each exception', () => {
    const say = (what: { hospital: boolean; emergency: boolean; typed: boolean }) => line(render(project(what)), 'contacts');
    expect(say({ hospital: false, emergency: false, typed: false })).toBe('No phone numbers or emails');
    expect(say({ hospital: true, emergency: false, typed: false })).toBe('No phone numbers or emails, except the nearest hospital’s (1 location)');
    expect(say({ hospital: false, emergency: true, typed: false })).toBe('No phone numbers or emails, except the emergency numbers');
    expect(say({ hospital: false, emergency: false, typed: true })).toBe('No phone numbers or emails, except as typed in 1 text: 2026-12-14');
    expect(say({ hospital: true, emergency: true, typed: true })).toBe(
      'No phone numbers or emails, except the nearest hospital’s (1 location), the emergency numbers and as typed in 1 text: 2026-12-14',
    );
    expect(switchOn(render(harborLights()), 'Leave out every phone and email')).toBe(true);
  });

  it('says what goes of the contacts when they are kept', () => {
    const html = render(project({ hospital: true, emergency: true, typed: true }), { leaveOutContacts: false });
    expect(switchOn(html, 'Leave out every phone and email')).toBe(false);
    expect(line(html, 'contacts')).toBe('The phones and emails of 2 people, by the call sheets’ rule');
    expect(line(html, 'locationContacts')).toBe('The contact of 1 location on these days');
    expect(line(html, 'typedContacts')).toBe('Phone numbers or emails as typed in 1 text: 2026-12-14');
  });

  it('shows "Leave out dialogue and action" only with frames that have some, on for a Sensitive script', () => {
    const shown = render(harborLights());
    expect(switchOn(shown, 'Leave out dialogue and action')).toBe(false);
    expect(shown).toContain('aria-describedby="web-page-text"');
    expect(line(shown, 'noText')).toBeNull();
    expect(switchOn(render(harborLights(), { sections: ['schedule', 'plans'] }), 'Leave out dialogue and action')).toBeNull();
    // Day 1 with 1A's action and dialogue taken out: no frame shown has any.
    const plain = harborLights();
    const f1 = plain.f1 as SbdRecord;
    plain.f1 = { ...f1, props: { ...f1.props, action: '', dialogue: '' } };
    expect(switchOn(render(plain, { dayId: IDS.day1 }), 'Leave out dialogue and action')).toBeNull();

    const sensitive = harborLights([fixtureRecord('script2', 'media', p, { kind: 'script', source_name: 'Harbor Lights.fountain', sharing: 'sensitive', sharing_departments: ['direction'] })]);
    delete sensitive.script;
    const on = render(sensitive);
    expect(switchOn(on, 'Leave out dialogue and action')).toBe(true);
    expect(on).toContain('On because the script is marked Sensitive.');
    expect(on).toContain('aria-describedby="web-page-text web-page-script"');
    expect(line(on, 'noText')).toBe('No dialogue or action');
    const off = render(sensitive, { leaveOutText: false });
    expect(switchOn(off, 'Leave out dialogue and action')).toBe(false);
    expect(off).toContain('The script is marked Sensitive. With this off, the frames’ dialogue and action go in this page.');
  });

  it('says there is nothing to put in the page with nothing chosen', () => {
    const html = render(harborLights(), { sections: [] });
    expect(html).toContain('role="alert"');
    expect(html).toContain('Nothing to put in the page. Pick another section or day.');
    expect(render(harborLights())).not.toContain('role="alert"');
  });

  it('offers no day with no shoot day', () => {
    const days = new Set<string>([IDS.day1, IDS.day2, IDS.day3]);
    const records = Object.fromEntries(Object.entries(harborLights()).filter(([id]) => !days.has(id)));
    const html = render(records);
    expect(html).not.toContain('Every day');
    expect(html).not.toContain('<select');
    expect(line(html, 'schedule')).toBe('0 shoot days');
  });

  it('reads in Spanish', () => {
    setLocale('es');
    const html = render(harborLights());
    expect(html).toContain('Secciones');
    expect(html).toContain('Todos los días');
    expect(html).toContain('Dejar fuera todos los teléfonos y correos');
    expect(line(html, 'readable')).toBe('Cualquiera que tenga este archivo puede leer todo lo que contiene.');
  });
});
