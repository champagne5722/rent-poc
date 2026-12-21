import { BUSINESS_DEFINITIONS, DOCUMENT_STATUS_LABELS } from '../../case-model';
import { caseNameOf } from '../../case-detail/derive';
import type { ContractDocParty, ContractDocSigner, ContractDocView } from '../../contract-doc/view';
import { statusPresentation } from '../../status-presentation';
import { detailAccountsFor } from './case-detail';
import { orgOfAccount } from './case-list-rows';
import { CASES, contractNameOf, type CaseRec, type ManagementScopeItem } from './cases';
import type { AccountEmail, UnitCode } from './codes';
import { CONTRACTS, type ContractRec, type DocumentType, type HistoryEvent, type SignStep } from './contracts';
import { offsetForRunDate, shiftDate, type SpecDate } from './dates';
import { LISTINGS } from './listings';
import { currentTemplate, unreviewedNotice } from '../../template-registry';
import { MOVABLES } from './movables';
import { orgName, personName, unitsPlace } from './my-todo-rows';
import { PROPERTIES } from './properties';

// 新版文件頁的資料（#875）：把示範資料的合約（規格 4.6 的七份，加上續約與結案的包租）換成畫面要的形狀。
// 只有純函式，不連資料庫。看得到哪些案件由案件詳情決定，文件頁跟著案件走。
// 文字不得出現示範資料的內部代號；動產編號是規格要求看得到的，不在此限。

const CASE_LIST: readonly CaseRec[] = CASES;
const CONTRACT_LIST: readonly ContractRec[] = CONTRACTS;

const money = (n: number) => `NT$ ${n.toLocaleString('en-US')}`;

const SCOPE_LABEL: Record<ManagementScopeItem, string> = { rent_collection: '收租', deposit_management: '押金管理', repair: '修繕', handover: '點交' };

const HISTORY_LABEL: Record<HistoryEvent, string> = {
  created: '建立草稿',
  sent_for_signing: '送簽',
  rejected: '被拒簽',
  copied_as_new_draft: '複製為新草稿',
  delivered: '交付契約（審閱期起算）',
  completed: '簽署完成',
  move_in_confirmed: '入住點交已確認',
};

const LINKED_DOCUMENT_TITLE: Partial<Record<DocumentType, string>> = {
  handover_certificate: '點交證明',
  deposit_settlement: '押金結算單',
  deposit_refund_certificate: '押金退還證明',
};

const SIGN_STATUS_LABEL = { signed: '已簽署', current: '輪到簽署', waiting: '等待前面的人' } as const;

/** 委託標的的名稱：整戶寫地址，分租的房間寫房間名。 */
function unitLabel(code: UnitCode): string {
  const unit = PROPERTIES.flatMap((p) => [...p.units]).find((u) => u.code === code)!;
  return unit.kind === 'whole' ? unitsPlace([code]) : unit.label;
}

function practitionerName(account: AccountEmail): string {
  const org = orgOfAccount(account);
  return `${org ? orgName(org) : ''}：${account.split('@')[0]}`;
}

function signerOf(step: SignStep, day: (d: SpecDate) => SpecDate): ContractDocSigner {
  const s = step.signer;
  let name: string;
  let note: string | null = null;
  if (s.kind === 'party') {
    name = personName(s.party);
    if (s.onBehalfOf) note = `代表${personName(s.onBehalfOf)}簽署`;
  } else if (s.kind === 'tenant') {
    name = personName(s.tenant);
  } else {
    name = practitionerName(s.account);
    note = s.as === 'broker' ? '經紀人的簽章' : '租賃住宅管理人員的簽章';
  }
  return { order: step.order, role: step.role, name, note, status: step.status, statusLabel: SIGN_STATUS_LABEL[step.status], signedOn: step.signedOn ? day(step.signedOn) : null };
}

/**
 * 當事人：每一方由它和案件的關係（relation）決定，稱謂取自業務定義的席位。
 * 同一家公司在不同案件可以是不同的一方，所以不看組織種類（data-model 2.1「組織沒有種類」）。
 */
function partiesOf(c: CaseRec, rec: ContractRec): ContractDocParty[] {
  const lessors: string[] = [];
  for (const step of rec.signing.filter((x) => x.role === '出租人')) {
    const s = step.signer;
    const name = s.kind === 'party' ? personName(s.onBehalfOf ?? s.party) : '';
    if (name && !lessors.includes(name)) lessors.push(name);
  }
  const host = orgName(c.host);
  const byRelation: [string, string[], string | null][] = (() => {
    switch (c.kind) {
      case 'lease':
        return [['lessor', lessors, null], ['lessee', [personName(c.lessee!)], null]];
      case 'master_lease':
        return [['lessor', lessors.length > 0 ? lessors : [personName(c.lessor)], c.lessorSigner ? `由${personName(c.lessorSigner)}代表簽署` : null], ['lessee', [host], null]];
      case 'management':
      case 'letting_mandate':
        return [['mandator', c.owners.map(personName), null], ['mandatary', [host], null]];
      case 'sublease':
        return [['lessor', [host], null], ['lessee', [personName(c.sublessee!)], null]];
    }
  })();
  const seats = BUSINESS_DEFINITIONS[c.kind].seats;
  return byRelation.map(([relation, names, note]) => ({ relation, title: seats.find((s) => s.relation === relation)!.title, names, note }));
}

