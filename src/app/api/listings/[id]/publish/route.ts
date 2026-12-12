import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { jsonError, jsonOk } from '@/lib/http';
import { getListing, publishListing } from '@/lib/listings';
import { listingBlocked, listingNotFound } from '@/lib/listings/route-helpers';
import { inOrgTxAs } from '@/lib/org-route';
import { hasActiveLeaseForProperty } from '@/lib/properties/contract-links';
import { isUlid } from '@/lib/pg/ulid';
import { getProperty } from '@/lib/properties';

type Ctx = { params: Promise<{ id: string }> };

// 發布刊登（#760）。草稿與已下架的刊登都能發布。檢查在伺服端重做：屋主的組織、物件已核對、
// 這個租賃單位沒有別的刊登中、沒有生效中的租約（ADR-0101 決議 7 的反面：有生效的租約就不能招租）。
export async function POST(_request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!isUlid(id)) return listingNotFound();
  return inOrgTxAs(async (tx, rc) => {
    await authorize(tx, 'property.manage', { type: 'org' });
    const listing = await getListing(tx, id);
    if (!listing) return listingNotFound();
    if (listing.status === 'published') return jsonOk({ data: { id, status: 'published' } });
    const property = await getProperty(tx, listing.property_id);
    if (!property) return listingNotFound();
    const blocked = await listingBlocked(tx, rc.orgKind, property);
    if (blocked) return blocked;
    if (await hasActiveLeaseForProperty(property.id, tx)) return jsonError(409, '這個租賃單位有生效中的租約，不能刊登', 'unit_leased');
    if (!(await publishListing(tx, id))) return jsonError(409, '這個租賃單位已有刊登中的刊登', 'unit_already_listed');
    return jsonOk({ data: { id, status: 'published' } });
  });
}
