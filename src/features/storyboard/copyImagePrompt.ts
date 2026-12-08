import { showInfo, showNotice } from '../../app/notice';
import { projectStore } from '../../app/projectStore';
import { t } from '../../core/i18n';
import { imagePrompt } from '../../core/model/imagePrompt';

// Copy image prompt (7.9): the frame's prompt (src/core/model/imagePrompt.ts) onto the clipboard, from the Inspector's
// button and the frame's menu, and said so. Read from the records as they are when it's pressed; no assistant, no
// request, so it works offline.

/** Copies the frame's image prompt and says so; nothing for a frame that's gone. Resolves once the clipboard answered. */
export async function copyImagePrompt(shotId: string): Promise<void> {
  const { project, records } = projectStore.getState();
  if (!project) return;
  const prompt = imagePrompt(records, project.projectId, shotId);
  if (prompt === '') return;
  const clipboard = (navigator as Partial<Navigator>).clipboard;
  try {
    if (!clipboard) throw new Error('no clipboard');
    await clipboard.writeText(prompt);
    showInfo(t('imagePrompt.copied'));
  } catch {
    showNotice(new Error(t('imagePrompt.copyFailed')));
  }
}
