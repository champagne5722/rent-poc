// 附件一與附件三存草稿時的格式與長度檢查（#862）。只檢查形狀與長度，填沒填完由送簽前的檢核（conditionAnnexIssues、repairAnnexIssues）擋。
// 長度與畫面輸入欄的 maxLength 一致。只有純函式，沒有 fs，client 端也能引用。

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** 填寫的文字上限，與畫面輸入欄一致。 */
const TEXT_MAX = 200;
const OTHER_MAX = 100;
const QUANTITY_MAX = 20;
const KEY_MAX = 100;
const CONDITION_KEYS_MAX = 200;
const REPAIR_ENTRIES_MAX = 100;
const REPAIR_EXTRAS_MAX = 50;

const HANDOVER = ['as_is', 'after_repair'];
const PAYER = ['operator', 'lessor', 'other'];
const CONTACT = ['clause', 'other'];

function stringMapError(label: string, name: string, value: unknown): string | null {
  if (!isRecord(value)) return `${label}的${name}格式不正確`;
  const entries = Object.entries(value);
  if (entries.length > CONDITION_KEYS_MAX) return `${label}的${name}項目過多`;
  for (const [key, text] of entries) {
    if (key.length > KEY_MAX) return `${label}的${name}格式不正確`;
    if (typeof text !== 'string') return `${label}的${name}格式不正確`;
    if (text.length > TEXT_MAX) return `${label}的填寫內容不得超過 ${TEXT_MAX} 字`;
  }
  return null;
}

function conditionError(value: unknown): string | null {
  const label = '附件一';
  if (!isRecord(value) || typeof value.version !== 'number') return `${label}的格式不正確`;
  if (typeof value.filledOn !== 'string' || value.filledOn.length > 10) return `${label}的填表日期格式不正確`;
  return stringMapError(label, '選項', value.choices) ?? stringMapError(label, '填寫內容', value.values);
}

/** 一個欄位：沒有帶（undefined）或字串且不超過長度。 */
function textFieldError(label: string, name: string, value: unknown, max: number): string | null {
  if (value === undefined) return null;
  if (typeof value !== 'string') return `${label}的${name}格式不正確`;
  if (value.length > max) return `${label}的${name}不得超過 ${max} 字`;
  return null;
}

function optionError(label: string, name: string, value: unknown, options: readonly string[]): string | null {
  if (value === undefined || value === null) return null;
  return typeof value === 'string' && options.includes(value) ? null : `${label}的${name}不正確`;
}

function repairRowError(label: string, row: unknown, extra: boolean): string | null {
  if (!isRecord(row)) return `${label}的明細格式不正確`;
  return (
    (extra ? textFieldError(label, '設備名稱', row.item, OTHER_MAX) : null) ??
    (extra && typeof row.item !== 'string' ? `${label}的設備名稱格式不正確` : null) ??
    textFieldError(label, '數量', row.quantity, QUANTITY_MAX) ??
    optionError(label, '點交狀態', row.handover, HANDOVER) ??
    optionError(label, '損壞責任歸屬', row.damage, PAYER) ??
    textFieldError(label, '損壞責任歸屬的其他說明', row.damageOther, OTHER_MAX) ??
    optionError(label, '修繕費用負擔', row.cost, PAYER) ??
    textFieldError(label, '修繕費用負擔的其他說明', row.costOther, OTHER_MAX) ??
    textFieldError(label, '備註', row.note, TEXT_MAX)
  );
}

function repairError(value: unknown): string | null {
  const label = '附件三';
  if (!isRecord(value) || typeof value.version !== 'number') return `${label}的格式不正確`;
  if (!isRecord(value.entries)) return `${label}的格式不正確`;
  const entries = Object.entries(value.entries);
  if (entries.length > REPAIR_ENTRIES_MAX) return `${label}的明細過多`;
  for (const [key, row] of entries) {
    if (key.length > KEY_MAX) return `${label}的明細格式不正確`;
    const error = repairRowError(label, row, false);
    if (error) return error;
  }
  if (!Array.isArray(value.extras)) return `${label}的格式不正確`;
  if (value.extras.length > REPAIR_EXTRAS_MAX) return `${label}自己加的設備過多`;
  for (const row of value.extras) {
    const error = repairRowError(label, row, true);
    if (error) return error;
  }
  const contact = optionError(label, '修繕聯絡方式', value.contact, CONTACT);
  if (contact) return contact;
  if (typeof value.contactNote !== 'string') return `${label}的修繕聯絡方式說明格式不正確`;
  return value.contactNote.length > TEXT_MAX ? `${label}的修繕聯絡方式說明不得超過 ${TEXT_MAX} 字` : null;
}

/**
 * 存草稿時檢查 `fields.conditionAnnex`（kind 是 condition）或 `fields.repairAnnex`（repair）的格式與長度。
 * 沒有帶（undefined）或格式正確回 null，不合格回給使用者看的說明。
 */
export function annexInputError(kind: 'condition' | 'repair', value: unknown): string | null {
  if (value === undefined) return null;
  return kind === 'condition' ? conditionError(value) : repairError(value);
}
