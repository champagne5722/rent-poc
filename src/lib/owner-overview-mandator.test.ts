import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PUT as putMandatorContact } from '@/app/api/cases/[id]/mandator-contact/route';
import { POST as createContract } from '@/app/api/contracts/route';
import { grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { MANDATOR_NOTICE_TEXT_VERSION } from '@/lib/mandator-notice-choice';
import { deriveMandatorCases, type OverviewFacts } from '@/lib/owner-overview';
import { getRequestMandatorCaseId } from '@/lib/mandate-requests/owner-repository';
import { readOwnerOverviewFacts } from '@/lib/owner-overview-pg-source';
import { roster, row } from '@/lib/ownership/outcome-cases';
import { withTx } from '@/lib/pg/database';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';

// MIL-252：屋主總覽的委託管理案件。連線是 PGlite 的 app_rw，RLS 與觸發器生效。
// 業者（kit.orgA）主辦委託管理案件，屋主（kit.orgB）的成員是委託人（mandator）。
// 安全核心：只讀屋主自己是 mandator 的案件，別人的案件不出現，也不因別人的動作而改變回應；查詢數固定。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());

// 資料庫只收前後 5 分鐘內的時間（#856），所以用目前的時間
const NOW = new Date();
const WANG = newUlid();
const LIN = newUlid();
const STRANGER = newUlid();

beforeEach(async () => {
  await kit.reset();
  await kit.asOwner(async (db) => {
    await db.query(
      `INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'wang@example.com', '王先生'), ($2, 'lin@example.com', '林小姐'), ($3, 'stranger@example.com', '路人')`,
      [WANG, LIN, STRANGER],
    );
  });
  await seedPracticeOrg(kit, { orgId: kit.orgA });
});

const ids = (id: string) => ({ params: Promise.resolve({ id }) });
const jsonReq = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method, headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any

const asPractice = () =>
  actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' });
const asOwner = (partyId: string) => actAsContext({ kind: 'org', orgId: kit.orgB, hasPracticeEntity: false, userId: newUlid(), partyId, role: 'admin', requestId: 't' });

const CONTACT = { registeredAddress: '台北市中正區戶籍路 1 號', mailingAddress: '台北市中正區通訊路 2 號', phone: '0912-345-678' };

/** 業者從已接受的申請建立委託管理案件與草稿合約，委託人是 `mandator`。每次呼叫用不同的屋主物件。 */
async function mandateCase(mandator: string, name = '王○明') {
  const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: mandator, roster: roster('sole', [row(name, '0001', null, true)]) });
  asPractice();
  const res = await createContract(jsonReq('POST', { case_kind: 'management', request_id: granted.requestId }));
  expect(res.status).toBe(201);
  const { id: contractId, case_id: caseId } = (await json(res)).data as { id: string; case_id: string };
  return { caseId, contractId, requestId: granted.requestId };
}

/** 業者組織直接改案件（模擬狀態推進與委託期間），只動測試要的欄位。 */
async function setCase(caseId: string, set: string, params: unknown[] = []): Promise<void> {
  await kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    await db.query(`UPDATE org.cases SET ${set} WHERE id = $1`, [caseId, ...params]);
    await db.query(`SELECT set_config('app.org_id', '', false)`);
  });
}

const readFacts = (partyId: string, run: (tx: OrgTx) => Promise<OverviewFacts> = (tx) => readOwnerOverviewFacts(tx, kit.orgB, NOW)) =>
  withTx({ kind: 'org', orgId: kit.orgB, partyId }, run);

