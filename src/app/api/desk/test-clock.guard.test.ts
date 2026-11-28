import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveRequestContext } from '@/lib/auth/login-flow';
import { actAsContext } from '@/lib/pg/route-test-kit';
import { pdf, setupPracticeKit, type PracticeKit } from '@/lib/practice-entities/test-kit';
import { GET as queueRoute } from './queue/route';
import { POST as submitRoute } from '../practice/licenses/route';

// MIL-231 守門：route 測試不得依賴今天的日期。
// 把系統時間撥到 1 年後與 10 年後，建立 session、送件、營運者列佇列，全部都必須通過。
// 只假造 Date。PGlite 與計時器照常運作。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));
let kit: PracticeKit;
vi.mock('@/lib/practice-entities/deps', () => ({ defaultFlowDeps: () => kit.deps }));

const DAY_MS = 24 * 60 * 60 * 1000;

beforeAll(async () => {
  kit = await setupPracticeKit();
});
afterAll(() => kit.close());
afterEach(() => vi.useRealTimers());

async function actAsToken(token: string) {
  actAsContext(await resolveRequestContext(token, new Date(Date.now() + 120_000), 'test'));
}

describe.each([
  ['1 年後', 365 * DAY_MS],
  ['10 年後', 3650 * DAY_MS],
])('系統時間撥到%s', (_label, offset) => {
  beforeEach(async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(Date.now() + offset) });
    await kit.reset();
  });

  it('登入、送件、營運者列佇列，session 都沒有過期', async () => {
    const account = await kit.practiceAccount('a@example.com');
    await actAsToken(account.token);
    const form = new FormData();
    form.set('kind', 'management');
    form.set('permitNo', '北市租管字第 123 號');
    form.append('files', new File([pdf().bytes as BlobPart], '許可函.pdf', { type: 'application/pdf' }));
    expect((await submitRoute(new Request('http://localhost/api/practice/licenses', { method: 'POST', body: form }))).status).toBe(201);

    const op = await kit.operatorAccount();
    await actAsToken(op.token);
    const res = await queueRoute(new Request('http://localhost/api/desk/queue'));
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: { items: unknown[] } }).data.items).toHaveLength(1);
  });
});
