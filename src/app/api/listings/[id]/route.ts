import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { jsonError, jsonOk } from '@/lib/http';
import { getListing, ListingAddressUnparsable, parseListingInput, updateListing } from '@/lib/listings';
import { listingBlocked, listingNotFound } from '@/lib/listings/route-helpers';
import { inOrgTxAs, readJson } from '@/lib/org-route';
import { isUlid } from '@/lib/pg/ulid';
import { getProperty } from '@/lib/properties';

type Ctx = { params: Promise<{ id: string }> };

// 刊登的讀取與修改（#760）。刊登中的刊登修改後，前台立即顯示新內容。
export async function GET(_request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!isUlid(id)) return listingNotFound();
  return inOrgTxAs(async (tx) => {
    await authorize(tx, 'property.read', { type: 'org' });
    const listing = await getListing(tx, id);
    return listing ? jsonOk({ data: listing }) : listingNotFound();
  });
}

export async function PUT(request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!isUlid(id)) return listingNotFound();
  const body = await readJson(request);
  return inOrgTxAs(async (tx, rc) => {
    await authorize(tx, 'property.manage', { type: 'org' });
    const listing = await getListing(tx, id);
    if (!listing) return listingNotFound();
    const property = await getProperty(tx, listing.property_id);
    if (!property) return listingNotFound();
    const blocked = await listingBlocked(tx, rc.orgKind, property);
    if (blocked) return blocked;
    const parsed = parseListingInput(body);
    if (!parsed.ok) return jsonError(400, parsed.error);
    try {
      await updateListing(tx, listing, property, parsed.value);
    } catch (error) {
      if (error instanceof ListingAddressUnparsable) return jsonError(409, error.message, 'address_unparsable');
      throw error;
    }
    return jsonOk({ data: { id } });
  });
}
