import { describe, expect, it } from 'vitest';
import {
  NO_LISTING_RIGHT_MESSAGE,
  createListingRequest,
  listingActions,
  listingBody,
  LISTING_TEXT,
  listingFormInitial,
  publishConfirmRows,
  publishListingRequest,
  unlistListingRequest,
  unlistReasonText,
  updateListingRequest,
} from './display';
import type { Listing } from './repository';

// 刊登區塊的畫面規則與請求（#763）。專案沒有 DOM 測試環境，請求用假的 fetch 檢查網址、方法與本文。

const listing = (patch: Partial<Listing> = {}): Listing => ({
  id: '01JLISTING0000000000000001',
  property_id: '01JPROPERTY000000000000001',
  rental_unit_id: '01JUNIT00000000000000001',
  status: 'draft',
  title: '大安區套房',
  description: '近捷運',
  rent: 18000,
  deposit: 36000,
  management_fee: 500,
  available_from: '2027-01-01',
  building_age: 12,
  legal_use: '住宅',
  city: '臺北市',
  district: '大安區',
  public_address: '臺北市大安區',
  property_type: '套房',
  size: 8,
  equipment: [],
  lister_label: '屋主自租',
  marked_lat: null,
  marked_lng: null,
  photo_ids: [],
  published_at: null,
  unlisted_at: null,
  unlisted_reason: null,
  created_at: '2026-12-01T00:00:00.000Z',
  updated_at: '2026-12-01T00:00:00.000Z',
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

describe('刊登可做的動作', () => {
  it('草稿與已下架能發布，不能下架；刊登中能下架，不能發布；三種都能修改', () => {
    expect(listingActions('draft')).toEqual({ publish: true, unlist: false, edit: true });
    expect(listingActions('unlisted')).toEqual({ publish: true, unlist: false, edit: true });
    expect(listingActions('published')).toEqual({ publish: false, unlist: true, edit: true });
  });
});

describe('下架原因', () => {
  it('已下架顯示原因，手動與送簽自動下架的文字不同', () => {
    expect(unlistReasonText(listing({ status: 'unlisted', unlisted_reason: 'manual' }))).toBe('刊登者手動下架');
    expect(unlistReasonText(listing({ status: 'unlisted', unlisted_reason: 'case_signing' }))).toBe('合約送簽，自動下架');
  });

  it('草稿與刊登中沒有下架原因', () => {
    expect(unlistReasonText(listing({ status: 'draft' }))).toBeNull();
    expect(unlistReasonText(listing({ status: 'published' }))).toBeNull();
  });
});

describe('表單值與請求本文', () => {
  it('空的日期與法定用途送 null，沒填的管理費送 0', () => {
    expect(listingBody({ title: '標題', rent: 18000, deposit: 0, available_from: '', legal_use: '' })).toEqual({
      title: '標題',
      description: '',
      rent: 18000,
      deposit: 0,
      management_fee: 0,
      available_from: null,
      building_age: null,
      legal_use: null,
      marked_lat: null,
      marked_lng: null,
    });
  });

  it('修改表單的初始值取自目前的刊登；沒有刊登時管理費預設 0', () => {
    expect(listingFormInitial(listing())).toMatchObject({ title: '大安區套房', rent: 18000, deposit: 36000, available_from: '2027-01-01' });
    expect(listingFormInitial(null)).toEqual({ management_fee: 0 });
  });
});

describe('刊登的請求', () => {
  it('建立：POST 物件的刊登，本文是表單值', async () => {
    const { fetcher, calls } = fakeFetch(201, { data: { id: 'L1' } });
    const result = await createListingRequest('P1', { title: '標題', rent: 20000, deposit: 40000 }, fetcher);
    expect(result).toEqual({ ok: true, data: { id: 'L1' } });
    expect(calls[0].url).toBe('/api/properties/P1/listing');
    expect(calls[0].init.method).toBe('POST');
    expect(JSON.parse(calls[0].init.body as string)).toMatchObject({ title: '標題', rent: 20000, deposit: 40000, management_fee: 0 });
  });

  it('修改：PUT 刊登', async () => {
    const { fetcher, calls } = fakeFetch(200, { data: { id: 'L1' } });
    await updateListingRequest('L1', { title: '新標題', rent: 20000, deposit: 40000 }, fetcher);
    expect(calls[0].url).toBe('/api/listings/L1');
    expect(calls[0].init.method).toBe('PUT');
  });

  it('發布與下架：POST，沒有本文', async () => {
    const { fetcher, calls } = fakeFetch(200, { data: { id: 'L1' } });
    await publishListingRequest('L1', undefined, fetcher);
    await unlistListingRequest('L1', fetcher);
    expect(calls.map((c) => [c.url, c.init.method, c.init.body])).toEqual([
      ['/api/listings/L1/publish', 'POST', undefined],
      ['/api/listings/L1/unlist', 'POST', undefined],
    ]);
  });

  it.each([
    ['沒有刊登權', 409, NO_LISTING_RIGHT_MESSAGE, 'lister_not_allowed'],
    ['物件未核對', 409, '物件的所有權通過核對後才能刊登', 'property_not_verified'],
    ['地址讀不到', 409, '物件地址讀不到縣市與鄉鎮市區', 'address_unparsable'],
    ['禁用字串', 400, '刊登不得含「不可設籍」（租賃住宅市場發展及管理條例第 13 條）', undefined],
  ])('被 API 擋下：%s，回傳 API 的訊息原文', async (_name, status, error, code) => {
    const { fetcher } = fakeFetch(status, { error, ...(code ? { code } : {}) });
    const result = await createListingRequest('P1', { title: '標題', rent: 1, deposit: 0 }, fetcher);
    expect(result).toEqual({ ok: false, message: error, ...(code ? { code } : {}) });
  });

  it('網路錯誤與沒有訊息的回應用預設訊息', async () => {
    const broken = (async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch;
    expect(await publishListingRequest('L1', undefined, broken)).toEqual({ ok: false, message: '發布失敗' });
    const { fetcher } = fakeFetch(500, {});
    expect(await unlistListingRequest('L1', fetcher)).toEqual({ ok: false, message: '下架失敗' });
  });
});

describe('沒有刊登權的原因', () => {
  it('不寫「屋主」：業者的物件頁不顯示委託人的身分', () => {
    expect(NO_LISTING_RIGHT_MESSAGE).not.toContain('屋主');
  });

  it('經紀業者發布時帶指定的經紀人', async () => {
    const { fetcher, calls } = fakeFetch(200, { data: { id: 'L1' } });
    await publishListingRequest('L1', 'E1', fetcher);
    expect(JSON.parse(calls[0].init.body as string)).toEqual({ broker_employment_id: 'E1' });
  });
});

// #984：按「發布」前的確認視窗內容。發布讓前台任何人都看得到，所以先列出會公開的內容。
describe('publishConfirmRows', () => {
  const L = { title: '大安區捷運旁兩房', rent: 22000, public_address: '臺北市大安區和平東路' };

  it('列出刊登標題、租金、公開位置', () => {
    expect(publishConfirmRows(L, null)).toEqual([
      ['刊登標題', '大安區捷運旁兩房'],
      ['租金', '$22,000'],
      ['公開位置', '臺北市大安區和平東路'],
    ]);
  });

  it('有指定經紀人時多一列', () => {
    expect(publishConfirmRows(L, '王經紀').at(-1)).toEqual(['指定的經紀人', '王經紀']);
  });

  it('確認視窗的文字：標題、按鈕', () => {
    expect(LISTING_TEXT.publishConfirm).toMatchObject({ title: '確定發布這筆刊登？', ok: '發布', cancel: '取消' });
  });
});
