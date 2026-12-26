import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { hostRoleOn, listAvailableCaseKinds, listCaseKindBlocks } from '@/lib/case-store';
import { jsonOk, jsonError } from '@/lib/http';
import { inOrgTx, inOrgTxAs, readJson } from '@/lib/org-route';
import { isUlid } from '@/lib/pg/ulid';
import { PropertyNotEstablishedError, SourcePropertyReadOnlyError, getProperty, parsePropertyInput, removeProperty, updateProperty } from '@/lib/properties';
import { hasHandedOverLeaseForProperty } from '@/lib/properties/contract-links';
import { propertyNotEstablished } from '@/lib/properties/not-established';
import { propertyNotFound } from '@/lib/properties/not-found';
import { propertyReadOnly } from '@/lib/properties/source-read-only';

type Ctx = { params: Promise<{ id: string }> };

// 格式錯誤的 ID、別的組織的 ID、不存在的 ID，三者的回應必須逐位元相同（P0-02 AC1），
// 所以統一用 propertyNotFound()，不得各寫各的訊息。權限不足也走同一個回應（ADR-0023 決議 6）。

// `available_case_kinds`（MIL-209）：目前組織能對這個物件建立的案件種類，順序是 lease、master_lease、sublease。
// 物件沒有通過核對時是空陣列。只看目前組織自己的節點與案件，不洩漏別的組織的狀態。
// 建立時伺服端會再檢查一次（POST /api/contracts 帶 case_kind），這個欄位只給畫面決定入口。
export async function GET(_request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!isUlid(id)) return propertyNotFound();
  return inOrgTxAs(async (tx, rc) => {
    await authorize(tx, 'property.read', { type: 'property', id });
    const property = await getProperty(tx, id);
    if (!property) return propertyNotFound();
    // 主辦的角色由關係決定（#855 丙段）
    const hostRole = await hostRoleOn(tx, property.rental_unit_id);
    const available = await listAvailableCaseKinds(tx, { orgId: rc.orgId, hostRole }, property);
    // host_role 給建立案件的對話框決定委託管理與委託租賃的說明文字（#1216）
    // case_blocks：使用者自己能排除的原因，對話框在送出前寫出（#1255）
    const caseBlocks = await listCaseKindBlocks(tx, { orgId: rc.orgId, hostRole }, property);
    return jsonOk({ data: { ...property, available_case_kinds: available, host_role: hostRole, case_blocks: caseBlocks } });
  });
}

// 物件還沒成立（申請階段）或所有權已變更時，分租單位的物件列不得修改，回 409 與
// property_not_established（MIL-222）。申請階段修改申請的內容（名稱、地址等）不受影響。
export async function PUT(request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!isUlid(id)) return propertyNotFound();
  const body = await readJson(request);
  try {
    return await inOrgTx(async (tx) => {
      // 先 authorize（含確認物件存在）再驗本文：本文有誤時，也不洩漏別的組織的物件存在
      await authorize(tx, 'property.manage', { type: 'property', id });
      const current = await getProperty(tx, id);
      if (!current) return propertyNotFound();
      if (current.archived_at) return jsonError(409, '物件已封存，不能編輯');
      const parsed = parsePropertyInput(body);
      if (!parsed.ok) return jsonError(400, parsed.error);
      const updated = await updateProperty(tx, id, parsed.value);
      return updated ? jsonOk({ data: { id: updated.id } }) : propertyNotFound();
    });
  } catch (error) {
    // 例外讓交易回滾。updateProperty 在任何寫入之前丟出，資料庫的觸發器丟出時整句 UPDATE 已退掉
    if (error instanceof PropertyNotEstablishedError) return propertyNotEstablished();
    if (error instanceof SourcePropertyReadOnlyError) return propertyReadOnly();
    throw error;
  }
}

/**
 * 刪除物件。物件有任何合約時改為封存（P0-06 AC8），回應的 result 告訴前端是 deleted 還是 archived。
 * 物件上有交給別的組織接手、租期還沒屆滿的案件時，另外回 occupied: true。
 */
export async function DELETE(_request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!isUlid(id)) return propertyNotFound();
  try {
    return await inOrgTx(async (tx) => {
      await authorize(tx, 'property.manage', { type: 'property', id });
      const result = await removeProperty(tx, id);
      if (result === 'not_found') return propertyNotFound();
      // 交出去的案件這個組織讀不到，所以只提醒有人占用，不說是哪一件（#1594）
      const occupied = result === 'archived' && (await hasHandedOverLeaseForProperty(id, tx));
      return jsonOk({ data: { id, result, ...(occupied && { occupied }) } });
    });
  } catch (error) {
    // 業者因為申請而看得到的物件是唯讀的，removeProperty 在任何寫入之前丟出
    if (error instanceof SourcePropertyReadOnlyError) return propertyReadOnly();
    throw error;
  }
}
