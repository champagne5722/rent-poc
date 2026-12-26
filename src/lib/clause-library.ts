// 平台維護的範本與選用條款庫（ADR-0005、規格 §12）。
//
// 這裡的內容是「平台資料」而非使用者資料：PoC 用程式內常數表達，維護介面屬 Admin 後台（範圍外）。
// 兩者都版本化，合約建立時綁定當下版本並把條文整段快照進合約欄位，之後平台改版不回溯影響任何既有
// 合約與草稿；草稿若遇新版由 upgradeNotice() 產生提示，升版與否由房東決定（不強制）。

import { CONTRACT_DOCUMENT_NAMES, PREVIOUS_DOCUMENT_NAMES } from './labels';
import type { ClauseSnapshot, ContractTemplate, OptionalClause, TemplateBinding } from './types';

/** 平台目前提供的唯一範本；架構支援多範本，首發一份（ADR-0005）。 */
export const DEFAULT_TEMPLATE: ContractTemplate = {
  id: 'residential-lease',
  name: CONTRACT_DOCUMENT_NAMES.lease,
  // v2（ADR-0008）：附屬設備條文由列舉品項改為引用「附屬設備清單」附件頁。
  // v3（MIL-204）：標題用法定文件名，當事人與條文用法定稱謂（出租人、承租人），不印「甲方」「乙方」。
  // v4（MIL-226）：「租賃標的」條多印出租人的權利範圍（全部或應有部分），內容由伺服器端依最新核對的所有權部帶入。
  //   沒有權利範圍欄位的合約（沒有所有權部的舊物件）條文與 v3 相同。v3 以下的合約有這個欄位也不印。
  // v5（MIL-242）：第一條補「契約審閱期」（公告應記載事項第 1 點），印交付契約全文的日期。形狀與轉租合約的第一條相同。
  //   v4 以下的合約條文不變。條文改動，法務審閱的旗標重設為未審閱（待法務確認）。
  // v6（#586）：文件名改為內政部範本的名稱「住宅租賃契約書」，PDF 標題跟著改，條文不變。v5 以下維持舊名。
  // v7 另見下方的 LEASE_TEMPLATE_V7（#1335）。新草稿綁哪一版由 template-registry 的 NEW_DRAFT_VERSION_CAP 決定；
  // 沒帶範本的 bindTemplate、upgradeNotice 與 upgradedTemplateBinding 用這個常數。上限打開時必須一起改它，
  // template-registry.test.ts 的一致性測試（DEFAULT_TEMPLATE 必須等於 currentTemplate('lease')）會擋下漏改。
  version: 6,
  provider: '平台提供',
  note: '條款全文由平台維護並經法務審閱，出租人只編輯欄位。',
  // 範本審閱屬 MIL-48，審閱完成前是未審閱，正式金鑰下擋下送簽（P0-10 AC5）
  legalReviewed: false,
};

/**
 * 委託管理契約範本（MIL-74）：條文見 management-clauses.ts 與 management-notice-clauses.ts，沒有選用條款。
 * 法務審閱屬 MIL-48，審閱完成前是未審閱，正式金鑰下擋下送簽（P0-11、P0-10 AC5）。
 */
export const MANAGEMENT_TEMPLATE: ContractTemplate = {
  id: 'management-agreement',
  name: CONTRACT_DOCUMENT_NAMES.management,
  // v2（MIL-204）：標題用法定文件名，當事人與條文用法定稱謂（委託人、受託人），不印「甲方」「乙方」。
  // v3（MIL-238）：條文依內政部公告逐點撰寫（應記載事項十五點、不得記載事項五點），附現況確認書。
  //   標示、報酬、委託管理項目、當事人資料等欄位見 ManagementContractFields。v2 以下的合約條文與附件不變。
  // v4（#586）：文件名改為內政部公告的名稱「租賃住宅委託管理契約書」（原為「委託管理租賃住宅契約書」），PDF 標題跟著改，條文不變。v3 以下維持舊名。
  // v5（#1313）：標示的地號、專有部分面積、車位送簽前必填；沒有附屬建物與共有部分時條文印「無」；
  //   現況確認書選「已記載」必須寫內容，備註上限放寬到 200 字，附件表格排不下時接到下一頁。v4 以下的條文、檢核與版面不變。
  // v6（#1321）：第十三條委託人的電子通知同意只印委託人本人的選擇；還沒選印「尚未選擇」，代辦帳號印以郵寄通知。
  //   v5 以下的條文不變；送簽前要委託人選過（代辦帳號除外），各版本都適用。
  version: 6,
  provider: '平台提供',
  note: '條款依內政部租賃住宅委託管理定型化契約應記載及不得記載事項撰寫，尚未經法務審閱，不得用於正式簽約。',
  legalReviewed: false,
};

