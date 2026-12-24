// 合約條款區的全文與條號（規格 §12、ADR-0005）。
//
// 條款文字寫死於範本（參考台灣住宅租賃定型化契約精神簡化），房東只編輯欄位；
// 逐約彈性＝可編輯欄位＋勾選的選用條款＋自由文字的「其他約定事項」。
// 這裡只有純函式與字串（不碰 fs / pdf-lib），所以 client 端的 wizard 也能引用：
// src/lib/pdf.ts 排 PDF 條款區、wizard 顯示條號與確認頁摘要，都吃這一份，避免兩邊條號各算各的。

import { clauseSnapshots } from './clause-library';
import { contractEquipmentAnnex, formatEquipmentItem } from './equipment';
import { buildLeaseNoticeContractClauses } from './lease-notice/clauses';
import { TERMS, documentNameAtVersion, partyLabels, usesStatutoryTitles, type ContractType } from './labels';
import type { SigningMethod } from './signing-module/provider';
import type { LeaseContractFields, RightsScope, TemplateBinding } from './types';

export interface ContractClause {
  /** 已含條號，例如「第八條　寵物飼養」。 */
  title: string;
  body: string;
}

/** 勾選的選用條款插在這幾條之後、「其他約定事項」之前。範本 v5 起多一條「契約審閱期」排在第一條（MIL-242）。 */
const LEADING_CLAUSE_COUNT = 7;

function leadingClauseCount(binding: TemplateBinding): number {
  return LEADING_CLAUSE_COUNT + (usesReviewClause(binding) ? 1 : 0);
}

const CN_DIGITS = ['一', '二', '三', '四', '五', '六', '七', '八', '九'] as const;

/** 條號的中文數字。範本九條＋選用條款最多五條，住宅包租與轉租範本依公告到二十四條，九十九以內夠用。 */
export function clauseNumeral(n: number): string {
  if (n < 10) return CN_DIGITS[n - 1];
  if (n < 20) return n === 10 ? '十' : `十${CN_DIGITS[n - 11]}`;
  const tens = `${CN_DIGITS[Math.floor(n / 10) - 1]}十`;
  return n % 10 === 0 ? tens : `${tens}${CN_DIGITS[(n % 10) - 1]}`;
}

/**
 * 這份合約綁的範本版本。
 * 沒綁版本的早期合約（MIL-26 之前）視為 v1：當時平台就只有 v1，條文照 v1 產出。
 * 注意這裡的預設值與 upgradeNotice() 的 0 不同——那邊是為了讓沒綁版本的草稿也看得到升版提示。
 */
export function boundTemplateVersion(binding: TemplateBinding): number {
  return binding.templateVersion ?? 1;
}

/**
 * 附屬設備條文是否改為引用附件（範本 v2 起，ADR-0008）。
 * v1 的合約與草稿仍在本文列舉品項，平台改版不回溯影響既有合約；要換成 v2 得走 wizard 的升版重建。
 */
export function usesEquipmentAnnex(binding: TemplateBinding): boolean {
  return boundTemplateVersion(binding) >= 2;
}

/** 租賃合約範本從這個版本起，在「租賃標的」條印出租人的權利範圍（MIL-226）。 */
export const RIGHTS_SCOPE_SINCE_VERSION = 4;

/** 這份合約是否印權利範圍。v3 以下的合約與已簽的合約條文不變，有欄位也不印。 */
export function usesRightsScope(binding: TemplateBinding): boolean {
  return boundTemplateVersion(binding) >= RIGHTS_SCOPE_SINCE_VERSION;
}

/** 租賃合約範本從這個版本起，第一條是契約審閱期（MIL-242，公告應記載事項第 1 點）。v4 以下的合約條文不變。 */
export const REVIEW_CLAUSE_SINCE_VERSION = 5;

/** 租賃合約範本從這個版本起，條文依內政部公告逐點撰寫（#1335，lease-notice/clauses.ts）。v6 以下的合約條文不變。 */
export const LEASE_NOTICE_SINCE_VERSION = 7;

/** 這份合約是否用公告逐點的條文、選擇項目與公告的送簽檢查。 */
export function usesLeaseNotice(binding: TemplateBinding): boolean {
  return boundTemplateVersion(binding) >= LEASE_NOTICE_SINCE_VERSION;
}