describe('屋主是委託人', () => {
  it('列出自己的委託管理案件：業者名稱、狀態、期間迄日；草稿沒填三個欄位時 contactFilled 是 false', async () => {
    const mine = await mandateCase(WANG);
    const facts = await readFacts(WANG);
    expect(facts.mandatorCases).toEqual([
      { caseId: mine.caseId, state: 'draft', practiceName: '測試管理公司', validUntil: null, contactFilled: false },
    ]);
    const list = deriveMandatorCases(facts);
    expect(list.current.map((c) => [c.caseId, c.href, c.pendingFill])).toEqual([[mine.caseId, `/owner/cases/${mine.caseId}`, true]]);
    expect(list.closed).toEqual([]);
  });

  it('只填三個欄位、還沒選電子通知：仍是待填寫（#1321）', async () => {
    const mine = await mandateCase(WANG);
    asOwner(WANG);
    expect((await putMandatorContact(jsonReq('PUT', CONTACT), ids(mine.caseId))).status).toBe(200);
    expect((await readFacts(WANG)).mandatorCases[0].contactFilled).toBe(false);
  });

  it('委託人填完三個欄位、選了電子通知後，contactFilled 是 true，不再待填寫；地址與電話不進事實', async () => {
    const mine = await mandateCase(WANG);
    asOwner(WANG);
    expect((await putMandatorContact(jsonReq('PUT', { ...CONTACT, electronicNotice: { email: true, platform: true, textVersion: MANDATOR_NOTICE_TEXT_VERSION } }), ids(mine.caseId))).status).toBe(200);
    const facts = await readFacts(WANG);
    expect(facts.mandatorCases[0]).toMatchObject({ caseId: mine.caseId, contactFilled: true });
    expect(deriveMandatorCases(facts).current[0].pendingFill).toBe(false);
    expect(JSON.stringify(facts)).not.toContain('戶籍路');
    expect(JSON.stringify(facts)).not.toContain('0912');
  });

  it('只填兩個欄位時，仍是待填寫（欄位名稱同填寫畫面的規則）', async () => {
    const mine = await mandateCase(WANG);
    await kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      await db.query(`UPDATE org.contracts SET fields = jsonb_set(fields, '{mandatorContact}', '{"registeredAddress":"甲","mailingAddress":"  "}'::jsonb, true) WHERE id = $1`, [mine.contractId]);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
    expect((await readFacts(WANG)).mandatorCases[0].contactFilled).toBe(false);
  });

  it('不是草稿的案件，contactFilled 是 null，不標示待填寫；已放棄的案件不列', async () => {
    const active = await mandateCase(WANG);
    await setCase(active.caseId, `state = 'active'`);
    const facts = await readFacts(WANG);
    expect(facts.mandatorCases).toEqual([{ caseId: active.caseId, state: 'active', practiceName: '測試管理公司', validUntil: null, contactFilled: null }]);
    expect(deriveMandatorCases(facts).current[0].pendingFill).toBe(false);

    await setCase(active.caseId, `state = 'aborted'`);
    expect((await readFacts(WANG)).mandatorCases).toEqual([]);
  });

  it('委託期間的迄日讀成 YYYY-MM-DD；已終止的案件排在後面的組', async () => {
    const draft = await mandateCase(WANG, '王○明');
    const ended = await mandateCase(WANG, '王○華');
    await setCase(ended.caseId, `term_end = '2027-03-31'`);
    await setCase(ended.caseId, `state = 'active'`);
    await setCase(ended.caseId, `state = 'terminated'`);
    const facts = await readFacts(WANG);
    expect(facts.mandatorCases.find((c) => c.caseId === ended.caseId)).toMatchObject({ state: 'terminated', validUntil: '2027-03-31' });
    const list = deriveMandatorCases(facts);
    expect(list.current.map((c) => c.caseId)).toEqual([draft.caseId]);
    expect(list.closed.map((c) => c.caseId)).toEqual([ended.caseId]);
  });
});

describe('不洩漏', () => {
  it('別的委託人的案件不出現，沒有任何案件的人讀到空陣列', async () => {
    const mine = await mandateCase(WANG);
    await mandateCase(LIN, '林○美');
    expect((await readFacts(WANG)).mandatorCases.map((c) => c.caseId)).toEqual([mine.caseId]);
    expect((await readFacts(STRANGER)).mandatorCases).toEqual([]);
  });

  it('別的委託人建案件、填欄位、改狀態的前後，這位委託人的委託管理案件逐位元相同', async () => {
    // 測試的屋主組織只有一個，兩位委託人是同組織的成員，所以單位與申請會共用；只有委託管理案件看成員關係
    const mine = await mandateCase(WANG);
    const before = JSON.stringify((await readFacts(WANG)).mandatorCases);

    const others = await mandateCase(LIN, '林○美');
    asOwner(LIN);
    expect((await putMandatorContact(jsonReq('PUT', CONTACT), ids(others.caseId))).status).toBe(200);
    await setCase(others.caseId, `state = 'active'`);
    await setCase(others.caseId, `state = 'terminated'`);
    const after = JSON.stringify((await readFacts(WANG)).mandatorCases);
    expect(after).toBe(before);
    expect(after).not.toContain(others.caseId);
    expect(mine.caseId).not.toBe(others.caseId);
  });
});

describe('申請頁的案件連結：getRequestMandatorCaseId', () => {
  it('委託人讀到自己申請產生的案件，別的委託人與路人讀不到，已放棄的案件不算', async () => {
    const mine = await mandateCase(WANG);
    const others = await mandateCase(LIN, '林○美');
    const askAs = (partyId: string, requestId: string) => withTx({ kind: 'org', orgId: kit.orgB, partyId }, (tx) => getRequestMandatorCaseId(tx, requestId));
    expect(await askAs(WANG, mine.requestId)).toBe(mine.caseId);
    expect(await askAs(LIN, mine.requestId)).toBeNull();
    expect(await askAs(WANG, others.requestId)).toBeNull();
    expect(await askAs(STRANGER, mine.requestId)).toBeNull();
    await setCase(mine.caseId, `state = 'aborted'`);
    expect(await askAs(WANG, mine.requestId)).toBeNull();
  });
});

describe('查詢數', () => {
  async function countedQueries(partyId: string): Promise<number> {
    let count = 0;
    await readFacts(partyId, (tx) => {
      const counted = new Proxy(tx, {
        get(target, prop, receiver) {
          if (prop === 'query') {
            return (...args: Parameters<OrgTx['query']>) => {
              count += 1;
              return target.query(...args);
            };
          }
          return Reflect.get(target, prop, receiver);
        },
      });
      return readOwnerOverviewFacts(counted, kit.orgB, NOW);
    });
    return count;
  }

  it('委託管理案件有 1 件或 3 件，查詢數都一樣', async () => {
    await mandateCase(WANG);
    const one = await countedQueries(WANG);
    await mandateCase(WANG, '王○華');
    await mandateCase(WANG, '王○美');
    const three = await countedQueries(WANG);
    expect(three).toBe(one);
    // 物件列表 5 次（含設備，由動產推導）、存續單位分組 1 次、所有權部列數 1 次、申請 1 次、案件 1 次、委託管理案件 1 次
    expect(one).toBe(10);
  });
});