/**
 * 住宅包租契約書範本（MIL-199、ADR-0030 決議 6）：依內政部「住宅包租契約應約定及不得約定事項」逐點撰寫，
 * 條文見 master-lease-clauses.ts，沒有選用條款。公告來源與取得日期見 docs/research/asset-mgmt-platform/legal-sources。
 * 法務審閱前是未審閱，正式金鑰下擋下送簽（P0-10 AC5）。
 */
export const MASTER_LEASE_TEMPLATE: ContractTemplate = {
  id: 'master-lease-agreement',
  name: CONTRACT_DOCUMENT_NAMES.master_lease,
  // v2（MIL-204）：PDF 標題改用法定文件名「住宅包租契約」，條文不變。
  // v3（#586）：法定文件名補「書」字，改為「住宅包租契約書」，PDF 標題跟著改，條文不變。v2 以下維持舊名。
  // v4（#862）：租賃標的現況確認書（附件一）放進同一份文件（ADR-0112 決議 5），第一條指到附件一，第十條第二項照應約定事項原文指到附件二與附件三，附件三也在同一份文件，第二十一條加火災警報器的分工，每頁印未經法務審閱。v3 以下的輸出不變。
  // v5（#1315）：簽約日依簽署方式。線上以租賃雙方完成電子簽署之日為簽約日，第二十二條、簽署欄、附件一、附件二、附件三都不印業者填的日期；
  //   紙本由業者填立約日，契約書與三份附件印同一天。v4 以下的輸出與送簽檢核不變。
  //   新建的包租合約綁 v5。v6 已登錄，還沒開放給新草稿（MASTER_LEASE_TEMPLATE_V6）。
  version: 5,
  provider: '平台提供',
  note: '條款依內政部住宅包租契約應約定及不得約定事項撰寫，尚未經法務審閱，不得用於正式簽約。',
  legalReviewed: false,
};

/**
 * 住宅轉租契約範本（MIL-199、ADR-0030 決議 6）：依內政部「住宅轉租定型化契約應記載及不得記載事項」逐點撰寫，
 * 條文見 sublease-clauses.ts，沒有選用條款。現況確認附件跟著轉租合約。
 * 法務審閱前是未審閱，正式金鑰下擋下送簽（P0-10 AC5）。
 */
export const SUBLEASE_TEMPLATE: ContractTemplate = {
  id: 'sublease-agreement',
  name: CONTRACT_DOCUMENT_NAMES.sublease,
  // v2（MIL-204）：PDF 標題改用法定文件名「住宅轉租契約」，現況確認附件的稱謂改為法定稱謂，條文不變。
  // v3（#586）：法定文件名補「書」字，改為「住宅轉租契約書」，PDF 標題跟著改，條文不變。v2 以下維持舊名。
  // v4（#1318）見 SUBLEASE_TEMPLATE_V4，v5（#1319）見 SUBLEASE_TEMPLATE_V5。v3 仍是新草稿綁定的版本，直到附件的新填寫畫面完成。
  version: 3,
  provider: '平台提供',
  note: '條款依內政部住宅轉租定型化契約應記載及不得記載事項撰寫，尚未經法務審閱，不得用於正式簽約。',
  legalReviewed: false,
};

