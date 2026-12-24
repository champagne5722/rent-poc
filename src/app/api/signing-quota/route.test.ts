import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequestContext } from '@/lib/request-context';
import { signing } from '@/lib/signing-module';

// #1445：示範站回答「點點簽沙盒往回 24 小時已建立幾個任務、上限幾個、最早什麼時候釋出下一份」。要登入才讀得到。
// 回應只有數字與時間。部署後驗收沒有點點簽的金鑰，用驗收帳號登入後讀這裡。

const context = vi.hoisted(() => ({ current: null as RequestContext | null, denied: null as Response | null, calls: [] as unknown[][] }));
// 權限檢查換成替身：保留 authorizeOnly 對沒登入回 401、不是組織身分回 403 的行為，並可指定權限沒過
vi.mock('@/lib/org-route', async () => {
  const { jsonError } = await import('@/lib/http');
  return {
    authorizeOnly: async (...args: unknown[]) => {
      context.calls.push(args);
      if (!context.current) return jsonError(401, '未登入');
      if (context.current.kind !== 'org') return jsonError(403, '需要組織身分');
      return context.denied;
    },
  };
});

const { GET } = await import('./route');
const ORG: RequestContext = { kind: 'org', orgId: 'o', hasPracticeEntity: false, userId: 'u', partyId: 'p', role: 'admin', requestId: 'r' };

beforeEach(() => {
  context.current = ORG;
  context.denied = null;
  context.calls = [];
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('GET /api/signing-quota', () => {
  it('先過權限：動作 contract.read、物件是組織，和合約列表相同', async () => {
    vi.spyOn(signing, 'taskQuota').mockResolvedValue({ applicable: false });
    await GET();
    expect(context.calls).toEqual([['contract.read', { type: 'org' }]]);
  });

  it('權限沒過回該回應，不查額度', async () => {
    const { jsonError } = await import('@/lib/http');
    context.denied = jsonError(403, '沒有權限');
    const spy = vi.spyOn(signing, 'taskQuota');
    const res = await GET();
    expect(res.status).toBe(403);
    expect(spy).not.toHaveBeenCalled();
  });

  it('沒登入回 401，不查額度', async () => {
    context.current = null;
    const spy = vi.spyOn(signing, 'taskQuota');
    const res = await GET();
    expect(res.status).toBe(401);
    expect(spy).not.toHaveBeenCalled();
  });

  it('不是組織身分（例如沒有組織的個人身分）回 403，不查額度', async () => {
    context.current = { kind: 'party', userId: 'u', partyId: 'p', requestId: 'r' };
    const spy = vi.spyOn(signing, 'taskQuota');
    expect((await GET()).status).toBe(403);
    expect(spy).not.toHaveBeenCalled();
  });

  it('沙盒：回已用、上限、自動流程的門檻、下一份釋出時間與每一份的釋出時間', async () => {
    vi.spyOn(signing, 'taskQuota').mockResolvedValue({
      applicable: true,
      used: 20,
      limit: 20,
      nextReleaseAt: '2026-12-24T20:18:00.000Z',
      releaseTimes: ['2026-12-24T20:18:00.000Z'],
    });
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      data: {
        applicable: true,
        used: 20,
        limit: 20,
        automation_threshold: 12,
        next_release_at: '2026-12-24T20:18:00.000Z',
        release_times: ['2026-12-24T20:18:00.000Z'],
      },
    });
  });

  it('模擬簽署與正式環境回不適用', async () => {
    vi.spyOn(signing, 'taskQuota').mockResolvedValue({ applicable: false });
    expect(await (await GET()).json()).toEqual({ data: { applicable: false } });
  });

  it('查不到時回 502，訊息不帶點點簽的原始回應', async () => {
    vi.spyOn(signing, 'taskQuota').mockRejectedValue(new Error('點點簽 API /v1/sign_tasks/list 失敗（500）：{"secret":"x"}'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await GET();
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(JSON.stringify(body)).not.toContain('secret');
    expect(body.error).toBe('查不到電子簽署服務的任務額度，請稍後再試');
  });
});
