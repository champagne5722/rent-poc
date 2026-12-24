import { currentNoticeVersion } from '@/lib/consent';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as deskDecision } from '@/app/api/desk/ownership/[id]/decision/route';
import { GET as getRegistrationRoute } from '@/app/api/registrations/[id]/route';
import { resolveRequestContext } from '@/lib/auth/login-flow';
import { loadPropertyDetail } from '@/lib/property-detail-load';
import { loadRegistrationDetail } from '@/lib/registration-detail-load';
import { getOwnershipGate } from '@/lib/ownership';
import { withTx } from '@/lib/pg/database';
import { actAs, actAsContext, nextAnchorKey, TEST_PARTY_ID, TEST_USER_ID } from '@/lib/pg/route-test-kit';
import { setupPracticeKit, type PracticeKit } from '@/lib/practice-entities/test-kit';
import { GET as getFile } from './[id]/ownership/file/route';
import { POST as postConsent } from './[id]/ownership/consent/route';
import { GET as getOwnership, POST as postOwnership } from './[id]/ownership/route';
import { POST as postProperty } from './route';

// #1272（依據 #416）：唯讀成員讀不到信託的關係人。規則在 getPropertyOwnership 一處，由伺服端拿掉欄位。
// #1384：同一處也把使用者主張的所有權人（claimed_owner_name）的原文拿掉，唯讀成員只讀到核對後的遮罩姓名；核對前是空字串。
// 每個會回傳送件文字的入口各一題：物件所有權、同意書、登錄申請三個 API，與物件詳情、登錄申請詳情兩個頁面載入。
// 資產詳情的載入在 src/lib/asset-detail/load.test.ts。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));
let kit: PracticeKit;
vi.mock('@/lib/file-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/file-store')>()),
  getFileStore: () => kit.store,
}));

beforeAll(async () => {
  kit = await setupPracticeKit();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  actAs(kit.kit.orgA);
});

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const PDF = new TextEncoder().encode('%PDF-1.7\n謄本內容');
const RELATED = '某某銀行（委託人兼受益人）';
const TRUST = {
  has_trust: 'true',
  trust_registered_owner: '王大明',
  trust_related_parties: RELATED,
  trust_registration_status: '信託登記中',
  trust_lease_clause: '受託人得出租',
};

const asRole = (role: 'viewer' | 'staff') =>
  actAsContext({ kind: 'org', orgId: kit.kit.orgA, hasPracticeEntity: false, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role, requestId: 'test' });

async function createRegistration(): Promise<string> {
  const res = await postProperty(
    new NextRequest('http://localhost/api/properties', {
      method: 'POST',
      body: JSON.stringify({ name: '信託物件', address: '台北市大安區和平東路二段 100 號 3 樓', anchor: { key: nextAnchorKey() } }),
    }),
  );
  expect(res.status).toBe(201);
  return (await json(res)).data.id;
}

const consentBody = () => JSON.stringify({ decision: 'agree', version: currentNoticeVersion('transcript_id_pii') });

/** 同意告知後帶信託四項上傳謄本。物件停在待核對。 */
async function uploadTrustTranscript(id: string) {
  const consent = await postConsent(new NextRequest('http://localhost/x', { method: 'POST', body: consentBody() }), ctx(id));
  expect(consent.status).toBe(200);
  const form = new FormData();
  form.set('claimed_owner', '王大明');
  form.set('acquired_at', '2026-11-01');
  form.set('file', new File([PDF as BlobPart], '謄本.pdf', { type: 'application/pdf' }));
  for (const [k, v] of Object.entries(TRUST)) form.set(k, v);
  expect((await postOwnership(new NextRequest('http://localhost/x', { method: 'POST', body: form }), ctx(id))).status).toBe(201);
}

