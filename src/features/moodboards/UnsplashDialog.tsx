import { useId, useState } from 'react';
import { showNotice } from '../../app/notice';
import { openLink } from '../../app/opener';
import { t } from '../../core/i18n';
import { Button } from '../../ui/Button';
import { TextField } from '../../ui/fields';
import { InAppWindow } from '../../ui/InAppWindow';
import { unsplashSearch } from './unsplash';

// Find on Unsplash (Kevin, Dec 12): the words to search for, then the person's browser opens unsplash.com's search. Only
// what the person typed goes in the address: the field starts empty, with nothing suggested from the project. Words only,
// nothing of Unsplash's look; Storiiboard itself fetches nothing.

export function UnsplashDialog({ onClose }: { onClose: () => void }) {
  const [words, setWords] = useState('');
  const line = useId();
  const address = unsplashSearch(words);
  return (
    <InAppWindow title={t('moodboard.unsplash.title')} onClose={onClose} width={440}>
      <form
        noValidate
        data-unsplash-dialog=""
        className="flex flex-col gap-3 p-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (address === null) return;
          onClose();
          // A refusal (anything but an http or https address, or the shell's) is said as a notice.
          openLink(address).catch((error: unknown) => {
            showNotice(error);
          });
        }}
      >
        <TextField
          label={t('moodboard.unsplash.words')}
          data-unsplash-words=""
          value={words}
          autoComplete="off"
          // The line under it says what happens with the words.
          aria-describedby={line}
          // eslint-disable-next-line jsx-a11y/no-autofocus -- the window exists to ask for this
          autoFocus
          onChange={(event) => {
            setWords(event.currentTarget.value);
          }}
        />
        <p id={line} className="text-[13px]">
          {t('moodboard.unsplash.line')}
        </p>
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>
            {t('moodboard.cancel')}
          </Button>
          <Button type="submit" variant="primary" data-unsplash-open="" disabled={address === null}>
            {t('moodboard.unsplash.open')}
          </Button>
        </div>
      </form>
    </InAppWindow>
  );
}