function termsOf(c: CaseRec, day: (d: SpecDate) => SpecDate): { label: string; value: string }[] {
  const period = (label: string) => (c.termStart && c.termEnd ? [{ label, value: `${day(c.termStart)} 至 ${day(c.termEnd)}` }] : []);
  switch (c.kind) {
    case 'lease':
    case 'sublease':
      return [{ label: '月租金', value: money(c.rent!) }, { label: '押金', value: money(c.deposit!) }, ...period('租期')];
    case 'master_lease':
      return [{ label: '月租金', value: money(c.masterRent) }, ...(c.agreedDeposit ? [{ label: '押金', value: money(c.agreedDeposit) }] : []), ...period('租期')];
    case 'management':
      return [{ label: '管理費', value: `${c.feePercent}%` }, ...period('委託期間')];
    case 'letting_mandate':
      return [{ label: '委託租金', value: money(c.rent) }, { label: '服務報酬', value: money(c.serviceFee) }, ...period('委託期間')];
  }
}

function nextStepOf(rec: ContractRec, signers: ContractDocSigner[], statusLabel: string, host: string): ContractDocView['nextStep'] {
  const current = signers.find((s) => s.status === 'current');
  if (current) return { headline: `等${current.role}簽署`, owner: current.name, tone: 'progress' };
  const item = rec.checklist.find((i) => i.documentType === 'contract')!;
  if (item.status === 'done') return { headline: '已完成，所有簽署人都已簽署', owner: null, tone: 'success' };
  if (item.status === 'ready') return { headline: '可以送簽，還沒送出', owner: host, tone: 'progress' };
  return { headline: `這份文件${statusLabel}`, owner: host, tone: 'neutral' };
}

function docOf(c: CaseRec, rec: ContractRec, day: (d: SpecDate) => SpecDate): ContractDocView {
  const item = rec.checklist.find((i) => i.documentType === 'contract')!;
  const statusLabel = DOCUMENT_STATUS_LABELS[item.status];
  const host = orgName(c.host);
  const signing = rec.signing.map((s) => signerOf(s, day));
  const moveIn = 'moveIn' in c ? c.moveIn : undefined;
  const listing = rec.linkedListing ? LISTINGS.find((l) => l.code === rec.linkedListing) : undefined;
  return {
    id: c.code,
    caseId: c.code,
    caseTitle: unitsPlace(c.units),
    caseKind: c.kind,
    caseName: caseNameOf(c.kind),
    documentName: rec.documentName || contractNameOf(c.kind),
    statusLabel,
    host,
    nextStep: nextStepOf(rec, signing, statusLabel, host),
    parties: partiesOf(c, rec),
    signing,
    facts: [
      { label: '狀態', value: statusLabel },
      { label: '案件種類', value: `${caseNameOf(c.kind)}（${statusPresentation('case', c.state).label}）` },
      { label: '主辦', value: host },
      ...termsOf(c, day),
      ...(moveIn?.status === 'confirmed' ? [{ label: '入住點交', value: `已確認（${day(moveIn.on)}）` }] : []),
    ],
    legalNotice: c.kind === 'master_lease' ? unreviewedNotice(currentTemplate('master_lease')) : null,
    equipment: rec.equipment
      ? rec.equipment.map((e) => {
          const mv = MOVABLES.find((m) => m.code === e.movable)!;
          return { movableId: mv.code, kind: mv.kind, name: mv.name, provider: e.provider, providerLabel: e.provider === 'owner' ? `產權擁有方：${orgName(mv.org)}` : `主辦組織：${host}` };
        })
      : null,
    targets: rec.targets ? rec.targets.map((t) => ({ unit: unitLabel(t.unit), scope: t.scope.map((s) => SCOPE_LABEL[s]) })) : null,
    conditionReport: rec.conditionReportFilled ? '現況確認書：已填' : null,
    listing: listing ? `${listing.status === 'public' ? '公開中' : '已下架'}，月租金 ${listing.terms ? money(listing.terms.rent) : '—'}，${day(listing.publishedOn)} 公開` : null,
    listingId: null,
    listingPublished: false,
    derivedFrom: rec.derivedFrom ? `衍生自已被拒簽的前一份合約：${personName(rec.derivedFrom.rejectedBy)}在 ${day(rec.derivedFrom.rejectedOn)} 拒簽，原因是「${rec.derivedFrom.reason}」` : null,
    linkedDocuments: (rec.linkedDocuments ?? []).map((d) => ({ title: LINKED_DOCUMENT_TITLE[d.type] ?? d.type, statusLabel: DOCUMENT_STATUS_LABELS[d.status] })),
    history: rec.history.map((h) => ({ on: day(h.on), label: HISTORY_LABEL[h.event] })),
    // 示範資料沒有對應的 API，操作區不出現任何操作（#941）
    actions: [],
    currentSigner: null,
    signingRecord: rec.signingRecordDownloadable ? { downloadable: true, label: '簽署紀錄檔可下載' } : { downloadable: false, label: '簽署完成後才有簽署紀錄檔' },
  };
}

/** 有文件頁的案件代號：示範資料裡有合約的案件。 */
export const CONTRACT_DOC_CASES: readonly string[] = CONTRACT_LIST.map((r) => r.case);

/** 看得到這份合約的示範帳號，跟著案件走。 */
export function contractDocAccountsFor(code: string) {
  return CONTRACT_DOC_CASES.includes(code) ? detailAccountsFor(code) : [];
}

/** 一個示範帳號看一份合約；這個帳號看不到那件案件、或案件沒有合約時回 null。日期平移到 today。 */
export function demoContractDoc(email: AccountEmail, code: string, today: SpecDate): ContractDocView | null {
  if (!contractDocAccountsFor(code).some((a) => a.email === email)) return null;
  const c = CASE_LIST.find((x) => x.code === code);
  const rec = CONTRACT_LIST.find((x) => x.case === code);
  if (!c || !rec) return null;
  const offset = offsetForRunDate(today);
  return docOf(c, rec, (d) => shiftDate(d, offset));
}
