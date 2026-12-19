import { describe, expect, it, vi } from 'vitest';

// 擬約入口目前隱藏（#903）。這份測試驗證入口接回（#946 到 #948）之後的行為，所以把開關打開。入口隱藏時的下一步在 display.draft-hidden.test.ts。
vi.mock('../contract-draft-entry', () => ({ DRAFT_ENTRY_AVAILABLE: true }));

import {
  cancelViewingRequest,
  draftEditHref,
  draftFromInquiryRequest,
  draftRequestBody,
  inquiryNextStep,
  inquiryTitle,
  setInquiryStatusRequest,
  setViewingRequest,
  viewingResultMessage,
} from './display';
import type { Inquiry } from './repository';

// 詢問頁的下一步、標題與請求（#763）。

const ID = '01J00000000000000000000ABC';

const inquiry = (patch: Partial<Inquiry> = {}): Inquiry => ({
  id: ID,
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

function fakeFetch(status: number, body: unknown) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  return { fetcher, calls };
}

describe('詢問詳情的下一步', () => {
  it('待聯絡：能擬約、標記已聯絡、標記已結束', () => {
    expect(inquiryNextStep(inquiry({ status: 'new' }), true).actions).toEqual({ draft: true, contacted: true, closed: true, contract: false });
  });

  it('已聯絡：能擬約與結束，不再有標記已聯絡', () => {
    expect(inquiryNextStep(inquiry({ status: 'contacted' }), true).actions).toEqual({ draft: true, contacted: false, closed: true, contract: false });
  });

  it('已擬約：只有合約連結', () => {
    const next = inquiryNextStep(inquiry({ status: 'drafted', contract_id: 'C1' }), true);
    expect(next.actions).toEqual({ draft: false, contacted: false, closed: false, contract: true });
  });

  it('已結束：沒有動作，寫明沒有待辦', () => {
    const next = inquiryNextStep(inquiry({ status: 'closed' }), true);
    expect(next.actions).toEqual({ draft: false, contacted: false, closed: false, contract: false });
    expect(next.detail).toBe('沒有待辦。');
  });

  it('聯絡資料已刪除：沒有動作，標題說明不能擬約', () => {
    const next = inquiryNextStep(inquiry({ status: 'new', name: null, contact_purged_at: '2026-12-11T00:00:00.000Z' }), true);
    expect(next.headline).toBe('聯絡資料已刪除，不能擬約');
    expect(next.actions).toEqual({ draft: false, contacted: false, closed: false, contract: false });
  });

  it('沒有管理權限：待聯絡與已聯絡也沒有動作', () => {
    for (const status of ['new', 'contacted'] as const) {
      expect(inquiryNextStep(inquiry({ status }), false).actions).toEqual({ draft: false, contacted: false, closed: false, contract: false });
    }
  });
});

describe('詢問的標題', () => {
  it('有姓名用姓名，聯絡資料已刪除用編號末碼', () => {
    expect(inquiryTitle(inquiry())).toBe('小林 的詢問');
    expect(inquiryTitle(inquiry({ name: null }))).toBe(`詢問 #${ID.slice(-6)}`);
  });
});

describe('擬約的請求', () => {
  it('本文是物件、租賃案件與詢問，不帶承租人資料（由伺服端依詢問帶入姓名、Email、手機）', () => {
    expect(draftRequestBody(inquiry())).toEqual({ property_id: '01JPROPERTY000000000000001', case_kind: 'lease', inquiry_id: ID });
  });

  it('POST /api/contracts，成功後回傳合約編號；進入合約的編輯頁', async () => {
    const { fetcher, calls } = fakeFetch(201, { data: { id: 'C1', case_id: 'K1', case_kind: 'lease' } });
    const result = await draftFromInquiryRequest(inquiry(), fetcher);
    expect(calls[0].url).toBe('/api/contracts');
    expect(calls[0].init.method).toBe('POST');
    expect(JSON.parse(calls[0].init.body as string)).toEqual({ property_id: '01JPROPERTY000000000000001', case_kind: 'lease', inquiry_id: ID });
    expect(result).toEqual({ ok: true, data: { id: 'C1', case_id: 'K1', case_kind: 'lease' } });
    expect(draftEditHref('C1')).toBe('/contracts/C1/edit');
  });

  it('被擋下時回傳 API 的訊息與代碼', async () => {
    const { fetcher } = fakeFetch(409, { error: '這筆詢問不能用來擬約', code: 'inquiry_invalid' });
    expect(await draftFromInquiryRequest(inquiry(), fetcher)).toEqual({ ok: false, message: '這筆詢問不能用來擬約', code: 'inquiry_invalid' });
  });
});

describe('標記狀態的請求', () => {
  it('PATCH 詢問，本文只有狀態', async () => {
    const { fetcher, calls } = fakeFetch(200, { data: { id: ID, status: 'contacted' } });
    await setInquiryStatusRequest(ID, 'contacted', fetcher);
    await setInquiryStatusRequest(ID, 'closed', fetcher);
    expect(calls.map((c) => [c.url, c.init.method, JSON.parse(c.init.body as string)])).toEqual([
      [`/api/inquiries/${ID}`, 'PATCH', { status: 'contacted' }],
      [`/api/inquiries/${ID}`, 'PATCH', { status: 'closed' }],
    ]);
  });
});

describe('看屋時間的請求與結果訊息（#869）', () => {
  it('記下用 PUT 帶時間與地點，取消用 DELETE 不帶本文', async () => {
    const { fetcher, calls } = fakeFetch(200, { data: { id: ID, change: 'set', mail: 'sent' } });
    const input = { viewing_at: '2030-12-20T06:00:00.000Z', viewing_place: '捷運大安站' };
    await setViewingRequest(ID, input, fetcher);
    await cancelViewingRequest(ID, fetcher);
    expect(calls.map((c) => [c.url, c.init.method, c.init.body])).toEqual([
      [`/api/inquiries/${ID}/viewing`, 'PUT', JSON.stringify(input)],
      [`/api/inquiries/${ID}/viewing`, 'DELETE', undefined],
    ]);
  });

  it('信沒有寄出時如實說明，並請刊登者直接通知', () => {
    expect(viewingResultMessage({ change: 'set', mail: 'sent' })).toEqual({ type: 'success', text: '已記下看屋時間，信已寄給承租人' });
    expect(viewingResultMessage({ change: 'cancelled', mail: 'not_sent' })).toEqual({ type: 'warning', text: '已取消看屋，但信沒有寄給承租人。請直接聯絡承租人' });
    expect(viewingResultMessage({ change: 'none', mail: 'none' })).toEqual({ type: 'info', text: '看屋時間與地點沒有變，沒有寄信' });
  });
});
