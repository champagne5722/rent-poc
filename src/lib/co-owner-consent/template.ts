// 共有人同意書的平台範本內容（MIL-269）。純資料與純函式，沒有 I/O。PDF 的畫法在 template-pdf.ts。
// 範本內容的依據：
// - 審核台的核對項與退回原因（desk-view.ts、review.ts）：範本的欄位必須讓照範本填寫的同意書能通過核對。CHECK_COVERAGE 與 REJECT_COVERAGE 逐項登記，template.test.ts 驗證。
// - 民法第 820 條第 1 項（共有物的管理）。
// - 調研 rent-poc-notes/research/co-owner-consent-pii-law.md 第七節「給實作的規則」：欄位、不得含的欄位、告知、兩個各自獨立的簽名。
// - 告知文字的蒐集機關、利用地區與答覆期限取自 consent/notice-constants.ts，與共有人同意書告知第二版同一個來源。
// 版本字串取自 review.ts 的 CONSENT_TEMPLATE_VERSIONS，審核台核對時選的版本與範本上印的版本是同一個來源。
// 範本的文字改了，必須在 CONSENT_TEMPLATE_VERSIONS 新增版本，並讓 consentTemplateBlocks 依版本回傳新文字，不得改已發佈版本的文字（template.test.ts 的全文雜湊會擋）。
// v2（#535）是電子簽署版：欄位由系統預填，一份文件一位共有人，簽署欄只有一個，個資處理的同意改在確認頁取得（規格 #505 決議 1 到 8、20、52）。

import { NOTICE_REGION, NOTICE_RESPONSE_DEADLINE, PLATFORM_OPERATOR_NAME } from '../consent/notice-constants';
import type { CheckKey } from './desk-view';
import type { ConsentTemplateVersion, RejectReason } from './review';
import { FORM_REQUIREMENTS_NOTE } from './rules';

export const CONSENT_TEMPLATE_TITLE = '共有人同意書';
/** 下載時的檔名，帶版本。 */
export const CONSENT_TEMPLATE_FILE_NAME = (version: ConsentTemplateVersion): string => `${CONSENT_TEMPLATE_TITLE}範本-${version}.pdf`;

export type TemplateFieldId =
  | 'version'
  | 'no_id_notice'
  | 'property_address'
  | 'building_no'
  | 'rental_unit'
  | 'matter_lease'
  | 'matter_management'
  | 'matter_master_lease'
  | 'period_start'
  | 'period_end'
  | 'co_owner_name'
  | 'co_owner_share'
  | 'sign_lease'
  | 'sign_pii'
  | 'signed_on';

/** 同意的事項。順序與紙本版的勾選項相同。 */
export const CONSENT_MATTERS = ['lease', 'management', 'master_lease'] as const;
export type ConsentMatter = (typeof CONSENT_MATTERS)[number];

const MATTER_FIELD_ID: Record<ConsentMatter, TemplateFieldId> = {
  lease: 'matter_lease',
  management: 'matter_management',
  master_lease: 'matter_master_lease',
};

/** 範本的預填值（顯示用的文字，日期已轉成民國年）。v1 不用。由 template-prefill.ts 檢查並產生。 */
export interface ConsentPrefillValues {
  propertyAddress: string;
  buildingNo: string;
  rentalUnit: string;
  matter: ConsentMatter;
  periodStart: string | null;
  periodEnd: string | null;
  /** 共有人全名。只出現在文件上，不得寫進日誌。 */
  coOwnerName: string;
  coOwnerShare: string;
}

export interface TemplateTableColumn {
  id: TemplateFieldId;
  label: string;
  width: number;
}

export type TemplateBlock =
  | { kind: 'title'; text: string }
  /** 置中的說明列。範本版本印在這裡。 */
  | { kind: 'banner'; id?: TemplateFieldId; text: string }
  | { kind: 'heading'; text: string }
  | { kind: 'paragraph'; id?: TemplateFieldId; text: string }
  /** 填空列：標籤加底線。date 是「民國＿年＿月＿日」。有 value 時印預填的值，沒有時印空白線。 */
  | { kind: 'field'; id: TemplateFieldId; label: string; style: 'line' | 'date'; value?: string }
  /** 勾選項。checked 為 true 時印「■」，false 時印「□」，沒有時印「□」。 */
  | { kind: 'choice'; id: TemplateFieldId; text: string; checked?: boolean }
  /** 單一簽章欄（v2）：標籤加簽名空白。 */
  | { kind: 'signature'; id: TemplateFieldId; label: string }
  | { kind: 'table'; columns: readonly TemplateTableColumn[]; rows: number };