/**
 * 房屋委託租賃契約書範本（#862、ADR-0112）：依內政部 91 年 3 月 13 日台內中地字第 0910083195 號公告的範本逐條撰寫，條文見 letting-mandate/。
 * 合約類型 `letting_mandate` 由 #855 第二步加入，加入時把這個範本放進 template-registry 的登錄表。
 * 法務審閱前是未審閱，正式金鑰下擋下送簽。
 */
export const LETTING_MANDATE_TEMPLATE: ContractTemplate = {
  id: 'letting-mandate-agreement',
  name: '房屋委託租賃契約書',
  version: 1,
  provider: '平台提供',
  note: '條款依內政部房屋委託租賃契約書範本撰寫，尚未經法務審閱，不得用於正式簽約。',
  legalReviewed: false,
};

/**
 * 包租契約書範本的附件二（#862、ADR-0112 決議 5）：獨立的簽署文件，只有出租人簽章，不是合約類型，所以不在 template-registry 的登錄表。
 * 內容見 sublease-consent/。法務審閱前是未審閱，送簽的閘門用 template-review.ts 的 `templateReviewBlockOf`。
 */
export const SUBLEASE_CONSENT_TEMPLATE: ContractTemplate = {
  id: 'sublease-consent',
  name: '出租人同意轉租範圍、租賃期間及終止租約事由確認書',
  // v2（#1315）：由包租契約書範本 v5 帶出。線上簽署時本文與簽署欄寫「租賃雙方完成電子簽署之日」，紙本印契約書的立約日。
  //   由 v4 以下的包租契約書帶出的仍綁 v1，內容不變（sublease-consent 的 subleaseConsentOfMasterLease）。
  version: 2,
  provider: '平台提供',
  note: '內容依內政部住宅包租契約書範本附件二撰寫，尚未經法務審閱，不得用於正式簽約。',
  legalReviewed: false,
};

/**
 * 前一版的範本（MIL-204）。已建立與已完成的合約綁在這些版本，登錄表保留它們，
 * 才查得到合約綁的版本與審閱旗標。新建的合約綁現行版本（template-registry 的 `currentTemplate`）。
 */
// 改名（#586）前的版本維持當時的範本名稱，已建立的合約查得到原名。
export const DEFAULT_TEMPLATE_V2: ContractTemplate = { ...DEFAULT_TEMPLATE, name: PREVIOUS_DOCUMENT_NAMES.lease, version: 2 };
export const DEFAULT_TEMPLATE_V3: ContractTemplate = { ...DEFAULT_TEMPLATE, name: PREVIOUS_DOCUMENT_NAMES.lease, version: 3 };
export const DEFAULT_TEMPLATE_V4: ContractTemplate = { ...DEFAULT_TEMPLATE, name: PREVIOUS_DOCUMENT_NAMES.lease, version: 4 };
export const DEFAULT_TEMPLATE_V5: ContractTemplate = { ...DEFAULT_TEMPLATE, name: PREVIOUS_DOCUMENT_NAMES.lease, version: 5 };
/**
 * 住宅租賃契約書範本 v7（#1335）：條文依內政部「住宅租賃定型化契約應記載及不得記載事項」（114 年 4 月 18 日修正）逐點撰寫，
 * 二十三條的條次就是公告的點次（lease-notice/clauses.ts）。公告要雙方選的室內裝修返還、任意終止、電子通知與公證沒有預設值，
 * 沒選的印空白勾選框並在送簽前擋下。選用條款不提供 RETIRED_FROM_V7，已有的快照也不印。
 * 線上與紙本只有效力條的作成方式不同。v6 以下的合約條文、版面與選用條款不變。
 * 送簽前檢查：雙方選擇的項目與附件一、附件三（#1338）只有 v7 才檢查；押金不得超過二個月租金、租期不得少於三十日不分範本版本（contract-types/lease.ts）。
 * 已登錄，明確綁定它的合約照 v7；新草稿要等新的簽約頁串接完成才綁它（template-registry 的 NEW_DRAFT_VERSION_CAP）。
 * DEFAULT_TEMPLATE 仍是 v6：沒帶範本的 bindTemplate、upgradeNotice 與 upgradedTemplateBinding 照舊用 v6，打開上限時必須一起改。
 */
