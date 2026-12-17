import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { getFileStore, readVerifiedPhoto } from '@/lib/file-store';
import { jsonOk } from '@/lib/http';
import { LISTING_PHOTO_CONTENT_TYPE } from '@/lib/listings/photo-request';
import { discardListingPhoto, findListingPhotoFiles, removeListingPhoto, type StoredListingPhoto } from '@/lib/listings/photos';
import { listingNotFound } from '@/lib/listings/route-helpers';
import { inOrgTx } from '@/lib/org-route';

type Ctx = { params: Promise<{ id: string; photoId: string }> };

// 後台的縮圖（#866）。草稿與已下架的刊登也讀得到。格式錯誤、別的組織的、不存在的，回應相同（ADR-0028）。
export async function GET(_request: NextRequest, { params }: Ctx) {
  const { id, photoId } = await params;
  const holder: { files: StoredListingPhoto | null } = { files: null };
  const response = await inOrgTx(async (tx) => {
    await authorize(tx, 'property.read', { type: 'org' });
    holder.files = await findListingPhotoFiles(tx, id, photoId);
    return holder.files ? jsonOk({ ok: true }) : listingNotFound();
  });
  if (!holder.files) return response;
  const bytes = await readVerifiedPhoto(getFileStore('general'), holder.files.card);
  if (!bytes) return listingNotFound();
  return new Response(new Uint8Array(bytes), {
    headers: { 'Content-Type': LISTING_PHOTO_CONTENT_TYPE, 'Content-Disposition': 'inline', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}

// 移除一張（#866）。物件不能刊登時（例如核對失效）仍然能移除，刊登者才收得回拍到門牌的照片。
// 交易內刪資料列，前台立即讀不到；提交後才刪檔。
export async function DELETE(_request: NextRequest, { params }: Ctx) {
  const { id, photoId } = await params;
  const removed: { files: StoredListingPhoto | null } = { files: null };
  const response = await inOrgTx(async (tx) => {
    await authorize(tx, 'property.manage', { type: 'org' });
    removed.files = await removeListingPhoto(tx, id, photoId);
    return removed.files ? jsonOk({ data: { id: photoId } }) : listingNotFound();
  });
  if (response.status === 200 && removed.files) await discardListingPhoto(getFileStore('general'), removed.files);
  return response;
}
