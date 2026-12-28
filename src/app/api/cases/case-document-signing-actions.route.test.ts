import { NextRequest } from 'next/server';
import fs from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadCaseDetail } from '@/lib/case-detail-load';
import { onContractOutcomeForCase } from '@/lib/case-store/contract-subscription';
import { grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { DATA_DIR } from '@/lib/db';
import { FILLED_MASTER_ANNEXES } from '@/lib/master-lease-annex/filled.fixture';
import { roster, row } from '@/lib/ownership/outcome-cases';
import { withTx } from '@/lib/pg/database';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { POST as resendContract } from '../contracts/[id]/resend/route';
import { GET as contractSignLink } from '../contracts/[id]/sign-link/route';
import { GET as getPractitioners, PUT as putPractitioners } from '../contracts/[id]/practitioners/route';
import { PUT as putContract } from '../contracts/[id]/route';
import { POST as postContract } from '../contracts/route';
import { checkThenSend } from '../contracts/send-check-test-kit';
import { POST as advance } from '../mock/advance/route';
import { POST as advanceDocument } from './[id]/documents/[documentId]/advance/route';
import { POST as resendDocument } from './[id]/documents/[documentId]/resend/route';
import { GET as documentSignLink } from './[id]/documents/[documentId]/sign-link/route';
import { POST as voidDocument } from './[id]/documents/[documentId]/void/route';

// 案件文件（附件二、不動產說明書）簽署中的重寄通知與取得簽署連結（#1292，ADR-0112 決議 4）。
// 接縫是 route handler 的 response。簽署服務商換成可控的替身，其餘是真的簽署模組、案件與稽核。
// 不動產說明書的同一組 API 在 brokered-lease.route.test.ts 驗。

const provider = vi.hoisted(() => ({
  resent: [] as string[],
  links: [] as Array<{ email: string; redirectUrl?: string }>,
  failure: null as Error | null,
}));
vi.mock('@/lib/signing-module/mock-adapter', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/signing-module/mock-adapter')>();
  return {
    ...original,
    // 真的簽署服務商支援重寄與簽署連結，mock 模式不支援。替身讓兩者可用，並記下呼叫
    createMockProvider: (...args: Parameters<typeof original.createMockProvider>) => {
      const base = original.createMockProvider(...args);
      return {
        ...base,
        unsupported: { files: base.unsupported.files },
        resend: async (_taskRef: string, email: string) => {
          if (provider.failure) throw provider.failure;
          provider.resent.push(email);
        },
        getSignLink: async (taskRef: string, email: string, redirectUrl?: string) => {
          provider.links.push({ email, redirectUrl });
          return `https://sign.example.com/${taskRef}?token=secret-token`;
        },
      };
    },
  };
});
vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return { ...(await importOriginal<typeof import('@/lib/db')>()), DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'case-document-signing-')) };
});
// 讓第 N 次 readInOrgTx 讀取失敗，模擬「過了權限檢查之後，讀文件完成方式時讀取失敗」（#1370）
const readFault = vi.hoisted(() => ({ failOnCall: 0, calls: 0 }));
vi.mock('@/lib/org-route', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/org-route')>();
  return {
    ...original,
    readInOrgTx: async (...args: Parameters<typeof original.readInOrgTx>) => {
      readFault.calls += 1;
      if (readFault.failOnCall && readFault.calls === readFault.failOnCall) {
        return { ok: false as const, response: (await import('@/lib/http')).jsonError(503, '資料庫暫時無法讀取', 'read_failed') };
      }
      return original.readInOrgTx(...args);
    },
  };
});
vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: RouteDb;
beforeAll(async () => {
  vi.stubEnv('PRACTICE_REGISTRY', 'live');
  vi.stubEnv('APP_ORIGIN', 'https://rent.example.com');
  kit = await setupRouteDb();
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await kit.close();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

const OWNER = newUlid();
const OWNER_EMAIL = 'owner@example.com';
const params = <T extends Record<string, string>>(value: T) => ({ params: Promise.resolve(value) });
const req = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method, headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const actAs = (role: 'admin' | 'staff' | 'viewer', orgId = kit.orgA) =>
  actAsContext({ kind: 'org', orgId, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role, requestId: 't' });

beforeEach(async () => {
  await kit.reset();
  provider.resent.length = 0;
  provider.links.length = 0;
  provider.failure = null;
  readFault.failOnCall = 0;
  readFault.calls = 0;
  await kit.asOwner((db) => db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '王大明')`, [OWNER, OWNER_EMAIL]));
  await seedPracticeOrg(kit, { orgId: kit.orgA });
  actAs('admin');
});

/** 包租案件：契約書與附件二都送簽。附件二只有出租人（屋主）一位簽署人。 */
async function sentMasterLease(method: 'online' | 'paper' = 'online'): Promise<{ contractId: string; caseId: string; documentId: string }> {
  const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: OWNER, roster: roster('sole', [row('王○明', '0001', null, true)]) });
  const created = await postContract(req('POST', { property_id: granted.propertyId, case_kind: 'master_lease', request_id: granted.requestId }));
  expect(created.status).toBe(201);
  const { id, case_id: caseId } = (await json(created)).data as { id: string; case_id: string };
  const { options } = (await json(await getPractitioners(req('GET'), params({ id })))).data;
  const seat = options.seats[0];
  const entity = seat.entities[0];
  expect((await putPractitioners(req('PUT', { assignments: [{ slot: seat.ruleId, entityId: entity.id, practitionerId: entity.practitioners[0].id, partySignerId: entity.partySigners[0].id }] }), params({ id }))).status).toBe(200);
  const box = { page: 0, x: 0.1, y: 0.1, w: 0.2, h: 0.05 };
  const put = await putContract(
    req('PUT', {
      fields: { startDate: '2027-01-01', endDate: '2029-12-31', rent: 30000, deposit: 60000, payDay: 5, ...FILLED_MASTER_ANNEXES, terms: { partyB: { representative: '王代表' } } },
      signing_method: method,
      signature_fields: [
        { id: 'a', signer: 'party_a', ...box },
        { id: 'b', signer: 'party_b', ...box, y: 0.3 },
        { id: 'p', signer: 'practitioner', slot: seat.ruleId, ...box, y: 0.5 },
      ],
    }),
    params({ id }),
  );
  expect(put.status).toBe(200);
  const { res } = await checkThenSend(id, method);
  expect(res.status).toBe(200);
  const detail = await loadCaseDetail(caseId);
  if (detail.kind !== 'ok') throw new Error('讀不到案件');
  return { contractId: id, caseId, documentId: detail.documents![0].id! };
}

const target = (s: { caseId: string; documentId: string }) => params({ id: s.caseId, documentId: s.documentId });
const auditRows = (actionPrefix: string) =>
  withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) =>
    (await tx.query<{ action: string; object_type: string; object_id: string; actor_id: string | null; payload: Record<string, unknown> }>(
      `SELECT action, object_type, object_id, actor_id, payload FROM audit.events WHERE action LIKE $1 ORDER BY seq`,
      [`${actionPrefix}.%`],
    )).rows,
  );

describe('附件二簽署中：重寄通知', () => {
  it('寄給當前待簽的出租人；回應寫出寄給誰，Email 遮罩，不回完整 Email', async () => {
    const doc = await sentMasterLease();
    const res = await resendDocument(req('POST'), target(doc));
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body).toEqual({ data: { resent_to: 'o***@example.com', name: expect.any(String), role: 'party_a' } });
    expect(JSON.stringify(body)).not.toContain(OWNER_EMAIL);
    expect(provider.resent).toEqual([OWNER_EMAIL]);
  });

  it('點點簽回報寄信太頻繁：回錯誤，不顯示成功，也不留稽核紀錄', async () => {
    const doc = await sentMasterLease();
    provider.failure = new Error('點點簽 API /resend 失敗（429）：{"error_key":"request_too_frequently"}');
    const res = await resendDocument(req('POST'), target(doc));
    expect(res.status).toBe(502);
    expect((await json(res)).error).toContain('寄信太頻繁');
    expect(await auditRows('signing')).toEqual([]);
  });

  it('點點簽寄信失敗：回錯誤，不顯示成功', async () => {
    const doc = await sentMasterLease();
    provider.failure = new Error('點點簽 API /resend 失敗（500）：{"error_key":"mail_failed"}');
    const res = await resendDocument(req('POST'), target(doc));
    expect(res.status).toBe(502);
    expect((await json(res)).error).toContain('寄信失敗');
  });
});

describe('附件二簽署中：取得簽署連結', () => {
  it('回當前簽署人的連結，簽完導回案件頁；Email 遮罩，不快取', async () => {
    const doc = await sentMasterLease();
    const res = await documentSignLink(req('GET'), target(doc));
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const body = await json(res);
    expect(body).toEqual({ data: { role: 'party_a', name: expect.any(String), email: 'o***@example.com', sign_link: expect.stringContaining('https://sign.example.com/') } });
    expect(JSON.stringify(body)).not.toContain(OWNER_EMAIL);
    expect(provider.links).toEqual([{ email: OWNER_EMAIL, redirectUrl: `https://rent.example.com/cases/${doc.caseId}` }]);
  });
});

