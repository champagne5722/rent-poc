import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as postAbandon } from '@/app/api/cases/[id]/abandon/route';
import { POST as postVoidDocument } from '@/app/api/cases/[id]/documents/[documentId]/void/route';
import { PUT as putMandatorContact } from '@/app/api/cases/[id]/mandator-contact/route';
import { createTaskHook } from '@/app/api/contracts/create-task-hook-test-kit';
import { POST as postCopy } from '@/app/api/contracts/[id]/copy/route';
import { GET as getMandateItemsRoute, PUT as putMandateItems } from '@/app/api/contracts/[id]/mandate-items/route';
import { GET as getPractitioners, PUT as putPractitioners } from '@/app/api/contracts/[id]/practitioners/route';
import { DELETE as deleteContract, GET as getContractRoute, PUT as putContract } from '@/app/api/contracts/[id]/route';
import { GET as getSendCheck } from '@/app/api/contracts/[id]/send-check/route';
import { POST as postSend } from '@/app/api/contracts/[id]/send/route';
import { POST as postVoid } from '@/app/api/contracts/[id]/void/route';
import { POST as postMockAdvance } from '@/app/api/mock/advance/route';
import { deliverDraft } from '@/app/api/contracts/review-delivery-test-kit';
import { POST as postContract } from '@/app/api/contracts/route';
import { loadCaseDetailNext } from '../case-detail/server';
import { loadContractDoc } from '../contract-doc/load';
import type { ContractDocView } from '../contract-doc/view';
import { activateCase, activateMandate, grantPropertyToPractice, seedPracticeOrg } from '../case-store/entry-test-kit';
import { ATTACH_CONTRACT_SQL } from '../case-store/link-sql';
import { LETTING } from '../letting-mandate/fixtures';
import { getMandateItems } from '../mandate-schedule/repository';
import { MANDATOR_NOTICE_TEXT_VERSION } from '../mandator-notice-choice';
import { filledManagementAnnexWithContent } from '../management-notice-fixtures';
import { FILLED_MASTER_ANNEXES } from '../master-lease-annex/filled.fixture';
import { roster, row } from '../ownership/outcome-cases';
import { createPropertyAt } from '../ownership/test-kit';
import { callAs, type ConcurrentRouteDb } from '../pg/concurrent-route-test-kit';
import { withTx } from '../pg/database';
import { TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '../pg/route-test-kit';
import { newUlid } from '../pg/ulid';
import type { RequestContext } from '../request-context';
import { taipeiDateOf } from '../review-period';
import type { SigningMethod } from '../signing-module/provider';
import { defaultStatusAnnex } from '../status-annex';
import { statusAnnexPageMap } from '../status-annex/server';
import { afterRenderHook } from './after-render-hook-test-kit';
import { getContract } from './repository';
import { asAnotherRequest } from '../pg/half-write-test-kit';

// 合約送簽處理中放棄案件（#1664）的測試本體。PGlite 版是 abandon-sending.test.ts，真實 PostgreSQL 版是 abandon-sending.pg.test.ts（另有兩個交易真的重疊的案例）。
// 建立合約、填寫、送簽與放棄都從使用者的入口（route）走。「送簽處理中」是服務商建立任務的期間，在兩個交易之間，PGlite 也測得到。
// 使用的測試檔必須自己 vi.mock 請求的身分（callerRequestContext）、線上與紙本的服務商（withCreateTaskHook、withPaperCreateTaskHook）、合約的 PDF（withAfterRenderHook）與 DATA_DIR。

const OWNER = newUlid();
const BROKER = { partyId: newUlid(), email: 'broker@example.com', name: '周經紀' };
/** seed 備好的管理人員與經紀人。測試另外加人時，草稿仍指派這兩位。 */
const SEEDED = ['路由測試帳號', BROKER.name];
const params = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, payload?: unknown) => new NextRequest('http://localhost/api/x', { method, body: payload === undefined ? undefined : JSON.stringify(payload) });
/** 臺北日期，今天加上 days 天。 */
const day = (days: number) => taipeiDateOf(new Date(Date.now() + days * 86_400_000));
const box = { page: 0, x: 0.1, y: 0.1, w: 0.2, h: 0.05 };
const TENANT = { tenantName: '王小明', tenantEmail: 'lessee@example.com' };

