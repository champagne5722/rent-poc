import fs from 'fs';
import os from 'os';
import path from 'path';
import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { findOrCreateParty } from '@/lib/case-store';
import { LINK_CASE_SQL } from '@/lib/case-store/link-sql';
import { buildObjectKey, sha256Hex, type FileStore } from '@/lib/file-store';
import { createLocalFileStore } from '@/lib/file-store/local-file-store';
import { withTx } from '@/lib/pg/database';
import { actAs, actAsContext, setupRouteDb, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import { GET as getOne } from './[id]/route';
import { GET as getCopy } from './[id]/enclosed-copies/[documentId]/route';

// #929：轉租案件的次承租人拿得到出租人簽的轉租同意確認書（條例第 29 條第 2 項，轉租契約書的 enclosedCopies）。
// 接縫是承租人端的 route：案件詳情列出附給次承租人的文件，下載 route 回傳已簽的檔案。
// 連線是 PGlite 的 app_rw，RLS 生效。甲組織（kit.orgA）是包租業者，包租案件與轉租案件都在甲組織。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));
const store = vi.hoisted(() => ({ current: null as unknown as FileStore }));
vi.mock('@/lib/file-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/file-store')>()),
  getFileStore: () => store.current,
}));

let kit: RouteDb;
let dataDir: string;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenant-enclosed-'));
  store.current = createLocalFileStore(dataDir);
});
afterEach(() => fs.rmSync(dataDir, { recursive: true, force: true }));

const CONSENT_PDF = new TextEncoder().encode('%PDF-出租人簽的轉租同意確認書');
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const copyCtx = (id: string, documentId: string) => ({ params: Promise.resolve({ id, documentId }) });
const req = () => new NextRequest('http://localhost/api/tenant/cases');
const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const NOT_FOUND = { status: 404, body: JSON.stringify({ error: '案件不存在' }) };

type Member = { email: string; relation: 'lessor' | 'lessee' | 'co_lessee' | 'owner' };

async function insertCase(tx: OrgTx, orgId: string, kind: 'master_lease' | 'sublease' | 'lease', state: string, members: Member[] = []): Promise<string> {
  const caseId = newUlid();
  await tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, $2, $3, $4, $5, '測試案件')`, [
    caseId,
    orgId,
    kind,
    state,
    kind === 'lease' ? 'self_managed' : null,
  ]);
  for (const m of members) {
    const partyId = await findOrCreateParty(tx, m.email, m.email.split('@')[0]);
    await tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation, valid_period) VALUES ($1, $2, $3, $4, $5, '[2026-01-01,)')`, [
      newUlid(),
      orgId,
      caseId,
      partyId,
      m.relation,
    ]);
  }
  return caseId;
}

/**
 * 包租案件的附件二走到 status。file 是已簽檔案的保存情形：saved 寫進 FileStore，none 沒有簽署任務（紙本跟著契約書走）。
 * 回傳文件 ID。
 */
