import { describe, expect, it } from 'vitest';
import { WEB_SECTIONS } from '../model/webPage';
import { loadSettings, saveSettings, SETTINGS_KEY, WEB_PAGE_SECTION_NAMES } from './settings';

// The web page's choices kept on this computer (brief C): its sections and "Leave out every phone and email", read with
// a check as the storyboard PDF's scene palettes are, written as chosen.

function memoryStorage(initial?: string) {
  const store = new Map<string, string>();
  if (initial !== undefined) store.set(SETTINGS_KEY, initial);
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
  };
}

describe('the web page’s settings', () => {
  it('name the page’s sections in its order', () => {
    expect([...WEB_PAGE_SECTION_NAMES]).toEqual([...WEB_SECTIONS]);
  });

  it('keep the sections and the switch as chosen, in the page’s order', () => {
    const storage = memoryStorage();
    saveSettings({ webPageSections: ['plans', 'schedule'], webPageLeaveOutContacts: false }, storage);
    expect(loadSettings(storage).webPageSections).toEqual(['schedule', 'plans']);
    expect(loadSettings(storage).webPageLeaveOutContacts).toBe(false);
    saveSettings({ webPageLeaveOutContacts: true }, storage);
    expect(loadSettings(storage).webPageLeaveOutContacts).toBe(true);
  });

  it('read unknown values as known names only, and the switch on unless false is stored', () => {
    expect(loadSettings(memoryStorage('{"webPageSections":["storyboard","gallery",7,"storyboard"],"webPageLeaveOutContacts":"no"}'))).toMatchObject({
      webPageSections: ['storyboard'],
      webPageLeaveOutContacts: true,
    });
    expect(loadSettings(memoryStorage('{"webPageSections":["gallery"]}')).webPageSections).toEqual(['schedule', 'callSheets', 'storyboard', 'plans']);
    expect(loadSettings(memoryStorage('{"webPageSections":"plans"}')).webPageSections).toEqual(['schedule', 'callSheets', 'storyboard', 'plans']);
  });

  it('start with all four sections and contacts left out when none are stored', () => {
    expect(loadSettings(memoryStorage())).toMatchObject({ webPageSections: ['schedule', 'callSheets', 'storyboard', 'plans'], webPageLeaveOutContacts: true });
    expect(loadSettings(memoryStorage('{}'))).toMatchObject({ webPageSections: ['schedule', 'callSheets', 'storyboard', 'plans'], webPageLeaveOutContacts: true });
  });
});
