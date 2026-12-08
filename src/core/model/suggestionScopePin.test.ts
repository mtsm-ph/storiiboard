import { describe, expect, it } from 'vitest';
import type { JsonValue, SbdRecord } from './record';
import { ASSISTANT_SCOPE, SCRIPT_REVISION_SCOPE, type FieldContext, type ScopeRow, type ValueProblem } from './suggestionScope';

// The assistant's row and the script revision's, pinned field by field (D.3a, Kevin, Dec 8: the one table gains the
// departments' rows, and these two reach exactly what they reached on v2 before it). Each field's words, stored bound
// and flags, and its answer to every sample value (its shape, whether it takes the field off, and its full check in each
// context of a small project), one letter a value: '.' takes it, else the problem's letter (CODE). Written from v2 as it
// was; a change to either row is a change to this test, made only by a brief that names it.

const at = '2026-11-21T10:00:00.000Z';
const rec = (id: string, type: SbdRecord['type'], props: SbdRecord['props'], parentId: string | null = 'p', trashedAt: string | null = null): SbdRecord => ({
  id,
  type,
  parentId,
  sortKey: 'a',
  props,
  trashedAt,
  trashedBy: trashedAt === null ? null : 'Robin',
  createdAt: at,
  updatedAt: at,
});

const lens = rec('lens', 'gear_item', { name: 'Zoom', kind: 'lens', focal_min_mm: 24, focal_max_mm: 70 });
const frame = rec('frame', 'shot', { number: '1A', lens_id: 'lens', gear_ids: 'not a list', size: 'CU' }, 'scene');
const sheet = rec('sheet', 'callsheet', { department_calls: 'late', person_times: { robin: 'early' } }, 'day');
const scene = rec('scene', 'scene', { number: '12', name: 'Kitchen', breakdown_props: 'odd', character_ids: ['char'] });
const day = rec('day', 'shoot_day', { date: '2026-12-01', people_ids: ['robin'], gear_ids: ['gear'] });
const records: Record<string, SbdRecord> = {
  p: rec('p', 'project', { title: 'Pin' }, null),
  lens,
  frame,
  sheet,
  scene,
  day,
  old: rec('old', 'scene', { number: '13A' }, 'p', at),
  robin: rec('robin', 'person', { name: 'Robin Vale' }),
  stranger: rec('stranger', 'person', { name: 'Sam Reed' }),
  gear: rec('gear', 'gear_item', { name: 'Sticks' }),
  loc: rec('loc', 'location', { name: 'Diner' }),
  char: rec('char', 'character', { name: 'Ana' }),
};

/** The project the checks read: one with every kind of value a check looks up, and stored values it must not write over. */
const CONTEXTS: readonly FieldContext[] = [
  { records: {}, record: null },
  { records, record: frame },
  { records, record: sheet, day },
  { records, record: scene },
  { records, record: day },
];

/** The values every field is run over: each field's edges, other fields' values, and shapes no field takes. */
const SAMPLES: readonly JsonValue[] = [
  null,
  '',
  ' ',
  'x',
  'x'.repeat(200),
  'x'.repeat(201),
  'x'.repeat(10_000),
  'x'.repeat(10_001),
  'two\nlines',
  'CU',
  'INT',
  'DAY',
  'need',
  'sticks',
  '06:30',
  '25:00',
  '12',
  '13a',
  '14B',
  'loc',
  'char',
  'day',
  'gear',
  '__proto__',
  85,
  0,
  -1,
  1.5,
  4,
  2000,
  2001,
  8 * 999 + 1,
  true,
  false,
  [],
  ['gear'],
  ['gear', 'gear'],
  ['char'],
  ['lens', 'gear'],
  [1],
  ['a line'],
  ['two\nlines'],
  Array.from({ length: 201 }, (_, i) => `line ${String(i)}`),
  Array.from({ length: 501 }, (_, i) => `g${String(i)}`),
  {},
  { sound: '06:30' },
  { sound: 'late' },
  { nobody: '06:30' },
  { robin: null },
  { robin: { call: '06:00' } },
  { robin: { lunch: '12:00' } },
  { robin: {} },
  { stranger: { call: '06:00' } },
  { wardrobe: { working: true } },
];

