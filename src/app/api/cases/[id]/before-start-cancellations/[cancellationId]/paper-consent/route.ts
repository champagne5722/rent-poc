import { NextRequest } from 'next/server';
import { checkPaperConsent, recordPaperConsent, type CancellationFailure } from '@/lib/before-start-cancellation/record';
import { parsePaperForm } from '@/lib/before-start-cancellation/request';
import { cancellationFailureResponse, cancellationIdsOf, manageAsHost, orgContext, undeliveredAfterSend, type CancellationCtx } from '@/lib/before-start-cancellation/route-support';
import { caseNotFound } from '@/lib/case-store/route';
import { buildObjectKey, EVIDENCE_TYPES, getFileStore, sha256Hex } from '@/lib/file-store';
import { jsonError, jsonOk } from '@/lib/http';
import { dispatchNotices } from '@/lib/inspection-records/route-support';
import { newUlid } from '@/lib/pg/ulid';

// 起租前解除的紙本同意（#1561）。multipart/form-data：
//   evidence        雙方簽名的掃描檔（PDF、JPEG、PNG，5 MB 以內）
//   signedOn        最後一位簽名的日期
//   signerPartyIds  紙上簽名的承租人與共同承租人，每位一個。少一位回 422 signature_missing，什麼都不寫
//   confirmed       必須是 true。同意之後案件立刻結案、應收全部取消，不能復原
//
// 授權與檢查 → 交易外寫掃描檔 → 開交易上鎖後再檢查一次並寫入 → 沒寫進去時刪掉剛寫的檔。
// 完成時寄信給每一位承租人，附上掃描檔。回應的 tenantNotices 是總共幾位，與沒有收到的是誰、為什麼（讀不到結果時是 null）。

export async function POST(request: NextRequest, { params }: CancellationCtx) {
  const ids = await cancellationIdsOf(params);
  if (!ids) return caseNotFound();
  const rc = await orgContext();
  if (rc instanceof Response) return rc;
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return jsonError(400, '無法讀取上傳的表單');
  }
  const parsed = await parsePaperForm(form);
  if (!parsed.ok) return jsonError(parsed.status, parsed.message);
  const { file, signedOn, signerPartyIds } = parsed.value;
  const consent = { ...ids, signedOn, signerPartyIds };

  const checked = await manageAsHost(rc, ids.caseId, async (tx): Promise<{ ok: true } | { ok: false; failure: CancellationFailure }> => {
    const failure = await checkPaperConsent(tx, consent);
    return failure ? { ok: false, failure } : { ok: true };
  });
  if (checked instanceof Response) return checked;
  if (!checked.ok) return cancellationFailureResponse(checked.failure);

  const key = buildObjectKey(rc.orgId, 'before-start-cancellation', `${newUlid()}.${EVIDENCE_TYPES[file.contentType]}`);
  await getFileStore('general').write(key, file.bytes, { contentType: file.contentType });
  let saved = false;
  try {
    const evidence = { objectKey: key, sha256: sha256Hex(file.bytes), fileName: file.name, contentType: file.contentType };
    const result = await manageAsHost(rc, ids.caseId, (tx) => recordPaperConsent(tx, { ...consent, evidence, actorPartyId: rc.partyId }));
    if (result instanceof Response) return result;
    if (!result.ok) return cancellationFailureResponse(result.failure);
    saved = true;
    await dispatchNotices(rc.orgId, result.notices);
    return jsonOk({
      data: {
        cancellation: result.cancellation,
        case: { state: 'closed', endSource: 'before_start_cancellation', cancelledPeriods: result.cancelledPeriods },
        tenantNotices: { total: result.tenantCount, undelivered: await undeliveredAfterSend(rc, result.cancellation, ids.caseId) },
      },
    });
  } finally {
    // 沒寫進去的檔案不會被任何紀錄引用
    if (!saved) await getFileStore('general').delete(key).catch((error) => console.error('[before-start-cancellation] 刪除未使用的掃描檔失敗', error));
  }
}
