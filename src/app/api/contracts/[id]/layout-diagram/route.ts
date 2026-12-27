import { NextRequest } from 'next/server';
import { authorize, authorizeIgnoringState, dataOrgId } from '@/lib/authorize';
import { getContract } from '@/lib/contracts';
import { contractIdOf, contractNotFound, type ContractRouteCtx } from '@/lib/contracts/route';
import { getFileStore, PHOTO_ERROR_MESSAGES, PHOTO_MAX_BYTES, readPhotoUpload } from '@/lib/file-store';
import { jsonError, jsonOk } from '@/lib/http';
import {
  attachLayoutDiagram,
  detachLayoutDiagram,
  discardLayoutDiagramFile,
  findLayoutDiagram,
  LAYOUT_DIAGRAM_CONTENT_TYPE,
  layoutDiagramIdOf,
  LayoutDiagramUnreadableError,
  readLayoutDiagramBytes,
  storeLayoutDiagram,
} from '@/lib/lease-premises/layout-diagram';
import { renderLayoutDiagram } from '@/lib/lease-premises/layout-diagram-image';
import { premisesProfileOf } from '@/lib/lease-premises/terms';
import { inOrgTxAs, readInOrgTx } from '@/lib/org-route';
import type { OrgTx } from '@/lib/pg/with-tx';
import type { Contract } from '@/lib/types';

// 契約的位置格局示意圖（#1337，公告第二點（二）1）。一份契約一張，JPEG 或 PNG、10 MB 以內，只存重新編碼過的 JPEG（原始檔與拍攝位置都不留）。
// 收住宅租賃契約，以及包租契約書 v6、轉租契約書 v5 起的草稿（#1317，premisesProfileOf）。轉租的圖自己上傳，不從包租契約帶。
// 寫入（POST 上傳或換圖、DELETE 移除）的權限和存這份草稿相同，只收草稿；讀（GET）的權限和讀這份契約相同。
// 寫檔與處理影像都在交易外（ADR-0012 決議 10）：交易內檢查權限與狀態 → 交易外處理影像與寫檔 → 再開交易寫資料列與契約欄位。
// 被擋下或失敗時刪掉剛寫的檔；換圖與移除時，舊圖沒有別的契約引用才刪資料列，檔案在提交之後刪。
// 提交結果不明（交易丟出例外，而且連查那一列在不在也失敗）時留著剛寫的檔：留孤兒檔比刪掉契約正在引用的圖安全。
// 印出來的那一頁，標題下一行寫門牌與租賃範圍；沒有門牌（登記標示選了「無門牌」）時改寫房屋稅籍編號（lease-premises/layout-diagram-page.ts 的 layoutDiagramCaption）。

const notFound = () => jsonError(404, '這份合約沒有位置格局示意圖', 'layout_diagram_not_found');
const IMAGE_ERRORS = { unreadable: '圖檔讀不出來，檔案可能壞了', too_many_pixels: '圖的像素太高，請先縮小再上傳' } as const;

/** 寫入前的檢查，在交易內：權限、合約存在、仍是草稿、這份合約收位置格局示意圖。 */
async function writableDraft(tx: OrgTx, id: string, lock?: 'update'): Promise<{ response: Response } | { contract: Contract }> {
  await authorizeIgnoringState(tx, 'contract.draft_send', { type: 'contract', id });
  const contract = await getContract(tx, id, lock);
  if (!contract) return { response: contractNotFound() };
  if (contract.status !== 'draft') return { response: jsonError(409, '僅草稿可編輯；已送簽的合約請先撤回') };
  if (!premisesProfileOf(contract.contract_type, contract.fields)) return { response: jsonError(400, '這種合約不收位置格局示意圖', 'layout_diagram_unsupported') };
  return { contract };
}