describe('權限：與契約書相同', () => {
  it.each(['admin', 'staff'] as const)('主辦組織的 %s 可以重寄與取得連結', async (role) => {
    const doc = await sentMasterLease();
    actAs(role);
    expect((await resendDocument(req('POST'), target(doc))).status).toBe(200);
    expect((await documentSignLink(req('GET'), target(doc))).status).toBe(200);
  });

  it('唯讀成員與其他組織都不行，回應與不存在的文件相同；連結不外流', async () => {
    const doc = await sentMasterLease();
    const missing = await resendDocument(req('POST'), params({ id: doc.caseId, documentId: newUlid() }));
    expect(missing.status).toBe(404);
    const missingBody = await json(missing);
    for (const [role, orgId] of [['viewer', kit.orgA], ['admin', kit.orgB]] as const) {
      actAs(role, orgId);
      const resent = await resendDocument(req('POST'), target(doc));
      const link = await documentSignLink(req('GET'), target(doc));
      expect({ resent: resent.status, link: link.status }).toEqual({ resent: 404, link: 404 });
      expect(await json(resent)).toEqual(missingBody);
    }
    expect(provider.resent).toEqual([]);
    expect(provider.links).toEqual([]);
  });

  it('屋主本人（包租案件的出租人）不行：回應與不存在的文件相同，沒有連結，也沒有寄信', async () => {
    const doc = await sentMasterLease();
    const missing = await json(await resendDocument(req('POST'), params({ id: doc.caseId, documentId: newUlid() })));
    actAsContext({ kind: 'org', orgId: kit.orgB, hasPracticeEntity: false, userId: newUlid(), partyId: OWNER, role: 'admin', requestId: 't' });
    const resent = await resendDocument(req('POST'), target(doc));
    const link = await documentSignLink(req('GET'), target(doc));
    expect({ resent: resent.status, link: link.status }).toEqual({ resent: 404, link: 404 });
    expect(await json(resent)).toEqual(missing);
    const linkBody = await json(link);
    expect(linkBody).toEqual(missing);
    expect(JSON.stringify(linkBody)).not.toContain('sign_link');
    expect(provider.resent).toEqual([]);
    expect(provider.links).toEqual([]);
  });

  it('文件編號格式錯誤或屬於別的案件：404', async () => {
    const doc = await sentMasterLease();
    expect((await resendDocument(req('POST'), params({ id: doc.caseId, documentId: 'abc' }))).status).toBe(404);
    expect((await documentSignLink(req('GET'), params({ id: newUlid(), documentId: doc.documentId }))).status).toBe(404);
  });
});

