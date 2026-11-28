import type { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { STATUTORY_CASE_KINDS, type BusinessType, type StatutoryCaseKind } from '@/lib/cases';
import { jsonError, jsonOk } from '@/lib/http';
import { inOrgTx } from '@/lib/org-route';
import { LOOKUP_MAX_IDS, lookupPracticeEntities } from '@/lib/practice-entities';
import { isUlid } from '@/lib/pg/ulid';

// 執業主體批次查詢（MIL-109，F 線資產總覽 MIL-94）。ids 以逗號分隔，一次查詢完成。
// 回傳名稱、法定稱謂、各業別的驗證狀態。不回統編、組織 ID、人員（ADR-0012 決議 8）。
// 兼營的稱謂要靠案件決定：給 caseKind（lease、management、master_lease、sublease），租賃案件再給 businessType（self_managed、managed）。
// 業務類型只有自管與代管，包租與轉租案件用 caseKind 表達（MIL-203）。

const BUSINESS_TYPES: readonly string[] = ['self_managed', 'managed'];

export async function GET(request: NextRequest): Promise<Response> {
  const params = request.nextUrl.searchParams;
  const ids = (params.get('ids') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (ids.length === 0) return jsonOk({ data: { entities: [] } });
  if (ids.length > LOOKUP_MAX_IDS) return jsonError(400, `一次最多查 ${LOOKUP_MAX_IDS} 個執業主體`);
  const businessType = params.get('businessType');
  if (businessType !== null && !BUSINESS_TYPES.includes(businessType)) return jsonError(400, '業務類型不合法');
  const caseKind = params.get('caseKind');
  if (caseKind !== null && !(STATUTORY_CASE_KINDS as readonly string[]).includes(caseKind)) return jsonError(400, '案件種類不合法');
  // 格式不合的 ID 當作查無，不報錯，也不送進資料庫
  const valid = ids.filter(isUlid);
  return inOrgTx(async (tx) => {
    await authorize(tx, 'practice_entity.lookup', { type: 'org' });
    return jsonOk({ data: { entities: await lookupPracticeEntities(tx, valid, {
      ...(businessType ? { businessType: businessType as BusinessType } : {}),
      ...(caseKind ? { caseKind: caseKind as StatutoryCaseKind } : {}),
    }) } });
  });
}
