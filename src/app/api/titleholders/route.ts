import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { jsonError, jsonOk } from '@/lib/http';
import { inOrgTx, readJson } from '@/lib/org-route';
import { createTitleholder, listOrgTitleholders, parseNewTitleholder } from '@/lib/titleholders';

// 所有權人（#855 丙段，規格 #416 的 #492）。
// GET：自己組織認領的所有權人，三種角色都能讀。
// POST：組織的管理員建立組織來源的所有權人。本文 { kind, name, tax_id?, representative_masked?, relation }。
//   relation 是 own（組織自己的：本人、家族成員、法人本身）或 external（外人，例如出租設備的公司）。外人不當動產的預設持有人。
//   引用無帳號第三人的資料前，組織另外記錄第三人資料的聲明（#464）。
export async function GET() {
  return inOrgTx(async (tx) => {
    await authorize(tx, 'titleholder.read', { type: 'org' });
    return jsonOk({ data: await listOrgTitleholders(tx) });
  });
}

export async function POST(request: NextRequest) {
  const parsed = parseNewTitleholder(await readJson(request));
  if (!parsed.ok) return jsonError(400, parsed.error);
  return inOrgTx(async (tx) => {
    await authorize(tx, 'titleholder.create', { type: 'org' });
    const result = await createTitleholder(tx, parsed.value);
    if (result.ok) return jsonOk({ data: result.titleholder }, { status: 201 });
    if (result.reason === 'forbidden') return jsonError(403, '只有組織的管理員能新增所有權人');
    return jsonError(400, '所有權人的資料不合格式，請確認名稱、統一編號與代表人', result.detail);
  });
}
