import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SubmitActor } from '@/lib/practice-entities/flows';

// #1577：換公司只建任職，證書不是已驗證時 API 回 409 與可辨認的 code、中文訊息。流程本身的測試在 practitioners.test.ts。

const mocks = vi.hoisted(() => ({ result: null as unknown }));
const actor: SubmitActor = { orgId: 'o', hasPracticeEntity: true, role: 'admin', userId: 'u', partyId: 'p' };
vi.mock('@/lib/practitioners/route', () => ({ requirePracticeActor: async () => ({ ok: true, actor }) }));
vi.mock('@/lib/practice-entities/deps', () => ({ defaultFlowDeps: () => ({}) }));
vi.mock('@/lib/practitioners', () => ({ createEmploymentFlow: async () => mocks.result }));

const { POST } = await import('./route');
const post = () => POST(new Request('http://x/api/practitioner/employments', { method: 'POST', body: JSON.stringify({ certificateId: 'C' }) }));

beforeEach(() => {
  mocks.result = null;
});

describe('POST /api/practitioner/employments：證書不是已驗證', () => {
  it('待驗證：409，code 是 certificate_not_verified，請在這裡重新送出證書', async () => {
    mocks.result = { status: 'certificate_not_verified', certificateState: 'pending' };
    const response = await post();
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: 'certificate_not_verified',
      error: '這張證書還沒核對通過，不能直接建立任職。請在這裡重新送出證書，系統會同時建立任職',
    });
  });

  it('已失效：409，code 是 certificate_not_verified，請重新送出證書', async () => {
    mocks.result = { status: 'certificate_not_verified', certificateState: 'lapsed' };
    const response = await post();
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: 'certificate_not_verified',
      error: '這張證書已失效，不能直接建立任職。請重新送出證書，系統會同時建立任職',
    });
  });
});
