import { jsonError } from '../http';
import type { ParsePremisesMarkResult } from './parse';

/**
 * 登記標示的形狀檢查不合格時的 400 回應（#1337）。物件的寫入介面（PUT /api/properties/[id]/premises）與契約草稿的存檔（PUT /api/contracts/[id]）共用，
 * 回應的組法只在這裡：本文是 `{ error, field }`，清單某一列不合格時多一個 `row_index`（從 0 起）。
 */
export function premisesMarkInvalid(parsed: Extract<ParsePremisesMarkResult, { ok: false }>): Response {
  return jsonError(400, parsed.error, { extra: { field: parsed.field, ...(parsed.rowIndex === undefined ? {} : { row_index: parsed.rowIndex }) } });
}
