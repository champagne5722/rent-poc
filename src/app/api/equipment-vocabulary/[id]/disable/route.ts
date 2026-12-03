import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { jsonOk, jsonError } from '@/lib/http';
import { inOrgTx } from '@/lib/org-route';
import { isUlid } from '@/lib/pg/ulid';
import { disableItem } from '@/lib/properties';

type Ctx = { params: Promise<{ id: string }> };

// 停用種類（#508）：單向，沒有重新啟用，也沒有刪除。只有管理員。
// 格式錯誤、別的組織的與不存在的 ID 回應相同。
export async function POST(_request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  return inOrgTx(async (tx) => {
    await authorize(tx, 'movable.kind.disable', { type: 'org' });
    if (!isUlid(id)) return jsonError(404, '找不到這個種類');
    const result = await disableItem(tx, id);
    if (result === 'not_found') return jsonError(404, '找不到這個種類');
    return jsonOk({ data: { id } });
  });
}