const CODE: Readonly<Record<ValueProblem, string>> = {
  type: 'T',
  too_long: 'L',
  range: 'R',
  choice: 'C',
  not_found: 'N',
  too_many: 'M',
  repeated: 'P',
  empty: 'E',
  unreadable: 'U',
  lens_range: 'G',
  not_on_day: 'D',
  loop: 'O',
  taken: 'K',
  not_own: 'W',
};
const code = (problem: ValueProblem | null): string => (problem === null ? '.' : CODE[problem]);

/** A row as data: each type's words, kinds and parents, and each field's words, bounds and answer to every sample. */
function fingerprint(row: ScopeRow): unknown {
  return {
    id: row.id,
    label: row.label,
    types: Object.fromEntries(
      Object.entries(row.types).map(([type, entry]) => [
        type,
        {
          label: entry.label,
          kinds: [...entry.kinds],
          parents: [...entry.parents],
          fields: Object.fromEntries(
            Object.entries(entry.fields).map(([name, field]) => [
              name,
              {
                label: field.label,
                stored: field.stored,
                ...(field.listOf === undefined ? {} : { listOf: field.listOf }),
                ...(field.byKey === undefined ? {} : { byKey: field.byKey }),
                ...(field.createOnly === undefined ? {} : { createOnly: field.createOnly }),
                shape: SAMPLES.map((value) => code(field.shape(value))).join(''),
                takesOff: SAMPLES.map((value) => (field.takesOff(value) ? '1' : '0')).join(''),
                check: CONTEXTS.map((context) => SAMPLES.map((value) => code(field.check(value, context))).join('')),
              },
            ]),
          ),
        },
      ]),
    ),
  };
}