/** 送簽處理中放棄案件：資料庫擋下，使用者看到的說明。 */
export const ABANDON_BLOCKED = { status: 409, body: { error: '合約正在送簽，暫時不能放棄案件，請稍後重新整理再試', code: 'contract_sending' } };
/** 送簽中間案件被放棄：這次送簽不成立。 */
export const SEND_REFUSED = { status: 409, body: { error: '案件剛被放棄，合約沒有送出', code: 'case_abandoned' } };
/** 案件還有一份合約在簽署中：要先撤回，不論它是不是案件目前的那一份。 */
export const WITHDRAW_FIRST = { status: 409, body: { error: '還有文件在簽署中，請先撤回送簽，再放棄案件', code: 'document_in_signing' } };
export const ABANDONED = { status: 200, body: { data: { state: 'aborted' } } };

export interface Reply {
  status: number;
  body: { error?: string; code?: string; data?: unknown };
}
export type DraftKind = 'self_managed_lease' | 'managed_lease' | 'master_lease' | 'sublease' | 'management' | 'letting_mandate';
export interface Draft {
  contractId: string;
  caseId: string;
  /** 主辦組織的管理員。送簽與放棄都用這個身分。 */
  host: RequestContext & { kind: 'org' };
}

/** 每一種合約的線上簽署，加上兩種紙本。包租的紙本把附件二一起送出，和線上走不同的寫入。 */
export const SENDS: readonly { name: string; kind: DraftKind; method: SigningMethod }[] = [
  { name: '自管租賃，線上', kind: 'self_managed_lease', method: 'online' },
  { name: '自管租賃，紙本', kind: 'self_managed_lease', method: 'paper' },
  { name: '代管租賃，線上', kind: 'managed_lease', method: 'online' },
  { name: '包租，線上', kind: 'master_lease', method: 'online' },
  { name: '包租，紙本', kind: 'master_lease', method: 'paper' },
  { name: '轉租，線上', kind: 'sublease', method: 'online' },
  { name: '委託管理，線上', kind: 'management', method: 'online' },
  { name: '委託租賃，線上', kind: 'letting_mandate', method: 'online' },
];

