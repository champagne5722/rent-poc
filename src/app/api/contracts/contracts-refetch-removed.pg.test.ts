import fs from 'node:fs';
import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as getCertificatePdf } from '@/app/api/cases/[id]/inspections/[inspectionId]/certificates/[certId]/signed-pdf/route';
import { GET as getDocumentFile } from '@/app/api/cases/[id]/documents/[documentId]/file/route';
import { DELETE as removeMember, PATCH as patchMember } from '@/app/api/org/members/[userId]/route';
import { GET as getTenantPdf } from '@/app/api/tenant/cases/[id]/signed-pdf/route';
import { DATA_DIR } from '@/lib/db';
import { getFileStore, parseObjectKey, sha256Hex } from '@/lib/file-store';
import { seedCertificateCase } from '@/lib/inspection-certificates/test-kit';
import { callAs, pausableDriver, setupPgRouteDb, type ConcurrentRouteDb, type PausableDriver } from '@/lib/pg/concurrent-route-test-kit';
import { TEST_PARTY_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { useTxDriver as installTxDriver, withTx } from '@/lib/pg/test-tx';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import type { RequestContext } from '@/lib/request-context';
import { signing } from '@/lib/signing-module';
import { downloadFileHook } from './create-task-hook-test-kit';
import { GET as getSignedPdf } from './[id]/signed-pdf/route';
import { POST as refetch } from './[id]/files/route';

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return { ...(await importOriginal<typeof import('@/lib/db')>()), DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'refetch-removed-')) };
});
vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/concurrent-route-test-kit')).callerRequestContext,
}));
vi.mock('@/lib/signing-module/mock-adapter', async (importOriginal) =>
  (await import('./create-task-hook-test-kit')).withCreateTaskHook(await importOriginal<typeof import('@/lib/signing-module/mock-adapter')>()),
);

afterAll(() => fs.rmSync(DATA_DIR, { recursive: true, force: true }));

// 補抓已簽文件（議題 #1789）：補抓排入並提交之後就成立，寫檔與寫回由那一件工作做完。
// 服務商回傳期間經手人被移出組織時，現存的檔案與紀錄的雜湊仍然一致，承租人照樣下載得到；沒做完的由排程接手。
// 只在真實 PostgreSQL 執行。補抓、下載、移除成員與改角色一律是正式的 route，排程用簽署模組的派送入口。
const adminUrl = process.env.TEST_DATABASE_URL;
type OrgRc = Extract<RequestContext, { kind: 'org' }>;
const params = <T extends Record<string, string>>(value: T) => ({ params: Promise.resolve(value) });
const req = (method: string, payload?: unknown) => new NextRequest('http://localhost/api/x', { method, body: payload === undefined ? undefined : JSON.stringify(payload) });
const bytesOf = (text: string) => new TextEncoder().encode(text);

interface Seeded {
  caseId: string;
  contractId: string;
  recordId: string;
  tenant: RequestContext;
}

