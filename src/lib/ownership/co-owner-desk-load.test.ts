import { currentNoticeVersion } from '../consent';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as postDecision } from '@/app/api/desk/co-owner-consents/[id]/decision/route';
import { POST as postEnd } from '@/app/api/desk/co-owner-consents/[id]/end/route';
import { GET as getDetail } from '@/app/api/desk/co-owner-consents/[id]/route';
import { GET as listConsents, POST as uploadConsent } from '@/app/api/contracts/[id]/co-owner-consents/route';
import { POST as postNotice } from '@/app/api/contracts/[id]/co-owner-consents/notice/route';
import { POST as createRoute } from '@/app/api/contracts/route';
import { resolveRequestContext } from '@/lib/auth/login-flow';
import { twoHalves } from '@/lib/ownership/outcome-cases';
import { createPropertyAt } from '@/lib/ownership/test-kit';
import { actAs, actAsContext, nextAnchorKey, TEST_PARTY_ID, TEST_USER_ID } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { loadDeskItem } from '@/lib/practice-entities/desk-load';
import { setupPracticeKit, type PracticeKit } from '@/lib/practice-entities/test-kit';
import type { FileStore } from '@/lib/file-store';
import { loadCoOwnerConsentReview } from './co-owner-desk-load';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));
const held = vi.hoisted(() => ({ kit: undefined as unknown as PracticeKit }));
vi.mock('@/lib/file-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/file-store')>()),
  getFileStore: () => ({
    write: (...args: Parameters<FileStore['write']>) => held.kit.store.write(...args),
    read: (...args: Parameters<FileStore['read']>) => held.kit.store.read(...args),
    exists: (...args: Parameters<FileStore['exists']>) => held.kit.store.exists(...args),
    delete: (...args: Parameters<FileStore['delete']>) => held.kit.store.delete(...args),
  }),
}));
let kit: PracticeKit;

// MIL-227 畫面段甲：核對頁的載入函式，與審核項目詳情頁的轉址判斷。
// 資料與 GET /api/desk/co-owner-consents/[id] 相同，這裡只驗證載入函式的身分、格式與回傳形狀。

beforeAll(async () => {
  kit = await setupPracticeKit();
  held.kit = kit;
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  await kit.kit.asOwner(async (db) => {
    await db.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [TEST_USER_ID, TEST_PARTY_ID]);
    for (const orgId of [kit.kit.orgA, kit.kit.orgB]) {
      await db.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), orgId, TEST_USER_ID]);
    }
  });
  actAs(kit.kit.orgA);
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
const json = (res: Response) => res.json() as Promise<Json>;
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const PDF = new TextEncoder().encode('%PDF-1.7\n同意書內容');
const post = (body: unknown) => new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify(body) });

async function actAsOperator() {
  const op = await kit.operatorAccount();
  actAsContext(await resolveRequestContext(op.token, new Date(Date.now() + 120_000), 'test'));
}

/** 王先生（甲）建立帶所有權部的物件與草稿合約，同意告知，上傳一份同意書。 */
async function wangUploaded() {
  actAs(kit.kit.orgA);
  const propertyId = await createPropertyAt(kit.kit, 'verified', { roster: twoHalves(1), anchorKey: nextAnchorKey() });
  const created = await createRoute(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify({ property_id: propertyId, case_kind: 'lease' }) }));
  const contractId = (await json(created)).data.id as string;
  await postNotice(post({ decision: 'agree', version: currentNoticeVersion('co_owner_consent_pii') }), ctx(contractId));
  const form = new FormData();
  form.set('kind', 'consent_letter');
  form.set('covered_rows', JSON.stringify([{ row_no: 2, holder_masked: '王○華' }]));
  form.set('file', new File([PDF as BlobPart], '同意書.pdf', { type: 'application/pdf' }));
  const uploaded = await uploadConsent(new NextRequest('http://localhost/x', { method: 'POST', body: form }), ctx(contractId));
  expect(uploaded.status).toBe(201);
  expect((await listConsents(new NextRequest('http://localhost/x'), ctx(contractId))).status).toBe(200);
  return { consentId: (await json(uploaded)).data.id as string };
}

