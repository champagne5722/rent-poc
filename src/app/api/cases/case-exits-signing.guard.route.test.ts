import { NextRequest } from 'next/server';
import fs from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DOCUMENT_SIGN_STATE_ORDER, type DocumentSignState } from '@/lib/case-list/row';
import { sendConsentOnPaper } from '@/lib/case-documents/paper';
import { moveDocument, REQUIREMENT_OF, saveDocumentDraft } from '@/lib/case-documents/repository';
import { activateCase, activateMandate, grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { setCompletionMethod } from '@/lib/case-store/documents';
import { CASE_RULE_VARIANTS, LEASE_CASE_STATES, MANAGEMENT_CASE_STATES, type CaseRuleVariant, type CaseState } from '@/lib/cases';
import { compareWithKnown, lastResortsOf, verdictOf, walkToEnd, type ExitActor, type ExitOp, type ExitWalk, type KnownDeadEnd } from '@/lib/cases/exit-walk-test-kit';
import { deliverContractAs } from '@/lib/contracts/review-delivery-test-kit';
import { DATA_DIR } from '@/lib/db';
import { CASE_STATE_LABELS } from '@/lib/labels/case-labels';
import { setMailer } from '@/lib/mailer';
import { createMockMailer } from '@/lib/mailer/mock-mailer';
import { effectiveStatus, STORED_STATUSES } from '@/lib/mandate-requests/status';
import { FILLED_MASTER_ANNEXES } from '@/lib/master-lease-annex/filled.fixture';
import { roster, row } from '@/lib/ownership/outcome-cases';
import { createPropertyAt } from '@/lib/ownership/test-kit';
import { PAPER_NOTICE_VERSION, PAPER_STATEMENT_VERSION } from '@/lib/paper-signing/texts';
import { withTx } from '@/lib/pg/database';
import { HalfWriteError } from '@/lib/pg/half-write-test-kit';
import { actAs, actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import { taipeiDateOf } from '@/lib/review-period';
import { contractSubject, documentSubject, signing } from '@/lib/signing-module';
import { SIGNING_METHODS, type Signer, type SigningMethod } from '@/lib/signing-module/provider';
import { CONTRACT_STATUSES, isSigningStatus, type ContractStatus, type MandateRequestStatus } from '@/lib/types';
import { POST as copyContract } from '../contracts/[id]/copy/route';
import { GET as getPractitioners, PUT as putPractitioners } from '../contracts/[id]/practitioners/route';
import { GET as paperStatus, POST as uploadScan } from '../contracts/[id]/paper-signing/route';
import { PUT as putContract } from '../contracts/[id]/route';
import { POST as sendContract } from '../contracts/[id]/send/route';
import { POST as voidContract } from '../contracts/[id]/void/route';
import { POST as postContract } from '../contracts/route';
import { checkSend } from '../contracts/send-check-test-kit';
import { POST as acceptRequest } from '../mandate-requests/[id]/accept/route';
import { POST as declineRequest } from '../mandate-requests/[id]/decline/route';
import { POST as endRequest } from '../mandate-requests/[id]/end/route';
import { POST as withdrawRequest } from '../mandate-requests/[id]/withdraw/route';
import { POST as advanceContract } from '../mock/advance/route';
import { POST as paperConfirm } from '../paper-confirm/[code]/confirm/route';
import { POST as paperDecline } from '../paper-confirm/[code]/decline/route';
import { POST as postAbandon } from './[id]/abandon/route';
import { POST as advanceDocument } from './[id]/documents/[documentId]/advance/route';
import { POST as voidDocument } from './[id]/documents/[documentId]/void/route';
import { POST as resendConsent } from './[id]/documents/sublease-consent/send/route';

// 出口守門（#1720，PR #1740 盲審必改 2）：還沒生效的案件，走進去必須出得來。
//
// 「走得通」的定義與走法在 src/lib/cases/exit-walk-test-kit.ts：只用真的 route，一步一步走到終態。
// 只讓狀態改變不算；兩格互跳到不了終態，所以不算出口。業者的操作排前面，走不動才換簽署人、屋主。
//
// 終點：
// - 案件的終態：已放棄（aborted）。已結案、已終止、已到期在還沒生效的案件走不到，仍列在終點，走到也算。
// - 交接點：案件進入生效中（active）。生效之後的格子由另外兩個守門檔接手：
//   - 租賃類（租賃自管、租賃代管、包租、轉租）：case-exits.guard.route.test.ts。
//     交接時是「生效中、沒有退租點交、經手資格正常」那一格（合約與必要文件都已完成，還沒有人發起退租）。
//   - 委託管理與委託租賃：case-exits-entrustment.guard.route.test.ts。
//     交接時是「生效中、申請的狀態照交接當下」那一格：申請在簽署中被結束時，案件照常生效，申請停在已結束
//     （request-ended-case.route.test.ts），所以那一個檔把生效中乘上申請的每一種狀態。
//
// 格子（列舉相乘，新增列舉值時自動多出格子）：
//   規則分類（CASE_RULE_VARIANTS 六種）× 案件狀態（草稿、簽署中）× 契約書的狀態（CONTRACT_STATUSES 七種）× 契約書的簽署方式（線上、紙本）
//   包租案件再乘：附件二（沒有，或 DOCUMENT_SIGN_STATE_ORDER 五種狀態 × 線上、紙本）。「紙本契約書簽署中」乘附件二各狀態在裡面。
//   委託管理與委託租賃案件再乘：來源申請的狀態（STORED_STATUSES 七種，加上讀取時判定的已失效）。
//   其中四種（待屋主確認、待業者接受、未接受、已收回）只有資料庫擁有者直接改資料列才會和案件並存，只乘案件狀態，
//   理由在 REQUEST_ONLY_BY_DB_OWNER。
//
// 每一格怎麼做出來：
// - 草稿由真的建約 route 建立（POST /api/contracts），案件、成員、前提關係與來源申請都是正式流程寫出來的樣子。
// - 契約書與附件二的簽署任務由簽署模組真的建立（signing.send，不經送簽前檢查與 PDF 產生：那兩步每格要 1 秒以上）；
//   拒簽與撤回走簽署模組的真實事件；紙本的拒簽走上傳掃描檔與對方否認的 route。
// - 簽署事件會連帶推進案件，所以子流程走到位之後，最後把案件直接寫成這一格的狀態：正常操作走不到的組合也做得出來，
//   修正之前留下的舊資料也要有出口。
// - 「已完成」的契約書與附件二直接寫狀態（簽署任務一併寫成已完成），不送完成事件：送了案件就生效，離開這個檔的範圍。
//   這一格代表「文件簽完了、案件卻沒有跟上」的舊資料。
// - 簽署中的三種契約書狀態：送簽後是第一位簽署人的那一種（awaiting_landlord）；線上的下一種用模擬簽署事件走到，其餘直接寫。
// - 附件二：草稿用 saveDocumentDraft 建立；線上的由簽署模組建立簽署任務；紙本的沒有自己的簽署任務，用 sendConsentOnPaper 送出，
//   之後的狀態直接寫（正式流程由契約書的結果帶動）。
// - 申請的狀態直接寫 registry.mandate_requests（案件只能在申請已接受時建立，其他狀態都是建好之後才改的）。
//
// 不適用與不存在的組合：
// - 附件二 × 包租以外的案件：附件二是包租案件的文件項目（master_lease.sublease_consent），其他種類的業務定義沒有這一項。
// - 來源申請 × 租賃自管：沒有來源申請（registry.request_case_link_allowed 不讓租賃自管案件連到申請）。
//   租賃代管與轉租依據的是委託管理案件與包租案件，不是自己的申請。逐一的理由在 NOT_APPLICABLE。
// - 資料庫擋下的只有「怎麼走到」：文件的狀態只能照 draft → signing → completed／declined／voided 走（org.documents_guard），
//   已送簽的合約不得退回草稿（org.contracts_content_freeze）。案件在草稿或簽署中時，沒有任何觸發器或 CHECK 把案件狀態和契約書、
//   附件二的狀態綁在一起（唯一的關聯是轉成已放棄時的檢查，migration 0527、0528），
//   所以七種契約書狀態、五種附件二狀態乘兩種案件狀態，每一個組合資料庫都允許，都在格子裡。
// - 草稿的附件二還沒送出，完成方式（org.case_documents.completion_method）是送出時才記的。「草稿、紙本」資料庫允許，照列舉做出來。
// - 案件狀態：這個檔只做草稿與簽署中。生效中之後交給另外兩個檔；已結束的狀態沒有下一步（列舉歸類見最下面的測試）。
//
// 沒有涵蓋：
// - 包租案件來源申請（住宅包租申請）的狀態：只做已接受。草稿與簽署中被結束的情況在 request-ended-case.route.test.ts。
// - 租賃代管案件依據的委託在草稿、簽署中時已經結束（凍結的兩個例外）：case-abandon.route.test.ts 的「委託無效後的代管租賃案件」，
//   與 case-exits-entrustment.guard.route.test.ts 的第二種格子。轉租案件依據的包租案件已結束：沒有涵蓋。
// - 仲介成交的租賃案件的不動產說明書（property_disclosure）：brokered-lease.route.test.ts 與 property-disclosure-signing-actions.route.test.ts。
// - 共有人同意書的簽署要求：contracts.co-owner-consent.route.test.ts。
// - 同一件案件有兩份合約、在簽署中或已完成的不是目前那一份（#1276、#1664）：case-abandon.route.test.ts 與 abandon-sending-suite.ts。
// - 送簽處理中（兩個交易之間，org.contract_sending）：十分鐘後自動解除，abandon-sending-suite.ts 與 consent-abandon-suite.ts。
// - 沒有簽署任務的簽署中契約書（沒有回填任務的舊合約）：這裡的簽署中都有簽署任務。
// - 草稿都不是「填完可送簽」的草稿（沒有指派執業人員、沒有簽名框）：操作表裡的送簽在這些格子會被送簽前檢查擋下。
//   所以這個檔證明的是「不靠重新送簽也出得去」；靠重新送簽才出得去的格子會被報成死路，要人看過（走法只會多報，不會少報）。
// - 屋主送出申請（待屋主確認 → 待業者接受）不在操作表：送出要重選租賃單位並同意告知，這裡的申請是直接寫成那個狀態的。
// - 草稿與簽署中沒有靠期限推進案件的排程，所以操作表沒有「期限經過」。申請的期限（接受後 30 天沒送出合約）用「已失效」那一種狀態涵蓋。
//
// 操作表的順序決定走哪一條路（走法是貪婪的，不回頭）：
// - 放棄案件是這個階段的終點之一，排在業者的操作最前面：沒有文件在簽的格子，業者一步就結束。
// - 撤回送簽與結束申請標成最後手段（exit-walk-test-kit 的 lastResort）：簽署人還能簽的時候，走法先等簽署人簽完，不先撤回。
//   所以結論分三種：業者自己放棄、等簽署人簽完（生效，或簽完後案件沒有跟上而放棄）、一般的流程走不動而靠撤回。
// - 放棄案件不標成最後手段：格子裡的草稿不是填完可送簽的，標了之後「一般的流程走不動」會是佈置造成的假訊息。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return { ...(await importOriginal<typeof import('@/lib/db')>()), DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'case-exits-signing-')) };
});
vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: RouteDb;
beforeAll(async () => {
  // 指派與送簽用真實的登錄 adapter（讀資料庫）：業者與管理人員是 seedPracticeOrg 寫進這個資料庫的
  vi.stubEnv('PRACTICE_REGISTRY', 'live');
  setMailer(createMockMailer());
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  kit = await setupRouteDb();
});
afterAll(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  setMailer(undefined);
  await kit.close();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

// --- 格子 --------------------------------------------------------------------------------------------------

/** 還沒生效：這個檔要檢查的案件狀態。 */
const BEFORE_ACTIVE = ['draft', 'signing'] as const satisfies readonly CaseState[];
type BeforeActive = (typeof BEFORE_ACTIVE)[number];
/** 交接點：走到這裡由另外兩個守門檔接手。 */
const HANDOFF = 'active' satisfies CaseState;
/** 生效之後、結束之前：case-exits.guard.route.test.ts 檢查。 */
const AFTER_ACTIVE = ['move_out', 'settling'] as const satisfies readonly CaseState[];
/** 終態：沒有下一步。 */
const ENDED = ['aborted', 'closed', 'terminated', 'expired'] as const satisfies readonly CaseState[];

/** 申請的每一種狀態：資料庫存的七種，加上讀取時依期限判定的已失效。 */
const REQUEST_STATUSES = [...STORED_STATUSES, 'expired'] as const satisfies readonly MandateRequestStatus[];
type RequestStatus = (typeof REQUEST_STATUSES)[number];
/** 型別層的檢查：MandateRequestStatus 多一個值時，這一行編譯不過。 */
const REQUEST_STATUSES_COMPLETE: Exclude<MandateRequestStatus, RequestStatus> extends never ? true : false = true;

interface Consent {
  status: DocumentSignState;
  method: SigningMethod;
}

interface Cell {
  variant: CaseRuleVariant;
  caseState: BeforeActive;
  contract: ContractStatus;
  /** 契約書的簽署方式。草稿是草稿選的方式，其餘是送出時用的方式。 */
  method: SigningMethod;
  /** 包租案件的附件二。null 是還沒有附件二。其他種類一律 null。 */
  consent: Consent | null;
  /** 委託管理與委託租賃案件的來源申請。其他種類一律 null（包租案件的申請固定是已接受，不在格子裡）。 */
  request: RequestStatus | null;
}

const CONSENTS: ReadonlyArray<Consent | null> = [null, ...DOCUMENT_SIGN_STATE_ORDER.flatMap((status) => SIGNING_METHODS.map((method) => ({ status, method })))];

/** 這個維度不適用的規則分類與理由。格子裡這些分類的這個維度固定是 null。 */
const NOT_APPLICABLE: { consent: Partial<Record<CaseRuleVariant, string>>; request: Partial<Record<CaseRuleVariant, string>> } = {
  consent: {
    lease_self_managed: '附件二是包租案件的文件項目（master_lease.sublease_consent）',
    lease_managed: '附件二是包租案件的文件項目（master_lease.sublease_consent）',
    sublease: '附件二是包租案件的文件項目；轉租案件只把已簽完的那一份交給承租人',
    management: '附件二是包租案件的文件項目（master_lease.sublease_consent）',
    letting_mandate: '附件二是包租案件的文件項目（master_lease.sublease_consent）',
  },
  request: {
    lease_self_managed: '租賃自管案件沒有來源申請（registry.request_case_link_allowed）',
    lease_managed: '依據的是委託管理案件，不是自己的申請；委託結束的情況在 case-exits-entrustment 與 case-abandon',
    master_lease: '有來源申請，但這個檔只做已接受（檔頭「沒有涵蓋」）',
    sublease: '依據的是包租案件，不是自己的申請',
  },
};

/**
 * 有案件的申請，只有資料庫擁有者直接改資料列才會是這四種狀態：
 * - 案件只能在申請已接受而且有效時建立（cases_source_guard）。
 * - 申請表對網站的角色沒有任何權限（REVOKE ALL ON registry.mandate_requests FROM app_rw），狀態只由定義者函式改，
 *   函式的轉移表從已接受只能到已結束（end_mandate_request）或已完成（complete_request_for_case），已失效是讀取時判定的。
 * 表的 CHECK 不擋這四種，所以仍然做出來，但只乘案件狀態（契約書固定是線上的草稿）；其餘四種乘契約書的每一種狀態與簽署方式。
 */
const REQUEST_ONLY_BY_DB_OWNER = ['pending_owner', 'pending_practice', 'declined', 'withdrawn'] as const satisfies readonly RequestStatus[];
const isOnlyByDbOwner = (status: RequestStatus) => (REQUEST_ONLY_BY_DB_OWNER as readonly RequestStatus[]).includes(status);

function cellsOf(variant: CaseRuleVariant, caseState: BeforeActive): Cell[] {
  const consents = variant in NOT_APPLICABLE.consent ? [null] : CONSENTS;
  const requests = variant in NOT_APPLICABLE.request ? [null] : REQUEST_STATUSES;
  return CONTRACT_STATUSES.flatMap((contract) =>
    SIGNING_METHODS.flatMap((method) =>
      consents.flatMap((consent) =>
        requests
          .filter((request) => request === null || !isOnlyByDbOwner(request) || (contract === 'draft' && method === 'online'))
          .map((request) => ({ variant, caseState, contract, method, consent, request })),
      ),
    ),
  );
}

/**
 * 一組用一個資料庫。包租案件再照契約書的狀態分組：同一個資料庫裡送簽過的包租案件越多，下一件送簽越慢
 * （154 格放同一個資料庫時，後面的格子每格多 0.3 秒），分開之後整個檔少跑約 40 秒。
 */
interface Group {
  name: string;
  variant: CaseRuleVariant;
  cells: Cell[];
}
const GROUPS: readonly Group[] = CASE_RULE_VARIANTS.flatMap((variant) =>
  BEFORE_ACTIVE.flatMap((caseState): Group[] => {
    const cells = cellsOf(variant, caseState);
    if (variant !== 'master_lease') return [{ name: `${variant}／案件 ${caseState}`, variant, cells }];
    return CONTRACT_STATUSES.map((contract) => ({ name: `${variant}／案件 ${caseState}／契約書 ${contract}`, variant, cells: cells.filter((c) => c.contract === contract) }));
  }),
);
const ALL_CELLS = GROUPS.flatMap((g) => g.cells);

const METHOD_LABEL: Record<SigningMethod, string> = { online: '線上', paper: '紙本' };
const label = (c: Cell) =>
  `${c.variant}／案件 ${c.caseState}／契約書 ${c.contract}（${METHOD_LABEL[c.method]}）` +
  (c.variant in NOT_APPLICABLE.consent ? '' : `／附件二 ${c.consent ? `${c.consent.status}（${METHOD_LABEL[c.consent.method]}）` : '沒有'}`) +
  (c.request === null ? '' : `／申請 ${c.request}`);

// --- 共用的小工具 ------------------------------------------------------------------------------------------

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ids = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method, headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
const inA = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, fn);
/** 用資料庫擁有者的身分寫業者組織的表：把案件直接寫成這一格的狀態時用。 */
const asOwnerInA = (sql: string, params: unknown[]) =>
  kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    try {
      await db.query(sql, params);
    } finally {
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
  });

