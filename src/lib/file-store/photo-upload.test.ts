import { describe, expect, it, vi } from 'vitest';
import type { FileStore } from './file-store';
import { sha256Hex } from './file-store';
import { checkPhotoFile, PHOTO_ERROR_MESSAGES, PHOTO_MAX_BYTES } from './photo-check';
import {
  discardPhoto,
  readPhotoUpload,
  readVerifiedPhoto,
  safeUploadName,
  sniffPhotoType,
  storePhoto,
} from './photo-upload';

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9]);
const ORG = '01HZZZZZZZZZZZZZZZZZZZZZZZ';

function memoryStore(): FileStore & { files: Map<string, Uint8Array> } {
  const files = new Map<string, Uint8Array>();
  return {
    files,
    write: async (key, bytes) => {
      files.set(key, bytes);
      return { sha256: sha256Hex(bytes), byteSize: bytes.byteLength };
    },
    read: async (key) => files.get(key) ?? null,
    exists: async (key) => files.has(key),
    delete: async (key) => {
      files.delete(key);
    },
  };
}

// 假檔案：有 slice（只讀開頭）與 arrayBuffer（整個讀）。reads 記下每次讀了幾個位元組。
function fileOf(bytes: Uint8Array, name = 'a.jpg') {
  return {
    size: bytes.byteLength,
    name,
    slice: (start?: number, end?: number) => {
      const part = new Uint8Array(bytes.slice(start, end));
      return { arrayBuffer: async () => part.buffer as ArrayBuffer };
    },
    arrayBuffer: async () => new Uint8Array(bytes).buffer as ArrayBuffer,
  };
}

/** 宣稱 size 位元組、但整個讀會失敗的假檔案：用來確認超過上限的檔沒有被整個讀進記憶體。 */
function hugeFile(head: Uint8Array, size: number, name = 'big.bin') {
  const reads: number[] = [];
  return {
    reads,
    file: {
      size,
      name,
      slice: (start = 0, end = size) => {
        reads.push(end - start);
        const part = new Uint8Array(size > 0 ? head.slice(start, end) : []);
        return { arrayBuffer: async () => part.buffer as ArrayBuffer };
      },
      arrayBuffer: async (): Promise<ArrayBuffer> => {
        throw new Error('超過上限的檔不得整個讀進記憶體');
      },
    },
  };
}

describe('sniffPhotoType', () => {
  it('看檔頭判斷 JPEG 與 PNG，其他回 null', () => {
    expect(sniffPhotoType(JPEG)).toBe('image/jpeg');
    expect(sniffPhotoType(PNG)).toBe('image/png');
    expect(sniffPhotoType(new TextEncoder().encode('%PDF-1.4'))).toBeNull();
    expect(sniffPhotoType(new Uint8Array([]))).toBeNull();
  });
});

describe('readPhotoUpload', () => {
  it('通過：回 bytes、類型與檔名', async () => {
    const result = await readPhotoUpload(fileOf(JPEG, '客廳.jpg'));
    expect(result).toMatchObject({ ok: true, upload: { contentType: 'image/jpeg', fileName: '客廳.jpg' } });
  });

  it('空檔、太大、類型不符各有原因', async () => {
    expect(await readPhotoUpload(fileOf(new Uint8Array([])))).toEqual({ ok: false, error: 'empty' });
    expect(await readPhotoUpload(hugeFile(JPEG, PHOTO_MAX_BYTES + 1).file)).toEqual({ ok: false, error: 'too_large' });
    expect(await readPhotoUpload(fileOf(new Uint8Array([1, 2, 3])))).toEqual({ ok: false, error: 'bad_type' });
  });

  it('類型不對又超過大小：回 bad_type，不回 too_large', async () => {
    const { file } = hugeFile(new TextEncoder().encode('%PDF-1.4'), PHOTO_MAX_BYTES + 1);
    expect(await readPhotoUpload(file)).toEqual({ ok: false, error: 'bad_type' });
  });

  it('超過上限的檔只讀開頭的位元組，不整個讀進記憶體', async () => {
    for (const head of [JPEG, new TextEncoder().encode('%PDF-1.4')]) {
      const { file, reads } = hugeFile(head, PHOTO_MAX_BYTES * 5);
      await readPhotoUpload(file); // arrayBuffer() 被呼叫就會丟例外，測試會失敗
      expect(reads.length).toBeGreaterThan(0);
      expect(Math.max(...reads)).toBeLessThanOrEqual(16);
    }
  });
});

