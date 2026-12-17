import { createAccount, listIdentityOptions, provisionAccount, type Account } from '../auth/account-service';
import { PLATFORM_OPERATOR_EMAILS_ENV, PLATFORM_ORG_ID } from '../auth/config';
import { normalizeEmail } from '../auth/email';
import { logout } from '../auth/login-flow';
import { openSession } from '../auth/session-service';
import { currentNotice, NOTICE_CATALOG } from '../consent';
import { getFileStore, type FileStore } from '../file-store';
import type { Mailer } from '../mailer';
import { acceptInvitation, pendingInvitationsFor } from '../orgs/invitations';
import { inviteMember } from '../orgs/members';
import { createOwnerOrg, createPracticeOrg } from '../orgs/onboarding';
import { decideOwnershipFlow, type OperatorRuns } from '../ownership/desk';
import { submitTranscriptFlow } from '../ownership/flows';
import { getOwnershipGate, recordTranscriptConsent } from '../ownership/repository';
import { withTx } from '../pg/database';
import type { OrgTx } from '../pg/with-tx';
// 種子在 Next 之外用 node 執行，不得 import practice-entities 的 index：它帶進 next/headers，node 解析不到。
import { getMyRegistration } from '../practice-entities/applicant';
import { listQueue } from '../practice-entities/desk';
import { recordCheckFlow, submitLicenseFlow, type FlowDeps, type SubmitActor } from '../practice-entities/flows';
import { deskTicket } from '../practice-entities/ticket';
import { getMyPractitioner, recordConsentFlow, recordCredentialCheckFlow, registerCertificateFlow } from '../practitioners';
import { parsePropertyCreateInput, registerProperty } from '../properties';
import { getProperty } from '../properties/repository';
import { createListing, getLatestListingForProperty, parseListingInput, publishListing, updateListing } from '../listings';
import { INQUIRY_NOTICE_VERSION } from '../inquiries/notice';
import { newUlid } from '../pg/ulid';
import { REQUIRED_BUSINESS_ITEM_CODE, REGISTRATION_APPROVED, type LicenseKind } from '../registry-rules';

// 示範資料的種子（MIL-91，ADR-0012 決議 9、11）。
// 全部走既有的帳號、組織與物件函式，所以 RLS 與稽核都生效，沒有直接寫表。
// 示範物件也走正式的核對流程（MIL-205）：同意個資告知、送出謄本、平台營運者判定通過。
// 物件通過核對後才能建立案件，示範屋主才能直接示範建約。
// 能重複執行：帳號、組織、物件各自先檢查再建，第二次執行不新增任何資料。
// 舊版種子跑過的資料庫重跑時，只補新的資料（第二位屋主與共有物件），既有物件不動（MIL-244）。
// 兩家業者的業別與各一位專任管理人員也走正式流程（MIL-256）：業者送業別證明、管理人員登錄證書與任職，
// 平台營運者在審核台核對相符。核對是營運者手動記錄結果，不查執業登錄，所以不需要 PRACTICE_REGISTRY 設定。
// 連線身分是 DATABASE_URL 指定的 app_rw。只有示範用的假值，沒有真實個資。

export const DEMO_SEED_ROLES = ['owner', 'owner2', 'manager', 'managerAgent', 'masterLessor', 'masterLessorAgent', 'tenant', 'operator'] as const;
export type DemoSeedRole = (typeof DEMO_SEED_ROLES)[number];

/** 環境變數名稱。與正式環境的 SEED_OWNER_EMAIL（預設組織的 admin）無關，刻意用不同的名稱。 */
export const DEMO_SEED_EMAIL_ENV: Record<DemoSeedRole, string> = {
  owner: 'DEMO_SEED_OWNER_EMAIL',
  owner2: 'DEMO_SEED_OWNER2_EMAIL',
  manager: 'DEMO_SEED_MANAGER_EMAIL',
  managerAgent: 'DEMO_SEED_MANAGER_AGENT_EMAIL',
  masterLessor: 'DEMO_SEED_MASTER_LESSOR_EMAIL',
  masterLessorAgent: 'DEMO_SEED_MASTER_LESSOR_AGENT_EMAIL',
  tenant: 'DEMO_SEED_TENANT_EMAIL',
  operator: 'DEMO_SEED_OPERATOR_EMAIL',
};

/** 沒設環境變數時的預設值。example.com 是保留網域，收不到信，登入驗證碼看 /demo/otp。 */
export const DEMO_SEED_DEFAULT_EMAIL: Record<DemoSeedRole, string> = {
  owner: 'demo-owner@example.com',
  owner2: 'demo-owner2@example.com',
  manager: 'demo-manager@example.com',
  managerAgent: 'demo-manager-agent@example.com',
  masterLessor: 'demo-master-lessor@example.com',
  masterLessorAgent: 'demo-master-lessor-agent@example.com',
  tenant: 'demo-tenant@example.com',
  operator: 'demo-operator@example.com',
};

/**
 * 示範業者的統一編號。商工登記的統編有檢查碼，這兩個值的檢查碼不成立，所以不會與任何真實公司相同。
 * 平台只檢查 8 碼數字（ADR-0017 決議 2）。
 */
