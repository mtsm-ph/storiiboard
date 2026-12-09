import type { Page } from '@playwright/test';

/**
 * What's wrong with the dock tiles' title bars on screen: a tile with no title or palette button, a palette hidden, a
 * title cut, or a title running under the palette. Empty when every title shows whole beside its palette button.
 *
 * A title's width is measured on an off-screen copy of its text at its own font, width:max-content and never clipped,
 * against the title's own box, both unrounded. Not by scrollWidth and clientWidth, which WebKit rounds up and down (a
 * title that fits in 81.02 px reads 82 > 81 there), nor by a range over the title, which an engine may measure as the
 * glyphs left beside the ellipsis.
 */
export function tileTitleProblems(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const tiles = [...document.querySelectorAll('section[data-stack-id]')];
    if (tiles.length === 0) out.push('no tiles');
    for (const tile of tiles) {
      const name = tile.getAttribute('aria-label') ?? '?';
      const bar = tile.firstElementChild;
      const title = bar?.querySelector('span.sb-label[title]');
      const palette = bar?.querySelector('[data-tile-accent] button');
      if (!(title instanceof HTMLElement) || !(palette instanceof HTMLElement)) {
        out.push(`${name}: no title or palette button`);
        continue;
      }
      const paletteBox = palette.getBoundingClientRect();
      if (paletteBox.width === 0) out.push(`${name}: palette hidden`);
      const style = getComputedStyle(title);
      const copy = document.createElement('span');
      copy.textContent = title.textContent;
      for (const property of ['font', 'letter-spacing', 'word-spacing', 'text-transform', 'font-kerning', 'font-feature-settings', 'font-variant']) {
        copy.style.setProperty(property, style.getPropertyValue(property));
      }
      copy.style.cssText +=
        ';position:fixed;left:-10000px;top:0;width:max-content;overflow:visible;text-overflow:clip;white-space:nowrap;padding:0;border:0';
      document.body.append(copy);
      const needs = copy.getBoundingClientRect().width;
      copy.remove();
      const box = title.getBoundingClientRect();
      const has = box.width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      if (needs > has + 0.05) out.push(`${name}: title cut (${needs.toFixed(2)} > ${has.toFixed(2)})`);
      if (box.right > paletteBox.left + 0.5) out.push(`${name}: title under the palette`);
    }
    return out;
  });
}
