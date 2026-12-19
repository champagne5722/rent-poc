// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AssetListingView } from '@/lib/asset-detail/listing';
import type { Listing } from '@/lib/listings/repository';
import { readRepoFile } from '@/lib/ui-structure/source-scan';
import ListingSection from './ListingSection';

// 資產詳情的刊登區（#965）：刊登狀態、建立、修改、照片、發布、下架。能做的才有按鈕，不能做的寫原因。

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => undefined }) }));

const PLACE = { area: '臺北市大安區', suggestion: null };
const LISTING: Listing = {
  id: 'L1',
  property_id: 'P1',
  rental_unit_id: 'U1',
  status: 'draft',
  title: '大安區捷運旁兩房',
  description: '採光good',
  rent: 22000,
  deposit: 44000,
  management_fee: 1500,
  available_from: '2027-01-03',
  building_age: 20,
  legal_use: '住宅',
  city: '臺北市',
  district: '大安區',
  public_address: '臺北市大安區和平東路',
  property_type: '公寓',
  size: 25,
  equipment: [],
  lister_label: '屋主自租',
  marked_lat: 25.02,
  marked_lng: 121.54,
  photo_ids: ['PH1', 'PH2'],
  published_at: null,
  unlisted_at: null,
  unlisted_reason: null,
  created_at: '2026-12-01T00:00:00.000Z',
  updated_at: '2026-12-01T00:00:00.000Z',
};
const VIEW: AssetListingView = { propertyId: 'P1', listing: null, canEdit: true, canPublish: true, canRemovePhotos: true, blockedReason: null, brokers: null, place: PLACE };
const render = (over: Partial<AssetListingView> = {}) => renderToStaticMarkup(createElement(ListingSection, { view: { ...VIEW, ...over } }));
const text = (html: string) => html.replace(/<[^>]+>/g, '|');
const buttons = (html: string) => (html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g) ?? []).map((b) => b.replace(/<[^>]+>/g, '').trim());

