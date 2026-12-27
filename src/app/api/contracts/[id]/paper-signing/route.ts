import { NextRequest } from 'next/server';
import { authorize, authorizeIgnoringState, continueOnRecord, dataOrgId } from '@/lib/authorize';
import { contractIdOf, contractNotFound, type ContractRouteCtx } from '@/lib/contracts/route';
import { getFileStore } from '@/lib/file-store';
import { jsonOk } from '@/lib/http';
import { inOrgTx, readInOrgTx } from '@/lib/org-route';
import { hostRefusalResponse, loadPaperContext, PaperHostRefusal, readBodyWithLimit, withHostRefusals } from '@/lib/paper-signing/host';
import { linkJson, statusJson, warningJson } from '@/lib/paper-signing/host-view';
import { dispatchPaperEvent } from '@/lib/paper-signing/route-support';
import { PAPER_SCAN_CONTENT_TYPE, PAPER_SCAN_MAX_BYTES, paperScanKey } from '@/lib/paper-signing/scan-key';
import { findPendingPaperEvent, readPaperStatus } from '@/lib/paper-signing/status';
import { commitUpload, newPaperSigningId, prepareUpload, validatePaperUpload } from '@/lib/paper-signing/upload';
import { signing } from '@/lib/signing-module';

// 紙本簽署的業者端（MIL-249，spec MIL-207）。只有主辦組織的 admin 與 staff。別的組織、案件的其他成員、不存在的合約回同一個 404。
// 紙本送出走 POST /api/contracts/[id]/send，帶 { "method": "paper" }。撤回走 POST /api/contracts/[id]/void，撤回後走 .../copy。

/**
 * 讀紙本簽署的狀態：階段、每位對方席位的確認狀態、掃描檔的摘要、上傳表單的上限與聲明。形狀見 src/lib/paper-signing/host-view.ts。
 * 沒有紙本任務（沒送簽、或用線上方式送簽）回 409 not_paper_task。
 *
 * 補送事件：對方確認後、事件送進簽署模組之前請求中斷時，任務會停在簽署中，沒有任何人能推進。
 * 這裡讀到確認紀錄已經足以完成（全部對方已確認）或已有否認，而任務仍在簽署中，就用與公開入口相同的去重鍵補送事件。
 * 簽署模組只處理一次，重複讀取不會重複送出。補送失敗不影響這次讀取：event_resend 是 failed，下次讀取會再試。
 */
export async function GET(_request: NextRequest, { params }: ContractRouteCtx) {
  const id = await contractIdOf(params);
  if (!id) return contractNotFound();
  return withHostRefusals(async () => {
    const read = await readInOrgTx(async (tx) => {
      await authorize(tx, 'contract.paper_status', { type: 'contract', id });
      const context = await loadPaperContext(tx, id);
      if (!context) return null;
      return { status: await readPaperStatus(tx, context), pending: await findPendingPaperEvent(tx, context) };
    });
    if (!read.ok) return read.response;
    if (!read.value) return contractNotFound();
    let { status } = read.value;
    let resend: 'none' | 'sent' | 'failed' = 'none';
    if (read.value.pending) {
      try {
        await dispatchPaperEvent((input) => signing.ingestDirectEvent(input), read.value.pending.result);
        resend = 'sent';
        // 事件處理完，任務的狀態已經變了。重讀，回應才是補送之後的狀態
        const after = await readInOrgTx(async (tx) => {
          await continueOnRecord(tx, { kind: 'contract', id });
          const context = await loadPaperContext(tx, id);
          return context ? readPaperStatus(tx, context) : null;
        });
        if (after.ok && after.value) status = after.value;
      } catch (error) {
        console.error('[paper-signing] 補送卡住的事件失敗，下次讀取會再試', error);
        resend = 'failed';
      }
    }
    return jsonOk({ data: statusJson(status, resend) });
  });
}

