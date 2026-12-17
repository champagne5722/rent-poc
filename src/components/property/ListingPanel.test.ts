// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { App as AntApp } from 'antd';
import { describe, expect, it, vi } from 'vitest';
import type { Listing } from '@/lib/listings/repository';
import ListingPanel from './ListingPanel';
import LocationPicker from './LocationPicker';

// 物件詳情的刊登區（#763）：沒有刊登、草稿、刊登中、已下架（手動與送簽自動）與唯讀。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查。antd 的按鈕在兩個中文字之間插入空白，所以標記是「修 改」「發 布」「下 架」。

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
  usePathname: () => '/properties/P1',
}));

const listing = (patch: Partial<Listing> = {}): Listing => ({
  id: '01JLISTING0000000000000001',
  property_id: 'P1',
  rental_unit_id: 'U1',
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

const render = (current: Listing | null, canManage = true, blockedReason: string | null = null, canRemovePhotos?: boolean) =>
  renderToStaticMarkup(createElement(AntApp, null, createElement(ListingPanel, { propertyId: 'P1', place: { area: '臺北市大安區', suggestion: null }, listing: current, canManage, canRemovePhotos, blockedReason })));

describe('刊登區：沒有刊登', () => {
  it('卡片標題是刊登，空狀態寫原因與下一步，動作是 default 的「建立刊登」', () => {
    const html = render(null);
    expect(html).toContain('刊登');
    expect(html).toContain('這個物件還沒有刊登');
    expect(html).toContain('<span>建立刊登</span>');
    expect(html).not.toContain('ant-btn-primary');
  });

  it('沒有管理權限：只寫原因，不放動作', () => {
    const html = render(null, false);
    expect(html).toContain('這個物件沒有刊登，目前的狀態也不能建立刊登。');
    expect(html).not.toContain('建立刊登</span>');
  });
});

describe('刊登區：草稿', () => {
  const html = render(listing({ status: 'draft' }));

  it('顯示狀態與內容', () => {
    expect(html).toContain('草稿');
    expect(html).toContain('大安區套房');
    expect(html).toContain('$18,000');
    expect(html).toContain('$36,000');
    expect(html).toContain('2027-01-01');
    expect(html).toContain('屋主自租');
  });

  it('有修改與發布，沒有下架，沒有 primary', () => {
    expect(html).toContain('<span>修 改</span>');
    expect(html).toContain('<span>發 布</span>');
    expect(html).not.toContain('<span>下 架</span>');
    expect(html).not.toContain('ant-btn-primary');
  });
});

describe('刊登區：刊登中', () => {
  const html = render(listing({ status: 'published', published_at: '2026-12-02T02:00:00.000Z' }));

  it('顯示刊登中與發布時間，有修改與下架，沒有發布', () => {
    expect(html).toContain('刊登中');
    expect(html).toContain('發布時間');
    expect(html).toContain('<span>修 改</span>');
    expect(html).toContain('<span>下 架</span>');
    expect(html).not.toContain('<span>發 布</span>');
  });
});

describe('刊登區：已下架', () => {
  it('手動下架：顯示原因，能再發布，沒有下架', () => {
    const html = render(listing({ status: 'unlisted', unlisted_reason: 'manual', unlisted_at: '2026-12-05T02:00:00.000Z' }));
    expect(html).toContain('已下架');
    expect(html).toContain('刊登者手動下架');
    expect(html).toContain('下架時間');
    expect(html).toContain('<span>發 布</span>');
    expect(html).not.toContain('<span>下 架</span>');
  });

  it('送簽自動下架：顯示送簽的原因', () => {
    const html = render(listing({ status: 'unlisted', unlisted_reason: 'case_signing', unlisted_at: '2026-12-05T02:00:00.000Z' }));
    expect(html).toContain('合約送簽，自動下架');
  });
});

describe('刊登區：唯讀', () => {
  it('沒有管理權限：顯示內容與狀態，沒有任何動作按鈕', () => {
    const html = render(listing({ status: 'published' }), false);
    expect(html).toContain('刊登中');
    expect(html).toContain('大安區套房');
    expect(html).not.toContain('<span>修 改</span>');
    expect(html).not.toContain('<span>發 布</span>');
    expect(html).not.toContain('<span>下 架</span>');
  });
});

describe('刊登區：組織或物件不能刊登', () => {
  const reason = 'Phase 1 只開放屋主刊登自己的物件';

  it('沒有刊登：空狀態只寫原因，沒有建立刊登', () => {
    const html = render(null, true, reason);
    expect(html).toContain(reason);
    expect(html).not.toContain('建立刊登</span>');
    expect(html).not.toContain('ant-btn');
  });

  it('已有刊登：顯示內容與一句原因，沒有修改、發布、下架', () => {
    const html = render(listing({ status: 'published' }), true, reason);
    expect(html).toContain('大安區套房');
    expect(html).toContain(reason);
    expect(html).not.toContain('<span>修 改</span>');
    expect(html).not.toContain('<span>下 架</span>');
  });
});

describe('刊登區：位置（#823）', () => {
  const at = { marked_lat: 25.0337, marked_lng: 121.5434 };
  it('標好位置時只寫已標位置，不提醒，也不顯示座標', () => {
    const html = render(listing({ status: 'published', published_at: '2026-12-02T02:00:00.000Z', ...at }));
    expect(html).toContain('已標位置');
    expect(html).not.toContain('還沒有標位置');
    expect(html).not.toContain('25.0337');
  });
  it('刊登中沒有位置時提醒不會出現在地圖上，仍然能修改與下架', () => {
    const html = render(listing({ status: 'published', published_at: '2026-12-02T02:00:00.000Z' }));
    expect(html).toContain('這筆刊登還沒有標位置，不會出現在地圖上');
    expect(html).toContain('<span>下 架</span>');
  });
  it('草稿沒有位置時提醒標好才能發布', () => {
    expect(render(listing())).toContain('標好位置後才能發布');
  });
});

describe('刊登區：照片（#866）', () => {
  const photo_ids = ['01JPHOTO00000000000000000A', '01JPHOTO00000000000000000B'];

  it('還沒有照片：提醒前台會顯示什麼，寫出不要拍到門牌，有新增照片；仍然能發布', () => {
    const html = render(listing());
    expect(html).toContain('這筆刊登還沒有照片');
    expect(html).toContain('不要拍到門牌、人臉與文件');
    expect(html).toContain('新增照片');
    expect(html).toContain('<span>發 布</span>');
  });

  it('有照片：第一張標成封面，其餘能設為封面，每張都能移除', () => {
    const html = render(listing({ photo_ids }));
    expect(html).toContain('照片（2 / 10）');
    expect(html).toContain('alt="第 1 張照片，封面"');
    expect(html).not.toContain('aria-label="設為封面：第 1 張照片"');
    expect(html).toContain('aria-label="設為封面：第 2 張照片"');
    expect(html.match(/aria-label="移除：/g)).toHaveLength(2);
    expect(html).not.toContain('還沒有照片');
  });

  it('滿 10 張：不再有新增照片，寫出怎麼才能再新增', () => {
    const html = render(listing({ photo_ids: Array.from({ length: 10 }, (_, i) => `P${i}`) }));
    expect(html).not.toContain('新增照片');
    expect(html).toContain('移除後才能再新增');
  });

  it('物件已封存但有管理權限：不能新增與設為封面，仍然能移除拍到門牌的照片', () => {
    const html = render(listing({ status: 'published', photo_ids }), false, null, true);
    expect(html.match(/aria-label="移除：/g)).toHaveLength(2);
    expect(html).not.toContain('新增照片');
    expect(html).not.toContain('設為封面');
  });

  it('唯讀：看得到照片，沒有新增、設為封面與移除', () => {
    const html = render(listing({ photo_ids }), false);
    expect(html).toContain('/api/listings/01JLISTING0000000000000001/photos/01JPHOTO00000000000000000A');
    for (const action of ['新增照片', '設為封面', '移除']) expect(html).not.toContain(action);
  });
});

describe('標位置的欄位', () => {
  const picker = (props: Partial<Parameters<typeof LocationPicker>[0]>) =>
    renderToStaticMarkup(createElement(LocationPicker, { area: '臺北市大安區', suggestion: null, ...props }));
  it('還沒有標時寫怎麼標，並有不用滑鼠的「標在地圖中心」', () => {
    const html = picker({});
    expect(html).toContain('在地圖上點一下租屋的位置');
    expect(html).toContain('標在地圖中心');
    expect(html).not.toContain('使用這個位置</span>');
  });
  it('物件有座標時只是建議，要按「使用這個位置」才算標好', () => {
    const html = picker({ suggestion: { lat: 25.03, lng: 121.54 } });
    expect(html).toContain('只是建議');
    expect(html).toContain('<span>使用這個位置</span>');
    expect(html).not.toContain('已標位置');
  });
  it('標好之後寫已標位置，不再問要不要用建議的位置', () => {
    const html = picker({ suggestion: { lat: 25.03, lng: 121.54 }, value: { lat: 25.04, lng: 121.55 } });
    expect(html).toContain('已標位置');
    expect(html).not.toContain('<span>使用這個位置</span>');
  });
});