/** 屋主（委託人、包租的出租人）。 */
const OWNER = newUlid();
const OWNER_USER = newUlid();
const OWNER_EMAIL = 'owner@example.com';
const SOLE_OWNER = roster('sole', [row('王○明', '0001', null, true)]);

/** 這一組的主辦組織是不是業者。租賃自管是屋主自己的組織。 */
let hostIsPractice = true;
/** 業者接受申請時指派的人（任職編號）。 */
let managerEmploymentId = '';
const asHost = () =>
  hostIsPractice ? actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' }) : actAs(kit.orgA);
const asOwnerOrg = () => actAsContext({ kind: 'org', orgId: kit.orgB, hasPracticeEntity: false, userId: OWNER_USER, partyId: OWNER, role: 'admin', requestId: 't' });

/** 每一組換新的資料庫，備好屋主與主辦組織。 */
async function seedGroup(variant: CaseRuleVariant): Promise<void> {
  await kit.reset();
  hostIsPractice = variant !== 'lease_self_managed';
  await kit.asOwner(async (db) => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '王大明')`, [OWNER, OWNER_EMAIL]);
    // 屋主結束與收回申請時，資料庫函式會查呼叫者在屋主組織的角色
    await db.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2)`, [OWNER_USER, OWNER]);
    await db.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), kit.orgB, OWNER_USER]);
  });
  if (!hostIsPractice) return;
  await seedPracticeOrg(
    kit,
    variant === 'letting_mandate'
      ? { orgId: kit.orgA, licenses: { management: null, master_lease: null, brokerage: 'verified' }, broker: { partyId: newUlid(), email: 'broker@example.com', name: '周經紀' } }
      : { orgId: kit.orgA },
  );
  managerEmploymentId = await kit.asOwner(
    async (db) =>
      (await db.query<{ id: string }>(`SELECT id FROM registry.practitioner_employments WHERE certificate_kind = $1 LIMIT 1`, [variant === 'letting_mandate' ? 'real_estate_broker' : 'rental_housing_manager'])).rows[0].id,
  );
}

