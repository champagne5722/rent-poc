import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { jsonOk, jsonError } from '@/lib/http';
import { inOrgTx } from '@/lib/org-route';
import { isUlid } from '@/lib/pg/ulid';
import { disableCategory } from '@/lib/properties';

type Ctx = { params: Promise<{ id: string }> };

// 停用類別（#508）：單向，沒有重新啟用，也沒有刪除。只有管理員。
// 底下的種類不改欄位，新登記時一併不出現。格式錯誤、別的組織的與不存在的 ID 回應相同。
export async function POST(_request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  return inOrgTx(async (tx) => {
    await authorize(tx, 'movable.category.disable', { type: 'org' });
    if (!isUlid(id)) return jsonError(404, '找不到這個類別');
    const result = await disableCategory(tx, id);
    if (result === 'not_found') return jsonError(404, '找不到這個類別');
    return jsonOk({ data: { id } });
  });
}
