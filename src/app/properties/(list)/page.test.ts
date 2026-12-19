// @vitest-environment node
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AssetListNext, { type AssetListNextProps } from '@/components/asset-list/AssetListNext';
import type { AssetListRow } from '@/lib/asset-list/row';
import { demoAssetRows } from '@/lib/demo-seed/mock-data/asset-list-rows';
import type { SpecDate } from '@/lib/demo-seed/mock-data/dates';
import { Unauthenticated } from '@/lib/request-context';
import { taipeiDateOf } from '@/lib/review-period';
import { propertyGroup, registration } from '@/components/registration/registration-fixtures';
import RegistrationsPage from '@/components/RegistrationsPage';
import type { PropertyListLoad } from '@/lib/property-list-load';
import PropertiesPage from './page';
import ForbiddenList from './ForbiddenList';

// 資產列表頁（#832、#873、#955）：打開就是新版的資產列表，不帶任何參數；tab=registrations 打開登錄申請頁。
// 沒有帶 account 時讀資料庫（#912），帶了 account 是示範資料（八個示範帳號），只在示範與測試環境有效。

const load = vi.hoisted(() => ({ result: null as unknown, authError: null as Error | null, assets: null as unknown, canRegister: true }));
vi.mock('@/lib/property-register-load', () => ({ loadCanRegisterProperty: async () => load.canRegister }));
vi.mock('@/lib/property-list-load', () => ({ loadPropertyList: async () => load.result }));
vi.mock('@/lib/asset-list/live-load', () => ({
  loadAssetList: async () => {
    if (load.authError) throw load.authError;
    return load.assets;
  },
}));
vi.mock('@/lib/current-request-context', () => ({
  requestContext: async () => {
    if (load.authError) throw load.authError;
    return { kind: 'org' };
  },
}));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
  useRouter: () => ({ push: () => undefined }),
}));

const ok: PropertyListLoad = {
  kind: 'ok',
  groups: [propertyGroup('P1', 'property')],
  registrations: [registration('R1', 'under_review'), registration('R2', 'failed')],
  canRegister: true,
};

/** 頁面包在 async 元件裡，直接呼叫它取得結果。 */
const open = async (searchParams: { tab?: string | string[]; account?: string }) => {
  const wrapper = (await PropertiesPage({ searchParams: Promise.resolve(searchParams) })) as unknown as { type: (p: unknown) => Promise<ReactElement>; props: unknown };
  return (await wrapper.type(wrapper.props)) as unknown as { type: unknown; props: Record<string, unknown> };
};
const openNext = async (account?: string) => (await open({ account })) as unknown as ReactElement<AssetListNextProps>;

const liveRows: AssetListRow[] = [
  {
    id: 'P-REAL',
    view: 'property',
    title: '臺北市大安區資料庫路 1 號',
    holding: { form: 'sole', text: '單獨所有', lines: [] },
    keywords: '',
    established: true,
    health: 'on_track',
    healthReasons: [],
    stateText: '正常',
    content: '',
    currentFlow: '沒有進行中的案件',
    basics: [],
    units: [],
    flowCounts: { renting: 0, letting: 0, idle: 0 },
    actions: [],
  },
];

beforeEach(() => {
  load.result = ok;
  load.authError = null;
  load.assets = { kind: 'ok', rows: liveRows };
  load.canRegister = true;
});

describe('物件列表頁', () => {
  it('帶示範帳號是示範資料：account 選示範帳號，不認得的用第一個；畫面不標示範資料（#981）', async () => {
    const el = await openNext('chen.ming@example.com');
    expect(el.type).toBe(AssetListNext);
    const today = taipeiDateOf(new Date()) as SpecDate;
    expect(el.props.rows).toEqual(demoAssetRows('chen.ming@example.com', today));
    expect((await openNext('nobody')).props.rows).toEqual(demoAssetRows('lin@example.com', today));
    const html = renderToStaticMarkup(createElement(AssetListNext, el.props));
    expect(html).not.toContain('示範資料');
    expect(html).not.toContain('示範帳號');
    expect(html).toContain('民生東路三段');
  });

  it('沒有帶示範帳號是資料庫的資料：沒有示範標記與帳號切換', async () => {
    const el = await openNext();
    expect(el.type).toBe(AssetListNext);
    expect(el.props.rows).toBe(liveRows);
    const html = renderToStaticMarkup(createElement(AssetListNext, el.props));
    expect(html).toContain('臺北市大安區資料庫路 1 號');
    expect(html).not.toContain('示範資料');
    expect(html).not.toContain('示範帳號');
    expect(html).toContain('帳務的資料還沒有寫入');
  });

  it('資料庫的資產列表與示範資料都把登錄物件的權限傳給列表（#903、#981）', async () => {
    expect((await openNext()).props.canRegister).toBe(true);
    load.canRegister = false;
    expect((await openNext()).props.canRegister).toBe(false);
    expect((await openNext('chen.ming@example.com')).props.canRegister).toBe(false);
    load.canRegister = true;
    expect((await openNext('chen.ming@example.com')).props.canRegister).toBe(true);
  });

  it('資料庫的資產列表沒有權限時，顯示沒有權限的畫面', async () => {
    load.assets = { kind: 'forbidden' };
    expect((await openNext()).type).toBe(ForbiddenList);
  });

  it('資料庫的資產列表要登入，登入後回到原網址', async () => {
    load.authError = new Unauthenticated();
    await expect(openNext()).rejects.toThrow('redirect:/login?next=%2Fproperties');
  });

  it('示範資料要登入，登入後回到同一個帳號', async () => {
    load.authError = new Unauthenticated();
    await expect(openNext('chen.ming@example.com')).rejects.toThrow('redirect:/login?next=%2Fproperties%3Faccount%3Dchen.ming%2540example.com');
  });

  it('示範環境以外忽略 account，讀資料庫（#955）', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    try {
      const el = await openNext('chen.ming@example.com');
      expect(el.props.rows).toBe(liveRows);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('tab=registrations 打開登錄申請頁，申請與權限照原樣傳入', async () => {
    const el = await open({ tab: 'registrations' });
    expect(el.type).toBe(RegistrationsPage);
    expect(el.props.registrations).toHaveLength(2);
    expect(el.props.canRegister).toBe(true);
  });

  it('不認得的 tab 值回到資產列表', async () => {
    expect((await open({ tab: 'other' })).type).toBe(AssetListNext);
  });

  it('沒有權限時，兩個網址都顯示沒有權限的畫面', async () => {
    load.result = { kind: 'forbidden' };
    load.assets = { kind: 'forbidden' };
    expect((await open({})).type).toBe(ForbiddenList);
    expect((await open({ tab: 'registrations' })).type).toBe(ForbiddenList);
  });
});