/** 營運者送出判定，判完回到管理員身分。 */
async function judge(body: Record<string, unknown>) {
  const [{ id: itemId }] = await kit.kit.asOwner(async (db) =>
    (await db.query<{ id: string }>(`SELECT id FROM registry.review_items WHERE type = 'leasing_authority' AND status = 'open' ORDER BY created_at`)).rows,
  );
  const op = await kit.operatorAccount();
  actAsContext(await resolveRequestContext(op.token, new Date(Date.now() + 120_000), 'test'));
  const res = await deskDecision(new Request('http://localhost/x', { method: 'POST', body: JSON.stringify(body) }), ctx(itemId));
  expect(res.status).toBe(200);
  actAs(kit.kit.orgA);
}

/** 營運者判定通過，遮罩姓名是「王○明」。 */
const judgeVerified = () =>
  judge({
    key_match: true,
    holder_match: true,
    holder_masked: '王○明',
    reason: '謄本相符',
    roster: { printed_on: '2026-11-01', ownership_type: 'sole', rows: [{ holder_masked: '王○明', is_applicant: true }] },
  });

/** 營運者判定登記名義人不符（核對未通過），謄本上已遮罩的名義人是「王○明」。 */
const judgeFailed = () => judge({ key_match: true, holder_match: false, holder_masked: '王○明', reason: '登記名義人不符' });

const ownership = async (id: string) => json(await getOwnership(new NextRequest('http://localhost/x'), ctx(id)));