/** 範本欄位涵蓋審核台項目的方式。not_applicable：這個版本的範本不用這個項目，由審核規則另行處理。 */
export type FieldCoverage = readonly TemplateFieldId[] | 'not_applicable';

/** 審核台通過前的核對項（共有人同意書）對應的範本欄位，v1。 */
export const CHECK_COVERAGE: Partial<Record<CheckKey, readonly TemplateFieldId[]>> = {
  is_template: ['version'],
  sign_lease: ['sign_lease'],
  sign_pii: ['sign_pii'],
  no_id_number: ['no_id_notice'],
};

/**
 * 審核台的退回原因對應的範本欄位，v1。not_applicable：範本不能防止的原因（檔案本身的問題），或只屬於管理約定的原因。
 * 新增退回原因時，這張表必須登記，型別會擋。
 */
export const REJECT_COVERAGE: Record<RejectReason, FieldCoverage> = {
  not_platform_template: ['version'],
  missing_lease_signature: ['sign_lease'],
  missing_pii_signature: ['sign_pii'],
  contains_id_number_or_copy: ['no_id_notice'],
  address_mismatch: ['property_address'],
  covered_rows_mismatch: ['co_owner_name', 'co_owner_share'],
  unreadable: 'not_applicable',
  management_no_lease_grant: 'not_applicable',
};

/**
 * v2 的核對項對應。個資處理的同意在確認頁取得，文件上沒有第二個簽署欄，所以 sign_pii 與
 * missing_pii_signature 對 v2 不適用。電子簽署的核對由 #548 依系統資料預先判定。
 */
export const CHECK_COVERAGE_V2: Partial<Record<CheckKey, FieldCoverage>> = {
  is_template: ['version'],
  sign_lease: ['sign_lease'],
  sign_pii: 'not_applicable',
  no_id_number: ['no_id_notice'],
};

export const REJECT_COVERAGE_V2: Record<RejectReason, FieldCoverage> = {
  ...REJECT_COVERAGE,
  missing_pii_signature: 'not_applicable',
};

/** 指定版本的核對項對應表。 */
export function checkCoverage(version: ConsentTemplateVersion): Partial<Record<CheckKey, FieldCoverage>> {
  return version === 'v1' ? CHECK_COVERAGE : CHECK_COVERAGE_V2;
}

/** 指定版本的退回原因對應表。 */
export function rejectCoverage(version: ConsentTemplateVersion): Record<RejectReason, FieldCoverage> {
  return version === 'v1' ? REJECT_COVERAGE : REJECT_COVERAGE_V2;
}

/** 簽名表格的列數。共有人多於這個數字時，另用一份範本接續填寫。 */
export const CONSENT_TEMPLATE_SIGN_ROWS = 5;

/** 表格欄寬的總和等於版心寬（pdf-layout.ts 的 PAGE_W 減兩側 MARGIN）。 */
const SIGN_COLUMNS: readonly TemplateTableColumn[] = [
  { id: 'co_owner_name', label: '姓名', width: 66 },
  { id: 'co_owner_share', label: '應有部分', width: 62 },
  { id: 'sign_lease', label: '同意出租\n簽名或蓋章', width: 125 },
  { id: 'sign_pii', label: '同意個人資料處理\n簽名或蓋章', width: 125 },
  { id: 'signed_on', label: '簽署日期', width: 105.28 },
];