// --- 做出每一格 --------------------------------------------------------------------------------------------

interface Built {
  cell: Cell;
  caseId: string;
  requestId: string | null;
  /** 上傳掃描檔之後發出的確認連結碼（每位對方一個）。 */
  paperCodes: string[];
  /** 最近一次讀到的狀態。走法每走一步都重讀（snapshot），操作直接用它，不必每個操作各讀一次。 */
  facts?: Facts;
}

let cellSeq = 0;
const box = { page: 0, x: 0.1, y: 0.1, w: 0.2, h: 0.05 };
/** 簽署模組只需要一份 PDF 的位元組。內容不影響任何一格的出口。 */
const TINY_PDF = { fileName: 'exit-guard.pdf', pdf: new TextEncoder().encode('%PDF-1.7\n%%EOF'), pageSize: { width: 595, height: 842 } };
const SCAN = new TextEncoder().encode('%PDF-1.7\n紙本掃描檔\n%%EOF');

async function created(res: Response): Promise<string> {
  const body = await json(res);
  expect({ status: res.status, error: body.error }, '前置：建約成功').toEqual({ status: 201, error: undefined });
  return body.data.id as string;
}

/** 用真的建約 route 建立這種案件的草稿。回合約與來源申請。 */
async function createDraft(variant: CaseRuleVariant): Promise<{ contractId: string; requestId: string | null }> {
  asHost();
  switch (variant) {
    case 'lease_self_managed': {
      const propertyId = await createPropertyAt(kit, 'verified', { orgId: kit.orgA });
      return { contractId: await created(await postContract(req('POST', { property_id: propertyId, case_kind: 'lease' }))), requestId: null };
    }
    case 'lease_managed': {
      const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: OWNER });
      await activateMandate(kit, { practiceOrgId: kit.orgA, granted, mandatorPartyId: OWNER, scopes: ['repair', 'handover', 'rent_collection', 'deposit_management'] });
      return { contractId: await created(await postContract(req('POST', { property_id: granted.propertyId, case_kind: 'lease' }))), requestId: null };
    }
    case 'master_lease': {
      const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: OWNER, roster: SOLE_OWNER });
      return { contractId: await created(await postContract(req('POST', { property_id: granted.propertyId, case_kind: 'master_lease', request_id: granted.requestId }))), requestId: granted.requestId };
    }
    case 'sublease': {
      const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: OWNER, roster: SOLE_OWNER });
      const master = await created(await postContract(req('POST', { property_id: granted.propertyId, case_kind: 'master_lease', request_id: granted.requestId })));
      await activateCase(kit, kit.orgA, await caseOf(master));
      return { contractId: await created(await postContract(req('POST', { property_id: granted.propertyId, case_kind: 'sublease' }))), requestId: null };
    }
    case 'management':
    case 'letting_mandate': {
      const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: variant, submittedByPartyId: OWNER, roster: SOLE_OWNER });
      return { contractId: await created(await postContract(req('POST', { case_kind: variant, request_id: granted.requestId }))), requestId: granted.requestId };
    }
  }
}

const caseOf = async (contractId: string) => (await inA((tx) => tx.query<{ case_id: string }>('SELECT case_id FROM org.contracts WHERE id = $1', [contractId]))).rows[0].case_id;
const contractStatusOf = async (contractId: string) => (await inA((tx) => tx.query<{ status: ContractStatus }>('SELECT status FROM org.contracts WHERE id = $1', [contractId]))).rows[0].status;

