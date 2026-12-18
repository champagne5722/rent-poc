import { CONDITION_ANNEX_NUMBER, CONDITION_ANNEX_TITLE } from '../master-lease-annex';
import { REPAIR_ANNEX_TITLE } from '../master-lease-annex/repair';
import type { ConditionAnnex, RepairAnnex } from '../master-lease-annex/types';

// 包租契約書附件一與附件三的畫面資料形狀（#862）。
// 畫面吃這個形狀；資料目前來自示範資料（demo.ts），之後來自合約欄位（fields.conditionAnnex、fields.repairAnnex）。

export type AnnexKind = 'condition' | 'repair';

export const ANNEX_KINDS: readonly AnnexKind[] = ['condition', 'repair'];

export const isAnnexKind = (value: string): value is AnnexKind => (ANNEX_KINDS as readonly string[]).includes(value);

export interface ContractAnnexView {
  /** 網址上的代號。示範資料用案件代號，資料庫接上後換成合約的 ID。 */
  id: string;
  caseId: string;
  caseTitle: string;
  documentName: string;
  kind: AnnexKind;
  /** 附件一、附件三。 */
  number: string;
  /** 官方的附件標題。 */
  title: string;
  /** 簽章欄的簽署人，照官方的簽章欄。 */
  signers: readonly string[];
  statusLabel: string;
  host: string;
  lessorName: string;
  operatorName: string;
  /** 契約書的立約日（YYYY-MM-DD）。還沒有時是 null，附件三印底線。 */
  contractDate: string | null;
  /** 只有草稿可以改寫（data-model 2.2：送簽之後內容凍結）。 */
  editable: boolean;
  /** 不能改寫時的說明。 */
  lockedReason: string | null;
  conditionAnnex: ConditionAnnex;
  repairAnnex: RepairAnnex;
  facts: { label: string; value: string }[];
}

export const ANNEX_META: Record<AnnexKind, { number: string; title: string; signers: readonly string[] }> = {
  condition: { number: CONDITION_ANNEX_NUMBER, title: CONDITION_ANNEX_TITLE, signers: ['出租人', '包租業', '租賃住宅管理人員'] },
  repair: { number: '附件三', title: REPAIR_ANNEX_TITLE, signers: ['出租人'] },
};

export const ANNEX_LOCKED_REASON = '這份附件已隨契約書送簽，內容固定，不能改寫。契約書被拒簽之後，複製為新草稿才能重新填寫。';
