import { BUSINESS_DEFINITIONS, caseModel, deriveSigningProgress, type CaseFacts, type CaseKind, type CaseState, type DocumentFacts, type DocumentSubjectFacts } from '../case-model';
import type { BusinessType, CaseMemberRelation } from '../cases';
import { MEMBER_NAME_HIDDEN, MEMBER_NAME_MISSING } from '../member-name-text';
import { CASE_STATUS_CLASS, type CaseListFact, type CaseListRow, type DocumentSignState } from './row';

// 新版案件列表的一列，由資料庫的案件組成（#911）。純函式：資料庫讀出的事實進去，列出來。
// 步驟、前提、文件項目與進度仍由 case-model 推導，這裡只把資料庫的事實換成 `CaseFacts`，不自己判斷。
// 讀資料庫的程式在 db-rows.ts。

export interface DbCaseMember {
  relation: CaseMemberRelation;
  /** 沒有權限看姓名時是 null，還沒填時是空字串。 */
  name: string | null;
}

export interface DbCaseDocument {
  requirementKey: string;
  completionMethod: DocumentFacts['completionMethod'];
  /** 簽署標的目前的情況。項目還沒有標的是 null。 */
  state: DocumentSubjectFacts['state'] | null;
  /** 合約的審閱期交付日（台北日期）。 */
  deliveredOn: string | null;
}

export interface DbCaseInput {
  id: string;
  hostName: string;
  /** 目前身分的組織就是主辦組織。不是時，是以案件成員的身分看到別組織主辦的案件。 */
  isHost: boolean;
  caseKind: string;
  state: CaseState;
  businessType: BusinessType | null;
  title: string;
  termStart: string | null;
  termEnd: string | null;
  /** 建立日期，台北日期。 */
  createdOn: string;
  targetCount: number;
  coOwned: boolean;
  /** 仲介成交（#1378）。經紀業者讀不到前提關係，靠它知道；讀得到前提的人，有仲介成交的前提也算。 */
  brokered: boolean;
  /** 共有人同意有沒有完成（#484）。沒有答案是 null。false 代表需要共有人處理，業者讀不到所有權部時靠它知道。 */
  coOwnerConsentMet: boolean | null;
  /** 現在有效的成員。 */
  members: readonly DbCaseMember[];
  /** 讀得到的前提與是否生效。承租人與轉租案件的屋主讀不到，是空陣列。 */
  prerequisites: CaseFacts['prerequisites'];
  documents: readonly DbCaseDocument[];
}

/** 對方當事人的席位：租賃與轉租是承租人，包租是出租人（屋主），委託是委託人。 */
const COUNTERPART_RELATION: Partial<Record<string, CaseMemberRelation>> = { lease: 'lessee', sublease: 'lessee', master_lease: 'lessor' };

/** 案件標題是「名稱（地址）」。名稱與地址相同時只寫一次，列的標題才不重複。 */
export function assetTitleOf(title: string): string {
  // 含多個租賃單位的案件，標題尾巴是「等 N 個租賃單位」。列的物件不寫它，和示範資料的物件寫法一致
  const t = title.trim().replace(/ ?等 \d+ 個租賃單位$/, '');
  // 地址本身可能含全形括號（例如「（示範）」），所以不用規則運算式切，直接檢查「前半（前半）」
  const half = (t.length - 2) / 2;
  if (Number.isInteger(half) && half > 0) {
    const name = t.slice(0, half);
    if (t === `${name}（${name}）`) return name;
  }
  return t;
}

const isKnownKind = (kind: string): kind is CaseKind => kind in BUSINESS_DEFINITIONS;
const caseNameOf = (kind: string) => (isKnownKind(kind) ? BUSINESS_DEFINITIONS[kind].caseName : kind);

/**
 * 資料庫的案件換成案件模型的輸入。
 * 授權文件：案件建立前已通過所有權核對與申請接受（`establishment`），所以出面的人視為已確認。
 * 不是主辦組織時，讀不到的前提不當成被擋住，當成已生效。讀得到的照實算（#484）。
 * 共有人同意沒有簽署標的，用讀到的完成狀態換成同一組值（DocumentSubjectFacts 的說明）。
 */
