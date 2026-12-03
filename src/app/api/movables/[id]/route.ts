import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { jsonError, jsonOk } from '@/lib/http';
import { inOrgTx, readJson } from '@/lib/org-route';
import { getMovable, updateMovable } from '@/lib/movables';
import { asRecord, movableFailure, parseMovableFields } from '@/lib/movables/input';
import { isUlid } from '@/lib/pg/ulid';

type Ctx = { params: Promise<{ id: string }> };

// 格式錯誤的 ID、別的組織的 ID、不存在的 ID，回應必須逐位元相同，所以都走 movableFailure('not_found')。
const notFound = () => {
  const { status, message } = movableFailure('not_found');
  return jsonError(status, message);
};

// 讀單筆動產（#509）。所有組織角色都能讀。
export async function GET(_request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  return inOrgTx(async (tx) => {
    await authorize(tx, 'movable.read', { type: 'org' });
    const movable = isUlid(id) ? await getMovable(tx, id) : null;
    return movable ? jsonOk({ data: movable }) : notFound();
  });
}

// 修改動產（#509）：只改使用中的，管理員與業務人員。只放要改的欄位，沒放的不動。
// 本文帶 kind_id 回 400：種類建立後不得改，選錯時標記不再使用再重新登記（#461 定案 D7）。
export async function PUT(request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const record = asRecord(await readJson(request));
  const parsed = parseMovableFields(record);

  return inOrgTx(async (tx) => {
    await authorize(tx, 'movable.update', { type: 'org' });
    if (!isUlid(id)) return notFound();
    if (record.kind_id !== undefined) return jsonError(400, '種類登記後不能改。選錯時請標記不再使用，再重新登記');
    if (!parsed.ok) return jsonError(400, parsed.error);
    const result = await updateMovable(tx, id, parsed.value);
    if (result.ok) return jsonOk({ data: result.movable });
    const { status, message } = movableFailure(result.reason);
    return jsonError(status, message);
  });
}
