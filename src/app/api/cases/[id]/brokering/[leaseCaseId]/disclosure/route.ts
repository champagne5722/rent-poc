import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { brokeredCaseOrg, submitDisclosure } from '@/lib/brokering';
import { disclosureFileProblem } from '@/lib/case-documents/disclosure-pdf';
import { caseNotFound } from '@/lib/case-store/route';
import { buildObjectKey, getFileStore, safeEvidenceName, sha256Hex, sniffEvidenceType } from '@/lib/file-store';
import { jsonError, jsonOk } from '@/lib/http';
import { inOrgTx, readInOrgTx } from '@/lib/org-route';
import { isUlid, newUlid } from '@/lib/pg/ulid';
import { dbNow } from '@/lib/pg/clock';

/** 不動產說明書的上限。服務商的單檔上限也是 10 MB 左右。 */
const MAX_BYTES = 10 * 1024 * 1024;

/** 經紀業者上傳不動產說明書（multipart，欄位名 file）。還沒送簽時能換檔，送簽處理中回 409 `disclosure_sending`（#1641）。檔案放在租約的組織底下，ID 不回給畫面。 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string; leaseCaseId: string }> }) {
  const { id, leaseCaseId } = await params;
  if (!isUlid(id) || !isUlid(leaseCaseId)) return caseNotFound();
  const file = await request.formData().then((form) => form.get('file'), () => null);
  if (!(file instanceof File) || file.size === 0) return jsonError(400, '請選要上傳的不動產說明書');
  if (file.size > MAX_BYTES) return jsonError(413, '不動產說明書不得超過 10 MB');

  // 先過權限再寫檔。寫檔在交易外（ADR-0012 決議 10）
  const target = await readInOrgTx(async (tx) => {
    await authorize(tx, 'mandate.broker_lease', { type: 'case', id });
    return brokeredCaseOrg(tx, leaseCaseId);
  });
  if (!target.ok) return target.response;
  if (target.value === null) return jsonError(409, '租約已送簽，或不是居間這件案件的租約', 'wrong_state');

  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.byteLength > MAX_BYTES) return jsonError(413, '不動產說明書不得超過 10 MB');
  if (sniffEvidenceType(bytes) !== 'application/pdf') return jsonError(400, '不動產說明書只收 PDF', 'not_pdf');
  const problem = await disclosureFileProblem(bytes);
  if (problem) return jsonError(400, problem, 'unreadable_pdf');

  const key = buildObjectKey(target.value, 'case-documents', `${newUlid()}.pdf`);
  const store = getFileStore('general');
  await store.write(key, bytes, { contentType: 'application/pdf' });
  let saved = false;
  try {
    const response = await inOrgTx(async (tx) => {
      await authorize(tx, 'mandate.broker_lease', { type: 'case', id });
      const ok = await submitDisclosure(tx, {
        leaseCaseId,
        mandateCaseId: id,
        file: { key, sha256: sha256Hex(bytes), name: safeEvidenceName(file.name, '不動產說明書.pdf'), byteSize: bytes.byteLength },
        now: await dbNow(tx),
      });
      return ok ? jsonOk({ data: { ok: true } }, { status: 201 }) : jsonError(409, '不動產說明書簽署中或已完成，不能換檔', 'wrong_state');
    });
    saved = response.ok;
    return response;
  } finally {
    if (!saved) await store.delete(key).catch((e) => console.error('[brokering] 刪除沒有登記的不動產說明書失敗', e));
  }
}
