// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { propertyGroup, registration } from '@/components/registration/registration-fixtures';
import PropertyListNext from '@/components/property-next/PropertyListNext';
import RegistrationsPage from '@/components/RegistrationsPage';
import type { PropertyListLoad } from '@/lib/property-list-load';
import PropertiesPage from './page';
import ForbiddenList from './ForbiddenList';

// 物件列表頁（#832）：打開就是新版，不帶任何參數；tab=registrations 打開登錄申請頁；舊網址的 ui=next 照常打得開，畫面相同。

const load = vi.hoisted(() => ({ result: null as unknown }));
vi.mock('@/lib/property-list-load', () => ({ loadPropertyList: async () => load.result }));
vi.mock('next/navigation', () => ({ redirect: (to: string) => { throw new Error(`redirect:${to}`); } }));

const ok: PropertyListLoad = {
  kind: 'ok',
  groups: [propertyGroup('P1', 'property')],
  registrations: [registration('R1', 'under_review'), registration('R2', 'failed')],
  vocabulary: [],
  canRegister: true,
};

const open = async (searchParams: { tab?: string | string[]; ui?: string | string[] }) => (await PropertiesPage({ searchParams: Promise.resolve(searchParams) })) as { type: unknown; props: Record<string, unknown> };

beforeEach(() => {
  load.result = ok;
});

describe('物件列表頁', () => {
  it('不帶參數就是新版列表，帶登錄申請的筆數', async () => {
    const el = await open({});
    expect(el.type).toBe(PropertyListNext);
    expect(el.props.registrationCount).toBe(2);
    expect(el.props.canRegister).toBe(true);
  });

  it('舊網址帶 ui=next 時畫面相同', async () => {
    const plain = await open({});
    const legacy = await open({ ui: 'next' });
    expect(legacy.type).toBe(plain.type);
    expect(legacy.props).toEqual(plain.props);
  });

  it('tab=registrations 打開登錄申請頁，申請與權限照原樣傳入', async () => {
    const el = await open({ tab: 'registrations' });
    expect(el.type).toBe(RegistrationsPage);
    expect(el.props.registrations).toHaveLength(2);
    expect(el.props.canRegister).toBe(true);
  });

  it('不認得的 tab 值回到物件列表', async () => {
    expect((await open({ tab: 'other' })).type).toBe(PropertyListNext);
  });

  it('沒有權限時，兩個網址都顯示沒有權限的畫面', async () => {
    load.result = { kind: 'forbidden' };
    expect((await open({})).type).toBe(ForbiddenList);
    expect((await open({ tab: 'registrations' })).type).toBe(ForbiddenList);
  });
});