describe('只有簽署中的文件可以用', () => {
  const expectRefused = async (doc: { caseId: string; documentId: string }, code: string) => {
    const resent = await resendDocument(req('POST'), target(doc));
    const link = await documentSignLink(req('GET'), target(doc));
    expect({ resent: [resent.status, (await json(resent)).code], link: [link.status, (await json(link)).code] }).toEqual({ resent: [409, code], link: [409, code] });
    expect(provider.resent).toEqual([]);
    expect(provider.links).toEqual([]);
  };

  it('已完成', async () => {
    const doc = await sentMasterLease();
    expect((await advanceDocument(req('POST', { event: 'completed' }), target(doc))).status).toBe(200);
    await expectRefused(doc, 'document_not_signing');
  });

  it('已拒簽', async () => {
    const doc = await sentMasterLease();
    expect((await advanceDocument(req('POST', { event: 'declined' }), target(doc))).status).toBe(200);
    await expectRefused(doc, 'document_not_signing');
  });

  it('已撤回', async () => {
    const doc = await sentMasterLease();
    expect((await voidDocument(req('POST'), target(doc))).status).toBe(200);
    await expectRefused(doc, 'document_not_signing');
  });

  it('紙本簽署：沒有電子簽署任務，沒有連結也不能重寄', async () => {
    const doc = await sentMasterLease('paper');
    await expectRefused(doc, 'document_paper_signing');
  });

  it('線上簽署、簽署中、卻沒有簽署任務（資料不一致）：另回 document_signing_task_missing，不誤報成紙本', async () => {
    const doc = await sentMasterLease();
    await kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      await db.exec('ALTER TABLE org.sign_tasks DISABLE TRIGGER USER');
      await db.query(`UPDATE org.sign_tasks SET subject_id = $2 WHERE subject_id = $1`, [doc.documentId, newUlid()]);
      await db.exec('ALTER TABLE org.sign_tasks ENABLE TRIGGER USER');
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
    await expectRefused(doc, 'document_signing_task_missing');
  });
});