/**
 * 上傳掃描檔。multipart 表單：
 * - file：掃描檔。只收 PDF（檢查檔頭，不信任副檔名與 Content-Type），10 MB 以內。
 * - signed_on：簽署日，YYYY-MM-DD（台北日期），必填，不得晚於今天。
 * - declared_scan_complete、declared_counterparty_informed、declared_authorized：三項聲明，必須全部是 true。
 * - declaration_version：選填。畫面看到的聲明版本，必須等於目前的版本，否則 409 declaration_stale。
 * 前提：合約用紙本送簽、任務在簽署中、還沒有上傳過。一個紙本任務只能上傳一次，第二次回 409 scan_already_uploaded。
 * 傳錯檔的出口是撤回（POST .../void）後複製成新草稿（POST .../copy），沒有替換掃描檔。
 *
 * 順序：先寫檔案（signed-document 的 FileStore），再在同一個組織交易內寫紙本簽署登記、替每位對方席位發確認連結。
 * 資料庫寫入失敗時留下的孤兒檔可以接受，不寫清除排程。
 *
 * 成功回 201：{ data: { paper_signing_id, signed_on, scan: { byte_size, sha256 }, links: [...], warnings: [...] } }。
 * links 的 code 與 path 是確認連結的明碼與站內路徑，只在這次回應出現，平台不寄信，業者在系統外交給對方。
 * warnings 不擋上傳：signed_before_signable_date（簽署日早於可簽日，有 signable_on）、
 * review_delivery_not_recorded（適用審閱期的契約沒有記錄交付日）。
 */
export async function POST(request: NextRequest, { params }: ContractRouteCtx) {
  const id = await contractIdOf(params);
  if (!id) return contractNotFound();
  return withHostRefusals(async () => {
    // 先過權限與前置檢查，再把檔案讀進記憶體
    const checked = await readInOrgTx(async (tx) => {
      // 案件不在簽署中時，authorizeIgnoringState 回 null：沒有進行中的紙本任務，不能上傳
      if ((await authorizeIgnoringState(tx, 'contract.paper_upload', { type: 'contract', id })) === null) {
        throw new PaperHostRefusal('task_not_in_progress');
      }
      return (await prepareUpload(tx, id)) ? { dataOrg: dataOrgId(tx) } : null;
    });
    if (!checked.ok) return checked.response;
    if (!checked.value) return contractNotFound();

    // 本文最多讀到檔案上限加 1 MB（表單的其他欄位很小）。沒有 Content-Length 的請求也擋得住
    const body = await readBodyWithLimit(request, PAPER_SCAN_MAX_BYTES + 1024 * 1024);
    if (body === null) return hostRefusalResponse('file_too_large');
    let form: FormData;
    try {
      form = await new Response(body as BodyInit, { headers: { 'content-type': request.headers.get('content-type') ?? '' } }).formData();
    } catch {
      return hostRefusalResponse('form_invalid');
    }
    const file = form.get('file');
    if (file !== null && typeof file !== 'string' && file.size > PAPER_SCAN_MAX_BYTES) return hostRefusalResponse('file_too_large');
    const validated = validatePaperUpload(
      {
        signedOn: form.get('signed_on'),
        declaredScanComplete: form.get('declared_scan_complete'),
        declaredCounterpartyInformed: form.get('declared_counterparty_informed'),
        declaredAuthorized: form.get('declared_authorized'),
        declarationVersion: form.get('declaration_version') ?? undefined,
        bytes: file !== null && typeof file !== 'string' ? new Uint8Array(await file.arrayBuffer()) : null,
      },
      new Date(),
    );
    if (!validated.ok) return hostRefusalResponse(validated.code);

    // 掃描檔放在資料所在的組織，和紙本簽署登記同一個地方
    const { dataOrg } = checked.value;
    const paperSigningId = newPaperSigningId();
    await getFileStore('signed-document').write(paperScanKey(dataOrg, paperSigningId), validated.bytes, {
      contentType: PAPER_SCAN_CONTENT_TYPE,
    });

    return inOrgTx(async (tx) => {
      await authorize(tx, 'contract.paper_upload', { type: 'contract', id });
      const committed = await commitUpload(tx, {
        orgId: dataOrg,
        contractId: id,
        paperSigningId,
        signedOn: validated.signedOn,
        bytes: validated.bytes,
      });
      if (!committed) return contractNotFound();
      return jsonOk(
        {
          data: {
            paper_signing_id: committed.paperSigningId,
            signed_on: committed.signedOn,
            scan: { byte_size: committed.scan.byteSize, sha256: committed.scan.sha256 },
            links: committed.links.map(linkJson),
            warnings: committed.warnings.map(warningJson),
          },
        },
        { status: 201, headers: { 'Cache-Control': 'no-store' } },
      );
    });
  });
}
