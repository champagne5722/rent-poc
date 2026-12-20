// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { InspectionPhoto } from '@/lib/inspection-records/types';
import HandoverDraftPhotos from './HandoverDraftPhotos';

// 點交草稿的照片區（#1103）：上傳、列出、移除（先確認）。送出後的照片唯讀，在 HandoverNotes。

const text = (html: string) => html.replace(/<[^>]+>/g, '|');
const photo = (over: Partial<InspectionPhoto> = {}): InspectionPhoto => ({ id: 'PH1', recordId: 'I1', supplementId: null, rowNo: null, caption: '客廳牆面', fileName: 'a.jpg', contentType: 'image/jpeg', byteSize: 10, createdAt: '2026-12-01T00:00:00Z', ...over });
const render = (over: Record<string, unknown> = {}) =>
  renderToStaticMarkup(createElement(HandoverDraftPhotos, { caseId: 'C1', inspectionId: 'I1', photos: [], rows: [{ rowNo: 0, name: '冷氣' }], onPhotosChanged: () => undefined, ...over } as never));

describe('點交草稿的照片區', () => {
  it('有標題「點交照片」、上傳規則與只收 JPEG 與 PNG 的多選檔案欄位', () => {
    const html = render();
    expect(html).toContain('aria-label="點交照片"');
    expect(html).toContain('accept="image/jpeg,image/png"');
    expect(html).toContain('multiple');
    expect(text(html)).toContain('每份點交紀錄最多 40 張');
    expect(text(html)).toContain('選擇照片');
  });

  it('可選填照片說明與對應設備，設備選項來自點交列', () => {
    const html = render();
    expect(text(html)).toContain('照片說明（選填）');
    expect(text(html)).toContain('對應設備（選填）');
    expect(html).toContain('冷氣');
  });

  it('沒有照片寫沒有照片；有照片時網址走點交照片 API，每張有「刪除照片」按鈕', () => {
    expect(text(render())).toContain('沒有照片');
    const html = render({ photos: [photo()] });
    expect(html).toContain('/api/cases/C1/inspections/I1/photos/PH1');
    expect(html).toContain('alt="客廳牆面"');
    expect(html).toContain('aria-label="刪除照片：客廳牆面"');
  });

  it('照片滿 40 張時停用檔案欄位並說明', () => {
    const photos = Array.from({ length: 40 }, (_, i) => photo({ id: `P${i}` }));
    const html = render({ photos });
    expect(html).toMatch(/<input[^>]*type="file"[^>]*disabled/);
    expect(text(html)).toContain('已達 40 張上限');
  });
});