/** 送簽時案件要讀的欄位：期間，租賃與轉租另有承租人。其餘欄位不影響出口。 */
function draftFields(variant: CaseRuleVariant, tenantEmail: string): Record<string, unknown> {
  switch (variant) {
    case 'management':
    case 'letting_mandate':
      return { termStart: '2027-01-01', termEnd: '2027-12-31' };
    case 'master_lease':
      return { startDate: '2027-01-01', endDate: '2029-12-31', rent: 30000 };
    default:
      return { tenantName: '王租客', tenantEmail, startDate: '2027-02-01', endDate: '2028-01-31', rent: 20000 };
  }
}

/** 兩位當事人依序簽。第一位是甲方，所以送出後契約書是 awaiting_landlord。 */
const signersOf = (tenantEmail: string): Signer[] => [
  { role: 'party_a', name: '甲方', email: 'party-a@example.com', signatureFields: [{ id: 'a', signer: 'party_a', ...box }] },
  { role: 'party_b', name: '乙方', email: tenantEmail, signatureFields: [{ id: 'b', signer: 'party_b', ...box, y: 0.3 }] },
];

function scanRequest(): NextRequest {
  const form = new FormData();
  form.append('file', new File([SCAN as BlobPart], 'scan.pdf', { type: 'application/pdf' }));
  form.append('signed_on', taipeiDateOf(new Date()));
  for (const key of ['declared_scan_complete', 'declared_counterparty_informed', 'declared_authorized']) form.append(key, 'true');
  return new NextRequest('http://localhost/api/contracts/x/paper-signing', { method: 'POST', body: form });
}
const publicReq = (body: unknown) =>
  new Request('http://localhost/api/paper-confirm/x', { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'exit-guard' }, body: JSON.stringify(body) }) as never;
const codeCtx = (code: string) => ({ params: Promise.resolve({ code }) });

/** 上傳紙本掃描檔。成功時回每位對方的確認連結碼。 */
async function upload(contractId: string): Promise<{ res: Response; codes: string[] }> {
  const res = await uploadScan(scanRequest(), ids(contractId));
  if (res.status !== 201) return { res, codes: [] };
  const links = (await json(res.clone())).data.links as Array<{ code: string }>;
  return { res, codes: links.map((l) => l.code) };
}

/** 把契約書走到這一格的狀態。 */
async function buildContract(contractId: string, cell: Cell, tenantEmail: string): Promise<void> {
  await inA((tx) => tx.query(`UPDATE org.contracts SET fields = fields || $2::jsonb, signing_method = $3 WHERE id = $1`, [contractId, JSON.stringify(draftFields(cell.variant, tenantEmail)), cell.method]));
  if (cell.contract === 'draft') return;
  // 線上送簽要有交付日並滿三個曆日（審閱期）。在最後一次改動之後記錄
  await deliverContractAs(kit.orgA, contractId);
  const subject = contractSubject(contractId);
  await signing.send(subject, TINY_PDF, signersOf(tenantEmail), { method: cell.method });
  switch (cell.contract) {
    case 'awaiting_tenant':
      // 第一位（甲方）簽完，輪到乙方。紙本任務不能模擬，下面直接寫
      if (cell.method === 'online') await signing.simulateEvent(subject, 'signed');
      break;
    case 'declined':
      if (cell.method === 'online') await signing.simulateEvent(subject, 'declined', '守門測試：拒簽');
      else {
        const { res, codes } = await upload(contractId);
        expect(res.status, '前置：紙本掃描檔上傳成功').toBe(201);
        expect((await paperDecline(publicReq({ noticeVersion: PAPER_NOTICE_VERSION, reason: '守門測試：否認' }), codeCtx(codes[0]))).status, '前置：對方否認').toBe(200);
      }
      break;
    case 'voided':
      await signing.voidTask(subject, { reason: '守門測試：撤回' });
      break;
    case 'completed':
      // 不送完成事件（送了案件就生效）。這一格是「簽完了、案件沒有跟上」
      await inA((tx) => tx.query(`UPDATE org.sign_tasks SET status = 'completed' WHERE subject_type = 'contract' AND subject_id = $1`, [contractId]));
      break;
    default:
      break;
  }
  if ((await contractStatusOf(contractId)) !== cell.contract) await inA((tx) => tx.query(`UPDATE org.contracts SET status = $2 WHERE id = $1`, [contractId, cell.contract]));
}

/** 把附件二走到這一格的狀態。 */
async function buildConsent(caseId: string, contractId: string, consent: Consent): Promise<void> {
  const saved = await inA((tx) => saveDocumentDraft(tx, caseId, 'sublease_consent', { sourceContractId: contractId, fieldValues: {} }));
  if (!saved.ok) throw new Error('前置：附件二的草稿建不出來');
  const documentId = saved.id;
  if (consent.method === 'paper') await inA((tx) => setCompletionMethod(tx, caseId, REQUIREMENT_OF.sublease_consent, 'paper'));
  if (consent.status === 'draft') return;
  const subject = documentSubject('sublease_consent', documentId);
  if (consent.method === 'paper') {
    // 紙本的附件二沒有自己的簽署任務，跟著契約書走（case-documents/paper.ts）
    await inA((tx) => sendConsentOnPaper(tx, caseId, documentId, new Date()));
    if (consent.status !== 'signing') expect(await inA((tx) => moveDocument(tx, documentId, consent.status as 'completed' | 'declined' | 'voided', new Date())), '前置：附件二改狀態').toBe(true);
    return;
  }
  await signing.send(subject, TINY_PDF, [{ role: 'party_a', name: '王大明', email: OWNER_EMAIL, signatureFields: [{ id: 'a', signer: 'party_a', ...box }] }]);
  if (consent.status === 'declined') await signing.simulateEvent(subject, 'declined', '守門測試：拒簽');
  if (consent.status === 'voided') await signing.voidTask(subject);
  if (consent.status === 'completed') {
    // 不送完成事件，理由同契約書
    await inA(async (tx) => {
      await tx.query(`UPDATE org.sign_tasks SET status = 'completed' WHERE subject_type = 'sublease_consent' AND subject_id = $1`, [documentId]);
      expect(await moveDocument(tx, documentId, 'completed', new Date()), '前置：附件二改成已完成').toBe(true);
    });
  }
}

/** 把來源申請直接寫成這一格的狀態。欄位照 registry.mandate_requests 的 CHECK 配齊。 */
async function buildRequest(requestId: string, status: RequestStatus): Promise<void> {
  const set: Record<RequestStatus, string | null> = {
    accepted: null,
    // 接受後 30 天沒送出合約就失效：讀取時判定，資料庫存的仍是已接受
    expired: `accepted_at = accepted_at - interval '31 days', contract_sent_at = NULL`,
    ended: `status = 'ended', closed_at = now(), closed_by = 'owner'`,
    completed: `status = 'completed', contract_sent_at = coalesce(contract_sent_at, now())`,
    declined: `status = 'declined', closed_at = now(), closed_by = 'practice', manager_employment_id = NULL, accepted_at = NULL`,
    withdrawn: `status = 'withdrawn', withdrawn_at = now(), manager_employment_id = NULL, accepted_at = NULL`,
    pending_practice: `status = 'pending_practice', manager_employment_id = NULL, accepted_at = NULL`,
    pending_owner: `status = 'pending_owner', manager_employment_id = NULL, accepted_at = NULL, submitted_at = NULL, submitted_by_party_id = NULL, principal_notice_version = NULL, principal_notice_at = NULL`,
  };
  const assignments = set[status];
  if (assignments !== null) await kit.asOwner((db) => db.query(`UPDATE registry.mandate_requests SET ${assignments} WHERE id = $1`, [requestId]));
}

