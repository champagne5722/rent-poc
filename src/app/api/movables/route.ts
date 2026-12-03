import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { jsonError, jsonOk } from '@/lib/http';
import { inOrgTx, readJson } from '@/lib/org-route';
import { registerMovable } from '@/lib/movables';
import { asRecord, movableFailure, parseMovableFields } from '@/lib/movables/input';

// 登記動產（#509，規格 #461）：只必須帶 kind_id，其餘選填。管理員與業務人員。
// 取代的動產與拆分來源不由這個入口設定（本文帶了也不讀），由 #512 的汰換與拆分流程設定。
// 列表由 #522 做。
export async function POST(request: NextRequest) {
  const record = asRecord(await readJson(request));
  if (typeof record.kind_id !== 'string' || record.kind_id.trim() === '') return jsonError(400, '請選擇種類');
  const parsed = parseMovableFields(record);
  if (!parsed.ok) return jsonError(400, parsed.error);

  return inOrgTx(async (tx) => {
    await authorize(tx, 'movable.register', { type: 'org' });
    const result = await registerMovable(tx, { kindId: record.kind_id as string, ...parsed.value });
    if (result.ok) return jsonOk({ data: result.movable }, { status: 201 });
    const { status, message } = movableFailure(result.reason);
    return jsonError(status, message);
  });
}
