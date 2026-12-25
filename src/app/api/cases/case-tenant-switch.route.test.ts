import { NextRequest } from 'next/server';
import fs from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAccount } from '@/lib/auth/account-service';
import { findOrCreateParty, insertCaseMember, listCaseEvents, listCaseMembers } from '@/lib/case-store';
import { closeMemberPeriod } from '@/lib/case-store/repository';
import { createContractSubscriber } from '@/lib/contract-signing';
import { loadDraftEdit } from '@/lib/contract-draft/load';
import { loadContractWizard } from '@/lib/contract-wizard-load';
import { getContract } from '@/lib/contracts';
import { DATA_DIR } from '@/lib/db';
import { createVerifiedProperty } from '@/lib/ownership/test-kit';
import { withTx } from '@/lib/pg/database';
import { actAs, actAsContext, setupRouteDb, type RouteDb } from '@/lib/pg/route-test-kit';
import { pageText, readPdfItems, squash } from '@/lib/pdf-text-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import { taipeiDateOf } from '@/lib/review-period';
import { contractSubject } from '@/lib/signing-module';
import type { Contract, LeaseContract } from '@/lib/types';
import { POST as copy } from '../contracts/[id]/copy/route';
import { GET as pdf } from '../contracts/[id]/pdf/route';
import { GET as getContractRoute, PUT } from '../contracts/[id]/route';
import { POST as voidContract } from '../contracts/[id]/void/route';
import { deliverDraft } from '../contracts/review-delivery-test-kit';
import { POST as create } from '../contracts/route';
import { checkThenSend } from '../contracts/send-check-test-kit';
import { POST as advance } from '../mock/advance/route';
import { GET as tenantInspections } from '../tenant/cases/[id]/inspections/route';
import { GET as tenantCertificates } from '../tenant/cases/[id]/inspection-certificates/route';
import { GET as tenantRepairs } from '../tenant/cases/[id]/repairs/route';
import { GET as tenantCase } from '../tenant/cases/[id]/route';
import { GET as tenantSignedPdf } from '../tenant/cases/[id]/signed-pdf/route';
import { GET as tenantCases } from '../tenant/cases/route';
import { PATCH as patchMember } from './[id]/members/[memberId]/route';
import { POST as addMember } from './[id]/members/route';

// #1268：合約被拒簽或撤回後換承租人再送簽，前一位承租人讀不到案件、新的合約與已簽的檔案（ADR-0023 決議 5、ADR-0006）。
// 更正同一位承租人的 Email 不是換人。接縫是 route：建約、送簽、模擬簽署、撤回、複製、更正成員，再用承租人的身分讀。
// 真實 PostgreSQL 的讀取拒絕在 src/lib/case-store/tenant-switch-suite.ts。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return { ...(await importOriginal<typeof import('@/lib/db')>()), DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'tenant-switch-')) };
});
vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(async () => {
  await kit.close();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});
beforeEach(async () => {
  await kit.reset();
  actAs(kit.orgA);
});

const A = 'tenant-a@example.com';
const B = 'tenant-b@example.com';
const C = 'tenant-c@example.com';
const D = 'tenant-d@example.com';

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method = 'GET', body?: unknown) => new NextRequest('http://localhost/api/x', { method, body: body === undefined ? undefined : JSON.stringify(body) });
const inA = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA }, fn);

const SIGNATURE_FIELDS = [
  { id: 'f1', signer: 'party_a', page: 0, x: 0.6, y: 0.8, w: 0.2, h: 0.1 },
  { id: 'f2', signer: 'party_b', page: 0, x: 0.1, y: 0.8, w: 0.2, h: 0.1 },
];
const FIELDS = { landlordName: '林房東', landlordEmail: 'landlord@example.com', tenantName: '王租客', tenantEmail: A, startDate: '2026-09-01', endDate: '2027-08-31', rent: 21000 };

const edit = async (contractId: string, fields: Record<string, unknown>) =>
  expect((await PUT(req('PUT', { fields, signature_fields: SIGNATURE_FIELDS, signing_method: 'online' }), ctx(contractId))).status).toBe(200);
const send = async (contractId: string) => {
  await deliverDraft(contractId);
  return checkThenSend(contractId);
};
const sendOk = async (contractId: string) => expect((await send(contractId)).res.status).toBe(200);

/** 建約並送簽給 A。 */
async function sentToA(): Promise<{ caseId: string; contractId: string }> {
  const res = await create(req('POST', { property_id: await createVerifiedProperty(kit), case_kind: 'lease' }));
  expect(res.status).toBe(201);
  const { id: contractId, case_id: caseId } = (await json(res)).data;
  await edit(contractId, FIELDS);
  await sendOk(contractId);
  return { caseId, contractId };
}

const advanceTo = async (contractId: string, event: string) =>
  expect((await advance(req('POST', { contract_id: contractId, event, reason: event === 'declined' ? '不租了' : undefined }))).status).toBe(200);
