// 委託管理契約範本 v3 的條文（MIL-238）。
//
// 依內政部「租賃住宅委託管理定型化契約應記載及不得記載事項」撰寫（108 年 9 月 5 日台內地字第 1080264470 號公告，
// 108 年 12 月 1 日生效）。公告原文見 docs/research/asset-mgmt-platform/legal-sources/management-notice-text.md。
// 條號與公告的點次一一對應：第 N 條就是應記載事項第 N 點，公告內「第 X 點」的引用改寫成「第 X 條」。
//
// 不得記載事項五點不另成條文，而是用測試守住：條文不得含這五種記載，並且正面寫出相反的約定（見測試）。
// 自由填寫的「其他約定事項」放在第十四條，條文先寫提示，欄位值另用 `prohibitedPointsIn` 檢查。
// 範本 v3 是未經法務審閱的版本（legalReviewed=false），正式金鑰下無法送簽。
//
// 當事人稱謂照公告原文：委託人與受託人，文件上不印「甲方」「乙方」。
// 只有純函式與字串（不碰 fs / pdf-lib），所以 client 端的 wizard 也能引用，PDF 與確認頁吃同一份。

import { blank, fmtDate, fmtMoney } from './contract-clauses';
import {
  items,
  managerContactLine,
  numberClauses,
  paragraphs,
  partyContactLine,
  type ClauseSpec,
  type NoticeClause,
} from './lease-family-clauses';
import { partyLabels } from './labels';
import type { MandateItem } from './mandate-schedule';
import {
  MANAGEMENT_FIXED_ITEMS,
  MANAGEMENT_FIXED_ITEM_CODES,
  MANAGEMENT_OPTIONAL_ITEMS,
  MANAGEMENT_OPTIONAL_ITEM_CODES,
  UNFILLED_TEXT,
  closesManagementBlanks,
  mandatorChoiceRequired,
  allUnitsVerified,
  coOwnedUnitIds,
  listNames,
  selectedOptionalItems,
  unitMarkOf,
  unitMarkText,
  unitRangeText,
} from './management-notice';
import type { ElectronicNoticeConsent, ManagementContractFields, ManagementFeePayMethod } from './types';
import { isProxyMandator, mandatorConsentForClause } from './mandator-notice-choice';

const LABELS = partyLabels('management');
const A = LABELS.partyA; // 委託人
const B = LABELS.partyB; // 受託人

/** 審閱期間至少三日（公告應記載事項第一點）。 */
export const MIN_REVIEW_DAYS = 3;

/** 代收租金或押金後，最遲幾日內交付委託人（公告應記載事項第九點第一項第七款）。 */
export const MAX_DELIVERY_DAYS = 30;

/**
 * 契約全文提供給委託人的日期（YYYY-MM-DD，台北日期）。沒有交付日時留底線。
 * 取自合約的 review_delivered_on（MIL-242），與送簽的審閱期閘門是同一個欄位，不再讀 `fields` 裡的值。
 */
function reviewDateText(deliveredOn: string | null | undefined): string {
  return fmtDate(deliveredOn ?? '');
}

const FEE_PAY_METHOD_TEXT: Record<ManagementFeePayMethod, (f: ManagementContractFields) => string> = {
  cash: () => '現金繳付',
  deduct_from_rent: () => '於代為收取之租金內扣付',
  transfer: (f) => {
    const t = f.managementTerms ?? {};
    return `轉帳繳付：金融機構：${blank(t.feeBankName)}，戶名：${blank(t.feeAccountName)}，帳號：${blank(t.feeAccountNo)}`;
  },
  other: (f) => `其他：${blank(f.managementTerms?.feeOtherNote)}`,
};

function feePayMethodsText(f: ManagementContractFields): string {
  const chosen = f.managementTerms?.feePayMethods ?? [];
  const order: ManagementFeePayMethod[] = ['cash', 'deduct_from_rent', 'transfer', 'other'];
  const lines = order.filter((m) => chosen.includes(m)).map((m) => FEE_PAY_METHOD_TEXT[m](f));
  return lines.length > 0 ? lines.join('；') : UNFILLED_TEXT;
}

function daysText(days: number | null | undefined): string {
  return days == null ? '＿＿' : String(days);
}

/** 選配項目一目：目次、名稱、委託與否。收取租金與押金另寫交付方式。 */
function optionalItemLines(f: ManagementContractFields): string[] {
  const chosen = selectedOptionalItems(f);
  const t = f.managementTerms ?? {};
  return MANAGEMENT_OPTIONAL_ITEM_CODES.map((code, index) => {
    const on = chosen.includes(code);
    let line = `${index + 1}、${MANAGEMENT_OPTIONAL_ITEMS[code]}：${on ? '委託' : '不委託'}`;
    if (on && code === 'rent_collection') line += `，交付方式：${blank(t.rentDeliveryNote)}`;
    if (on && code === 'deposit_collection') line += `，交付方式：${blank(t.depositDeliveryNote)}`;
    return `${line}。`;
  });
}

