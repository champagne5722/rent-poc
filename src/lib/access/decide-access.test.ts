import { describe, expect, it } from 'vitest';
import {
  CASE_RULE_VARIANTS,
  LEASE_CASE_STATES,
  MANAGEMENT_CASE_STATES,
  type BusinessType,
  type CaseKind,
  type CaseMemberRelation,
  type CaseRuleVariant,
  type CaseState,
  type LeaseCaseState,
  type ManagementCaseState,
} from '../cases';
import {
  ACTIONS,
  ACTION_IDS,
  actionForUncasedObject,
  decideAccess,
  MANDATE_FREEZE_EXEMPT_ACTIONS,
  requiresValidMandate,
  type AccessDecision,
  type AccessFacts,
  type ActionId,
  type OnBehalfFacts,
  type OrgRole,
} from './index';

// 預期值來自 PRD P0-09 權限表、ADR-0016 決議 7、ADR-0023 決議 5 到 7 的人工對照，
// 不從 ACTIONS 推導，避免測試與實作同步出錯。

const FULL_MANDATE: OnBehalfFacts = {
  mandateCaseActive: true,
  rentalUnitInMandate: true,
  mandateScopes: ['rent_collection', 'deposit_management', 'repair', 'inspection'],
  practiceEntityVerified: true,
  hasSignableManager: true,
};

interface Persona {
  id: string;
  kind: CaseKind;
  make: (state: CaseState) => AccessFacts;
}

interface PersonaOpts {
  role: OrgRole | null;
  host: boolean;
  relations: CaseMemberRelation[];
}

/** 租賃資料列的案件種類與業務類型。包租案件與轉租案件沒有業務類型（資料上是 NULL，MIL-203）。 */
interface LeaseSpec {
  caseKind: 'lease' | 'master_lease' | 'sublease';
  businessType: BusinessType | null;
}

const SELF: LeaseSpec = { caseKind: 'lease', businessType: 'self_managed' };
const MANAGED: LeaseSpec = { caseKind: 'lease', businessType: 'managed' };
const SUBLEASE: LeaseSpec = { caseKind: 'sublease', businessType: null };
/**
 * 包租案件：主辦組織的人員沿用自管的規則（待法務確認），預期與 self 相同。
 * 出租人是屋主，由申請帶入（MIL-211），不是主辦組織的人員，所以 `mlease.lessor` 的預期與 `managed.owner` 相同。
 */
const MASTER_LEASE: LeaseSpec = { caseKind: 'master_lease', businessType: null };

function leasePersona(id: string, spec: LeaseSpec, opts: PersonaOpts): Persona {
  return {
    id,
    kind: 'lease',
    make: (state) => ({
      orgRole: opts.role,
      caseFacts: {
        kind: 'lease',
        state: state as LeaseCaseState,
        caseKind: spec.caseKind,
        businessType: spec.businessType,
        isHandlerOrgMember: opts.host,
        relations: opts.relations,
        onBehalf: spec.caseKind === 'lease' && spec.businessType === 'managed' ? FULL_MANDATE : null,
      },
    }),
  };
}

function mgmtPersona(id: string, opts: PersonaOpts): Persona {
  return {
    id,
    kind: 'management',
    make: (state) => ({
      orgRole: opts.role,
      caseFacts: {
        kind: 'management',
        state: state as ManagementCaseState,
        isHandlerOrgMember: opts.host,
        relations: opts.relations,
      },
    }),
  };
}

const VARIANTS: ReadonlyArray<readonly [string, LeaseSpec]> = [
  ['self', SELF],
  ['managed', MANAGED],
  ['sublease', SUBLEASE],
  ['mlease', MASTER_LEASE],
];

const PERSONAS: Persona[] = [
  ...VARIANTS.flatMap(([prefix, bt]) => [
    leasePersona(`${prefix}.host_admin`, bt, { role: 'admin', host: true, relations: [] }),
    leasePersona(`${prefix}.host_staff`, bt, { role: 'staff', host: true, relations: [] }),
    leasePersona(`${prefix}.host_viewer`, bt, { role: 'viewer', host: true, relations: [] }),
    leasePersona(`${prefix}.lessee`, bt, { role: null, host: false, relations: ['lessee'] }),
    leasePersona(`${prefix}.practitioner`, bt, { role: 'staff', host: false, relations: ['practitioner'] }),
    leasePersona(`${prefix}.broker`, bt, { role: 'staff', host: false, relations: ['broker'] }),
    leasePersona(`${prefix}.stranger`, bt, { role: 'admin', host: false, relations: [] }),
  ]),
  // 出租人關係：租賃自管是出租人、租賃代管是屋主、轉租是包租業者
  leasePersona('self.lessor', SELF, { role: 'admin', host: false, relations: ['lessor'] }),
  leasePersona('self.co_lessee', SELF, { role: null, host: false, relations: ['co_lessee'] }),
  leasePersona('managed.owner', MANAGED, { role: 'staff', host: false, relations: ['lessor'] }),
  leasePersona('managed.owner_viewer', MANAGED, { role: 'viewer', host: false, relations: ['lessor'] }),
  leasePersona('sublease.lessor', SUBLEASE, { role: 'admin', host: false, relations: ['lessor'] }),
  leasePersona('sublease.owner', SUBLEASE, { role: 'staff', host: false, relations: ['owner'] }),
  leasePersona('mlease.lessor', MASTER_LEASE, { role: 'admin', host: false, relations: ['lessor'] }),
  leasePersona('mlease.lessor_viewer', MASTER_LEASE, { role: 'viewer', host: false, relations: ['lessor'] }),
  leasePersona('mlease.co_lessee', MASTER_LEASE, { role: null, host: false, relations: ['co_lessee'] }),
  mgmtPersona('mgmt.host_admin', { role: 'admin', host: true, relations: [] }),
  mgmtPersona('mgmt.host_staff', { role: 'staff', host: true, relations: [] }),
  mgmtPersona('mgmt.host_viewer', { role: 'viewer', host: true, relations: [] }),
  mgmtPersona('mgmt.mandator', { role: 'staff', host: false, relations: ['mandator'] }),
  mgmtPersona('mgmt.mandatary', { role: 'staff', host: false, relations: ['mandatary'] }),
  mgmtPersona('mgmt.stranger', { role: 'admin', host: false, relations: [] }),
];

const hostWriters = (...prefixes: string[]) => prefixes.flatMap((p) => [`${p}.host_admin`, `${p}.host_staff`]);
const hostReaders = (...prefixes: string[]) =>
  prefixes.flatMap((p) => [`${p}.host_admin`, `${p}.host_staff`, `${p}.host_viewer`]);

const ALL_LEASE_STATES: CaseState[] = [...LEASE_CASE_STATES];
const ALL_MGMT_STATES: CaseState[] = [...MANAGEMENT_CASE_STATES];
const OPERATING: CaseState[] = ['active', 'move_out', 'settling'];
const OPEN_LEASE: CaseState[] = ['draft', 'signing', 'active', 'move_out', 'settling'];

/** 包租案件的 persona 對應到預期相同的 persona。沒列的 mlease.X 對應 self.X。 */
const MLEASE_ANALOGUE: Record<string, string> = {
  'mlease.lessor': 'managed.owner',
  'mlease.lessor_viewer': 'managed.owner_viewer',
};

/** 屋主關係只給代管租賃案件的動作。包租案件的出租人是屋主，沿用代管租賃的規則，但這個動作例外。case.release 包租案件也給屋主（MIL-257）。 */
const MANAGED_LEASE_ONLY_OWNER_ACTIONS = ['case.close'];

const NOT_STRANGER = PERSONAS.map((p) => p.id).filter((id) => !id.endsWith('.stranger'));

interface Expectation {
  /** 允許該動作的 persona。 */
  personas: string[];
  states: { lease: CaseState[]; management: CaseState[] };
}

const CONTRACT_OPERATORS = [...hostWriters('self', 'managed', 'sublease', 'mgmt'), 'self.lessor', 'sublease.lessor'];