export const DEMO_MANAGER_TAX_ID = '00000001';
export const DEMO_MASTER_LESSOR_TAX_ID = '00000002';

export const DEMO_ORG_NAME = {
  owner: '示範屋主',
  owner2: '示範屋主乙',
  manager: '示範代管股份有限公司',
  masterLessor: '示範包租股份有限公司',
} as const;

/** 示範物件。地址與建號都是示範值，名稱帶「示範」兩字讓人一眼看出。 */
export const DEMO_PROPERTY = {
  name: '示範物件：大安區 3 樓',
  address: '臺北市大安區示範路 1 號 3 樓',
  anchor: { key: { city: 'A', town: '02', section: '0021', buildingNo: '99999', subNo: '' } },
  default_rent: 20000,
  size: 20,
  note: '示範資料，不是真實物件。',
  equipment: [],
};

/** 示範謄本的內容與表單。檔案內容是明顯的示範文字，不是真實謄本。 */
export const DEMO_TRANSCRIPT = {
  fileName: '示範謄本.pdf',
  bytes: new TextEncoder().encode('%PDF-1.7\n示範資料，不是真實謄本。'),
  form: { claimedOwner: '示範屋主', acquiredAt: '2026-11-01' },
  /** 營運者判定的遮罩名義人與理由，也是示範值。 */
  holderMasked: '示範○主',
  reason: '示範資料，種子判定通過',
} as const;

/**
 * 示範共有物件（MIL-244）：兩位屋主依序登錄同一個建號，謄本寫兩人各二分之一。
 * 名稱、地址與建號都與 DEMO_PROPERTY 不同，所以既有的示範物件不受影響。
 */
export const DEMO_CO_PROPERTY = {
  name: '示範共有物件：大安區 5 樓',
  address: '臺北市大安區示範路 1 號 5 樓',
  anchor: { key: { city: 'A', town: '02', section: '0021', buildingNo: '99998', subNo: '' } },
  default_rent: 20000,
  size: 20,
  note: '示範資料，不是真實物件。',
  equipment: [],
};

/** 共有物件的兩位名義人，遮罩姓名是示範值。第一位是第一位屋主，第二位是第二位屋主。 */
export const DEMO_CO_HOLDERS = ['示範○甲', '示範○乙'] as const;

/**
 * 前台的示範刊登（#767 正流程）：屋主另外兩個單獨所有的物件，通過核對後各發布一筆刊登，前台一打開就搜得到。
 * DEMO_PROPERTY 刻意不刊登，留給使用者自己在後台走一次刊登。內容都是示範值，名稱與標題帶「示範」。
 */
export const DEMO_LISTED: ReadonlyArray<{ property: typeof DEMO_PROPERTY; listing: Record<string, unknown> & { title: string } }> = [
  {
    property: {
      name: '示範物件：信義區 4 樓',
      address: '臺北市信義區示範路 2 號 4 樓',
      anchor: { key: { city: 'A', town: '02', section: '0021', buildingNo: '99997', subNo: '' } },
      default_rent: 18000,
      size: 12,
      note: '示範資料，不是真實物件。',
      equipment: [],
    },
    listing: {
      title: '示範刊登：信義區採光套房，近捷運',
      description: '示範資料，不是真實租屋。採光好的獨立套房，步行可到捷運站，可申請租金補貼。',
      rent: 18000,
      deposit: 36000,
      management_fee: 800,
      available_from: '2027-01-01',
      building_age: 15,
      legal_use: '住宅',
      marked_lat: 25.0331,
      marked_lng: 121.5637,
    },
  },
  {
    property: {
      name: '示範物件：中山區 6 樓',
      address: '臺北市中山區示範路 3 號 6 樓',
      anchor: { key: { city: 'A', town: '02', section: '0021', buildingNo: '99996', subNo: '' } },
      default_rent: 26000,
      size: 22,
      note: '示範資料，不是真實物件。',
      equipment: [],
    },
    listing: {
      title: '示範刊登：中山區兩房，適合小家庭',
      description: '示範資料，不是真實租屋。兩房一廳，附近有公園與市場，可設籍。',
      rent: 26000,
      deposit: 52000,
      management_fee: 1500,
      available_from: '2027-01-15',
      building_age: 25,
      legal_use: '住宅',
      marked_lat: 25.0527,
      marked_lng: 121.5331,
    },
  },
];

/** 示範詢問：送到第一筆示範刊登，讓刊登者的「詢問」列表一開始就有一筆能擬約。聯絡資料是示範值。 */
export const DEMO_INQUIRY = {
  name: '示範承租人',
  phone: '0900000000',
  viewing_note: '平日晚上 7 點後方便看屋（示範資料）',
  message: '示範資料：想預約看屋，請問可以養貓嗎？',
} as const;

/**
 * 共有物件的所有權部：分別共有，兩列各二分之一。形狀與測試用的 twoHalves 相同，但這裡不 import 測試用的檔。
 * applicant 是申請人那一列（從 1 起）。列印日期是固定的過去日期，驗證規則不允許未來的日期。
 */
