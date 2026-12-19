// @vitest-environment node
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssetListingView } from '@/lib/asset-detail/listing';
import type { Listing } from '@/lib/listings/repository';

// 發布前的確認視窗（#984）。專案沒有 DOM 測試環境，Radix 的對話框在伺服端渲染不出內容，
// 所以這裡把 AlertDialog 換成直接展開的替身，並記下「發布」與「取消」按鈕的點擊處理，用來走取消與確認兩條路徑。

const publishSpy = vi.hoisted(() => vi.fn());
const handlers = vi.hoisted(() => ({ action: [] as (() => void)[], cancel: [] as (() => void)[] }));

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock('@/components/reui/ui/alert-dialog', () => {
  const box = (name: string) => {
    const Box = ({ children }: { children?: ReactNode }) => createElement('div', { 'data-part': name }, children);
    return Box;
  };
  return {
    AlertDialog: box('dialog'),
    AlertDialogTrigger: box('trigger'),
    AlertDialogContent: box('content'),
    AlertDialogHeader: box('header'),
    AlertDialogTitle: box('title'),
    AlertDialogDescription: box('description'),
    AlertDialogFooter: box('footer'),
    AlertDialogCancel: function Cancel({ children, onClick }: { children?: ReactNode; onClick?: () => void }) {
      if (onClick) handlers.cancel.push(onClick);
      return createElement('button', { 'data-part': 'cancel' }, children);
    },
    AlertDialogAction: function Action({ children, onClick }: { children?: ReactNode; onClick?: () => void }) {
      if (onClick) handlers.action.push(onClick);
      return createElement('button', { 'data-part': 'action' }, children);
    },
  };
});
vi.mock('@/lib/listings/display', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/listings/display')>()), publishListingRequest: publishSpy }));

import ListingSection from './ListingSection';

const LISTING: Listing = {
  id: 'L1',
  property_id: 'P1',
  rental_unit_id: 'U1',
  status: 'draft',
  title: '大安區捷運旁兩房',
  description: '',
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
  photo_ids: [],
  published_at: null,
  unlisted_at: null,
  unlisted_reason: null,
  created_at: '2026-12-01T00:00:00.000Z',
  updated_at: '2026-12-01T00:00:00.000Z',
};
const VIEW: AssetListingView = { propertyId: 'P1', listing: LISTING, canEdit: true, canPublish: true, canRemovePhotos: true, blockedReason: null, brokers: null, place: { area: '臺北市大安區', suggestion: null } };
const render = (over: Partial<AssetListingView> = {}) => renderToStaticMarkup(createElement(ListingSection, { view: { ...VIEW, ...over } }));
const text = (html: string) => html.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
/** 確認視窗的標記：從發布按鈕外層的 dialog 開始，到下一個 dialog 之前。 */
const publishDialog = (html: string) => html.split('<div data-part="dialog">').find((d) => d.includes('確定發布這筆刊登？')) ?? '';

beforeEach(() => {
  publishSpy.mockReset();
  // 回失敗：成功的後續會呼叫 startTransition，伺服端渲染的元件做不到。這裡只看有沒有呼叫 API
  publishSpy.mockResolvedValue({ ok: false, message: '略' });
  handlers.action.length = 0;
  handlers.cancel.length = 0;
});

describe('發布的確認視窗', () => {
  it('草稿有發布按鈕，按鈕在確認視窗的觸發位置，視窗標題是「確定發布這筆刊登？」', () => {
    const html = render();
    const dialog = publishDialog(html);
    expect(dialog).toContain('data-part="trigger"');
    expect(dialog).toMatch(/data-part="trigger"[^]*<button[^>]*>發布<\/button>[^]*data-part="title">確定發布這筆刊登？/);
  });

  it('視窗列出刊登標題、租金、公開位置；沒有指定經紀人時不列', () => {
    const t = text(publishDialog(render()));
    for (const s of ['大安區捷運旁兩房', '$22,000', '臺北市大安區和平東路']) expect(t, s).toContain(s);
    expect(t).not.toContain('指定的經紀人');
  });

  it('視窗按鈕是「發布」與「取消」，與下架的視窗同一套元件', () => {
    const dialog = publishDialog(render());
    expect(dialog).toMatch(/data-part="cancel">取消</);
    expect(dialog).toMatch(/data-part="action">發布</);
  });

  it('渲染與按「取消」都不發布：只有按確認的處理才呼叫發布 API', () => {
    render();
    expect(publishSpy).not.toHaveBeenCalled();
    for (const cancel of handlers.cancel) cancel();
    expect(publishSpy).not.toHaveBeenCalled();
  });

  it('按「發布」才呼叫發布 API，帶刊登編號', () => {
    render();
    // 同一個畫面有下架與發布兩個視窗的確認處理，草稿只有發布的
    expect(handlers.action).toHaveLength(1);
    handlers.action[0]();
    expect(publishSpy).toHaveBeenCalledTimes(1);
    expect(publishSpy).toHaveBeenCalledWith('L1', undefined);
  });

  it('需要指定經紀人但還沒選時：視窗不列經紀人（有選時的列法由 display.test.ts 的 publishConfirmRows 驗證）', () => {
    const t = text(publishDialog(render({ brokers: [{ employmentId: 'E1', name: '王經紀' }] })));
    expect(t).not.toContain('指定的經紀人');
  });

  it('刊登中沒有發布視窗；已下架可再發布，同樣有視窗', () => {
    expect(publishDialog(render({ listing: { ...LISTING, status: 'published' } }))).toBe('');
    expect(publishDialog(render({ listing: { ...LISTING, status: 'unlisted' } }))).not.toBe('');
  });
});