const CASE_EXPECTATIONS: Record<string, Expectation> = {
  // 讀租期與狀態：所有成員，含轉租案件的所有權人
  'case.read_summary': {
    personas: NOT_STRANGER,
    states: { lease: ALL_LEASE_STATES, management: ALL_MGMT_STATES },
  },
  // 讀合約：除了轉租案件的所有權人
  'contract.read': {
    personas: NOT_STRANGER.filter((id) => id !== 'sublease.owner'),
    states: { lease: ALL_LEASE_STATES, management: ALL_MGMT_STATES },
  },
  // 下載已簽合約（MIL-121）：與讀合約相同，結案後仍可
  'contract.download_signed': {
    personas: NOT_STRANGER.filter((id) => id !== 'sublease.owner'),
    states: { lease: ALL_LEASE_STATES, management: ALL_MGMT_STATES },
  },
  // 讀帳務：不含經紀業者、簽章人員、所有權人
  'ledger.read': {
    personas: [
      ...hostReaders('self', 'managed', 'sublease'),
      'self.lessor',
      'managed.owner',
      'managed.owner_viewer',
      'sublease.lessor',
      'self.lessee',
      'self.co_lessee',
      'managed.lessee',
      'sublease.lessee',
    ],
    states: { lease: ALL_LEASE_STATES, management: [] },
  },
  // 屋主報表：自己的、自己產出的。轉租案件的包租業者否，所有權人也否（MIL-211 資料段二甲）
  'report.read_owner': {
    personas: [...hostReaders('self', 'managed'), 'self.lessor', 'managed.owner', 'managed.owner_viewer'],
    states: { lease: ALL_LEASE_STATES, management: [] },
  },
  // 擬約與送簽：代管案件的屋主否，承租人否
  'contract.draft_send': {
    personas: CONTRACT_OPERATORS,
    states: { lease: ['draft', 'signing'], management: ['draft', 'signing'] },
  },
  'ledger.record_payment': {
    personas: [...hostWriters('self', 'managed', 'sublease'), 'self.lessor', 'sublease.lessor'],
    states: { lease: OPERATING, management: [] },
  },
  'ledger.record_deposit': {
    personas: [...hostWriters('self', 'managed', 'sublease'), 'self.lessor', 'sublease.lessor'],
    states: { lease: OPERATING, management: [] },
  },
  // 提前終止後取消應收期別（R14，#1037）：與登錄入帳同一批人。取消不能復原，「只在結算中」由資料函式檢查，動作表只擋終態
  // 屋主（代管租賃與包租的 lessor，#1784）：業者不能取消時由屋主取消。條件在資料函式（case-ledger/cancel-authority.ts）判定，不在這張表
  'ledger.cancel_periods': {
    personas: [...hostWriters('self', 'managed', 'sublease'), 'self.lessor', 'managed.owner', 'sublease.lessor'],
    states: { lease: OPERATING, management: [] },
  },
  // 代使用代辦帳號、不能登入的屋主取消應收期別（#1784）：只有代管租賃的管理員。
  // 「現在輪到屋主取消、而出租人全部不能登入」在案件的組織內判定（case-ledger/cancel-authority.ts），不在這張表
  'ledger.cancel_periods_for_owner': {
    personas: ['managed.host_admin'],
    states: { lease: ['move_out', 'settling'], management: [] },
  },
  // 案件的帳務設定（MIL-123）：匯款識別與預設收款帳戶。不是代操作，所以代管案件不查委託範圍
  'ledger.configure_case': {
    personas: [...hostWriters('self', 'managed', 'sublease'), 'self.lessor', 'sublease.lessor'],
    states: { lease: OPEN_LEASE, management: [] },
  },
  // 讀案件的帳務設定：主辦組織全部角色加出租人與屋主，不含承租人與所有權人
  'ledger.read_case_setup': {
    personas: [...hostReaders('self', 'managed', 'sublease'), 'self.lessor', 'managed.owner', 'managed.owner_viewer', 'sublease.lessor'],
    states: { lease: ALL_LEASE_STATES, management: [] },
  },
  // 修改社宅代管旗標：租賃代管與轉租案件的主辦組織寫入角色。屋主與出租人本人否，租賃自管與包租案件否
  'case.set_social_housing': {
    personas: hostWriters('managed', 'sublease'),
    states: { lease: OPEN_LEASE, management: [] },
  },
  'ledger.send_overdue_reminder': {
    personas: [...hostWriters('self', 'managed', 'sublease'), 'self.lessor', 'sublease.lessor'],
    states: { lease: OPERATING, management: [] },
  },
  // 修繕：代管案件的屋主是，承租人限報修
  'repair.manage': {
    personas: [...hostWriters('self', 'managed', 'sublease'), 'self.lessor', 'managed.owner', 'sublease.lessor'],
    states: { lease: OPERATING, management: [] },
  },
  'repair.report': {
    personas: ['self.lessee', 'self.co_lessee', 'managed.lessee', 'sublease.lessee'],
    states: { lease: OPERATING, management: [] },
  },
  // 讀修繕紀錄（MIL-133）：與讀點交紀錄同一批人。轉租案件的所有權人讀不到，結案後仍可讀
  'repair.read': {
    personas: [
      ...hostReaders('self', 'managed', 'sublease'),
      'self.lessor',
      'managed.owner',
      'managed.owner_viewer',
      'sublease.lessor',
      'self.lessee',
      'self.co_lessee',
      'managed.lessee',
      'sublease.lessee',
    ],
    states: { lease: ALL_LEASE_STATES, management: [] },
  },
  // 記「已轉知屋主」（MIL-133 決定 7）：只有代管案件的主辦組織寫入角色。屋主、承租人、自管與轉租的主辦組織都否
  'repair.forward': {
    personas: hostWriters('managed'),
    states: { lease: OPERATING, management: [] },
  },
  // 確認點交：出租人、屋主、業者、承租人皆是，所有權人否
  'inspection.confirm': {
    personas: [
      ...hostWriters('self', 'managed', 'sublease'),
      'self.lessor',
      'managed.owner',
      'sublease.lessor',
      'self.lessee',
      'self.co_lessee',
      'managed.lessee',
      'sublease.lessee',
    ],
    states: { lease: ['active', 'move_out'], management: [] },
  },
  // 承租人新增補充紀錄（MIL-141）：只有承租人與共同承租人，結算中也允許，結案後否。主辦組織、出租人、屋主都否
  'inspection.supplement': {
    personas: ['self.lessee', 'self.co_lessee', 'managed.lessee', 'sublease.lessee'],
    states: { lease: OPERATING, management: [] },
  },
  // 讀點交紀錄（MIL-135）：與讀帳務同一批人，不含所有權人與經紀業者、簽章人員
  'inspection.read': {
    personas: [
      ...hostReaders('self', 'managed', 'sublease'),
      'self.lessor',
      'managed.owner',
      'managed.owner_viewer',
      'sublease.lessor',
      'self.lessee',
      'self.co_lessee',
      'managed.lessee',
      'sublease.lessee',
    ],
    states: { lease: ALL_LEASE_STATES, management: [] },
  },
  // 建立與送出點交紀錄（MIL-135，F1）：出租方與代管業者。承租人否，所有權人否
  'inspection.record': {
    personas: [...hostWriters('self', 'managed', 'sublease'), 'self.lessor', 'managed.owner', 'sublease.lessor'],
    states: { lease: ['active', 'move_out'], management: [] },
  },
  // 讀點交證明（MIL-138 段二）：與讀點交紀錄同一批人
  'inspection_certificate.read': {
    personas: [
      ...hostReaders('self', 'managed', 'sublease'),
      'self.lessor',
      'managed.owner',
      'managed.owner_viewer',
      'sublease.lessor',
      'self.lessee',
      'self.co_lessee',
      'managed.lessee',
      'sublease.lessee',
    ],
    states: { lease: ALL_LEASE_STATES, management: [] },
  },
  // 產出、送簽、作廢與撤回點交證明（MIL-138 段二）：與建立點交紀錄同一批人。承租人否，所有權人否
  'inspection_certificate.issue': {
    personas: [...hostWriters('self', 'managed', 'sublease'), 'self.lessor', 'managed.owner', 'sublease.lessor'],
    states: { lease: ['active', 'move_out'], management: [] },
  },
  // 記錄點交證明在系統外完成（MIL-254）：只有主辦組織的 admin、staff，只在退租中。出租人、承租人與所有權人否
  'inspection_certificate.record_external': {
    personas: hostWriters('self', 'managed', 'sublease'),
    states: { lease: ['move_out'], management: [] },
  },
  // 讀系統外完成的紀錄與掃描檔（MIL-254）：只有主辦組織的成員，含 viewer。結案後仍可讀
  'inspection_certificate.read_external': {
    personas: hostReaders('self', 'managed', 'sublease'),
    states: { lease: ALL_LEASE_STATES, management: [] },
  },
  // 記催告與標記視為完成（MIL-136）：與建立點交紀錄同一批人，只在 move_out。承租人否，所有權人否
  'inspection.demand_notice': {
    personas: [...hostWriters('self', 'managed', 'sublease'), 'self.lessor', 'managed.owner', 'sublease.lessor'],
    states: { lease: ['move_out'], management: [] },
  },
  'inspection.deem_complete': {
    personas: [...hostWriters('self', 'managed', 'sublease'), 'self.lessor', 'managed.owner', 'sublease.lessor'],
    states: { lease: ['move_out'], management: [] },
  },
  // 取消退租（MIL-136）：與發起退租同一批人，只在 move_out
  'move_out.cancel': {
    personas: [...hostWriters('self', 'managed', 'sublease'), 'self.lessor', 'managed.owner', 'sublease.lessor'],
    states: { lease: ['move_out'], management: [] },
  },
  // 發起退租：承租人無此權限（ADR-0016 決議 7）
  'move_out.start': {
    personas: [...hostWriters('self', 'managed', 'sublease'), 'self.lessor', 'managed.owner', 'sublease.lessor'],
    states: { lease: ['active'], management: [] },
  },
  // 送出、上傳紙本同意、登記不同意與收回起租前解除（#1561）：只有自管租賃的主辦組織。承租人不能自己同意
  'before_start_cancellation.manage': {
    personas: hostWriters('self'),
    states: { lease: ['active'], management: [] },
  },
  // 讀起租前解除與雙方簽名的掃描檔（#1561）
  'before_start_cancellation.read': {
    personas: hostReaders('self'),
    states: { lease: ALL_LEASE_STATES, management: [] },
  },
  // 對押金扣抵標示異議：只有承租人
  'deposit.dispute': {
    personas: ['self.lessee', 'self.co_lessee', 'managed.lessee', 'sublease.lessee'],
    states: { lease: ['move_out', 'settling'], management: [] },
  },
  // 委託人自己填戶籍地址、通訊地址與聯絡電話（MIL-212 資料段二）：只有委託人，只在案件是草稿時。受託的業者與其他關係都不能
  'management.fill_mandator_contact': {
    personas: ['mgmt.mandator'],
    states: { lease: [], management: ['draft'] },
  },
  'management.read_mandator_contact': {
    personas: ['mgmt.mandator'],
    states: { lease: [], management: ALL_MGMT_STATES },
  },
  // 終止委託管理（MIL-245）：受託人的管理員與委託人，只在生效中。受託人的 staff、viewer 與其他關係都不能，租賃案件沒有這個動作
  // 仲介成交的租約（#855）：經紀業者的 admin、staff，委託案件生效中
  'mandate.broker_lease': {
    personas: hostWriters('mgmt'),
    states: { lease: [], management: ['active'] },
  },
  'mandate.terminate': {
    personas: ['mgmt.host_admin', 'mgmt.mandator'],
    states: { lease: [], management: ['active'] },
  },
  // 合約生命週期動作（MIL-108）：與擬約送簽同一批人，只差允許的案件狀態。
  // 撤回與拒簽後案件回 draft（cases README），所以複製為新草稿在 draft。
  // 案件還是草稿時也能撤回：簽署中的不是案件目前的那一份，撤回之後才能放棄案件（#1664）。合約自己必須在簽署中，由簽署模組檢查。
  'contract.void': {
    personas: CONTRACT_OPERATORS,
    states: { lease: ['draft', 'signing'], management: ['draft', 'signing'] },
  },
  'contract.copy': {
    personas: CONTRACT_OPERATORS,
    states: { lease: ['draft', 'signing'], management: ['draft', 'signing'] },
  },
  // 紙本簽署業者端（MIL-249）：只有主辦組織的 admin 與 staff。沒有案件關係，所以自管租賃與轉租的出租人
  // （CONTRACT_OPERATORS 多出來的 self.lessor 與 sublease.lessor）、屋主、承租人與其他成員都不能，viewer 讀狀態也不行
  'contract.paper_status': {
    personas: hostWriters('self', 'managed', 'sublease', 'mgmt'),
    states: { lease: ALL_LEASE_STATES, management: ALL_MGMT_STATES },
  },
  'contract.paper_upload': {
    personas: hostWriters('self', 'managed', 'sublease', 'mgmt'),
    states: { lease: ['signing'], management: ['signing'] },
  },
  'contract.paper_link': {
    personas: hostWriters('self', 'managed', 'sublease', 'mgmt'),
    states: { lease: ['signing'], management: ['signing'] },
  },
  'contract.resend': {
    personas: CONTRACT_OPERATORS,
    states: { lease: ['signing'], management: ['signing'] },
  },
  'contract.sign_link': {
    personas: CONTRACT_OPERATORS,
    states: { lease: ['signing'], management: ['signing'] },
  },
  'contract.refetch_files': {
    personas: CONTRACT_OPERATORS,
    states: { lease: ['signing', 'active'], management: ['signing', 'active'] },
  },
  'contract.simulate_signing': {
    personas: CONTRACT_OPERATORS,
    states: { lease: ['signing'], management: ['signing'] },
  },
  // 成員管理（案件層）：主辦組織 admin、staff（ADR-0023 決議 5）
  'case_member.manage': {
    personas: hostWriters('self', 'managed', 'sublease', 'mgmt'),
    states: { lease: OPEN_LEASE, management: ['draft', 'signing', 'active'] },
  },
  // 記錄系統外結算並結案（MIL-243）：與發起退租同一批主辦組織的人員，只在結算中。承租人與所有權人否。
  // 代管租賃案件的屋主（lessor）加入（MIL-246）：「委託已無效」的條件在資料函式內判定，不在這張表。其他變體的出租人否
  'case.close': {
    personas: [...hostWriters('self', 'managed', 'sublease'), 'managed.owner'],
    states: { lease: ['settling'], management: [] },
  },
  // 結束此案件（MIL-246）：代管租賃案件。主辦組織只有 admin，屋主（lessor）也能。staff、viewer、承租人與其他變體否。
  // 包租案件（MIL-257）的屋主也能（mlease.lessor 對應 managed.owner），主辦組織的人員不能。states 多了結算中，給包租案件用。
  // 「委託已無效」與包租案件的條件（租期已過、沒有進行中的轉租）在資料函式內判定，不在這張表
  'case.release': {
    personas: ['managed.host_admin', 'managed.owner'],
    states: { lease: ['active', 'move_out', 'settling'], management: [] },
  },
  // 放棄案件（MIL-253、#855）：五種案件變體的主辦組織 admin、staff，在草稿與簽署中。沒有案件關係：屋主、承租人、出租人與所有權人都否
  'case.abandon': {
    personas: hostWriters('self', 'managed', 'sublease', 'mgmt'),
    states: { lease: ['draft', 'signing'], management: ['draft', 'signing'] },
  },
  // 讀系統外結算紀錄（MIL-243）：只有主辦組織的成員，含 viewer。屋主、承租人與所有權人否
  'case.read_settlement': {
    personas: hostReaders('self', 'managed', 'sublease'),
    states: { lease: ALL_LEASE_STATES, management: [] },
  },
  // 附件二交給次承租人（#1053）：只有轉租案件的主辦組織。次承租人用免登入連結，不經這兩個動作
  'sublease_consent_delivery.read': {
    personas: hostReaders('sublease'),
    states: { lease: ALL_LEASE_STATES, management: [] },
  },
  'sublease_consent_delivery.send': {
    personas: hostWriters('sublease'),
    states: { lease: ['signing', ...OPERATING], management: [] },
  },
  // 轉租簽約後通知屋主（MIL-211 資料段二甲）：只有轉租案件的主辦組織。屋主、承租人與其他成員一律否
  'sublease_owner_notice.read': {
    personas: hostReaders('sublease'),
    states: { lease: ALL_LEASE_STATES, management: [] },
  },
  'sublease_owner_notice.send': {
    personas: hostWriters('sublease'),
    states: { lease: OPERATING, management: [] },
  },
  // 記錄系統外的書面通知（MIL-259）：主辦組織的 admin 與 staff。屋主、承租人與其他成員一律否
  'sublease_owner_notice.record': {
    personas: hostWriters('sublease'),
    states: { lease: OPERATING, management: [] },
  },
};