// 上傳或換圖。multipart/form-data：diagram（JPEG 或 PNG，10 MB 以內）。成功回 201 與 { data: { id, width, height } }。
export async function POST(request: NextRequest, { params }: ContractRouteCtx) {
  const id = await contractIdOf(params);
  if (!id) return contractNotFound();

  const pre: { orgId: string } = { orgId: '' };
  const checked = await inOrgTxAs(async (tx) => {
    const draft = await writableDraft(tx, id);
    if ('response' in draft) return draft.response;
    pre.orgId = dataOrgId(tx);
    return jsonOk({ ok: true });
  });
  if (checked.status !== 200) return checked;

  // 先看宣告的大小，過大的不讀進記憶體。多留 64 KB 給表單的分隔與檔名
  if (Number(request.headers.get('content-length')) > PHOTO_MAX_BYTES + 65_536) return jsonError(413, PHOTO_ERROR_MESSAGES.too_large);
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return jsonError(400, '無法讀取上傳的表單');
  }
  const file = form.get('diagram');
  if (typeof file === 'string' || file === null) return jsonError(400, '請上傳圖檔（欄位名 diagram）');
  const read = await readPhotoUpload(file);
  if (!read.ok) return jsonError(read.error === 'too_large' ? 413 : 400, PHOTO_ERROR_MESSAGES[read.error].replace('照片', '圖檔'));
  const image = await renderLayoutDiagram(read.upload.bytes);
  if (!image.ok) return jsonError(400, IMAGE_ERRORS[image.error]);

  const store = getFileStore('general');
  const stored = await storeLayoutDiagram(store, pre.orgId, image);
  // 存資料列的交易結果有三種：確定提交了（保留新檔）、確定沒提交（刪掉新檔）、不確定（保留新檔）。
  // 交易丟出例外時提交結果可能不明，這時先查那一列在不在：確定不在才刪新檔。留孤兒檔比刪掉契約正在引用的圖安全
  let outcome: 'saved' | 'not_saved' | 'unknown' = 'not_saved';
  let replaced: string | null = null;
  try {
    const response = await inOrgTxAs(async (tx) => {
      // 寫檔的這段時間合約可能已經送簽或被刪：鎖住這一列再看一次
      const draft = await writableDraft(tx, id, 'update');
      if ('response' in draft) return draft.response;
      const attached = await attachLayoutDiagram(tx, draft.contract, stored);
      if (!attached.saved) return contractNotFound();
      replaced = attached.replacedObjectKey;
      return jsonOk({ data: { id: stored.id, width: stored.width, height: stored.height } }, { status: 201 });
    });
    outcome = response.status === 201 ? 'saved' : 'not_saved';
    if (outcome === 'saved') await discardLayoutDiagramFile(store, replaced);
    return response;
  } catch (error) {
    outcome = await committedOutcome(stored.id);
    throw error;
  } finally {
    if (outcome === 'not_saved') await discardLayoutDiagramFile(store, stored.objectKey);
  }
}

/** 交易丟出例外之後，查新圖的資料列在不在。查不到結果（連查詢都失敗）時回 unknown。 */
async function committedOutcome(diagramId: string): Promise<'saved' | 'not_saved' | 'unknown'> {
  try {
    let found = false;
    const res = await inOrgTxAs(async (tx) => {
      found = (await findLayoutDiagram(tx, diagramId)) !== null;
      return jsonOk({ ok: true });
    });
    if (res.status !== 200) return 'unknown';
    return found ? 'saved' : 'not_saved';
  } catch {
    return 'unknown';
  }
}

// 移除。交易內拿掉契約欄位的編號，沒有別的契約引用才刪資料列；提交之後才刪檔。
export async function DELETE(_request: NextRequest, { params }: ContractRouteCtx) {
  const id = await contractIdOf(params);
  if (!id) return contractNotFound();
  const removed: { objectKey: string | null } = { objectKey: null };
  const response = await inOrgTxAs(async (tx) => {
    const draft = await writableDraft(tx, id, 'update');
    if ('response' in draft) return draft.response;
    const diagramId = layoutDiagramIdOf(draft.contract.fields);
    if (!diagramId) return notFound();
    const detached = await detachLayoutDiagram(tx, draft.contract);
    if (!detached.saved) return contractNotFound();
    removed.objectKey = detached.removedObjectKey;
    return jsonOk({ data: { id: diagramId } });
  });
  if (response.status === 200) await discardLayoutDiagramFile(getFileStore('general'), removed.objectKey);
  return response;
}

// 讀圖，給草稿畫面預覽用。格式錯誤、別的組織的、不存在的合約，回應相同（ADR-0028）。
export async function GET(_request: NextRequest, { params }: ContractRouteCtx) {
  const id = await contractIdOf(params);
  if (!id) return contractNotFound();
  const read = await readInOrgTx(async (tx) => {
    await authorize(tx, 'contract.read', { type: 'contract', id });
    const contract = await getContract(tx, id);
    if (!contract) return 'no_contract' as const;
    const diagramId = layoutDiagramIdOf(contract.fields);
    return diagramId ? await findLayoutDiagram(tx, diagramId) : null;
  });
  if (!read.ok) return read.response;
  if (read.value === 'no_contract') return contractNotFound();
  if (!read.value) return notFound();
  try {
    const bytes = await readLayoutDiagramBytes(getFileStore('general'), read.value);
    return new Response(new Uint8Array(bytes), {
      headers: { 'Content-Type': LAYOUT_DIAGRAM_CONTENT_TYPE, 'Content-Disposition': 'inline', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' },
    });
  } catch (error) {
    if (error instanceof LayoutDiagramUnreadableError) return jsonError(409, error.message, 'layout_diagram_unreadable');
    throw error;
  }
}