const stop = async (contractId: string, how: 'declined' | 'voided') => {
  if (how === 'declined') await advanceTo(contractId, 'declined');
  else expect((await voidContract(req('POST', { reason: '換承租人' }), ctx(contractId))).status).toBe(200);
};
const copyOf = async (contractId: string): Promise<string> => {
  const res = await copy(req('POST'), ctx(contractId));
  expect(res.status).toBe(201);
  const id = (await json(res)).data.id as string;
  // 複製的草稿還沒選簽署方式（#1137）
  expect((await PUT(req('PUT', { signing_method: 'online' }), ctx(id))).status).toBe(200);
  return id;
};
const fieldsOf = async (contractId: string) => (await inA((tx) => getContract(tx, contractId)) as LeaseContract).fields;

const membersOf = (caseId: string) => inA((tx) => listCaseMembers(tx, caseId));
/** 每一位承租人的 Email 與現在有沒有效，依加入順序。 */
const lessees = async (caseId: string) =>
  (await membersOf(caseId)).filter((m) => m.relation === 'lessee').sort((x, y) => x.id.localeCompare(y.id)).map((m) => [m.email, m.validUntil === null]);
const memberEvents = async (caseId: string) => (await inA((tx) => listCaseEvents(tx, caseId))).filter((e) => e.type.startsWith('member_')).map((e) => ({ type: e.type, payload: e.payload }));
const memberAudits = async () =>
  (await inA((tx) => tx.query<{ action: string; payload: unknown }>(`SELECT action, payload FROM audit.events WHERE action LIKE 'case_member.%' ORDER BY seq`))).rows;
/** 簽署邀請寄給誰：這份合約的簽署任務上，乙方的 Email。 */
const invited = async (contractId: string) =>
  (await inA((tx) => tx.query<{ email: string }>(`SELECT s.email FROM org.signers s JOIN org.sign_tasks t ON t.id = s.sign_task_id WHERE t.subject_id = $1 AND s.role = 'party_b'`, [contractId]))).rows.map((r) => r.email);
const correct = async (caseId: string, from: string, to: string) => {
  const member = (await membersOf(caseId)).find((m) => m.email === from && m.relation === 'lessee' && m.validUntil === null)!;
  return patchMember(req('PATCH', { email: to }), { params: Promise.resolve({ id: caseId, memberId: member.id }) });
};
const correctOk = async (caseId: string, from: string, to: string) => expect((await correct(caseId, from, to)).status).toBe(200);

const READS = { 案件: tenantCase, 已簽檔案: tenantSignedPdf, 點交: tenantInspections, 點交證書: tenantCertificates, 報修: tenantRepairs };
/** 用這個 Email 的承租人身分讀，讀完換回業者。 */
async function asTenant<T>(email: string, fn: () => Promise<T>): Promise<T> {
  const partyId = await withTx({ kind: 'control' }, async (tx) => (await tx.query<{ id: string }>('SELECT id FROM control.parties WHERE email = $1', [email])).rows[0].id);
  actAsContext({ kind: 'party', userId: newUlid(), partyId, requestId: 't' });
  try {
    return await fn();
  } finally {
    actAs(kit.orgA);
  }
}
const statusFor = (email: string, caseId: string, route = tenantCase) => asTenant(email, async () => (await route(req(), ctx(caseId))).status);
const snap = async (res: Response) => ({ status: res.status, body: await res.text(), headers: [...res.headers.entries()] });
/** 每一個入口的回應都和案件不存在時完全相同，清單也沒有這件案件。 */
const expectShutOut = (email: string, caseId: string) =>
  asTenant(email, async () => {
    for (const [name, route] of Object.entries(READS)) {
      const answer = await snap(await route(req(), ctx(caseId)));
      expect(answer.status, name).toBe(404);
      expect(answer, name).toEqual(await snap(await route(req(), ctx(newUlid()))));
    }
    expect((await json(await tenantCases())).data).toEqual([]);
  });