export function demoCoRoster(applicant: 1 | 2) {
  return {
    printed_on: '2026-11-01',
    ownership_type: 'common' as const,
    rows: DEMO_CO_HOLDERS.map((holder, i) => ({
      registration_seq: `000${i + 1}`,
      holder_masked: holder,
      share_num: 1,
      share_den: 2,
      is_applicant: i + 1 === applicant,
    })),
  };
}

/**
 * 示範業者的業別證明（MIL-256）。字號與檔案內容都是明顯的示範值，不是真實的許可函。
 * 營運者核對時登錄的營業項目取自業別規則的對應代碼，登記狀態是「核准設立」。
 */
export const DEMO_LICENSE = {
  fileName: '示範業別證明.pdf',
  bytes: new TextEncoder().encode('%PDF-1.7\n示範資料，不是真實的業別證明。'),
  permitNo: { management: '示範代管字第 0001 號', master_lease: '示範包租字第 0001 號', brokerage: '示範經紀字第 0001 號' } satisfies Record<LicenseKind, string>,
  check: { channel: 'gcis_manual', querySource: '示範種子：商工登記查詢', note: '示範資料，種子判定相符' },
} as const;

/**
 * 示範專任管理人員的租賃住宅管理人員證書（MIL-256）。證號是明顯的示範值：年 999、字「示範」，序號兩人不同。
 * 專任規則是一位管理人員只在一家任職，同一證號也只能有一筆已驗證的專任任職，所以兩家業者各用不同的人與證號。
 * 發證日是固定的過去日期，效期是發證日加 4 年。營運者核對時登錄的效期與它相同。
 */
export const DEMO_CERTIFICATE = {
  certificateKind: 'rental_housing_manager',
  certYear: '999',
  certWord: '示範',
  issuedOn: '2026-11-01',
  validUntil: '2030-11-01',
  serial: { managerAgent: '900001', masterLessorAgent: '900002' },
  fileName: '示範證書.pdf',
  bytes: new TextEncoder().encode('%PDF-1.7\n示範資料，不是真實的證書。'),
  check: { certificate: { channel: 'resim_manual', querySource: '示範種子：resim 證書查詢' }, employment: { channel: 'resim_manual', querySource: '示範種子：resim 任職查詢' } },
} as const;

/** 輸出與步驟名稱用的中文名。用 GLOSSARY.md 的詞。 */
export const DEMO_SEED_ROLE_LABEL: Record<DemoSeedRole, string> = {
  owner: '屋主',
  owner2: '屋主（第二位）',
  manager: '代管業者',
  managerAgent: '代管業者的專任管理人員',
  masterLessor: '包租業者',
  masterLessorAgent: '包租業者的專任管理人員',
  tenant: '承租人',
  operator: '平台營運者',
};

export type DemoSeedEmails = Record<DemoSeedRole, string>;

/** 讀環境變數。值不合格時丟錯，不靜默改用預設值，避免寄到想不到的地址。 */
export function readDemoSeedEmails(env: Readonly<Record<string, string | undefined>>): DemoSeedEmails {
  const emails = {} as DemoSeedEmails;
  for (const role of DEMO_SEED_ROLES) {
    const name = DEMO_SEED_EMAIL_ENV[role];
    const raw = env[name]?.trim();
    const email = normalizeEmail(raw ? raw : DEMO_SEED_DEFAULT_EMAIL[role]);
    if (!email) throw new Error(`${name} 不是合格的 email：${raw}`);
    emails[role] = email;
  }
  if (new Set(Object.values(emails)).size !== DEMO_SEED_ROLES.length) {
    throw new Error('八個種子帳號的 email 必須各不相同');
  }
  return emails;
}

export interface DemoSeedStep {
  step: string;
  /** created：這次建立。exists：已存在，沒有改動。 */
  result: 'created' | 'exists';
}

interface Context {
  now: Date;
  /** 營運者帳號第一次建立時，provisionAccount 依這份環境補成員資格。其他帳號不讀它。 */
  env: Readonly<Record<string, string | undefined>>;
}

export interface DemoSeedDeps {
  now: Date;
  /** 示範謄本存放的 FileStore。預設是正式設定的 general 用途 FileStore。 */
  store?: FileStore;
  /** 讀 PLATFORM_OPERATOR_EMAILS。平台營運者的成員資格由帳號第一次建立時的環境變數決定。 */
  env?: Readonly<Record<string, string | undefined>>;
  /** 核對流程要的寄信 adapter。種子的核對都是相符，不寄信，預設是一個一寄就丟錯的 adapter。 */
  mailer?: Mailer;
}

/** 明確建立帳號（#424），已存在時沿用。這些帳號沒有環境變數指定的成員資格，成員資格由後面的步驟建立。 */
function ensureAccount(email: string, ctx: Context): Promise<Account> {
  return withTx({ kind: 'control' }, async (tx) => (await createAccount(tx, { email, now: ctx.now })).account);
}

/** 平台營運者的帳號：成員資格仍由環境變數決定，由 #400、#414 處理。 */
function ensureOperatorAccount(email: string, ctx: Context): Promise<Account> {
  return withTx({ kind: 'control' }, (tx) => provisionAccount(tx, { email, now: ctx.now, env: ctx.env }));
}

