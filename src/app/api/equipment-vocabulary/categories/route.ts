import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { jsonOk, jsonError } from '@/lib/http';
import { inOrgTx, readJson } from '@/lib/org-route';
import { addCategory } from '@/lib/properties';
import { MOVABLE_CATEGORY_NATURES, type MovableCategoryNature } from '@/lib/types';

// 新增組織自訂的類別（#508）：必須選性質（physical 實體、service 服務），建立後不得改。只有管理員。
// 列出類別在 GET /api/equipment-vocabulary 的 categories 欄位。
export async function POST(request: NextRequest) {
  const body = await readJson(request);
  const record = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
  const name = typeof record.name === 'string' ? record.name.trim() : '';
  const nature = record.nature;
  if (!name) return jsonError(400, '請輸入類別名稱');
  if (typeof nature !== 'string' || !(MOVABLE_CATEGORY_NATURES as readonly string[]).includes(nature)) {
    return jsonError(400, '請選擇性質：實體或服務');
  }

  return inOrgTx(async (tx) => {
    await authorize(tx, 'movable.category.add', { type: 'org' });
    const added = await addCategory(tx, { name, nature: nature as MovableCategoryNature });
    if (added.ok) return jsonOk({ data: added.category }, { status: 201 });
    return added.reason === 'duplicate' ? jsonError(409, `「${name}」已是動產類別`) : jsonError(400, '請輸入類別名稱');
  });
}
