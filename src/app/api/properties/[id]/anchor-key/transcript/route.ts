import { NextRequest } from 'next/server';
import { currentNotice, NOTICE_CATALOG } from '@/lib/consent/notices';
import { requestContext } from '@/lib/current-request-context';
import { getFileStore } from '@/lib/file-store';
import { jsonError, jsonOk } from '@/lib/http';
import { authorizeOnly } from '@/lib/org-route';
import { attachRekeyTranscriptFlow, type TranscriptUpload } from '@/lib/ownership';
import { EVIDENCE_MAX_BYTES } from '@/lib/practice-entities';
import { isUlid } from '@/lib/pg/ulid';
import { propertyNotFound } from '@/lib/properties/not-found';
import { Unauthenticated } from '@/lib/request-context';

type Ctx = { params: Promise<{ id: string }> };

// 與 [id]/route.ts 相同：格式錯誤、別的組織、不存在的 ID，回應必須逐位元相同（P0-02 AC1），統一用 propertyNotFound()。

/**
 * 為開著的修正建號補傳新謄本（MIL-219）。multipart：file（第二類謄本，PDF、PNG 或 JPEG，10 MB 內）。
 * 必須先送出修正（POST .../anchor-key 回 change_requested），而且已同意謄本個資告知（POST .../ownership/consent）。
 * 已補傳過時換成新的檔案。營運者核對新謄本之後才能核准。
 * 回 201 與 { data: { id, transcript_id } }。
 * 回 409 與 code：no_open_request（沒有開著的修正建號）、not_verified（物件沒有已核對的所有權）、archived（物件已封存）。
 * 回 403 與 code consent_required（還沒同意個資告知）。回 400（檔案不合格）。
 * 回應不含新建號有沒有被別人使用的任何線索（ADR-0028 決議 1）。
 */
export async function POST(request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!isUlid(id)) return propertyNotFound();
  let rc;
  try {
    rc = await requestContext();
  } catch (error) {
    if (error instanceof Unauthenticated) return jsonError(401, error.message);
    throw error;
  }
  if (rc.kind !== 'org') return jsonError(403, '此操作需要組織身分');
  // 先過權限，再把檔案讀進記憶體
  const denied = await authorizeOnly('property.manage', { type: 'property', id });
  if (denied) return denied;

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return jsonError(400, '請求本文必須是表單資料');
  }
  const uploaded = form.get('file');
  if (uploaded !== null && typeof uploaded !== 'string' && uploaded.size > EVIDENCE_MAX_BYTES) {
    return jsonError(400, `檔案不得超過 ${EVIDENCE_MAX_BYTES / 1024 / 1024} MB`, { extra: { field: 'file' } });
  }
  const upload: TranscriptUpload | null =
    uploaded !== null && typeof uploaded !== 'string'
      ? { fileName: uploaded.name, contentType: uploaded.type, bytes: new Uint8Array(await uploaded.arrayBuffer()) }
      : null;

  const result = await attachRekeyTranscriptFlow({ orgId: rc.orgId, partyId: rc.partyId, role: rc.role }, id, upload, { store: getFileStore('general') });
  switch (result.status) {
    case 'attached':
      return jsonOk({ data: { id, transcript_id: result.transcriptId } }, { status: 201 });
    case 'invalid':
      return jsonError(400, result.message, { extra: { field: result.field } });
    case 'not_found':
      return propertyNotFound();
    case 'archived':
      return jsonError(409, '物件已封存，不能補傳謄本', 'archived');
    case 'consent_required':
      return jsonError(403, `請先閱讀並同意${currentNotice(NOTICE_CATALOG, 'transcript_id_pii').title}`, 'consent_required');
    case 'no_open_request':
      return jsonError(409, '這個物件沒有等待審核的修正建號，請先送出修正', 'no_open_request');
    case 'not_verified':
      return jsonError(409, '物件目前不能修正建號', 'not_verified');
  }
}