const ASSISTANT_PIN = {
  id: 'assistant',
  label: 'suggestionScope.assistant',
  types: {
    shot: {
      label: 'suggestionScope.type.shot',
      kinds: ['trash', 'update', 'create', 'reorder'],
      parents: ['scene'],
      fields: {
        title: {
          label: 'history.field.title',
          stored: { kind: 'text', max: 1000 },
          shape: '.....LLL................TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
          takesOff: '110000000000000000000000000000000000000000000000000000',
          check: [
            '.....LLL................TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            '.....LLL................TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            '.....LLL................TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            '.....LLL................TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            '.....LLL................TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
          ],
        },
        size: {
          label: 'history.field.size',
          stored: { kind: 'short' },
          shape: 'ECCCCCCCC.CCCCCCCCCCCCCCCCCCCCCCTTTTTTTTTTTTTTTTTTTTTT',
          takesOff: '100000000000000000000000000000000000000000000000000000',
          check: [
            'ECCCCCCCC.CCCCCCCCCCCCCCCCCCCCCCTTTTTTTTTTTTTTTTTTTTTT',
            'ECCCCCCCC.CCCCCCCCCCCCCCCCCCCCCCTTTTTTTTTTTTTTTTTTTTTT',
            'ECCCCCCCC.CCCCCCCCCCCCCCCCCCCCCCTTTTTTTTTTTTTTTTTTTTTT',
            'ECCCCCCCC.CCCCCCCCCCCCCCCCCCCCCCTTTTTTTTTTTTTTTTTTTTTT',
            'ECCCCCCCC.CCCCCCCCCCCCCCCCCCCCCCTTTTTTTTTTTTTTTTTTTTTT',
          ],
        },
        lens_mm: {
          label: 'history.field.lensMm',
          stored: { kind: 'short' },
          shape: '.TTTTTTTTTTTTTTTTTTTTTTT.RR...RRTTTTTTTTTTTTTTTTTTTTTT',
          takesOff: '100000000000000000000000000000000000000000000000000000',
          check: [
            '.TTTTTTTTTTTTTTTTTTTTTTT.RR...RRTTTTTTTTTTTTTTTTTTTTTT',
            'GTTTTTTTTTTTTTTTTTTTTTTTGRRGGGRRTTTTTTTTTTTTTTTTTTTTTT',
            '.TTTTTTTTTTTTTTTTTTTTTTT.RR...RRTTTTTTTTTTTTTTTTTTTTTT',
            '.TTTTTTTTTTTTTTTTTTTTTTT.RR...RRTTTTTTTTTTTTTTTTTTTTTT',
            '.TTTTTTTTTTTTTTTTTTTTTTT.RR...RRTTTTTTTTTTTTTTTTTTTTTT',
          ],
        },
        t_stop: {
          label: 'history.field.tStop',
          stored: { kind: 'short' },
          shape: '.CCCCCCCCCCCCCCCCCCCCCCCCCCC.CCCTTTTTTTTTTTTTTTTTTTTTT',
          takesOff: '100000000000000000000000000000000000000000000000000000',
          check: [
            '.CCCCCCCCCCCCCCCCCCCCCCCCCCC.CCCTTTTTTTTTTTTTTTTTTTTTT',
            '.CCCCCCCCCCCCCCCCCCCCCCCCCCC.CCCTTTTTTTTTTTTTTTTTTTTTT',
            '.CCCCCCCCCCCCCCCCCCCCCCCCCCC.CCCTTTTTTTTTTTTTTTTTTTTTT',
            '.CCCCCCCCCCCCCCCCCCCCCCCCCCC.CCCTTTTTTTTTTTTTTTTTTTTTT',
            '.CCCCCCCCCCCCCCCCCCCCCCCCCCC.CCCTTTTTTTTTTTTTTTTTTTTTT',
          ],
        },
        support: {
          label: 'history.field.support',
          stored: { kind: 'short' },
          shape: '.CCCCCCCCCCCC.CCCCCCCCCCCCCCCCCCTTTTTTTTTTTTTTTTTTTTTT',
          takesOff: '100000000000000000000000000000000000000000000000000000',
          check: [
            '.CCCCCCCCCCCC.CCCCCCCCCCCCCCCCCCTTTTTTTTTTTTTTTTTTTTTT',
            '.CCCCCCCCCCCC.CCCCCCCCCCCCCCCCCCTTTTTTTTTTTTTTTTTTTTTT',
            '.CCCCCCCCCCCC.CCCCCCCCCCCCCCCCCCTTTTTTTTTTTTTTTTTTTTTT',
            '.CCCCCCCCCCCC.CCCCCCCCCCCCCCCCCCTTTTTTTTTTTTTTTTTTTTTT',
            '.CCCCCCCCCCCC.CCCCCCCCCCCCCCCCCCTTTTTTTTTTTTTTTTTTTTTT',
          ],
        },
        height: {
          label: 'history.field.height',
          stored: { kind: 'short' },
          shape: '.CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCTTTTTTTTTTTTTTTTTTTTTT',
          takesOff: '100000000000000000000000000000000000000000000000000000',
          check: [
            '.CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCTTTTTTTTTTTTTTTTTTTTTT',
            '.CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCTTTTTTTTTTTTTTTTTTTTTT',
            '.CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCTTTTTTTTTTTTTTTTTTTTTT',
            '.CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCTTTTTTTTTTTTTTTTTTTTTT',
            '.CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCTTTTTTTTTTTTTTTTTTTTTT',
          ],
        },
        move: {
          label: 'history.field.move',
          stored: { kind: 'short' },
          shape: '.CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCTTTTTTTTTTTTTTTTTTTTTT',
          takesOff: '100000000000000000000000000000000000000000000000000000',
          check: [
            '.CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCTTTTTTTTTTTTTTTTTTTTTT',
            '.CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCTTTTTTTTTTTTTTTTTTTTTT',
            '.CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCTTTTTTTTTTTTTTTTTTTTTT',
            '.CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCTTTTTTTTTTTTTTTTTTTTTT',
            '.CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCTTTTTTTTTTTTTTTTTTTTTT',
          ],
        },
        status: {
          label: 'history.field.status',
          stored: { kind: 'short' },
          shape: 'ECCCCCCCCCCC.CCCCCCCCCCCCCCCCCCCTTTTTTTTTTTTTTTTTTTTTT',
          takesOff: '100000000000000000000000000000000000000000000000000000',
          check: [
            'ECCCCCCCCCCC.CCCCCCCCCCCCCCCCCCCTTTTTTTTTTTTTTTTTTTTTT',
            'ECCCCCCCCCCC.CCCCCCCCCCCCCCCCCCCTTTTTTTTTTTTTTTTTTTTTT',
            'ECCCCCCCCCCC.CCCCCCCCCCCCCCCCCCCTTTTTTTTTTTTTTTTTTTTTT',
            'ECCCCCCCCCCC.CCCCCCCCCCCCCCCCCCCTTTTTTTTTTTTTTTTTTTTTT',
            'ECCCCCCCCCCC.CCCCCCCCCCCCCCCCCCCTTTTTTTTTTTTTTTTTTTTTT',
          ],
        },
        action: {
          label: 'history.field.action',
          stored: { kind: 'text', max: 10000 },
          shape: 'E......L................TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
          takesOff: '100000000000000000000000000000000000000000000000000000',
          check: [
            'E......L................TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            'E......L................TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            'E......L................TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            'E......L................TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            'E......L................TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
          ],
        },
        dialogue: {
          label: 'history.field.dialogue',
          stored: { kind: 'text', max: 10000 },
          shape: 'E......L................TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
          takesOff: '100000000000000000000000000000000000000000000000000000',
          check: [
            'E......L................TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            'E......L................TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            'E......L................TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            'E......L................TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            'E......L................TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
          ],
        },
        location_id: {
          label: 'history.field.locationId',
          stored: { kind: 'text', max: 100 },
          shape: '....NNNN................TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
          takesOff: '100000000000000000000000000000000000000000000000000000',
          check: [
            '.NNNNNNNNNNNNNNNNNNNNNNNTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            '.NNNNNNNNNNNNNNNNNN.NNNNTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            '.NNNNNNNNNNNNNNNNNN.NNNNTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            '.NNNNNNNNNNNNNNNNNN.NNNNTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            '.NNNNNNNNNNNNNNNNNN.NNNNTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
          ],
        },
        shoot_day_id: {
          label: 'history.field.shootDay',
          stored: { kind: 'text', max: 100 },
          shape: '....NNNN................TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
          takesOff: '100000000000000000000000000000000000000000000000000000',
          check: [
            '.NNNNNNNNNNNNNNNNNNNNNNNTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            '.NNNNNNNNNNNNNNNNNNNN.NNTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            '.NNNNNNNNNNNNNNNNNNNN.NNTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            '.NNNNNNNNNNNNNNNNNNNN.NNTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            '.NNNNNNNNNNNNNNNNNNNN.NNTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
          ],
        },
        gear_ids: {
          label: 'history.field.gearIds',
          stored: { kind: 'ids', most: 2000 },
          listOf: 'gear_item',
          shape: '.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT..P..T...MTTTTTTTTTT',
          takesOff: '100000000000000000000000000000000010000000000000000000',
          check: [
            '.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT.NPNNTNNNMTTTTTTTTTT',
            'UUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUU',
            '.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT..PN.TNNNMTTTTTTTTTT',
            '.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT..PN.TNNNMTTTTTTTTTT',
            '.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT..PN.TNNNMTTTTTTTTTT',
          ],
        },
      },
    },
    scene: {
      label: 'suggestionScope.type.scene',
      kinds: ['trash', 'update', 'create'],
      parents: ['project'],
      fields: {
        name: {
          label: 'history.field.name',
          stored: { kind: 'text', max: 1000 },
          shape: 'E....LLL................TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
          takesOff: '100000000000000000000000000000000000000000000000000000',
          check: [
            'E....LLL................TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            'E....LLL................TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            'E....LLL................TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            'E....LLL................TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            'E....LLL................TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
          ],
        },
        int_ext: {
          label: 'history.field.intExt',
          stored: { kind: 'short' },
          shape: 'ECCCCCCCCC.CCCCCCCCCCCCCCCCCCCCCTTTTTTTTTTTTTTTTTTTTTT',
          takesOff: '100000000000000000000000000000000000000000000000000000',
          check: [
            'ECCCCCCCCC.CCCCCCCCCCCCCCCCCCCCCTTTTTTTTTTTTTTTTTTTTTT',
            'ECCCCCCCCC.CCCCCCCCCCCCCCCCCCCCCTTTTTTTTTTTTTTTTTTTTTT',
            'ECCCCCCCCC.CCCCCCCCCCCCCCCCCCCCCTTTTTTTTTTTTTTTTTTTTTT',
            'ECCCCCCCCC.CCCCCCCCCCCCCCCCCCCCCTTTTTTTTTTTTTTTTTTTTTT',
            'ECCCCCCCCC.CCCCCCCCCCCCCCCCCCCCCTTTTTTTTTTTTTTTTTTTTTT',
          ],
        },
        day_night: {
          label: 'history.field.dayNight',
          stored: { kind: 'short' },
          shape: '.CCCCCCCCCC.CCCCCCCCCCCCCCCCCCCCTTTTTTTTTTTTTTTTTTTTTT',
          takesOff: '100000000000000000000000000000000000000000000000000000',
          check: [
            '.CCCCCCCCCC.CCCCCCCCCCCCCCCCCCCCTTTTTTTTTTTTTTTTTTTTTT',
            '.CCCCCCCCCC.CCCCCCCCCCCCCCCCCCCCTTTTTTTTTTTTTTTTTTTTTT',
            '.CCCCCCCCCC.CCCCCCCCCCCCCCCCCCCCTTTTTTTTTTTTTTTTTTTTTT',
            '.CCCCCCCCCC.CCCCCCCCCCCCCCCCCCCCTTTTTTTTTTTTTTTTTTTTTT',
            '.CCCCCCCCCC.CCCCCCCCCCCCCCCCCCCCTTTTTTTTTTTTTTTTTTTTTT',
          ],
        },
        location_id: {
          label: 'history.field.locationId',
          stored: { kind: 'text', max: 100 },
          shape: 'E...NNNN................TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
          takesOff: '100000000000000000000000000000000000000000000000000000',
          check: [
            'ENNNNNNNNNNNNNNNNNNNNNNNTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            'ENNNNNNNNNNNNNNNNNN.NNNNTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            'ENNNNNNNNNNNNNNNNNN.NNNNTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            'ENNNNNNNNNNNNNNNNNN.NNNNTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            'ENNNNNNNNNNNNNNNNNN.NNNNTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
          ],
        },
        page_eighths: {
          label: 'history.field.pageEighths',
          stored: { kind: 'short' },
          shape: '.TTTTTTTTTTTTTTTTTTTTTTT.RRR...RTTTTTTTTTTTTTTTTTTTTTT',
          takesOff: '100000000000000000000000000000000000000000000000000000',
          check: [
            '.TTTTTTTTTTTTTTTTTTTTTTT.RRR...RTTTTTTTTTTTTTTTTTTTTTT',
            '.TTTTTTTTTTTTTTTTTTTTTTT.RRR...RTTTTTTTTTTTTTTTTTTTTTT',
            '.TTTTTTTTTTTTTTTTTTTTTTT.RRR...RTTTTTTTTTTTTTTTTTTTTTT',
            '.TTTTTTTTTTTTTTTTTTTTTTT.RRR...RTTTTTTTTTTTTTTTTTTTTTT',
            '.TTTTTTTTTTTTTTTTTTTTTTT.RRR...RTTTTTTTTTTTTTTTTTTTTTT',
          ],
        },
        breakdown_props: {
          label: 'history.field.breakdownProps',
          stored: { kind: 'lines', most: 200, max: 200 },
          shape: '.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT.....T.TMMTTTTTTTTTT',
          takesOff: '100000000000000000000000000000000010000000000000000000',
          check: [
            '.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT.....T.TMMTTTTTTTTTT',
            '.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT.....T.TMMTTTTTTTTTT',
            '.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT.....T.TMMTTTTTTTTTT',
            'UUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUU',
            '.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT.....T.TMMTTTTTTTTTT',
          ],
        },
        breakdown_wardrobe: {
          label: 'history.field.breakdownWardrobe',
          stored: { kind: 'lines', most: 200, max: 200 },
          shape: '.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT.....T.TMMTTTTTTTTTT',
          takesOff: '100000000000000000000000000000000010000000000000000000',
          check: [
            '.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT.....T.TMMTTTTTTTTTT',
            '.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT.....T.TMMTTTTTTTTTT',
            '.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT.....T.TMMTTTTTTTTTT',
            '.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT.....T.TMMTTTTTTTTTT',
            '.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT.....T.TMMTTTTTTTTTT',
          ],
        },
        breakdown_vehicles: {
          label: 'history.field.breakdownVehicles',
          stored: { kind: 'lines', most: 200, max: 200 },
          shape: '.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT.....T.TMMTTTTTTTTTT',
          takesOff: '100000000000000000000000000000000010000000000000000000',
          check: [
            '.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT.....T.TMMTTTTTTTTTT',
            '.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT.....T.TMMTTTTTTTTTT',
            '.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT.....T.TMMTTTTTTTTTT',
            '.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT.....T.TMMTTTTTTTTTT',
            '.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT.....T.TMMTTTTTTTTTT',
          ],
        },
        breakdown_stunts: {
          label: 'history.field.breakdownStunts',
          stored: { kind: 'lines', most: 200, max: 200 },
          shape: '.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT.....T.TMMTTTTTTTTTT',
          takesOff: '100000000000000000000000000000000010000000000000000000',
          check: [
            '.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT.....T.TMMTTTTTTTTTT',
            '.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT.....T.TMMTTTTTTTTTT',
            '.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT.....T.TMMTTTTTTTTTT',
            '.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT.....T.TMMTTTTTTTTTT',
            '.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT.....T.TMMTTTTTTTTTT',
          ],
        },
        breakdown_vfx: {
          label: 'history.field.breakdownVfx',
          stored: { kind: 'lines', most: 200, max: 200 },
          shape: '.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT.....T.TMMTTTTTTTTTT',
          takesOff: '100000000000000000000000000000000010000000000000000000',
          check: [
            '.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT.....T.TMMTTTTTTTTTT',
            '.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT.....T.TMMTTTTTTTTTT',
            '.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT.....T.TMMTTTTTTTTTT',
            '.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT.....T.TMMTTTTTTTTTT',
            '.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT.....T.TMMTTTTTTTTTT',
          ],
        },
      },
    },
    note: {
      label: 'suggestionScope.type.note',
      kinds: ['trash', 'update', 'create', 'reorder'],
      parents: ['scene'],
      fields: {
        text: {
          label: 'history.field.text',
          stored: { kind: 'text', max: 10000 },
          shape: 'E......L................TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
          takesOff: '100000000000000000000000000000000000000000000000000000',
          check: [
            'E......L................TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            'E......L................TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            'E......L................TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            'E......L................TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            'E......L................TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
          ],
        },
      },
    },
    shoot_day: {
      label: 'suggestionScope.type.shootDay',
      kinds: ['update'],
      parents: [],
      fields: {
        gear_ids: {
          label: 'history.field.gearIds',
          stored: { kind: 'ids', most: 2000 },
          listOf: 'gear_item',
          shape: '.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT..P..T...MTTTTTTTTTT',
          takesOff: '100000000000000000000000000000000010000000000000000000',
          check: [
            '.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT.NPNNTNNNMTTTTTTTTTT',
            'UUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUU',
            '.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT..PN.TNNNMTTTTTTTTTT',
            '.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT..PN.TNNNMTTTTTTTTTT',
            '.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT..PN.TNNNMTTTTTTTTTT',
          ],
        },
        call_time: {
          label: 'history.field.callTime',
          stored: { kind: 'short' },
          shape: '..TTTTTTTTTTTT.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
          takesOff: '110000000000000000000000000000000000000000000000000000',
          check: [
            '..TTTTTTTTTTTT.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            '..TTTTTTTTTTTT.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            '..TTTTTTTTTTTT.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            '..TTTTTTTTTTTT.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            '..TTTTTTTTTTTT.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
          ],
        },
        wrap_time: {
          label: 'history.field.wrapTime',
          stored: { kind: 'short' },
          shape: '..TTTTTTTTTTTT.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
          takesOff: '110000000000000000000000000000000000000000000000000000',
          check: [
            '..TTTTTTTTTTTT.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            '..TTTTTTTTTTTT.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            '..TTTTTTTTTTTT.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            '..TTTTTTTTTTTT.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            '..TTTTTTTTTTTT.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
          ],
        },
      },
    },
    callsheet: {
      label: 'suggestionScope.type.callsheet',
      kinds: ['update'],
      parents: [],
      fields: {
        notes: {
          label: 'history.field.callsheetNotes',
          stored: { kind: 'text', max: 10000 },
          shape: '.......L................TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
          takesOff: '110000000000000000000000000000000000000000000000000000',
          check: [
            '.......L................TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            '.......L................TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            '.......L................TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            '.......L................TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            '.......L................TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
          ],
        },
        safety_notes: {
          label: 'history.field.callsheetSafety',
          stored: { kind: 'text', max: 10000 },
          shape: '.......L................TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
          takesOff: '110000000000000000000000000000000000000000000000000000',
          check: [
            '.......L................TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            '.......L................TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            '.......L................TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            '.......L................TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            '.......L................TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
          ],
        },
        department_calls: {
          label: 'history.field.departmentCalls',
          stored: { kind: 'by_key' },
          byKey: true,
          shape: 'TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT..TNNNNNNT',
          takesOff: '000000000000000000000000000000000000000000000000000000',
          check: [
            'TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT..TNNNNNNT',
            'TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT..TNNNNNNT',
            'UUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUU',
            'TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT..TNNNNNNT',
            'TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT..TNNNNNNT',
          ],
        },
        person_times: {
          label: 'history.field.personTimes',
          stored: { kind: 'by_key' },
          byKey: true,
          shape: 'TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT.TTT..TT.T',
          takesOff: '000000000000000000000000000000000000000000000000000000',
          check: [
            'TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT.NNNNNNNNN',
            'TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT.NNN..TT.N',
            'TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT.NNNUUUUDN',
            'TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT.NNN..TT.N',
            'TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT.NNN..TT.N',
          ],
        },
      },
    },
  },
};