describe('換承租人之後重新送簽', () => {
  it.each(['declined', 'voided'] as const)('合約 %s 後換人：前一位讀不到案件、合約與已簽的檔案，新的承租人讀得到', async (how) => {
    const { caseId, contractId } = await sentToA();
    expect(await statusFor(A, caseId)).toBe(200);
    await stop(contractId, how);
    const next = await copyOf(contractId);
    await edit(next, { ...FIELDS, tenantName: '周先生', tenantEmail: C });
    await sendOk(next);

    await expectShutOut(A, caseId);
    expect(await statusFor(C, caseId)).toBe(200);
    await advanceTo(next, 'signed');
    await advanceTo(next, 'completed');
    await expectShutOut(A, caseId);
    expect(await statusFor(C, caseId, tenantSignedPdf)).toBe(200);
  });

  it('舊的成員列留著，換人與加入寫進案件事件與稽核紀錄，只放編號', async () => {
    const { caseId, contractId } = await sentToA();
    await stop(contractId, 'declined');
    const next = await copyOf(contractId);
    await edit(next, { ...FIELDS, tenantName: '周先生', tenantEmail: C });
    await sendOk(next);

    expect(await lessees(caseId)).toEqual([[A, false], [C, true]]);
    const [a, c] = (await membersOf(caseId)).filter((m) => m.relation === 'lessee').sort((x, y) => x.id.localeCompare(y.id));
    expect(await memberEvents(caseId)).toEqual([
      { type: 'member_added', payload: { relation: 'lessee', partyId: a.partyId } },
      { type: 'member_ended', payload: { relation: 'lessee', partyId: a.partyId } },
      { type: 'member_added', payload: { relation: 'lessee', partyId: c.partyId } },
    ]);
    expect((await memberAudits()).slice(-2)).toEqual([
      { action: 'case_member.end', payload: { relation: 'lessee', party_id: a.partyId } },
      { action: 'case_member.add', payload: { relation: 'lessee', party_id: c.partyId } },
    ]);
  });

  it.each(['declined', 'voided'] as const)('合約 %s 後沒有換人：成員不變，也不多寫事件與稽核', async (how) => {
    const { caseId, contractId } = await sentToA();
    const before = { members: await membersOf(caseId), events: await memberEvents(caseId), audits: await memberAudits() };
    await stop(contractId, how);
    await sendOk(await copyOf(contractId));
    expect({ members: await membersOf(caseId), events: await memberEvents(caseId), audits: await memberAudits() }).toEqual(before);
  });

  it('換人時，共同承租人不受影響', async () => {
    const { caseId, contractId } = await sentToA();
    expect((await addMember(req('POST', { email: D, name: '陳先生' }), ctx(caseId))).status).toBe(201);
    await stop(contractId, 'declined');
    const next = await copyOf(contractId);
    await edit(next, { ...FIELDS, tenantName: '周先生', tenantEmail: C });
    await sendOk(next);
    expect((await membersOf(caseId)).find((m) => m.relation === 'co_lessee')).toMatchObject({ email: D, validUntil: null });
    expect(await statusFor(D, caseId)).toBe(200);
    await expectShutOut(A, caseId);
  });
});

