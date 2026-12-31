/* 檔案用途：ClavePad Chrome MV3 外掛最小化 chrome 全域型別宣告（僅涵蓋實際使用的 storage.local 與 runtime.getURL），避免引入額外 @types/chrome 開發依賴。所在層：型別宣告（不輸出至 dist-extension/）。主要關聯：extension/content.ts、tsconfig.json、scripts/build-extension.ts。 */

declare namespace chrome {
  namespace runtime {
    function getURL(path: string): string;
  }

  namespace storage {
    interface StorageArea {
      get(keys: string | string[] | Record<string, unknown>): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
    }
    const local: StorageArea;
  }
}
