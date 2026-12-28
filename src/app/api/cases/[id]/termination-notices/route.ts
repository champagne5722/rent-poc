import { NextRequest } from 'next/server';
import { caseIdOf, caseNotFound, type CaseRouteCtx } from '@/lib/case-store/route';
import { jsonError, jsonOk } from '@/lib/http';
import { memberCanWrite } from '@/lib/inspection-records/route-support';
import { isValidEffectiveDate } from '@/lib/ledger/header';
import { readInOrgTx } from '@/lib/org-route';
import { checkAccess } from '@/lib/authorize';
import { hostNoticesView, memberNoticesView } from '@/lib/termination-notices/options';
import { parseNoticeRequest } from '@/lib/termination-notices/request';
import { memberContext, readAsMember, readNoticeBody, writeNotice } from '@/lib/termination-notices/route-support';

// 終止通知（#1603，規格 #1585「終止通知」）。
//
// GET：主辦組織看全部的通知（含被更正的）；案件的出租人與承租人只看有效那一筆的種類、日期與原因。
//   能登記的屋主另外看得到催告日、自己附的檔名與案件還沒進退租中的原因。
//   能登記的人另外讀到 options：這件案件能用的依據、能不能記 Email、欠租月數（只給人看）。
//   帶 ?servedOn=YYYY-MM-DD 時，每種依據另給最早的終止日。
// POST：登記已經送達的通知。multipart/form-data，證明檔必填（欄位 evidence，PDF、JPEG、PNG，5 MB 以內）。
//   主辦組織的管理員與業務人員；代管案件的委託範圍不含點交時，由屋主登記。
//   已經入住的案件同一個交易進退租中；還沒入住、或有進行中的續約時維持生效中，case.hold 是原因。
// 沒有權限、別的組織與案件不存在，回應相同（404）。

export async function GET(request: NextRequest, { params }: CaseRouteCtx) {
  const caseId = await caseIdOf(params);
  if (!caseId) return caseNotFound();
  const servedOn = request.nextUrl.searchParams.get('servedOn');
  if (servedOn !== null && !isValidEffectiveDate(servedOn)) return jsonError(400, '送達日必須是存在的日期（YYYY-MM-DD）');
  const rc = await memberContext();
  if (rc instanceof Response) return rc;

  if (rc.kind === 'org') {
    const found = await readInOrgTx(async (tx) => {
      const check = await checkAccess(tx, 'termination_notice.read', { type: 'case', id: caseId });
      if (!check.allowed || check.grant.via !== 'host_org') return null;
      const record = await checkAccess(tx, 'termination_notice.record', { type: 'case', id: caseId });
      return hostNoticesView(tx, caseId, { canRecord: record.allowed, servedOn });
    });
    if (!found.ok) return found.response;
    if (found.value) return jsonOk({ data: found.value });
  }
  return readAsMember(rc, caseId, async (tx) => jsonOk({ data: await memberNoticesView(tx, caseId, { partyId: rc.partyId, canWrite: memberCanWrite(rc), servedOn }) }));
}

export async function POST(request: NextRequest, { params }: CaseRouteCtx) {
  const caseId = await caseIdOf(params);
  if (!caseId) return caseNotFound();
  const rc = await memberContext();
  if (rc instanceof Response) return rc;
  const body = await readNoticeBody(request);
  if ('error' in body) return body.error;
  const parsed = parseNoticeRequest(body.fields);
  if (!parsed.ok) return jsonError(400, parsed.message);
  if (!body.upload) return jsonError(400, '請附上送達的證明檔：郵件回執、Email 畫面，或對方簽收的通知', 'evidence_required');
  return writeNotice(rc, { caseId, notice: parsed.value, correction: null }, body.upload);
}
