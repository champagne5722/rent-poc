import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { jsonOk, jsonError } from '@/lib/http';
import { inOrgTx, readJson } from '@/lib/org-route';
import { addCustomItem, listCategories, listVocabulary } from '@/lib/properties';

// 設備詞彙庫（ADR-0008）：動產的種類字典，組織層級，每個組織各有一份：平台預設加組織自訂。
// 每個種類屬於一個類別（#508）。GET 回 data（種類）與 categories（類別）。
// 預設只列新登記時能選的項目：不含停用的種類，也不含停用類別底下的種類。管理畫面帶 include_disabled=true。
// 種類與類別都不得刪除，只能停用（見 [id]/disable 與 categories/[id]/disable）。

export async function GET(request: NextRequest) {
  const includeDisabled = request.nextUrl.searchParams.get('include_disabled') === 'true';
  return inOrgTx(async (tx) => {
    await authorize(tx, 'property.read', { type: 'org' });
    const data = await listVocabulary(tx, { includeDisabled });
    const categories = await listCategories(tx, { includeDisabled });
    return jsonOk({ data, categories });
  });
}

export async function POST(request: NextRequest) {
  const body = await readJson(request);
  const field = (key: string) =>
    typeof body === 'object' && body !== null && typeof (body as Record<string, unknown>)[key] === 'string'
      ? ((body as Record<string, string>)[key] as string).trim()
      : '';
  const name = field('name');
  const categoryId = field('category_id');
  if (!name) return jsonError(400, '請輸入設備名稱');
  if (!categoryId) return jsonError(400, '請選擇類別');

  return inOrgTx(async (tx) => {
    await authorize(tx, 'movable.kind.add', { type: 'org' });
    const added = await addCustomItem(tx, name, categoryId);
    if (added.ok) return jsonOk({ data: added.item }, { status: 201 });
    switch (added.reason) {
      case 'duplicate':
        return jsonError(409, `「${name}」已在設備詞彙庫中`);
      case 'category_disabled':
        return jsonError(409, '這個類別已停用，不能再新增種類');
      case 'category_not_found':
        return jsonError(404, '找不到這個類別');
      default:
        return jsonError(400, '請輸入設備名稱');
    }
  });
}
