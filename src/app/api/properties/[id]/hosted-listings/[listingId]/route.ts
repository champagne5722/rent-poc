import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { jsonOk } from '@/lib/http';
import { getHostedListing } from '@/lib/listings/hosted-read';
import { listingNotFound } from '@/lib/listings/route-helpers';
import { inOrgTxAs } from '@/lib/org-route';
import { isUlid } from '@/lib/pg/ulid';
import { getProperty } from '@/lib/properties';

type Ctx = { params: Promise<{ id: string; listingId: string }> };

// 業者在自己物件上的一筆刊登，唯讀（#1024）。與列表經過同一個資料庫函式，判斷只有一處。
// 物件不是自己的、刊登不是這個物件的、草稿、不存在、格式錯誤，回應逐位元相同。
export async function GET(_request: NextRequest, { params }: Ctx) {
  const { id, listingId } = await params;
  if (!isUlid(id) || !isUlid(listingId)) return listingNotFound();
  return inOrgTxAs(async (tx) => {
    await authorize(tx, 'property.read', { type: 'property', id });
    const property = await getProperty(tx, id);
    if (!property) return listingNotFound();
    const listing = await getHostedListing(tx, property.rental_unit_id, listingId);
    return listing ? jsonOk({ data: listing }) : listingNotFound();
  });
}
