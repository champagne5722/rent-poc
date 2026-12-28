import { NextRequest } from 'next/server';
import fs from 'node:fs';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { GET as getPublicView } from '@/app/api/paper-confirm/[code]/route';
import { POST as postConfirm } from '@/app/api/paper-confirm/[code]/confirm/route';
import { GET as getSendCheck } from '@/app/api/contracts/[id]/send-check/route';
import { GET as getPaperStatus, POST as postUpload } from '@/app/api/contracts/[id]/paper-signing/route';
import { useAbandonKit as setupDraftKit, type Draft } from '@/lib/contracts/abandon-sending-suite';
import { DATA_DIR } from '@/lib/db';
import { PAPER_NOTICE_VERSION, PAPER_STATEMENT_VERSION } from '@/lib/paper-signing/texts';
import { expectSwitchedCallsReviewed, installSwitchedCallRecorder, type SwitchedRegistryCalls } from '@/lib/case-custody-record/switched-registry-calls-test-kit';
import { callAs } from '@/lib/pg/concurrent-route-test-kit';
import { withTx } from '@/lib/pg/database';
import { setupRouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { RequestContext } from '@/lib/request-context';
import { taipeiDateOf } from '@/lib/review-period';
import { POST as postTerminate } from './[id]/terminate/route';

// 屋主接手之後用紙本簽署（#1594 預審必改 4，ADR-0124 決議 7）。
// 紙本簽署的「主辦方」是上傳掃描檔並作聲明的那一方，也就是今天的經手方：確認頁上的名稱、個資告知寫的蒐集者，都是它。
// 主辦方自己的當事人席位不必再點確認連結。屋主經手時照自管規則，屋主就是出租人（甲方），需要確認的對方只有承租人。
// 業者經手時不變：業者不是當事人，屋主與承租人都要確認。
// 接縫是 route handler 的回應，資料庫是 PGlite 的 app_rw，RLS、觸發器與 authorize() 都生效。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return { ...(await importOriginal<typeof import('@/lib/db')>()), DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'owner-paper-signing-')) };
});
vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/concurrent-route-test-kit')).callerRequestContext,
}));
vi.mock('@/lib/signing-module/mock-adapter', async (importOriginal) =>
  (await import('@/app/api/contracts/create-task-hook-test-kit')).withCreateTaskHook(await importOriginal<typeof import('@/lib/signing-module/mock-adapter')>()),
);
afterAll(() => fs.rmSync(DATA_DIR, { recursive: true, force: true }));

let switchedCalls!: SwitchedRegistryCalls;
const t = setupDraftKit(async () => {
  const kit = await setupRouteDb();
  await kit.reset();
  switchedCalls = await installSwitchedCallRecorder(kit);
  return { kit, driver: switchedCalls.driver, close: () => kit.close() };
});