const ORG_EXPECTATIONS: Record<string, { roles: OrgRole[] }> = {
  'org_member.manage': { roles: ['admin'] },
  'audit.export': { roles: ['admin'] },
  // 組織成員列表：所有角色（待處理邀請的過濾由載入資料的人負責）
  'org_member.read': { roles: ['admin', 'staff', 'viewer'] },
  // 物件在組織層，沒有案件：讀取所有角色，寫入 viewer 被拒（MIL-108 剩餘範圍）
  'property.read': { roles: ['admin', 'staff', 'viewer'] },
  'property.manage': { roles: ['admin', 'staff'] },
  // 動產的類別與種類（#508）：新增種類 admin 與 staff，新增類別與停用只有 admin，viewer 全部被拒
  'movable.kind.add': { roles: ['admin', 'staff'] },
  'movable.category.add': { roles: ['admin'] },
  'movable.category.disable': { roles: ['admin'] },
  'movable.kind.disable': { roles: ['admin'] },
  // 動產（#509）：讀取所有角色，登記與修改 admin 與 staff，viewer 被拒
  'movable.read': { roles: ['admin', 'staff', 'viewer'] },
  'movable.register': { roles: ['admin', 'staff'] },
  'movable.update': { roles: ['admin', 'staff'] },
  'movable.retire': { roles: ['admin', 'staff'] },
  'movable.holding.update': { roles: ['admin', 'staff'] },
  // 所有權人（#855 丙段）：讀取所有角色，建立只有 admin
  'titleholder.read': { roles: ['admin', 'staff', 'viewer'] },
  'titleholder.create': { roles: ['admin'] },
  // 動產照片（#513）：上傳與移除 admin 與 staff，viewer 被拒
  'movable.photo.add': { roles: ['admin', 'staff'] },
  'movable.photo.remove': { roles: ['admin', 'staff'] },
  // 登錄申請（MIL-221）：與物件相同，讀取所有角色，收回 viewer 被拒
  'registration.read': { roles: ['admin', 'staff', 'viewer'] },
  'registration.withdraw': { roles: ['admin', 'staff'] },
  // 共有人同意書（MIL-227）：含其他共有人的姓名與簽名，讀取與寫入都限 admin 與 staff
  'co_owner_consent.read': { roles: ['admin', 'staff'] },
  'co_owner_consent.read_file': { roles: ['admin', 'staff'] },
  'co_owner_consent.consent_notice': { roles: ['admin', 'staff'] },
  'co_owner_consent.template': { roles: ['admin', 'staff'] },
  'co_owner_consent.upload': { roles: ['admin', 'staff'] },
  'co_owner_consent.withdraw': { roles: ['admin', 'staff'] },
  // 案件清單（MIL-115）：所有角色可讀
  'case.list': { roles: ['admin', 'staff', 'viewer'] },
  // 經手過的案件的紀錄（#1593）：所有角色可讀
  'case.read_handed_over': { roles: ['admin', 'staff', 'viewer'] },
  // 還沒歸屬案件的合約（MIL-115 遷移前）：依組織角色
  'uncased_contract.read': { roles: ['admin', 'staff', 'viewer'] },
  'uncased_contract.write': { roles: ['admin', 'staff'] },
  // 執業主體端（MIL-109）：看進度與批次查詢所有角色，送件與補件 viewer 被拒
  'practice_registry.read': { roles: ['admin', 'staff', 'viewer'] },
  'practice_registry.submit': { roles: ['admin', 'staff'] },
  'practice_entity.lookup': { roles: ['admin', 'staff', 'viewer'] },
  'practitioner.read': { roles: ['admin', 'staff', 'viewer'] },
  // 申請（MIL-206）：雙方讀自己的申請所有角色。產生連結、代傳謄本、讀原檔、綁定、確認代填資料、送出、收回 viewer 被拒
  'request.read': { roles: ['admin', 'staff', 'viewer'] },
  'request.create': { roles: ['admin', 'staff'] },
  'request.reissue_link': { roles: ['admin', 'staff'] },
  'request.attach_file': { roles: ['admin', 'staff'] },
  'request.read_file': { roles: ['admin', 'staff'] },
  'request.claim': { roles: ['admin', 'staff'] },
  'request.confirm_draft': { roles: ['admin', 'staff'] },
  'request.submit': { roles: ['admin', 'staff'] },
  'request.withdraw': { roles: ['admin', 'staff'] },
  'request.accept': { roles: ['admin'] },
  'request.decline': { roles: ['admin'] },
  'request.manager_candidates': { roles: ['admin'] },
  'request.end': { roles: ['admin', 'staff'] },
  'request.end_as_practice': { roles: ['admin'] },
  // 代辦申請（MIL-258）：建立與管理確認連結 viewer 被拒，讀進度所有角色
  'proxy_request.create': { roles: ['admin', 'staff'] },
  'proxy_request.link': { roles: ['admin', 'staff'] },
  'proxy_request.read': { roles: ['admin', 'staff', 'viewer'] },
  // 執業人員證書與任職（MIL-111）：看所有角色，登錄與結束任職 viewer 被拒
  'practitioner.register': { roles: ['admin', 'staff'] },
  'employment.end': { roles: ['admin', 'staff'] },
  // 收款帳戶（MIL-118）：看所有角色，登錄與停用 viewer 被拒
  'payment_account.read': { roles: ['admin', 'staff', 'viewer'] },
  'payment_account.manage': { roles: ['admin', 'staff'] },
  // 站內通知（MIL-120）：看與標已讀所有角色（只改自己的已讀狀態），demo 送測試通知 viewer 被拒
  'notification.read': { roles: ['admin', 'staff', 'viewer'] },
  'notification.mark_read': { roles: ['admin', 'staff', 'viewer'] },
  'notification.demo_send': { roles: ['admin', 'staff'] },
};

