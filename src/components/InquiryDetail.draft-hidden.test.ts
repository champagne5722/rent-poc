// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { DRAFT_ENTRY_AVAILABLE } from '@/lib/contract-draft-entry';
import type { Inquiry } from '@/lib/inquiries/repository';
import InquiryDetail from './InquiryDetail';

// 詢問詳情的「用這筆詢問擬約」先隱藏（#903）：舊的合約編輯頁已移除，新版還沒有建立入口。
// 入口接回（#946 到 #948）時，把 DRAFT_ENTRY_AVAILABLE 改成 true，並把這份測試改成驗證按鈕顯示；
// 按鈕顯示時的行為由 InquiryDetail.test.ts 驗證（那份把開關打開）。

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
  usePathname: () => '/inquiries/I1',
}));

const inquiry = (patch: Partial<Inquiry> = {}): Inquiry => ({
  id: '01J0000000000000000000A1B0',
  listing_id: '01JLISTING0000000000000001',
  listing_title: '大安區套房',
  property_id: '01JPROPERTY000000000000001',
  name: '小林',
  phone: '0912-345-678',
  email: 'lin@example.com',
  viewing_note: '平日晚上',
  message: '可以養貓嗎',
  viewing_at: null,
  viewing_place: null,
  status: 'new',
  contract_id: null,
  contact_purged_at: null,
  created_at: '2026-11-10T02:00:00.000Z',
  ...patch,
});

describe('詢問詳情：擬約入口先隱藏（#903）', () => {
  it('開關目前是關閉', () => {
    expect(DRAFT_ENTRY_AVAILABLE).toBe(false);
  });

  it('待聯絡：沒有「用這筆詢問擬約」，仍能標記已聯絡與已結束', () => {
    const html = renderToStaticMarkup(createElement(InquiryDetail, { inquiry: inquiry(), canManage: true }));
    expect(html).not.toContain('用這筆詢問擬約');
    expect(html).toContain('標記已聯絡');
    expect(html).toContain('標記已結束');
  });

  it('已擬約：合約連結仍在', () => {
    const html = renderToStaticMarkup(createElement(InquiryDetail, { inquiry: inquiry({ status: 'drafted', contract_id: '01JCONTRACT00000000000001' }), canManage: true }));
    expect(html).toContain('href="/contracts/01JCONTRACT00000000000001"');
  });
});
