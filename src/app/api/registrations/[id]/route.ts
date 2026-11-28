import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { jsonOk } from '@/lib/http';
import { inOrgTxAs } from '@/lib/org-route';
import { getPropertyOwnership } from '@/lib/ownership';
import { isUlid } from '@/lib/pg/ulid';
import { getRegistration } from '@/lib/properties';
import { propertyNotFound } from '@/lib/properties/not-found';
import type { RegistrationDetail } from '@/lib/types';

type Ctx = { params: Promise<{ id: string }> };

// 登錄申請的詳情（MIL-221，ADR-0031）。`[id]` 是物件列的 ID，與 /api/properties/[id] 相同。
// 格式錯誤的 ID、別的組織的 ID、不存在的 ID、呼叫者自己的物件（階段不是登錄申請），四者的回應逐位元相同（P0-02 AC1），
// 統一用 propertyNotFound()，與 authorize() 拒絕時的回應相同。
// `data` 是 RegistrationDetail：Registration 加上 ownership（謄本的狀態、給使用者看的固定訊息、最新一次送件、能不能送件、個資告知與同意）。
// 被個案擋住（held）的申請與一般的平台核對中，回應完全相同。
export async function GET(_request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!isUlid(id)) return propertyNotFound();
  return inOrgTxAs(async (tx, rc) => {
    await authorize(tx, 'registration.read', { type: 'property', id });
    const registration = await getRegistration(tx, id);
    if (!registration) return propertyNotFound();
    const ownership = await getPropertyOwnership(tx, id, rc.partyId);
    if (!ownership) return propertyNotFound();
    const detail: RegistrationDetail = { ...registration, ownership };
    return jsonOk({ data: detail });
  });
}