function persona(id: string): Persona {
  const found = PERSONAS.find((p) => p.id === id);
  if (!found) throw new Error(`unknown persona ${id}`);
  return found;
}

describe('decideAccess 全矩陣：案件動作乘 persona 乘案件狀態', () => {
  it('動作表涵蓋的動作與測試預期一一對應', () => {
    expect([...ACTION_IDS].sort()).toEqual(
      [...Object.keys(CASE_EXPECTATIONS), ...Object.keys(ORG_EXPECTATIONS)].sort(),
    );
  });

  const rows = Object.entries(CASE_EXPECTATIONS).flatMap(([action, exp]) =>
    PERSONAS.map((p) => [action, p.id, exp, p] as const),
  );

  it.each(rows)('%s × %s', (action, personaId, exp, p) => {
    const states = p.kind === 'lease' ? ALL_LEASE_STATES : ALL_MGMT_STATES;
    const allowedStates = p.kind === 'lease' ? exp.states.lease : exp.states.management;
    // 包租案件：主辦組織的人員與其他關係沿用自管的規則，mlease.X 的預期與 self.X 相同。
    // 出租人是屋主（不是主辦組織的人員），預期與代管案件的屋主 managed.owner 相同（MIL-211）
    // 移交只適用代管租賃案件，屋主在包租案件沒有這個動作
    const analogue = MLEASE_ANALOGUE[personaId];
    // 結算結案與結束案件的屋主關係只給代管租賃案件（MIL-246）
    const isGrantee = analogue !== undefined ? !MANAGED_LEASE_ONLY_OWNER_ACTIONS.includes(action) && exp.personas.includes(analogue) : exp.personas.includes(personaId.replace(/^mlease\./, 'self.'));
    for (const state of states) {
      const decision = decideAccess(p.make(state), action as ActionId);
      const expected = isGrantee && allowedStates.includes(state);
      expect(decision.allowed, `${action} / ${personaId} / ${state}`).toBe(expected);
    }
  });
});

describe('decideAccess 組織層動作', () => {
  const caseFacts = persona('self.host_admin').make('active').caseFacts;
  const roles: (OrgRole | null)[] = ['admin', 'staff', 'viewer', null];

  it.each(Object.entries(ORG_EXPECTATIONS).flatMap(([action, e]) => roles.map((r) => [action, e, r] as const)))(
    '%s × 角色 %s',
    (action, e, role) => {
      for (const facts of [
        { orgRole: role, caseFacts: null },
        { orgRole: role, caseFacts },
      ]) {
        const decision = decideAccess(facts, action as ActionId);
        expect(decision.allowed).toBe(role !== null && e.roles.includes(role));
      }
    },
  );

  it('沒有組織脈絡（承租人、平台營運者）回 no_org_context', () => {
    expect(decideAccess({ orgRole: null, caseFacts: null }, 'audit.export')).toEqual({
      allowed: false,
      reason: 'no_org_context',
    });
  });

  it('staff 匯出稽核紀錄回 role_not_allowed', () => {
    expect(decideAccess({ orgRole: 'staff', caseFacts: null }, 'audit.export')).toEqual({
      allowed: false,
      reason: 'role_not_allowed',
    });
  });

  it('viewer 管理成員回 viewer_read_only', () => {
    expect(decideAccess({ orgRole: 'viewer', caseFacts: null }, 'org_member.manage')).toEqual({
      allowed: false,
      reason: 'viewer_read_only',
    });
  });

  it('admin 匯出稽核紀錄允許，路徑是 org_role', () => {
    expect(decideAccess({ orgRole: 'admin', caseFacts: null }, 'audit.export')).toEqual({
      allowed: true,
      via: 'org_role',
      onBehalf: false,
    });
  });
});

describe('decideAccess 拒絕原因', () => {
  it('非成員回 not_a_member，不分案件動作', () => {
    for (const action of ACTION_IDS.filter((a) => !(a in ORG_EXPECTATIONS))) {
      expect(decideAccess(persona('managed.stranger').make('active'), action)).toEqual({
        allowed: false,
        reason: 'not_a_member',
      });
    }
  });

  it('案件動作沒有案件事實回 no_case', () => {
    expect(decideAccess({ orgRole: 'admin', caseFacts: null }, 'contract.read')).toEqual({
      allowed: false,
      reason: 'no_case',
    });
  });

  it('是成員但關係沒有該動作回 not_granted', () => {
    expect(decideAccess(persona('self.lessee').make('draft'), 'contract.draft_send')).toEqual({
      allowed: false,
      reason: 'not_granted',
    });
    expect(decideAccess(persona('sublease.owner').make('active'), 'contract.read')).toEqual({
      allowed: false,
      reason: 'not_granted',
    });
  });

  it('viewer 寫入回 viewer_read_only，主辦組織與案件成員兩條路徑都擋', () => {
    expect(decideAccess(persona('self.host_viewer').make('draft'), 'contract.draft_send')).toEqual({
      allowed: false,
      reason: 'viewer_read_only',
    });
    expect(decideAccess(persona('managed.owner_viewer').make('active'), 'repair.manage')).toEqual({
      allowed: false,
      reason: 'viewer_read_only',
    });
  });

  it('出租人關係人能編輯合約草稿，卻不能管理案件成員：草稿的執業人員簽章區對他們只讀（#1282）', () => {
    for (const id of ['self.lessor', 'sublease.lessor']) {
      expect(decideAccess(persona(id).make('draft'), 'contract.draft_send').allowed, id).toBe(true);
      expect(decideAccess(persona(id).make('draft'), 'case_member.manage').allowed, id).toBe(false);
    }
  });

  it('viewer 讀取允許', () => {
    expect(decideAccess(persona('self.host_viewer').make('active'), 'contract.read').allowed).toBe(true);
  });

  it('終態的寫入回 case_closed_read_only，讀取仍允許', () => {
    for (const state of ['closed', 'aborted'] as const) {
      expect(decideAccess(persona('self.host_admin').make(state), 'ledger.record_payment')).toEqual({
        allowed: false,
        reason: 'case_closed_read_only',
      });
      expect(decideAccess(persona('self.lessee').make(state), 'deposit.dispute')).toEqual({
        allowed: false,
        reason: 'case_closed_read_only',
      });
      expect(decideAccess(persona('self.lessee').make(state), 'contract.read').allowed).toBe(true);
    }
    for (const state of ['terminated', 'expired', 'aborted'] as const) {
      expect(decideAccess(persona('mgmt.host_admin').make(state), 'case_member.manage')).toEqual({
        allowed: false,
        reason: 'case_closed_read_only',
      });
      expect(decideAccess(persona('mgmt.mandator').make(state), 'contract.read').allowed).toBe(true);
    }
  });

  it('非終態但不在動作的允許狀態回 state_not_allowed', () => {
    expect(decideAccess(persona('self.host_admin').make('active'), 'contract.draft_send')).toEqual({
      allowed: false,
      reason: 'state_not_allowed',
    });
  });

  it('不存在的動作回 unknown_action，原型鏈名稱也一樣', () => {
    for (const action of ['no.such_action', 'toString', '__proto__', 'constructor']) {
      expect(decideAccess(persona('self.host_admin').make('active'), action as ActionId)).toEqual({
        allowed: false,
        reason: 'unknown_action',
      });
    }
  });
});

describe('decideAccess 允許結果的路徑與代操作旗標', () => {
  it('主辦組織成員走 host_org，案件成員走 case_relation', () => {
    expect(decideAccess(persona('self.host_staff').make('active'), 'contract.read')).toEqual({
      allowed: true,
      via: 'host_org',
      onBehalf: false,
    });
    expect(decideAccess(persona('self.lessee').make('active'), 'contract.read')).toEqual({
      allowed: true,
      via: 'case_relation',
      onBehalf: false,
    });
  });

  it('代管業者的代操作動作標示 onBehalf，屋主與其他動作不標示', () => {
    expect(decideAccess(persona('managed.host_staff').make('active'), 'repair.manage')).toEqual({
      allowed: true,
      via: 'host_org',
      onBehalf: true,
    });
    expect(decideAccess(persona('managed.owner').make('active'), 'repair.manage')).toEqual({
      allowed: true,
      via: 'case_relation',
      onBehalf: false,
    });
    expect(decideAccess(persona('managed.host_staff').make('draft'), 'contract.draft_send')).toEqual({
      allowed: true,
      via: 'host_org',
      onBehalf: false,
    });
  });

  it('同時是主辦組織成員與案件成員時，任一條路徑通過就允許', () => {
    const base = persona('self.host_staff').make('active').caseFacts;
    if (base === null || base.kind !== 'lease') throw new Error('unreachable');
    const mixed: AccessFacts = {
      orgRole: 'staff',
      caseFacts: { ...base, isHandlerOrgMember: true, relations: ['lessee'] },
    };
    expect(decideAccess(mixed, 'ledger.record_payment')).toMatchObject({ allowed: true, via: 'host_org' });
    expect(decideAccess(mixed, 'repair.report')).toMatchObject({ allowed: true, via: 'case_relation' });
  });
});