/** 這份合約是否印契約審閱期條文。已建立與已完成的 v4 以下合約不因平台改版而改變。 */
export function usesReviewClause(binding: TemplateBinding): boolean {
  return boundTemplateVersion(binding) >= REVIEW_CLAUSE_SINCE_VERSION;
}

/**
 * 契約審閱期條文的「交付」一句：契約全文於哪一天提供予承租人。沒有交付日回空字串，條文不印這一句。
 * 租賃、轉租與委託管理用同一個欄位（合約的 review_delivered_on），條文的日期與送簽的閘門是同一個值。
 * @param deliveredOn 交付日（YYYY-MM-DD，台北日期）。
 */
export function reviewDeliveryText(recipient: string, deliveredOn: string | null | undefined): string {
  return deliveredOn ? `本契約全文於 ${fmtDate(deliveredOn)}提供予${recipient}。` : '';
}

/** 權利範圍的文字：全部，或謄本寫法的「N分之M」。 */
export function rightsScopeText(scope: RightsScope): string {
  return scope.kind === 'whole' ? '全部' : `${scope.den}分之${scope.num}`;
}

/**
 * 這份合約的文件是否印法定稱謂（出租人、承租人等）與法定文件名（MIL-204）。
 * 綁的範本版本在 `STATUTORY_TITLES_SINCE_VERSION` 以上才是。
 * 以下的合約（含沒綁版本的早期合約）維持「甲方」「乙方」的原文，已建立與已完成的合約不因平台改版而改變。
 */
export function documentUsesStatutoryTitles(contractType: ContractType, binding: TemplateBinding): boolean {
  return usesStatutoryTitles(contractType, boundTemplateVersion(binding));
}

/** 這份合約的文件標題用的法定文件名：依綁的範本版本，改名前的版本維持舊名（#586）。 */
export function documentNameOfBound(contractType: ContractType, binding: TemplateBinding): string {
  return documentNameAtVersion(contractType, boundTemplateVersion(binding));
}

/**
 * 條文裡當事人的稱呼：新版範本是法定稱謂，舊版範本是「甲方」「乙方」。
 * 租賃合約 v3 起：甲方＝出租人，乙方＝承租人。
 */
export function leaseClauseTerms(binding: TemplateBinding): { a: string; b: string } {
  if (!documentUsesStatutoryTitles('lease', binding)) return { a: TERMS.partyA, b: TERMS.partyB };
  const { partyA, partyB } = partyLabels('lease');
  return { a: partyA, b: partyB };
}

export function fmtMoney(n: number | null): string {
  return n == null ? '＿＿＿＿' : `新臺幣 ${n.toLocaleString('zh-TW')} 元整`;
}

export function fmtDate(d: string): string {
  if (!d) return '＿＿年＿＿月＿＿日';
  const [y, m, day] = d.split('-');
  return `${y} 年 ${m} 月 ${day} 日`;
}

/** 空欄位在合約上留底線，不留空白 */
export function blank(s: string | null | undefined): string {
  return s && s.trim() ? s : '＿＿＿＿＿＿';
}

/**
 * 附屬設備條文。
 * v2（ADR-0008）：不在本文列舉品項，改引用附件頁，逐列的修繕責任與備註都在附件上。
 * v1：維持原本在本文列舉品項的寫法，既有合約與草稿的產出不因平台改版而改變。
 */
function equipmentClauseBody(f: LeaseContractFields): string {
  const { b } = leaseClauseTerms(f);
  if (!usesEquipmentAnnex(f)) {
    const items = contractEquipmentAnnex(f).map(formatEquipmentItem);
    return items.length > 0
      ? `本房屋現有附屬設備如下：${items.join('、')}。${b}應以善良管理人之注意義務使用，如因可歸責於${b}之事由致損壞，應負修繕或賠償責任。`
      : '本房屋無附屬設備。';
  }
  return contractEquipmentAnnex(f).length > 0
    ? `本房屋附屬設備詳如附件「附屬設備清單」。${b}應以善良管理人之注意義務使用，如因可歸責於${b}之事由致損壞，應依該附件所載修繕責任歸屬負修繕或賠償責任。`
    : '本房屋無附屬設備。';
}

