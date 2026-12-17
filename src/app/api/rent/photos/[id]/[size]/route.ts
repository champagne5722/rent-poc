import { NextRequest } from 'next/server';
import { getFileStore, readVerifiedPhoto } from '@/lib/file-store';
import { jsonError } from '@/lib/http';
import { LISTING_PHOTO_CONTENT_TYPE } from '@/lib/listings/photo-request';
import { findPublishedPhotoFile } from '@/lib/listings/public';

type Ctx = { params: Promise<{ id: string; size: string }> };

// 前台的租屋照片（#866，ADR-0114）。免登入。網址只有照片編號與尺寸，沒有組織、物件的編號。
// 格式錯誤、不存在、已移除、刊登已下架，回應逐位元相同（ADR-0028）。
export async function GET(_request: NextRequest, { params }: Ctx) {
  const { id, size } = await params;
  const file = await findPublishedPhotoFile(id, size);
  const bytes = file && (await readVerifiedPhoto(getFileStore('general'), file));
  if (!bytes) return jsonError(404, '照片不存在');
  return new Response(new Uint8Array(bytes), {
    headers: {
      'Content-Type': LISTING_PHOTO_CONTENT_TYPE,
      'Content-Disposition': 'inline',
      // 同一個網址的內容不會變。只准瀏覽器自己存一天：共用快取留存的話，下架後別人還看得到
      'Cache-Control': 'private, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