describe('decideAccess 代操作四個條件（ADR-0023 決議 7）', () => {
  const ON_BEHALF_ACTIONS = [
    ['ledger.record_payment', 'rent_collection'],
    ['ledger.cancel_periods', 'rent_collection'],
    ['ledger.send_overdue_reminder', 'rent_collection'],
    ['ledger.record_deposit', 'deposit_management'],
    ['repair.manage', 'repair'],
    ['inspection.confirm', 'inspection'],
    ['inspection.record', 'inspection'],
    ['inspection.demand_notice', 'inspection'],
    ['inspection.deem_complete', 'inspection'],
    ['move_out.start', 'inspection'],
    ['move_out.cancel', 'inspection'],
  ] as const;

  // 退租中才有的動作（MIL-136）在 move_out 測；其他動作在 active
  const stateOf = (action: string): CaseState => (['inspection.demand_notice', 'inspection.deem_complete', 'move_out.cancel'].includes(action) ? 'move_out' : 'active');

  const managedHost = (onBehalf: OnBehalfFacts | null, state: CaseState = 'active'): AccessFacts => ({
    orgRole: 'staff',
    caseFacts: {
      kind: 'lease',
      state: state as 'active',
      caseKind: 'lease',
      businessType: 'managed',
      isHandlerOrgMember: true,
      relations: [],
      onBehalf,
    },
  });

  it('四個條件都成立時允許，並標示 onBehalf', () => {
    for (const [action] of ON_BEHALF_ACTIONS) {
      expect(decideAccess(managedHost(FULL_MANDATE, stateOf(action)), action)).toEqual({
        allowed: true,
        via: 'host_org',
        onBehalf: true,
      });
    }
  });

  const failures: [string, Partial<OnBehalfFacts>, string][] = [
    ['條件 1：委託管理案件不是 active', { mandateCaseActive: false }, 'mandate_not_active'],
    ['條件 2：租賃單位不在委託標的清單', { rentalUnitInMandate: false }, 'unit_not_in_mandate'],
    ['條件 4：業別不是 verified', { practiceEntityVerified: false }, 'practice_not_verified'],
    ['條件 4：沒有可簽章的專任管理人員', { hasSignableManager: false }, 'no_signable_manager'],
  ];

  it.each(
    failures.flatMap(([name, patch, reason]) => ON_BEHALF_ACTIONS.map(([a]) => [name, a, patch, reason] as const)),
  )('%s × %s', (_name, action, patch, reason) => {
    expect(decideAccess(managedHost({ ...FULL_MANDATE, ...patch }, stateOf(action)), action)).toEqual({ allowed: false, reason });
  });

  it.each(ON_BEHALF_ACTIONS)('條件 3：%s 需要委託範圍 %s，缺少時拒絕', (action, scope) => {
    const others = FULL_MANDATE.mandateScopes.filter((s) => s !== scope);
    expect(decideAccess(managedHost({ ...FULL_MANDATE, mandateScopes: others }, stateOf(action)), action)).toEqual({
      allowed: false,
      reason: 'scope_not_covered',
    });
    expect(decideAccess(managedHost({ ...FULL_MANDATE, mandateScopes: [scope] }, stateOf(action)), action).allowed).toBe(true);
    expect(decideAccess(managedHost({ ...FULL_MANDATE, mandateScopes: [] }, stateOf(action)), action)).toEqual({
      allowed: false,
      reason: 'scope_not_covered',
    });
  });

  it('沒有連結的委託管理案件（onBehalf 是 null）回 no_mandate_link', () => {
    for (const [action] of ON_BEHALF_ACTIONS) {
      expect(decideAccess(managedHost(null, stateOf(action)), action)).toEqual({ allowed: false, reason: 'no_mandate_link' });
    }
  });

  it('PRD AC4：委託範圍不含押金管理時，登錄押金分錄被拒，入帳確認不受影響', () => {
    const facts = managedHost({ ...FULL_MANDATE, mandateScopes: ['rent_collection', 'repair', 'inspection'] });
    expect(decideAccess(facts, 'ledger.record_deposit')).toEqual({ allowed: false, reason: 'scope_not_covered' });
    expect(decideAccess(facts, 'ledger.record_payment').allowed).toBe(true);
  });

  it('非代操作的動作不查委託範圍與業者資格：委託有效時，擬約送簽與成員管理在範圍為空時仍允許；讀取在 onBehalf 是 null 時仍允許', () => {
    const noScopes: OnBehalfFacts = { ...FULL_MANDATE, mandateScopes: [], practiceEntityVerified: false, hasSignableManager: false };
    expect(decideAccess(managedHost(noScopes, 'draft'), 'contract.draft_send').allowed).toBe(true);
    expect(decideAccess(managedHost(noScopes), 'case_member.manage').allowed).toBe(true);
    expect(decideAccess(managedHost(null), 'contract.read').allowed).toBe(true);
  });

  it('代操作條件只適用租賃代管案件的主辦組織，租賃自管、包租與轉租案件的主辦組織不查', () => {
    for (const spec of [SELF, MASTER_LEASE, SUBLEASE]) {
      const facts: AccessFacts = {
        orgRole: 'staff',
        caseFacts: { kind: 'lease', state: 'active', ...spec, isHandlerOrgMember: true, relations: [], onBehalf: null },
      };
      expect(decideAccess(facts, 'ledger.record_deposit')).toEqual({ allowed: true, via: 'host_org', onBehalf: false });
    }
  });

  it('條件不成立時，屋主（lessor 關係）的修繕與確認點交不受影響', () => {
    const owner: AccessFacts = {
      orgRole: 'staff',
      caseFacts: {
        kind: 'lease',
        state: 'active',
        caseKind: 'lease',
        businessType: 'managed',
        isHandlerOrgMember: false,
        relations: ['lessor'],
        onBehalf: { ...FULL_MANDATE, mandateCaseActive: false },
      },
    };
    expect(decideAccess(owner, 'repair.manage').allowed).toBe(true);
    expect(decideAccess(owner, 'inspection.confirm').allowed).toBe(true);
  });

  it('結案後即使條件都成立，代操作的寫入仍被拒', () => {
    expect(decideAccess(managedHost(FULL_MANDATE, 'closed'), 'ledger.record_payment')).toEqual({
      allowed: false,
      reason: 'case_closed_read_only',
    });
  });
});

describe('修繕的處理者（MIL-133 決定 4、7）', () => {
  const leaseFacts = (spec: LeaseSpec, over: { role?: OrgRole | null; host?: boolean; relations?: CaseMemberRelation[]; onBehalf?: OnBehalfFacts | null }): AccessFacts => ({
    orgRole: over.role === undefined ? 'staff' : over.role,
    caseFacts: {
      kind: 'lease',
      state: 'active',
      ...spec,
      isHandlerOrgMember: over.host ?? true,
      relations: over.relations ?? [],
      onBehalf: over.onBehalf === undefined ? null : over.onBehalf,
    },
  });
  const NO_REPAIR_SCOPE: OnBehalfFacts = { ...FULL_MANDATE, mandateScopes: ['rent_collection', 'deposit_management', 'inspection'] };

  it('自管、包租與轉租案件：主辦組織處理，不是代操作', () => {
    for (const spec of [SELF, MASTER_LEASE, SUBLEASE]) {
      expect(decideAccess(leaseFacts(spec, {}), 'repair.manage')).toEqual({ allowed: true, via: 'host_org', onBehalf: false });
    }
  });

  it('代管案件：委託範圍含修繕時，代管業者處理，標示代操作', () => {
    expect(decideAccess(leaseFacts(MANAGED, { onBehalf: FULL_MANDATE }), 'repair.manage')).toEqual({ allowed: true, via: 'host_org', onBehalf: true });
  });

  it('代管案件：委託範圍不含修繕時，代管業者不能處理修繕', () => {
    expect(decideAccess(leaseFacts(MANAGED, { onBehalf: NO_REPAIR_SCOPE }), 'repair.manage')).toEqual({ allowed: false, reason: 'scope_not_covered' });
  });

  it('代管案件：委託事實還沒載入（onBehalf 是 null）時，代管業者不能處理修繕（等 MIL-212 的載入器）', () => {
    expect(decideAccess(leaseFacts(MANAGED, { onBehalf: null }), 'repair.manage')).toEqual({ allowed: false, reason: 'no_mandate_link' });
  });

  it('代管案件：委託範圍不含修繕時，代管業者仍能記「已轉知屋主」，不查委託範圍', () => {
    for (const onBehalf of [NO_REPAIR_SCOPE, FULL_MANDATE]) {
      expect(decideAccess(leaseFacts(MANAGED, { onBehalf }), 'repair.forward')).toEqual({ allowed: true, via: 'host_org', onBehalf: false });
    }
  });

  it('代管案件：委託無效（onBehalf 是 null）時，連「已轉知屋主」也被凍結（MIL-245）', () => {
    expect(decideAccess(leaseFacts(MANAGED, { onBehalf: null }), 'repair.forward')).toEqual({ allowed: false, reason: 'no_mandate_link' });
  });

  it('「已轉知屋主」只有代管業者的寫入角色：唯讀成員、自管與轉租的主辦組織、屋主、承租人都不能記', () => {
    expect(decideAccess(leaseFacts(MANAGED, { role: 'viewer' }), 'repair.forward')).toEqual({ allowed: false, reason: 'viewer_read_only' });
    for (const spec of [SELF, MASTER_LEASE, SUBLEASE]) expect(decideAccess(leaseFacts(spec, {}), 'repair.forward').allowed).toBe(false);
    expect(decideAccess(leaseFacts(MANAGED, { host: false, relations: ['lessor'] }), 'repair.forward').allowed).toBe(false);
    expect(decideAccess(leaseFacts(MANAGED, { role: null, host: false, relations: ['lessee'] }), 'repair.forward').allowed).toBe(false);
  });

  it('承租人在任何案件變體、任何委託範圍下都能報修', () => {
    for (const [spec, onBehalf] of [
      [SELF, null],
      [MASTER_LEASE, null],
      [SUBLEASE, null],
      [MANAGED, NO_REPAIR_SCOPE],
      [MANAGED, null],
    ] as const) {
      expect(decideAccess(leaseFacts(spec, { role: null, host: false, relations: ['lessee'], onBehalf }), 'repair.report')).toEqual({ allowed: true, via: 'case_relation', onBehalf: false });
    }
  });

  it('讀修繕紀錄：轉租案件的所有權人讀不到，委託管理案件沒有修繕紀錄', () => {
    expect(decideAccess(leaseFacts(SUBLEASE, { host: false, relations: ['owner'] }), 'repair.read').allowed).toBe(false);
    for (const relations of [['lessor'], ['lessee'], ['co_lessee']] as const) {
      expect(decideAccess(leaseFacts(SUBLEASE, { role: null, host: false, relations: [...relations] }), 'repair.read').allowed).toBe(true);
    }
    const management: AccessFacts = {
      orgRole: 'admin',
      caseFacts: { kind: 'management', state: 'active', isHandlerOrgMember: true, relations: [] },
    };
    for (const action of ['repair.read', 'repair.manage', 'repair.forward', 'repair.report'] as const) {
      expect(decideAccess(management, action).allowed, action).toBe(false);
    }
  });

  it('結案後修繕的寫入都被拒，讀取仍可', () => {
    const closed = (action: 'repair.manage' | 'repair.report' | 'repair.forward' | 'repair.read'): AccessDecision => {
      const base = leaseFacts(MANAGED, { onBehalf: FULL_MANDATE, relations: ['lessee'] }).caseFacts;
      if (base === null || base.kind !== 'lease') throw new Error('unreachable');
      return decideAccess({ orgRole: 'staff', caseFacts: { ...base, state: 'closed' } }, action);
    };
    expect(closed('repair.manage')).toEqual({ allowed: false, reason: 'case_closed_read_only' });
    expect(closed('repair.report')).toEqual({ allowed: false, reason: 'case_closed_read_only' });
    expect(closed('repair.forward')).toEqual({ allowed: false, reason: 'case_closed_read_only' });
    expect(closed('repair.read').allowed).toBe(true);
  });
});

