/* 檔案用途：測試本機設定與共筆儲存層（含 footworkMode 偏好持久化與 localStorage/indexedDB SecurityError 防護）。所在層：單元測試。主要關聯：src/storage.js。 */

import { afterEach, describe, expect, test } from 'bun:test';
import {
  listSavedKeys,
  loadDocument,
  loadProfile,
  saveDocument,
  saveProfile,
} from '../src/storage.js';

const originalLocalStorageDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
const originalIndexedDbDesc = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');

function restoreGlobals() {
  if (originalLocalStorageDesc) {
    Object.defineProperty(globalThis, 'localStorage', originalLocalStorageDesc);
  } else {
    delete (globalThis as any).localStorage;
  }
  if (originalIndexedDbDesc) {
    Object.defineProperty(globalThis, 'indexedDB', originalIndexedDbDesc);
  } else {
    delete (globalThis as any).indexedDB;
  }
}

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
    removeItem(key: string) {
      map.delete(key);
    },
    clear() {
      map.clear();
    },
  };
}

afterEach(() => {
  restoreGlobals();
});

describe('storage profile & footworkMode persistence', () => {
  test('saveProfile 與 loadProfile 可正確往返 role、author 與 footworkMode，非法值安全退回 off', () => {
    const mem = createMemoryStorage();
    Object.defineProperty(globalThis, 'localStorage', { value: mem, configurable: true });

    expect(loadProfile()).toEqual({ role: 'student', author: '我', footworkMode: 'off' });

    saveProfile({ role: 'teacher', author: '小林老師', footworkMode: 'on2' });
    expect(loadProfile()).toEqual({ role: 'teacher', author: '小林老師', footworkMode: 'on2' });

    saveProfile({ role: 'student', author: '阿華', footworkMode: 'on1' });
    expect(loadProfile()).toEqual({ role: 'student', author: '阿華', footworkMode: 'on1' });

    mem.setItem('clavepad-profile-v1', JSON.stringify({ role: 'student', author: '測試', footworkMode: 'on3' }));
    expect(loadProfile()).toEqual({ role: 'student', author: '測試', footworkMode: 'off' });

    for (const weird of ['null', '[]', '123', '{broken-json']) {
      mem.setItem('clavepad-profile-v1', weird);
      expect(loadProfile()).toEqual({ role: 'student', author: '我', footworkMode: 'off' });
    }
  });
});

describe('SecurityError 防護（getter 存取即拋錯時不中斷）', () => {
  test('當 localStorage 與 indexedDB 的 property getter 皆拋出 SecurityError 時仍安全退回', async () => {
    const throwSecurityError = () => {
      const err = new Error('Storage access denied');
      err.name = 'SecurityError';
      throw err;
    };

    Object.defineProperty(globalThis, 'localStorage', {
      get: throwSecurityError,
      configurable: true,
    });
    Object.defineProperty(globalThis, 'indexedDB', {
      get: throwSecurityError,
      configurable: true,
    });

    expect(loadProfile()).toEqual({ role: 'student', author: '我', footworkMode: 'off' });
    expect(() => saveProfile({ role: 'teacher', author: '老師', footworkMode: 'on2' })).not.toThrow();
    expect(() => saveProfile(null as any)).not.toThrow();

    expect(await saveDocument('yt:test1234567', {
      v: 1,
      vid: 'test1234567',
      title: 'Test',
      claveType: 'son',
      fallbackBpm: 180,
      loop: { aMs: null, bMs: null },
      anchors: [],
      layers: [],
    })).toBe(false);
    expect(await loadDocument('yt:test1234567')).toBeNull();
    expect(await listSavedKeys()).toEqual([]);
  });
});