/** v1 的全文。 */
function blocksV1(version: ConsentTemplateVersion): TemplateBlock[] {
  return [
    { kind: 'title', text: CONSENT_TEMPLATE_TITLE },
    { kind: 'banner', id: 'version', text: `範本版本：${version}` },
    { kind: 'paragraph', text: FORM_REQUIREMENTS_NOTE },
    { kind: 'paragraph', id: 'no_id_notice', text: '請勿填寫同意人的身分證字號、住址、電話與電子郵件。' },

    { kind: 'heading', text: '一、物件的標示' },
    { kind: 'field', id: 'property_address', label: '門牌', style: 'line' },
    { kind: 'field', id: 'building_no', label: '建號（含分號）', style: 'line' },
    { kind: 'field', id: 'rental_unit', label: '租賃單位（整戶，或分租的房間名稱）', style: 'line' },

    { kind: 'heading', text: '二、同意的事項' },
    { kind: 'paragraph', text: '同意人是上列物件的共有人。同意人同意勾選的事項，依民法第 820 條第 1 項辦理共有物的管理。' },
    { kind: 'choice', id: 'matter_lease', text: '租賃：同意將上列租賃單位出租給承租人。' },
    { kind: 'choice', id: 'matter_management', text: '委託管理：同意委託代管業者管理上列租賃單位。' },
    { kind: 'choice', id: 'matter_master_lease', text: '住宅包租：同意將上列租賃單位出租給包租業者，並同意它轉租。' },

    { kind: 'heading', text: '三、同意的期間' },
    { kind: 'field', id: 'period_start', label: '開始日', style: 'date' },
    { kind: 'field', id: 'period_end', label: '結束日', style: 'date' },

    { kind: 'heading', text: '四、個人資料告知' },
    { kind: 'paragraph', text: '簽名或蓋章前，請先閱讀以下告知。' },
    { kind: 'paragraph', text: `蒐集機關：${PLATFORM_OPERATOR_NAME}。` },
    { kind: 'paragraph', text: '資料來源：上傳本同意書的屋主。' },
    { kind: 'paragraph', text: '蒐集目的：核對共有人對出租的同意，讓屋主能依民法第 820 條第 1 項送簽。' },
    { kind: 'paragraph', text: '蒐集項目：同意書上的姓名、應有部分、簽名或蓋章、簽署日期，以及物件的門牌與建號。' },
    { kind: 'paragraph', text: '本平台不蒐集同意人的聯絡方式。' },
    { kind: 'paragraph', text: '利用對象與方式：只供本平台營運者以電子方式核對，與屋主的組織成員查閱。' },
    { kind: 'paragraph', text: `利用地區：${NOTICE_REGION}。` },
    { kind: 'paragraph', text: '利用期間：屋主撤下尚未核對的同意書時，本平台應立即刪除檔案。核對沒有通過時，應在三十日內刪除。' },
    { kind: 'paragraph', text: '核對通過的同意書，自合約屆滿或終止之日起保存五年。期間屆滿後，本平台應在三十日內刪除檔案。' },
    { kind: 'paragraph', text: '同意人得請求查詢、閱覽、複製、補充或更正這些資料。' },
    { kind: 'paragraph', text: '同意人也得請求停止蒐集處理利用，或刪除這些資料。' },
    { kind: 'paragraph', text: '行使方式：同意人得向與這份合約有關的業者提出，由業者轉知本平台。' },
    { kind: 'paragraph', text: '沒有業者時，同意人得請屋主經由本平台的帳號登入後，向本平台營運者提出。' },
    { kind: 'paragraph', text: NOTICE_RESPONSE_DEADLINE },
    { kind: 'paragraph', text: '同意人得撤回出租的同意，也得撤回同意本平台處理個人資料。兩項撤回各自獨立。' },
    { kind: 'paragraph', text: '同意人得不簽署本同意書。不簽署時，本平台無法核對同意人的同意。' },

    { kind: 'heading', text: '五、同意人的同意與簽名' },
    { kind: 'paragraph', text: '簽名或蓋章於「同意出租」欄，表示同意第二項的事項與第三項的期間。' },
    { kind: 'paragraph', text: '簽名或蓋章於「同意個人資料處理」欄，表示已閱讀第四項的告知。' },
    { kind: 'paragraph', text: '同時表示同意本平台依告知處理本同意書上的個人資料。' },
    { kind: 'table', columns: SIGN_COLUMNS, rows: CONSENT_TEMPLATE_SIGN_ROWS },
    { kind: 'paragraph', text: `同意人多於 ${CONSENT_TEMPLATE_SIGN_ROWS} 位時，請另用同一版本的範本接續填寫。` },
  ];
}

