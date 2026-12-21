import { describe, expect, it } from 'vitest';
import { buildObjectKey, type FileStore } from '../../../file-store';
import { discardFile } from './support';

// 示範站上補資料的身分不能刪 general 檔案區的檔（#1252）。清理孤兒檔失敗時，不得蓋掉原本的原因。
const key = buildObjectKey('01ORG', 'ledger', 'receipt-evidence', 'a.png');
const storeWith = (remove: FileStore['delete']) => ({ delete: remove }) as unknown as FileStore;

describe('種子清理沒登記成功的檔案', () => {
  it('刪得掉就刪掉', async () => {
    const removed: string[] = [];
    await discardFile(storeWith(async (k) => void removed.push(k)), key);
    expect(removed).toEqual([key]);
  });

  it('沒有刪除權限時不丟例外', async () => {
    await expect(discardFile(storeWith(async () => { throw Object.assign(new Error('403'), { code: 403 }); }), key)).resolves.toBeUndefined();
  });
});
