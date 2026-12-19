// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Inquiry } from '@/lib/inquiries/repository';
import InquiryDetail from './InquiryDetail';

// 詢問詳情（#763）：各狀態的下一步與按鈕、已擬約的合約連結、聯絡資料已刪除的說明。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查。擬約按鈕的請求內容在 src/lib/inquiries/display.test.ts。

// 擬約入口目前隱藏（DRAFT_ENTRY_AVAILABLE 是 false，#903）。這份測試驗證入口接回（#946 到 #948）之後的行為，所以把開關打開。
// 入口隱藏時的行為在 InquiryDetail.draft-hidden.test.ts。
vi.mock('@/lib/contract-draft-entry', () => ({ DRAFT_ENTRY_AVAILABLE: true }));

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
  created_at: '2026-12-10T02:00:00.000Z',
  ...patch,
});

const render = (i: Inquiry, canManage = true) => renderToStaticMarkup(createElement(InquiryDetail, { inquiry: i, canManage }));

describe('詢問詳情：待聯絡', () => {
  const html = render(inquiry());

  it('頁首有姓名、狀態與返回詢問，沒有說明段落', () => {
    expect(html).toContain('小林 的詢問');
    expect(html).toContain('待聯絡');
    expect(html).toContain('返回詢問');
    expect(html).toContain('href="/inquiries"');
  });

  it('詢問內容顯示姓名、手機、Email、看屋時間與留言', () => {
    for (const text of ['0912-345-678', 'lin@example.com', '平日晚上', '可以養貓嗎']) expect(html).toContain(text);
  });

  it('下一步有三個動作：擬約是唯一的 primary，標記已聯絡與已結束是 default', () => {
    expect(html).toContain('用這筆詢問擬約');
    expect(html).toContain('標記已聯絡');
    expect(html).toContain('標記已結束');
    expect(html.match(/ant-btn-primary/g)).toHaveLength(1);
  });

  it('租屋刊登連到物件詳情', () => {
    expect(html).toContain('href="/properties/01JPROPERTY000000000000001"');
  });
});

describe('詢問詳情：已聯絡', () => {
  it('沒有「標記已聯絡」，仍能擬約與結束', () => {
    const html = render(inquiry({ status: 'contacted' }));
    expect(html).not.toContain('標記已聯絡');
    expect(html).toContain('用這筆詢問擬約');
    expect(html).toContain('標記已結束');
  });
});

describe('詢問詳情：已擬約', () => {
  const html = render(inquiry({ status: 'drafted', contract_id: '01JCONTRACT00000000000001' }));

  it('顯示合約連結，沒有擬約與標記按鈕', () => {
    expect(html).toContain('href="/contracts/01JCONTRACT00000000000001"');
    expect(html).toContain('查看合約');
    expect(html).not.toContain('用這筆詢問擬約');
    expect(html).not.toContain('標記已聯絡');
    expect(html).not.toContain('標記已結束');
  });
});

describe('詢問詳情：已結束', () => {
  it('沒有任何動作，下一步寫明沒有待辦', () => {
    const html = render(inquiry({ status: 'closed' }));
    expect(html).toContain('沒有待辦。');
    expect(html).not.toContain('用這筆詢問擬約');
    expect(html).not.toContain('ant-btn-primary');
  });
});

describe('詢問詳情：聯絡資料已刪除', () => {
  const html = render(inquiry({ name: null, phone: null, email: null, viewing_note: null, message: null, contact_purged_at: '2026-12-11T00:00:00.000Z' }));

  it('頁首用編號末碼，欄位顯示已刪除，上方有一個說明 Alert', () => {
    expect(html).toContain('詢問 #00A1B0');
    expect(html).toContain('已刪除');
    expect(html).toContain('聯絡資料已刪除：未擬約的詢問，在刊登下架 90 天後依個資法刪除聯絡資料，所以不能再擬約。');
    expect(html.match(/ant-alert /g)).toHaveLength(1);
  });

  it('沒有擬約與標記動作', () => {
    expect(html).not.toContain('用這筆詢問擬約');
    expect(html).not.toContain('標記已結束');
  });
});

describe('詢問詳情：沒有管理權限', () => {
  it('待聯絡的詢問也沒有動作按鈕', () => {
    const html = render(inquiry(), false);
    expect(html).not.toContain('用這筆詢問擬約');
    expect(html).not.toContain('標記已聯絡');
    expect(html).not.toContain('ant-btn-primary');
  });
});

describe('詢問詳情：看屋（#869）', () => {
  // antd 在兩個中文字的按鈕中間加一個空白
  const RESCHEDULE = /<span>改 ?期<\/span>/;
  const booked = { status: 'contacted', viewing_at: '2099-12-20T06:00:00.000Z', viewing_place: '捷運大安站 2 號出口' } as const;

  it('還沒約定：有時間與地點欄位，送出前寫明會寄信給承租人；擬約仍是唯一的 primary', () => {
    const html = render(inquiry());
    expect(html).toContain('type="datetime-local"');
    expect(html).toContain('會合地點');
    expect(html).toContain('平台會寄信給承租人（lin@example.com），寄出後不能收回。');
    expect(html).toContain('記下並寄信給承租人');
    expect(html).not.toContain('取消看屋');
    expect(html.match(/ant-btn-primary/g)).toHaveLength(1);
  });

  it('已約定：下一步顯示看屋時間與地點，旁邊能改期與取消，不再顯示空白欄位', () => {
    const html = render(inquiry(booked));
    expect(html).toContain('2099/12/20（日）14:00 看屋');
    expect(html).toContain('會合地點：捷運大安站 2 號出口');
    expect(html).toMatch(RESCHEDULE);
    expect(html).toContain('取消看屋');
    expect(html).not.toContain('type="datetime-local"');
    expect(html.match(/ant-btn-primary/g)).toHaveLength(1);
  });

  it('看屋時間已過：下一步回到擬約或結束，能改期，不能取消', () => {
    const html = render(inquiry({ ...booked, viewing_at: '2020-12-20T06:00:00.000Z' }));
    expect(html).toContain('擬約或結束這筆詢問');
    expect(html).toMatch(RESCHEDULE);
    expect(html).not.toContain('取消看屋');
  });

  it('已擬約、已結束或沒有管理權限：看得到時間，不能改', () => {
    for (const html of [render(inquiry({ ...booked, status: 'drafted', contract_id: 'C1' })), render(inquiry({ ...booked, status: 'closed' })), render(inquiry(booked), false)]) {
      expect(html).toContain('2099/12/20（日）14:00');
      expect(html).not.toMatch(RESCHEDULE);
      expect(html).not.toContain('取消看屋');
    }
  });

  it('已結束而且沒有約過，或聯絡資料已刪除：沒有看屋卡片', () => {
    expect(render(inquiry({ status: 'closed' }))).not.toContain('會合地點');
    expect(render(inquiry({ name: null, phone: null, email: null, contact_purged_at: '2026-12-11T00:00:00.000Z' }))).not.toContain('會合地點');
  });
});