describe('物件所有權 API：關係人只有能管理物件的成員讀得到', () => {
  it('管理員與業務人員讀到信託四項，內容不變', async () => {
    const id = await createRegistration();
    await uploadTrustTranscript(id);
    expect((await ownership(id)).data.submission.trust).toEqual({
      registered_owner: '王大明',
      related_parties: RELATED,
      registration_status: '信託登記中',
      lease_clause: '受託人得出租',
    });
    asRole('staff');
    expect((await ownership(id)).data.submission.trust.related_parties).toBe(RELATED);
    expect((await ownership(id)).data.submission.claimed_owner_name).toBe('王大明');
  });

  it('唯讀成員：回應沒有關係人欄位（不是空字串），整份回應也沒有關係人的文字；仍看得到信託登記與出租條款', async () => {
    const id = await createRegistration();
    await uploadTrustTranscript(id);
    asRole('viewer');
    const res = await getOwnership(new NextRequest('http://localhost/x'), ctx(id));
    const text = await res.text();
    expect(res.status).toBe(200);
    expect(text).not.toContain('某某銀行');
    const { submission } = JSON.parse(text).data;
    expect('related_parties' in submission.trust).toBe(false);
    expect(submission.trust).toMatchObject({ registration_status: '信託登記中', lease_clause: '受託人得出租' });
  });

  it('唯讀成員：信託的受託人只顯示核對後的遮罩姓名，不顯示使用者填的原文', async () => {
    const id = await createRegistration();
    await uploadTrustTranscript(id);
    await judgeVerified();
    asRole('viewer');
    const { data } = await ownership(id);
    expect(data.submission.trust.registered_owner).toBe('王○明');
    expect(JSON.stringify(data.submission.trust)).not.toContain('王大明');
  });

  it('唯讀成員：核對還沒有結果時，信託的登記名義人是空字串，不給使用者填的原文', async () => {
    const id = await createRegistration();
    await uploadTrustTranscript(id);
    asRole('viewer');
    const { data } = await ownership(id);
    expect(data.node_status).toBe('pending_verification');
    expect(data.submission.trust.registered_owner).toBe('');
    expect(JSON.stringify(data.submission.trust)).not.toContain('王大明');
  });

  it('唯讀成員：主張的所有權人只顯示核對後的遮罩姓名，整份回應沒有原文；核對前是空字串（#1384）', async () => {
    const id = await createRegistration();
    await uploadTrustTranscript(id);
    asRole('viewer');
    const pending = await getOwnership(new NextRequest('http://localhost/x'), ctx(id));
    const pendingText = await pending.text();
    expect(JSON.parse(pendingText).data.submission.claimed_owner_name).toBe('');
    expect(pendingText).not.toContain('王大明');
    actAs(kit.kit.orgA);
    await judgeVerified();
    asRole('viewer');
    const verified = await getOwnership(new NextRequest('http://localhost/x'), ctx(id));
    const verifiedText = await verified.text();
    expect(JSON.parse(verifiedText).data.submission.claimed_owner_name).toBe('王○明');
    expect(verifiedText).not.toContain('王大明');
  });

  it('唯讀成員：核對未通過（failed）時，主張的所有權人是遮罩姓名，整份回應沒有使用者填的原文（#1384）', async () => {
    const id = await createRegistration();
    await uploadTrustTranscript(id);
    await judgeFailed();
    asRole('viewer');
    const res = await getOwnership(new NextRequest('http://localhost/x'), ctx(id));
    const text = await res.text();
    const { data } = JSON.parse(text);
    expect(data.node_status).toBe('failed');
    expect(data.submission.claimed_owner_name).toBe('王○明');
    expect(text).not.toContain('王大明');
  });

  it('唯讀成員：沒有信託資料的送件，主張的所有權人也只顯示遮罩姓名（#1384）', async () => {
    const id = await createRegistration();
    const consent = await postConsent(new NextRequest('http://localhost/x', { method: 'POST', body: consentBody() }), ctx(id));
    expect(consent.status).toBe(200);
    const form = new FormData();
    form.set('claimed_owner', '陳小華');
    form.set('acquired_at', '2026-11-01');
    form.set('file', new File([PDF as BlobPart], '謄本.pdf', { type: 'application/pdf' }));
    expect((await postOwnership(new NextRequest('http://localhost/x', { method: 'POST', body: form }), ctx(id))).status).toBe(201);
    asRole('viewer');
    const res = await getOwnership(new NextRequest('http://localhost/x'), ctx(id));
    const text = await res.text();
    const { submission } = JSON.parse(text).data;
    expect(submission.trust).toBeNull();
    expect(submission.claimed_owner_name).toBe('');
    expect(text).not.toContain('陳小華');
  });

  it('唯讀成員：核對狀態、訊息與能不能送出和管理員一致，只有信託欄位與主張的所有權人不同', async () => {
    const id = await createRegistration();
    await uploadTrustTranscript(id);
    const admin = (await ownership(id)).data;
    asRole('viewer');
    const viewer = (await ownership(id)).data;
    const strip = (d: Record<string, any>) => ({ ...d, submission: { ...d.submission, trust: null, claimed_owner_name: null } }); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(strip(viewer)).toEqual(strip(admin));
  });

  it('送簽前信託四項有沒有填齊的檢查不受影響：唯讀成員讀過之後，檢查仍看到四項都填了', async () => {
    const id = await createRegistration();
    await uploadTrustTranscript(id);
    await judgeVerified();
    asRole('viewer');
    await ownership(id);
    const org = { kind: 'org', orgId: kit.kit.orgA, partyId: TEST_PARTY_ID } as const;
    const unit = await withTx(org, async (tx) => (await tx.query<{ rental_unit_id: string }>('SELECT rental_unit_id FROM org.properties WHERE id = $1', [id])).rows[0].rental_unit_id);
    const gate = await withTx(org, (tx) => getOwnershipGate(tx, unit));
    expect(gate.node?.trustRegistered).toBe(true);
    expect(gate.node?.trustItemsProvided.slice().sort()).toEqual(['trust_leasing_power_clause', 'trust_parties', 'trust_registered_owner', 'trust_registration_status']);
  });
});