export function factsOfDbCase(input: DbCaseInput): CaseFacts {
  const def = BUSINESS_DEFINITIONS[input.caseKind as CaseKind];
  const conditions = { businessType: input.businessType, brokered: input.brokered || input.prerequisites.some((p) => p.link === 'brokered_under'), coOwned: input.coOwned || input.coOwnerConsentMet === false };
  const required = caseModel.requirementsOf(input.caseKind, conditions).prerequisites;
  const prerequisites = input.isHost
    ? input.prerequisites
    : [...input.prerequisites, ...required.filter((p) => !input.prerequisites.some((x) => x.link === p.link)).map((p) => ({ link: p.link, effective: true }))];
  const consentKey = `${input.caseKind}.co_owner_consent`;
  const known = new Set(def.documents.map((d) => d.key));
  return {
    caseKind: input.caseKind,
    state: input.state,
    conditions,
    targetCount: input.targetCount,
    filledSeats: [...new Set(input.members.map((m) => m.relation))],
    authorityConfirmed: true,
    prerequisites,
    documents: [
      ...input.documents
        .filter((d) => known.has(d.requirementKey) && d.requirementKey !== consentKey)
        .map((d) => ({
          requirementKey: d.requirementKey,
          completionMethod: d.completionMethod,
          // 內容是否填齊讀不到時，草稿當作還沒備好，不顯示成「待送簽」
          subject: d.state === null ? null : { state: d.state, contentReady: d.state !== 'draft', deliveredOn: d.deliveredOn },
        })),
      ...(conditions.coOwned && input.coOwnerConsentMet === true && known.has(consentKey)
        ? [{ requirementKey: consentKey, completionMethod: 'auto' as const, subject: { state: 'completed' as const, contentReady: true, deliveredOn: null } }]
        : []),
    ],
  };
}

/** 每份有簽署標的的文件的簽署狀態（文件狀態篩選用）。別組織主辦的案件不放任何狀態：成員讀得到項目的狀態（#1378），篩選仍只給主辦組織。 */
function documentStatesOf(input: DbCaseInput, facts: CaseFacts): DocumentSignState[] {
  if (!input.isHost) return [];
  // 共有人同意沒有簽署標的，factsOfDbCase 為了算完成度才放入 completed，不算一份已簽署的文件（#484）
  const consentKey = `${input.caseKind}.co_owner_consent`;
  return facts.documents.flatMap((d) => (d.subject && d.requirementKey !== consentKey ? [d.subject.state] : []));
}

export function caseListRowOf(input: DbCaseInput, now: Date): CaseListRow {
  const facts = factsOfDbCase(input);
  const items = caseModel.deriveDocumentItems(facts, now);
  const kind = input.caseKind as CaseKind;
  const def = BUSINESS_DEFINITIONS[kind];
  const blockers = caseModel.deriveBlockers(facts);
  const ended = blockers.filter((b) => b.ended).map((b) => caseNameOf(b.caseKind));
  const counterpartRelation = COUNTERPART_RELATION[input.caseKind] ?? 'mandator';
  const counterpartMembers = input.members.filter((m) => m.relation === counterpartRelation);
  const counterparts: CaseListFact[] = counterpartMembers.map((m) => ({
    label: def.seats.find((s) => s.relation === m.relation)?.title ?? '當事人',
    value: m.name === null ? MEMBER_NAME_HIDDEN : m.name || MEMBER_NAME_MISSING,
  }));
  const factList: CaseListFact[] = [{ label: '主辦', value: input.hostName }, ...counterparts];
  if (input.termStart && input.termEnd) factList.push({ label: '期間', value: `${input.termStart} 至 ${input.termEnd}` });
  factList.push({ label: '建立日期', value: input.createdOn });
  return {
    id: input.id,
    title: assetTitleOf(input.title),
    property: assetTitleOf(input.title),
    kind,
    state: input.state,
    statusClass: CASE_STATUS_CLASS[input.state],
    step: caseModel.deriveSpineStep(facts),
    blockedBy: blockers.map((b) => caseNameOf(b.caseKind)),
    ...(ended.length > 0 ? { endedPrerequisites: ended } : {}),
    progress: deriveSigningProgress(items),
    host: input.hostName,
    termStart: input.termStart,
    termEnd: input.termEnd,
    documentStates: documentStatesOf(input, facts),
    // 搜尋只比對看得到的姓名：看不到的與還沒填的不放進關鍵字
    keywords: [def.caseName, ...counterpartMembers.flatMap((m) => (m.name ? [m.name] : []))].join(' '),
    facts: factList,
    documents: items.filter((i) => i.status !== 'not_applicable' && i.step !== 'ongoing').map((i) => ({ title: i.title, status: i.status, required: i.required })),
  };
}