/** 把一格做出來：先把子流程走到位，最後直接把案件寫成這一格的狀態。 */
async function build(cell: Cell): Promise<Built> {
  cellSeq += 1;
  const tenantEmail = `tenant-${cellSeq}@example.com`;
  const { contractId, requestId } = await createDraft(cell.variant);
  const caseId = await caseOf(contractId);
  await buildContract(contractId, cell, tenantEmail);
  if (cell.consent) await buildConsent(caseId, contractId, cell.consent);
  if (cell.request !== null) await buildRequest(requestId!, cell.request);
  await asOwnerInA(`UPDATE org.cases SET state = $2 WHERE id = $1 AND state <> $2`, [caseId, cell.caseState]);
  asHost();
  const built: Built = { cell, caseId, requestId, paperCodes: [] };
  // 做出來的就是這一格：對不上就是佈置錯了，不往下走
  expect(await facts(built), `前置：${label(cell)} 佈置出來的樣子`).toMatchObject({
    state: cell.caseState,
    contract: cell.contract,
    consent: cell.consent?.status ?? null,
    ...(cell.consent ? { consentMethod: cell.consent.method } : {}),
    request: cell.request,
  });
  return built;
}

// --- 現在的狀態 --------------------------------------------------------------------------------------------

interface Facts {
  state: CaseState;
  contractId: string | null;
  contract: ContractStatus | null;
  /** 草稿選的簽署方式。還沒選是 null。 */
  chosen: SigningMethod | null;
  /** 簽署任務的服務商：paper 是紙本，其餘是線上。沒有任務是 null。 */
  provider: string | null;
  scanned: boolean;
  consentId: string | null;
  consent: DocumentSignState | null;
  consentMethod: string | null;
  request: RequestStatus | null;
}

async function facts(b: Built): Promise<Facts> {
  const row = (
    await inA((tx) =>
      tx.query<Omit<Facts, 'request'>>(
        `SELECT k.state, c.id AS "contractId", c.status AS contract, c.signing_method AS chosen,
                (SELECT t.provider FROM org.sign_tasks t WHERE t.subject_type = 'contract' AND t.subject_id = c.id) AS provider,
                EXISTS (SELECT 1 FROM org.paper_signings p JOIN org.sign_tasks t ON t.id = p.sign_task_id WHERE t.subject_type = 'contract' AND t.subject_id = c.id) AS scanned,
                d.id AS "consentId", d.status AS consent, CASE WHEN d.id IS NULL THEN NULL ELSE cd.completion_method END AS "consentMethod"
           FROM org.cases k
           LEFT JOIN org.case_documents kc ON kc.case_id = k.id AND kc.subject_type = 'contract'
           LEFT JOIN org.contracts c ON c.id = kc.subject_id
           LEFT JOIN org.case_documents cd ON cd.case_id = k.id AND cd.requirement_key = 'master_lease.sublease_consent'
           LEFT JOIN org.documents d ON d.id = cd.subject_id
          WHERE k.id = $1`,
        [b.caseId],
      ),
    )
  ).rows[0];
  // 包租案件的申請不在格子裡，不放進狀態
  if (b.cell.request === null || b.requestId === null) return { ...row, request: null };
  const r = (
    await kit.asOwner((db) =>
      db.query<{ status: (typeof STORED_STATUSES)[number]; link_expires_at: Date; submitted_at: Date | null; accepted_at: Date | null; contract_sent_at: Date | null }>(
        'SELECT status, link_expires_at, submitted_at, accepted_at, contract_sent_at FROM registry.mandate_requests WHERE id = $1',
        [b.requestId],
      ),
    )
  ).rows[0];
  // 已失效是讀取時判定的，用程式自己的判定。待屋主確認、待業者接受的期限不看：那兩種是直接寫出來的狀態，期限早就過了
  const request = r.status === 'accepted' ? effectiveStatus({ status: r.status, linkExpiresAt: r.link_expires_at, submittedAt: r.submitted_at, acceptedAt: r.accepted_at, contractSentAt: r.contract_sent_at }, new Date()) : r.status;
  return { ...row, request: request as RequestStatus };
}

/** 現在的狀態寫成一行。不含任何編號：撤回後複製出來的新草稿，和原本的草稿是同一個狀態，走法才擋得住循環。 */
async function snapshot(b: Built): Promise<string> {
  const f = await facts(b);
  b.facts = f;
  const how = f.provider === null ? `草稿選${f.chosen === null ? '還沒選' : METHOD_LABEL[f.chosen]}` : f.provider === 'paper' ? `紙本${f.scanned ? '，已上傳掃描檔' : ''}` : '線上';
  return [
    `案件 ${f.state}`,
    `契約書 ${f.contract === null ? '沒有' : `${f.contract}（${how}）`}`,
    ...(b.cell.variant in NOT_APPLICABLE.consent ? [] : [`附件二 ${f.consent === null ? '沒有' : `${f.consent}（${f.consentMethod === 'paper' ? '紙本' : '線上'}）`}`]),
    ...(f.request === null ? [] : [`申請 ${f.request}`]),
  ].join('｜');
}

const stateIn = (snap: string) => /^案件 (\w+)/.exec(snap)![1] as CaseState;
/** 終點的名稱：終態，或交接點（生效中）。還沒到是 null。 */
function endOf(snap: string): string | null {
  const state = stateIn(snap);
  if (state === HANDOFF) return `${CASE_STATE_LABELS[state]}（交接）`;
  return (ENDED as readonly CaseState[]).includes(state) ? CASE_STATE_LABELS[state] : null;
}

// --- 操作表 ------------------------------------------------------------------------------------------------

/** route 回 400 以上卻留下寫入（half-write-test-kit.ts）。不繞過：記下來，最後一個測試要求這個清單是空的。 */
const halfWrites: string[] = [];
/** route 丟出例外（正式環境是 500）。記下來回報，走法把它當成被擋。 */
const thrown: string[] = [];

function op(name: string, actor: ExitActor, run: (b: Built, f: Facts) => Promise<Response | null>, options: { lastResort?: boolean } = {}): ExitOp<Built> {
  return {
    name,
    actor,
    ...(options.lastResort ? { lastResort: true } : {}),
    run: async (b) => {
      // 被擋的操作不留寫入（half-write-test-kit 會檢查），成功的操作之後走法一定重讀，所以這份狀態不會過期
      const f = b.facts ?? (await facts(b));
      asHost();
      try {
        return await run(b, f);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        (error instanceof HalfWriteError ? halfWrites : thrown).push(`${label(b.cell)}（${await snapshot(b)}）／${name}：${message}`);
        return new Response(JSON.stringify({ code: error instanceof HalfWriteError ? 'half_write' : 'threw' }), { status: 500, headers: { 'content-type': 'application/json' } });
      } finally {
        asHost();
      }
    },
  };
}

const onContract = (f: Facts, run: (contractId: string) => Promise<Response>) => (f.contractId === null ? Promise.resolve(null) : run(f.contractId));
/** 契約書有紙本的簽署任務時才適用：線上的任務沒有掃描檔可傳。 */
const onPaperTask = (f: Facts, run: (contractId: string) => Promise<Response>) => (f.provider === 'paper' ? onContract(f, run) : Promise.resolve(null));
const onConsent = (b: Built, f: Facts, run: (ctx: { params: Promise<{ id: string; documentId: string }> }) => Promise<Response>) =>
  f.consentId === null ? Promise.resolve(null) : run({ params: Promise.resolve({ id: b.caseId, documentId: f.consentId }) });
const onRequest = (b: Built, run: (requestId: string) => Promise<Response>) => (b.cell.request === null || b.requestId === null ? Promise.resolve(null) : run(b.requestId));
const asOwnerDo = (run: () => Promise<Response>) => {
  asOwnerOrg();
  return run();
};
/** 每位對方各回答一次。回最後一個回應；任何一位被擋就回那個回應。 */
async function answerPaper(b: Built, answer: (code: string) => Promise<Response>): Promise<Response | null> {
  if (b.paperCodes.length === 0) return null;
  let last: Response | null = null;
  for (const code of b.paperCodes) {
    last = await answer(code);
    if (last.status >= 400) return last;
  }
  return last;
}

/** 最後手段：放棄原本的簽署或申請、改走收尾的操作。所有人的一般操作都走不動時才試，結論會寫明用了哪一個。 */
const LAST_RESORT = { lastResort: true };