async function insertConsent(tx: OrgTx, orgId: string, masterCaseId: string, status: 'signing' | 'completed', file: 'saved' | 'failed' | 'none'): Promise<string> {
  const documentId = newUlid();
  await tx.query(`INSERT INTO org.documents (id, org_id, case_id, document_type) VALUES ($1, $2, $3, 'sublease_consent')`, [documentId, orgId, masterCaseId]);
  await tx.query(`UPDATE org.documents SET status = 'signing' WHERE id = $1`, [documentId]);
  if (file !== 'none') {
    const taskId = newUlid();
    await tx.query(`INSERT INTO org.sign_tasks (id, org_id, provider, provider_task_ref, subject_type, subject_id) VALUES ($1, $2, 'mock', $3, 'sublease_consent', $4)`, [
      taskId,
      orgId,
      `ref-${taskId}`,
      documentId,
    ]);
    if (file === 'failed') {
      await tx.query(`INSERT INTO org.sign_task_files (id, org_id, sign_task_id, kind, status, file_name, error) VALUES ($1, $2, $3, 'signed_pdf', 'failed', 'x.pdf', '失敗')`, [
        newUlid(),
        orgId,
        taskId,
      ]);
    } else {
      const key = buildObjectKey(orgId, 'sign-tasks', taskId, 'signed.pdf');
      await store.current.write(key, CONSENT_PDF, { contentType: 'application/pdf' });
      await tx.query(
        `INSERT INTO org.sign_task_files (id, org_id, sign_task_id, kind, status, file_name, object_key, sha256, byte_size, content_type)
         VALUES ($1, $2, $3, 'signed_pdf', 'saved', '轉租同意確認書-signed.pdf', $4, $5, $6, 'application/pdf')`,
        [newUlid(), orgId, taskId, key, sha256Hex(CONSENT_PDF), CONSENT_PDF.byteLength],
      );
      // Audit Trail File 也存在，次承租人不得讀
      await tx.query(
        `INSERT INTO org.sign_task_files (id, org_id, sign_task_id, kind, status, file_name, object_key, sha256, byte_size, content_type)
         VALUES ($1, $2, $3, 'audit_trail', 'saved', 'audit.pdf', $4, $5, 1, 'application/pdf')`,
        [newUlid(), orgId, taskId, buildObjectKey(orgId, 'sign-tasks', taskId, 'audit.pdf'), sha256Hex(CONSENT_PDF)],
      );
    }
  }
  if (status === 'completed') await tx.query(`UPDATE org.documents SET status = 'completed', completed_at = now() WHERE id = $1`, [documentId]);
  return documentId;
}

interface Scenario {
  masterCaseId: string;
  subleaseCaseId: string;
  consentId: string;
}

/** 包租案件生效、附件二已簽完；轉租案件連到它，在簽署中，次承租人已是成員。 */
async function scenario(options: { orgId?: string; email?: string; consent?: 'signing' | 'completed'; file?: 'saved' | 'failed' | 'none'; subleaseState?: string } = {}): Promise<Scenario> {
  const orgId = options.orgId ?? kit.orgA;
  return withTx({ kind: 'org', orgId }, async (tx) => {
    const masterCaseId = await insertCase(tx, orgId, 'master_lease', 'active', [{ email: `owner-${orgId}@example.com`, relation: 'lessor' }]);
    const consentId = await insertConsent(tx, orgId, masterCaseId, options.consent ?? 'completed', options.file ?? 'saved');
    const subleaseCaseId = await insertCase(tx, orgId, 'sublease', options.subleaseState ?? 'signing', [
      { email: options.email ?? 'sub-tenant@example.com', relation: 'lessee' },
      { email: `owner-${orgId}@example.com`, relation: 'owner' },
    ]);
    await tx.query(LINK_CASE_SQL, [subleaseCaseId, 'sublet_under', masterCaseId]);
    return { masterCaseId, subleaseCaseId, consentId };
  });
}

async function actAsParty(email: string): Promise<void> {
  const partyId = await withTx({ kind: 'control' }, async (tx) => (await tx.query<{ id: string }>('SELECT id FROM control.parties WHERE email = $1', [email.toLowerCase()])).rows[0].id);
  actAsContext({ kind: 'party', userId: TEST_USER_ID, partyId, requestId: 't' });
}

