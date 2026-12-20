import { NextRequest } from 'next/server';
import { withCaseMemberTx } from '@/lib/case-store';
import { discardPhoto, getFileStore, PHOTO_ERROR_MESSAGES, readPhotoUpload, storePhoto, type PhotoUpload, type StoredPhoto } from '@/lib/file-store';
import { jsonError, jsonOk, readJson } from '@/lib/http';
import { newUlid } from '@/lib/pg/ulid';
import { listAnnexRows, listRepairsForLessee, MAX_PHOTOS_PER_TENANT_REPORT, parseReportInput, prepareLesseeRepairReport, reportRepairByLessee } from '@/lib/repairs';
import { createFailureResponse } from '@/lib/repairs/route-support';
import { toTenantAnnexRow, toTenantRepairView } from '@/lib/tenant';
import { caseIdOf, caseNotFound, inTenantContext, type CaseRouteCtx } from '@/lib/tenant/route';

// 承租人的報修（MIL-141，ADR-0051 決議 10）。經 withCaseMemberTx，承租人與共同承租人只讀寫自己案件的修繕紀錄。
// 回應一律經白名單 mapper（toTenantRepairView）：沒有別人的 party ID、內部備註。費用與付款方只在付款方或墊付人是承租人時有值。
//
// GET：列出案件的修繕紀錄與「已轉知屋主」的紀錄，新的在前。動作 repair.read，結案後仍可讀。
//   回應：200 { data: TenantRepairView[], annexRows: TenantAnnexRow[] }。annexRows 是合約的設備附件列，報修時選對應設備用。
// POST：報修。動作 repair.report，案件在 active、move_out、settling。
//   請求：JSON { description, location?, annexRowNo? }，或 multipart/form-data（description、location、annexRowNo、最多 3 張 photo，每張 10 MB 以內，JPEG 或 PNG）。
//   報修人、管道（平台）與報修日（今天）由伺服器決定，請求不得帶。annexRowNo 是設備附件的列序號，動產編號由伺服器從那一列帶出（#518）。多餘的欄位回 400，不默默忽略。
//   報修後不能補照片，所以照片要在這一次送出。狀態是已報修，站內通知（不放報修內容）：代管案件、委託範圍不含修繕時送屋主（#1080），其餘送主辦組織。
//   順序：先過權限與狀態檢查（失敗就不讀請求本文、不寫檔，非成員的回應與案件不存在逐位元相同），再驗請求，
//   再寫檔（交易外），再開交易存紀錄與稽核。交易失敗時刪掉剛寫的檔。
//   回應：201 { data: TenantRepairView }。

const REPORT_FIELDS: readonly string[] = ['description', 'location', 'annexRowNo'];
const TOO_MANY_PHOTOS = `報修最多 ${MAX_PHOTOS_PER_TENANT_REPORT} 張照片`;

interface ReportRequest {
  fields: { description?: unknown; location?: unknown; annexRowNo?: unknown };
  files: File[];
}

/** 讀請求。JSON 與 multipart 兩種。不認得的欄位直接拒絕，承租人不能指定報修人、管道與報修日。 */
async function readReportRequest(request: NextRequest): Promise<{ ok: true; value: ReportRequest } | { ok: false; response: Response }> {
  if (!(request.headers.get('content-type') ?? '').toLowerCase().startsWith('multipart/form-data')) {
    const json = await readJson(request);
    if (typeof json !== 'object' || json === null || Array.isArray(json)) return { ok: false, response: jsonError(400, '請求本文必須是物件') };
    const extra = Object.keys(json).filter((k) => !REPORT_FIELDS.includes(k));
    if (extra.length > 0) return { ok: false, response: jsonError(400, `不認得的欄位：${extra.join('、')}`) };
    const { description, location, annexRowNo } = json as Record<string, unknown>;
    return { ok: true, value: { fields: { description, location, annexRowNo }, files: [] } };
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return { ok: false, response: jsonError(400, '無法讀取上傳的表單') };
  }
  const extra = [...new Set([...form.keys()])].filter((k) => k !== 'photo' && !REPORT_FIELDS.includes(k));
  if (extra.length > 0) return { ok: false, response: jsonError(400, `不認得的欄位：${extra.join('、')}`) };
  const files = form.getAll('photo').filter((v): v is File => typeof v !== 'string' && v.size > 0);
  const description = form.get('description');
  const location = form.get('location');
  const annexRowNo = form.get('annexRowNo');
  return {
    ok: true,
    value: { fields: { description: typeof description === 'string' ? description : undefined, location: typeof location === 'string' ? location : undefined, annexRowNo: annexRowNo === null ? undefined : typeof annexRowNo === 'string' && /^\d+$/.test(annexRowNo) ? Number(annexRowNo) : NaN }, files },
  };
}

export async function GET(_request: NextRequest, { params }: CaseRouteCtx) {
  const caseId = await caseIdOf(params);
  if (!caseId) return caseNotFound();
  return inTenantContext(async (rc) => {
    const { views, annexRows } = await withCaseMemberTx(rc, { caseId, action: 'repair.read' }, async (tx) => ({ views: await listRepairsForLessee(tx), annexRows: await listAnnexRows(tx, tx.caseId) }));
    return jsonOk({ data: views.map((v) => toTenantRepairView(v, rc.partyId)), annexRows: annexRows.map(toTenantAnnexRow) });
  });
}

export async function POST(request: NextRequest, { params }: CaseRouteCtx) {
  const caseId = await caseIdOf(params);
  if (!caseId) return caseNotFound();
  return inTenantContext(async (rc) => {
    const target = { caseId, action: 'repair.report' } as const;
    const prepared = await withCaseMemberTx(rc, target, (tx) => prepareLesseeRepairReport(tx));
    if (!prepared.ok) return createFailureResponse(prepared.reason);

    const read = await readReportRequest(request);
    if (!read.ok) return read.response;
    const parsed = parseReportInput({ description: read.value.fields.description, location: read.value.fields.location, annexRowNo: read.value.fields.annexRowNo }, false);
    if (!parsed.ok) return jsonError(400, parsed.error);
    if (read.value.files.length > MAX_PHOTOS_PER_TENANT_REPORT) return jsonError(400, TOO_MANY_PHOTOS, 'too_many_photos');
    const uploads: PhotoUpload[] = [];
    for (const file of read.value.files) {
      const upload = await readPhotoUpload(file);
      if (!upload.ok) return jsonError(upload.error === 'too_large' ? 413 : 400, PHOTO_ERROR_MESSAGES[upload.error]);
      uploads.push(upload.upload);
    }

    const recordId = newUlid();
    const store = getFileStore('general');
    const stored: StoredPhoto[] = [];
    let saved = false;
    try {
      for (const upload of uploads) stored.push(await storePhoto(store, prepared.orgId, 'repair', recordId, upload));
      const result = await withCaseMemberTx(rc, target, (tx) =>
        reportRepairByLessee(tx, { id: recordId, report: parsed.value, photos: stored.map((s) => ({ stored: s, caption: '' })) }),
      );
      if (!result.ok) return result.reason === 'too_many_photos' ? jsonError(400, TOO_MANY_PHOTOS, 'too_many_photos') : createFailureResponse(result.reason);
      saved = true;
      return jsonOk({ data: toTenantRepairView(result.view, rc.partyId) }, { status: 201 });
    } finally {
      if (!saved) for (const s of stored) await discardPhoto(store, s.objectKey);
    }
  });
}
