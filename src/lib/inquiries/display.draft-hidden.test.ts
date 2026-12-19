import { describe, expect, it } from 'vitest';
import { DRAFT_ENTRY_AVAILABLE } from '../contract-draft-entry';
import type { Inquiry } from './repository';
import { inquiryNextStep } from './display';

// 擬約入口先隱藏時（#903）詢問詳情的下一步：不提「擬約」，沒有擬約動作。
// 入口接回（#946 到 #948）時，把 DRAFT_ENTRY_AVAILABLE 改成 true，並把這份測試刪掉；顯示時的行為由 display.test.ts 驗證。

const inquiry = (patch: Partial<Inquiry> = {}): Pick<Inquiry, 'status' | 'contact_purged_at' | 'contract_id' | 'viewing_at' | 'viewing_place'> => ({
  status: 'new',
  contact_purged_at: null,
  contract_id: null,
  viewing_at: null,
  viewing_place: null,
  ...patch,
});

describe('擬約入口先隱藏的下一步', () => {
  it('開關目前是關閉', () => {
    expect(DRAFT_ENTRY_AVAILABLE).toBe(false);
  });

  it('待聯絡：沒有擬約動作，文字不提擬約，仍能標記已聯絡與已結束', () => {
    const next = inquiryNextStep(inquiry({ status: 'new' }), true);
    expect(next.actions).toEqual({ draft: false, contacted: true, closed: true, contract: false });
    expect(`${next.headline}${next.detail ?? ''}`).not.toContain('擬約');
  });

  it('已聯絡：沒有擬約動作，標題不提擬約，仍能結束', () => {
    const next = inquiryNextStep(inquiry({ status: 'contacted' }), true);
    expect(next.actions).toEqual({ draft: false, contacted: false, closed: true, contract: false });
    expect(next.headline).not.toContain('擬約');
  });

  it('已約好看屋：沒有擬約動作', () => {
    const next = inquiryNextStep(inquiry({ viewing_at: '2099-01-01T02:00:00.000Z', viewing_place: '大樓門口' }), true);
    expect(next.actions.draft).toBe(false);
  });

  it('已擬約：合約連結仍在', () => {
    expect(inquiryNextStep(inquiry({ status: 'drafted', contract_id: 'C1' }), true).actions.contract).toBe(true);
  });
});
