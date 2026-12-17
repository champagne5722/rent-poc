import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { jsonError, jsonOk } from '@/lib/http';
import { inOrgTx, readJson } from '@/lib/org-route';
import { retireMovable, type RetireInput } from '@/lib/movables';
import { asRecord, movableFailure, parseQuantity } from '@/lib/movables/input';

type Ctx = { params: Promise<{ id: string }> };

// 標記不再使用（#512）：原因是報廢、移出或登錄錯誤。管理員與業務人員。汰換走 replace。
// quantity 小於目前的數量時，系統先拆成兩筆，再標記拆出來的那一筆。登錄錯誤必須帶 confirmed: true。
export async function POST(request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const record = asRecord(await readJson(request));
  const quantity = parseQuantity(record);

  return inOrgTx(async (tx) => {
    await authorize(tx, 'movable.retire', { type: 'org' });
    if (!quantity.ok) return jsonError(400, quantity.error);
    const result = await retireMovable(tx, id, { reason: record.reason as RetireInput['reason'], quantity: quantity.value, confirmed: record.confirmed === true });
    if (result.ok) return jsonOk({ data: { retired: result.retired, remaining: result.remaining } });
    const { status, message } = movableFailure(result.reason);
    return jsonError(status, message);
  });
}