export const LEASE_TEMPLATE_V7: ContractTemplate = {
  ...DEFAULT_TEMPLATE,
  version: 7,
  note: '條款依內政部住宅租賃定型化契約應記載及不得記載事項撰寫，尚未經法務審閱，不得用於正式簽約。',
};
export const MANAGEMENT_TEMPLATE_V1: ContractTemplate = {
  ...MANAGEMENT_TEMPLATE,
  name: '委託管理契約',
  version: 1,
  note: '條款為簡化示意條文，尚未經法務審閱，不得用於正式簽約。',
};
export const MANAGEMENT_TEMPLATE_V2: ContractTemplate = {
  ...MANAGEMENT_TEMPLATE,
  name: PREVIOUS_DOCUMENT_NAMES.management,
  version: 2,
  note: '條款為簡化示意條文，尚未經法務審閱，不得用於正式簽約。',
};
export const MANAGEMENT_TEMPLATE_V3: ContractTemplate = { ...MANAGEMENT_TEMPLATE, name: PREVIOUS_DOCUMENT_NAMES.management, version: 3 };
export const MANAGEMENT_TEMPLATE_V4: ContractTemplate = { ...MANAGEMENT_TEMPLATE, version: 4 };
export const MANAGEMENT_TEMPLATE_V5: ContractTemplate = { ...MANAGEMENT_TEMPLATE, version: 5 };
export const MASTER_LEASE_TEMPLATE_V1: ContractTemplate = { ...MASTER_LEASE_TEMPLATE, name: PREVIOUS_DOCUMENT_NAMES.master_lease, version: 1 };
export const MASTER_LEASE_TEMPLATE_V2: ContractTemplate = { ...MASTER_LEASE_TEMPLATE, name: PREVIOUS_DOCUMENT_NAMES.master_lease, version: 2 };
export const MASTER_LEASE_TEMPLATE_V3: ContractTemplate = { ...MASTER_LEASE_TEMPLATE, version: 3 };
export const MASTER_LEASE_TEMPLATE_V4: ContractTemplate = { ...MASTER_LEASE_TEMPLATE, version: 4 };
/**
 * 住宅包租契約書範本 v6（#1316）：第三、五、六、七、九、十三、二十、二十一條照公告印勾選框，租金支付、費用負擔與雙方約定事項由雙方選，
 * 沒有系統預設值；沒選的印空白勾選框，送簽前列為缺漏。資料存在 `paymentTerms` 與 `leaseTerms`，不讀 `terms` 的舊鍵。
 * 附件二的「得否終止」也改讀 `leaseTerms`。
 * 第一條租賃標的與第二十三條當事人及其基本資料照公告逐項印（#1317），出租一部分時最後加一頁位置格局示意圖，附件二的範圍改讀 `premisesTerms`。v5 以下的條文、版面與檢查不變。
 * 新的簽約頁能填這些項目之前，新草稿不綁 v6（template-registry 的 NEW_DRAFT_VERSION_CAP 上限 5）。
 */
export const MASTER_LEASE_TEMPLATE_V6: ContractTemplate = { ...MASTER_LEASE_TEMPLATE, version: 6 };
export const SUBLEASE_CONSENT_TEMPLATE_V1: ContractTemplate = { ...SUBLEASE_CONSENT_TEMPLATE, version: 1 };
export const SUBLEASE_TEMPLATE_V1: ContractTemplate = { ...SUBLEASE_TEMPLATE, name: PREVIOUS_DOCUMENT_NAMES.sublease, version: 1 };
export const SUBLEASE_TEMPLATE_V2: ContractTemplate = { ...SUBLEASE_TEMPLATE, name: PREVIOUS_DOCUMENT_NAMES.sublease, version: 2 };
/**
 * 住宅轉租契約書範本 v4（#1318）：附件一改成轉租公告的「租賃標的現況確認書」12 項，包租業、租賃住宅管理人員、承租人三方簽章
 * （master-lease-annex/sublease.ts），內容存在 `conditionAnnex`。條文不變。v3 以下的合約維持平台自訂的現況確認附件，內容與版面不變（ADR-0005）。
 * 已登錄在 template-registry 的 TEMPLATES.sublease，明確綁定它的合約照 v4 的附件一、檢查與 PDF。
 * 附件一的新填寫畫面完成前，新草稿不綁 v4（template-registry 的 NEW_DRAFT_VERSION_CAP 上限 3）。
 */