describe('委託無效後的凍結（MIL-245，事實檔 3.2、T1、T3）', () => {
  const managedHostFacts = (state: CaseState, onBehalf: OnBehalfFacts | null, role: OrgRole = 'admin'): AccessFacts => ({
    orgRole: role,
    caseFacts: { kind: 'lease', state: state as LeaseCaseState, caseKind: 'lease', businessType: 'managed', isHandlerOrgMember: true, relations: [], onBehalf },
  });

  /** 租賃代管案件的主辦組織路徑能執行的案件動作，依讀寫分。 */
  const managedHostActions = ACTION_IDS.filter((id) => {
    const rule = ACTIONS[id];
    return rule.scope === 'case' && (rule.hostRoles as Partial<Record<CaseRuleVariant, readonly OrgRole[]>>).lease_managed !== undefined;
  });
  const isWrite = (id: ActionId) => ACTIONS[id].effect === 'write';
  const firstState = (id: ActionId): CaseState => {
    const rule = ACTIONS[id];
    if (rule.scope !== 'case') throw new Error('unreachable');
    return rule.states.find((s) => !['closed', 'aborted', 'terminated', 'expired'].includes(s)) ?? rule.states[0];
  };

  it('例外清單是 case.close、case.release、case.abandon、contract.void 與 ledger.cancel_periods_for_owner，凍結只管寫入', () => {
    expect([...MANDATE_FREEZE_EXEMPT_ACTIONS].sort()).toEqual(['case.abandon', 'case.close', 'case.release', 'contract.void', 'ledger.cancel_periods_for_owner']);
    const sample = ACTIONS['case_member.manage'];
    expect(requiresValidMandate('case_member.manage', sample)).toBe(true);
    expect(requiresValidMandate('case.close', sample)).toBe(false);
    expect(requiresValidMandate('case.release', sample)).toBe(false);
    expect(requiresValidMandate('case.abandon', sample)).toBe(false);
    expect(requiresValidMandate('contract.void', sample)).toBe(false);
    expect(requiresValidMandate('ledger.cancel_periods_for_owner', sample)).toBe(false);
    expect(requiresValidMandate('ledger.cancel_periods', sample)).toBe(true);
    expect(requiresValidMandate('case.read_summary', ACTIONS['case.read_summary'])).toBe(false);
  });

  it('只加兩個例外：委託無效時，其餘的草稿與簽署中寫入動作仍被拒（送簽、複製、重寄、簽署連結、成員管理）', () => {
    for (const id of ['contract.draft_send', 'contract.copy', 'contract.resend', 'contract.sign_link', 'contract.simulate_signing', 'case_member.manage'] as const) {
      const rule = ACTIONS[id];
      if (rule.scope !== 'case') throw new Error('unreachable');
      expect(decideAccess(managedHostFacts(rule.states[0], null), id), id).toEqual({ allowed: false, reason: 'no_mandate_link' });
    }
  });

  it('委託無效時，撤回送簽（草稿與簽署中）與放棄案件（草稿）的主辦組織 admin 與 staff 通過', () => {
    for (const role of ['admin', 'staff'] as const) {
      expect(decideAccess(managedHostFacts('draft', null, role), 'contract.void'), role).toEqual({ allowed: true, via: 'host_org', onBehalf: false });
      expect(decideAccess(managedHostFacts('signing', null, role), 'contract.void'), role).toEqual({ allowed: true, via: 'host_org', onBehalf: false });
      expect(decideAccess(managedHostFacts('draft', null, role), 'case.abandon'), role).toEqual({ allowed: true, via: 'host_org', onBehalf: false });
    }
  });

  it('委託無效時，放棄在草稿與簽署中通過，生效中是 state_not_allowed，viewer 是 viewer_read_only', () => {
    expect(decideAccess(managedHostFacts('signing', null), 'case.abandon').allowed).toBe(true);
    expect(decideAccess(managedHostFacts('active', null), 'case.abandon')).toEqual({ allowed: false, reason: 'state_not_allowed' });
    expect(decideAccess(managedHostFacts('draft', null, 'viewer'), 'case.abandon')).toEqual({ allowed: false, reason: 'viewer_read_only' });
    expect(decideAccess(managedHostFacts('draft', null, 'viewer'), 'contract.void')).toEqual({ allowed: false, reason: 'viewer_read_only' });
  });

  it('例外清單裡已在動作表的動作必須是寫入動作（讀取不需要列例外）', () => {
    for (const id of MANDATE_FREEZE_EXEMPT_ACTIONS) {
      if (Object.hasOwn(ACTIONS, id)) expect(isWrite(id as ActionId), id).toBe(true);
    }
  });

  it('租賃代管案件的主辦組織寫入動作至少有一批，包含漏洞原本漏掉的 case_member.manage', () => {
    const writes = managedHostActions.filter(isWrite);
    expect(writes.length).toBeGreaterThan(10);
    expect(writes).toEqual(expect.arrayContaining(['case_member.manage', 'contract.draft_send', 'repair.forward', 'repair.manage', 'ledger.record_payment']));
  });

  const writeRows = managedHostActions
    .filter((id) => isWrite(id) && !MANDATE_FREEZE_EXEMPT_ACTIONS.has(id))
    .map((id) => [id] as const);

  it.each(writeRows)('%s：委託無效（onBehalf 是 null）時主辦組織被拒，回 no_mandate_link', (id) => {
    expect(decideAccess(managedHostFacts(firstState(id), null), id)).toEqual({ allowed: false, reason: 'no_mandate_link' });
  });

  it.each(writeRows)('%s：委託有效時主辦組織照原本的規則通過', (id) => {
    expect(decideAccess(managedHostFacts(firstState(id), FULL_MANDATE), id).allowed).toBe(true);
  });

  it('委託管理案件不在生效中（mandateCaseActive 是 false）時，沒有範圍的寫入動作回 mandate_not_active', () => {
    expect(decideAccess(managedHostFacts('active', { ...FULL_MANDATE, mandateCaseActive: false }), 'case_member.manage')).toEqual({
      allowed: false,
      reason: 'mandate_not_active',
    });
  });

  it('凍結只問委託有沒有效，不查範圍與業者資格：沒有範圍的動作在範圍為空時仍通過', () => {
    const emptyScopes: OnBehalfFacts = { ...FULL_MANDATE, mandateScopes: [], practiceEntityVerified: false, hasSignableManager: false };
    expect(decideAccess(managedHostFacts('active', emptyScopes), 'case_member.manage').allowed).toBe(true);
  });

  it.each(managedHostActions.filter((id) => !isWrite(id)).map((id) => [id] as const))('%s：讀取不受凍結影響，委託無效時仍通過', (id) => {
    expect(decideAccess(managedHostFacts(firstState(id), null, 'staff'), id).allowed).toBe(true);
  });

  it('寫入動作在終態仍回 case_closed_read_only（終態檢查排在凍結之前）', () => {
    expect(decideAccess(managedHostFacts('closed', null), 'case_member.manage')).toEqual({ allowed: false, reason: 'case_closed_read_only' });
  });

  describe('案件狀態不允許時，也先看委託（#1676）', () => {
    /** 不在動作的允許狀態、也不是終態的案件狀態。 */
    const blockedStates = (id: ActionId): CaseState[] => {
      const rule = ACTIONS[id];
      if (rule.scope !== 'case') throw new Error('unreachable');
      return (['draft', 'signing', 'active', 'move_out', 'settling'] as const).filter((s) => !(rule.states as readonly CaseState[]).includes(s));
    };

    // 每個沒結束的狀態都允許的動作沒有狀態可測，留在清單裡會什麼都沒檢查就通過（#1594）
    const blockedRows = writeRows.filter(([id]) => blockedStates(id).length > 0);
    it('清單不是空的，而且排除掉的動作在每個沒結束的狀態都允許', () => {
      expect(blockedRows.length).toBeGreaterThan(10);
      expect(blockedRows.map(([id]) => id)).toEqual(expect.arrayContaining(['contract.resend', 'inspection_certificate.issue']));
    });

    it.each(blockedRows)('%s：委託無效時回 no_mandate_link，不回 state_not_allowed', (id) => {
      for (const state of blockedStates(id)) {
        expect(decideAccess(managedHostFacts(state, null), id), state).toEqual({ allowed: false, reason: 'no_mandate_link' });
        expect(decideAccess(managedHostFacts(state, { ...FULL_MANDATE, mandateCaseActive: false }), id), state).toEqual({ allowed: false, reason: 'mandate_not_active' });
      }
    });

    it.each(blockedRows)('%s：委託有效、範圍與業者資格都符合時，仍回 state_not_allowed', (id) => {
      for (const state of blockedStates(id)) expect(decideAccess(managedHostFacts(state, FULL_MANDATE), id), state).toEqual({ allowed: false, reason: 'state_not_allowed' });
    });

    // 代操作的動作：委託有效，但單位、範圍或業者資格不符時，也先回那個原因（#1693）
    const scopeOf = (id: ActionId) => {
      const rule = ACTIONS[id];
      return rule.scope === 'case' ? rule.onBehalfScope : null;
    };
    const onBehalfRows = blockedRows.filter(([id]) => scopeOf(id) !== null);
    const otherRows = blockedRows.filter(([id]) => scopeOf(id) === null);
    it('代操作與非代操作的清單都不是空的，代操作含點交證明', () => {
      expect(onBehalfRows.map(([id]) => id)).toEqual(expect.arrayContaining(['inspection_certificate.issue', 'inspection.record', 'ledger.record_payment', 'repair.manage']));
      expect(otherRows.map(([id]) => id)).toEqual(expect.arrayContaining(['contract.resend', 'contract.draft_send', 'inspection_certificate.record_external']));
    });

    it.each(onBehalfRows)('%s：委託有效，單位、範圍或業者資格不符時，回那個原因，不回 state_not_allowed', (id) => {
      const others = FULL_MANDATE.mandateScopes.filter((s) => s !== scopeOf(id));
      for (const state of blockedStates(id)) {
        for (const [patch, reason] of [
          [{ rentalUnitInMandate: false }, 'unit_not_in_mandate'],
          [{ mandateScopes: others }, 'scope_not_covered'],
          [{ practiceEntityVerified: false }, 'practice_not_verified'],
          [{ hasSignableManager: false }, 'no_signable_manager'],
        ] as const) {
          expect(decideAccess(managedHostFacts(state, { ...FULL_MANDATE, ...patch }), id), `${state} ${reason}`).toEqual({ allowed: false, reason });
        }
      }
    });

    it.each(otherRows)('%s：不是代操作，範圍與業者資格不影響，仍回 state_not_allowed', (id) => {
      const noScopes: OnBehalfFacts = { ...FULL_MANDATE, mandateScopes: [], practiceEntityVerified: false, hasSignableManager: false };
      for (const state of blockedStates(id)) expect(decideAccess(managedHostFacts(state, noScopes), id), state).toEqual({ allowed: false, reason: 'state_not_allowed' });
    });

    it('例外清單的動作不是代操作：委託有效而範圍與業者資格不符時，在允許的狀態仍通過', () => {
      const unqualified: OnBehalfFacts = { ...FULL_MANDATE, mandateScopes: [], practiceEntityVerified: false, hasSignableManager: false };
      for (const id of ['case.close', 'case.release', 'case.abandon', 'contract.void', 'ledger.cancel_periods_for_owner'] as const) {
        expect(scopeOf(id), id).toBeNull();
        expect(decideAccess(managedHostFacts(firstState(id), unqualified), id), id).toEqual({ allowed: true, via: 'host_org', onBehalf: false });
      }
    });

    it('例外清單的動作與讀取，委託無效時仍回 state_not_allowed', () => {
      const blocked = managedHostActions.filter((a) => (!isWrite(a) || MANDATE_FREEZE_EXEMPT_ACTIONS.has(a)) && blockedStates(a).length > 0);
      expect(blocked.length).toBeGreaterThan(0);
      for (const id of blocked) {
        for (const state of blockedStates(id)) expect(decideAccess(managedHostFacts(state, null), id), `${id} ${state}`).toEqual({ allowed: false, reason: 'state_not_allowed' });
      }
    });

    it('沒有委託的案件（自管、包租、轉租）與委託管理案件仍回 state_not_allowed', () => {
      const host = { isHandlerOrgMember: true, relations: [] };
      for (const spec of [SELF, MASTER_LEASE, SUBLEASE]) {
        const facts: AccessFacts = { orgRole: 'admin', caseFacts: { kind: 'lease', state: 'active', ...spec, ...host, onBehalf: null } };
        expect(decideAccess(facts, 'contract.resend'), JSON.stringify(spec)).toEqual({ allowed: false, reason: 'state_not_allowed' });
      }
      expect(decideAccess({ orgRole: 'admin', caseFacts: { kind: 'management', state: 'active', ...host } }, 'contract.resend')).toEqual({ allowed: false, reason: 'state_not_allowed' });
    });

    it('屋主自己的路徑不看委託', () => {
      const owner: AccessFacts = {
        orgRole: 'admin',
        caseFacts: { kind: 'lease', state: 'settling', caseKind: 'lease', businessType: 'managed', isHandlerOrgMember: false, relations: ['lessor'], onBehalf: null },
      };
      expect(decideAccess(owner, 'inspection_certificate.issue')).toEqual({ allowed: false, reason: 'state_not_allowed' });
    });
  });

  it('例外：寫入動作在例外清單裡，委託無效時主辦組織仍通過（用動作表裡已有的例外動作檢查）', () => {
    const present = [...MANDATE_FREEZE_EXEMPT_ACTIONS].filter((id) => Object.hasOwn(ACTIONS, id) && managedHostActions.includes(id as ActionId));
    for (const id of present) {
      expect(decideAccess(managedHostFacts(firstState(id as ActionId), null), id as ActionId).allowed, id).toBe(true);
    }
  });

  it('案件成員路徑不受凍結影響：屋主的修繕與確認點交、承租人的報修在委託無效時照常通過', () => {
    const member = (relation: CaseMemberRelation, role: OrgRole | null): AccessFacts => ({
      orgRole: role,
      caseFacts: { kind: 'lease', state: 'active', caseKind: 'lease', businessType: 'managed', isHandlerOrgMember: false, relations: [relation], onBehalf: null },
    });
    expect(decideAccess(member('lessor', 'staff'), 'repair.manage').allowed).toBe(true);
    expect(decideAccess(member('lessor', 'staff'), 'inspection.confirm').allowed).toBe(true);
    expect(decideAccess(member('lessee', null), 'repair.report').allowed).toBe(true);
    expect(decideAccess(member('lessee', null), 'inspection.confirm').allowed).toBe(true);
    expect(decideAccess(member('lessee', null), 'inspection.supplement').allowed).toBe(true);
  });

  it('其他案件變體的主辦組織不受凍結影響：租賃自管、包租、轉租與委託管理案件沒有委託事實也能寫', () => {
    for (const spec of [SELF, MASTER_LEASE, SUBLEASE]) {
      const facts: AccessFacts = {
        orgRole: 'staff',
        caseFacts: { kind: 'lease', state: 'active', ...spec, isHandlerOrgMember: true, relations: [], onBehalf: null },
      };
      expect(decideAccess(facts, 'case_member.manage'), JSON.stringify(spec)).toEqual({ allowed: true, via: 'host_org', onBehalf: false });
    }
    const management: AccessFacts = { orgRole: 'staff', caseFacts: { kind: 'management', state: 'active', isHandlerOrgMember: true, relations: [] } };
    expect(decideAccess(management, 'case_member.manage').allowed).toBe(true);
  });
});

