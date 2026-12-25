import { describe, expect, it } from 'vitest';
import { competingEmploymentNotice } from './competing-employments';

// 任職核對：同一證號在別的執業主體也有任職時的提示（ADR-0017 決議 7、10）。純函式，沒有 I/O。

const pending = { state: 'pending' as const };
const verified = { state: 'verified' as const };

describe('competingEmploymentNotice', () => {
  it('租賃住宅管理人員在別處已有已驗證的任職：不能判定相符', () => {
    expect(competingEmploymentNotice({ itemType: 'employment', certificateKind: 'rental_housing_manager', competing: [pending, verified] })).toEqual({
      blocksMatch: true,
      text: '同一證號在別的執業主體已有已驗證的專任任職，不能判定這一筆相符，除非那一筆先結束。',
    });
  });

  it('租賃住宅管理人員在別處的任職都還沒驗證：請依 resim 判定', () => {
    expect(competingEmploymentNotice({ itemType: 'employment', certificateKind: 'rental_housing_manager', competing: [pending] })).toEqual({
      blocksMatch: false,
      text: '同一證號在別的執業主體也有任職。請依 resim 任職查詢判定哪一家相符。',
    });
  });

  it('經紀人與營業員不受專任限制：別處已驗證也只請營運者判定', () => {
    for (const certificateKind of ['real_estate_broker', 'real_estate_sales_agent'] as const) {
      expect(competingEmploymentNotice({ itemType: 'employment', certificateKind, competing: [verified] })?.blocksMatch, certificateKind).toBe(false);
    }
  });

  it('讀不到證書種類時不說不能判定', () => {
    expect(competingEmploymentNotice({ itemType: 'employment', certificateKind: null, competing: [verified] })?.blocksMatch).toBe(false);
  });

  it('別處沒有任職、或不是任職核對時沒有提示', () => {
    expect(competingEmploymentNotice({ itemType: 'employment', certificateKind: 'rental_housing_manager', competing: [] })).toBeNull();
    expect(competingEmploymentNotice({ itemType: 'certificate', certificateKind: 'rental_housing_manager', competing: [verified] })).toBeNull();
    expect(competingEmploymentNotice({ itemType: 'consent', certificateKind: 'rental_housing_manager', competing: [verified] })).toBeNull();
  });
});
