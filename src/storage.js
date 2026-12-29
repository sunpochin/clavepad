/* 檔案用途：本機共筆資料持久層（IndexedDB 為主，localStorage 優雅退回）與使用者身分設定。所在層：儲存層。主要關聯：share-codec.js、footwork.js、app.js。 */

import { FOOTWORK_MODES } from './footwork.js';

const DB_NAME = 'clavepad-v1';
const DB_VERSION = 1;
const STORE_NAME = 'documents';
const FALLBACK_PREFIX = 'clavepad-doc:';
const PROFILE_KEY = 'clavepad-profile-v1';

/** @type {Promise<IDBDatabase | null> | null} */
let dbPromise = null;

function openDb() {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

/** 讀取指定歌曲（yt:<id> 或 local:<name>）的本地共筆文件 */
export async function loadDocument(videoKey) {
  const db = await openDb();
  if (db) {
    try {
      const doc = await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).get(videoKey);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
      if (doc) return doc;
    } catch {
      // 忽略單次 IndexedDB 讀取例外，繼續檢查 localStorage 備援
    }
  }
  try {
    const raw = localStorage.getItem(FALLBACK_PREFIX + videoKey);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/** 儲存指定歌曲的本地共筆文件 */
export async function saveDocument(videoKey, doc) {
  const db = await openDb();
  if (db) {
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(doc, videoKey);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      return true;
    } catch {
      // 配額或私人模式限制時改寫入 localStorage 備援
    }
  }
  try {
    localStorage.setItem(FALLBACK_PREFIX + videoKey, JSON.stringify(doc));
    return true;
  } catch {
    return false;
  }
}

/** 列出本機曾保存過的歌曲索引 key */
export async function listSavedKeys() {
  const keys = new Set();
  const db = await openDb();
  if (db) {
    try {
      const dbKeys = await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).getAllKeys();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(req.error);
      });
      for (const k of dbKeys) keys.add(String(k));
    } catch {
      /* 略過 */
    }
  }
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(FALLBACK_PREFIX)) keys.add(k.slice(FALLBACK_PREFIX.length));
    }
  } catch {
    /* 略過 */
  }
  return Array.from(keys);
}

/** 讀取使用者目前選擇的身分（老師／學生）、署名與腳步對照偏好 */
export function loadProfile() {
  try {
    const raw = localStorage.getItem(PROFILE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        role: parsed.role === 'teacher' ? 'teacher' : 'student',
        author: typeof parsed.author === 'string' && parsed.author.trim() ? parsed.author.trim().slice(0, 60) : '我',
        footworkMode: FOOTWORK_MODES.includes(parsed.footworkMode) ? parsed.footworkMode : 'off',
      };
    }
  } catch {
    /* 使用預設值 */
  }
  return { role: 'student', author: '我', footworkMode: 'off' };
}

export function saveProfile(profile) {
  try {
    localStorage.setItem(PROFILE_KEY, JSON.stringify({
      role: profile.role === 'teacher' ? 'teacher' : 'student',
      author: String(profile.author || '我').trim().slice(0, 60) || '我',
      footworkMode: FOOTWORK_MODES.includes(profile.footworkMode) ? profile.footworkMode : 'off',
    }));
  } catch {
    /* 私人瀏覽模式忽略儲存失敗 */
  }
}