function identityOptions(account: Account) {
  return withTx({ kind: 'control' }, (tx) => listIdentityOptions(tx, account));
}

async function partyExists(email: string): Promise<boolean> {
  return withTx({ kind: 'control' }, async (tx) => (await tx.query('SELECT 1 FROM control.parties WHERE email = $1', [email])).rows.length > 0);
}

/** 為還沒有任何身分的帳號開 session、建組織、登出。session 不留在資料庫。 */
async function createOrgFor(account: Account, now: Date, create: (token: string) => Promise<{ status: string }>): Promise<void> {
  const { token } = await withTx({ kind: 'control' }, (tx) =>
    openSession(tx, { userId: account.userId, partyId: account.partyId, identity: null, now }),
  );
  try {
    const result = await create(token);
    if (result.status !== 'ok') throw new Error(`建組織失敗：${JSON.stringify(result)}`);
  } finally {
    await logout(token);
  }
}

type OrgRole = 'owner' | 'owner2' | 'manager' | 'masterLessor';

function createOrgByRole(role: OrgRole, token: string, now: Date) {
  switch (role) {
    case 'owner':
    case 'owner2':
      return createOwnerOrg(token, { name: DEMO_ORG_NAME[role] }, { now });
    case 'manager':
      return createPracticeOrg(
        token,
        { name: DEMO_ORG_NAME.manager, taxId: DEMO_MANAGER_TAX_ID, entityType: 'company', kinds: ['management'] },
        { now },
      );
    case 'masterLessor':
      return createPracticeOrg(
        token,
        { name: DEMO_ORG_NAME.masterLessor, taxId: DEMO_MASTER_LESSOR_TAX_ID, entityType: 'company', kinds: ['master_lease'] },
        { now },
      );
  }
}

async function ensureOrgAccount(role: OrgRole, email: string, ctx: Context, steps: DemoSeedStep[]): Promise<{ account: Account; orgId: string }> {
  const account = await ensureAccount(email, ctx);
  let options = await identityOptions(account);
  if (options.length === 0) {
    await createOrgFor(account, ctx.now, (token) => createOrgByRole(role, token, ctx.now));
    options = await identityOptions(account);
    steps.push({ step: `${DEMO_SEED_ROLE_LABEL[role]}的組織`, result: 'created' });
  } else {
    steps.push({ step: `${DEMO_SEED_ROLE_LABEL[role]}的組織`, result: 'exists' });
  }
  const org = options.find((o) => o.identity.kind === 'org');
  if (!org || org.identity.kind !== 'org') throw new Error(`${role} 帳號沒有組織身分：${email}`);
  return { account, orgId: org.identity.orgId };
}

async function ensureProperty(account: Account, orgId: string, property: typeof DEMO_PROPERTY, stepName: string, steps: DemoSeedStep[]): Promise<void> {
  const parsed = parsePropertyCreateInput(property);
  if (!parsed.ok) throw new Error(`${property.name}的內容不合格：${parsed.error}`);
  const created = await withTx({ kind: 'org', orgId, partyId: account.partyId }, async (tx) => {
    const { rows } = await tx.query('SELECT 1 FROM org.properties WHERE name = $1', [property.name]);
    if (rows.length > 0) return false;
    await registerProperty(tx, parsed.value);
    return true;
  });
  steps.push({ step: stepName, result: created ? 'created' : 'exists' });
}

/** 營運者身分的兩種交易，與 route 用的相同（ownership/operator.ts），只是這裡沒有請求脈絡。 */
function operatorRunsOf(operatorUserId: string): OperatorRuns {
  return {
    platform: (ticketId, fn) => withTx({ kind: 'operator', operatorId: operatorUserId, orgId: PLATFORM_ORG_ID, ticketId }, (tx) => fn(tx as OrgTx)),
    inOrg: (orgId, ticketId, fn) => withTx({ kind: 'operator', operatorId: operatorUserId, orgId, ticketId }, (tx) => fn(tx as OrgTx)),
  };
}

/** 要核對的物件，以及營運者判定時帶的內容。 */
interface VerifyTarget {
  property: typeof DEMO_PROPERTY;
  claimedOwner: string;
  holderMasked: string;
  /** 所有權部。null 代表單獨所有，判定時不帶所有權部。 */
  roster: ReturnType<typeof demoCoRoster> | null;
  stepName: string;
}

/**
 * 讓示範物件通過文件核對。已核對就不動。做法與正式流程相同：
 * 屋主同意個資告知、送出謄本（沒有節點或驗證失敗時）、營運者在審核台判定通過。
 * 重跑時：已核對回 exists。停在待驗證（上次中斷）時只補判定。
 */