/**
 * 使用者能做的操作。回 null 代表這一格不適用（例如沒有附件二時不能撤回附件二）。
 * 同一位 actor 的操作照這裡的順序試。放棄案件是這個階段的終點之一，排最前面：能直接結束的格子一步就結束。
 * 撤回送簽與結束申請是最後手段：簽署人還能簽的時候，走法先等簽署人，不先撤回。
 */
const OPS: ReadonlyArray<ExitOp<Built>> = [
  // 業者（租賃自管是出租人自己）
  op('放棄案件', 'operator', (b) => postAbandon(req('POST', {}), ids(b.caseId))),
  op('放棄案件（確認雙方已同意終止契約並填原因）', 'operator', (b) => postAbandon(req('POST', { contract_ended_by_agreement: true, reason: '雙方已同意終止這份契約' }), ids(b.caseId))),
  op('紙本登記簽回（上傳掃描檔）', 'operator', (b, f) =>
    onPaperTask(f, async (id) => {
      const { res, codes } = await upload(id);
      if (codes.length > 0) b.paperCodes = codes;
      return res;
    }),
  ),
  op('讀紙本簽署狀態（補送卡住的事件）', 'operator', (_b, f) => onPaperTask(f, (id) => paperStatus(req('GET'), ids(id)))),
  op('單獨重送附件二', 'operator', (b) => (b.cell.variant === 'master_lease' ? resendConsent(req('POST'), ids(b.caseId)) : Promise.resolve(null))),
  op('複製為新草稿', 'operator', (_b, f) => onContract(f, (id) => copyContract(req('POST'), ids(id)))),
  op('草稿改選線上簽署', 'operator', (_b, f) => (f.contract === 'draft' ? putContract(req('PUT', { signing_method: 'online' }), ids(f.contractId!)) : Promise.resolve(null))),
  op('草稿改選紙本簽署', 'operator', (_b, f) => (f.contract === 'draft' ? putContract(req('PUT', { signing_method: 'paper' }), ids(f.contractId!)) : Promise.resolve(null))),
  op('送簽（重新送簽也是它）', 'operator', (_b, f) => onContract(f, (id) => sendContract(new NextRequest('http://localhost/api/contracts/x/send', { method: 'POST' }), ids(id)))),
  op('業者接受申請', 'operator', (b) => onRequest(b, (id) => acceptRequest(req('POST', { manager_employment_id: managerEmploymentId }), ids(id)))),
  op('撤回契約書', 'operator', (_b, f) => onContract(f, (id) => voidContract(req('POST', { reason: '守門測試：撤回送簽' }), ids(id))), LAST_RESORT),
  op('撤回附件二', 'operator', (b, f) => onConsent(b, f, (ctx) => voidDocument(req('POST'), ctx)), LAST_RESORT),
  op('業者結束申請', 'operator', (b) => onRequest(b, (id) => endRequest(req('POST'), ids(id))), LAST_RESORT),
  op('業者不接受申請', 'operator', (b) => onRequest(b, (id) => declineRequest(req('POST'), ids(id))), LAST_RESORT),
  // 簽署人（模擬簽署事件與紙本的確認連結）
  op('簽署人全部簽完契約書', 'signer', (_b, f) => onContract(f, (id) => advanceContract(req('POST', { contract_id: id, event: 'completed' })))),
  op('下一位簽署人簽契約書', 'signer', (_b, f) => onContract(f, (id) => advanceContract(req('POST', { contract_id: id, event: 'signed' })))),
  op('對方確認紙本簽署', 'signer', (b) => answerPaper(b, (code) => paperConfirm(publicReq({ noticeVersion: PAPER_NOTICE_VERSION, statementVersion: PAPER_STATEMENT_VERSION }), codeCtx(code)))),
  op('出租人簽完附件二', 'signer', (b, f) => onConsent(b, f, (ctx) => advanceDocument(req('POST', { event: 'signed' }), ctx))),
  op('簽署人拒簽契約書', 'signer', (_b, f) => onContract(f, (id) => advanceContract(req('POST', { contract_id: id, event: 'declined', reason: '守門測試：拒簽' })))),
  op('對方否認紙本簽署', 'signer', (b) => answerPaper(b, (code) => paperDecline(publicReq({ noticeVersion: PAPER_NOTICE_VERSION, reason: '守門測試：否認' }), codeCtx(code)))),
  op('出租人拒簽附件二', 'signer', (b, f) => onConsent(b, f, (ctx) => advanceDocument(req('POST', { event: 'declined', reason: '守門測試：拒簽' }), ctx))),
  // 屋主
  op('屋主結束申請', 'owner', (b) => onRequest(b, (id) => asOwnerDo(() => endRequest(req('POST'), ids(id)))), LAST_RESORT),
  op('屋主收回申請', 'owner', (b) => onRequest(b, (id) => asOwnerDo(() => withdrawRequest(req('POST'), ids(id)))), LAST_RESORT),
];

const walk = (b: Built, ops: ReadonlyArray<ExitOp<Built>> = OPS): Promise<ExitWalk> => walkToEnd({ subject: b, ops, snapshot, endOf });

// --- 已知還沒修的死路 ----------------------------------------------------------------------------------------

/**
 * 現在是空的。第一次跑出 16 格死路：包租案件，紙本的附件二在簽署中、契約書卻不在簽署中（草稿、已完成、已拒簽、已撤回）。
 * 紙本的附件二沒有自己的簽署任務，只跟著契約書的結果走，撤回、放棄、重送、重新送簽全部被擋。
 * 已修：契約書不在簽署中時，紙本的附件二得單獨撤回（case-documents/signing-actions.ts 的 refuseVoidOnPaper）。
 * 之後找到還不能修的死路時登記在這裡，每一筆必須有議題編號。
 */
const KNOWN_DEAD_ENDS: ReadonlyArray<KnownDeadEnd<Cell>> = [];

// --- 測試 --------------------------------------------------------------------------------------------------

interface Result {
  cell: Cell;
  label: string;
  walk: ExitWalk;
}
const results: Result[] = [];

describe('還沒生效的案件：每一格走到終態或生效中（#1720）', () => {
  it.each(GROUPS)('$name：契約書、附件二與申請的每一種狀態', async ({ variant, cells }) => {
    await seedGroup(variant);
    for (const cell of cells) results.push({ cell, label: label(cell), walk: await walk(await build(cell)) });
  }, 300_000);
});