describe('結束此案件與屋主結案（MIL-246）', () => {
  const lease = (spec: LeaseSpec, state: CaseState, who: { host: boolean; role: OrgRole | null; relations: CaseMemberRelation[] }): AccessFacts => ({
    orgRole: who.role,
    caseFacts: {
      kind: 'lease',
      state: state as LeaseCaseState,
      caseKind: spec.caseKind,
      businessType: spec.businessType,
      isHandlerOrgMember: who.host,
      relations: who.relations,
      onBehalf: null,
    },
  });
  const admin = { host: true, role: 'admin' as const, relations: [] };
  const owner = { host: false, role: 'admin' as const, relations: ['lessor' as const] };

  it('case.release：委託無效（onBehalf 是 null）時，主辦組織的管理員與屋主仍通過（例外清單）', () => {
    expect(decideAccess(lease(MANAGED, 'active', admin), 'case.release')).toEqual({ allowed: true, via: 'host_org', onBehalf: false });
    expect(decideAccess(lease(MANAGED, 'move_out', admin), 'case.release').allowed).toBe(true);
    expect(decideAccess(lease(MANAGED, 'active', owner), 'case.release')).toEqual({ allowed: true, via: 'case_relation', onBehalf: false });
  });

  it('case.release：主辦組織的 staff 與 viewer、承租人、經紀業者、簽章人員都被拒', () => {
    expect(decideAccess(lease(MANAGED, 'active', { host: true, role: 'staff', relations: [] }), 'case.release')).toEqual({ allowed: false, reason: 'role_not_allowed' });
    expect(decideAccess(lease(MANAGED, 'active', { host: true, role: 'viewer', relations: [] }), 'case.release')).toEqual({ allowed: false, reason: 'viewer_read_only' });
    for (const relation of ['lessee', 'co_lessee', 'broker', 'practitioner'] as const) {
      expect(decideAccess(lease(MANAGED, 'active', { host: false, role: null, relations: [relation] }), 'case.release'), relation).toEqual({ allowed: false, reason: 'not_granted' });
    }
    expect(decideAccess(lease(MANAGED, 'active', { host: false, role: 'viewer', relations: ['lessor'] }), 'case.release')).toEqual({ allowed: false, reason: 'viewer_read_only' });
  });

  it('case.release：租賃自管、轉租與委託管理案件一律 not_granted，包租案件只有屋主通過', () => {
    for (const spec of [SELF, SUBLEASE]) {
      expect(decideAccess(lease(spec, 'active', admin), 'case.release'), JSON.stringify(spec)).toEqual({ allowed: false, reason: 'not_granted' });
      expect(decideAccess(lease(spec, 'active', owner), 'case.release'), JSON.stringify(spec)).toEqual({ allowed: false, reason: 'not_granted' });
    }
    // 包租案件（MIL-257）：主辦組織的 admin 沒有這個動作，屋主在生效中、退租中、結算中通過
    expect(decideAccess(lease(MASTER_LEASE, 'active', admin), 'case.release')).toEqual({ allowed: false, reason: 'not_granted' });
    for (const state of ['active', 'move_out', 'settling'] as const) {
      expect(decideAccess(lease(MASTER_LEASE, state, owner), 'case.release'), state).toEqual({ allowed: true, via: 'case_relation', onBehalf: false });
    }
    for (const state of ['draft', 'signing'] as const) {
      expect(decideAccess(lease(MASTER_LEASE, state, owner), 'case.release'), state).toEqual({ allowed: false, reason: 'state_not_allowed' });
    }
    for (const state of ['closed', 'aborted'] as const) {
      expect(decideAccess(lease(MASTER_LEASE, state, owner), 'case.release'), state).toEqual({ allowed: false, reason: 'case_closed_read_only' });
    }
    for (const relation of ['lessee', 'co_lessee', 'broker', 'practitioner'] as const) {
      expect(decideAccess(lease(MASTER_LEASE, 'active', { host: false, role: null, relations: [relation] }), 'case.release'), relation).toEqual({ allowed: false, reason: 'not_granted' });
    }
    expect(decideAccess(lease(MASTER_LEASE, 'active', { host: false, role: 'viewer', relations: ['lessor'] }), 'case.release')).toEqual({ allowed: false, reason: 'viewer_read_only' });
    const management: AccessFacts = { orgRole: 'admin', caseFacts: { kind: 'management', state: 'active', isHandlerOrgMember: true, relations: [] } };
    expect(decideAccess(management, 'case.release')).toEqual({ allowed: false, reason: 'not_granted' });
  });

  it('case.release：只差狀態的人得到狀態原因，route 才能回 409', () => {
    for (const state of ['draft', 'signing'] as const) {
      expect(decideAccess(lease(MANAGED, state, admin), 'case.release'), state).toEqual({ allowed: false, reason: 'state_not_allowed' });
      expect(decideAccess(lease(MANAGED, state, owner), 'case.release'), state).toEqual({ allowed: false, reason: 'state_not_allowed' });
    }
    for (const state of ['closed', 'aborted'] as const) {
      expect(decideAccess(lease(MANAGED, state, owner), 'case.release'), state).toEqual({ allowed: false, reason: 'case_closed_read_only' });
    }
  });

  it('case.close：屋主只在代管租賃案件的結算中通過。包租與轉租的出租人、承租人都被拒', () => {
    expect(decideAccess(lease(MANAGED, 'settling', owner), 'case.close')).toEqual({ allowed: true, via: 'case_relation', onBehalf: false });
    expect(decideAccess(lease(MANAGED, 'active', owner), 'case.close')).toEqual({ allowed: false, reason: 'state_not_allowed' });
    expect(decideAccess(lease(MASTER_LEASE, 'settling', owner), 'case.close')).toEqual({ allowed: false, reason: 'not_granted' });
    expect(decideAccess(lease(SUBLEASE, 'settling', owner), 'case.close')).toEqual({ allowed: false, reason: 'not_granted' });
    expect(decideAccess(lease(SELF, 'settling', owner), 'case.close')).toEqual({ allowed: false, reason: 'not_granted' });
    expect(decideAccess(lease(MANAGED, 'settling', { host: false, role: null, relations: ['lessee'] }), 'case.close')).toEqual({ allowed: false, reason: 'not_granted' });
  });

  it('屋主路徑的事實不載入委託：委託有沒有效由資料函式在案件所在的組織內判定（動作表不放行就等於委託有效時也放行）', () => {
    // 這條是提醒：decideAccess 對屋主的 case.release 與 case.close 不看 onBehalf。若有人改成看 onBehalf，
    // 屋主交易載入不到委託事實（授權當下沒有組織脈絡，事實是 null），會讓條件的失敗方向變成錯誤的一邊
    const ownerOnly: AccessFacts = lease(MANAGED, 'active', owner);
    expect(decideAccess(ownerOnly, 'case.release').allowed).toBe(true);
    expect(requiresValidMandate('case.release', ACTIONS['case.release'])).toBe(false);
    expect(requiresValidMandate('case.close', ACTIONS['case.close'])).toBe(false);
  });
});

