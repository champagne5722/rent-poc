import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { getFileStore, PHOTO_ERROR_MESSAGES, PHOTO_MAX_BYTES, readPhotoUpload } from '@/lib/file-store';
import { jsonError, jsonOk } from '@/lib/http';
import { getListing } from '@/lib/listings';
import { renderListingPhoto } from '@/lib/listings/photo-image';
import { LISTING_PHOTO_TEXT } from '@/lib/listings/photo-request';
import { addListingPhoto, checkCanAddListingPhoto, discardListingPhoto, storeListingPhoto } from '@/lib/listings/photos';
import { listingBlocked, listingNotFound } from '@/lib/listings/route-helpers';
import { inOrgTxAs } from '@/lib/org-route';
import { isUlid } from '@/lib/pg/ulid';
import { getProperty } from '@/lib/properties';

type Ctx = { params: Promise<{ id: string }> };

const tooMany = () => jsonError(409, LISTING_PHOTO_TEXT.full, 'too_many_photos');
const IMAGE_ERRORS = { unreadable: '照片讀不出來，檔案可能壞了', too_many_pixels: '照片的像素太高，請先縮小再上傳' } as const;

// 新增一張刊登照片（#866，ADR-0114）。multipart/form-data：photo（JPEG 或 PNG，10 MB 以內）。
// 只存重新編碼過的兩個尺寸，原始檔不留存，所以拍攝位置、時間與裝置資料都不會公開。
// 順序：交易內檢查權限與張數，交易外處理影像與寫檔，再開交易存資料列。被擋下時刪掉剛寫的檔。
export async function POST(request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!isUlid(id)) return listingNotFound();

  const pre: { orgId: string } = { orgId: '' };
  const checked = await inOrgTxAs(async (tx, rc) => {
    await authorize(tx, 'property.manage', { type: 'org' });
    const listing = await getListing(tx, id);
    const property = listing && (await getProperty(tx, listing.property_id));
    if (!property) return listingNotFound();
    const blocked = await listingBlocked(tx, rc.orgKind, property);
    if (blocked) return blocked;
    if (!(await checkCanAddListingPhoto(tx, id))) return tooMany();
    pre.orgId = rc.orgId;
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
  const file = form.get('photo');
  if (typeof file === 'string' || file === null) return jsonError(400, '請上傳照片（欄位名 photo）');
  const read = await readPhotoUpload(file);
  if (!read.ok) return jsonError(read.error === 'too_large' ? 413 : 400, PHOTO_ERROR_MESSAGES[read.error]);
  const image = await renderListingPhoto(read.upload.bytes);
  if (!image.ok) return jsonError(400, IMAGE_ERRORS[image.error]);

  const store = getFileStore('general');
  const files = await storeListingPhoto(store, pre.orgId, id, image);
  let saved = false;
  try {
    const response = await inOrgTxAs(async (tx) => {
      await authorize(tx, 'property.manage', { type: 'org' });
      const added = await addListingPhoto(tx, id, files);
      if (!added.ok) return added.reason === 'too_many' ? tooMany() : listingNotFound();
      return jsonOk({ data: { id: added.id } }, { status: 201 });
    });
    saved = response.status === 201;
    return response;
  } finally {
    if (!saved) await discardListingPhoto(store, files);
  }
}
