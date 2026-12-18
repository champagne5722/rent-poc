// @vitest-environment node
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AssetListNext, { type AssetListNextProps } from '@/components/asset-list/AssetListNext';
import type { AssetListRow } from '@/lib/asset-list/row';
import { Unauthenticated } from '@/lib/request-context';
import { propertyGroup, registration } from '@/components/registration/registration-fixtures';
import PropertyList from '@/components/property-list/PropertyList';
import RegistrationsPage from '@/components/RegistrationsPage';
import type { PropertyListLoad } from '@/lib/property-list-load';
import PropertiesPage from './page';
import ForbiddenList from './ForbiddenList';

// 物件列表頁（#832）：打開就是物件列表，不帶任何參數；tab=registrations 打開登錄申請頁。
// ui=next 是新版的資產列表（#873）：沒有帶 account 時讀資料庫（#912），帶了 account 是示範資料（八個示範帳號）；不帶參數的頁面不變。

const load = vi.hoisted(() => ({ result: null as unknown, authError: null as Error | null, assets: null as unknown }));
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

const open = async (searchParams: { tab?: string | string[]; ui?: string | string[]; account?: string }) => (await PropertiesPage({ searchParams: Promise.resolve(searchParams) })) as { type: unknown; props: Record<string, unknown> };
const openNext = async (account?: string) => {
  const wrapper = await open({ ui: 'next', account });
  return (await (wrapper.type as (p: unknown) => Promise<ReactElement>)(wrapper.props)) as unknown as ReactElement<AssetListNextProps>;
};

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
});

describe('物件列表頁', () => {
  it('不帶參數就是新版列表，帶登錄申請的筆數', async () => {
    const el = await open({});
    expect(el.type).toBe(PropertyList);
    expect(el.props.registrationCount).toBe(2);
    expect(el.props.canRegister).toBe(true);
  });

  it('ui=next 帶示範帳號是示範資料：account 選示範帳號，不認得的用第一個', async () => {
    const el = await openNext('chen.ming@example.com');
    expect(el.type).toBe(AssetListNext);
    expect(el.props.account).toBe('chen.ming@example.com');
    expect(el.props.accounts).toHaveLength(8);
    expect((await openNext('nobody')).props.account).toBe('lin@example.com');
    const html = renderToStaticMarkup(createElement(AssetListNext, el.props));
    expect(html).toContain('示範資料');
    expect(html).toContain('民生東路三段');
  });

  it('ui=next 沒有帶示範帳號是資料庫的資料：沒有示範標記與帳號切換', async () => {
    const el = await openNext();
    expect(el.type).toBe(AssetListNext);
    expect(el.props.account).toBeUndefined();
    expect(el.props.rows).toBe(liveRows);
    const html = renderToStaticMarkup(createElement(AssetListNext, el.props));
    expect(html).toContain('臺北市大安區資料庫路 1 號');
    expect(html).not.toContain('示範資料');
    expect(html).not.toContain('示範帳號');
    expect(html).toContain('帳務與修繕的資料還沒有寫入');
  });

  it('資料庫的資產列表沒有權限時，顯示沒有權限的畫面', async () => {
    load.assets = { kind: 'forbidden' };
    expect((await openNext()).type).toBe(ForbiddenList);
  });

  it('資料庫的資產列表要登入，登入後回到新版', async () => {
    load.authError = new Unauthenticated();
    await expect(openNext()).rejects.toThrow('redirect:/login?next=%2Fproperties%3Fui%3Dnext');
  });

  it('示範資料要登入，登入後回到同一個帳號', async () => {
    load.authError = new Unauthenticated();
    await expect(openNext('chen.ming@example.com')).rejects.toThrow('redirect:/login?next=%2Fproperties%3Fui%3Dnext%26account%3Dchen.ming%2540example.com');
  });

  it('不帶 ui=next 時不受影響：沒有登入的導向照舊', async () => {
    expect((await open({ ui: 'other' })).type).toBe(PropertyList);
  });

  it('tab=registrations 打開登錄申請頁，申請與權限照原樣傳入', async () => {
    const el = await open({ tab: 'registrations' });
    expect(el.type).toBe(RegistrationsPage);
    expect(el.props.registrations).toHaveLength(2);
    expect(el.props.canRegister).toBe(true);
  });

  it('不認得的 tab 值回到物件列表', async () => {
    expect((await open({ tab: 'other' })).type).toBe(PropertyList);
  });

  it('沒有權限時，兩個網址都顯示沒有權限的畫面', async () => {
    load.result = { kind: 'forbidden' };
    expect((await open({})).type).toBe(ForbiddenList);
    expect((await open({ tab: 'registrations' })).type).toBe(ForbiddenList);
  });
});
