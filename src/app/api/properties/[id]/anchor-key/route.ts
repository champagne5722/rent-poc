import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { jsonOk, jsonError } from '@/lib/http';
import { inOrgTx, readJson } from '@/lib/org-route';
import { isUlid } from '@/lib/pg/ulid';
import { getOwnershipNodeStatus, getRekeyState } from '@/lib/ownership';
import { REKEY_LOCKED_WHILE_PENDING_MESSAGE, REKEY_REVIEW_MESSAGE } from '@/lib/ownership/messages';
import {
  AnchorKeyLockedError,
  AnchorKeyRejectedError,
  SourcePropertyReadOnlyError,
  getProperty,
  parseAnchorKey,
  setPropertyAnchorKey,
} from '@/lib/properties';
import { propertyNotFound } from '@/lib/properties/not-found';
import { propertyReadOnly } from '@/lib/properties/source-read-only';

type Ctx = { params: Promise<{ id: string }> };

// 與 [id]/route.ts 相同：格式錯誤、別的組織、不存在的 ID，回應必須逐位元相同（P0-02 AC1），
// 權限不足也走同一個回應（ADR-0023 決議 6），所以統一用 propertyNotFound()。

/**
 * 讀這個物件最新一筆修正建號的狀態與結果（MIL-219）。只含呼叫者自己組織的資料。
 * 回 200 與 { data: { id, rekey } }，rekey 的形狀見 src/lib/types.ts 的 PropertyAnchorRekey：
 * status 是 none（沒送過）、pending（等平台營運者決定）、approved（建號已改）、rejected（附營運者寫的原因，可以再送一次修正）。
 * pending 而且 has_transcript 是 false 時，使用者要先用 POST .../anchor-key/transcript 補傳新謄本，營運者才能核准。
 * 新建號有沒有被別人使用、營運者內部的考量，這裡看不出來（ADR-0028 決議 1）。
 */
export async function GET(_request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!isUlid(id)) return propertyNotFound();
  return inOrgTx(async (tx) => {
    await authorize(tx, 'property.read', { type: 'property', id });
    const rekey = await getRekeyState(tx, id);
    if (!rekey) return propertyNotFound();
    return jsonOk({ data: { id, rekey } });
  });
}

/**
 * 補建號與修正建號（MIL-143、MIL-196）。物件通過文件核對前，使用者能自行填入或修正建號。
 * 回應與登錄物件相同（ADR-0028 決議 1）：鍵有沒有撞到別的組織、有沒有超過次數，回應都一樣。
 * 唯一的例外是鍵已被自己的組織登錄：回自己既有的那一筆。
 * 物件已通過文件核對時，鍵不直接改：回 change_requested: true，修正送審核台（MIL-201）。
 * 文件正在核對時回 409 review_in_progress。
 * 回 change_requested 之後，使用者必須補傳新謄本（POST .../anchor-key/transcript），營運者才能核准（MIL-219）。
 */
export async function POST(request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!isUlid(id)) return propertyNotFound();
  const body = await readJson(request);
  try {
    return await inOrgTx(async (tx) => {
      // 先 authorize（含確認物件存在）再驗本文：本文有誤時，也不洩漏別的組織的物件存在
      await authorize(tx, 'property.manage', { type: 'property', id });
      const current = await getProperty(tx, id);
      if (!current) return propertyNotFound();
      if (current.archived_at) return jsonError(409, '物件已封存，不能補建號');
      // 文件正在核對時不能修正：營運者拿送件當下的鍵比對謄本。只取決於自己組織的節點，與別的組織無關
      if ((await getOwnershipNodeStatus(tx, id)) === 'pending_verification') {
        return jsonError(409, REKEY_LOCKED_WHILE_PENDING_MESSAGE, 'review_in_progress');
      }
      const key = parseAnchorKey(body);
      if (!key.ok) return jsonError(400, key.error);
      const result = await setPropertyAnchorKey(tx, id, key.value);
      switch (result.kind) {
        case 'not_found':
          return propertyNotFound();
        case 'accepted':
          return jsonOk({ data: { id, anchor: result.anchor, verification_status: current.verification_status } });
        case 'rekey_requested':
          // 物件已通過核對：鍵維持原樣，修正改送審核台。只取決於自己組織的核對結果（MIL-201）
          return jsonOk({
            data: { id, anchor: result.anchor, verification_status: current.verification_status, change_requested: true, message: REKEY_REVIEW_MESSAGE },
          });
        case 'existing':
          return jsonOk({ data: { id: result.propertyId, existing: true } });
      }
    });
  } catch (error) {
    // 例外讓交易回滾（PostgreSQL 在函式丟錯後交易已中止）
    if (error instanceof AnchorKeyLockedError) return jsonError(409, error.message);
    if (error instanceof AnchorKeyRejectedError) return jsonError(400, error.message);
    // 業者因為申請而看得到的物件是唯讀的，不能補建號（MIL-210 後半）
    if (error instanceof SourcePropertyReadOnlyError) return propertyReadOnly();
    throw error;
  }
}
