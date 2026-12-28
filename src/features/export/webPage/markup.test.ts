import { describe, expect, it } from 'vitest';
import { base64 } from './base64';
import { cleanText, el, isMarkup, jump, join, lines, link, mail, markupText, phone, picture, text, type Markup } from './markup';
import { CLASS } from './style';

// The web page's writer (Export as a web page): text is always text, links only by their rules, pictures only as what
// they say they are. The whole page read back by a tokenizer, with hostile words in every typed field, is page.test.ts.

const html = (markup: Markup | null): string => (markup === null ? '' : markupText(markup));

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16]);

describe('text', () => {
  it('escapes every character that could start markup or end an attribute', () => {
    expect(html(text(`<script>alert("x")</script> & 'y' \`z\``))).toBe('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;y&#39; &#96;z&#96;');
    expect(html(text('&lt;'))).toBe('&amp;lt;');
  });

  it('drops controls but tab and line feed, the bidi controls, and makes a lone surrogate U+FFFD', () => {
    expect(cleanText('a\u0000b\u0007c\td\ne\r\u007f\u0085f')).toBe('abc\td\nef');
    expect(cleanText('x\u202Ey\u202Az\u2066w\u2069')).toBe('xyzw');
    expect(cleanText('a\uD800b\uDC00c')).toBe('a\uFFFDb\uFFFDc');
    expect(cleanText('end\uD83D')).toBe('end\uFFFD');
    // A whole pair is kept.
    expect(cleanText('🎬 \u00e9')).toBe('🎬 \u00e9');
  });

  it('keeps line breaks as <br> between escaped lines', () => {
    expect(html(lines('9 Harbor Walk\n<b>New York</b>'))).toBe('9 Harbor Walk<br>&lt;b&gt;New York&lt;/b&gt;');
  });

  it('is linear: a long hostile string is written in one pass', () => {
    const long = '<a onerror=x>'.repeat(100_000);
    const written = html(text(long));
    expect(written.length).toBe(long.length + 100_000 * 6);
    expect(written).not.toContain('<');
  });
});

describe('elements', () => {
  it('take only listed tags, listed attributes and checked values', () => {
    expect(html(el('p', { class: CLASS.muted, id: 'day-1' }, 'Hi'))).toBe('<p class="muted" id="day-1">Hi</p>');
    expect(() => el('script' as never, {})).toThrow();
    expect(() => el('a' as never, {})).toThrow();
    expect(() => el('img' as never, {})).toThrow();
    expect(() => el('p', { class: 'evil' })).toThrow();
    expect(() => el('p', { id: 'Day 1' })).toThrow();
    expect(() => el('p', { id: '1day' })).toThrow();
    expect(() => el('p', { href: 'https://example.com' } as never)).toThrow();
    expect(() => el('p', { onclick: 'x' } as never)).toThrow();
    expect(() => el('p', { style: 'color:red' } as never)).toThrow();
    expect(() => el('p', { src: 'x' } as never)).toThrow();
    expect(() => el('p', { role: 'button' as never })).toThrow();
    expect(() => el('td', { colspan: 0 })).toThrow();
    expect(() => el('time', { datetime: '"><script>' })).toThrow();
    expect(html(el('p', { 'aria-label': '"><img src=x onerror=alert(1)>' }))).toBe('<p aria-label="&quot;&gt;&lt;img src=x onerror=alert(1)&gt;"></p>');
    expect(html(el('details', { open: false }, 'x'))).toBe('<details>x</details>');
  });

  it('take strings as text and only this file’s markup as markup', () => {
    expect(html(el('p', {}, '<b>', null, false, undefined, el('strong', {}, 'x')))).toBe('<p>&lt;b&gt;<strong>x</strong></p>');
    expect(() => el('p', {}, { [Symbol('brand')]: true } as never)).toThrow();
    expect(() => markupText(Object.freeze({}) as Markup)).toThrow();
    expect(isMarkup(text('x'))).toBe(true);
    expect(isMarkup('x')).toBe(false);
    expect(html(join('a', text('<'), null))).toBe('a&lt;');
  });
});