describe.skipIf(!adminUrl)('補抓已簽文件期間經手人失去資格', () => {
  let db: ConcurrentRouteDb;
  let pausable: PausableDriver;
  beforeAll(async () => {
    db = await setupPgRouteDb(adminUrl!, 8);
    pausable = pausableDriver(db.driver);
    installTxDriver(pausable.driver);
  }, 120_000);
  afterAll(() => db?.close());
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    downloadFileHook.run = null;
    vi.restoreAllMocks();
  });

  const inA = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: db.kit.orgA }, fn);
  const owner = <T,>(sql: string, values: unknown[] = []) => db.kit.asOwner(async (x) => (await x.query<T>(sql, values)).rows);

  /** 有自己帳號的管理員：成員資格照這裡寫的，被移除就是被移除。 */
  async function member(): Promise<OrgRc> {
    const [userId, partyId] = [newUlid(), newUlid()];
    await owner('INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)', [partyId, `${partyId.toLowerCase()}@example.com`, '經手人']);
    await owner('INSERT INTO control.users (id, party_id) VALUES ($1, $2)', [userId, partyId]);
    await owner(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), db.kit.orgA, userId]);
    return { kind: 'org', orgId: db.kit.orgA, hasPracticeEntity: false, userId, partyId, role: 'admin', requestId: 't' };
  }
  const status = async (run: Promise<Response>) => (await run).status;
  const remove = (as: OrgRc, target: OrgRc) => callAs(as, () => status(removeMember(req('DELETE'), params({ userId: target.userId }))));
  const demote = (as: OrgRc, target: OrgRc) => callAs(as, () => status(patchMember(req('PATCH', { role: 'viewer' }), params({ userId: target.userId }))));
  const refetchAs = (as: OrgRc, contractId: string) =>
    callAs(as, async () => {
      const res = await refetch(req('POST'), params({ id: contractId }));
      return { status: res.status, body: (await res.json()) as { data?: { results: unknown }; error?: string } };
    });
  const download = async (run: Promise<Response>) => {
    const res = await run;
    return { status: res.status, text: await res.text() };
  };
  const tenantDownload = (seeded: Seeded) => callAs(seeded.tenant, () => download(getTenantPdf(req('GET'), params({ id: seeded.caseId }))));

  const insertTask = (type: string, id: string) =>
    inA((tx) => tx.query(`INSERT INTO org.sign_tasks (id, org_id, provider, provider_task_ref, subject_type, subject_id) VALUES ($1, $2, 'mock', $3, $4, $5)`, [newUlid(), db.kit.orgA, `ref-${id}`, type, id]));

  /** 已簽完的合約，承租人是案件成員。 */
  async function completedContract(): Promise<Seeded> {
    const seeded = await seedCertificateCase(db.kit as RouteDb, { variant: 'self_managed' });
    await insertTask('contract', seeded.contractId);
    return { ...seeded, tenant: { kind: 'party', userId: newUlid(), partyId: Object.values(seeded.lessees)[0], requestId: 't' } };
  }
  /** 再加上由正式的補抓存好的第一版。 */
  async function withFirstVersion(manager: OrgRc): Promise<Seeded> {
    const seeded = await completedContract();
    downloadFileHook.run = async () => bytesOf('第一版');
    expect((await refetchAs(manager, seeded.contractId)).status).toBe(200);
    expect(await tenantDownload(seeded)).toEqual({ status: 200, text: '第一版' });
    return seeded;
  }

  /** 紀錄的狀態、現存檔案的內容、兩者的雜湊是否一致，以及最近一次補抓工作的結果。 */
  async function stateOf(subjectId: string): Promise<{ record: string | null; stored: string | null; matches: boolean; job: string | null }> {
    const { file, job } = await inA(async (tx) => ({
      file: (
        await tx.query<{ status: string; object_key: string | null; sha256: string | null }>(
          `SELECT f.status, f.object_key, f.sha256 FROM org.sign_task_files f JOIN org.sign_tasks t ON t.id = f.sign_task_id WHERE t.subject_id = $1 AND f.kind = 'signed_pdf'`,
          [subjectId],
        )
      ).rows[0],
      job: (await tx.query<{ status: string }>(`SELECT status FROM org.outbox WHERE subject_id = $1 AND action = 'save_sign_task_files' ORDER BY id DESC LIMIT 1`, [subjectId])).rows[0],
    }));
    const bytes = file?.object_key ? await getFileStore('signed-document').read(parseObjectKey(file.object_key)) : null;
    return { record: file?.status ?? null, stored: bytes && new TextDecoder().decode(bytes), matches: Boolean(bytes && sha256Hex(bytes) === file.sha256), job: job?.status ?? null };
  }

  it.each([
    ['被移出組織', remove],
    ['被改成唯讀', demote],
  ] as const)('服務商回傳新版本的期間經手人%s：檔案與紀錄都換成新版，承租人下載得到；經手人的下一個動作被拒絕', async (_label, loseAccess) => {
    const [actor, manager] = [await member(), await member()];
    const seeded = await withFirstVersion(manager);
    downloadFileHook.run = async () => {
      expect(await loseAccess(manager, actor)).toBe(200);
      return bytesOf('第二版');
    };
    expect(await refetchAs(actor, seeded.contractId)).toMatchObject({ status: 200, body: { data: { results: [{ kind: 'signed_pdf', ok: true }] } } });
    expect(await stateOf(seeded.contractId)).toEqual({ record: 'saved', stored: '第二版', matches: true, job: 'done' });
    expect(await tenantDownload(seeded)).toEqual({ status: 200, text: '第二版' });
    expect((await refetchAs(actor, seeded.contractId)).status).toBe(401);
  });

  it('補抓之前就被移出組織：不成立，沒有向服務商取檔，原本的檔案不動', async () => {
    const [actor, manager] = [await member(), await member()];
    const seeded = await withFirstVersion(manager);
    const provider = vi.fn(async () => bytesOf('第二版'));
    downloadFileHook.run = provider;
    expect(await remove(manager, actor)).toBe(200);
    expect((await refetchAs(actor, seeded.contractId)).status).toBe(401);
    expect(provider).not.toHaveBeenCalled();
    expect(await stateOf(seeded.contractId)).toMatchObject({ stored: '第一版', matches: true });
    expect(await tenantDownload(seeded)).toEqual({ status: 200, text: '第一版' });
  });

  it('補抓正在排入時移出經手人：移除等那個交易結束，補抓照樣做完', async () => {
    const [actor, manager] = [await member(), await member()];
    const seeded = await withFirstVersion(manager);
    downloadFileHook.run = async () => bytesOf('第二版');
    const paused = pausable.pauseAfter(/INSERT INTO org\.outbox/);
    const refetching = refetchAs(actor, seeded.contractId);
    try {
      await Promise.race([paused.reached, refetching.then(() => Promise.reject(new Error('補抓沒有排入待辦')))]);
      const removing = remove(manager, actor);
      await vi.waitFor(async () => expect(await db.lockWaiters!()).toBeGreaterThan(0), { timeout: 5000 });
      paused.resume();
      expect((await refetching).status).toBe(200);
      expect(await removing).toBe(200);
    } finally {
      paused.resume();
    }
    expect(await stateOf(seeded.contractId)).toEqual({ record: 'saved', stored: '第二版', matches: true, job: 'done' });
  });

  it('檔案寫好、紀錄寫不回去：結果說得清楚並留下待辦，排程接手後檔案與紀錄一致', async () => {
    const manager = await member();
    const seeded = await withFirstVersion(manager);
    downloadFileHook.run = async () => bytesOf('第二版');
    await owner(`CREATE FUNCTION org.fail_files() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION '寫入失敗'; END $$`);
    await owner('CREATE TRIGGER fail_files BEFORE INSERT OR UPDATE ON org.sign_task_files FOR EACH ROW EXECUTE FUNCTION org.fail_files()');
    try {
      const res = await refetchAs(manager, seeded.contractId);
      expect(res.status).toBe(502);
      expect(res.body.error).toContain('已排入重試');
      expect(await stateOf(seeded.contractId)).toEqual({ record: 'saved', stored: '第二版', matches: false, job: 'pending' });
    } finally {
      await owner('DROP TRIGGER fail_files ON org.sign_task_files');
      await owner('DROP FUNCTION org.fail_files()');
    }
    expect(await signing.drainOutbox(db.kit.orgA, 10)).toEqual([{ kind: 'done' }]);
    expect(await stateOf(seeded.contractId)).toEqual({ record: 'saved', stored: '第二版', matches: true, job: 'done' });
    expect(await tenantDownload(seeded)).toEqual({ status: 200, text: '第二版' });
  });

  it('同一份文件正在補抓：另一位同事得到稍後再試，不會同時覆蓋', async () => {
    const [first, second] = [await member(), await member()];
    const seeded = await withFirstVersion(first);
    let meanwhile: Awaited<ReturnType<typeof refetchAs>> | null = null;
    downloadFileHook.run = async () => {
      downloadFileHook.run = async () => bytesOf('不該出現');
      meanwhile = await refetchAs(second, seeded.contractId);
      return bytesOf('第二版');
    };
    expect((await refetchAs(first, seeded.contractId)).status).toBe(200);
    expect(meanwhile).toMatchObject({ status: 409, body: { error: '文件正在補抓，請稍後再試' } });
    expect(await stateOf(seeded.contractId)).toEqual({ record: 'saved', stored: '第二版', matches: true, job: 'done' });
  });

  describe('下載時找不到已存的檔案，當場補抓', () => {
    /** 每個組織端的下載入口：簽署標的，與從那個入口下載。 */
    const ENTRIES: Record<string, (seeded: Seeded) => Promise<{ subjectId: string; run: () => Promise<Response> }>> = {
      已簽合約: async ({ contractId }) => ({ subjectId: contractId, run: () => getSignedPdf(req('GET'), params({ id: contractId })) }),
      不動產說明書: async ({ caseId }) => {
        const id = newUlid();
        await inA(async (tx) => {
          await tx.query(`INSERT INTO org.documents (id, org_id, case_id, document_type) VALUES ($1, $2, $3, 'property_disclosure')`, [id, db.kit.orgA, caseId]);
          await tx.query(`UPDATE org.documents SET status = 'signing' WHERE id = $1`, [id]);
          await tx.query(`UPDATE org.documents SET status = 'completed', completed_at = now() WHERE id = $1`, [id]);
        });
        await insertTask('property_disclosure', id);
        return { subjectId: id, run: () => getDocumentFile(req('GET'), params({ id: caseId, documentId: id })) };
      },
      點交證明: async ({ caseId, recordId }) => {
        const id = newUlid();
        await inA(async (tx) => {
          await tx.query(
            `INSERT INTO org.inspection_certificates (id, org_id, case_id, inspection_id, kind, content, content_sha256, generated_by_party_id) VALUES ($1, $2, $3, $4, 'move_in', '{"version":1}'::jsonb, $5, $6)`,
            [id, db.kit.orgA, caseId, recordId, 'e'.repeat(64), TEST_PARTY_ID],
          );
          await tx.query(`UPDATE org.inspection_certificates SET state = 'signing', sent_at = now(), rule_id = 'handover_certificate.managed', rule_version = 3 WHERE id = $1`, [id]);
          await tx.query(`UPDATE org.inspection_certificates SET state = 'completed', completed_at = now() WHERE id = $1`, [id]);
        });
        await insertTask('handover_certificate', id);
        return { subjectId: id, run: () => getCertificatePdf(req('GET'), params({ id: caseId, inspectionId: recordId, certId: id })) };
      },
    };

    it.each(Object.keys(ENTRIES))('%s：服務商回傳期間經手人被移出組織，這次下載成立，檔案與紀錄都存好', async (name) => {
      const [actor, manager] = [await member(), await member()];
      const { subjectId, run } = await ENTRIES[name](await completedContract());
      downloadFileHook.run = async () => {
        expect(await remove(manager, actor)).toBe(200);
        return bytesOf('已簽');
      };
      expect(await callAs(actor, () => download(run()))).toEqual({ status: 200, text: '已簽' });
      expect(await stateOf(subjectId)).toEqual({ record: 'saved', stored: '已簽', matches: true, job: 'done' });
      expect((await callAs(actor, () => download(run()))).status).toBe(401);
      expect(await callAs(manager, () => download(run()))).toEqual({ status: 200, text: '已簽' });
    });
  });
});
