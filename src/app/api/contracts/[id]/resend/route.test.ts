import { describe, expect, it, vi } from 'vitest';
import { jsonError } from '@/lib/http';

// 重寄簽署通知 API 的成功回應（#944）：除了 resent_to，新增 name 與 role，讓畫面能寫出寄給誰。
const resend = vi.fn();
vi.mock('@/lib/signing-module', () => ({
  contractSubject: (id: string) => ({ type: 'contract', id }),
  signing: { resend: (...args: unknown[]) => resend(...args) },
  signingErrorResponse: (e: unknown, fallback: string) => jsonError(502, e instanceof Error ? e.message : fallback),
}));
vi.mock('@/lib/org-route', () => ({ authorizeOnly: async () => null }));
vi.mock('@/lib/contracts/route', () => ({
  contractIdOf: async (p: Promise<{ id: string }>) => (await p).id,
  contractNotFound: () => new Response(null, { status: 404 }),
}));

import { POST } from './route';

const ctx = { params: Promise.resolve({ id: '01JABCDEFGHJKMNPQRSTVWXYZ0' }) } as never;

describe('POST /api/contracts/[id]/resend', () => {
  it('成功回應含 resent_to、name、role', async () => {
    resend.mockResolvedValueOnce({ signer: { role: 'party_b', name: '王小明', email: 'wang@example.com' } });
    const res = await POST(new Request('http://x', { method: 'POST' }) as never, ctx);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { resent_to: 'wang@example.com', name: '王小明', role: 'party_b' } });
  });

  it('簽署模組失敗時回它的原因', async () => {
    resend.mockRejectedValueOnce(new Error('點點簽拒絕重寄：sandbox 不提供 resend，正式環境才能驗證'));
    const res = await POST(new Request('http://x', { method: 'POST' }) as never, ctx);
    expect(res.status).toBe(502);
    expect((await res.json()).error).toContain('sandbox 不提供 resend');
  });
});