describe('動作表本身', () => {
  it('每個案件寫入動作都有明確的允許狀態，且不含終態', () => {
    const terminal = ['closed', 'aborted', 'terminated', 'expired'];
    for (const id of ACTION_IDS) {
      const rule = ACTIONS[id];
      if (rule.scope === 'case' && rule.effect === 'write') {
        expect(rule.states.length).toBeGreaterThan(0);
        expect(rule.states.some((s) => terminal.includes(s))).toBe(false);
      }
    }
  });

  it('動作表的每個鍵都對得到一種規則變體，沒有多出來的格子', () => {
    const variants = new Set<string>(CASE_RULE_VARIANTS);
    for (const id of ACTION_IDS) {
      const rule = ACTIONS[id];
      if (rule.scope !== 'case') continue;
      for (const key of [...Object.keys(rule.hostRoles), ...Object.keys(rule.relations)]) {
        expect(variants.has(key), `${id} / ${key}`).toBe(true);
      }
    }
  });

  it('包租案件的主辦組織角色與租賃自管案件的每一格都相同（沿用自管的規則，待法務確認）', () => {
    for (const id of ACTION_IDS) {
      const rule = ACTIONS[id];
      if (rule.scope !== 'case') continue;
      const hostRoles = rule.hostRoles as Partial<Record<CaseRuleVariant, readonly string[]>>;
      expect(hostRoles.master_lease, id).toEqual(hostRoles.lease_self_managed);
    }
  });

  // MIL-211：包租案件的出租人是屋主，由申請帶入，在主辦組織之外。比照代管租賃案件的屋主，不得有擬約、送簽、撤回、
  // 取得簽署連結與記帳的寫入權。這幾個動作只檢查動作表就進簽署服務或記帳，沒有資料庫的 RLS 擋在後面
  it('包租案件的案件成員關係每一格都與租賃代管案件相同（出租人是屋主，不是主辦組織的人員）', () => {
    for (const id of ACTION_IDS) {
      const rule = ACTIONS[id];
      if (rule.scope !== 'case') continue;
      const relations = rule.relations as Partial<Record<CaseRuleVariant, readonly string[]>>;
      // 移交只適用代管租賃案件（ADR-0024 決議 1），包租案件沒有這個動作
      // 結算結案只適用代管租賃案件，包租案件的出租人沒有這個動作（MIL-246）。結束此案件包租案件的出租人也有（MIL-257）
      expect(relations.master_lease ?? [], id).toEqual(MANAGED_LEASE_ONLY_OWNER_ACTIONS.includes(id) ? [] : (relations.lease_managed ?? []));
    }
  });

  it('標為代操作的動作正好是 ADR-0023 決議 7 列出的六個，加上 #1037 的 ledger.cancel_periods、MIL-135 的 inspection.record、MIL-136 的三個退租動作與 MIL-138 的 inspection_certificate.issue', () => {
    const onBehalfActions = ACTION_IDS.filter((id) => {
      const rule = ACTIONS[id];
      return rule.scope === 'case' && rule.onBehalfScope !== null;
    });
    expect([...onBehalfActions].sort()).toEqual(
      [
        'inspection.confirm',
        'inspection.deem_complete',
        'inspection.demand_notice',
        'inspection.record',
        'inspection_certificate.issue',
        'ledger.cancel_periods',
        'ledger.record_deposit',
        'ledger.record_payment',
        'ledger.send_overdue_reminder',
        'move_out.cancel',
        'move_out.start',
        'repair.manage',
      ].sort(),
    );
  });
});

describe('沒有案件的物件：actionForUncasedObject', () => {
  it('合約動作依讀寫對應到沒有案件的合約動作', () => {
    expect(actionForUncasedObject('contract.read')).toBe('uncased_contract.read');
    for (const id of [
      'contract.draft_send',
      'contract.void',
      'contract.copy',
      'contract.resend',
      'contract.sign_link',
      'contract.refetch_files',
      'contract.simulate_signing',
    ] as const) {
      expect(actionForUncasedObject(id), id).toBe('uncased_contract.write');
    }
  });

  it('組織層動作原樣回傳', () => {
    for (const id of Object.keys(ORG_EXPECTATIONS)) {
      expect(actionForUncasedObject(id as ActionId), id).toBe(id);
    }
  });

  it('帳務、修繕、點交等案件動作沒有對應，不得因為沒有案件而放行', () => {
    for (const id of [
      'case.read_summary',
      'contract.download_signed',
      'ledger.read',
      'ledger.record_payment',
      'ledger.record_deposit',
      'repair.manage',
      'repair.read',
      'repair.forward',
      'inspection.confirm',
      'inspection.supplement',
      'inspection.read',
      'inspection.record',
      'inspection_certificate.read',
      'inspection_certificate.issue',
      'inspection_certificate.record_external',
      'inspection_certificate.read_external',
      'inspection.demand_notice',
      'inspection.deem_complete',
      'move_out.start',
      'move_out.cancel',
      'before_start_cancellation.manage',
      'before_start_cancellation.read',
      'deposit.dispute',
      'case.release',
      'case.close',
      'case_member.manage',
      'report.read_owner',
    ] as const) {
      expect(actionForUncasedObject(id), id).toBeNull();
    }
  });

  it('沒有案件的對應動作，寫入與讀取的組織角色與原動作不衝突', () => {
    // viewer 只讀：對應後的寫入動作必須是組織層的 write
    for (const id of ACTION_IDS) {
      const mapped = actionForUncasedObject(id);
      if (mapped === null) continue;
      const rule = ACTIONS[id];
      expect(ACTIONS[mapped].scope).toBe('org');
      expect(ACTIONS[mapped].effect).toBe(rule.effect);
    }
  });

  it('P0-09 權限表每一列至少有一個對應的動作', () => {
    // 預期值照 PRD P0-09 權限表的列名人工對照，不從 ACTIONS 推導
    const P0_09_ROWS: Record<string, ActionId[]> = {
      讀合約與帳務: ['contract.read', 'ledger.read', 'case.read_summary'],
      擬約與送簽: ['contract.draft_send'],
      登錄入帳確認與押金分錄: ['ledger.record_payment', 'ledger.record_deposit'],
      建立與處理修繕紀錄: ['repair.manage', 'repair.report', 'repair.read', 'repair.forward'],
      確認點交: ['inspection.confirm', 'inspection.supplement'],
      建立與送出點交紀錄: ['inspection.record', 'inspection.read'],
      產出與送簽點交證明: ['inspection_certificate.issue', 'inspection_certificate.read'],
      退租催告與視為完成: ['inspection.demand_notice', 'inspection.deem_complete', 'move_out.cancel'],
      對押金扣抵標示異議: ['deposit.dispute'],
      讀屋主報表: ['report.read_owner'],
    };
    for (const [row, ids] of Object.entries(P0_09_ROWS)) {
      for (const id of ids) expect(ACTION_IDS, `${row} → ${id}`).toContain(id);
    }
    // 另含成員管理、稽核紀錄匯出（票的驗收條件）
    expect(ACTION_IDS).toContain('org_member.manage');
    expect(ACTION_IDS).toContain('audit.export');
  });
});