export const SUBLEASE_TEMPLATE_V4: ContractTemplate = { ...SUBLEASE_TEMPLATE, version: 4 };
/**
 * 住宅轉租契約書範本 v5（#1319）：附上轉租公告的附件三「包租業負責修繕項目及範圍確認書」（master-lease-annex/operator-repair.ts），
 * 第十一條第二項改成公告原文，引用附件二與附件三；附件一第 4 項備註改回公告的「住宅所有權人」。
 * 第四、六、七、十、十四、二十一、二十二條照公告印勾選框（#1316）：租金支付、費用負擔與雙方約定事項由雙方選，沒有系統預設值，
 * 資料存在 `paymentTerms` 與 `leaseTerms`。第二條租賃標的與第二十四條當事人及其基本資料照公告逐項印，出租一部分時最後加一頁位置格局示意圖（#1317）。
 * 這兩段加進 v5 時還沒有草稿綁 v5，所以不升版。
 * v4 已凍結，內容與版面不再改（ADR-0005）；pdf-frozen-versions.test.ts 鎖住。新草稿不綁 v5，原因與 v4 相同。
 */
export const SUBLEASE_TEMPLATE_V5: ContractTemplate = { ...SUBLEASE_TEMPLATE, version: 5 };

const PET_CLAUSE_BODY =
  '承租人經出租人書面同意後，得於租賃住宅內飼養寵物，並應自行負責清潔與防疫。承租人飼養寵物，應以善良管理人之注意，保管、使用租賃住宅。違反此項義務，致租賃住宅毀損或滅失者，應負損害賠償責任。但依約定之方法或依租賃住宅之性質使用、收益，致有變更或毀損者，不在此限。';

/** 選用條款庫：逐約勾選後併入合約產出的條款區。 */
export const OPTIONAL_CLAUSES: readonly OptionalClause[] = [
  {
    id: 'pet',
    title: '寵物飼養',
    // v2（MIL-204）：改用法定稱謂。v1 的快照仍保留「甲方」「乙方」，既有草稿與合約不變。
    // v3（#1492）：責任照住宅租賃公告第十二點第二、三項，拿掉公告以外的責任（鄰居受擾、產生異味、回復原狀），用詞改「租賃住宅」。
    //   和公告的差異登記在 lease-notice/deviations.ts 的 LEASE_NOTICE_OPTIONAL_CLAUSE_DEVIATIONS。v2 以下的快照不變；之後新勾選或升版的草稿用這一版。
    body: PET_CLAUSE_BODY,
    version: 3,
  },
  {
    id: 'sublet',
    title: '禁止轉租',
    body: '承租人不得將本房屋之全部或一部轉租、出借、頂讓或以其他方式供他人使用；違反者出租人得逕行終止本契約，承租人並應賠償出租人因此所受之損害。',
    version: 2,
  },
  {
    id: 'early-exit',
    title: '提前解約違約金',
    body: '本契約租期屆滿前，任一方欲終止契約者，應於一個月前以書面通知他方，並給付相當於一個月租金之違約金予他方。',
    version: 1,
  },
  {
    id: 'utilities',
    title: '水電費分擔',
    body: '本房屋之水費、電費、瓦斯費及網路費，由承租人依實際用量或帳單金額負擔，並應於繳費期限前繳清；房屋稅、地價稅及大樓管理費由出租人負擔。',
    version: 2,
  },
] as const;