describe('讀取失敗', () => {
  it('讀文件完成方式時讀取失敗：回讀取本身的錯誤，不誤報成找不到簽署任務', async () => {
    const doc = await sentMasterLease();
    readFault.calls = 0;
    readFault.failOnCall = 2; // 第 1 次是文件與權限，第 2 次是完成方式
    const resent = await resendDocument(req('POST'), target(doc));
    expect([resent.status, (await json(resent)).code]).toEqual([503, 'read_failed']);
    expect(provider.resent).toEqual([]);
  });

  it('取得連結時讀完成方式失敗：回讀取本身的錯誤，不回 document_signing_task_missing，也沒向簽署服務商要連結', async () => {
    const doc = await sentMasterLease();
    readFault.calls = 0;
    readFault.failOnCall = 2;
    const link = await documentSignLink(req('GET'), target(doc));
    expect([link.status, (await json(link)).code]).toEqual([503, 'read_failed']);
    expect(provider.links).toEqual([]);
  });
});

describe('稽核紀錄', () => {
  it('附件二重寄與取得連結各留一筆：誰、哪一份文件；不放 Email 與連結', async () => {
    const doc = await sentMasterLease();
    expect((await resendDocument(req('POST'), target(doc))).status).toBe(200);
    expect((await documentSignLink(req('GET'), target(doc))).status).toBe(200);
    const events = await auditRows('signing');
    expect(events.map((e) => [e.action, e.object_type, e.object_id])).toEqual([
      ['signing.resend', 'sublease_consent', doc.documentId],
      ['signing.link_issue', 'sublease_consent', doc.documentId],
    ]);
    expect(events.every((e) => e.actor_id === TEST_PARTY_ID)).toBe(true);
    const dump = JSON.stringify(events);
    expect(dump).not.toContain(OWNER_EMAIL);
    expect(dump).not.toContain('secret-token');
    expect(dump).not.toContain('sign.example.com');
  });

  it('契約書的重寄與取得連結也留紀錄（原本沒有），回應形狀不變', async () => {
    const doc = await sentMasterLease();
    const resent = await resendContract(req('POST'), params({ id: doc.contractId }));
    expect(resent.status).toBe(200);
    expect(Object.keys((await json(resent)).data).sort()).toEqual(['name', 'resent_to', 'role']);
    const link = await contractSignLink(req('GET'), params({ id: doc.contractId }));
    expect(link.status).toBe(200);
    expect(Object.keys((await json(link)).data).sort()).toEqual(['email', 'name', 'role', 'sign_link']);
    const events = await auditRows('signing');
    expect(events.map((e) => [e.action, e.object_type, e.object_id])).toEqual([
      ['signing.resend', 'contract', doc.contractId],
      ['signing.link_issue', 'contract', doc.contractId],
    ]);
    expect(JSON.stringify(events)).not.toContain('@');
    expect(JSON.stringify(events)).not.toContain('secret-token');
  });

  // 稽核只記成功的那一次：權限被拒絕的請求沒有寄信也沒有簽發連結，所以不留紀錄
  it('被拒絕的請求不留紀錄（唯讀成員的重寄與取得連結）', async () => {
    const doc = await sentMasterLease();
    actAs('viewer');
    await resendDocument(req('POST'), target(doc));
    await documentSignLink(req('GET'), target(doc));
    expect(await auditRows('signing')).toEqual([]);
  });
});

// 讓 advance 的 import 有用處：契約書也能模擬簽署，確認案件文件的動作不受契約書狀態影響
describe('契約書先完成', () => {
  it('附件二還在簽：仍可重寄', async () => {
    const doc = await sentMasterLease();
    expect((await advance(req('POST', { contract_id: doc.contractId, event: 'completed' }))).status).toBe(200);
    expect((await resendDocument(req('POST'), target(doc))).status).toBe(200);
  });
});

