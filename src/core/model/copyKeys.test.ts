import { describe, expect, it } from 'vitest';
import { COPY_KEY_LENGTH, isCopyKey, makeCopyKey, MAX_COPIES_LENGTH, readCopies, SECRET_META_KEYS, type CopyListed } from './copyKeys';

// The key's form and the `copies` row's reader (D.4a): pure, so every shape a hand-edited file could hold is tried here.

const ENTRY: CopyListed = { copy_id: 'c1', departments: ['wardrobe'], made_at: '2026-12-08T10:00:00.000Z', made_by: null, key: 'A'.repeat(43), revoked_at: null, made: false };

describe('makeCopyKey', () => {
  it('makes 43 base64url characters from 32 bytes, with no padding and one spelling, new every time', () => {
    const keys = new Set<string>();
    for (let i = 0; i < 200; i += 1) {
      const key = makeCopyKey();
      expect(key).toHaveLength(COPY_KEY_LENGTH);
      expect(key).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(isCopyKey(key)).toBe(true);
      const bytes = Buffer.from(key, 'base64url');
      expect(bytes.length).toBe(32);
      expect(bytes.toString('base64url')).toBe(key);
      keys.add(key);
    }
    expect(keys.size).toBe(200);
  });

  it('takes its bytes from the secure random source', () => {
    const original = crypto.getRandomValues.bind(crypto);
    const fixed = <T extends ArrayBufferView | null>(array: T): T => {
      if (array instanceof Uint8Array) array.set(Array.from({ length: array.length }, (_, i) => i));
      return array;
    };
    Object.defineProperty(crypto, 'getRandomValues', { value: fixed, configurable: true, writable: true });
    try {
      expect(makeCopyKey()).toBe(Buffer.from(Array.from({ length: 32 }, (_, i) => i)).toString('base64url'));
    } finally {
      Object.defineProperty(crypto, 'getRandomValues', { value: original, configurable: true, writable: true });
    }
  });
});

describe('isCopyKey', () => {
  it('refuses anything but the one spelling of 32 bytes', () => {
    const key = makeCopyKey();
    for (const bad of [`${key}=`, key.slice(0, 42), `${key}A`, `${key.slice(0, 42)}B`, key.replace(/.$/, '+'), '', null, 42]) expect(isCopyKey(bad), String(bad)).toBe(false);
  });
});

describe('readCopies', () => {
  it('reads no row as none, and a format-1 list of objects as a list', () => {
    expect(readCopies(undefined)).toEqual({ kind: 'none' });
    expect(readCopies(null)).toEqual({ kind: 'none' });
    expect(readCopies(JSON.stringify({ format: 1, copies: [ENTRY] }))).toEqual({ kind: 'list', row: { format: 1, copies: [ENTRY] }, copies: [ENTRY] });
  });

  it('reads every other shape as unreadable, never throwing', () => {
    for (const bad of [
      '',
      'not json',
      '[]',
      '1',
      JSON.stringify({ copies: [] }),
      JSON.stringify({ format: 2, copies: [] }),
      JSON.stringify({ format: '1', copies: [] }),
      JSON.stringify({ format: 1 }),
      JSON.stringify({ format: 1, copies: [null] }),
      JSON.stringify({ format: 1, copies: [[ENTRY]] }),
      JSON.stringify({ format: 1, copies: [], pad: 'x'.repeat(MAX_COPIES_LENGTH) }),
      7,
      {},
    ]) {
      expect(readCopies(bad), JSON.stringify(bad).slice(0, 40)).toEqual({ kind: 'unreadable' });
    }
  });
});

describe('SECRET_META_KEYS', () => {
  it('names the two rows Project data leaves out', () => {
    expect([...SECRET_META_KEYS].sort()).toEqual(['copies', 'copy_key']);
  });
});
