import type { CaseState } from '../case-model';
import type { CaseRecord } from '../case-store';
import { getDepositLedger } from '../case-ledger';
import { readCaseEndSource } from '../case-end-source';
import { openRenewalCaseOf, renewalBlock, renewalSourceOf, type RenewalBlock } from '../case-store/renewal';
import { getContract } from '../contracts';
import { addDays, renewalSourceContinuesUntil, renewalStartPassedWhileSigning } from '../contracts/renewal-draft';
import { getDepositCollected } from '../ledger/receipts';
import { effectiveDefaultDays, getRule } from '../my-todo/deadline-rules';
import type { OrgTx } from '../pg/with-tx';
import type { CaseDetailRenewal, CaseDetailView } from './view';

// 案件詳情的續約（#1475，規格 #1471）。只有主辦組織的案件讀這一段：別的組織的成員與承租人讀不到（load.ts 只在主辦組織的分支呼叫）。
// 能不能續約沿用建立續約案件的同一個判斷（renewalBlock），只讀不鎖。

/** 快到期的天數：沿用「我的待辦」的租約將到期（lease-expiring）的預設天數，不另寫一個數字。組織的覆寫還沒有讀取來源，這裡用預設值。 */
const EXPIRING_DAYS = effectiveDefaultDays(getRule('lease-expiring')) ?? 0;

/** 租期迄日前 EXPIRING_DAYS 日內（含迄日當天）或已屆滿。沒有迄日是 false。 */
export function expiringSoon(termEnd: string | null, today: string): boolean {
  return termEnd !== null && today >= addDays(termEnd, -EXPIRING_DAYS);
}

/** 讀這件案件的續約資料。today 是台灣日期。 */
export async function readCaseRenewal(tx: OrgTx, record: CaseRecord, today: string): Promise<CaseDetailRenewal> {
  const selfManagedLease = record.caseKind === 'lease' && record.businessType === 'self_managed';
  let block: RenewalBlock | { code: 'not_self_managed_lease' } | null = { code: 'not_self_managed_lease' };
  let open: Awaited<ReturnType<typeof openRenewalCaseOf>> = null;
  if (selfManagedLease) {
    block = await renewalBlock(tx, { id: record.id, orgId: record.orgId, state: record.state, propertyId: record.propertyId, rentalUnitId: record.rentalUnitId });
    open = await openRenewalCaseOf(tx, record.id);
  }
  const source = await renewalSourceOf(tx, record.id);
  const contract = source && record.currentContractId ? await getContract(tx, record.currentContractId) : null;
  const startDate = record.termStart ?? (contract?.contract_type === 'lease' ? contract.fields.startDate : '');
  return {
    canRenew: block === null,
    blockCode: block?.code ?? null,
    expiringSoon: selfManagedLease && record.state === 'active' && expiringSoon(record.termEnd, today),
    renewalCase: open ? { caseId: open.caseId, state: open.state, startDate: open.termStart } : null,
    renewedFrom: source ? { caseId: source.sourceCaseId, title: source.title, termEnd: source.termEnd } : null,
    phase: source && record.state === 'active' && record.termStart ? (today < record.termStart ? 'awaiting_start' : 'in_term') : null,
    // 舊約延續到哪一天：續約案件那一側用自己的起日與來源案件的迄日；來源案件那一側用進行中續約案件的起日與自己的迄日
    sourceContinuesUntil: source ? renewalSourceContinuesUntil(startDate, source.termEnd) : open?.termStart ? renewalSourceContinuesUntil(open.termStart, record.termEnd) : null,
    startPassedWhileSigning: source !== null && renewalStartPassedWhileSigning({ signing: record.state === 'signing', startDate, today }),
    depositToRecord: source !== null && record.state === 'active' && (await renewalDepositToRecord(tx, record.id, source.sourceCaseId)),
    startDate: source && startDate ? startDate : null,
  };
}

/** 上一件案件已因續約結束而沒有押金轉入，這件案件也還沒登錄押金。契約沒有約定押金時是 false。 */
async function renewalDepositToRecord(tx: OrgTx, caseId: string, sourceCaseId: string): Promise<boolean> {
  if ((await readCaseEndSource(tx, sourceCaseId)) !== 'renewal') return false;
  const ledger = await getDepositLedger(tx, caseId);
  return ledger !== null && ledger.expectedAmount > 0 && (await getDepositCollected(tx, caseId)) === 0;
}

/** 來源案件的下一步：續約案件進行到哪裡。已簽完時分「等起租」與「新租期中」，和續約案件的 phase 同一個界線。 */
function renewalStage(renewalCase: NonNullable<CaseDetailRenewal['renewalCase']>, today: string): string {
  switch (renewalCase.state) {
    case 'draft':
      return '續約進行中：續約契約還是草稿，完成後送簽';
    case 'signing':
      return '續約進行中：續約契約簽署中';
    case 'active':
      return renewalCase.startDate && today < renewalCase.startDate ? `續約已簽約，新租期從 ${renewalCase.startDate} 起算` : '續約已簽約，新租期已開始';
    default:
      return '續約進行中';
  }
}

/**
 * 續約改寫的「下一步」。沒有要改寫時回 null，用原本的下一步。
 * - 來源案件在生效中而且有進行中的續約案件：說明續約進行到哪裡，指向續約案件。
 * - 續約案件在簽署中而起租日已過：提醒簽完後從原訂的起租日起算，要改起租日時先撤回（RENEWAL_START_RULES.startPassedWhileSigning，只提醒）。
 * - 續約案件沒有押金轉入（#1557）：提醒把已經收過的押金登錄在這件案件，登錄之後消失。只提醒，不擋案件的狀態（ADR-0016 決議 5）。
 */
export function renewalNextStep(state: CaseState, renewal: CaseDetailRenewal, today: string): CaseDetailView['nextStep'] | null {
  if (renewal.startPassedWhileSigning && renewal.startDate) {
    return {
      headline: `起租日 ${renewal.startDate} 已過，雙方還沒簽完。簽完後新契約從 ${renewal.startDate} 起算；要改起租日時，先撤回，改好再重新送簽`,
      owner: null,
      tone: 'warning',
    };
  }
  if (state === 'active' && renewal.depositToRecord) {
    return { headline: '上一件案件沒有押金轉入。已經收過的押金，必須在這件案件登錄', owner: null, tone: 'warning' };
  }
  if (state === 'active' && renewal.renewalCase) {
    return { headline: renewalStage(renewal.renewalCase, today), owner: null, tone: 'progress', linkCaseId: renewal.renewalCase.caseId };
  }
  return null;
}