describe('更正同一位承租人的 Email 之後', () => {
  it('簽署中更正再撤回：新草稿帶更正後的 Email，邀請與成員都是同一個人，更正前的 Email 讀不到；舊合約的內容不改', async () => {
    const { caseId, contractId } = await sentToA();
    await correctOk(caseId, A, B);
    await stop(contractId, 'voided');
    const old = await fieldsOf(contractId);
    const before = { members: await membersOf(caseId), events: await memberEvents(caseId) };

    const next = await copyOf(contractId);
    expect(await fieldsOf(next)).toEqual({ ...old, tenantEmail: B });
    await sendOk(next);
    expect(await invited(next)).toEqual([B]);
    expect({ members: await membersOf(caseId), events: await memberEvents(caseId) }).toEqual(before);
    await expectShutOut(A, caseId);
    expect(await statusFor(B, caseId)).toBe(200);
    expect(old.tenantEmail).toBe(A);
    expect(await fieldsOf(contractId)).toEqual(old);
  });

  it('連續更正兩次、拒簽後複製：帶最後一次更正的 Email，前兩個都讀不到', async () => {
    const { caseId, contractId } = await sentToA();
    await correctOk(caseId, A, B);
    await correctOk(caseId, B, D);
    await stop(contractId, 'declined');
    const next = await copyOf(contractId);
    expect((await fieldsOf(next)).tenantEmail).toBe(D);
    await sendOk(next);
    expect(await invited(next)).toEqual([D]);
    expect(await lessees(caseId)).toEqual([[A, false], [B, false], [D, true]]);
    for (const email of [A, B]) await expectShutOut(email, caseId);
    expect(await fieldsOf(contractId)).toMatchObject({ tenantEmail: A });
  });

  /** 撤回後先複製，再更正：草稿存的是更正前的 Email。 */
  async function copiedThenCorrected() {
    const { caseId, contractId } = await sentToA();
    await stop(contractId, 'voided');
    const next = await copyOf(contractId);
    await correctOk(caseId, A, B);
    return { caseId, next, before: { members: await membersOf(caseId), events: await memberEvents(caseId) } };
  }

  it('複製之後才更正：記錄交付日時草稿帶入更正後的 Email，邀請寄給更正後的 Email，成員不變', async () => {
    const { caseId, next, before } = await copiedThenCorrected();
    expect((await fieldsOf(next)).tenantEmail).toBe(A);
    // 第一次記錄：帶入更正後的 Email 不設下限，平台外的舊日期（send 記的是 2026-01-01）不會被擋下（#1312）
    await sendOk(next);
    expect((await fieldsOf(next)).tenantEmail).toBe(B);
    expect(await invited(next)).toEqual([B]);
    expect({ members: await membersOf(caseId), events: await memberEvents(caseId) }).toEqual(before);
    await expectShutOut(A, caseId);
  });

  it('記錄交付日之後才更正：合約內容變了，要重新交付才能送簽，不會寄給更正前的 Email', async () => {
    const { caseId, contractId } = await sentToA();
    await stop(contractId, 'voided');
    const next = await copyOf(contractId);
    await deliverDraft(next);
    await correctOk(caseId, A, B);
    const { check } = await checkThenSend(next);
    expect(check.reasons.map((r) => r.code)).toEqual(['review_not_delivered']);
    expect(await invited(next)).toEqual([]);
    // 記錄過之後帶入更正後的 Email 是內容改動：重新交付不得早於今天（#1312）。第一次記錄時帶入不設下限，見上一題
    await expect(deliverDraft(next)).rejects.toThrow('最早能填');
    await deliverDraft(next, taipeiDateOf(new Date()));
    expect((await fieldsOf(next)).tenantEmail).toBe(B);
    // 今天才交付，審閱期還沒滿：送不出去，也就不會寄給任何人
    expect((await checkThenSend(next)).check.reasons.map((r) => r.code)).toEqual(['review_period_open']);
    expect(await invited(next)).toEqual([]);
    await expectShutOut(A, caseId);
  });

  it('記錄交付日之後才更正、再填早於今天的日期被擋下：資料庫整筆回滾，Email 與交付日都留原樣，畫面不會看到清空一半的草稿（#1312）', async () => {
    const { caseId, contractId } = await sentToA();
    await stop(contractId, 'voided');
    const next = await copyOf(contractId);
    await deliverDraft(next);
    await correctOk(caseId, A, B);
    const before = (await inA((tx) => getContract(tx, next))) as LeaseContract;
    expect(before.review_delivered_on).toBe('2026-01-01');
    expect(before.changed_after_delivery_on ?? null).toBeNull();

    await expect(deliverDraft(next, '2026-01-02')).rejects.toThrow('400');

    const after = (await inA((tx) => getContract(tx, next))) as LeaseContract;
    expect(after.review_delivered_on).toBe('2026-01-01');
    expect(after.fields.tenantEmail).toBe(A);
    expect(after.changed_after_delivery_on ?? null).toBeNull();
  });

  it('預覽的 PDF 印更正後的 Email：業者交付的合約和送簽的相同', async () => {
    const { next } = await copiedThenCorrected();
    const pages = await readPdfItems(new Uint8Array(await (await pdf(req(), ctx(next))).arrayBuffer()));
    const text = squash(pages.map(pageText).join(''));
    expect(text).toContain(B);
    expect(text).not.toContain(A);
  });

  const DRAFT_READS: Record<string, (id: string) => Promise<Contract>> = {
    '讀合約的 API': async (id) => (await json(await getContractRoute(req(), ctx(id)))).data,
    草稿續編頁: async (id) => {
      const load = await loadDraftEdit(id);
      if (load.kind !== 'ok') throw new Error(load.kind);
      return load.view.contract;
    },
    建約精靈: async (id) => {
      const load = await loadContractWizard(id);
      if (load.kind !== 'ok') throw new Error(load.kind);
      return load.contract;
    },
  };
  it.each(Object.entries(DRAFT_READS))('%s：草稿讀出更正後的 Email，和預覽相同；只在讀取時帶入，不寫資料庫', async (_label, read) => {
    const { next } = await copiedThenCorrected();
    expect((await read(next)).fields).toMatchObject({ tenantName: '王租客', tenantEmail: B });
    expect((await fieldsOf(next)).tenantEmail).toBe(A);
  });

  it.each(Object.entries(DRAFT_READS))('%s：已撤回的合約仍是送簽時的 Email', async (_label, read) => {
    const { caseId, contractId } = await sentToA();
    await stop(contractId, 'voided');
    await correctOk(caseId, A, B);
    expect((await read(contractId)).fields).toMatchObject({ tenantEmail: A });
  });

  it('記錄交付日之後才更正：草稿續編頁的送簽前檢查仍提示要重新交付', async () => {
    const { caseId, contractId } = await sentToA();
    await stop(contractId, 'voided');
    const next = await copyOf(contractId);
    await deliverDraft(next);
    await correctOk(caseId, A, B);
    const load = await loadDraftEdit(next);
    expect(load.kind === 'ok' && load.view.sendCheck?.reasons.map((r) => r.code)).toEqual(['review_not_delivered']);
  });

  it('存檔也帶入更正後的 Email：請求裡帶更正前的 Email 會被換掉', async () => {
    const { next } = await copiedThenCorrected();
    await edit(next, { ...FIELDS, rent: 22000 });
    expect(await fieldsOf(next)).toMatchObject({ rent: 22000, tenantEmail: B });
  });

  it('產出 PDF 的期間才更正：建立簽署任務之前擋下，不會寄給更正前的 Email', async () => {
    const { next } = await copiedThenCorrected();
    const beforeSend = createContractSubscriber().beforeSend!;
    for (const method of ['online', 'paper'] as const) {
      await expect(inA((tx) => beforeSend(tx, contractSubject(next), { method }))).rejects.toMatchObject({ status: 409, message: expect.stringContaining('承租人的 Email 剛更正') });
    }
  });

  it('更正錯了要改回原本的 Email：先在案件更正回去，草稿就能用原本的 Email 送簽', async () => {
    const { caseId, contractId } = await sentToA();
    await stop(contractId, 'voided');
    const next = await copyOf(contractId);
    await correctOk(caseId, A, B);
    await correctOk(caseId, B, A);
    await sendOk(next);
    expect(await invited(next)).toEqual([A]);
    await expectShutOut(B, caseId);
  });

  it('更正之後才換人：更正後的承租人也讀不到', async () => {
    const { caseId, contractId } = await sentToA();
    await correctOk(caseId, A, B);
    await stop(contractId, 'voided');
    const next = await copyOf(contractId);
    await edit(next, { ...FIELDS, tenantName: '周先生', tenantEmail: C });
    await sendOk(next);
    for (const email of [A, B]) await expectShutOut(email, caseId);
    expect(await lessees(caseId)).toEqual([[A, false], [B, false], [C, true]]);
  });
});

