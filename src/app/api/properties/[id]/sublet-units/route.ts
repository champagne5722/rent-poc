import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { jsonOk, jsonError } from '@/lib/http';
import { inOrgTx, readJson } from '@/lib/org-route';
import { isUlid } from '@/lib/pg/ulid';
import { PropertyNotEstablishedError, SubletUnitRejectedError, createSubletUnit, getProperty, listSiblingUnits, parseSubletInput } from '@/lib/properties';
import { propertyNotEstablished } from '@/lib/properties/not-established';
import { propertyNotFound } from '@/lib/properties/not-found';

type Ctx = { params: Promise<{ id: string }> };

// 與 [id]/route.ts 相同：格式錯誤、別的組織、不存在的 ID，回應必須逐位元相同（P0-02 AC1），
// 權限不足也走同一個回應（ADR-0023 決議 6），所以統一用 propertyNotFound()。

/** 同一物件下，自己組織的租賃單位（物件頁「同一產權的單位」）。 */
export async function GET(_request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!isUlid(id)) return propertyNotFound();
  return inOrgTx(async (tx) => {
    await authorize(tx, 'property.read', { type: 'property', id });
    const units = await listSiblingUnits(tx, id);
    return units ? jsonOk({ data: units }) : propertyNotFound();
  });
}

/**
 * 新增分租單位（MIL-145，ADR-0025 決議 13）。在來源物件的錨點下建新單位與新物件，同交易。
 * 整戶有已完成且租期未屆滿的租賃合約時，第一次回 409 與 code，使用者確認後帶 confirmed: true 再送。
 * 整戶有交給別的組織接手的案件占用時相同，但只說有人占用，code 是 whole_unit_occupied（#1594）。
 * 物件還沒成立，或呼叫者自己的所有權節點不是已核對時，回 409 與 property_not_established（MIL-222）。
 * 判定與建立案件相同，資料庫的 registry.create_sublet_unit 在 API 之外再擋一次。
 */
export async function POST(request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!isUlid(id)) return propertyNotFound();
  const body = await readJson(request);
  try {
    return await inOrgTx(async (tx) => {
      // 先 authorize（含確認物件存在）再驗本文：本文有誤時，也不洩漏別的組織的物件存在
      await authorize(tx, 'property.manage', { type: 'property', id });
      if (!(await getProperty(tx, id))) return propertyNotFound();
      const parsed = parseSubletInput(body);
      if (!parsed.ok) return jsonError(400, parsed.error);
      const result = await createSubletUnit(tx, id, parsed.value);
      switch (result.kind) {
        case 'created':
          return jsonOk({ data: { id: result.id, suffix: result.suffix } }, { status: 201 });
        case 'needs_confirmation':
          return jsonError(409, '整戶有已完成且租期未屆滿的租賃合約，新增分租單位前請先確認', 'whole_unit_active_lease');
        case 'occupied':
          return jsonError(409, '這個單位有人占用，新增分租單位前請先確認', 'whole_unit_occupied');
        case 'archived':
          return jsonError(409, '物件已封存，不能新增分租單位');
        case 'not_established':
          return propertyNotEstablished();
        case 'not_found':
          return propertyNotFound();
      }
    });
  } catch (error) {
    // 例外讓交易回滾，不留下沒有物件的單位
    if (error instanceof PropertyNotEstablishedError) return propertyNotEstablished();
    if (error instanceof SubletUnitRejectedError) return jsonError(400, error.message);
    throw error;
  }
}