/** v2 的簽署欄位標籤。簽章用語對齊內政部住宅租賃定型化契約附件二的「簽章」。 */
export const CONSENT_V2_SIGN_LABEL = '同意人（簽章）：';

/** v2 的個人資料告知段落（簽署人看的版本）。九項：蒐集者、來源、目的、項目、利用對象、利用方式、地區、期間、權利與行使方式，另有簽署服務商的說明。 */
const NOTICE_PARAGRAPHS_V2: readonly string[] = [
  '簽署前，請先閱讀以下告知。',
  `蒐集機關：${PLATFORM_OPERATOR_NAME}。`,
  '資料來源：申請人。申請人是請同意人確認本文件的人。',
  '蒐集目的：核對共有人對本文件事項的同意。',
  '申請人依民法第 820 條第 1 項送簽，需要這項核對。',
  '蒐集項目：同意人的姓名、應有部分、手機號碼，以及物件的門牌與建號。',
  '電子郵件由申請人選填。簽署紀錄含簽署時間、驗證方式、網路位址與裝置資訊。',
  '手機號碼與電子郵件不印在本文件上。',
  '利用對象：本平台營運者、申請人所屬組織的成員、簡訊通道與簽署服務商。',
  '利用方式：傳送邀請與驗證碼，辨識簽署人，核對同意，並保存簽署證據。',
  `利用地區：${NOTICE_REGION}。簽署服務商的保存地區，依其服務條款。`,
  '利用期間：手機號碼與電子郵件，在這次簽署結束時刪除。',
  '二十四小時內，邀請都沒有被通道接受時，也刪除。',
  '本文件與簽署紀錄：申請人撤下尚未核對的文件時，本平台應立即刪除。',
  '核對沒有通過時，本平台應在三十日內刪除。',
  '核對通過的文件，自合約屆滿或終止之日起保存五年。期間屆滿後，本平台應在三十日內刪除。',
  '簽署服務商依其服務條款保存簽署資料。簽署服務商有自己的服務條款與隱私權政策。',
  '本平台無法刪除簽署服務商端的副本。',
  '權利：同意人得請求查詢、閱覽、複製、補充或更正這些資料。',
  '同意人也得請求停止蒐集處理利用，或刪除這些資料。',
  '行使方式：同意人得在確認頁選擇「不要再聯絡我」。',
  '本平台應立即刪除手機號碼與電子郵件。',
  '其他請求，得向與這份合約有關的業者提出，由業者轉知本平台。',
  '沒有業者時，同意人得請申請人經由本平台的帳號登入後，向本平台營運者提出。',
  NOTICE_RESPONSE_DEADLINE,
  '同意人得停止採用電子形式，改用紙本。停止前已完成的行為，不受影響。',
  '同意人得不簽署本文件。不簽署時，本平台無法核對同意人的同意。',
];

/** 填空列。value 是 null 或 undefined 時印空白線。 */
function fieldBlock(id: TemplateFieldId, label: string, style: 'line' | 'date', value?: string | null): TemplateBlock {
  return value == null ? { kind: 'field', id, label, style } : { kind: 'field', id, label, style, value };
}