describe('換人之後複製更早的合約', () => {
  it.each([
    ['從沒登入過平台', false],
    ['自己登入過平台，帳號的顯示名稱是 Email 的前半段', true],
  ])('新的承租人%s：新草稿的乙方是案件現在的承租人，姓名取自合約，不帶前一位的姓名、Email 與聯絡資料', async (_label, loggedIn) => {
    if (loggedIn) await withTx({ kind: 'control' }, (tx) => createAccount(tx, { email: C, now: new Date() }));
    const { caseId, contractId } = await sentToA();
    await stop(contractId, 'declined');
    const next = await copyOf(contractId);
    await edit(next, { ...FIELDS, partyB: { phone: '0912345678' } });
    await sendOk(next);
    await stop(next, 'declined');
    const third = await copyOf(next);
    await edit(third, { ...FIELDS, tenantName: '周先生', tenantEmail: C, partyB: { phone: '0987654321' } });
    await sendOk(third);
    await stop(third, 'declined');

    const again = await fieldsOf(await copyOf(next));
    expect(again).toMatchObject({ tenantName: '周先生', tenantEmail: C });
    expect(again.partyB).toBeUndefined();
    await expectShutOut(A, caseId);
  });

  it('案件的合約都對不到現在的承租人：姓名留空，送簽前檢查擋下', async () => {
    const { caseId, contractId } = await sentToA();
    await stop(contractId, 'declined');
    // 建立不出合約的成員資料：直接換掉有效的承租人
    await inA(async (tx) => {
      const former = (await listCaseMembers(tx, caseId)).find((m) => m.relation === 'lessee')!;
      await closeMemberPeriod(tx, former.id);
      await insertCaseMember(tx, caseId, { partyId: await findOrCreateParty(tx, D, '帳號的顯示名稱'), relation: 'lessee' }, new Date());
    });
    const next = await copyOf(contractId);
    expect(await fieldsOf(next)).toMatchObject({ tenantName: '', tenantEmail: D });
    const { check } = await send(next);
    expect(check.reasons).toContainEqual(expect.objectContaining({ code: 'fields_missing', field: expect.stringContaining('姓名') }));
    expect(await invited(next)).toEqual([]);
  });
});

