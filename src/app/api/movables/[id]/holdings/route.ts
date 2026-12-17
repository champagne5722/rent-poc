import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { jsonError, jsonOk } from '@/lib/http';
import { inOrgTx, readJson } from '@/lib/org-route';
import { getMovable, movableHoldings, replaceMovableHoldings } from '@/lib/movables';
import { asRecord, holdingFailure, movableFailure, parseHoldings } from '@/lib/movables/input';

type Ctx = { params: Promise<{ id: string }> };

// 動產目前有效的持有關係（#511）。所有組織角色都能讀。空陣列是歸屬待確認。
export async function GET(_request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  return inOrgTx(async (tx) => {
    await authorize(tx, 'movable.read', { type: 'org' });
    if (!(await getMovable(tx, id))) {
      const { status, message } = movableFailure('not_found');
      return jsonError(status, message);
    }
    return jsonOk({ data: (await movableHoldings(tx, [id])).get(id) ?? [] });
  });
}

// 修改持有（#511）：本文的 holdings 是修改後的全部。管理員與業務人員。只能選組織已有的所有權人。
export async function PUT(request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const parsed = parseHoldings(asRecord(await readJson(request)).holdings);
  return inOrgTx(async (tx) => {
    await authorize(tx, 'movable.holding.update', { type: 'org' });
    if (!parsed.ok) return jsonError(400, parsed.error);
    const result = await replaceMovableHoldings(tx, id, parsed.value);
    if (result.ok) return jsonOk({ data: result.holdings });
    const { status, message } = holdingFailure(result.reason);
    return jsonError(status, message);
  });
}
