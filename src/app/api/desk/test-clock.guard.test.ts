import { currentNoticeVersion } from '@/lib/consent';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveRequestContext } from '@/lib/auth/login-flow';
import { actAsContext } from '@/lib/pg/route-test-kit';
import { pdf, setupPracticeKit, type PracticeKit } from '@/lib/practice-entities/test-kit';
import { GET as queueRoute } from './queue/route';
import { POST as submitRoute } from '../practice/licenses/route';
import { POST as certificateRoute } from '../practitioner/certificates/route';
import { POST as consentRoute } from '../practitioner/consent/route';
import { GET as meRoute } from '../practitioner/me/route';

// MIL-231 守門：route 測試不得依賴今天的日期。
// 把系統時間撥到 1 年後與 10 年後，審核台流程與執業人員流程都必須通過。案件流程在 cases 目錄的同名守門測試。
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

  it('執業人員：登入、同意告知、登錄證書、查詢，session 都沒有過期', async () => {
    const account = await kit.verifiedPracticeAccount('b@example.com');
    await actAsToken(account.token);
    const consent = await consentRoute(new Request('http://localhost/x', { method: 'POST', body: JSON.stringify({ decision: 'agree', version: currentNoticeVersion('certificate_pii') }) }));
    expect(consent.status).toBe(201);
    const form = new FormData();
    const fields = { certificateKind: 'rental_housing_manager', certYear: '112', certWord: '內授營', certSerial: '123456', issuedOn: '2024-03-01', validUntil: '2028-03-01' };
    for (const [k, v] of Object.entries(fields)) form.set(k, v);
    form.append('files', new File([pdf().bytes as BlobPart], '證書.pdf', { type: 'application/pdf' }));
    expect((await certificateRoute(new Request('http://localhost/api/practitioner/certificates', { method: 'POST', body: form }))).status).toBe(201);
    const me = await meRoute();
    expect(me.status).toBe(200);
    expect(((await me.json()) as { data: { certificates: unknown[] } }).data.certificates).toHaveLength(1);
  });
});