async function ensureOwnershipVerified(
  owner: { account: Account; orgId: string },
  operatorUserId: string,
  deps: DemoSeedDeps,
  steps: DemoSeedStep[],
  target: VerifyTarget,
): Promise<void> {
  const ctx = { kind: 'org', orgId: owner.orgId, partyId: owner.account.partyId } as const;
  const lookup = () =>
    withTx(ctx, async (tx) => {
      const { rows } = await tx.query<{ id: string; rental_unit_id: string }>('SELECT id, rental_unit_id FROM org.properties WHERE name = $1', [target.property.name]);
      if (!rows[0]) throw new Error(`找不到${target.property.name}`);
      return { propertyId: rows[0].id, gate: await getOwnershipGate(tx, rows[0].rental_unit_id) };
    });

  const { propertyId, gate: initialGate } = await lookup();
  let gate = initialGate;
  if (gate.nodeStatus === 'verified') {
    steps.push({ step: target.stepName, result: 'exists' });
    return;
  }
  if (gate.nodeStatus !== 'pending_verification') {
    await withTx(ctx, (tx) => recordTranscriptConsent(tx, propertyId, owner.account.partyId, 'agree', 'in_app', currentNotice(NOTICE_CATALOG, 'transcript_id_pii').version));
    const submitted = await submitTranscriptFlow(
      { orgId: owner.orgId, partyId: owner.account.partyId },
      propertyId,
      { claimedOwner: target.claimedOwner, acquiredAt: DEMO_TRANSCRIPT.form.acquiredAt },
      { fileName: DEMO_TRANSCRIPT.fileName, contentType: 'application/pdf', bytes: DEMO_TRANSCRIPT.bytes },
      { store: deps.store ?? getFileStore('general'), now: () => deps.now },
    );
    if (submitted.status !== 'submitted') throw new Error(`${target.property.name}的謄本送出失敗：${submitted.status}`);
    gate = (await lookup()).gate;
  }

  const runs = operatorRunsOf(operatorUserId);
  const items = await runs.platform(deskTicket('queue'), (tx) => listQueue(tx, 'open', deps.now));
  const item = items.find((i) => i.type === 'leasing_authority' && i.subjectId === gate.node?.id);
  if (!item) throw new Error(`找不到${target.property.name}待核對的審核項目`);
  const decided = await decideOwnershipFlow(runs, item.id, {
    keyMatch: true,
    holderMatch: true,
    holderMasked: target.holderMasked,
    reason: DEMO_TRANSCRIPT.reason,
    ...(target.roster ? { roster: target.roster } : {}),
  });
  // 共有物件的第二位屋主走規則 2（加入為共有人），結果也是 recorded 加 verified
  if (decided.status !== 'recorded' || decided.outcome !== 'verified') throw new Error(`${target.property.name}核對失敗：${decided.status}`);
  steps.push({ step: target.stepName, result: 'created' });
}

/** 種子的核對都是相符，流程不會寄信。寄信代表有判定不是相符，種子必須停下來。 */
const noMailMailer: Mailer = {
  send: async () => {
    throw new Error('種子不寄信：核對沒有判定相符');
  },
  listSent: async () => [],
};

function flowDepsOf(deps: DemoSeedDeps): FlowDeps {
  return { store: deps.store ?? getFileStore('general'), mailer: deps.mailer ?? noMailMailer, now: () => deps.now };
}

interface OrgAccount {
  account: Account;
  orgId: string;
}

/**
 * 讓業者的一個業別通過核對。已核對就不動。做法與正式流程相同：
 * 業者管理員送業別證明（字號與證明文件），平台營運者在審核台登錄營業項目與登記狀態並判定相符。
 * 重跑時：已核對回 exists。停在待核對（上次中斷）時只補判定。
 */
async function ensureLicenseVerified(
  org: OrgAccount,
  kind: LicenseKind,
  taxId: string,
  runs: OperatorRuns,
  deps: DemoSeedDeps,
  steps: DemoSeedStep[],
  stepName: string,
): Promise<void> {
  const ctx = { kind: 'org', orgId: org.orgId, partyId: org.account.partyId } as const;
  const licenseOf = async () => (await withTx(ctx, (tx) => getMyRegistration(tx)))?.licenses.find((l) => l.kind === kind) ?? null;
  const flowDeps = flowDepsOf(deps);

  const before = await licenseOf();
  if (before?.state === 'verified') {
    steps.push({ step: stepName, result: 'exists' });
    return;
  }
  if (before?.phase !== 'awaiting_review') {
    const actor: SubmitActor = { orgId: org.orgId, orgKind: 'practice', role: 'admin', userId: org.account.userId, partyId: org.account.partyId };
    const submitted = await submitLicenseFlow(
      actor,
      { kind, permitNo: DEMO_LICENSE.permitNo[kind], files: [{ fileName: DEMO_LICENSE.fileName, contentType: 'application/pdf', bytes: DEMO_LICENSE.bytes }] },
      flowDeps,
    );
    if (submitted.status !== 'submitted') throw new Error(`${stepName}：業別證明送出失敗：${submitted.status}`);
  }

  const items = await runs.platform(deskTicket('queue'), (tx) => listQueue(tx, 'open', deps.now));
  const item = items.find((i) => i.type === 'license' && i.summary.taxId === taxId && i.summary.kind === kind);
  if (!item) throw new Error(`${stepName}：找不到待核對的審核項目`);
  const checked = await recordCheckFlow(
    runs.platform,
    item.id,
    { ...DEMO_LICENSE.check, result: 'match', businessItemCodes: [REQUIRED_BUSINESS_ITEM_CODE[kind]], registrationStatus: REGISTRATION_APPROVED },
    flowDeps,
  );
  if (checked.status !== 'recorded') throw new Error(`${stepName}：核對失敗：${checked.status}`);
  steps.push({ step: stepName, result: 'created' });
}