/**
 * 住宅租賃契約範本 v7 起不再提供的選用條款（#1335）。已勾選的 v6 以下合約與草稿，快照原樣保留（ADR-0005）。
 * - early-exit「提前解約違約金」：寫死任一方得提前終止並給付一個月租金，和第十四條「□得□不得任意終止」由雙方選擇、違約金「最高不得超過一個月租金額」衝突。
 * - sublet「禁止轉租」：第八條第三項已規定經出租人同意始得轉租；條款寫「違反者出租人得逕行終止」，和第十七條第二項要三十日前書面通知衝突。
 * - utilities「水電費分擔」：費用負擔是第六條的內容，v7 照公告印空白勾選框（由 #1336 讓雙方逐項選）。這條會把費用印成已經約定，和第六條矛盾。
 */
export const RETIRED_FROM_V7: readonly string[] = ['sublet', 'early-exit', 'utilities'];

/** 範本 v7 起的選用條款庫。 */
export const OPTIONAL_CLAUSES_V7: readonly OptionalClause[] = OPTIONAL_CLAUSES.filter((clause) => !RETIRED_FROM_V7.includes(clause.id));

export function findClause(id: string, library: readonly OptionalClause[] = OPTIONAL_CLAUSES): OptionalClause | null {
  return library.find((clause) => clause.id === id) ?? null;
}

/**
 * 把勾選的條款 id 換成完整條文快照。
 * 順序照條款庫（合約條文順序才穩定）、重複只留一份、查無此條款直接忽略。
 */
export function snapshotClauses(
  ids: readonly string[],
  library: readonly OptionalClause[] = OPTIONAL_CLAUSES
): ClauseSnapshot[] {
  const wanted = new Set(ids);
  return library.filter((clause) => wanted.has(clause.id)).map((clause) => ({ ...clause }));
}

/**
 * 租賃合約範本從這個版本起，條文依內政部公告逐點撰寫（#1335，lease-notice/clauses.ts）。v6 以下的合約條文不變。
 * contract-clauses.ts 的 usesLeaseNotice 與這裡的條款庫用同一個門檻。
 */
export const LEASE_NOTICE_SINCE_VERSION = 7;

/** 這個範本當下提供的選用條款：住宅租賃契約範本 v7 起不含 RETIRED_FROM_V7。 */
export function defaultLibraryOf(template: ContractTemplate): readonly OptionalClause[] {
  return template.id === DEFAULT_TEMPLATE.id && template.version >= LEASE_NOTICE_SINCE_VERSION ? OPTIONAL_CLAUSES_V7 : OPTIONAL_CLAUSES;
}

/** 建約（含複製為新草稿以外的新建路徑）時綁定當下的範本版本，並快照勾選條款。 */
export function bindTemplate(
  clauseIds: readonly string[] = [],
  options: { template?: ContractTemplate; library?: readonly OptionalClause[] } = {}
): Required<TemplateBinding> {
  const template = options.template ?? DEFAULT_TEMPLATE;
  return {
    templateId: template.id,
    templateVersion: template.version,
    clauses: snapshotClauses(clauseIds, options.library ?? defaultLibraryOf(template)),
  };
}

/** 讀合約自己的條款快照；早期沒有這欄的合約當成沒勾。一律不回頭查平台條款庫。 */
export function clauseSnapshots(binding: TemplateBinding): ClauseSnapshot[] {
  return binding.clauses ?? [];
}

export function selectedClauseIds(binding: TemplateBinding): string[] {
  return clauseSnapshots(binding).map((clause) => clause.id);
}

/**
 * wizard 改勾選時重算條款快照：已經勾著的沿用合約自己的舊快照，只有新勾的才取平台當下條文。
 * 這樣「改勾別條」不會順手把既有條款偷偷升版；要升版走 upgradedTemplateBinding()。
 * 已從平台下架但仍勾著的條款排在最後，快照原樣保留。
 */
