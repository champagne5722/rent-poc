import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { jsonError, jsonOk } from '@/lib/http';
import { inOrgTx, readJson } from '@/lib/org-route';
import { replaceMovable, type Replacement } from '@/lib/movables';
import { asRecord, movableFailure, parseMovableFields, parseQuantity } from '@/lib/movables/input';

type Ctx = { params: Promise<{ id: string }> };

// 汰換（#512）：舊的標成不再使用，新的記下它取代了哪一筆。管理員與業務人員。
// replacement.movable_id 是選一筆已存在的使用中動產，沒帶就是當場登記（欄位與登記相同，種類與位置沒帶時沿用舊的）。
export async function POST(request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const record = asRecord(await readJson(request));
  const quantity = parseQuantity(record);
  const input = asRecord(record.replacement);
  const fields = parseMovableFields(input);

  return inOrgTx(async (tx) => {
    await authorize(tx, 'movable.retire', { type: 'org' });
    if (!quantity.ok) return jsonError(400, quantity.error);
    if (!fields.ok) return jsonError(400, fields.error);
    const replacement: Replacement =
      typeof input.movable_id === 'string'
        ? { kind: 'existing', movableId: input.movable_id }
        : { kind: 'register', ...(typeof input.kind_id === 'string' ? { kindId: input.kind_id } : {}), ...fields.value };
    const result = await replaceMovable(tx, id, { quantity: quantity.value, replacement });
    if (result.ok) return jsonOk({ data: { retired: result.retired, remaining: result.remaining, replacement: result.replacement } });
    const { status, message } = movableFailure(result.reason);
    return jsonError(status, message);
  });
}