/** 範本 v5 的第一條。形狀與轉租合約的第一條相同（公告應記載事項第 1 點）。範本的條文是待法務確認的版本。 */
function reviewClause(f: LeaseContractFields, deliveredOn: string | null | undefined): ContractClause {
  const { a, b } = leaseClauseTerms(f);
  const body = [
    `本契約於${b}簽署前，${b}得攜回審閱，契約審閱期間至少三日。`,
    `${a}不得要求${b}拋棄審閱期間。`,
    reviewDeliveryText(b, deliveredOn),
  ]
    .filter((line) => line !== '')
    .join('\n');
  return { title: '契約審閱期', body };
}

function leadingClauses(f: LeaseContractFields, deliveredOn: string | null | undefined): ContractClause[] {
  const { a, b } = leaseClauseTerms(f);
  return [
    ...(usesReviewClause(f) ? [reviewClause(f, deliveredOn)] : []),
    {
      title: '租賃標的',
      body: `${a}將其所有之房屋（下稱本房屋）出租予${b}使用。本房屋座落於：${blank(
        f.propertyAddress
      )}（${blank(f.propertyName)}），型態為${blank(f.propertyType)}${
        f.propertySize != null ? `，面積約 ${f.propertySize} 坪` : ''
      }。${usesRightsScope(f) && f.rightsScope ? `${a}就本房屋之權利範圍為${rightsScopeText(f.rightsScope)}。` : ''}`,
    },
    {
      title: '租賃期間',
      body: `租賃期間自 ${fmtDate(f.startDate)} 起至 ${fmtDate(f.endDate)} 止。`,
    },
    {
      title: '租金約定',
      body: `每月租金為 ${fmtMoney(f.rent)}。${b}應於每月${
        f.payDay != null ? ` ${f.payDay} ` : '＿＿'
      }日前給付，不得藉任何理由拖延或拒絕。`,
    },
    {
      title: '押金',
      body: `押金為 ${fmtMoney(
        f.deposit
      )}。${b}應於簽訂本契約時一次支付予${a}。租期屆滿或租賃契約終止時，${b}返還房屋且無欠繳費用及損害賠償情事者，${a}應無息返還押金。`,
    },
    {
      title: '附屬設備',
      body: equipmentClauseBody(f),
    },
    {
      title: '使用約定',
      body: `${b}應以善良管理人之注意義務保管使用本房屋，不得供非法使用或存放危險物品，未經${a}書面同意不得將本房屋全部或一部轉租、出借予他人使用。`,
    },
    {
      title: '契約終止與返還',
      body: `租期屆滿時，本契約即行終止，${b}應即日將本房屋回復原狀返還${a}，不得藉詞推諉或主張任何權利。`,
    },
  ];
}

function trailingClauses(f: LeaseContractFields): ContractClause[] {
  return [
    {
      title: '其他約定事項',
      body: f.extra && f.extra.trim() ? f.extra.trim() : '無。',
    },
    {
      title: '契約份數與效力',
      body: '本契約以電子文件方式作成並經雙方電子簽署後生效，雙方各自留存電子檔，效力與書面契約相同。',
    },
  ];
}

/**
 * 合約條款區的完整條文（含條號）。
 * @param reviewDeliveredOn 交付契約全文的日期（合約的 review_delivered_on）。範本 v5 起的審閱期條文印它，沒有時不印那一句。
 * @param signingMethod 範本 v7 起，效力條依簽署方式寫作成方式，其他條文相同。沒有帶時是線上。v6 以下不看。
 * 選用條款一律用合約自己的快照，不回頭查平台條款庫。v6 以下勾了幾條，後面的條號就往後推幾號；v7 收在第二十一條，條數不變。
 */
export function buildContractClauses(fields: LeaseContractFields, reviewDeliveredOn?: string | null, signingMethod?: SigningMethod): ContractClause[] {
  if (usesLeaseNotice(fields)) return buildLeaseNoticeContractClauses(fields, { reviewDeliveredOn, signingMethod });
  const optional = clauseSnapshots(fields).map((clause) => ({ title: clause.title, body: clause.body }));
  return [...leadingClauses(fields, reviewDeliveredOn), ...optional, ...trailingClauses(fields)].map((clause, index) => ({
    title: `第${clauseNumeral(index + 1)}條　${clause.title}`,
    body: clause.body,
  }));
}

/** 「其他約定事項」現在是第幾條（wizard 的欄位標籤要跟著勾選數量走）。 */
export function extraClauseLabel(binding: TemplateBinding): string {
  if (usesLeaseNotice(binding)) return '第二十一條';
  return `第${clauseNumeral(leadingClauseCount(binding) + clauseSnapshots(binding).length + 1)}條`;
}