// #1337：更換承租人時，前一位承租人的聯絡資料（地址、電話、個人或公司）不留給新的承租人。出租人的聯絡資料不動。
// 更正同一位承租人的 Email 不算換人（#1277 驗收條件），聯絡資料保留：讀取、存檔、送簽、複製、續約五條路徑都一樣。
// 真的換人的路徑有兩條：複製給不同的承租人、草稿存檔時 Email 換成另一個人（逐項比對，和存著的相同的項目清掉，新填的留下）。
describe('更換承租人時清掉承租人的聯絡資料（#1337）', () => {
  const LESSOR = { kind: 'person', registeredAddress: '臺北市（示範）大安區測試路 10 號', mailingAddress: '臺北市（示範）大安區測試路 10 號 3 樓', phone: '0912000111' };
  const LESSEE = { kind: 'company', registeredAddress: '新北市（示範）板橋區測試街 20 號', mailingAddress: '新北市（示範）板橋區測試街 20 號 5 樓', phone: '0922000222' };
  const WITH_CONTACT = { ...FIELDS, partyA: LESSOR, partyB: LESSEE };

  async function sentWithContact() {
    const res = await create(req('POST', { property_id: await createVerifiedProperty(kit), case_kind: 'lease' }));
    const { id: contractId, case_id: caseId } = (await json(res)).data;
    await edit(contractId, WITH_CONTACT);
    await sendOk(contractId);
    return { caseId, contractId };
  }

  it('複製給不同的承租人：新草稿沒有前一位的聯絡資料，出租人的不動', async () => {
    const { contractId } = await sentWithContact();
    await stop(contractId, 'declined');
    const next = await copyOf(contractId);
    await edit(next, { ...WITH_CONTACT, tenantName: '周先生', tenantEmail: C, partyB: { phone: '0987654321' } });
    await sendOk(next);
    await stop(next, 'declined');
    // 案件現在的承租人是 C：複製更早的那一份（承租人是 A），不帶 A 的聯絡資料
    const again = await fieldsOf(await copyOf(contractId));
    expect(again).toMatchObject({ tenantEmail: C, partyA: LESSOR });
    expect(again.partyB).toBeUndefined();
  });

  it('複製時 Email 被案件更正過：是同一位承租人，聯絡資料保留，出租人的也不動', async () => {
    const { caseId, contractId } = await sentWithContact();
    await stop(contractId, 'voided');
    await correctOk(caseId, A, B);
    const next = await fieldsOf(await copyOf(contractId));
    expect(next).toMatchObject({ tenantEmail: B, partyA: LESSOR, partyB: LESSEE });
  });

  it('草稿讀取與存檔帶入更正後的 Email：聯絡資料保留；讀取不寫資料庫，存檔才寫', async () => {
    const { caseId, contractId } = await sentWithContact();
    await stop(contractId, 'voided');
    const next = await copyOf(contractId);
    await correctOk(caseId, A, B);
    const read = (await json(await getContractRoute(req(), ctx(next)))).data;
    expect(read.fields).toMatchObject({ tenantEmail: B, partyA: LESSOR, partyB: LESSEE });
    expect(await fieldsOf(next)).toMatchObject({ tenantEmail: A, partyB: LESSEE });
    // 存檔時請求還帶著更正前的 Email：Email 換成更正後的，聯絡資料不動
    await edit(next, { ...WITH_CONTACT, rent: 22000 });
    expect(await fieldsOf(next)).toMatchObject({ rent: 22000, tenantEmail: B, partyA: LESSOR, partyB: LESSEE });
  });

  it('更正之後第一次存檔，請求帶的是畫面讀到的更正後 Email：不被當成換人，聯絡資料保留（存著的還是更正前的 Email）', async () => {
    const { caseId, contractId } = await sentWithContact();
    await stop(contractId, 'voided');
    const next = await copyOf(contractId);
    await correctOk(caseId, A, B);
    expect(await fieldsOf(next)).toMatchObject({ tenantEmail: A });
    await edit(next, { ...WITH_CONTACT, tenantEmail: B, rent: 23000 });
    expect(await fieldsOf(next)).toMatchObject({ rent: 23000, tenantEmail: B, partyA: LESSOR, partyB: LESSEE });
  });

  it('更正之後送簽：送出的合約仍有承租人的聯絡資料', async () => {
    const { caseId, contractId } = await sentWithContact();
    await stop(contractId, 'voided');
    const next = await copyOf(contractId);
    await correctOk(caseId, A, B);
    await sendOk(next);
    expect(await fieldsOf(next)).toMatchObject({ tenantEmail: B, partyB: LESSEE });
  });

  it('更正之後才換人：換成另一個人時，更正後的承租人的聯絡資料不留給新的承租人', async () => {
    const { caseId, contractId } = await sentWithContact();
    await stop(contractId, 'voided');
    const next = await copyOf(contractId);
    await correctOk(caseId, A, B);
    await edit(next, { ...WITH_CONTACT, tenantName: '周先生', tenantEmail: C });
    const saved = await fieldsOf(next);
    expect(saved).toMatchObject({ tenantEmail: C, partyA: LESSOR });
    expect(saved.partyB).toBeUndefined();
  });

  it('草稿存檔時 Email 換成另一個人、聯絡資料原封不動：聯絡資料清掉；同時給了新的聯絡資料就用新的', async () => {
    const { contractId } = await sentWithContact();
    await stop(contractId, 'voided');
    const next = await copyOf(contractId);
    await edit(next, { ...WITH_CONTACT, tenantName: '周先生', tenantEmail: C });
    const cleared = await fieldsOf(next);
    expect(cleared).toMatchObject({ tenantEmail: C, partyA: LESSOR });
    expect(cleared.partyB).toBeUndefined();
    const fresh = { phone: '0987654321' };
    await edit(next, { ...WITH_CONTACT, tenantName: '陳先生', tenantEmail: D, partyB: fresh });
    expect((await fieldsOf(next)).partyB).toEqual(fresh);
  });

  it('換成另一位承租人時只改了電話：前一位的地址不留，新填的電話留下', async () => {
    const { contractId } = await sentWithContact();
    await stop(contractId, 'voided');
    const next = await copyOf(contractId);
    await edit(next, { ...WITH_CONTACT, tenantName: '周先生', tenantEmail: C, partyB: { ...LESSEE, phone: '0987654321' } });
    expect((await fieldsOf(next)).partyB).toEqual({ kind: 'company', phone: '0987654321' });
  });

  it('原本沒有 Email、後來才填：不算換人，先填的地址電話保留', async () => {
    const res = await create(req('POST', { property_id: await createVerifiedProperty(kit), case_kind: 'lease' }));
    const contractId = (await json(res)).data.id as string;
    await edit(contractId, { ...WITH_CONTACT, tenantEmail: '' });
    expect((await fieldsOf(contractId)).partyB).toEqual(LESSEE);
    await edit(contractId, WITH_CONTACT);
    expect(await fieldsOf(contractId)).toMatchObject({ tenantEmail: A, partyB: LESSEE });
  });

  it('Email 只是大小寫不同、承租人沒有換：聯絡資料保留', async () => {
    const { contractId } = await sentWithContact();
    await stop(contractId, 'voided');
    const next = await copyOf(contractId);
    await edit(next, { ...WITH_CONTACT, tenantEmail: ` ${A.toUpperCase()} ` });
    expect((await fieldsOf(next)).partyB).toEqual(LESSEE);
  });
});

