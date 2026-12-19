// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PropertyDetailLoad } from '@/lib/property-detail-load';
import type { RegistrationDetailLoad } from '@/lib/registration-detail-load';

// 兩種詳情頁互相導向（MIL-221 畫面段）：
// - /properties/[id] 遇到登錄申請，導到 /registrations/[id]。
// - /registrations/[id] 遇到已成立的物件，導到 /properties/[id]。
// - 找不到的申請、別人的申請，同一個回應（notFound）。

const loadRegistrationDetail = vi.fn<(id: string) => Promise<RegistrationDetailLoad>>();
const loadPropertyDetail = vi.fn<(id: string) => Promise<PropertyDetailLoad>>();

class RedirectSignal extends Error {
  constructor(readonly href: string) {
    super(`redirect:${href}`);
  }
}
class NotFoundSignal extends Error {}

vi.mock('@/lib/registration-detail-load', () => ({ loadRegistrationDetail: (id: string) => loadRegistrationDetail(id) }));
vi.mock('@/lib/asset-detail/load', () => ({ loadAssetDetail: async () => ({ kind: 'not_found' }) }));
vi.mock('@/lib/property-detail-load', () => ({ loadPropertyDetail: (id: string) => loadPropertyDetail(id) }));
vi.mock('next/navigation', () => ({
  redirect: (href: string) => {
    throw new RedirectSignal(href);
  },
  notFound: () => {
    throw new NotFoundSignal();
  },
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
  usePathname: () => '/',
}));

const params = (id: string) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  loadRegistrationDetail.mockReset();
  loadPropertyDetail.mockReset();
});

describe('/registrations/[id]', () => {
  it('這一筆已成立為物件：導到 /properties/[id]', async () => {
    loadRegistrationDetail.mockResolvedValue({ kind: 'property' });
    const { default: Page } = await import('./[id]/page');
    await expect(Page(params('01ABC'))).rejects.toMatchObject({ href: '/properties/01ABC' });
  });

  it('找不到（含別人的申請與格式錯誤的 ID）：notFound', async () => {
    loadRegistrationDetail.mockResolvedValue({ kind: 'not_found' });
    const { default: Page } = await import('./[id]/page');
    await expect(Page(params('不是 ULID'))).rejects.toBeInstanceOf(NotFoundSignal);
  });

  it('不是組織身分：顯示沒有權限的說明，不導向', async () => {
    loadRegistrationDetail.mockResolvedValue({ kind: 'forbidden' });
    const { default: Page } = await import('./[id]/page');
    const element = await Page(params('01ABC'));
    expect(element).toBeTruthy();
  });
});

describe('/properties/[id]', () => {
  const ULID = '01JABCDEFGHJKMNPQRSTVWXYZ0';
  // 資產詳情（#955）：頁面包在 async 元件裡，直接呼叫它取得結果。新版的資產詳情不收登錄申請，所以不是已成立資產時再問一次物件詳情
  const render = async (id: string) => {
    const { default: Page } = await import('../properties/[id]/(detail)/page');
    const wrapper = (await Page({ ...params(id), searchParams: Promise.resolve({}) })) as unknown as { type: (p: unknown) => Promise<unknown>; props: unknown };
    return wrapper.type(wrapper.props);
  };

  it('這一筆是登錄申請：導到 /registrations/[id]', async () => {
    loadPropertyDetail.mockResolvedValue({ kind: 'registration' });
    await expect(render(ULID)).rejects.toMatchObject({ href: `/registrations/${ULID}` });
  });

  it('找不到：notFound', async () => {
    loadPropertyDetail.mockResolvedValue({ kind: 'not_found' });
    await expect(render(ULID)).rejects.toBeInstanceOf(NotFoundSignal);
  });
});
