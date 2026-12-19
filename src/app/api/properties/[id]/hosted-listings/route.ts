import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { jsonOk } from '@/lib/http';
import { listHostedListings } from '@/lib/listings/hosted-read';
import { inOrgTxAs } from '@/lib/org-route';
import { isUlid } from '@/lib/pg/ulid';
import { getProperty } from '@/lib/properties';
import { propertyNotFound } from '@/lib/properties/not-found';

type Ctx = { params: Promise<{ id: string }> };

// 業者在自己物件上的刊登，唯讀（#1024）。誰能看由資料庫的 registry.owner_visible_listings 判定，這裡只讀。
// 物件不存在、別的組織的、格式錯誤，回應與 GET /api/properties/[id] 的不存在相同。沒有 POST、PUT、DELETE：屋主不能改業者的刊登。
export async function GET(_request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!isUlid(id)) return propertyNotFound();
  return inOrgTxAs(async (tx) => {
    await authorize(tx, 'property.read', { type: 'property', id });
    const property = await getProperty(tx, id);
    if (!property) return propertyNotFound();
    return jsonOk({ data: await listHostedListings(tx, property.rental_unit_id) });
  });
}
