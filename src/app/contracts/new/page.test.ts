// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import NewContractPage from './page';

// 舊的建立合約網址（#955、#946、#947）：導到那件資產的詳情並開建立對話框；參數不合法時回資產列表。
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));

const P = '01JABCDEFGHJKMNPQRSTVWXYZ0';
const R = '01JABCDEFGHJKMNPQRSTVWXYZ1';
const go = (q: Record<string, string>) => NewContractPage({ searchParams: Promise.resolve(q) });

describe('/contracts/new', () => {
  it('包租：帶來源申請，開資產詳情的建立對話框（#947）', async () => {
    await expect(go({ property: P, kind: 'master_lease', request: R })).rejects.toThrow(`redirect:/properties/${P}?tab=cases&create=master_lease&request=${R}`);
  });

  it('租賃與轉租：開同一個對話框，不帶申請', async () => {
    await expect(go({ property: P, kind: 'lease', request: R })).rejects.toThrow(`redirect:/properties/${P}?tab=cases&create=lease`);
    await expect(go({ property: P, kind: 'sublease' })).rejects.toThrow(`redirect:/properties/${P}?tab=cases&create=sublease`);
  });

  it('參數不合法時導到資產列表', async () => {
    await expect(go({ property: 'x', kind: 'lease' })).rejects.toThrow('redirect:/properties');
    await expect(go({})).rejects.toThrow('redirect:/properties');
  });
});
