import { afterEach, describe, expect, it } from 'vitest';
import { setLocale } from '../i18n';
import { colourWords, HUE_WORDS, imagePrompt, LIGHTNESS_WORDS, MAX_LOOK, NEUTRAL_WORDS, projectLook } from './imagePrompt';
import type { Props, RecordType, SbdRecord } from './record';

// Copy image prompt (7.9, Phase 7 decision 12): one English paragraph from the frame's data, in a fixed order, each
// part only when known, then the project's look line. Made-up people and places only.

const at = '2026-12-06T10:00:00.000Z';
const rec = (id: string, type: RecordType, parentId: string | null, props: Props, trashedAt: string | null = null): SbdRecord => ({
  id,
  type,
  parentId,
  sortKey: 'V',
  props,
  trashedAt,
  trashedBy: trashedAt === null ? null : 'local',
  createdAt: at,
  updatedAt: at,
});

/** A project with one scene and one frame, each given the props a test needs. */
function board(shot: Props = {}, scene: Props = {}, project: Props = {}, more: SbdRecord[] = []): Record<string, SbdRecord> {
  const records = [
    rec('p', 'project', null, project),
    rec('sc1', 'scene', 'p', { number: '1', ...scene }),
    rec('f1', 'shot', 'sc1', { number: '1A', ...shot }),
    ...more,
  ];
  return Object.fromEntries(records.map((r) => [r.id, r]));
}

const prompt = (records: Record<string, SbdRecord>) => imagePrompt(records, 'p', 'f1');

afterEach(() => {
  setLocale('en');
});