describe('次承租人在自己的案件頁拿得到轉租同意確認書', () => {
  it('轉租契約書送簽後（簽署中），案件詳情列出轉租同意確認書，下載回已簽的檔案', async () => {
    const s = await scenario();
    await actAsParty('sub-tenant@example.com');
    const detail = await getOne(req(), ctx(s.subleaseCaseId));
    expect(detail.status).toBe(200);
    expect((await json(detail)).data.enclosedCopies).toEqual([{ id: s.consentId, documentType: 'sublease_consent', downloadable: true }]);

    const res = await getCopy(req(), copyCtx(s.subleaseCaseId, s.consentId));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(res.headers.get('content-disposition')).toContain('attachment;');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(CONSENT_PDF);
  });

  it('轉租案件生效與結案後仍拿得到', async () => {
    for (const state of ['active', 'closed']) {
      const s = await scenario({ subleaseState: state, email: `sub-${state}@example.com` });
      await actAsParty(`sub-${state}@example.com`);
      expect((await json(await getOne(req(), ctx(s.subleaseCaseId)))).data.enclosedCopies, state).toHaveLength(1);
      expect((await getCopy(req(), copyCtx(s.subleaseCaseId, s.consentId))).status, state).toBe(200);
    }
  });

  it('附件二沒有保存的已簽檔案（紙本或取檔失敗）：列出但不能下載，下載回 404 與原因', async () => {
    for (const file of ['none', 'failed'] as const) {
      const s = await scenario({ file, email: `sub-${file}@example.com` });
      await actAsParty(`sub-${file}@example.com`);
      expect((await json(await getOne(req(), ctx(s.subleaseCaseId)))).data.enclosedCopies, file).toEqual([
        { id: s.consentId, documentType: 'sublease_consent', downloadable: false },
      ]);
      expect(await snap(await getCopy(req(), copyCtx(s.subleaseCaseId, s.consentId))), file).toEqual({
        status: 404,
        body: JSON.stringify({ error: '這份文件沒有可下載的電子檔，請向包租業者索取' }),
      });
    }
  });

  it('附件二還沒簽完：不列出，下載回文件不存在', async () => {
    const s = await scenario({ consent: 'signing' });
    await actAsParty('sub-tenant@example.com');
    expect((await json(await getOne(req(), ctx(s.subleaseCaseId)))).data.enclosedCopies).toEqual([]);
    expect(await snap(await getCopy(req(), copyCtx(s.subleaseCaseId, s.consentId)))).toEqual({ status: 404, body: JSON.stringify({ error: '文件不存在' }) });
  });

  it('不是轉租案件：沒有附給承租人的文件', async () => {
    const caseId = await withTx({ kind: 'org', orgId: kit.orgA }, (tx) => insertCase(tx, kit.orgA, 'lease', 'active', [{ email: 'tenant@example.com', relation: 'lessee' }]));
    await actAsParty('tenant@example.com');
    expect((await json(await getOne(req(), ctx(caseId)))).data.enclosedCopies).toEqual([]);
  });
});

describe('非該案件的人不得讀到轉租同意確認書', () => {
  it('不是成員、別的轉租案件的次承租人、轉租案件的屋主：回應與案件不存在逐位元相同', async () => {
    const s = await scenario();
    const other = await scenario({ email: 'other-sub@example.com' });
    await withTx({ kind: 'control' }, (tx) => tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'nobody@example.com', 'n')`, [newUlid()]));

    // 別的轉租案件的次承租人、毫無關係的人：用 s 的案件編號
    for (const email of ['other-sub@example.com', 'nobody@example.com']) {
      await actAsParty(email);
      expect(await snap(await getCopy(req(), copyCtx(s.subleaseCaseId, s.consentId))), email).toEqual(NOT_FOUND);
    }
    // 轉租案件的屋主（owner）不是承租人，承租人端不服務
    await actAsParty(`owner-${kit.orgA}@example.com`);
    expect(await snap(await getCopy(req(), copyCtx(s.subleaseCaseId, s.consentId)))).toEqual(NOT_FOUND);
    expect(await snap(await getOne(req(), ctx(s.subleaseCaseId)))).toEqual(NOT_FOUND);
    // 格式錯誤的編號
    await actAsParty('sub-tenant@example.com');
    expect(await snap(await getCopy(req(), copyCtx('x', s.consentId)))).toEqual(NOT_FOUND);
    expect(other.consentId).not.toBe(s.consentId);
  });

  it('自己的案件配上別的包租案件的附件二：文件不存在，不回檔案', async () => {
    const s = await scenario();
    const other = await scenario({ email: 'other-sub@example.com' });
    const foreign = await scenario({ orgId: kit.orgB, email: 'b-sub@example.com' });
    await actAsParty('sub-tenant@example.com');
    for (const documentId of [other.consentId, foreign.consentId, newUlid(), 'not-a-ulid']) {
      expect(await snap(await getCopy(req(), copyCtx(s.subleaseCaseId, documentId))), documentId).toEqual({ status: 404, body: JSON.stringify({ error: '文件不存在' }) });
    }
  });

  it('組織脈絡的請求回 403：業者端另有自己的下載入口', async () => {
    const s = await scenario();
    actAs(kit.orgA);
    expect((await getCopy(req(), copyCtx(s.subleaseCaseId, s.consentId))).status).toBe(403);
  });
});
