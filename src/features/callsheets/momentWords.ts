import { t, type MessageKey } from '../../core/i18n';
import { momentPartsIn } from '../../core/net/weather';

// A sentence that says when something happened (the forecast fetched, up to date until), on the sheet and in its PDF:
// one key for today ("at 14:05") and one for another day ("on Mon, Nov 16 at 14:05"), because a day can't follow
// "a las" or "at". The date and time come apart so both can be set in mono like every other technical value.

/** A run of the sentence: words, or the date or time (`mono`). */
export interface MomentPart {
  text: string;
  mono: boolean;
}

const DATE = '\u0001';
const TIME = '\u0002';

/** The sentence for `iso` in `zone`: `today`'s words (a {time}) or `otherDay`'s (a {date} and a {time}). */
export function momentWords(today: MessageKey, otherDay: MessageKey, iso: string, zone: string, now: Date): MomentPart[] {
  const { date, time } = momentPartsIn(iso, zone, now);
  const words = date === null ? t(today, { time: TIME }) : t(otherDay, { date: DATE, time: TIME });
  // Each mark becomes a piece of its own, between the words around it.
  const around = (run: string, mark: string): string[] => run.split(mark).flatMap((w, i) => (i === 0 ? [w] : [mark, w]));
  return around(words, DATE)
    .flatMap((run) => (run === DATE ? [run] : around(run, TIME)))
    .map((piece) => (piece === DATE ? { text: date ?? '', mono: true } : piece === TIME ? { text: time, mono: true } : { text: piece, mono: false }))
    .filter((part) => part.text !== '');
}

/** The sentence as plain text. */
export function partsText(parts: readonly MomentPart[]): string {
  return parts.map((part) => part.text).join('');
}
