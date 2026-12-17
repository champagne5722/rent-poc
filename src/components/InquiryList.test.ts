// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Inquiry } from '@/lib/inquiries/repository';
import InquiryList from './InquiryList';

// 詢問列表（#763）：頁首是選單名稱、沒有建立動作；欄位、狀態、已刪除的聯絡資料與空狀態。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查。

const inquiry = (patch: Partial<Inquiry> = {}): Inquiry => ({
  id: '01JINQUIRY00000000000000A1',
  listing_id: '01JLISTING0000000000000001',
  listing_title: '大安區套房',
  property_id: '01JPROPERTY000000000000001',
  name: '小林',
  phone: '0912-345-678',
  email: 'lin@example.com',
  viewing_note: null,
  message: null,
  viewing_at: null,
  viewing_place: null,
  status: 'new',
  contract_id: null,
  contact_purged_at: null,
  created_at: '2026-12-10T02:00:00.000Z',
  ...patch,
});

const render = (inquiries: Inquiry[]) => renderToStaticMarkup(createElement(InquiryList, { inquiries }));

describe('詢問列表', () => {
  const html = render([
    inquiry(),
    inquiry({ id: '01JINQUIRY00000000000000A2', name: null, phone: null, email: null, status: 'closed', contact_purged_at: '2026-12-11T00:00:00.000Z' }),
    inquiry({ id: '01JINQUIRY00000000000000A3', name: '王小姐', status: 'drafted', contract_id: 'C1', viewing_at: '2026-12-20T06:00:00.000Z', viewing_place: '捷運大安站' }),
  ]);

  it('頁首標題等於選單名稱，沒有建立動作', () => {
    expect(html).toContain('<h1 class="type-page-title">詢問</h1>');
    expect(html).not.toContain('ant-btn-primary');
  });

  it('欄位：收到時間、租屋刊登、詢問的人、手機、看屋時間、狀態、操作', () => {
    for (const title of ['收到時間', '租屋刊登', '詢問的人', '手機', '看屋時間', '狀態', '操作']) expect(html).toContain(title);
    expect(html).toContain('2026/12/10 10:00');
    expect(html).toContain('大安區套房');
    expect(html).toContain('小林');
    expect(html).toContain('0912-345-678');
  });

  it('已約好的詢問顯示看屋時間，含星期', () => {
    expect(html).toContain('2026/12/20（日）14:00');
  });

  it('每一列有「查看」連結到詳情；操作鈕是 link 小按鈕', () => {
    expect(html).toContain('href="/inquiries/01JINQUIRY00000000000000A1"');
    expect(html).toContain('ant-btn-link');
  });

  it('聯絡資料已刪除：姓名與手機顯示已刪除', () => {
    expect(html).toContain('已刪除');
  });

  it('狀態篩選帶筆數，依序是全部、待聯絡、已聯絡、已擬約、已結束', () => {
    expect(html).toContain('全部 3');
    expect(html).toContain('待聯絡 1');
    expect(html).toContain('已聯絡 0');
    expect(html).toContain('已擬約 1');
    expect(html).toContain('已結束 1');
  });
});

describe('詢問列表的空狀態', () => {
  const html = render([]);

  it('寫出原因與去處，動作是 default 的「前往物件」', () => {
    expect(html).toContain('還沒有人詢問');
    expect(html).toContain('href="/properties"');
    expect(html).toContain('前往物件');
    expect(html).not.toContain('ant-btn-primary');
  });
});
