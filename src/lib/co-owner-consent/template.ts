// 共有人同意書的平台範本內容（MIL-269）。純資料與純函式，沒有 I/O。PDF 的畫法在 template-pdf.ts。
// 範本內容的依據：
// - 審核台的核對項與退回原因（desk-view.ts、review.ts）：範本的欄位必須讓照範本填寫的同意書能通過核對。CHECK_COVERAGE 與 REJECT_COVERAGE 逐項登記，template.test.ts 驗證。
// - 民法第 820 條第 1 項（共有物的管理）。
// - 調研 rent-poc-notes/research/co-owner-consent-pii-law.md 第七節「給實作的規則」：欄位、不得含的欄位、告知、兩個各自獨立的簽名。
// - 告知文字的蒐集機關、利用地區與答覆期限取自 consent/notice-constants.ts，與共有人同意書告知第二版同一個來源。
// 版本字串取自 review.ts 的 CONSENT_TEMPLATE_VERSIONS，審核台核對時選的版本與範本上印的版本是同一個來源。
// 範本的文字改了，必須在 CONSENT_TEMPLATE_VERSIONS 新增版本，並讓 consentTemplateBlocks 依版本回傳新文字，不得改已發佈版本的文字（template.test.ts 的全文雜湊會擋）。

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
  /** 填空列：標籤加底線。date 是「民國＿年＿月＿日」。 */
  | { kind: 'field'; id: TemplateFieldId; label: string; style: 'line' | 'date' }
  | { kind: 'choice'; id: TemplateFieldId; text: string }
  | { kind: 'table'; columns: readonly TemplateTableColumn[]; rows: number };

/** 審核台通過前的核對項（共有人同意書）對應的範本欄位。 */
export const CHECK_COVERAGE: Partial<Record<CheckKey, readonly TemplateFieldId[]>> = {
  is_template: ['version'],
  sign_lease: ['sign_lease'],
  sign_pii: ['sign_pii'],
  no_id_number: ['no_id_notice'],
};

/**
 * 審核台的退回原因對應的範本欄位。not_applicable：範本不能防止的原因（檔案本身的問題），或只屬於管理約定的原因。
 * 新增退回原因時，這張表必須登記，型別會擋。
 */
export const REJECT_COVERAGE: Record<RejectReason, readonly TemplateFieldId[] | 'not_applicable'> = {
  not_platform_template: ['version'],
  missing_lease_signature: ['sign_lease'],
  missing_pii_signature: ['sign_pii'],
  contains_id_number_or_copy: ['no_id_notice'],
  address_mismatch: ['property_address'],
  covered_rows_mismatch: ['co_owner_name', 'co_owner_share'],
  unreadable: 'not_applicable',
  management_no_lease_grant: 'not_applicable',
};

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

/** 指定版本的範本內容。每個版本的文字固定，新版另開函式。 */
export function consentTemplateBlocks(version: ConsentTemplateVersion): TemplateBlock[] {
  switch (version) {
    case 'v1':
      return blocksV1(version);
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

/** 全文。依序串接每個區塊的文字，表格只列欄名。全文雜湊用它判斷文字有沒有被改。 */
export function consentTemplateText(version: ConsentTemplateVersion): string {
  return consentTemplateBlocks(version)
    .map((block) => {
      switch (block.kind) {
        case 'field':
          return `${block.label}：`;
        case 'table':
          return block.columns.map((c) => c.label.replace('\n', '')).join('｜');
        default:
          return block.text;
      }
    })
    .join('\n');
}
