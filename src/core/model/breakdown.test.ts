import { describe, expect, it } from 'vitest';
import { BREAKDOWN_LISTS, BREAKDOWN_PROP, breakdownLines, breakdownListOf, cleanLine, lineWithinRule, MAX_LINE, MAX_LINES, sameLine, sceneBreakdown, withLines } from './breakdown';

// A scene's breakdown lists (7.7, Phase 7 decision 9): five lists of plain lines on the scene, read here. Made-up props
// only ("Harbor Lights").

describe('the breakdown lists on a scene', () => {
  it('are five props, each an array of lines, absent read as empty', () => {
    expect(BREAKDOWN_LISTS).toEqual(['props', 'wardrobe', 'vehicles', 'stunts', 'vfx']);
    expect(BREAKDOWN_LISTS.map((list) => BREAKDOWN_PROP[list])).toEqual(['breakdown_props', 'breakdown_wardrobe', 'breakdown_vehicles', 'breakdown_stunts', 'breakdown_vfx']);
    expect(breakdownListOf('breakdown_vfx')).toBe('vfx');
    expect(breakdownListOf('name')).toBeNull();
    const all = sceneBreakdown({ name: 'Dock', breakdown_props: ['Brass lantern', 'Ticket stub'], breakdown_vfx: ['Sky replacement'] });
    expect(all.props).toEqual({ lines: ['Brass lantern', 'Ticket stub'], writable: true });
    expect(all.vfx).toEqual({ lines: ['Sky replacement'], writable: true });
    expect(all.wardrobe).toEqual({ lines: [], writable: true });
    expect(breakdownLines({ breakdown_props: null }, 'props')).toEqual({ lines: [], writable: true });
  });

  it('show only the text lines of a list, and never write over one that is not a list of text only', () => {
    // 7.7 round 2: a list holding any entry that isn't text is a newer version's, never written over.
    expect(breakdownLines({ breakdown_props: ['Rope', 4, null, 'Oar'] }, 'props')).toEqual({ lines: ['Rope', 'Oar'], writable: false });
    expect(breakdownLines({ breakdown_props: { newer: ['Rope'] } }, 'props')).toEqual({ lines: [], writable: false });
    expect(breakdownLines({ breakdown_props: 'Rope' }, 'props')).toEqual({ lines: [], writable: false });
  });
});

describe('a line', () => {
  it('is kept trimmed, on one line, without control or format characters, at most 200 characters', () => {
    expect(cleanLine('  Brass lantern  ')).toBe('Brass lantern');
    expect(cleanLine('Two\nlines\r\nhere')).toBe('Two lines here');
    expect(cleanLine(`Para${String.fromCharCode(0x2029)}graph`)).toBe('Para graph');
    expect(cleanLine(`Zero${String.fromCharCode(0x200b)}width`)).toBe('Zerowidth');
    expect(cleanLine(`Bell${String.fromCharCode(7)}`)).toBe('Bell');
    expect(cleanLine(`Half ${String.fromCharCode(0xd800)}pair`)).toBe('Half pair');
    expect(cleanLine('   ')).toBe('');
    expect(cleanLine('x'.repeat(250))).toHaveLength(MAX_LINE);
    // A pair is never cut in two at the end.
    const emoji = String.fromCodePoint(0x1f3ac);
    const cut = cleanLine(`${'x'.repeat(199)}${emoji}`);
    expect(cut).toBe('x'.repeat(199));
    expect(lineWithinRule(cut)).toBe(true);
  });

  it('is within the rule only as text of at most 200 characters on one line with no control character or lone surrogate', () => {
    expect(lineWithinRule('Brass lantern')).toBe(true);
    expect(lineWithinRule('x'.repeat(200))).toBe(true);
    expect(lineWithinRule('x'.repeat(201))).toBe(false);
    expect(lineWithinRule('Two\nlines')).toBe(false);
    expect(lineWithinRule(`Line${String.fromCharCode(0x2028)}break`)).toBe(false);
    expect(lineWithinRule('Tab\tin it')).toBe(false);
    expect(lineWithinRule(`Half ${String.fromCharCode(0xdc00)}`)).toBe(false);
    expect(lineWithinRule(`Whole ${String.fromCodePoint(0x1f3ac)}`)).toBe(true);
    expect(lineWithinRule(4)).toBe(false);
  });

  it('keeps the zero-width non-joiner and joiner, and refuses every other format character (round 3)', () => {
    const zwnj = String.fromCharCode(0x200c);
    const zwj = String.fromCharCode(0x200d);
    const persian = `Sign ${String.fromCharCode(0x645, 0x6cc)}${zwnj}${String.fromCharCode(0x62e, 0x648, 0x627, 0x647)}`;
    const family = `Pin ${String.fromCodePoint(0x1f469)}${zwj}${String.fromCodePoint(0x1f692)}`;
    for (const line of [persian, family]) {
      expect(lineWithinRule(line)).toBe(true);
      // cleanLine agrees: a line within the rule comes out as it went in.
      expect(cleanLine(line)).toBe(line);
    }
    for (const code of [0x200b, 0x200e, 0x202e, 0x2066, 0xfeff, 0xad]) {
      const line = `Sky${String.fromCharCode(code)}line`;
      expect(lineWithinRule(line), code.toString(16)).toBe(false);
      expect(cleanLine(line), code.toString(16)).toBe('Skyline');
    }
  });

  it('has no joiner at either end, and is never joiners alone; the same with or without joiners (round 4)', () => {
    const zwnj = String.fromCharCode(0x200c);
    const zwj = String.fromCharCode(0x200d);
    expect(cleanLine(`${zwj} Rope coil ${zwnj}`)).toBe('Rope coil');
    expect(cleanLine(`${zwj}${zwnj} ${zwj}`)).toBe('');
    expect(cleanLine(`Rope${zwj}${String.fromCharCode(0x200b)}`)).toBe('Rope');
    expect(lineWithinRule(`${zwj}Rope`)).toBe(false);
    expect(lineWithinRule(`Rope${zwnj}`)).toBe(false);
    expect(lineWithinRule(`${zwj}${zwnj}`)).toBe(false);
    expect(lineWithinRule('')).toBe(false);
    expect(lineWithinRule(`Ro${zwj}pe`)).toBe(true);
    expect(sameLine('Rope coil', `Rope${zwnj} coil`)).toBe(true);
    expect(withLines(['Rope coil'], [`rope ${zwj}coil`, `${zwj}Oar`, `Oar${zwnj}`, zwj])).toEqual(['Rope coil', 'Oar']);
  });

  it('is the same as another ignoring case and the spaces around it', () => {
    expect(sameLine('Brass Lantern', ' brass lantern ')).toBe(true);
    expect(sameLine('Brass lantern', 'Brass lanterns')).toBe(false);
  });
});

describe('lines added to a list', () => {
  it('go at the end, cleaned, each once (ignoring case), empty ones left out, while the list has room', () => {
    expect(withLines(['Rope'], ['Oar', ' rope ', 'oar', '', 'Net\nfloat'])).toEqual(['Rope', 'Oar', 'Net float']);
    const full = Array.from({ length: MAX_LINES - 1 }, (_, i) => `Line ${String(i)}`);
    expect(withLines(full, ['One more', 'Two more'])).toEqual([...full, 'One more']);
  });
});