export function reselectClauses(
  binding: TemplateBinding,
  ids: readonly string[],
  library: readonly OptionalClause[] = OPTIONAL_CLAUSES
): ClauseSnapshot[] {
  const wanted = new Set(ids);
  const kept = new Map(clauseSnapshots(binding).map((snapshot) => [snapshot.id, snapshot]));
  const fromLibrary = library
    .filter((clause) => wanted.has(clause.id))
    .map((clause) => kept.get(clause.id) ?? { ...clause });
  const retired = clauseSnapshots(binding).filter(
    (snapshot) => wanted.has(snapshot.id) && !findClause(snapshot.id, library)
  );
  return [...fromLibrary, ...retired];
}

/** 摘要用的範本標示：顯示合約綁的版本，不是平台當下的版本。 */
export function templateLabel(binding: TemplateBinding, template: ContractTemplate = DEFAULT_TEMPLATE): string {
  return binding.templateVersion == null
    ? `${template.name}（未綁定版本）`
    : `${template.name} v${binding.templateVersion}`;
}

export interface ClauseUpgrade {
  id: string;
  title: string;
  from: number;
  to: number;
}

export interface UpgradeNotice {
  /** 範本本身有新版時的新舊版號；沒有就是 null。 */
  template: { from: number; to: number } | null;
  /** 已勾選但平台有新版的條款。 */
  clauses: ClauseUpgrade[];
  hasUpgrade: boolean;
}

interface LibraryOptions {
  template?: ContractTemplate;
  library?: readonly OptionalClause[];
}

/**
 * 草稿的升版提示（規格 §12）：比對合約快照與平台當下版本。
 * 只提示、不改資料；已從平台下架的條款不提示（快照照舊留在合約裡）。
 * 早期沒綁範本的合約以版本 0 表示，一樣會提示可升版。
 */
export function upgradeNotice(binding: TemplateBinding, options: LibraryOptions = {}): UpgradeNotice {
  const template = options.template ?? DEFAULT_TEMPLATE;
  const library = options.library ?? OPTIONAL_CLAUSES;
  const boundVersion = binding.templateVersion ?? 0;
  const templateUpgrade =
    boundVersion < template.version ? { from: boundVersion, to: template.version } : null;
  const clauses = clauseSnapshots(binding).flatMap((snapshot) => {
    const latest = findClause(snapshot.id, library);
    if (!latest || latest.version <= snapshot.version) return [];
    return [{ id: snapshot.id, title: latest.title, from: snapshot.version, to: latest.version }];
  });
  return { template: templateUpgrade, clauses, hasUpgrade: templateUpgrade !== null || clauses.length > 0 };
}

/**
 * 升版＝重新快照：綁上最新範本版本，已勾條款重取平台最新條文。
 * 回傳新物件，原快照不被就地改寫；平台已下架的條款原樣保留。
 * 例外：升到住宅租賃契約範本 v7 時，和公告衝突的 RETIRED_FROM_V7 不帶過去（#1335）。
 * 不把版本往下降：綁定的版本比目標範本新時，維持原綁定不動。
 */
export function upgradedTemplateBinding(
  binding: TemplateBinding,
  options: LibraryOptions = {}
): Required<TemplateBinding> {
  const template = options.template ?? DEFAULT_TEMPLATE;
  if ((binding.templateVersion ?? 0) > template.version) {
    return { templateId: binding.templateId ?? template.id, templateVersion: binding.templateVersion!, clauses: [...clauseSnapshots(binding)] };
  }
  const library = options.library ?? OPTIONAL_CLAUSES;
  const dropped = defaultLibraryOf(template) === OPTIONAL_CLAUSES_V7 ? RETIRED_FROM_V7 : [];
  return {
    templateId: template.id,
    templateVersion: template.version,
    clauses: clauseSnapshots(binding).filter((snapshot) => !dropped.includes(snapshot.id)).map((snapshot) => {
      const latest = findClause(snapshot.id, library);
      return latest ? { ...latest } : { ...snapshot };
    }),
  };
}
