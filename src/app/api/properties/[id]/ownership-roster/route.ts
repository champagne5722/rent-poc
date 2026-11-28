import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { jsonOk } from '@/lib/http';
import { inOrgTxAs } from '@/lib/org-route';
import { getPropertyRoster } from '@/lib/ownership/roster-repository';
import { isUlid } from '@/lib/pg/ulid';
import { propertyNotFound } from '@/lib/properties/not-found';

type Ctx = { params: Promise<{ id: string }> };

// 物件的所有權部（MIL-223，spec MIL-220）。形狀見 src/lib/types.ts 的 PropertyOwnershipRoster。
// 誰能讀：呼叫者的組織在這個物件上有已核對的節點。物件列不夠：代管業者的營運資料列也指向物件，但讀不到。
// 格式錯誤的 ID、別的組織的 ID、不存在的 ID、核對還沒通過、只有營運資料列，回應必須逐位元相同（P0-02 AC1），統一用 propertyNotFound()。
// 回應沒有任何組織或節點的 ID，也看不出其他共有人有沒有加入平台（每一列只有 is_mine）。
// 每一列多四個欄位（MIL-237）：registered_on、cause_occurred_on、registration_reason、registration_reason_other。
// 只有 is_mine 的那一列而且是自己交的那一份才有值，其他列與規則 3 之後帶過來的對應是 null。資料庫決定，不靠畫面藏。

/** 讀物件的所有權部：共有的類型、列印日期、共有人數、每一列的遮罩姓名與應有部分、自己是哪一列。 */
export async function GET(_request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!isUlid(id)) return propertyNotFound();
  return inOrgTxAs(async (tx) => {
    await authorize(tx, 'property.read', { type: 'property', id });
    const roster = await getPropertyRoster(tx, id);
    if (!roster) return propertyNotFound();
    return jsonOk({ data: roster });
  });
}