// 畫面（checkPhotoFile）與伺服器（readPhotoUpload）的判斷順序：空檔、類型、大小。兩邊不一致時這組測試失敗（#1578）。
describe('畫面與伺服器的判斷順序一致', () => {
  const PDF = new TextEncoder().encode('%PDF-1.4');
  const cases: { name: string; head: Uint8Array; size: number; reportedType: string; expected: string | null }[] = [
    { name: '空檔', head: new Uint8Array([]), size: 0, reportedType: 'image/jpeg', expected: PHOTO_ERROR_MESSAGES.empty },
    { name: '類型不對又超過大小', head: PDF, size: PHOTO_MAX_BYTES + 1, reportedType: 'application/pdf', expected: PHOTO_ERROR_MESSAGES.bad_type },
    { name: '類型不對、大小在上限內', head: PDF, size: 1000, reportedType: 'application/pdf', expected: PHOTO_ERROR_MESSAGES.bad_type },
    { name: '類型正確但超過大小', head: JPEG, size: PHOTO_MAX_BYTES + 1, reportedType: 'image/jpeg', expected: PHOTO_ERROR_MESSAGES.too_large },
    { name: '類型正確、大小剛好在上限', head: PNG, size: PHOTO_MAX_BYTES, reportedType: 'image/png', expected: null },
  ];

  for (const c of cases) {
    it(c.name, async () => {
      expect(checkPhotoFile({ type: c.reportedType, size: c.size })).toBe(c.expected);
      const { file } = hugeFile(c.head, c.size);
      // 剛好在上限內的檔會被整個讀：換成可整個讀的版本
      const server = c.size <= PHOTO_MAX_BYTES && c.size > 0 ? fileOf(new Uint8Array(c.size).map((_, i) => c.head[i] ?? 0)) : file;
      const result = await readPhotoUpload(server);
      expect(result.ok ? null : PHOTO_ERROR_MESSAGES[result.error]).toBe(c.expected);
    });
  }
});

describe('safeUploadName', () => {
  it('去掉路徑與控制字元，空的用預設', () => {
    expect(safeUploadName('../../etc/passwd', 'x')).toBe('passwd');
    expect(safeUploadName('a\u0000b.jpg', 'x')).toBe('ab.jpg');
    expect(safeUploadName('   ', '預設.jpg')).toBe('預設.jpg');
  });
});

describe('storePhoto、readVerifiedPhoto、discardPhoto', () => {
  it('key 含 org_id，SHA-256 是內容的雜湊', async () => {
    const store = memoryStore();
    const read = await readPhotoUpload(fileOf(PNG, 'b.png'));
    if (!read.ok) throw new Error('unreachable');
    const stored = await storePhoto(store, ORG, 'inspection', 'RECORD1', read.upload);
    expect(stored.objectKey).toMatch(new RegExp(`^org/${ORG}/inspection/RECORD1/[0-9A-Z]{26}\\.png$`));
    expect(stored.sha256).toBe(sha256Hex(PNG));
    expect(stored).toMatchObject({ contentType: 'image/png', byteSize: PNG.byteLength, fileName: 'b.png' });
    expect(store.files.get(stored.objectKey)).toEqual(PNG);
  });

  it('同一份內容存兩次，key 不同', async () => {
    const store = memoryStore();
    const read = await readPhotoUpload(fileOf(JPEG));
    if (!read.ok) throw new Error('unreachable');
    const a = await storePhoto(store, ORG, 'inspection', 'R', read.upload);
    const b = await storePhoto(store, ORG, 'inspection', 'R', read.upload);
    expect(a.objectKey).not.toBe(b.objectKey);
  });

  it('讀取時核對 SHA-256：相符回 bytes，被改過或不存在回 null', async () => {
    const store = memoryStore();
    const read = await readPhotoUpload(fileOf(JPEG));
    if (!read.ok) throw new Error('unreachable');
    const stored = await storePhoto(store, ORG, 'inspection', 'R', read.upload);
    expect(await readVerifiedPhoto(store, stored)).toEqual(JPEG);
    store.files.set(stored.objectKey, new Uint8Array([0xff, 0xd8, 0xff, 7]));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await readVerifiedPhoto(store, stored)).toBeNull();
    spy.mockRestore();
    store.files.delete(stored.objectKey);
    expect(await readVerifiedPhoto(store, stored)).toBeNull();
  });

  it('discardPhoto 刪檔；沒有 key 什麼都不做；刪除失敗只記錄不往外丟', async () => {
    const store = memoryStore();
    const read = await readPhotoUpload(fileOf(JPEG));
    if (!read.ok) throw new Error('unreachable');
    const stored = await storePhoto(store, ORG, 'inspection', 'R', read.upload);
    await discardPhoto(store, null);
    expect(store.files.size).toBe(1);
    await discardPhoto(store, stored.objectKey);
    expect(store.files.size).toBe(0);
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(discardPhoto({ ...store, delete: async () => { throw new Error('boom'); } }, stored.objectKey)).resolves.toBeUndefined();
    spy.mockRestore();
  });
});
