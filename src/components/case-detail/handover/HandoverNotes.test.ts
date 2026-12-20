// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { InspectionPhoto, InspectionSupplement } from '@/lib/inspection-records/types';
import HandoverNotes from './HandoverNotes';

// 點交照片與補充紀錄（#1100）：能看照片與補充紀錄；送出後（待承租人確認、已確認）有權限的人能補。草稿直接改內容，不用補充。

const text = (html: string) => html.replace(/<[^>]+>/g, '|');
const photo = (over: Partial<InspectionPhoto>): InspectionPhoto => ({ id: 'PH1', recordId: 'I1', supplementId: null, rowNo: null, caption: '客廳牆面', fileName: 'a.jpg', contentType: 'image/jpeg', byteSize: 10, createdAt: '2026-12-01T00:00:00Z', ...over });
const supplement = (over: Partial<InspectionSupplement> = {}): InspectionSupplement => ({ id: 'S1', recordId: 'I1', authorSide: 'lessee_side', authorName: '李承租', stance: 'note', body: '浴室門有刮痕', createdAt: '2026-12-02T01:00:00Z', ...over });
const render = (over: Record<string, unknown> = {}) =>
  renderToStaticMarkup(createElement(HandoverNotes, { caseId: 'C1', inspectionId: 'I1', recordState: 'confirmed', canWrite: true, photos: [], supplements: [], rows: [], onAdded: async () => undefined, ...over } as never));

describe('點交照片', () => {
  it('列出照片，網址走點交照片 API，替代文字用說明；沒有照片寫沒有照片', () => {
    const html = render({ photos: [photo({}), photo({ id: 'PH2', caption: '', supplementId: 'S1' })] });
    expect(html).toContain('/api/cases/C1/inspections/I1/photos/PH1');
    expect(html).toContain('alt="客廳牆面"');
    expect(html).not.toContain('PH2');
    expect(text(render())).toContain('沒有照片');
  });
});

describe('補充紀錄', () => {
  it('列出誰在何時補了什麼，與那一則的照片；不同意的標示出來', () => {
    const html = render({ supplements: [supplement({ stance: 'disagree' })], photos: [photo({ id: 'PH2', caption: '', supplementId: 'S1' })] });
    const t = text(html);
    expect(t).toContain('李承租');
    expect(t).toContain('承租人');
    expect(t).toContain('浴室門有刮痕');
    expect(t).toContain('不同意');
    expect(html).toContain('/photos/PH2');
  });

  it('沒有補充紀錄時寫還沒有', () => {
    expect(text(render())).toContain('還沒有補充紀錄');
  });
});

describe('新增補充紀錄', () => {
  it('送出後、能寫入：有補充說明、照片（最多 3 張 JPEG 或 PNG）與送出按鈕', () => {
    for (const recordState of ['pending_lessee_confirmation', 'confirmed']) {
      const html = render({ recordState });
      expect(html, recordState).toContain('<textarea');
      expect(html).toContain('accept="image/jpeg,image/png"');
      expect(html).toContain('multiple');
      expect(text(html)).toContain('補充紀錄只能新增，不能修改或刪除');
      expect(html).toMatch(/<button[^>]*>新增補充紀錄<\/button>/);
    }
  });

  it('草稿與不能寫入時沒有表單', () => {
    expect(render({ recordState: 'draft' })).not.toContain('<textarea');
    expect(render({ canWrite: false })).not.toContain('<textarea');
  });
});