export function createAbandonKit(db: ConcurrentRouteDb) {
  const kit = db.kit as RouteDb;
  const practice: Draft['host'] = { kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' };
  const owner: Draft['host'] = { kind: 'org', orgId: kit.orgB, hasPracticeEntity: false, userId: newUlid(), partyId: OWNER, role: 'admin', requestId: 't' };
  const reply = async (res: Response): Promise<Reply> => ({ status: res.status, body: (await res.json()) as Reply['body'] });
  /** 呼叫 route，狀態碼不是預期的就停下並印出回應。回傳 data。 */
  async function ok<T>(rc: RequestContext, call: () => Promise<Response>, status = 200): Promise<T> {
    const result = await callAs(rc, async () => reply(await call()));
    expect(result, JSON.stringify(result.body).slice(0, 400)).toMatchObject({ status });
    return result.body.data as T;
  }
  const inHost = <T>(draft: Draft, sql: string, values: unknown[]) => withTx({ kind: 'org', orgId: draft.host.orgId, partyId: draft.host.partyId }, async (tx) => (await tx.query<T>(sql, values)).rows);

  /** 業者（kit.orgA）兼營代管、包租與經紀，有一位管理人員與一位經紀人。屋主是 kit.orgB。 */
  async function seed(): Promise<void> {
    await kit.asOwner((x) => x.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'owner@example.com', '王大明')`, [OWNER]));
    await seedPracticeOrg(kit, { orgId: kit.orgA, licenses: { brokerage: 'verified' }, broker: BROKER });
  }

  const granted = (kind: 'management' | 'master_lease' | 'letting_mandate') =>
    grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind, submittedByPartyId: OWNER, roster: roster('sole', [row('王○明', '0001', null, true)]) });
  async function created(host: Draft['host'], payload: Record<string, unknown>): Promise<Draft> {
    const { id, case_id } = await ok<{ id: string; case_id: string }>(host, () => postContract(req('POST', payload)), 201);
    return { contractId: id, caseId: case_id, host };
  }
  const save = (d: Draft, payload: Record<string, unknown>) => ok(d.host, () => putContract(req('PUT', payload), params(d.contractId)));

  /** 執業人員的席位指派 seed 備好的那一位，回傳席位編號。 */
  async function assign(d: Draft): Promise<string> {
    type Seat = { ruleId: string; entities: { id: string; practitioners: { id: string; name: string }[]; partySigners: { id: string }[] }[] };
    const { options } = await ok<{ options: { seats: Seat[] } }>(d.host, () => getPractitioners(req('GET'), params(d.contractId)));
    const seat = options.seats.find((s) => s.ruleId.endsWith('.practitioner')) ?? options.seats[0];
    const entity = seat.entities.find((e) => e.practitioners.length > 0 && e.partySigners.length > 0)!;
    const assignments = [{ slot: seat.ruleId, entityId: entity.id, practitionerId: entity.practitioners.find((p) => SEEDED.includes(p.name))!.id, partySignerId: entity.partySigners[0].id }];
    await ok(d.host, () => putPractitioners(req('PUT', { assignments }), params(d.contractId)));
    return seat.ruleId;
  }
  /** 簽名頁的三個框，加上現況確認附件頁的管理人員簽名框（沒有附件頁時不加）。 */
  async function placeBoxes(d: Draft, slot: string): Promise<void> {
    const pages = await withTx({ kind: 'org', orgId: d.host.orgId, partyId: d.host.partyId }, async (tx) => {
      const contract = (await getContract(tx, d.contractId))!;
      return statusAnnexPageMap(contract, contract.contract_type === 'management' ? await getMandateItems(tx, d.contractId) : []);
    });
    const page = pages?.signaturePage ?? 0;
    const annex = pages?.statusAnnexPage ?? null;
    await save(d, {
      signature_fields: [
        { id: 'a', signer: 'party_a', ...box, page },
        { id: 'b', signer: 'party_b', ...box, page, y: 0.3 },
        { id: 'p', signer: 'practitioner', slot, ...box, page, y: 0.5 },
        ...(annex === null ? [] : [{ id: 'p-annex', signer: 'practitioner', slot, ...box, page: annex, y: 0.8 }]),
      ],
    });
  }
  const deliver = (d: Draft) => callAs(d.host, () => deliverDraft(d.contractId));

  async function fillLease(d: Draft, landlord: Record<string, string>): Promise<Draft> {
    await save(d, {
      fields: { ...landlord, ...TENANT, startDate: day(10), endDate: day(300), rent: 20000 },
      signature_fields: [{ id: 'a', signer: 'party_a', ...box }, { id: 'b', signer: 'party_b', ...box, y: 0.3 }],
      signing_method: 'online',
    });
    await deliver(d);
    return d;
  }

  /** 填完、可以送簽的草稿，每一種合約各一種建法。每次用新的房子。 */
  const build: Record<DraftKind, () => Promise<Draft>> = {
    async self_managed_lease() {
      const propertyId = await createPropertyAt(kit, 'verified', { orgId: kit.orgB, partyId: OWNER });
      return fillLease(await created(owner, { property_id: propertyId, case_kind: 'lease' }), { landlordName: '王大明', landlordEmail: 'owner@example.com' });
    },
    async managed_lease() {
      const g = await granted('management');
      await activateMandate(kit, { practiceOrgId: kit.orgA, granted: g, mandatorPartyId: OWNER, scopes: ['repair', 'handover', 'rent_collection', 'deposit_management'] });
      return fillLease(await created(practice, { property_id: g.propertyId, case_kind: 'lease' }), {});
    },
    async master_lease() {
      const g = await granted('master_lease');
      const d = await created(practice, { property_id: g.propertyId, case_kind: 'master_lease', request_id: g.requestId });
      const slot = await assign(d);
      await save(d, {
        fields: { startDate: day(10), endDate: day(1000), rent: 30000, deposit: 60000, payDay: 5, ...FILLED_MASTER_ANNEXES, terms: { partyB: { representative: '王代表' } } },
        signing_method: 'online',
      });
      await placeBoxes(d, slot);
      return d;
    },
    async sublease() {
      const g = await granted('master_lease');
      const master = await created(practice, { property_id: g.propertyId, case_kind: 'master_lease', request_id: g.requestId });
      const consent = newUlid();
      const units = [{ address: '地址', scope: 'whole', partLocation: '', startDate: day(-365), endDate: day(1000), earlyTermination: true }];
      await kit.asOwner(async (x) => {
        await x.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
        await x.query(`INSERT INTO org.documents (id, org_id, case_id, document_type, field_values) VALUES ($1, $2, $3, 'sublease_consent', $4::jsonb)`, [consent, kit.orgA, master.caseId, JSON.stringify({ units })]);
        await x.query(`UPDATE org.documents SET status = 'signing' WHERE id = $1`, [consent]);
        await x.query(`UPDATE org.documents SET status = 'completed', completed_at = now() WHERE id = $1`, [consent]);
        await x.query(`SELECT set_config('app.org_id', '', false)`);
      });
      await activateCase(kit, kit.orgA, master.caseId, { startDate: day(-365), endDate: day(1000) });
      const d = await created(practice, { property_id: g.propertyId, case_kind: 'sublease' });
      const slot = await assign(d);
      const annex = defaultStatusAnnex();
      const { fields } = await ok<{ fields: { terms?: Record<string, Record<string, unknown> | undefined> } }>(practice, () => getContractRoute(req('GET'), params(d.contractId)));
      const terms = { ...fields.terms, scope: 'whole', partyA: { ...fields.terms?.partyA, representative: '王代表' }, partyB: { ...fields.terms?.partyB, mailingAddress: '台北市士林區某路 3 號' } };
      await save(d, {
        fields: { ...TENANT, startDate: day(10), endDate: day(300), rent: 20000, deposit: 40000, payDay: 5, terms, statusAnnex: { ...annex, rows: annex.rows.map((r) => ({ ...r, status: 'normal' })) } },
        signing_method: 'online',
      });
      await placeBoxes(d, slot);
      await deliver(d);
      return d;
    },
    async management() {
      const g = await granted('management');
      const d = await created(practice, { case_kind: 'management', request_id: g.requestId });
      const { items } = await ok<{ items: { propertyId: string }[] }>(practice, () => getMandateItemsRoute(req('GET'), params(d.contractId)));
      const unit = items[0].propertyId;
      await ok(practice, () => putMandateItems(req('PUT', { items: [{ propertyId: unit, scopes: ['repair', 'handover'] }] }), params(d.contractId)));
      const slot = await assign(d);
      await save(d, {
        fields: {
          termStart: day(10),
          termEnd: day(300),
          feeMode: 'rent_percentage',
          feeValue: 8,
          mandatary: { representative: '王代表', registeredAddress: '台北市信義區某路 2 號', phone: '0223456789' },
          manager: { mailingAddress: '台北市信義區某路 2 號', phone: '0223456789' },
          managementTerms: { feePeriodMonths: 1, feePayDay: 5, feePayMethods: ['other'], feeOtherNote: '現金給付', dunningDays: 7, optionalItems: [], reviewDays: 3 },
          units: { [unit]: { lotNo: '示範段 1 地號', totalArea: 45.5, mainBuilding: '五層 45.5 平方公尺，用途住家', hasParking: false, hasEncumbrance: false, hasSeizure: false, range: 'whole' } },
          statusAnnex: filledManagementAnnexWithContent(),
        },
        signing_method: 'online',
      });
      const contact = { registeredAddress: '台北市中正區某路 1 號', mailingAddress: '台北市中正區某路 2 號', phone: '0912-345-678' };
      await ok(owner, () => putMandatorContact(req('PUT', { ...contact, electronicNotice: { email: true, platform: false, textVersion: MANDATOR_NOTICE_TEXT_VERSION } }), params(d.caseId)));
      await placeBoxes(d, slot);
      await deliver(d);
      return d;
    },
    async letting_mandate() {
      const g = await granted('letting_mandate');
      const d = await created(practice, { case_kind: 'letting_mandate', request_id: g.requestId });
      const slot = await assign(d);
      await save(d, {
        fields: LETTING,
        signing_method: 'online',
        signature_fields: [
          { id: 'a', signer: 'party_a', ...box, page: 1 },
          { id: 'p', signer: 'practitioner', slot, ...box, page: 1, y: 0.3 },
          { id: 'b', signer: 'party_b', ...box, page: 1, y: 0.5 },
        ],
      });
      await deliver(d);
      return d;
    },
  };

  const abandon = (d: Draft, payload: Record<string, unknown> = {}): Promise<Reply> => callAs(d.host, async () => reply(await postAbandon(req('POST', payload), params(d.caseId))));

  const withdraw = (d: Draft): Promise<Reply> => callAs(d.host, async () => reply(await postVoid(req('POST', { reason: '內容要改' }), params(d.contractId))));

  /** 只按「複製為新草稿」，回傳 route 的回應。 */
  const pressCopy = (d: Draft): Promise<Reply> => callAs(d.host, async () => reply(await postCopy(req('POST'), params(d.contractId))));
  /** 刪除草稿。 */
  const discard = (d: Draft): Promise<Reply> => callAs(d.host, async () => reply(await deleteContract(req('DELETE'), params(d.contractId))));
  /** 送簽前檢查（唯讀）。 */
  const sendCheck = (d: Draft): Promise<Reply> => callAs(d.host, async () => reply(await getSendCheck(req('GET'), params(d.contractId))));
  /** 案件目前的那一份合約。 */
  const currentOf = async (d: Draft): Promise<string | null> => (await inHost<{ id: string | null }>(d, 'SELECT org.case_contract_id(org_id, id) AS id FROM org.cases WHERE id = $1', [d.caseId]))[0].id;
  /** 模擬線上簽署的服務商回報結果。紙本不能模擬。 */
  const advance = (d: Draft, event: 'signed' | 'completed' | 'declined'): Promise<Reply> => callAs(d.host, async () => reply(await postMockAdvance(req('POST', { contract_id: d.contractId, event }))));

  /** 複製已撤回的合約，新草稿成為案件目前的那一份，填到可以送簽。 */
  async function copy(d: Draft): Promise<Draft> {
    const copied = await pressCopy(d);
    expect(copied, JSON.stringify(copied.body).slice(0, 400)).toMatchObject({ status: 201 });
    const { id } = copied.body.data as { id: string };
    const next = { ...d, contractId: id };
    // 複製不帶簽署方式，要重選
    await save(next, { signing_method: 'online' });
    // 審閱期從交付日起算，新草稿要重新交付。包租沒有審閱期
    if ((await inHost<{ contract_type: string }>(d, 'SELECT contract_type FROM org.contracts WHERE id = $1', [id]))[0].contract_type !== 'master_lease') await deliver(next);
    return next;
  }
  /**
   * 撤回線上包租另外簽的附件二，讓案件只剩合約在簽。其他合約沒有附件二，什麼都不做。
   * 紙本的附件二和契約書印在一起，只能跟著契約書撤回，也不做。
   */
  async function withdrawAnnex(d: Draft): Promise<void> {
    const annexes = await inHost<{ id: string }>(d, `SELECT o.id FROM org.documents o JOIN org.sign_tasks t ON t.org_id = o.org_id AND t.subject_id = o.id WHERE o.case_id = $1 AND o.status = 'signing'`, [d.caseId]);
    for (const { id } of annexes) await ok(d.host, () => postVoidDocument(req('POST'), { params: Promise.resolve({ id: d.caseId, documentId: id }) }));
  }
  /** 送出過、已撤回的合約。案件回到草稿。 */
  async function withdrawn(kind: DraftKind, method: SigningMethod): Promise<Draft> {
    const d = await build[kind]();
    const sent = await send(d, { method });
    expect(sent, JSON.stringify(sent.body).slice(0, 400)).toMatchObject({ status: 200 });
    await withdrawAnnex(d);
    expect(await withdraw(d)).toMatchObject({ status: 200 });
    createTaskHook.created.length = 0;
    createTaskHook.voided.length = 0;
    return d;
  }

  /**
   * #1276 之前的舊資料：同一份合約複製兩次，較早的那一份送出去了，案件目前的是較新的草稿，案件停在草稿。
   * 現在從畫面做不出來，所以送簽前後直接改資料庫裡案件目前的那一份與案件狀態。
   */
  async function sentWithoutBeingCurrent(kind: DraftKind, method: SigningMethod): Promise<{ sent: Draft; current: Draft; source: Draft }> {
    const source = await withdrawn(kind, method);
    const older = await copy(source);
    const current = await copy(source);
    await makeCurrent(older);
    const result = await send(older, { method });
    expect(result, JSON.stringify(result.body).slice(0, 400)).toMatchObject({ status: 200 });
    await makeCurrent(current);
    await inHost(older, `UPDATE org.cases SET state = 'draft', state_version = state_version + 1 WHERE id = $1`, [older.caseId]);
    await withdrawAnnex(older);
    createTaskHook.created.length = 0;
    createTaskHook.voided.length = 0;
    return { sent: older, current, source };
  }

  /** 案件詳情給主辦組織看的「放棄案件」入口。 */
  async function abandonEntry(d: Draft): Promise<unknown> {
    const page = await callAs(d.host, () => loadCaseDetailNext(d.caseId));
    return page.kind === 'ok' ? page.detail.abandon : page.kind;
  }
  /** 主辦組織看到的合約文件頁。 */
  async function docPage(d: Draft): Promise<ContractDocView> {
    const page = await callAs(d.host, () => loadContractDoc(d.contractId));
    if (page.kind !== 'ok') throw new Error(`讀不到文件頁：${page.kind}`);
    return page.doc;
  }
  /** 不經應用程式，直接讓案件的合約項目指向這一份，擺出既有資料的樣子。 */
  const makeCurrent = (d: Draft) => inHost(d, ATTACH_CONTRACT_SQL, [d.caseId, d.contractId]);
  /** 不經應用程式，直接把案件改成已放棄。 */
  const abandonInDatabase = (d: Draft) => inHost(d, `UPDATE org.cases SET state = 'aborted', state_version = state_version + 1 WHERE id = $1`, [d.caseId]);

  /** 送簽。afterRender 在產生 PDF 之後、寫入「送簽處理中」之前執行，during 在服務商建立任務的期間執行。 */
  async function send(d: Draft, { method = 'online', afterRender, during }: { method?: SigningMethod; afterRender?: () => Promise<void>; during?: () => Promise<void> } = {}): Promise<Reply> {
    afterRenderHook.run = afterRender ?? null;
    createTaskHook.during = during ?? null;
    try {
      return await callAs(d.host, async () => reply(await postSend(req('POST', { method }), params(d.contractId))));
    } finally {
      afterRenderHook.run = null;
      createTaskHook.during = null;
    }
  }

  /** 把送簽處理中的那一列當成 `minutes` 分鐘前開始的。 */
  async function startedAgo(d: Draft, minutes: number): Promise<void> {
    // 模擬時間經過是測試自己動的手，不算在進行中的送簽請求頭上（#1720 的自動檢查）
    const rows = await asAnotherRequest(() => inHost(d, `UPDATE org.outbox SET updated_at = clock_timestamp() - ($2::int * interval '1 minute') WHERE subject_id = $1 AND status = 'sending' RETURNING id`, [d.contractId, minutes]));
    expect(rows).toHaveLength(1);
  }

  /** 案件與合約現在的狀態、合約有幾個簽署任務，與每一次送簽在送出佇列的結果。 */
  async function stateOf(d: Draft): Promise<{ case: string; contract: string; tasks: number; outbox: string[] }> {
    const [kase] = await inHost<{ state: string }>(d, 'SELECT state FROM org.cases WHERE id = $1', [d.caseId]);
    const [contract] = await inHost<{ status: string }>(d, 'SELECT status FROM org.contracts WHERE id = $1', [d.contractId]);
    const tasks = await inHost(d, 'SELECT 1 FROM org.sign_tasks WHERE subject_id = $1', [d.contractId]);
    const outbox = await inHost<{ status: string }>(d, 'SELECT status FROM org.outbox WHERE subject_id = $1 ORDER BY id', [d.contractId]);
    // 第一位簽署人依合約種類不同（awaiting_tenant、awaiting_landlord），這裡只分有沒有送出
    const status = contract.status.startsWith('awaiting_') ? 'signing' : contract.status;
    return { case: kase.state, contract: status, tasks: tasks.length, outbox: outbox.map((o) => o.status) };
  }

  return { seed, build, save, abandon, withdraw, withdrawAnnex, pressCopy, discard, sendCheck, currentOf, advance, sentWithoutBeingCurrent, copy, withdrawn, abandonEntry, docPage, makeCurrent, abandonInDatabase, send, startedAgo, stateOf };
}

/** 送簽成立、案件沒有被放棄的樣子。 */
export const SENT = { case: 'signing', contract: 'signing', tasks: 1, outbox: ['done'] };
/** 案件放棄、合約沒有送出的樣子。outbox 是中斷過的送簽留下的紀錄。 */
export const abandonedState = (outbox: string[] = []) => ({ case: 'aborted', contract: 'draft', tasks: 0, outbox });

export type AbandonKit = ReturnType<typeof createAbandonKit>;

/** 開資料庫並備好兩個組織，測試結束後收掉。 */
export function useAbandonKit(open: () => Promise<ConcurrentRouteDb>): { readonly d: AbandonKit; readonly db: ConcurrentRouteDb } {
  const state = {} as { d: AbandonKit; db: ConcurrentRouteDb };
  beforeAll(async () => {
    vi.stubEnv('PRACTICE_REGISTRY', 'live');
    state.db = await open();
    state.d = createAbandonKit(state.db);
    await state.d.seed();
  }, 120_000);
  afterAll(async () => {
    vi.unstubAllEnvs();
    await state.db?.close();
  });
  beforeEach(() => {
    createTaskHook.created.length = 0;
    createTaskHook.voided.length = 0;
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  return state;
}

/** 合約在簽署中：放棄擋下，什麼都沒有變；撤回這份合約之後能放棄。 */
export async function expectWithdrawFirst(d: AbandonKit, signing: Draft): Promise<void> {
  const before = await d.stateOf(signing);
  expect(before).toMatchObject({ contract: 'signing' });
  expect(await d.abandon(signing)).toEqual(WITHDRAW_FIRST);
  expect(await d.stateOf(signing)).toEqual(before);

  expect(await d.withdraw(signing)).toMatchObject({ status: 200 });
  expect(await d.abandon(signing)).toEqual(ABANDONED);
  expect(await d.stateOf(signing)).toMatchObject({ case: 'aborted', contract: 'voided' });
}

export function describeAbandonSending(label: string, open: () => Promise<ConcurrentRouteDb>): void {
  describe(label, () => {
    const s = useAbandonKit(open);

    describe.each(SENDS)('$name', ({ kind, method }) => {
      it('服務商建立任務的期間放棄：擋下並說明合約正在送簽，送簽成立', async () => {
        const draft = await s.d.build[kind]();
        let blocked!: Reply;
        const sent = await s.d.send(draft, { method, during: async () => void (blocked = await s.d.abandon(draft)) });
        expect(blocked).toEqual(ABANDON_BLOCKED);
        expect(sent).toMatchObject({ status: 200 });
        expect(await s.d.stateOf(draft)).toEqual(SENT);
        expect(createTaskHook.voided).toEqual([]);
        // 送簽成立之後照舊要先撤回
        expect(await s.d.abandon(draft)).toMatchObject({ status: 409, body: { code: 'document_in_signing' } });
      });

      it('產生 PDF 之後、開始建立任務之前放棄：放棄成立，送簽不成立並說明，不呼叫服務商', async () => {
        const draft = await s.d.build[kind]();
        const sent = await s.d.send(draft, { method, afterRender: async () => expect(await s.d.abandon(draft)).toEqual(ABANDONED) });
        expect(sent).toEqual(SEND_REFUSED);
        expect(createTaskHook.created).toEqual([]);
        expect(await s.d.stateOf(draft)).toEqual(abandonedState());
      });

      it('送簽中斷超過 10 分鐘後能放棄；那一次晚回來時不成立，服務商的任務撤回', async () => {
        const draft = await s.d.build[kind]();
        const late = await s.d.send(draft, {
          method,
          during: async () => {
            await s.d.startedAgo(draft, 9);
            expect(await s.d.abandon(draft)).toEqual(ABANDON_BLOCKED);
            await s.d.startedAgo(draft, 11);
            expect(await s.d.abandon(draft)).toEqual(ABANDONED);
          },
        });
        expect(late).toEqual(SEND_REFUSED);
        expect(createTaskHook.created).toHaveLength(1);
        expect(createTaskHook.voided).toEqual(createTaskHook.created);
        expect(await s.d.stateOf(draft)).toEqual(abandonedState(['failed']));
      });

      // #1276 之後送不出不是目前的那一份，這是之前留下的舊資料
      it('送出的不是案件目前的那一份：放棄擋下並說明要先撤回，合約還在簽署中；撤回之後能放棄', async () => {
        await expectWithdrawFirst(s.d, (await s.d.sentWithoutBeingCurrent(kind, method)).sent);
      });
    });

    it('不是目前的那一份在簽署中：案件詳情的放棄入口也說明要先撤回，資料庫也擋下；撤回之後都放行', async () => {
      const { sent: older } = await s.d.sentWithoutBeingCurrent('self_managed_lease', 'online');
      expect(await s.d.stateOf(older)).toEqual({ ...SENT, case: 'draft' });
      expect(await s.d.abandonEntry(older)).toEqual({ mode: 'withdraw_first' });
      await expect(s.d.abandonInDatabase(older)).rejects.toMatchObject({ code: 'CS001' });

      expect(await s.d.withdraw(older)).toMatchObject({ status: 200 });
      expect(await s.d.abandonEntry(older)).toEqual({ mode: 'abandon', draft: true });
      await s.d.abandonInDatabase(older);
      expect(await s.d.stateOf(older)).toMatchObject({ case: 'aborted', contract: 'voided' });
    });

    it('服務商拒絕建立任務之後：能放棄', async () => {
      const draft = await s.d.build.self_managed_lease();
      expect(await s.d.send(draft, { during: () => Promise.reject(new Error('服務商拒絕')) })).toMatchObject({ status: 502 });
      expect(await s.d.abandon(draft)).toEqual(ABANDONED);
      expect(await s.d.stateOf(draft)).toEqual(abandonedState(['failed']));
    });

    it('沒有送簽：放棄的回應不變；放棄之後再送簽仍然擋下，不呼叫服務商', async () => {
      const draft = await s.d.build.self_managed_lease();
      expect(await s.d.abandon(draft)).toEqual(ABANDONED);
      expect((await s.d.send(draft)).status).toBeGreaterThanOrEqual(400);
      expect(createTaskHook.created).toEqual([]);
      expect(await s.d.stateOf(draft)).toEqual(abandonedState());
    });

    it('別的案件的合約正在送簽：不影響這個案件的放棄', async () => {
      const sending = await s.d.build.self_managed_lease();
      const other = await s.d.build.self_managed_lease();
      const sent = await s.d.send(sending, { during: async () => expect(await s.d.abandon(other)).toEqual(ABANDONED) });
      expect(sent).toMatchObject({ status: 200 });
      expect(await s.d.stateOf(sending)).toEqual(SENT);
    });
  });
}
