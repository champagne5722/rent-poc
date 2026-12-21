import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildObjectKey, type FileStore } from '../../../file-store';
import { discardFile } from './support';

// 示範站上補資料的身分不能刪 general 檔案區的檔（#1252）。清理孤兒檔失敗時，不得蓋掉原本的原因。
const key = buildObjectKey('01ORG', 'ledger', 'receipt-evidence', 'a.png');
const storeWith = (remove: FileStore['delete']) => ({ delete: remove }) as unknown as FileStore;

/** 用 stderr 而不是 console：補資料的入口關掉 console（scripts/demo-backfill.mjs）。 */
const captureStderr = () => {
  const lines: string[] = [];
  vi.spyOn(process.stderr, 'write').mockImplementation((text) => {
    lines.push(String(text));
    return true;
  });
  return lines;
};
afterEach(() => vi.restoreAllMocks());

describe('種子清理沒登記成功的檔案', () => {
  it('刪得掉就刪掉', async () => {
    const lines = captureStderr();
    const removed: string[] = [];
    await discardFile(storeWith(async (k) => void removed.push(k)), key);
    expect(removed).toEqual([key]);
    expect(lines).toEqual([]);
  });

  it('刪不掉時不丟例外，留一行紀錄：只有錯誤碼，不含 ID、檔名或例外訊息', async () => {
    const lines = captureStderr();
    const denied = Object.assign(new Error(`robot@example.com 不能刪除 ${key}`), { code: 403 });
    await expect(discardFile(storeWith(async () => { throw denied; }), key)).resolves.toBeUndefined();
    expect(lines).toEqual(['沒登記成功的檔案刪不掉，留在檔案區（錯誤碼 403）\n']);
  });

  it.each([['沒有錯誤碼', undefined], ['錯誤碼的內容不像錯誤碼', key], ['錯誤碼像 ID', '01ARZ3NDEKTSV4RRFFQ69G5FAV']])('%s時寫未知', async (_, code) => {
    const lines = captureStderr();
    await discardFile(storeWith(async () => { throw Object.assign(new Error('x'), { code }); }), key);
    expect(lines).toEqual(['沒登記成功的檔案刪不掉，留在檔案區（錯誤碼 未知）\n']);
  });
});