/** 一方對電子通知的同意。email 是契約記載的電子郵件信箱。 */
function consentText(title: string, email: string, consent: ElectronicNoticeConsent | undefined): string {
  const agree = (on: boolean | undefined) => (on ? '同意' : '不同意');
  return `${title}${agree(consent?.email)}以本契約所記載之電子郵件信箱（${blank(email)}）、${agree(consent?.platform)}以平台站內通知，作為書面通知。`;
}

/**
 * 委託人對電子通知的同意（第十三點）。範本 v6 起（#1321）只認委託人本人的選擇：
 * 還沒選不印同意也不印不同意；代辦帳號收不到平台的信，寫以郵寄通知。v5 以下照勾選印，條文不變（ADR-0005）。
 */
function mandatorConsentText(f: ManagementContractFields): string {
  if (!mandatorChoiceRequired(f)) return consentText(`${A}`, f.mandatorEmail, f.managementTerms?.electronicNotice?.mandator);
  if (isProxyMandator(f)) return `${A}未約定以電子方式收受通知，${B}對${A}之通知以郵寄為之。`;
  const choice = mandatorConsentForClause(f);
  return choice ? consentText(`${A}`, f.mandatorEmail, choice) : `${A}尚未選擇是否同意以電子方式收受通知。`;
}