describe('links', () => {
  it('link only http and https with no user name or password, as the parser writes them', () => {
    expect(html(link('https://www.google.com/maps/dir/?api=1&destination=40.700300,-74.012100', 'Directions'))).toBe(
      '<a href="https://www.google.com/maps/dir/?api=1&amp;destination=40.700300,-74.012100" rel="noopener noreferrer nofollow">Directions</a>',
    );
    expect(html(link('https://example.com/a"b<c', 'x'))).toBe('x');
    expect(html(link('HTTPS://Example.COM/', 'x'))).toBe('<a href="https://example.com/" rel="noopener noreferrer nofollow">x</a>');
    for (const address of [
      'javascript:alert(1)',
      'JaVaScRiPt:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'file:///C:/Users/robin/secret.txt',
      'vbscript:msgbox(1)',
      ' https://a@b',
      'https://a@b.example',
      'https://a:b@c.example',
      'ht\ttps://example.com',
      'https:\t//example.com',
      '//host.example/x',
      'https://',
      'mailto:robin@harbor.example',
      'tel:5550101',
      '',
    ]) {
      expect(html(link(address, 'words')), JSON.stringify(address)).toBe('words');
    }
  });

  it('jump only to the page’s own ids', () => {
    expect(html(jump('day-2', 'Day 2'))).toBe('<a href="#day-2">Day 2</a>');
    expect(() => jump('x" onclick="y', 'x')).toThrow();
    expect(() => jump('https://example.com', 'x')).toThrow();
  });

  it('dial only what was typed as digits and the usual separators, and never with contacts left out', () => {
    expect(html(phone('+1 (555) 010-0101', true))).toBe('<a href="tel:+15550100101">+1 (555) 010-0101</a>');
    expect(html(phone('555.0102 ext *3#', true))).toBe('555.0102 ext *3#');
    expect(html(phone('555-0102 #2', true))).toBe('<a href="tel:5550102#2">555-0102 #2</a>');
    for (const typed of ['555-0101?subject=x', '555-0101, 555-0102', '555-0101;ext=2', '555%0a0101', 'call Lou', '12', '+1 555 0101 + 2', '<555>']) {
      expect(html(phone(typed, true)), typed).not.toContain('<a');
    }
    expect(html(phone('555-0101', false))).toBe('555-0101');
  });

  it('mail only one plain address, percent-encoded, and never with contacts left out', () => {
    expect(html(mail('robin+set@harbor.example', true))).toBe('<a href="mailto:robin%2Bset@harbor.example">robin+set@harbor.example</a>');
    for (const typed of [
      'robin@harbor.example?subject=hi',
      'robin@harbor.example,teo@harbor.example',
      'robin@harbor.example;teo@harbor.example',
      'robin@harbor.example%0aBcc:x@y.example',
      'robin@harbor.example\nBcc: x@y.example',
      'Robin <robin@harbor.example>',
      'robin@localhost',
      'robin"@harbor.example',
      'robin@',
      'not an address',
    ]) {
      expect(html(mail(typed, true)), JSON.stringify(typed)).not.toContain('<a');
    }
    expect(html(mail('robin@harbor.example', false))).toBe('robin@harbor.example');
  });
});

describe('pictures', () => {
  it('go in as data: only when the bytes start as their type does', () => {
    expect(html(picture(PNG, 'image/png', { alt: 'Harbor Films', width: 140, height: 40 }))).toBe(`<img src="data:image/png;base64,${base64(PNG)}" alt="Harbor Films" width="140" height="40">`);
    expect(html(picture(JPEG, 'image/jpeg', { alt: '"><script>', width: 340.2, height: 226.8, class: CLASS.logo }))).toContain('alt="&quot;&gt;&lt;script&gt;" width="340" height="227" class="logo"');
    expect(picture(JPEG, 'image/png', { alt: '', width: 1, height: 1 })).toBeNull();
    expect(picture(new TextEncoder().encode('<svg onload=alert(1)>'), 'image/jpeg', { alt: '', width: 1, height: 1 })).toBeNull();
    expect(picture(new Uint8Array(), 'image/png', { alt: '', width: 1, height: 1 })).toBeNull();
  });

  it('are base64 in chunks, the same as one call would give', () => {
    const big = new Uint8Array(200_000).map((_, i) => (i * 7) % 256);
    expect(base64(big)).toBe(Buffer.from(big).toString('base64'));
    expect(base64(new Uint8Array())).toBe('');
  });
});