/**
 * 讓新帳號成為業者組織的成員（業務人員）。做法與正式流程相同：管理員邀請，帳號通過登入時接受邀請。
 * 種子沒有登入，所以直接呼叫同一個接受邀請的函式。已是成員就不動。
 */
async function ensureStaffMember(org: OrgAccount, email: string, ctx: Context, roleLabel: string, steps: DemoSeedStep[]): Promise<Account> {
  const account = await ensureAccount(email, ctx);
  const isMember = await withTx({ kind: 'control' }, async (tx) =>
    (await tx.query('SELECT 1 FROM control.org_memberships WHERE org_id = $1 AND user_id = $2', [org.orgId, account.userId])).rows.length > 0,
  );
  if (isMember) {
    steps.push({ step: `${roleLabel}的組織成員資格`, result: 'exists' });
    return account;
  }
  const invited = await withTx({ kind: 'org', orgId: org.orgId, partyId: org.account.partyId }, (tx) =>
    inviteMember(tx, { orgId: org.orgId, userId: org.account.userId, role: 'admin' }, { email, role: 'staff', now: ctx.now }),
  );
  // already_invited：上次邀請後中斷，邀請還在，接著接受它
  if (invited.status !== 'invited' && invited.status !== 'already_invited') throw new Error(`${roleLabel}的邀請失敗：${invited.status}`);
  const pending = (await withTx({ kind: 'control' }, (tx) => pendingInvitationsFor(tx, email))).filter((i) => i.orgId === org.orgId);
  for (const invitation of pending) {
    await withTx({ kind: 'org', orgId: org.orgId, partyId: account.partyId }, (tx) => acceptInvitation(tx, { invitation, userId: account.userId, now: ctx.now }));
  }
  steps.push({ step: `${roleLabel}的組織成員資格`, result: 'created' });
  return account;
}

/**
 * 讓專任管理人員的證書與任職通過核對。已核對就不動。做法與正式流程相同：
 * 本人同意證書個資告知、登錄證書（同時建立待驗證任職），平台營運者核對證書，再核對任職。
 * 重跑時：證書與任職都已核對回 exists。停在待核對（上次中斷）時只補判定。
 */
async function ensurePractitionerVerified(
  org: OrgAccount,
  agent: Account,
  serial: string,
  runs: OperatorRuns,
  deps: DemoSeedDeps,
  steps: DemoSeedStep[],
  stepName: string,
): Promise<void> {
  const ctx = { kind: 'org', orgId: org.orgId, partyId: agent.partyId } as const;
  const actor: SubmitActor = { orgId: org.orgId, orgKind: 'practice', role: 'staff', userId: agent.userId, partyId: agent.partyId };
  const flowDeps = flowDepsOf(deps);
  const load = async () => {
    const mine = await withTx(ctx, (tx) => getMyPractitioner(tx));
    const cert = mine.certificates.find((c) => c.kind === DEMO_CERTIFICATE.certificateKind) ?? null;
    return { cert, employment: cert ? (mine.employments.find((e) => e.practitionerId === cert.id) ?? null) : null };
  };

  let state = await load();
  if (state.cert?.state === 'verified' && state.employment?.state === 'verified') {
    steps.push({ step: stepName, result: 'exists' });
    return;
  }
  if (!state.cert) {
    const consent = await recordConsentFlow(actor, { decision: 'agree', version: currentNotice(NOTICE_CATALOG, 'certificate_pii').version });
    if (consent.status !== 'recorded') throw new Error(`${stepName}：同意告知失敗：${consent.status}`);
    const registered = await registerCertificateFlow(
      actor,
      {
        certificateKind: DEMO_CERTIFICATE.certificateKind,
        certYear: DEMO_CERTIFICATE.certYear,
        certWord: DEMO_CERTIFICATE.certWord,
        certSerial: serial,
        issuedOn: DEMO_CERTIFICATE.issuedOn,
        validUntil: DEMO_CERTIFICATE.validUntil,
        files: [{ fileName: DEMO_CERTIFICATE.fileName, contentType: 'application/pdf', bytes: DEMO_CERTIFICATE.bytes }],
      },
      flowDeps,
    );
    if (registered.status !== 'registered') throw new Error(`${stepName}：證書登錄失敗：${registered.status}`);
    state = await load();
  }
  const { cert, employment } = state;
  if (!cert || !employment) throw new Error(`${stepName}：找不到證書或任職`);

  const items = await runs.platform(deskTicket('queue'), (tx) => listQueue(tx, 'open', deps.now));
  const check = async (type: 'certificate' | 'employment', subjectId: string, form: Record<string, unknown>) => {
    const item = items.find((i) => i.type === type && i.subjectId === subjectId);
    if (!item) throw new Error(`${stepName}：找不到待核對的${type === 'certificate' ? '證書' : '任職'}項目`);
    const result = await recordCredentialCheckFlow(runs.platform, item.id, { ...form, result: 'match', note: DEMO_LICENSE.check.note }, flowDeps);
    if (result.status !== 'recorded') throw new Error(`${stepName}：${type === 'certificate' ? '證書' : '任職'}核對失敗：${result.status}`);
  };
  if (cert.state !== 'verified') await check('certificate', cert.id, { ...DEMO_CERTIFICATE.check.certificate, validUntil: DEMO_CERTIFICATE.validUntil });
  if (employment.state !== 'verified') await check('employment', employment.id, DEMO_CERTIFICATE.check.employment);
  steps.push({ step: stepName, result: 'created' });
}