function specs(f: ManagementContractFields, mandateItems: readonly MandateItem[], reviewDeliveredOn: string | null | undefined): ClauseSpec[] {
  const t = f.managementTerms ?? {};
  const chosenOptional = selectedOptionalItems(f);
  const reviewDays = t.reviewDays ?? MIN_REVIEW_DAYS;
  const feeUnit = t.feePeriodMonths == null ? UNFILLED_TEXT : t.feePeriodMonths === 1 ? '月' : `期（${t.feePeriodMonths}個月）`;
  const feeDayUnit = t.feePeriodMonths == null ? UNFILLED_TEXT : t.feePeriodMonths === 1 ? '月' : '期';
  const feeAmount =
    f.feeMode == null || f.feeValue == null
      ? UNFILLED_TEXT
      : f.feeMode === 'rent_percentage'
        ? `委託管理標的月租金額百分之 ${f.feeValue}`
        : fmtMoney(f.feeValue);
  const verified = allUnitsVerified(f, mandateItems);
  const coOwned = coOwnedUnitIds(f);
  const coOwnedNames = coOwned.map((id) => mandateItems.find((item) => item.propertyId === id)?.propertyName ?? id);

  return [
    // 應記載事項第一點：契約審閱期間
    {
      title: '契約審閱期間',
      body: paragraphs(
        `租賃住宅委託管理契約（以下簡稱本契約）全文於 ${reviewDateText(reviewDeliveredOn)}提供予${A}，經${A}攜回審閱 ${reviewDays} 日。契約審閱期間至少三日。`,
      ),
    },
    // 應記載事項第二點：委託管理標的
    {
      title: '委託管理標的',
      body: paragraphs(
        '租賃住宅標示：',
        mandateItems.length > 0
          ? items(mandateItems.map((item) => unitMarkText(item, unitMarkOf(f, item.propertyId), closesManagementBlanks(f))))
          : '尚未列入委託標的清單。',
        '委託管理範圍：',
        mandateItems.length > 0
          ? items(mandateItems.map((item) => `${item.propertyName}：${unitRangeText(unitMarkOf(f, item.propertyId))}。`))
          : '尚未列入委託標的清單。',
        '租賃附屬設備：除另有附屬設備清單外，詳如附件「委託管理標的現況確認書」。',
      ),
    },
    // 應記載事項第三點：委託管理期間
    {
      title: '委託管理期間',
      body: `委託管理期間自 ${fmtDate(f.termStart)}起至 ${fmtDate(f.termEnd)}止。`,
    },
    // 應記載事項第四點：報酬約定及給付
    {
      title: '報酬約定及給付',
      body: paragraphs(
        `${A}應按${feeUnit}給付報酬予${B}；其報酬為${feeAmount}，${A}應於每${feeDayUnit} ${t.feePayDay != null ? t.feePayDay : '＿＿'} 日前給付，非有正當理由不得拖延或拒絕，${B}於委託管理期間非有正當理由亦不得要求調漲報酬。`,
        `前項報酬給付方式：${feePayMethodsText(f)}。`,
      ),
    },
    // 應記載事項第五點：委託管理項目
    {
      title: '委託管理項目',
      body: paragraphs(
        `委託管理期間，${B}代為管理項目如下：`,
        items([
          ...MANAGEMENT_FIXED_ITEM_CODES.map((code) => `${MANAGEMENT_FIXED_ITEMS[code]}。`),
          `其他項目：${chosenOptional.length > 0 ? '經勾選者為委託項目，未勾選者不在委託之列。' : '均不委託。'}`,
        ]),
        optionalItemLines(f).join('\n'),
        `未列於委託管理項目之事項，${B}非經${A}書面同意，不得為之。`,
      ),
    },
    // 應記載事項第六點：違反使用限制之處理
    {
      title: '違反使用限制之處理',
      body: `委託管理標的係供居住使用，承租人如有變更用途、未遵守公寓大廈規約或其他住戶應遵行事項，違法使用、存放有爆炸性或易燃性物品，影響公共安全、公共衛生或居住安寧，${B}應予制止，並即向${A}報告及提出處理方式之建議。`,
    },
    // 應記載事項第七點：修繕之處理
    {
      title: '修繕之處理',
      body: paragraphs(
        `委託管理標的經租賃契約約定由${A}負責修繕者，得委由${B}修繕；其費用，由${A}負擔。`,
        `委託管理標的經租賃契約約定由承租人負責修繕及負擔費用者，得由${B}代為督促之；承租人對於應負責修繕之項目或費用有爭執時，${B}應代為協調。`,
      ),
    },
    // 應記載事項第八點：委託人之義務及責任
    {
      title: '委託人之義務及責任',
      body: paragraphs(
        `${A}應據實提供附件之委託管理標的現況確認書相關資訊，並確保合於租賃契約所約定居住使用之狀態。`,
        `簽訂本契約時，${A}應出示有權委託管理本租賃住宅之證明文件、國民身分證或其他足資證明身分之文件，供${B}核對；如有同意${B}代為收取租金、押金者，並應提供交付之方式。`,
        `簽訂本契約時，${A}應向${B}說明租賃契約約定應由${A}負責修繕之項目、範圍、有修繕必要時之聯絡方式及其他相關事項；簽訂本契約後，${A}並應以書面方式告知承租人本契約相關事項。`,
        ...(verified ? [`${A}已出示有權委託管理之證明文件，${B}已核對。`] : []),
        ...(coOwned.length > 0
          ? [`${listNames(coOwnedNames)}為共有之租賃住宅，${A}依民法第八百二十條第一項經共有人同意，委託${B}管理。`]
          : []),
      ),
    },
    // 應記載事項第九點：受託人之義務及責任
    {
      title: '受託人之義務及責任',
      body: paragraphs(
        `委託管理期間，${B}之義務如下：`,
        items([
          `應出示租賃住宅服務業登記證影本，供${A}核對。`,
          '應負責督促承租人以善良管理人之注意，保管、使用租賃住宅。',
          `依第五條第（一）款規定，代為執行屋況與設備點交者，應於租賃期間屆滿或租賃契約提前終止時，先行協助結算相關費用、製作代收代付清單、結算承租人於租賃期間應繳未繳之費用與協助執行屋況及附屬設備點交，並通知${A}將扣除未繳費用之賸餘押金返還承租人。`,
          `依第五條第（三）款規定，代為向承租人催收（繳）租金及相關費用者，應於繳款期限屆滿後 ${daysText(t.dunningDays)} 日內催收（繳）。`,
          `依第五條第（四）款或第（八）款第 5 目規定，代為辦理日常修繕維護或清潔事務者，應製作執行紀錄，提供${A}查詢或取閱。`,
          '依第五條第（五）款規定，代為協調處理租賃糾紛者，應包括承租人使用委託管理標的之糾紛。',
          `依第五條第（八）款第 1 目或第 2 目規定，代為收取租金或押金者，應按約定交付方式，於代為收取之日起 ${daysText(t.deliveryDays)} 日（不得超過三十日）內交付${A}。但委任雙方另訂有保管約定者，依其約定。`,
          `依第五條第（八）款第 3 目規定，代為管理押金者，除於租賃關係消滅時，抵充承租人因租賃契約所生之債務外，不得動支，並應於承租人返還委託管理標的時，經${A}同意後，代為返還押金或抵充債務後之賸餘押金予承租人。`,
          `應於收受${A}之有關報酬或文件時，開立統一發票或掣給收據。`,
          `應配合${A}申請減徵稅捐需要，提供相關證明。`,
          '不得委託他代管業執行租賃住宅管理業務。',
        ]),
        `因可歸責於${B}之事由而違反前項各款規定，致${A}受有損害者，應負賠償責任。`,
      ),
    },
    // 應記載事項第十點：租賃住宅返還之處理
    {
      title: '租賃住宅返還之處理',
      body: paragraphs(
        `委託管理標的之租賃關係消滅時，${B}應即結算相關費用，督促承租人將租賃住宅返還${A}，並遷出戶籍或其他登記。`,
        `因可歸責於${B}之事由而違反前項規定，致${A}受有損害者，應負賠償責任。`,
      ),
    },
    // 應記載事項第十一點：委託人提前終止契約
    {
      title: '委託人提前終止契約',
      body: paragraphs(
        `委託管理期間有下列情形之一者，${A}得提前終止本契約：`,
        items([
          `${B}違反第九條第一項第六款代為協調處理租賃糾紛之規定，經${A}定相當期間催告，仍不於期限內處理。`,
          `${B}違反第九條第一項第七款依期限交付代為收取之租金或押金之規定，經${A}定相當期間催告，仍不於期限內交付。`,
          `${B}違反第九條第一項第十一款規定，委託他代管業執行租賃住宅管理業務。`,
          '委託管理標的之租賃關係消滅。',
          '委託管理標的全部滅失，或一部滅失且其存餘部分難以繼續居住。',
          `${B}經主管機關撤銷、廢止許可或租賃住宅服務業登記。`,
        ]),
      ),
    },
    // 應記載事項第十二點：受託人提前終止契約
    {
      title: '受託人提前終止契約',
      body: paragraphs(
        `委託管理期間有下列情形之一者，${B}得提前終止本契約：`,
        items([
          `因${A}違反第七條第一項、第八條第一項或第三項後段規定，致${B}無法繼續管理委託標的。`,
          '委託管理標的之租賃關係消滅且已完成第十條第一項規定事項。',
        ]),
      ),
    },
    // 應記載事項第十三點：履行本契約之通知
    {
      title: '履行本契約之通知',
      body: paragraphs(
        '除本契約另有約定外，委任雙方相互間之通知，以郵寄為之者，應以本契約所記載之地址為準；如因地址變更未告知他方，致通知無法到達時，以第一次郵遞之日期推定為到達日。',
        '前項之通知得經委任雙方約定以電子郵件信箱或平台站內通知，以文字顯示方式為之。',
        mandatorConsentText(f),
        consentText(`${B}`, f.mandataryEmail, t.electronicNotice?.mandatary),
        '同意電子通知者，通知內容應完整呈現並得於日後取出供查驗，並得隨時以書面通知他方停止採用電子通知。',
      ),
    },
    // 應記載事項第十四點：契約及相關附件效力
    {
      title: '契約及相關附件效力',
      body: paragraphs(
        '本契約以電子文件方式作成，自委任雙方完成電子簽署之日（簽約日）起生效，委任雙方各自留存一份電子檔，效力與契約正本相同。',
        `${B}之廣告及相關附件視為本契約之一部分。`,
        `其他約定事項，應依相關法令規定辦理，且不得牴觸本契約各條之約定：${f.extra && f.extra.trim() ? f.extra.trim() : '無。'}`,
      ),
    },
    // 應記載事項第十五點：當事人及相關人員基本資料
    {
      title: '當事人及相關人員基本資料',
      body: paragraphs(
        '本契約應記載當事人、租賃住宅管理人員及其基本資料如下：',
        items([
          partyContactLine(`${A}之`, { name: f.mandatorName, email: f.mandatorEmail }, f.mandatorContact ?? {}, false),
          partyContactLine(
            `${B}之`,
            { name: f.mandatary?.entityName || f.mandataryName, email: f.mandataryEmail },
            f.mandatary ?? {},
            true,
          ),
          managerContactLine('租賃住宅管理人員之', f.manager ?? {}),
        ]),
      ),
    },
  ];
}

/**
 * 條文：標題已含條號，並帶公告的點次。欄位進、條文出。
 * @param mandateItems 委託標的清單。標示與委託管理範圍逐一列出清單的租賃單位，沒有帶時條文印「尚未列入委託標的清單」。
 * @param reviewDeliveredOn 交付契約全文的日期（合約的 review_delivered_on）。第一條印它，沒有時留底線。
 * 沒有選用條款，也沒有範本以外的結尾條款：其他約定事項收在第十四條，所以條號永遠與公告的點次相同。
 */
export function buildManagementNoticeClauses(
  fields: ManagementContractFields,
  mandateItems: readonly MandateItem[] = [],
  reviewDeliveredOn?: string | null,
): NoticeClause[] {
  return numberClauses(specs(fields, mandateItems, reviewDeliveredOn), '應記載事項');
}