describe('刊登區', () => {
  it('還沒有刊登、能建立：寫狀態與一顆「建立刊登」，沒有修改、發布、下架', () => {
    const html = render();
    expect(text(html)).toContain('還沒有刊登');
    expect(buttons(html)).toEqual(['建立刊登']);
  });

  it('不得刊登（包租或委託租賃案件還沒生效）：寫原因，沒有任何會失敗的按鈕', () => {
    const reason = '這個物件是經申請持有的。包租案件或委託租賃案件生效後，才能刊登';
    const html = render({ canEdit: false, canPublish: false, canRemovePhotos: false, blockedReason: reason });
    expect(text(html)).toContain(reason);
    expect(buttons(html)).toEqual([]);
    expect(html).not.toContain('<input');
  });

  it('草稿：寫狀態與內容；有修改與發布，沒有下架', () => {
    const html = render({ listing: LISTING });
    const t = text(html);
    expect(t).toContain('|草稿|');
    for (const s of ['大安區捷運旁兩房', '$22,000', '$44,000', '$1,500', '2027-01-03', '20 年', '住宅', '已標位置', '屋主自租']) expect(t, s).toContain(s);
    expect(buttons(html)).toEqual(expect.arrayContaining(['修改', '發布']));
    expect(buttons(html)).not.toContain('下架');
  });

  it('刊登中：有修改與下架，沒有發布', () => {
    const b = buttons(render({ listing: { ...LISTING, status: 'published', published_at: '2026-12-05T00:00:00.000Z' } }));
    expect(b).toEqual(expect.arrayContaining(['修改', '下架']));
    expect(b).not.toContain('發布');
  });

  it('已下架：寫下架原因，能再發布', () => {
    const html = render({ listing: { ...LISTING, status: 'unlisted', unlisted_at: '2026-12-06T00:00:00.000Z', unlisted_reason: 'case_signing' } });
    expect(text(html)).toContain('合約送簽，自動下架');
    expect(buttons(html)).toContain('發布');
  });

  it('沒有標位置：寫提醒，標好位置後才能發布', () => {
    expect(text(render({ listing: { ...LISTING, marked_lat: null, marked_lng: null } }))).toContain('標好位置後才能發布');
  });

  describe('發布按鈕：條件不齊時停用並寫原因（#985）', () => {
    const publishButton = (html: string) => html.match(/<button\b[^>]*>(?:(?!<\/button>)[\s\S])*?發布<\/button>/)?.[0] ?? '';
    const reasonCount = (html: string, reason: string) => html.split(reason).length - 1;
    const NO_LOCATION = '標好位置後才能發布';
    const NO_AREA = '物件地址讀不到縣市與鄉鎮市區';

    it('沒標位置：按鈕停用，旁邊寫原因，原因只出現一次', () => {
      const html = render({ listing: { ...LISTING, marked_lat: null, marked_lng: null } });
      expect(publishButton(html)).toMatch(/disabled=""/);
      expect(reasonCount(text(html), NO_LOCATION)).toBe(1);
      // 原因在按鈕所在的標題列，用 aria-describedby 連到按鈕
      const id = publishButton(html).match(/aria-describedby="([^"]+)"/)?.[1];
      expect(id).toBeTruthy();
      expect(html).toMatch(new RegExp(`id="${id}"[^>]*>[^<]*${NO_LOCATION}`));
    });

    it('物件地址讀不到縣市區：按鈕停用，旁邊寫原因', () => {
      const html = render({ listing: LISTING, place: { area: null, suggestion: null } });
      expect(publishButton(html)).toMatch(/disabled=""/);
      expect(text(html)).toContain(NO_AREA);
    });

    it('條件補齊後按鈕恢復可按，沒有原因文字', () => {
      const html = render({ listing: LISTING });
      expect(publishButton(html)).not.toMatch(/disabled=""/);
      expect(publishButton(html)).not.toContain('aria-describedby');
      expect(text(html)).not.toContain(NO_LOCATION);
      expect(text(html)).not.toContain(NO_AREA);
    });

    it('刊登中沒有發布按鈕，沒標位置仍寫「不會出現在地圖上」的提醒', () => {
      const html = render({ listing: { ...LISTING, status: 'published', marked_lat: null, marked_lng: null } });
      expect(buttons(html)).not.toContain('發布');
      expect(text(html)).toContain('不會出現在地圖上');
    });
  });

  it('單位已出租：草稿能修改，不給發布，寫原因', () => {
    const html = render({ listing: LISTING, canPublish: false, blockedReason: '這個租賃單位有簽署中或生效中的租約，不能刊登' });
    expect(text(html)).toContain('有簽署中或生效中的租約，不能刊登');
    expect(buttons(html)).toContain('修改');
    expect(buttons(html)).not.toContain('發布');
  });

  it('經紀業者發布前要指定經紀人；刊登中或不必指定時沒有這個欄位', () => {
    const brokers = [{ employmentId: 'E1', name: '王經紀' }];
    const html = render({ listing: LISTING, brokers });
    expect(html).toContain('廣告稿的經紀人');
    expect(html).toContain('王經紀');
    expect(render({ listing: LISTING })).not.toContain('廣告稿的經紀人');
    expect(render({ listing: { ...LISTING, status: 'published' }, brokers })).not.toContain('廣告稿的經紀人');
  });

  it('沒有可簽章的經紀人時，說明要先到執業主體頁完成人員的核對，發布停用', () => {
    const html = render({ listing: LISTING, brokers: [] });
    expect(text(html)).toContain('目前沒有可簽章的經紀人');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>[\s\S]*?發布/);
  });

  describe('照片', () => {
    it('寫張數；第一張是封面；能新增、設為封面、移除', () => {
      const html = render({ listing: LISTING });
      expect(text(html)).toContain('照片（2 / 10）');
      expect(html).toContain('/api/listings/L1/photos/PH1');
      expect(text(html)).toContain('|封面|');
      expect(html).toContain('設為封面：第 2 張照片');
      expect(html).toContain('移除：第 1 張照片');
      expect(html).toContain('type="file"');
    });

    it('不能刊登時不能新增與設封面，但仍然能移除', () => {
      const html = render({ listing: LISTING, canEdit: false, canPublish: false, blockedReason: '物件已封存，不能刊登' });
      expect(html).not.toContain('type="file"');
      expect(html).not.toContain('設為封面');
      expect(html).toContain('移除：第 1 張照片');
    });

    it('沒有照片時寫前台會顯示什麼；滿 10 張時不能再新增', () => {
      expect(text(render({ listing: { ...LISTING, photo_ids: [] } }))).toContain('前台會顯示「刊登者尚未提供照片」');
      const full = render({ listing: { ...LISTING, photo_ids: Array.from({ length: 10 }, (_, i) => `PH${i}`) } });
      expect(full).not.toContain('type="file"');
      expect(text(full)).toContain('已有 10 張');
    });
  });

  it('刊登區（含照片）只有一個 role=status 的即時區，不在照片區另設一個', () => {
    const html = render({ listing: LISTING });
    expect(html.match(/role="status"/g)).toHaveLength(1);
  });

  it('新版元件：不用 antd', () => {
    for (const f of ['ListingSection', 'ListingForm', 'ListingPhotos', 'LocationPicker']) {
      expect(readRepoFile(`src/components/asset-detail/${f}.tsx`), f).not.toMatch(/from '(antd|@ant-design)/);
    }
  });
});