/**
 * 建立八個示範帳號與最少的資料：屋主組織加一個物件、第二位屋主的組織、代管業者與包租業者各一個組織、
 * 兩家業者各一位專任管理人員、承租人與平台營運者的帳號。承租人身分要等有案件才出現，所以只建帳號。
 * 讓示範物件通過文件核對，屋主才能直接建立案件。
 * 再建一筆兩位屋主共有的物件（第二位屋主沒有自己的單獨物件）。
 * 最後讓兩家業者的業別通過核對，並讓兩位專任管理人員的證書與任職通過核對（MIL-256），業者才能接受申請與建案。
 * 前台另有兩筆示範刊登，第一筆收到一則示範詢問（#767）。
 * 種子不建案件、合約與申請，使用者自己在畫面上走。
 */
export async function runDemoSeed(emails: DemoSeedEmails, deps: DemoSeedDeps): Promise<DemoSeedStep[]> {
  // 只有平台營運者的帳號帶營運者名單，其他帳號不得因為環境變數取得平台營運者資格
  const operatorList = [deps.env?.[PLATFORM_OPERATOR_EMAILS_ENV], emails.operator].filter(Boolean).join(',');
  const operatorCtx: Context = { now: deps.now, env: { [PLATFORM_OPERATOR_EMAILS_ENV]: operatorList } };
  const plainCtx: Context = { now: deps.now, env: {} };
  const steps: DemoSeedStep[] = [];

  const owner = await ensureOrgAccount('owner', emails.owner, plainCtx, steps);
  await ensureProperty(owner.account, owner.orgId, DEMO_PROPERTY, '屋主的示範物件', steps);
  const owner2 = await ensureOrgAccount('owner2', emails.owner2, plainCtx, steps);
  const manager = await ensureOrgAccount('manager', emails.manager, plainCtx, steps);
  const masterLessor = await ensureOrgAccount('masterLessor', emails.masterLessor, plainCtx, steps);

  const tenantExisted = await partyExists(emails.tenant);
  await ensureAccount(emails.tenant, plainCtx);
  steps.push({ step: '承租人的帳號', result: tenantExisted ? 'exists' : 'created' });

  const operatorExisted = await partyExists(emails.operator);
  const operator = await ensureOperatorAccount(emails.operator, operatorCtx);
  steps.push({ step: '平台營運者的帳號', result: operatorExisted ? 'exists' : 'created' });

  // 營運者帳號建好後，示範物件才能走完核對流程
  await ensureOwnershipVerified(owner, operator.userId, deps, steps, {
    property: DEMO_PROPERTY,
    claimedOwner: DEMO_TRANSCRIPT.form.claimedOwner,
    holderMasked: DEMO_TRANSCRIPT.holderMasked,
    roster: null,
    stepName: '示範物件通過文件核對',
  });

  // 共有物件：第一位屋主的判定完成（規則 1，物件成立）之後，第二位屋主才登錄並送謄本（規則 2，加入為共有人）。
  // 順序倒過來或兩邊同時送，第二位的判定可能走到待處理（規則 4）。
  await ensureProperty(owner.account, owner.orgId, DEMO_CO_PROPERTY, '屋主的共有物件', steps);
  await ensureOwnershipVerified(owner, operator.userId, deps, steps, {
    property: DEMO_CO_PROPERTY,
    claimedOwner: DEMO_TRANSCRIPT.form.claimedOwner,
    holderMasked: DEMO_CO_HOLDERS[0],
    roster: demoCoRoster(1),
    stepName: '屋主的共有物件通過文件核對',
  });
  await ensureProperty(owner2.account, owner2.orgId, DEMO_CO_PROPERTY, '屋主（第二位）的共有物件', steps);
  await ensureOwnershipVerified(owner2, operator.userId, deps, steps, {
    property: DEMO_CO_PROPERTY,
    claimedOwner: DEMO_ORG_NAME.owner2,
    holderMasked: DEMO_CO_HOLDERS[1],
    roster: demoCoRoster(2),
    stepName: '屋主（第二位）的共有物件通過文件核對',
  });

  // 前台的示範刊登：兩個單獨所有的物件通過核對後各發布一筆刊登，第一筆收到一則示範詢問
  for (const item of DEMO_LISTED) {
    await ensureProperty(owner.account, owner.orgId, item.property, `屋主的${item.property.name}`, steps);
    await ensureOwnershipVerified(owner, operator.userId, deps, steps, {
      property: item.property,
      claimedOwner: DEMO_TRANSCRIPT.form.claimedOwner,
      holderMasked: DEMO_TRANSCRIPT.holderMasked,
      roster: null,
      stepName: `${item.property.name}通過文件核對`,
    });
    await ensurePublishedListing(owner, item, steps);
  }
  await ensureDemoInquiry(owner, emails.tenant, steps);

  // 業者：業別通過核對，專任管理人員加入組織後證書與任職通過核對。兩家各用不同的人與證號（專任只在一家任職）
  const runs = operatorRunsOf(operator.userId);
  await ensureLicenseVerified(manager, 'management', DEMO_MANAGER_TAX_ID, runs, deps, steps, '代管業者的業別通過核對');
  await ensureLicenseVerified(masterLessor, 'master_lease', DEMO_MASTER_LESSOR_TAX_ID, runs, deps, steps, '包租業者的業別通過核對');
  const managerAgent = await ensureStaffMember(manager, emails.managerAgent, plainCtx, DEMO_SEED_ROLE_LABEL.managerAgent, steps);
  await ensurePractitionerVerified(manager, managerAgent, DEMO_CERTIFICATE.serial.managerAgent, runs, deps, steps, '代管業者的專任管理人員通過核對');
  const masterLessorAgent = await ensureStaffMember(masterLessor, emails.masterLessorAgent, plainCtx, DEMO_SEED_ROLE_LABEL.masterLessorAgent, steps);
  await ensurePractitionerVerified(masterLessor, masterLessorAgent, DEMO_CERTIFICATE.serial.masterLessorAgent, runs, deps, steps, '包租業者的專任管理人員通過核對');
  return steps;
}