// #1720 走進死路 2：紙本的包租契約書簽署中，附件二接在契約書後面一起簽，沒有自己的簽署任務。
// 單獨撤回附件二之後，契約書簽完時附件二已經不在簽署中，不會跟著完成，案件永遠停在簽署中。
describe('紙本簽署的附件二不能單獨撤回（#1720）', () => {
  const stateOf = () =>
    withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => ({
      documents: (await tx.query<{ status: string }>(`SELECT status FROM org.documents ORDER BY created_at, id`)).rows.map((r) => r.status),
      cases: (await tx.query<{ state: string }>(`SELECT state FROM org.cases ORDER BY id`)).rows.map((r) => r.state),
    }));
  /** 紙本契約書由出租人確認掃描檔後完成。這裡直接寫完成的結果，和包租附件二的紙本測試相同。 */
  const completeContractOnPaper = (contractId: string) =>
    withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => {
      await tx.query(`UPDATE org.contracts SET status = 'completed' WHERE id = $1`, [contractId]);
      await onContractOutcomeForCase(tx, contractId, { type: 'completed' });
    });

  it('撤回被擋下（409 document_paper_signing），附件二仍在簽署中；契約書簽完後案件生效', async () => {
    const doc = await sentMasterLease('paper');
    const res = await voidDocument(req('POST'), target(doc));
    expect([res.status, (await json(res)).code]).toEqual([409, 'document_paper_signing']);
    expect(await stateOf()).toEqual({ documents: ['signing'], cases: ['signing'] });
    await completeContractOnPaper(doc.contractId);
    expect(await stateOf()).toEqual({ documents: ['completed'], cases: ['active'] });
  });

  // 出口守門找到的死路（PR #1740 盲審必改 2）：紙本的附件二還在簽署中，契約書卻已經不在簽署中。
  // 正常操作走不到（契約書有結果時，紙本的附件二在同一個交易結束），只有修正之前的資料或資料不一致時才有。
  // 這時「跟著契約書一起簽」已經不成立：沒有人能讓它結束，撤回、放棄、重送全部被擋。所以只在契約書也在簽署中時才擋單獨撤回。
  // 契約書是草稿的那一種不在這裡做：資料庫不准已送簽的合約退回草稿。那一格由出口守門（case-exits-signing.guard.route.test.ts）直接做出來。
  it.each(['voided', 'declined', 'completed'] as const)('契約書已經不在簽署中（%s）、紙本的附件二卻還在簽署中：能單獨撤回，不再卡住', async (contractStatus) => {
    const doc = await sentMasterLease('paper');
    // 直接改契約書的狀態，不走結果的處理：做出「附件二落單」的資料
    await kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      await db.query(`UPDATE org.contracts SET status = $2 WHERE id = $1`, [doc.contractId, contractStatus]);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
    expect((await stateOf()).documents).toEqual(['signing']);
    const res = await voidDocument(req('POST'), target(doc));
    expect(res.status).toBe(200);
    expect((await stateOf()).documents).toEqual(['voided']);
  });

  it('線上簽署的附件二照舊可以單獨撤回', async () => {
    const doc = await sentMasterLease();
    expect((await voidDocument(req('POST'), target(doc))).status).toBe(200);
    expect((await stateOf()).documents).toEqual(['voided']);
  });

  it('修正之前已經卡住的案件（契約書簽完、紙本的附件二被單獨撤回）：單獨重送附件二，線上簽完後案件生效', async () => {
    const { POST: sendConsent } = await import('./[id]/documents/sublease-consent/send/route');
    const doc = await sentMasterLease('paper');
    // 修正後 API 走不到這個狀態，直接用資料層做出來：只撤回附件二，契約書再簽完
    await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => {
      await tx.query(`UPDATE org.documents SET status = 'voided' WHERE id = $1`, [doc.documentId]);
    });
    await completeContractOnPaper(doc.contractId);
    expect(await stateOf()).toEqual({ documents: ['voided'], cases: ['signing'] });

    const resent = await sendConsent(req('POST'), params({ id: doc.caseId }));
    expect(resent.status).toBe(200);
    const documentId = (await json(resent)).data.id as string;
    expect((await advanceDocument(req('POST', { event: 'signed' }), params({ id: doc.caseId, documentId }))).status).toBe(200);
    expect(await stateOf()).toEqual({ documents: ['voided', 'completed'], cases: ['active'] });
  });
});