/** v2 的全文。沒有 values 時是空白範本，有 values 時是預填的文件。 */
function blocksV2(version: ConsentTemplateVersion, values?: ConsentPrefillValues): TemplateBlock[] {
  const choice = (matter: ConsentMatter, text: string): TemplateBlock => ({
    kind: 'choice',
    id: MATTER_FIELD_ID[matter],
    text,
    ...(values ? { checked: values.matter === matter } : {}),
  });
  return [
    { kind: 'title', text: CONSENT_TEMPLATE_TITLE },
    { kind: 'banner', id: 'version', text: `範本版本：${version}` },
    { kind: 'paragraph', text: '本文件由本平台依申請人提供的資料預填，供同意人以電子方式簽署。' },
    { kind: 'paragraph', id: 'no_id_notice', text: '本文件的欄位不含同意人的身分證字號、住址、電話與電子郵件。' },

    { kind: 'heading', text: '一、物件的標示' },
    fieldBlock('property_address', '門牌', 'line', values?.propertyAddress),
    fieldBlock('building_no', '建號（含分號）', 'line', values?.buildingNo),
    fieldBlock('rental_unit', '租賃單位（整戶，或分租的房間名稱）', 'line', values?.rentalUnit),

    { kind: 'heading', text: '二、同意的事項' },
    { kind: 'paragraph', text: '同意人是上列物件的共有人。同意人同意勾選的事項，依民法第 820 條第 1 項辦理共有物的管理。' },
    choice('lease', '租賃：同意將上列租賃單位出租給承租人。'),
    choice('management', '委託管理：同意委託代管業者管理上列租賃單位。'),
    choice('master_lease', '住宅包租：同意將上列租賃單位出租給包租業者，並同意它轉租。'),

    { kind: 'heading', text: '三、同意的期間' },
    fieldBlock('period_start', '開始日', 'date', values ? (values.periodStart ?? NO_PERIOD_TEXT) : undefined),
    fieldBlock('period_end', '結束日', 'date', values ? (values.periodEnd ?? NO_PERIOD_TEXT) : undefined),

    { kind: 'heading', text: '四、個人資料告知' },
    ...NOTICE_PARAGRAPHS_V2.map((text): TemplateBlock => ({ kind: 'paragraph', text })),

    { kind: 'heading', text: '五、同意人的確認與簽署' },
    { kind: 'paragraph', text: '簽署人已閱讀第四項的個人資料告知，並同意採用電子形式。' },
    { kind: 'paragraph', text: '簽署人在驗證身分後簽署本文件，等於再次確認。' },
    { kind: 'paragraph', text: '同意個人資料處理，已在簽署前的確認頁取得，不在本文件簽署。' },
    fieldBlock('co_owner_name', '同意人姓名', 'line', values?.coOwnerName),
    fieldBlock('co_owner_share', '應有部分', 'line', values?.coOwnerShare),
    { kind: 'paragraph', text: '簽章於下列欄位，表示同意第二項的事項與第三項的期間。' },
    { kind: 'signature', id: 'sign_lease', label: CONSENT_V2_SIGN_LABEL },
    { kind: 'paragraph', id: 'signed_on', text: '簽署日期：以簽署服務商記錄的簽署時間為準。' },
  ];
}

/** 沒有寫期間的日期，文件上印這個字樣。 */
export const NO_PERIOD_TEXT = '未載明';

/** 指定版本的範本內容。每個版本的文字固定，新版另開函式。values 只有 v2 用：有值時回傳預填的文件。 */
export function consentTemplateBlocks(version: ConsentTemplateVersion, values?: ConsentPrefillValues): TemplateBlock[] {
  switch (version) {
    case 'v1':
      return blocksV1(version);
    case 'v2':
      return blocksV2(version, values);
  }
}

/** 範本內的所有欄位 id（含表格的欄與帶 id 的說明）。 */
export function consentTemplateFieldIds(version: ConsentTemplateVersion): TemplateFieldId[] {
  const ids: TemplateFieldId[] = [];
  for (const block of consentTemplateBlocks(version)) {
    if (block.kind === 'table') ids.push(...block.columns.map((c) => c.id));
    else if ('id' in block && block.id) ids.push(block.id);
  }
  return ids;
}

/** 全文。依序串接每個區塊的文字，表格只列欄名。全文雜湊用它判斷文字有沒有被改。不帶預填值時是空白範本的全文。 */
export function consentTemplateText(version: ConsentTemplateVersion, values?: ConsentPrefillValues): string {
  return consentTemplateBlocks(version, values)
    .map((block) => {
      switch (block.kind) {
        case 'field':
          return `${block.label}：${block.value ?? ''}`;
        case 'signature':
          return block.label;
        case 'table':
          return block.columns.map((c) => c.label.replace('\n', '')).join('｜');
        default:
          return block.text;
      }
    })
    .join('\n');
}
