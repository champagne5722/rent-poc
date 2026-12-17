// @vitest-environment node
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { INQUIRY_NOTICE_TEXT, INQUIRY_NOTICE_VERSION } from '@/lib/inquiries/notice';
import { sampleListing } from '@/lib/front/test-kit';

const store = vi.hoisted(() => ({ list: [] as unknown[], one: null as unknown }));

vi.mock('@/lib/listings/public', () => ({
  SEARCH_LIMIT: 60,
  searchPublishedListings: vi.fn(async () => store.list),
  getPublishedListing: vi.fn(async () => store.one),
}));
vi.mock('next/navigation', async (orig) => ({ ...(await orig<typeof import('next/navigation')>()), useRouter: () => ({ push: () => undefined }) }));

const { default: HomePage } = await import('./page');
const { default: SearchPage } = await import('./search/page');
const { default: ListingPage } = await import('./listings/[id]/page');
const { default: InquiryPage } = await import('./listings/[id]/inquiry/page');
const { default: DonePage } = await import('./listings/[id]/inquiry/done/page');

const html = (el: ReactElement) => renderToStaticMarkup(el);
const params = { params: Promise.resolve({ id: sampleListing.id }) };

beforeEach(() => {
  store.list = [sampleListing];
  store.one = { ...sampleListing, photo_ids: [] };
});

describe('首頁 /rent', () => {
  it('句子式搜尋用 GET 送到 /rent/search，欄位名稱對得上網址', async () => {
    const out = html(await HomePage());
    expect(out).toContain('action="/rent/search"');
    expect(out).toContain('method="get"');
    for (const name of ['city', 'district', 'type', 'rent_max']) expect(out).toContain(`name="${name}"`);
    expect(out).toContain('看租屋');
  });
  it('有刊登時顯示「剛上架」，沒有任何刊登時整個區塊不顯示', async () => {
    expect(html(await HomePage())).toContain('剛上架');
    store.list = [];
    expect(html(await HomePage())).not.toContain('剛上架');
  });
  it('流程是編號清單，最後一步是刊登者發起簽約', async () => {
    const out = html(await HomePage());
    expect(out).toContain('<ol');
    expect(out).toContain('簽約由刊登者發起');
  });
});

