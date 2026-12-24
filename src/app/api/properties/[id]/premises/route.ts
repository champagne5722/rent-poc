import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { jsonError, jsonOk } from '@/lib/http';
import { inOrgTxAs, readJson } from '@/lib/org-route';
import { isUlid } from '@/lib/pg/ulid';
import { parsePremisesMark } from '@/lib/premises-mark';
import { premisesMarkOwnerOnly } from '@/lib/premises-mark/owner-only';
import { readPremisesMark, writePremisesMark } from '@/lib/premises-mark/repository';
import { getProperty } from '@/lib/properties';
import { propertyNotFound } from '@/lib/properties/not-found';
import { propertyReadOnly } from '@/lib/properties/source-read-only';

type Ctx = { params: Promise<{ id: string }> };

const archived = () => jsonError(409, '物件已封存，不能修改登記標示', 'archived');
const viewOrNotFound = (view: Awaited<ReturnType<typeof readPremisesMark>>) => (view ? jsonOk({ data: view }) : propertyNotFound());

// 物件的登記標示（#1480，規格 #1478 第 2、3、8 點，ADR-0120）。回應的形狀是 src/lib/premises-mark/types.ts 的 PropertyPremisesMark。
// 讀：呼叫者的組織持有這個物件（自己的物件列，或因為有效的申請而持有），和讀物件相同。
// 寫：整份取代。登錄申請階段由提出申請的組織寫；物件成立後只有所有權已核對的組織能寫。
//   業者因為申請而持有：409 property_read_only，和業者改屋主的物件相同。
//   呼叫者自己的那一筆已封存：409。所有權沒有核對：409 premises_mark_owner_only。
// 格式錯誤的 ID、別的組織的 ID、不存在的 ID，讀與寫的回應逐位元相同（P0-02 AC1），統一用 propertyNotFound()。
// 先確認物件存在再驗本文：本文有誤時，也不洩漏別的組織的物件存在。

/** 讀物件的登記標示、還差哪幾項、呼叫者能不能改、最後修改時間。 */
export async function GET(_request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!isUlid(id)) return propertyNotFound();
  return inOrgTxAs(async (tx) => {
    await authorize(tx, 'property.read', { type: 'property', id });
    const property = await getProperty(tx, id);
    if (!property) return propertyNotFound();
    return viewOrNotFound(await readPremisesMark(tx, property.rental_unit_id));
  });
}

/** 整份取代物件的登記標示。本文是 { mark: PremisesMark }，部分填寫合法。回傳和讀取相同的內容。 */
export async function PUT(request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!isUlid(id)) return propertyNotFound();
  const body = await readJson(request);
  return inOrgTxAs(async (tx, rc) => {
    await authorize(tx, 'property.manage', { type: 'property', id });
    const property = await getProperty(tx, id);
    if (!property) return propertyNotFound();
    if (property.source) return propertyReadOnly();
    if (property.archived_at) return archived();
    const mark = typeof body === 'object' && body !== null && 'mark' in body ? (body as { mark: unknown }).mark : undefined;
    const parsed = parsePremisesMark(mark);
    if (!parsed.ok) {
      return jsonError(400, parsed.error, { extra: { field: parsed.field, ...(parsed.rowIndex === undefined ? {} : { row_index: parsed.rowIndex }) } });
    }
    const result = await writePremisesMark(tx, property.rental_unit_id, parsed.value, rc.userId);
    if (result === 'not_found') return propertyNotFound();
    if (result === 'read_only') return propertyReadOnly();
    if (result === 'archived') return archived();
    if (result === 'not_verified') return premisesMarkOwnerOnly();
    return viewOrNotFound(await readPremisesMark(tx, property.rental_unit_id));
  });
}