describe('走訪的結果', () => {
  it('每一格都走過', () => {
    expect(results.map((r) => r.label)).toEqual(ALL_CELLS.map(label));
  });

  it('沒有登記的死路是零；登記過卻走得通的也是零', () => {
    const { unlisted, stale } = compareWithKnown(results, KNOWN_DEAD_ENDS);
    expect(unlisted, `這些格子走不到終態，也走不到生效中，而且沒有登記：\n  ${unlisted.join('\n  ')}`).toEqual([]);
    expect(stale, `這些格子登記為死路，現在走得通，請從 KNOWN_DEAD_ENDS 拿掉：\n  ${stale.join('\n  ')}`).toEqual([]);
  });

  it('已知死路的每一筆都有議題編號與原因', () => {
    for (const known of KNOWN_DEAD_ENDS) {
      expect(Number.isInteger(known.issue) && known.issue > 0, known.why).toBe(true);
      expect(known.why.trim()).not.toBe('');
    }
  });

  it('被拒絕的操作沒有留下寫入，也沒有 route 丟出例外', () => {
    expect(halfWrites, `回 400 以上卻留下寫入：\n${halfWrites.join('\n')}`).toEqual([]);
    expect(thrown, `route 丟出例外：\n${thrown.join('\n')}`).toEqual([]);
  });

  it('狀態一致的簽署中格子照一般的流程走到生效中，不靠最後手段', () => {
    // 案件與契約書都在簽署中；包租案件另要附件二在簽署中或已完成（附件二和契約書同一個動作送出）
    const consistent = results.filter(({ cell }) => cell.caseState === 'signing' && isSigningStatus(cell.contract) && (cell.variant in NOT_APPLICABLE.consent || cell.consent?.status === 'signing' || cell.consent?.status === 'completed'));
    expect(consistent.length).toBeGreaterThan(0);
    const off = consistent.filter((r) => verdictOf(r.walk) !== `等簽署人之後走到${CASE_STATE_LABELS[HANDOFF]}（交接）`).map((r) => `${r.label}：${verdictOf(r.walk)}（${r.walk.path.map((p) => p.op).join(' → ')}）`);
    expect(off, `這些格子沒有照一般的流程走到生效中：\n  ${off.join('\n  ')}`).toEqual([]);
    expect(consistent.flatMap((r) => lastResortsOf(r.walk))).toEqual([]);
  });

  it('每一組在等誰：分布一變就要看', () => {
    const table: Record<string, Record<string, number>> = {};
    for (const { cell, walk: w } of results) {
      const group = (table[`${cell.variant}／${cell.caseState}`] ??= {});
      const verdict = verdictOf(w);
      group[verdict] = (group[verdict] ?? 0) + 1;
    }
    expect(table).toMatchInlineSnapshot(`
      {
        "lease_managed／draft": {
          "業者自己走到已放棄": 8,
          "業者自己走到已放棄（一般的流程走不動，靠最後手段：撤回契約書）": 3,
          "等簽署人之後走到已放棄": 3,
        },
        "lease_managed／signing": {
          "業者自己走到已放棄": 8,
          "等簽署人之後走到生效中（交接）": 6,
        },
        "lease_self_managed／draft": {
          "業者自己走到已放棄": 8,
          "業者自己走到已放棄（一般的流程走不動，靠最後手段：撤回契約書）": 3,
          "等簽署人之後走到已放棄": 3,
        },
        "lease_self_managed／signing": {
          "業者自己走到已放棄": 8,
          "等簽署人之後走到生效中（交接）": 6,
        },
        "letting_mandate／draft": {
          "業者自己走到已放棄": 36,
          "業者自己走到已放棄（一般的流程走不動，靠最後手段：撤回契約書）": 12,
          "等簽署人之後走到已放棄": 12,
        },
        "letting_mandate／signing": {
          "業者自己走到已放棄": 36,
          "等簽署人之後走到生效中（交接）": 24,
        },
        "management／draft": {
          "業者自己走到已放棄": 36,
          "業者自己走到已放棄（一般的流程走不動，靠最後手段：撤回契約書）": 12,
          "等簽署人之後走到已放棄": 12,
        },
        "management／signing": {
          "業者自己走到已放棄": 36,
          "等簽署人之後走到生效中（交接）": 24,
        },
        "master_lease／draft": {
          "業者自己走到已放棄": 72,
          "業者自己走到已放棄（一般的流程走不動，靠最後手段：撤回契約書、撤回附件二）": 3,
          "業者自己走到已放棄（一般的流程走不動，靠最後手段：撤回契約書）": 30,
          "業者自己走到已放棄（一般的流程走不動，靠最後手段：撤回附件二）": 16,
          "等簽署人之後走到已放棄": 30,
          "等簽署人之後走到已放棄（一般的流程走不動，靠最後手段：撤回附件二）": 3,
        },
        "master_lease／signing": {
          "業者自己走到已放棄": 72,
          "業者自己走到已放棄（一般的流程走不動，靠最後手段：撤回附件二）": 8,
          "等簽署人之後走到已放棄": 48,
          "等簽署人之後走到生效中（交接）": 26,
        },
        "sublease／draft": {
          "業者自己走到已放棄": 8,
          "業者自己走到已放棄（一般的流程走不動，靠最後手段：撤回契約書）": 3,
          "等簽署人之後走到已放棄": 3,
        },
        "sublease／signing": {
          "業者自己走到已放棄": 8,
          "等簽署人之後走到生效中（交接）": 6,
        },
      }
    `);
  });
});

describe('交接點走得到：簽署人簽完，案件就生效', () => {
  it.each(CASE_RULE_VARIANTS.map((variant) => ({ variant })))('$variant：線上與紙本各走一次，交接時合約與必要文件都已完成', async ({ variant }) => {
    await seedGroup(variant);
    for (const method of SIGNING_METHODS) {
      const cell: Cell = {
        variant,
        caseState: 'signing',
        contract: 'awaiting_landlord',
        method,
        consent: variant in NOT_APPLICABLE.consent ? null : { status: 'signing', method },
        request: variant in NOT_APPLICABLE.request ? null : 'accepted',
      };
      const built = await build(cell);
      const w = await walk(built);
      expect(verdictOf(w), label(cell)).toBe(`等簽署人之後走到${CASE_STATE_LABELS[HANDOFF]}（交接）`);
      expect(w.path.map((p) => p.op), label(cell)).toContain(method === 'paper' ? '對方確認紙本簽署' : '簽署人全部簽完契約書');
      // 交接時的那一格：生效中，合約與必要文件都已完成，申請已完成，還沒有任何點交紀錄
      expect(await facts(built), label(cell)).toMatchObject({ state: HANDOFF, contract: 'completed', consent: cell.consent ? 'completed' : null, request: cell.request ? 'completed' : null });
      const inspections = await inA((tx) => tx.query('SELECT 1 FROM org.inspection_records WHERE case_id = $1', [built.caseId]));
      expect(inspections.rows, label(cell)).toEqual([]);
    }
  }, 120_000);
});

describe('走法有牙：拿掉唯一的出口，這一格就是死路', () => {
  it('契約書已簽完、案件沒有跟上：唯一的出口是確認雙方已同意終止後放棄；拿掉它就報死路，而且被當成沒登記的死路', async () => {
    const ONLY_EXIT = '放棄案件（確認雙方已同意終止契約並填原因）';
    const cell: Cell = { variant: 'lease_self_managed', caseState: 'signing', contract: 'completed', method: 'online', consent: null, request: null };
    await seedGroup(cell.variant);

    const withExit = await walk(await build(cell));
    expect(withExit.path.map((p) => p.op)).toEqual([ONLY_EXIT]);
    expect(verdictOf(withExit)).toBe(`業者自己走到${CASE_STATE_LABELS.aborted}`);

    const without = await walk(await build(cell), OPS.filter((o) => o.name !== ONLY_EXIT));
    expect(verdictOf(without)).toBe('死路');
    expect(without.path).toEqual([]);
    // 其餘的操作都真的試過、都被擋：不是因為操作表空了才報死路
    expect(without.blocked).toEqual(
      expect.arrayContaining([
        '業者・放棄案件：409 completed_contract_needs_agreement',
        '業者・複製為新草稿：409 contract_not_copyable',
        '業者・送簽（重新送簽也是它）：409 not_draft',
        '業者・撤回契約書：409',
        '簽署人・簽署人全部簽完契約書：409',
      ]),
    );
    expect(compareWithKnown([{ cell, label: label(cell), walk: without }], KNOWN_DEAD_ENDS).unlisted).toHaveLength(1);
  }, 60_000);

  it('線上簽署中的契約書：照常等簽署人；拿掉簽署人的操作，靠撤回後放棄；連撤回也拿掉就是死路', async () => {
    const SIGNER_OPS = ['簽署人全部簽完契約書', '下一位簽署人簽契約書', '簽署人拒簽契約書'];
    const cell: Cell = { variant: 'lease_self_managed', caseState: 'signing', contract: 'awaiting_tenant', method: 'online', consent: null, request: null };
    await seedGroup(cell.variant);
    expect(verdictOf(await walk(await build(cell)))).toBe(`等簽署人之後走到${CASE_STATE_LABELS[HANDOFF]}（交接）`);

    const noSigner = await walk(await build(cell), OPS.filter((o) => !SIGNER_OPS.includes(o.name)));
    expect(verdictOf(noSigner)).toBe(`業者自己走到${CASE_STATE_LABELS.aborted}（一般的流程走不動，靠最後手段：撤回契約書）`);
    expect(lastResortsOf(noSigner)).toEqual(['撤回契約書']);

    const dead = await walk(await build(cell), OPS.filter((o) => !SIGNER_OPS.includes(o.name) && o.name !== '撤回契約書'));
    expect(verdictOf(dead)).toBe('死路');
    expect(dead.blocked).toContain('業者・放棄案件：409 document_in_signing');
  }, 60_000);
});

