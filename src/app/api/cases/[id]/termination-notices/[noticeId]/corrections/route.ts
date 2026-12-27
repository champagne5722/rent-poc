import { NextRequest } from 'next/server';
import { caseIdOf, caseNotFound } from '@/lib/case-store/route';
import { jsonError } from '@/lib/http';
import { isUlid } from '@/lib/pg/ulid';
import { parseCorrectionRequest } from '@/lib/termination-notices/request';
import { memberContext, readNoticeBody, writeNotice } from '@/lib/termination-notices/route-support';

// 更正終止通知（#1603）。原本那一筆不改，另加一筆，整筆重填並寫更正的原因。日期與依據重新檢查一次。
// 內容是 JSON（證明檔沿用原本的）或 multipart/form-data（附新的證明檔，欄位 evidence）。
// 生效中與退租中都能更正。退租中更正終止日時，案件佔著的期間跟著改；延後的那一段已有別的契約時回 409 term_overlap，什麼都不寫。

interface Ctx {
  params: Promise<{ id: string; noticeId: string }>;
}

export async function POST(request: NextRequest, { params }: Ctx) {
  const caseId = await caseIdOf(params);
  const { noticeId } = await params;
  if (!caseId || !isUlid(noticeId)) return caseNotFound();
  const rc = await memberContext();
  if (rc instanceof Response) return rc;
  const body = await readNoticeBody(request);
  if ('error' in body) return body.error;
  const parsed = parseCorrectionRequest(body.fields);
  if (!parsed.ok) return jsonError(400, parsed.message);
  return writeNotice(rc, { caseId, notice: parsed.value.notice, correction: { noticeId, reason: parsed.value.correctionReason } }, body.upload);
}