/** 沒有刊登時建立並發布。已有刊登就不動（不論狀態），只替還沒有位置的示範刊登補上位置。 */
async function ensurePublishedListing(
  owner: { account: Account; orgId: string },
  item: (typeof DEMO_LISTED)[number],
  steps: DemoSeedStep[],
): Promise<void> {
  const parsed = parseListingInput(item.listing);
  if (!parsed.ok) throw new Error(`${item.listing.title}的內容不合格：${parsed.error}`);
  const done = await withTx({ kind: 'org', orgId: owner.orgId, partyId: owner.account.partyId }, async (tx) => {
    const { rows } = await tx.query<{ id: string }>('SELECT id FROM org.properties WHERE name = $1', [item.property.name]);
    const property = rows[0] ? await getProperty(tx, rows[0].id) : null;
    if (!property) throw new Error(`找不到${item.property.name}`);
    const existing = await getLatestListingForProperty(tx, property.id);
    if (existing) {
      // 舊版種子建的示範刊登沒有位置（#820）。標題與行政區都還是示範值時才補，使用者改過的不動
      const untouched = existing.title === item.listing.title && item.property.address.includes(existing.district);
      if (existing.marked_lat !== null || !untouched) return 'exists';
      await updateListing(tx, existing, property, { ...existing, location: parsed.value.location });
      return 'located';
    }
    const listingId = await createListing(tx, owner.orgId, property, parsed.value);
    if (!(await publishListing(tx, listingId, { sourceCaseId: null, listerLabel: null, brokerEmploymentId: null }))) throw new Error(`${item.listing.title}發布失敗：這個租賃單位已有刊登中的刊登`);
    return 'created';
  });
  steps.push({ step: `示範刊登：${item.listing.title}`, result: done === 'created' ? 'created' : 'exists' });
  if (done === 'located') steps.push({ step: `示範刊登補上位置：${item.listing.title}`, result: 'created' });
}

/**
 * 第一筆示範刊登收到一則示範詢問。走前台用的定義者函式，但不寫通知（種子不寄信）。
 * 已有詢問就不動；刊登不是刊登中時（使用者已擬約送簽而下架）也不補。
 */
async function ensureDemoInquiry(owner: { account: Account; orgId: string }, tenantEmail: string, steps: DemoSeedStep[]): Promise<void> {
  const title = DEMO_LISTED[0].listing.title;
  const listing = await withTx({ kind: 'org', orgId: owner.orgId, partyId: owner.account.partyId }, async (tx) => {
    const { rows } = await tx.query<{ id: string; status: string; inquiries: number }>(
      `SELECT l.id, l.status, (SELECT count(*)::int FROM org.listing_inquiries i WHERE i.listing_id = l.id) AS inquiries
         FROM org.listings l WHERE l.title = $1 ORDER BY l.id DESC LIMIT 1`,
      [title],
    );
    return rows[0] ?? null;
  });
  if (!listing || listing.inquiries > 0 || listing.status !== 'published') {
    steps.push({ step: '示範詢問', result: 'exists' });
    return;
  }
  await withTx({ kind: 'control' }, (tx) =>
    tx.query('SELECT * FROM org.submit_listing_inquiry($1, $2, $3, $4, $5, $6, $7, $8)', [
      newUlid(), listing.id, DEMO_INQUIRY.name, DEMO_INQUIRY.phone, tenantEmail, DEMO_INQUIRY.viewing_note, DEMO_INQUIRY.message, INQUIRY_NOTICE_VERSION,
    ]),
  );
  steps.push({ step: '示範詢問', result: 'created' });
}