describe('the image prompt', () => {
  it('reads every part in the fixed order, then the look line', () => {
    const records = board(
      { size: 'EWS', lens_mm: 50, lens_id: 'lens', move: 'push in', action: '  Mara wipes the counter.\n\nJoel   waits by the door. ', location_id: 'loc2' },
      { int_ext: 'INT', day_night: 'NIGHT', location_id: 'loc1', character_ids: ['c1', 'c2'], palette: { size: 8, colors: [{ hex: '#D9A441' }, { hex: '#1F4E5A', locked: true }] } },
      { aspect_ratio: '2.39:1', look: 'Kodak Vision3 500T, soft halation; avoid lens flares.' },
      [
        rec('lens', 'gear_item', 'p', { name: 'Cooke S4', kind: 'lens', focal_min_mm: 50, focal_max_mm: 50 }),
        rec('loc1', 'location', 'p', { name: 'Harbour Diner', address: '12 Pier Road', contact_phone: '555-0101' }),
        rec('loc2', 'location', 'p', { name: 'Diner back room' }),
        rec('c1', 'character', 'p', { name: 'MARA' }),
        rec('c2', 'character', 'p', { name: 'JOEL' }),
      ],
    );
    expect(prompt(records)).toBe(
      'Extreme wide shot. 50 mm lens. Camera move: push in. Interior, night. Location: Diner back room. Characters: MARA, JOEL. ' +
        'Action: Mara wipes the counter. Joel waits by the door. Palette: amber #D9A441, deep teal #1F4E5A. 2.39:1 frame. ' +
        'Look: Kodak Vision3 500T, soft halation; avoid lens flares.',
    );
    // Never a contact detail or a file name: the location's address and phone stay out.
    expect(prompt(records)).not.toMatch(/Pier|555/);
  });

  it('is English whatever the app’s language', () => {
    const records = board({ size: 'CU' }, { int_ext: 'EXT', day_night: 'DAY' });
    const english = prompt(records);
    setLocale('es');
    expect(prompt(records)).toBe(english);
    expect(english).toBe('Close-up. Exterior, day. 16:9 frame.');
  });

  it('says each shot size in words', () => {
    const words = { EWS: 'Extreme wide shot', WS: 'Wide shot', MS: 'Medium shot', MCU: 'Medium close-up', CU: 'Close-up', ECU: 'Extreme close-up', INSERT: 'Insert shot' };
    for (const [size, said] of Object.entries(words)) expect(prompt(board({ size }))).toBe(`${said}. 16:9 frame.`);
  });

  it('takes the lens from the picked lens, else the focal length typed, and says when it squeezes', () => {
    const prime = rec('prime', 'gear_item', 'p', { name: 'Prime', kind: 'lens', focal_min_mm: 35, focal_max_mm: 35 });
    const zoom = rec('zoom', 'gear_item', 'p', { name: 'Zoom', kind: 'lens', focal_min_mm: 24, focal_max_mm: 70 });
    const anamorphic = rec('ana', 'gear_item', 'p', { name: 'Ana', kind: 'lens', focal_min_mm: 40, focal_max_mm: 40, squeeze: 2 });
    // A prime's own focal length, whatever the frame says.
    expect(prompt(board({ lens_id: 'prime', lens_mm: 85 }, {}, {}, [prime]))).toBe('35 mm lens. 16:9 frame.');
    // A zoom: the focal length used on the frame.
    expect(prompt(board({ lens_id: 'zoom', lens_mm: 28 }, {}, {}, [zoom]))).toBe('28 mm lens. 16:9 frame.');
    expect(prompt(board({ lens_id: 'ana' }, {}, {}, [anamorphic]))).toBe('40 mm anamorphic lens. 16:9 frame.');
    // No lens picked, or one in the Trash: the focal length typed.
    expect(prompt(board({ lens_mm: 24.5 }))).toBe('24.5 mm lens. 16:9 frame.');
    expect(prompt(board({ lens_id: 'prime', lens_mm: 85 }, {}, {}, [{ ...prime, trashedAt: at }]))).toBe('85 mm lens. 16:9 frame.');
    // A zoom with no focal length on the frame: nothing known.
    expect(prompt(board({ lens_id: 'zoom' }, {}, {}, [zoom]))).toBe('16:9 frame.');
  });

  it('reads the scene’s location when the frame has none of its own, and leaves out one in the Trash', () => {
    const loc = rec('loc1', 'location', 'p', { name: 'Harbour Diner' });
    expect(prompt(board({}, { location_id: 'loc1' }, {}, [loc]))).toBe('Location: Harbour Diner. 16:9 frame.');
    expect(prompt(board({}, { location_id: 'loc1' }, {}, [{ ...loc, trashedAt: at }]))).toBe('16:9 frame.');
  });

  it('gives INT/EXT and the time of day apart or together', () => {
    expect(prompt(board({}, { int_ext: 'INT/EXT' }))).toBe('Interior and exterior. 16:9 frame.');
    expect(prompt(board({}, { day_night: 'MAGIC HOUR' }))).toBe('Magic hour. 16:9 frame.');
    expect(prompt(board({}, { int_ext: 'EXT', day_night: 'DUSK' }))).toBe('Exterior, dusk. 16:9 frame.');
  });

  it('leaves out characters in the Trash or unnamed, and an empty palette', () => {
    const records = board({}, { character_ids: ['c1', 'c2', 'c3'], palette: { size: 8, colors: [] } }, {}, [
      rec('c1', 'character', 'p', { name: 'Mara' }),
      rec('c2', 'character', 'p', { name: 'Joel' }, at),
      rec('c3', 'character', 'p', { name: '  ' }),
    ]);
    expect(prompt(records)).toBe('Characters: Mara. 16:9 frame.');
  });

  it('keeps an action’s own end, and adds a full stop where it has none', () => {
    expect(prompt(board({ action: 'Mara looks up!' }))).toBe('Action: Mara looks up! 16:9 frame.');
    expect(prompt(board({ action: 'Mara looks up' }))).toBe('Action: Mara looks up. 16:9 frame.');
  });

  it('leaves out a phone number or an email typed into the action, the move or the location’s name (round 2)', () => {
    const loc = rec('loc1', 'location', 'p', { name: 'Harbour Diner, ask Robin on +1 555 0123' });
    const said = prompt(
      board({ action: 'Mara dials +1 555 0123, then writes to robin@example.com.', move: 'push in, call 555-0199 first', location_id: 'loc1' }, {}, {}, [loc]),
    );
    expect(said).not.toMatch(/555|robin@|example\.com/);
    // Round 3: dropped, never "[contact left out]", with the spaces and punctuation round it tidy.
    expect(said).not.toMatch(/contact left out|\[|\s{2}|\s[.,]/);
    expect(said).toBe('Camera move: push in, call first. Location: Harbour Diner, ask Robin on. Action: Mara dials, then writes to. 16:9 frame.');
    // Ordinary words are as typed.
    const plain = 'Mara wipes the counter at 6, turns to the 2 regulars.';
    expect(prompt(board({ action: plain, move: 'dolly left' }))).toBe(`Camera move: dolly left. Action: ${plain} 16:9 frame.`);
  });

  it('reads a full stop with no space after it by the shared rule, as recorded here (round 3)', () => {
    // What comes out, recorded: the shared rule is the assistant's too, and this records it. Since #296 (Kevin, Dec 7)
    // its one exception keeps "looks at camera.Then" as typed rather than reading it as an address spelled with " at ".
    expect(prompt(board({ action: 'Mara looks at camera.Then turns' }))).toBe('Action: Mara looks at camera.Then turns. 16:9 frame.');
    // A phone before such a full stop goes alone; the text round it stays as typed.
    expect(prompt(board({ action: 'Mara calls 555-0123.Then turns' }))).toBe('Action: Mara calls.Then turns. 16:9 frame.');
  });

  it('drops an email spelled with " at " in quotes, as the shared rule now does (Kevin, Dec 7)', () => {
    const said = prompt(board({ action: "Mara writes to 'robin at gmail.com' and leaves" }));
    expect(said).not.toMatch(/robin|gmail/);
    // The quotes stay where the email was: the prompt drops the placeholder, never the text round it.
    expect(said).toBe("Action: Mara writes to '' and leaves. 16:9 frame.");
  });

  it('with nothing known is the frame shape alone, which a project always has', () => {
    expect(prompt(board())).toBe('16:9 frame.');
    expect(prompt(board({}, {}, { aspect_ratio: '9:16' }))).toBe('9:16 frame.');
    // Spaces alone are nothing.
    expect(prompt(board({ action: '   ', move: ' ' }, {}, { look: '  \n ' }))).toBe('16:9 frame.');
  });

  it('is empty for a frame that isn’t a live frame of this project', () => {
    expect(imagePrompt(board(), 'p', 'nope')).toBe('');
    expect(imagePrompt(board(), 'other', 'f1')).toBe('');
    const records = board();
    expect(imagePrompt({ ...records, f1: { ...(records.f1 as SbdRecord), trashedAt: at } }, 'p', 'f1')).toBe('');
  });
});

describe('the look line', () => {
  it('is trimmed, cut to 1,000 characters, and none when it isn’t text', () => {
    expect(projectLook({ look: '  Kodak 250D.  ' })).toBe('Kodak 250D.');
    expect(projectLook({ look: 'é'.repeat(MAX_LOOK + 20) })).toBe('é'.repeat(MAX_LOOK));
    expect(projectLook({ look: 42 })).toBe('');
    expect(projectLook(undefined)).toBe('');
  });
});

describe('colour words', () => {
  it('name a colour by hue and lightness from a small fixed table', () => {
    expect(HUE_WORDS.map(([, word]) => word)).toEqual(['red', 'orange', 'amber', 'yellow', 'lime', 'green', 'teal', 'blue', 'violet', 'magenta', 'red']);
    expect(NEUTRAL_WORDS.map(([, word]) => word)).toEqual(['black', 'charcoal', 'dark grey', 'grey', 'light grey', 'white']);
    expect(LIGHTNESS_WORDS.map(([, word]) => word)).toEqual(['deep', 'dark', '', 'light', 'pale']);
    expect(colourWords('#D9A441')).toBe('amber');
    expect(colourWords('#1F4E5A')).toBe('deep teal');
    expect(colourWords('#FF0000')).toBe('red');
    expect(colourWords('#2E7D32')).toBe('dark green');
    expect(colourWords('#90CAF9')).toBe('light blue');
    expect(colourWords('#5C3A1E')).toBe('deep brown');
    expect(colourWords('#F8BBD0')).toBe('pale pink');
    expect(colourWords('#6B7A8F')).toBe('muted blue');
    expect(colourWords('#6B6B1A')).toBe('dark olive');
    expect(colourWords('#000000')).toBe('black');
    expect(colourWords('#333333')).toBe('charcoal');
    expect(colourWords('#666666')).toBe('dark grey');
    expect(colourWords('#FFFFFF')).toBe('white');
    expect(colourWords('a35139')).toBe('red');
    expect(colourWords('not a colour')).toBe('');
  });
});