describe('同意書 API', () => {
  it('管理員的回應照舊含關係人；唯讀成員被拒絕，回應不含送件文字', async () => {
    const id = await createRegistration();
    await uploadTrustTranscript(id);
    const agreed = await postConsent(new NextRequest('http://localhost/x', { method: 'POST', body: consentBody() }), ctx(id));
    const agreedData = (await json(agreed)).data;
    expect(agreedData.submission.trust.related_parties).toBe(RELATED);
    expect(agreedData.submission.claimed_owner_name).toBe('王大明');
    asRole('viewer');
    const denied = await postConsent(new NextRequest('http://localhost/x', { method: 'POST', body: consentBody() }), ctx(id));
    expect(denied.status).toBeGreaterThanOrEqual(400);
    const deniedText = await denied.text();
    expect(deniedText).not.toContain('某某銀行');
    expect(deniedText).not.toContain('王大明');
  });
});

describe('登錄申請 API 與頁面載入', () => {
  it('GET /api/registrations/[id]：管理員讀到關係人；唯讀成員沒有這個欄位', async () => {
    const id = await createRegistration();
    await uploadTrustTranscript(id);
    expect((await json(await getRegistrationRoute(new NextRequest('http://localhost/x'), ctx(id)))).data.ownership.submission.trust.related_parties).toBe(RELATED);
    asRole('viewer');
    const res = await getRegistrationRoute(new NextRequest('http://localhost/x'), ctx(id));
    const text = await res.text();
    expect(res.status).toBe(200);
    expect(text).not.toContain('某某銀行');
    const parsed = JSON.parse(text);
    expect('related_parties' in parsed.data.ownership.submission.trust).toBe(false);
    expect(text).not.toContain('王大明');
    expect(parsed.data.ownership.submission.claimed_owner_name).toBe('');
  });

  it('登錄申請詳情頁的載入：唯讀成員沒有關係人欄位；管理員照舊', async () => {
    const id = await createRegistration();
    await uploadTrustTranscript(id);
    const admin = await loadRegistrationDetail(id);
    expect(admin.kind === 'ok' && admin.registration.ownership.submission?.trust?.related_parties).toBe(RELATED);
    expect(admin.kind === 'ok' && admin.registration.ownership.submission?.claimed_owner_name).toBe('王大明');
    asRole('viewer');
    const viewer = await loadRegistrationDetail(id);
    expect(viewer.kind).toBe('ok');
    if (viewer.kind !== 'ok') return;
    expect(JSON.stringify(viewer)).not.toContain('某某銀行');
    expect(JSON.stringify(viewer)).not.toContain('王大明');
    expect(viewer.registration.ownership.submission?.claimed_owner_name).toBe('');
    expect('related_parties' in viewer.registration.ownership.submission!.trust!).toBe(false);
  });

  it('物件詳情頁的載入：唯讀成員沒有關係人欄位；管理員照舊', async () => {
    const id = await createRegistration();
    await uploadTrustTranscript(id);
    await judgeVerified();
    const admin = await loadPropertyDetail(id);
    expect(admin.kind === 'ok' && admin.ownership.submission?.trust?.related_parties).toBe(RELATED);
    expect(admin.kind === 'ok' && admin.ownership.submission?.claimed_owner_name).toBe('王大明');
    asRole('viewer');
    const viewer = await loadPropertyDetail(id);
    expect(viewer.kind).toBe('ok');
    if (viewer.kind !== 'ok') return;
    expect(JSON.stringify(viewer.ownership)).not.toContain('某某銀行');
    expect(JSON.stringify(viewer.ownership)).not.toContain('王大明');
    expect(viewer.ownership.submission?.claimed_owner_name).toBe('王○明');
    expect('related_parties' in viewer.ownership.submission!.trust!).toBe(false);
  });
});

describe('謄本原檔', () => {
  it('唯讀成員不能下載原檔（原檔也含關係人）；管理員可以', async () => {
    const id = await createRegistration();
    await uploadTrustTranscript(id);
    expect((await getFile(new NextRequest('http://localhost/x'), ctx(id))).status).toBe(200);
    asRole('viewer');
    const denied = await getFile(new NextRequest('http://localhost/x'), ctx(id));
    expect(denied.status).toBeGreaterThanOrEqual(400);
    expect(await denied.text()).not.toContain('謄本內容');
  });
});
