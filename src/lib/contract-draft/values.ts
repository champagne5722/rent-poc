import { defaultManagementStatusAnnex, defaultStatusAnnex } from '../status-annex';
import { normalizePartyEmail } from '../party-email';
import type { Contract } from '../types';
import { buildDraftSpec, specFields, type DraftSpec, type FieldKind } from './spec';

// 草稿表單的值（#949）。純函式：路徑寫入、輸入轉值、送出給 PUT /api/contracts/[id] 的內容。

type Fields = Record<string, unknown>;

const isRecord = (v: unknown): v is Fields => typeof v === 'object' && v !== null && !Array.isArray(v);

/** 不改原物件，沿路徑寫入一個值，缺的層補空物件。 */
export function setAt<T extends Fields>(fields: T, path: readonly string[], value: unknown): T {
  const [head, ...rest] = path;
  if (head === undefined) return fields;
  const child = rest.length === 0 ? value : setAt(isRecord(fields[head]) ? (fields[head] as Fields) : {}, rest, value);
  return { ...fields, [head]: child };
}

/** 輸入框的字串轉成欄位值。 */
export function parseInput(kind: FieldKind, raw: string): unknown {
  if (kind === 'number') {
    if (raw.trim() === '') return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  }
  if (kind === 'bool') return raw === 'true' ? true : raw === 'false' ? false : null;
  if (kind === 'select') return raw === '' ? null : raw;
  return raw;
}

/** 草稿載入時的欄位：必附現況確認附件還沒有內容時帶入預設清單，其餘原樣。 */
export function initialDraftFields(contract: Contract): Fields {
  const fields = contract.fields as unknown as Fields;
  const spec = buildDraftSpec(contract, null);
  const needsAnnex = spec.sections.some((s) => s.fields.some((f) => f.kind === 'status-annex'));
  if (!needsAnnex || fields.statusAnnex) return fields;
  return { ...fields, statusAnnex: contract.contract_type === 'management' ? defaultManagementStatusAnnex(fields) : defaultStatusAnnex() };
}

/** 承租人 Email 有填、但格式不對（和案件成員同一條規則）。這樣的值存成空白；清空不算。 */
export function tenantEmailUnsaved(fields: Fields): boolean {
  const email = fields.tenantEmail;
  return typeof email === 'string' && email.trim() !== '' && normalizePartyEmail(email) === null;
}

/** 送給 PUT 的 fields：只帶表單能改、而且合約已經有值的最上層欄位（沒有的鍵不送，不把 undefined 寫成 null）。押租金兩項都沒填時是 null。 */
export function draftPayload(spec: DraftSpec, fields: Fields): Fields {
  const keys = new Set(specFields(spec).map((f) => f.path[0]).filter((k) => !k.startsWith('__')));
  const payload: Fields = {};
  for (const key of keys) if (fields[key] !== undefined) payload[key] = fields[key];
  // 格式不對的承租人 Email 存成空白，不是略過：草稿不會留著先前的舊地址，送簽前檢查與文件頁都判為缺承租人 Email。
  // 只動這一欄，其他欄位照常存，Email 打到一半不會讓整份存不了（#1281）
  if (keys.has('tenantEmail') && tenantEmailUnsaved(fields)) payload.tenantEmail = '';
  const keyMoney = payload.keyMoney;
  if (isRecord(keyMoney) && keyMoney.amount == null && keyMoney.extraRent == null) payload.keyMoney = null;
  return payload;
}