const REVISION_PIN = {
  id: 'script_revision',
  label: 'suggestionScope.scriptRevision',
  types: {
    ...ASSISTANT_PIN.types,
    scene: {
      ...ASSISTANT_PIN.types.scene,
      fields: {
        ...ASSISTANT_PIN.types.scene.fields,
        character_ids: {
          label: 'history.field.characters',
          stored: { kind: 'ids', most: 2000 },
          listOf: 'character',
          shape: '.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT..P..T...MTTTTTTTTTT',
          takesOff: '100000000000000000000000000000000010000000000000000000',
          check: [
            '.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT.NPNNTNNNMTTTTTTTTTT',
            '.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT.NP.NTNNNMTTTTTTTTTT',
            '.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT.NP.NTNNNMTTTTTTTTTT',
            '.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT.NP.NTNNNMTTTTTTTTTT',
            '.TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT.NP.NTNNNMTTTTTTTTTT',
          ],
        },
        number: {
          label: 'history.field.number',
          stored: { kind: 'short' },
          createOnly: true,
          shape: 'ECCCCCCCCCCCCCCC.C.CCCCCTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
          takesOff: '000000000000000000000000000000000000000000000000000000',
          check: [
            'ECCCCCCCCCCCCCCC.C.CCCCCTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            'ECCCCCCCCCCCCCCCKC.CCCCCTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            'ECCCCCCCCCCCCCCCKC.CCCCCTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            'ECCCCCCCCCCCCCCCKC.CCCCCTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            'ECCCCCCCCCCCCCCCKC.CCCCCTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
          ],
        },
      },
    },
    character: {
      label: 'suggestionScope.type.character',
      kinds: ['create'],
      parents: ['project'],
      fields: {
        name: {
          label: 'history.field.name',
          stored: { kind: 'text', max: 1000 },
          shape: 'EEE..LLLT...............TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
          takesOff: '000000000000000000000000000000000000000000000000000000',
          check: [
            'EEE..LLLT...............TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            'EEE..LLLT...............TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            'EEE..LLLT...............TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            'EEE..LLLT...............TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            'EEE..LLLT...............TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
          ],
        },
      },
    },
    location: {
      label: 'suggestionScope.type.location',
      kinds: ['create'],
      parents: ['project'],
      fields: {
        name: {
          label: 'history.field.name',
          stored: { kind: 'text', max: 1000 },
          shape: 'EEE..LLLT...............TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
          takesOff: '000000000000000000000000000000000000000000000000000000',
          check: [
            'EEE..LLLT...............TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            'EEE..LLLT...............TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            'EEE..LLLT...............TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            'EEE..LLLT...............TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
            'EEE..LLLT...............TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
          ],
        },
      },
    },
  },
};

describe('the assistant’s row and the script revision’s, field by field (D.3a)', () => {
  it('reaches exactly what it reached on v2: the assistant’s', () => {
    expect(fingerprint(ASSISTANT_SCOPE)).toEqual(ASSISTANT_PIN);
    // Key order too: the words list types and fields in the row's order.
    expect(JSON.stringify(fingerprint(ASSISTANT_SCOPE))).toBe(JSON.stringify(ASSISTANT_PIN));
  });

  it('reaches exactly what it reached on v2: the script revision’s', () => {
    expect(fingerprint(SCRIPT_REVISION_SCOPE)).toEqual(REVISION_PIN);
    expect(JSON.stringify(fingerprint(SCRIPT_REVISION_SCOPE))).toBe(JSON.stringify(REVISION_PIN));
  });

  it('runs every field over enough values to tell its rule apart', () => {
    expect(SAMPLES.length).toBeGreaterThanOrEqual(40);
    expect(CONTEXTS.length).toBe(5);
  });
});
