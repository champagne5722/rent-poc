import type { ContractDatePrint } from '../master-lease-annex/contract-date';
import { CONDITION_ANNEX_NUMBER, CONDITION_ANNEX_TITLE } from '../master-lease-annex';
import { REPAIR_ANNEX_TITLE } from '../master-lease-annex/repair';
import type { AnnexSigningMethod, ConditionAnnex, RepairAnnex } from '../master-lease-annex/types';

// 包租契約書附件一與附件三的畫面資料形狀（#862）。
// 畫面吃這個形狀；資料來自資料庫的合約欄位（from-contract.ts：fields.conditionAnnex、fields.repairAnnex）。

export type AnnexKind = 'condition' | 'repair';

export const ANNEX_KINDS: readonly AnnexKind[] = ['condition', 'repair'];

export const isAnnexKind = (value: string): value is AnnexKind => (ANNEX_KINDS as readonly string[]).includes(value);

export interface ContractAnnexView {
  /** 網址上的代號：合約的 ID。 */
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
  /** 簽署方式，決定簽署欄印哪一句日期（照合約的 signing_method）。null 是還沒選，畫面說明選好之後才定（#1137）。 */
  signingMethod: AnnexSigningMethod | null;
  host: string;
  lessorName: string;
  operatorName: string;
  /** 契約書的立約日（YYYY-MM-DD）。還沒有時是 null，附件三印底線。 */
  contractDate: string | null;
  /**
   * 包租契約書範本 v5 起的簽約日（#1315）：線上與還沒選是電子簽署完成之日，紙本是立約日。
   * 有值時附件三本文與兩份附件的簽署欄照它印；v4 以下是 null，照舊。
   */
  contractDatePrint: ContractDatePrint | null;
  /** 只有草稿可以改寫（data-model 2.2：送簽之後內容凍結）。 */
  editable: boolean;
  /** 不能改寫時的說明。 */
  lockedReason: string | null;
  /** 範本還沒經法務審閱時，畫面要寫的標示，和 PDF 每頁印的是同一句（unreviewedNotice）。已審閱是 null。 */
  legalNotice: string | null;
  conditionAnnex: ConditionAnnex;
  repairAnnex: RepairAnnex;
  facts: { label: string; value: string }[];
}

export const ANNEX_META: Record<AnnexKind, { number: string; title: string; signers: readonly string[] }> = {
  condition: { number: CONDITION_ANNEX_NUMBER, title: CONDITION_ANNEX_TITLE, signers: ['出租人', '包租業', '租賃住宅管理人員'] },
  repair: { number: '附件三', title: REPAIR_ANNEX_TITLE, signers: ['出租人'] },
};

export const ANNEX_LOCKED_REASON = '這份附件已隨契約書送簽，內容固定，不能改寫。撤回或拒簽之後，複製為新草稿才能重新填寫。';

/** 草稿，但登入者沒有編輯草稿的權限（#1195）。 */
export const ANNEX_NO_EDIT_REASON = '你沒有編輯草稿的權限，只能查看內容。';

/** 文件頁「附件」區段的兩列：附件一、附件三。附件二由契約帶出，不在這裡。 */
export const ANNEX_LINKS: readonly { kind: AnnexKind; label: string }[] = ANNEX_KINDS.map((kind) => ({
  kind,
  label: `${ANNEX_META[kind].number}　${ANNEX_META[kind].title}`,
}));