// #1337 第二段 B1、B2：Email 變空白不算換人。資料留著，記下原本的 Email（partyBEmail，只在空白的期間存在，伺服器寫）。
// 之後填回同一個：資料保留；填另一個：照換人的規則逐項清，PUT 的回應帶 lessee_contact_cleared: true，前端必須重讀草稿。
describe('承租人 Email 變空白（#1337 第二段）', () => {
  const LESSEE = { kind: 'person', registeredAddress: '新北市（示範）板橋區測試街 20 號', mailingAddress: '新北市（示範）板橋區測試街 20 號 5 樓', phone: '0922000222' };
  const WITH_CONTACT = { ...FIELDS, partyB: LESSEE };
  const putRaw = async (contractId: string, fields: Record<string, unknown>) => {
    const res = await PUT(req('PUT', { fields, signature_fields: SIGNATURE_FIELDS, signing_method: 'online' }), ctx(contractId));
    expect(res.status).toBe(200);
    return (await json(res)).data as Record<string, unknown>;
  };
  async function draftWithContact(): Promise<string> {
    const res = await create(req('POST', { property_id: await createVerifiedProperty(kit), case_kind: 'lease' }));
    const contractId = (await json(res)).data.id as string;
    await edit(contractId, WITH_CONTACT);
    return contractId;
  }
  /** 已送簽給 A、撤回，再複製出一份草稿：案件的承租人是 A，之後可以更正 Email。 */
  async function copiedDraft(): Promise<{ caseId: string; next: string }> {
    const sent = await sentToA();
    await stop(sent.contractId, 'voided');
    const next = await copyOf(sent.contractId);
    await edit(next, WITH_CONTACT);
    return { caseId: sent.caseId, next };
  }

  it('A 改到一半存成空白再改回 A：資料全程留著，記下的 Email 在填回之後拿掉，回應沒有 lessee_contact_cleared', async () => {
    const id = await draftWithContact();
    expect(await putRaw(id, { ...WITH_CONTACT, tenantEmail: '' })).not.toHaveProperty('lessee_contact_cleared');
    expect(await fieldsOf(id)).toMatchObject({ tenantEmail: '', partyB: LESSEE, partyBEmail: A });
    // 空白期間再存一次：記著的 Email 不變
    await putRaw(id, { ...WITH_CONTACT, tenantEmail: '', rent: 22000 });
    expect(await fieldsOf(id)).toMatchObject({ rent: 22000, partyB: LESSEE, partyBEmail: A });
    const back = await putRaw(id, { ...WITH_CONTACT, tenantEmail: ` ${A.toUpperCase()} ` });
    expect(back).not.toHaveProperty('lessee_contact_cleared');
    const saved = await fieldsOf(id);
    expect(saved.partyB).toEqual(LESSEE);
    expect(saved).not.toHaveProperty('partyBEmail');
  });

  it('空白之後填 C：照換人的規則逐項清，回應帶 lessee_contact_cleared: true，記著的 Email 拿掉', async () => {
    const id = await draftWithContact();
    await edit(id, { ...WITH_CONTACT, tenantEmail: '' });
    const res = await putRaw(id, { ...WITH_CONTACT, tenantName: '周先生', tenantEmail: C });
    expect(res.lessee_contact_cleared).toBe(true);
    const saved = await fieldsOf(id);
    expect(saved.tenantEmail).toBe(C);
    expect(saved).not.toHaveProperty('partyB');
    expect(saved).not.toHaveProperty('partyBEmail');
    // 前端重讀草稿之後再存：Email 沒再換，不再清
    const again = await putRaw(id, { ...FIELDS, tenantEmail: C });
    expect(again).not.toHaveProperty('lessee_contact_cleared');
    expect(await fieldsOf(id)).not.toHaveProperty('partyB');
    // 前端沒有重讀、用舊內容再存：伺服器分不出「舊內容再存一次」和「新承租人剛好同一個地址」，照請求存。所以前端收到旗標必須重讀草稿
    await putRaw(id, { ...WITH_CONTACT, tenantName: '周先生', tenantEmail: C });
    expect((await fieldsOf(id)).partyB).toEqual(LESSEE);
  });

  it('空白之後填 C 又同時填了新的資料：用新的，沒有清掉任何前一位的資料，回應不帶旗標', async () => {
    const id = await draftWithContact();
    await edit(id, { ...WITH_CONTACT, tenantEmail: '' });
    const fresh = { registeredAddress: '新的戶籍', mailingAddress: '新的通訊', phone: '0987654321' };
    const res = await putRaw(id, { ...FIELDS, tenantEmail: C, partyB: fresh });
    expect(res).not.toHaveProperty('lessee_contact_cleared');
    expect((await fieldsOf(id)).partyB).toEqual(fresh);
  });

  it('先存 C 的地址電話、下一次才存 C 的 Email：C 的資料留下，記錄只在空白期間存在，請求帶的記錄丟掉（#1492）', async () => {
    const id = await draftWithContact();
    const partyB = { ...LESSEE, registeredAddress: '新的戶籍', phone: '0987654321' };
    await putRaw(id, { ...WITH_CONTACT, tenantEmail: '', partyB, partyBNewItems: ['mailingAddress'] });
    expect(await fieldsOf(id)).toMatchObject({ partyB, partyBEmail: A, partyBNewItems: ['registeredAddress', 'phone'] });
    const res = await putRaw(id, { ...WITH_CONTACT, tenantName: '周先生', tenantEmail: C, partyB });
    // 空白之前就有而沒改過的通訊地址清掉
    expect(res.lessee_contact_cleared).toBe(true);
    const saved = await fieldsOf(id);
    expect(saved.partyB).toEqual({ kind: 'person', registeredAddress: '新的戶籍', phone: '0987654321' });
    for (const key of ['partyBEmail', 'partyBNewItems']) expect(saved).not.toHaveProperty(key);
  });

  it('Email 打到一半存成 abc@：和空白同樣處理，資料留著；改回 A 全部保留（#1492）', async () => {
    const id = await draftWithContact();
    expect(await putRaw(id, { ...WITH_CONTACT, tenantEmail: 'abc@' })).not.toHaveProperty('lessee_contact_cleared');
    expect(await fieldsOf(id)).toMatchObject({ partyB: LESSEE, partyBEmail: A });
    expect(await putRaw(id, WITH_CONTACT)).not.toHaveProperty('lessee_contact_cleared');
    expect((await fieldsOf(id)).partyB).toEqual(LESSEE);
  });

  it('只選了「公司」就換人：選擇清掉，回應也帶 lessee_contact_cleared: true（#1492）', async () => {
    const id = await draftWithContact();
    await edit(id, { ...FIELDS, partyB: { kind: 'company' } });
    expect((await putRaw(id, { ...FIELDS, partyB: { kind: 'company' }, tenantEmail: C })).lessee_contact_cleared).toBe(true);
    expect(await fieldsOf(id)).not.toHaveProperty('partyB');
  });

  it('A 直接換成 C：回應帶 lessee_contact_cleared: true', async () => {
    const id = await draftWithContact();
    expect((await putRaw(id, { ...WITH_CONTACT, tenantEmail: C })).lessee_contact_cleared).toBe(true);
  });

  it('請求自己帶 partyBEmail：丟掉；沒有記錄時不會被寫進去，有記錄時以存著的為準', async () => {
    const id = await draftWithContact();
    await putRaw(id, { ...WITH_CONTACT, partyBEmail: 'forged@example.com' });
    expect(await fieldsOf(id)).not.toHaveProperty('partyBEmail');
    await putRaw(id, { ...WITH_CONTACT, tenantEmail: '', partyBEmail: 'forged@example.com' });
    expect(await fieldsOf(id)).toMatchObject({ partyBEmail: A });
    await putRaw(id, { ...WITH_CONTACT, tenantEmail: '', partyBEmail: null });
    expect(await fieldsOf(id)).toMatchObject({ partyBEmail: A });
    // 填的是偽造的那個 Email：和記著的不同，算換人
    expect((await putRaw(id, { ...WITH_CONTACT, tenantEmail: 'forged@example.com', partyBEmail: A })).lessee_contact_cleared).toBe(true);
  });

  it('空白期間案件更正 Email（A 改 B）：記著的 Email 跟著更正，資料保留；讀取不寫資料庫；填 B 或更正前的 A 都不算換人，填 C 才算', async () => {
    const { caseId, next } = await copiedDraft();
    await edit(next, { ...WITH_CONTACT, tenantEmail: '' });
    expect(await fieldsOf(next)).toMatchObject({ partyBEmail: A });
    await correctOk(caseId, A, B);
    const read = (await json(await getContractRoute(req(), ctx(next)))).data;
    expect(read.fields).toMatchObject({ tenantEmail: '', partyB: LESSEE, partyBEmail: B });
    expect(await fieldsOf(next)).toMatchObject({ partyBEmail: A });
    // 空白期間再存：更正寫進記錄
    await edit(next, { ...WITH_CONTACT, tenantEmail: '', rent: 24000 });
    expect(await fieldsOf(next)).toMatchObject({ rent: 24000, partyB: LESSEE, partyBEmail: B });
    const sameBack = await putRaw(next, { ...WITH_CONTACT, tenantEmail: B });
    expect(sameBack).not.toHaveProperty('lessee_contact_cleared');
    expect((await fieldsOf(next)).partyB).toEqual(LESSEE);
    // 空白之後填更正前的 A：請求先帶入更正後的 B 再比，是同一位，資料保留，存的是 B
    await edit(next, { ...WITH_CONTACT, tenantEmail: '' });
    const oldBack = await putRaw(next, { ...WITH_CONTACT, tenantEmail: A });
    expect(oldBack).not.toHaveProperty('lessee_contact_cleared');
    expect(await fieldsOf(next)).toMatchObject({ tenantEmail: B, partyB: LESSEE });
    // 空白之後填另一位 C：換人
    await edit(next, { ...WITH_CONTACT, tenantEmail: '' });
    expect((await putRaw(next, { ...WITH_CONTACT, tenantEmail: C })).lessee_contact_cleared).toBe(true);
    expect(await fieldsOf(next)).not.toHaveProperty('partyB');
  });
});
