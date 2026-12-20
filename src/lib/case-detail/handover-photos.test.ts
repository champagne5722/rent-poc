import { describe, expect, it, vi } from 'vitest';
import type { InspectionPhoto } from '../inspection-records/types';
import { draftPhotos, photoSlotsLeft, uploadPhotos } from './handover-photos';

// 點交草稿的照片上傳（#1103）：哪些照片屬於草稿、還能再傳幾張、一次選多張時逐張檢查與上傳。純函式，網路呼叫由呼叫端傳入。

const photo = (over: Partial<InspectionPhoto> = {}): InspectionPhoto => ({ id: 'PH1', recordId: 'I1', supplementId: null, rowNo: null, caption: '', fileName: 'a.jpg', contentType: 'image/jpeg', byteSize: 10, createdAt: '2026-12-01T00:00:00Z', ...over });
const file = (name: string, type = 'image/jpeg', size = 100) => ({ name, type, size }) as File;
type UploadFn = (f: File, o: { rowNo: number | null; caption: string }) => Promise<{ ok: true; data: InspectionPhoto } | { ok: false; message: string }>;
const ok = (id: string) => ({ ok: true as const, data: photo({ id }) });

describe('草稿的照片', () => {
  it('只取沒有掛在補充紀錄上的照片', () => {
    expect(draftPhotos([photo({ id: 'A' }), photo({ id: 'B', supplementId: 'S1' })]).map((p) => p.id)).toEqual(['A']);
  });
  it('還能再傳幾張：每份最多 40 張，不會小於 0', () => {
    expect(photoSlotsLeft(0)).toBe(40);
    expect(photoSlotsLeft(39)).toBe(1);
    expect(photoSlotsLeft(45)).toBe(0);
  });
});

describe('逐張上傳', () => {
  it('依序上傳，帶對應設備與說明，回傳成功的照片', async () => {
    const upload = vi.fn<UploadFn>(async (f) => ok(f.name));
    const result = await uploadPhotos([file('a.jpg'), file('b.png', 'image/png')], { rowNo: 2, caption: '牆面', slotsLeft: 40, upload });
    expect(upload.mock.calls.map((c) => [c[0].name, c[1]])).toEqual([
      ['a.jpg', { rowNo: 2, caption: '牆面' }],
      ['b.png', { rowNo: 2, caption: '牆面' }],
    ]);
    expect(result.photos.map((p) => p.id)).toEqual(['a.jpg', 'b.png']);
    expect(result.errors).toEqual([]);
  });

  it('格式或大小不合的檔案不上傳，寫出檔名與原因，其他照常上傳', async () => {
    const upload = vi.fn<UploadFn>(async (f) => ok(f.name));
    const result = await uploadPhotos([file('x.gif', 'image/gif'), file('ok.jpg')], { rowNo: null, caption: '', slotsLeft: 40, upload });
    expect(upload).toHaveBeenCalledTimes(1);
    expect(result.errors).toEqual(['x.gif：照片只收 JPEG 與 PNG']);
    expect(result.photos.map((p) => p.id)).toEqual(['ok.jpg']);
  });

  it('伺服器拒絕時寫出檔名與原因，後面的檔案不再上傳，已成功的保留', async () => {
    const upload = vi.fn<UploadFn>(async (f) => (f.name === 'b.jpg' ? { ok: false as const, status: 400, code: 'too_many', message: '這份點交紀錄的照片已滿' } : ok(f.name)));
    const result = await uploadPhotos([file('a.jpg'), file('b.jpg'), file('c.jpg')], { rowNo: null, caption: '', slotsLeft: 40, upload });
    expect(upload).toHaveBeenCalledTimes(2);
    expect(result.photos.map((p) => p.id)).toEqual(['a.jpg']);
    expect(result.errors).toEqual(['b.jpg：這份點交紀錄的照片已滿']);
  });

  it('選的張數超過剩下的名額：一張都不傳，說還能傳幾張', async () => {
    const upload = vi.fn<UploadFn>(async (f) => ok(f.name));
    const result = await uploadPhotos([file('a.jpg'), file('b.jpg')], { rowNo: null, caption: '', slotsLeft: 1, upload });
    expect(upload).not.toHaveBeenCalled();
    expect(result.errors).toEqual(['這份點交紀錄最多 40 張照片，還能再傳 1 張。']);
  });
});
