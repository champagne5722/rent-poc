import { NextRequest } from 'next/server';
import { jsonError, jsonOk } from '@/lib/http';
import { getPublishedListing } from '@/lib/listings/public';

type Ctx = { params: Promise<{ id: string }> };

// 前台的租屋頁資料（#760）。格式錯誤、不存在、已下架，回應逐位元相同（ADR-0028）。
export async function GET(_request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const listing = await getPublishedListing(id);
  return listing ? jsonOk({ data: listing }) : jsonError(404, '租屋不存在');
}