describe('loadCoOwnerConsentReview', () => {
  it('營運者：回標頭、預覽與今天的日期，形狀與 GET route 相同', async () => {
    const { consentId } = await wangUploaded();
    await actAsOperator();
    const loaded = await loadCoOwnerConsentReview(consentId);
    expect(loaded.kind).toBe('ok');
    if (loaded.kind !== 'ok') return;
    expect(loaded.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(loaded.header).toMatchObject({ id: consentId, status: 'open', resolution: null });
    expect(loaded.preview).toMatchObject({ consentId, kind: 'consent_letter', resolution: null, ended: false, problem: null });
    expect(loaded.preview.fileUrl).toBe(`/api/desk/co-owner-consents/${consentId}/file`);
    const api = (await json(await getDetail(new NextRequest('http://localhost/x'), ctx(consentId)))).data;
    expect(api.preview.entries).toEqual(loaded.preview.entries);
    expect(loaded.preview.entries.map((e) => e.holderMasked)).toEqual(['王○華']);
  });

  it('待核對：退回原因與失效原因都是 null', async () => {
    const { consentId } = await wangUploaded();
    await actAsOperator();
    const loaded = await loadCoOwnerConsentReview(consentId);
    expect(loaded.kind === 'ok' && [loaded.preview.rejectReason, loaded.preview.endedReason]).toEqual([null, null]);
  });

  it('退回之後：只回退回原因碼，不回任何備註', async () => {
    const { consentId } = await wangUploaded();
    await actAsOperator();
    expect((await postDecision(post({ verdict: 'reject', reject_reason: 'address_mismatch' }), ctx(consentId))).status).toBe(200);
    const loaded = await loadCoOwnerConsentReview(consentId);
    expect(loaded.kind).toBe('ok');
    if (loaded.kind !== 'ok') return;
    expect(loaded.preview).toMatchObject({ resolution: 'rejected', rejectReason: 'address_mismatch', endedReason: null });
    expect(Object.keys(loaded.preview)).not.toContain('scopeNote');
  });

  it('通過後失效：只回失效原因碼，退回原因是 null，備註不外露', async () => {
    const { consentId } = await wangUploaded();
    await actAsOperator();
    const verify = { verdict: 'verify', template_version: 'v1', is_template: true, sign_lease: true, sign_pii: true, no_id_number: true, scope_note: '備註不外露' };
    expect((await postDecision(post(verify), ctx(consentId))).status).toBe(200);
    expect((await postEnd(post({ reason: 'pii_consent_withdrawn', requested_on: new Date().toISOString().slice(0, 10) }), ctx(consentId))).status).toBe(200);
    const loaded = await loadCoOwnerConsentReview(consentId);
    expect(loaded.kind).toBe('ok');
    if (loaded.kind !== 'ok') return;
    expect(loaded.preview).toMatchObject({ resolution: 'verified', ended: true, rejectReason: null, endedReason: 'pii_consent_withdrawn' });
    expect(JSON.stringify(loaded.preview)).not.toContain('備註不外露');
  });

  it('組織成員（含屋主自己）是 forbidden，不讀任何資料', async () => {
    const { consentId } = await wangUploaded();
    expect(await loadCoOwnerConsentReview(consentId)).toEqual({ kind: 'forbidden' });
  });

  it('格式錯誤的 ID 與不存在的項目是同一個 not_found', async () => {
    await wangUploaded();
    await actAsOperator();
    expect(await loadCoOwnerConsentReview('x')).toEqual({ kind: 'not_found' });
    expect(await loadCoOwnerConsentReview(newUlid())).toEqual({ kind: 'not_found' });
  });
});

describe('loadDeskItem：共有人同意書項目', () => {
  it('回 co_owner_consent，由 /desk/items/[id] 轉到核對頁，不再是 not_found', async () => {
    const { consentId } = await wangUploaded();
    await actAsOperator();
    expect(await loadDeskItem(consentId)).toEqual({ kind: 'co_owner_consent', id: consentId });
  });
});