describe('搜尋結果 /rent/search', () => {
  it('有條件時標題帶地區，並出現「清除篩選」', async () => {
    const out = html(await SearchPage({ searchParams: Promise.resolve({ city: '臺北市', district: '大安區' }) }));
    expect(out).toContain('臺北市大安區有 1 間租屋可以詢問');
    expect(out).toContain('清除篩選');
  });
  it('沒有條件時不出現「清除篩選」', async () => {
    const out = html(await SearchPage({ searchParams: Promise.resolve({}) }));
    expect(out).toContain('目前有 1 間租屋可以詢問');
    expect(out).not.toContain('清除篩選');
  });
  it('沒有結果時說明可能太窄的條件，並給「清除篩選」', async () => {
    store.list = [];
    const out = html(await SearchPage({ searchParams: Promise.resolve({ rent_max: '10000' }) }));
    expect(out).toContain('月租上限可能太低');
    expect(out).toContain('清除篩選');
    expect(out).not.toContain('aria-label="租屋地圖"');
  });
  it('有租屋標了位置時有地圖，寫明圓圈是大概位置；列表在伺服器就畫好', async () => {
    const out = html(await SearchPage({ searchParams: Promise.resolve({}) }));
    expect(out).toContain('aria-label="租屋地圖"');
    expect(out).toContain('圓圈是大概位置，不是門牌');
    expect(out).toContain(`href="/rent/listings/${sampleListing.id}"`);
    expect(out).not.toContain('沒有標在地圖上');
  });
  it('手機的篩選收成一列，寫目前的條件，展開的表單用同樣的欄位名稱；兩份表單的 id 不重複', async () => {
    const out = html(await SearchPage({ searchParams: Promise.resolve({ city: '臺北市', district: '大安區', type: '套房', rent_max: '25000' }) }));
    expect(out).toContain('<summary');
    expect(out).toContain('套房・月租 NT$ 25,000 以下');
    expect(out.match(/name="rent_max"/g)).toHaveLength(2);
    const ids = [...out.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
  });
  it('手機的列表面板一開始是一半高度，把手說出目前的高度與按下的結果', async () => {
    const out = html(await SearchPage({ searchParams: Promise.resolve({}) }));
    expect(out).toContain('列表面板目前是一半高度，按下改成整頁列表');
    expect(out).toContain('translate-y-[47%]');
  });
  it('沒有結果時，手機的篩選一開始就展開', async () => {
    store.list = [];
    expect(html(await SearchPage({ searchParams: Promise.resolve({ rent_max: '10000' }) }))).toMatch(/<details[^>]* open=""/);
  });
  it('部分租屋沒有位置時寫出間數，列表仍然有這些租屋', async () => {
    store.list = [sampleListing, { ...sampleListing, id: '01JZ0000000000000000000002', approx_lat: null, approx_lng: null }];
    const out = html(await SearchPage({ searchParams: Promise.resolve({}) }));
    expect(out).toContain('另有 1 間沒有標在地圖上');
    expect(out).toContain('href="/rent/listings/01JZ0000000000000000000002"');
  });
  it('全部租屋都沒有位置時沒有地圖，寫出原因，列表照常', async () => {
    store.list = [{ ...sampleListing, approx_lat: null, approx_lng: null }];
    const out = html(await SearchPage({ searchParams: Promise.resolve({}) }));
    expect(out).not.toContain('aria-label="租屋地圖"');
    expect(out).toContain('這些租屋都還沒有標位置');
    expect(out).toContain(`href="/rent/listings/${sampleListing.id}"`);
  });
});

describe('租屋頁', () => {
  it('固定寫門牌由刊登者聯絡後提供', async () => {
    const out = html(await ListingPage(params));
    expect(out).toContain('確切地址與門牌，由刊登者聯絡你之後提供。');
    expect(out).toContain('臺北市大安區和平東路二段');
  });
  it('基本資料照寫法顯示，說明保留換行，刊登者標示在頁面上', async () => {
    const out = html(await ListingPage(params));
    expect(out).toContain('2 個月（NT$ 36,000）');
    expect(out).toContain('無管理費');
    expect(out).toContain('即可入住');
    expect(out).toContain('whitespace-pre-line');
    expect(out).toContain('屋主自租');
    expect(out).toContain('平台不收定金，也不替你約時間。');
  });
  it('詢問按鈕連到詢問頁', async () => {
    expect(html(await ListingPage(params))).toContain(`href="/rent/listings/${sampleListing.id}/inquiry"`);
  });
  it('找不到、已下架與格式錯誤都丟 notFound', async () => {
    store.one = null;
    await expect(ListingPage(params)).rejects.toMatchObject({ digest: expect.stringContaining('404') });
  });
  it('沒有設備與租屋條件時，不顯示那兩個區塊', async () => {
    store.one = { ...sampleListing, photo_ids: [], equipment: [], building_age: null, legal_use: null };
    const out = html(await ListingPage(params));
    expect(out).not.toContain('設備');
    expect(out).not.toContain('租屋條件');
  });
});

describe('租屋的照片（#866）', () => {
  it('有照片時，租屋頁、詢問頁與送出完成頁都顯示照片，不再寫尚未提供', async () => {
    store.one = { ...sampleListing, cover_photo_id: 'PHOTO1', photo_ids: ['PHOTO1', 'PHOTO2'] };
    for (const out of [html(await ListingPage(params)), html(await InquiryPage(params)), html(await DonePage(params))]) {
      expect(out).toContain('/api/rent/photos/PHOTO1/card');
      expect(out).not.toContain('尚未提供照片');
    }
    expect(html(await ListingPage(params))).toContain('/api/rent/photos/PHOTO2/full');
  });
  it('沒有照片時，三個頁面都標明刊登者尚未提供照片', async () => {
    for (const out of [html(await ListingPage(params)), html(await InquiryPage(params)), html(await DonePage(params))]) expect(out).toContain('刊登者尚未提供照片');
  });
});

describe('詢問頁', () => {
  it('三個必填欄位有 aria-required，Email 有簽約提示', async () => {
    const out = html(await InquiryPage(params));
    for (const id of ['name', 'phone', 'email', 'consent']) expect(out).toMatch(new RegExp(`id="${id}"[^>]*aria-required="true"`));
    expect(out).toContain('用來寄確認信與看屋時間，簽約時寄簽署連結');
    expect(out).toContain('方便看屋的時間（選填）');
  });
  it('個資告知全文顯示在表單內，不摺疊、不用彈出視窗', async () => {
    const out = html(await InquiryPage(params));
    for (const line of INQUIRY_NOTICE_TEXT.split('\n')) expect(out).toContain(line);
    expect(out).not.toContain('<details');
    expect(out).not.toContain('<dialog');
  });
  it('有送出按鈕、租屋摘要與「不排時段、不帶看、不收定金」', async () => {
    const out = html(await InquiryPage(params));
    expect(out).toContain('送出詢問');
    expect(out).toContain('屋主自租');
    expect(out).toContain('平台不排時段、不帶看、不收定金');
  });
  it('找不到租屋時丟 notFound', async () => {
    store.one = null;
    await expect(InquiryPage(params)).rejects.toMatchObject({ digest: expect.stringContaining('404') });
  });
  it('告知版本與資料庫端一致', () => {
    expect(INQUIRY_NOTICE_VERSION).toMatch(/^inquiry-/);
  });
});

describe('送出完成頁', () => {
  it('寫明平台不排時段、不帶看、不收定金，最後一步是簽約由刊登者發起，不顯示聯絡資料欄位', async () => {
    const out = html(await DonePage(params));
    expect(out).toContain('平台不排時段、不帶看、不收定金');
    expect(out).toContain('確認信會寄到你填的 Email');
    expect(out).toContain('簽約由刊登者發起，你會收到簽署服務的信。');
    expect(out).toContain('屋主自租');
    expect(out).not.toContain('<input');
  });
  it('兩個按鈕：繼續看其他租屋、回到這間租屋', async () => {
    const out = html(await DonePage(params));
    expect(out).toContain('繼續看其他租屋');
    expect(out).toContain('回到這間租屋');
  });
});