describe('修掉的死路不是佈置造成的，出口也是真的', () => {
  // 格子裡的草稿沒有填完，送簽會先被送簽前檢查擋下（fields_missing），看不出「填完之後送不送得出去」。
  // 這裡用填完可送簽的包租草稿重做一次：紙本的附件二在簽署中、契約書不在簽署中時，送簽、放棄、重送都被擋，
  // 唯一的出口是單獨撤回附件二（修正之前這個也被擋，是 16 格死路）。撤回之後契約書照常送得出去。
  it('填完可送簽的包租草稿：紙本的附件二落單時，送簽、放棄、重送被擋；撤回附件二之後能送簽', async () => {
    await seedGroup('master_lease');
    const { contractId } = await createDraft('master_lease');
    const caseId = await caseOf(contractId);
    const { options } = (await json(await getPractitioners(req('GET'), ids(contractId)))).data;
    const seat = options.seats[0];
    const entity = seat.entities[0];
    const assignments = [{ slot: seat.ruleId, entityId: entity.id, practitionerId: entity.practitioners[0].id, partySignerId: entity.partySigners[0].id }];
    expect((await putPractitioners(req('PUT', { assignments }), ids(contractId))).status).toBe(200);
    const filled = await putContract(
      req('PUT', {
        fields: { startDate: '2027-01-01', endDate: '2029-12-31', rent: 30000, deposit: 60000, payDay: 5, ...FILLED_MASTER_ANNEXES, terms: { partyB: { representative: '王代表' } } },
        signing_method: 'online',
        signature_fields: [
          { id: 'a', signer: 'party_a', ...box },
          { id: 'b', signer: 'party_b', ...box, y: 0.3 },
          { id: 'p', signer: 'practitioner', slot: seat.ruleId, ...box, y: 0.5 },
        ],
      }),
      ids(contractId),
    );
    expect(filled.status, await filled.clone().text()).toBe(200);
    expect(await checkSend(contractId), '對照：沒有附件二時，這份草稿送得出去').toMatchObject({ sendable: true, reasons: [] });

    await buildConsent(caseId, contractId, { status: 'signing', method: 'paper' });
    expect((await checkSend(contractId)).sendable).toBe(false);
    const consentId = (await inA((tx) => tx.query<{ subject_id: string }>('SELECT subject_id FROM org.case_documents WHERE case_id = $1 AND requirement_key = $2', [caseId, REQUIREMENT_OF.sublease_consent]))).rows[0].subject_id;
    const refusals = {
      send: await sendContract(new NextRequest('http://localhost/api/contracts/x/send', { method: 'POST' }), ids(contractId)),
      abandon: await postAbandon(req('POST', {}), ids(caseId)),
      resend: await resendConsent(req('POST'), ids(caseId)),
    };
    expect({
      send: [refusals.send.status, (await json(refusals.send)).code],
      abandon: [refusals.abandon.status, (await json(refusals.abandon)).code],
      resend: [refusals.resend.status, (await json(refusals.resend)).code],
    }).toEqual({
      send: [409, 'consent_not_sendable'],
      abandon: [409, 'document_in_signing'],
      resend: [409, 'consent_not_sendable'],
    });
    // 出口：契約書不在簽署中，紙本的附件二得單獨撤回
    expect((await voidDocument(req('POST'), { params: Promise.resolve({ id: caseId, documentId: consentId }) })).status).toBe(200);
    expect(await checkSend(contractId), '撤回之後，這份草稿又送得出去').toMatchObject({ sendable: true, reasons: [] });
  }, 60_000);
});

describe('列舉都有歸類（新增值時必須在這裡歸類）', () => {
  it('案件狀態：不是這個檔檢查的、交接點、另一個檔檢查的，就是終態', () => {
    const classified = [...BEFORE_ACTIVE, HANDOFF, ...AFTER_ACTIVE, ...ENDED].sort();
    expect(classified).toEqual([...new Set<CaseState>([...LEASE_CASE_STATES, ...MANAGEMENT_CASE_STATES])].sort());
  });

  it('規則分類、契約書的狀態、簽署方式：每一個值都在格子裡', () => {
    expect([...new Set(ALL_CELLS.map((c) => c.variant))]).toEqual([...CASE_RULE_VARIANTS]);
    for (const variant of CASE_RULE_VARIANTS) {
      const mine = ALL_CELLS.filter((c) => c.variant === variant);
      expect([...new Set(mine.map((c) => c.caseState))], variant).toEqual([...BEFORE_ACTIVE]);
      expect([...new Set(mine.map((c) => c.contract))], variant).toEqual([...CONTRACT_STATUSES]);
      expect([...new Set(mine.map((c) => c.method))], variant).toEqual([...SIGNING_METHODS]);
    }
    // 簽署中的三種狀態都算簽署中：多一種時，合約的列舉會帶進格子
    expect(CONTRACT_STATUSES.filter(isSigningStatus)).toHaveLength(3);
  });

  it('附件二的狀態：包租案件每一種狀態乘線上與紙本都在格子裡，其他分類寫明為什麼沒有', () => {
    for (const variant of CASE_RULE_VARIANTS) {
      const mine = ALL_CELLS.filter((c) => c.variant === variant);
      const reason = NOT_APPLICABLE.consent[variant];
      if (reason !== undefined) {
        expect(reason.trim(), variant).not.toBe('');
        expect(mine.every((c) => c.consent === null), variant).toBe(true);
        continue;
      }
      const seen = new Set(mine.map((c) => (c.consent ? `${c.consent.status}／${c.consent.method}` : '沒有')));
      expect([...seen].sort(), variant).toEqual(['沒有', ...DOCUMENT_SIGN_STATE_ORDER.flatMap((s) => SIGNING_METHODS.map((m) => `${s}／${m}`))].sort());
      // 紙本契約書簽署中 × 附件二各狀態
      const paperSigning = mine.filter((c) => c.method === 'paper' && isSigningStatus(c.contract));
      expect(new Set(paperSigning.map((c) => c.consent?.status ?? '沒有')), variant).toEqual(new Set(['沒有', ...DOCUMENT_SIGN_STATE_ORDER]));
    }
    expect(Object.keys(NOT_APPLICABLE.consent).length).toBe(CASE_RULE_VARIANTS.length - 1);
  });

  it('申請的狀態：委託管理與委託租賃每一種都在格子裡，其他分類寫明為什麼沒有', () => {
    expect(REQUEST_STATUSES_COMPLETE).toBe(true);
    for (const variant of CASE_RULE_VARIANTS) {
      const mine = ALL_CELLS.filter((c) => c.variant === variant);
      const reason = NOT_APPLICABLE.request[variant];
      if (reason !== undefined) {
        expect(reason.trim(), variant).not.toBe('');
        expect(mine.every((c) => c.request === null), variant).toBe(true);
        continue;
      }
      expect([...new Set(mine.map((c) => c.request))].sort(), variant).toEqual([...REQUEST_STATUSES].sort());
      // 網站走得到的四種乘契約書的每一種狀態與簽署方式；只有資料庫擁有者寫得出來的四種只乘案件狀態
      for (const request of REQUEST_STATUSES) {
        const crossed = mine.filter((c) => c.request === request);
        expect(crossed.length, `${variant}／申請 ${request}`).toBe(BEFORE_ACTIVE.length * (isOnlyByDbOwner(request) ? 1 : CONTRACT_STATUSES.length * SIGNING_METHODS.length));
      }
    }
    expect(REQUEST_STATUSES.filter((s) => !isOnlyByDbOwner(s)).sort()).toEqual(['accepted', 'completed', 'ended', 'expired']);
    expect(Object.keys(NOT_APPLICABLE.request).sort()).toEqual(CASE_RULE_VARIANTS.filter((v) => v !== 'management' && v !== 'letting_mandate').sort());
  });
});