const ids = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method, headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
const publicReq = (method: string, body?: unknown) =>
  new Request('http://localhost/api/paper-confirm/x', {
    method,
    headers: { 'content-type': 'application/json', 'user-agent': 'owner-paper-test' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }) as never;
type Reply = { status: number; body: Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
const as = async (rc: RequestContext, call: () => Promise<Response>): Promise<Reply> => {
  const res = await callAs(rc, call);
  return { status: res.status, body: (await res.json()) as Reply['body'] };
};
const inOrg = <T>(orgId: string, sql: string, values: unknown[] = [], caseId?: string) =>
  withTx({ kind: 'org', orgId, record: caseId ? { kind: 'case', id: caseId } : undefined }, async (tx) => (await tx.query<T>(sql, values)).rows);

const PDF = new TextEncoder().encode('%PDF-1.7\n紙本掃描檔的內容\n%%EOF');
function uploadRequest(): NextRequest {
  const form = new FormData();
  form.append('file', new File([PDF as BlobPart], 'scan.pdf', { type: 'application/pdf' }));
  form.append('signed_on', taipeiDateOf(new Date()));
  for (const key of ['declared_scan_complete', 'declared_counterparty_informed', 'declared_authorized']) form.append(key, 'true');
  return new NextRequest('http://localhost/api/contracts/x/paper-signing', { method: 'POST', body: form });
}

/** 這件案件的屋主，用他自己的組織操作。 */
async function ownerOf(d: Draft): Promise<Draft['host']> {
  const [lessor] = await inOrg<{ party_id: string }>(d.host.orgId, `SELECT party_id FROM org.case_members WHERE case_id = $1 AND relation = 'lessor' AND upper_inf(valid_period)`, [d.caseId]);
  return { kind: 'org', orgId: t.db.kit.orgB, hasPracticeEntity: false, userId: newUlid(), partyId: lessor.party_id, role: 'admin', requestId: 't' };
}
async function terminate(d: Draft): Promise<void> {
  const [link] = await inOrg<{ id: string }>(d.host.orgId, `SELECT prerequisite_case_id AS id FROM org.case_links WHERE case_id = $1 AND kind = 'managed_under'`, [d.caseId]);
  expect((await as(d.host, () => postTerminate(req('POST', { reason: '雙方合意終止' }), ids(link.id)))).status).toBe(200);
}
const orgNames = async (): Promise<{ practice: string; owner: string }> => {
  const names = await t.db.kit.asOwner(async (db) => (await db.query<{ id: string; name: string }>('SELECT id, name FROM control.orgs WHERE id = ANY($1)', [[t.db.kit.orgA, t.db.kit.orgB]])).rows);
  const of = (id: string) => names.find((n) => n.id === id)!.name;
  return { practice: of(t.db.kit.orgA), owner: of(t.db.kit.orgB) };
};

describe('屋主接手草稿之後用紙本簽署', () => {
  it('確認頁與個資告知寫屋主的組織，不寫前一手業者；屋主是出租人，只有承租人要確認，承租人確認後合約完成', async () => {
    const d = await t.d.build.managed_lease();
    const owner = await ownerOf(d);
    await terminate(d);
    const mine: Draft = { ...d, host: owner };
    const names = await orgNames();
    expect(names.owner).not.toBe(names.practice);

    // 送簽前的檢查：紙本不會被「沒有需要確認的對方」擋下，對方是承租人
    const checked = await as(owner, () => getSendCheck(new NextRequest('http://localhost/api/x?method=paper'), ids(d.contractId)));
    expect(checked, JSON.stringify(checked.body).slice(0, 400)).toMatchObject({ status: 200, body: { data: { sendable: true, method: 'paper' } } });

    const sent = await t.d.send(mine, { method: 'paper' });
    expect(sent, JSON.stringify(sent.body).slice(0, 400)).toMatchObject({ status: 200 });
    const uploaded = await as(owner, () => postUpload(uploadRequest(), ids(d.contractId)));
    expect(uploaded.status, JSON.stringify(uploaded.body).slice(0, 400)).toBe(201);

    // 席位：屋主自己是主辦方的當事人席位（甲方），需要確認的只有乙方
    const links = uploaded.body.data.links as { role: string; code: string }[];
    expect(links.map((l) => l.role)).toEqual(['party_b']);
    expect(await inOrg(owner.orgId, 'SELECT host_role FROM org.paper_signings', [], d.caseId)).toEqual([{ host_role: 'party_a' }]);

    // 確認頁與個資告知
    const view = await getPublicView(publicReq('GET'), { params: Promise.resolve({ code: links[0].code }) });
    expect(view.status).toBe(200);
    const page = ((await view.json()) as Reply['body']).data;
    expect(page.practice_name).toBe(names.owner);
    const notice = (page.notice.paragraphs as string[]).join('\n');
    expect(notice).toContain(names.owner);
    expect(notice).not.toContain(names.practice);
    // 留存的快照也是屋主
    expect(await inOrg(owner.orgId, `SELECT snapshot ->> 'practice_name' AS name FROM org.paper_confirmations`, [], d.caseId)).toEqual([{ name: names.owner }]);

    // 屋主讀得到進度，只有一個席位
    const status = await as(owner, () => getPaperStatus(req('GET'), ids(d.contractId)));
    expect(status.body.data.seats.map((s: { role: string }) => s.role)).toEqual(['party_b']);

    // 承租人確認：合約完成，不必屋主再點自己的確認連結
    const confirmed = await postConfirm(publicReq('POST', { noticeVersion: PAPER_NOTICE_VERSION, statementVersion: PAPER_STATEMENT_VERSION }), { params: Promise.resolve({ code: links[0].code }) });
    expect(confirmed.status).toBe(200);
    expect(await inOrg(owner.orgId, 'SELECT c.status, k.state FROM org.contracts c JOIN org.cases k ON k.org_id = c.org_id AND k.id = c.case_id WHERE c.id = $1', [d.contractId], d.caseId)).toEqual([
      { status: 'completed', state: 'active' },
    ]);
  });
});

describe('業者經手時不變', () => {
  it('代管租賃由業者紙本送簽：業者不是當事人，屋主與承租人都要確認，確認頁寫業者', async () => {
    const d = await t.d.build.managed_lease();
    const names = await orgNames();
    const sent = await t.d.send(d, { method: 'paper' });
    expect(sent, JSON.stringify(sent.body).slice(0, 400)).toMatchObject({ status: 200 });
    const uploaded = await as(d.host, () => postUpload(uploadRequest(), ids(d.contractId)));
    expect(uploaded.status, JSON.stringify(uploaded.body).slice(0, 400)).toBe(201);
    const links = uploaded.body.data.links as { role: string; code: string }[];
    expect(links.map((l) => l.role).sort()).toEqual(['party_a', 'party_b']);
    expect(await inOrg(d.host.orgId, 'SELECT host_role FROM org.paper_signings')).toEqual([{ host_role: null }]);
    const view = await getPublicView(publicReq('GET'), { params: Promise.resolve({ code: links[0].code }) });
    expect((((await view.json()) as Reply['body']).data).practice_name).toBe(names.practice);
  });
});

describe('屋主切過去的交易', () => {
  it('紙本簽署的流程裡呼叫的 registry 函式都審過', () => expectSwitchedCallsReviewed(switchedCalls.seen));
});
