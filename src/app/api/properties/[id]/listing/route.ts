import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { jsonError, jsonOk } from '@/lib/http';
import { createListing, getLatestListingForProperty, ListingAddressUnparsable, parseListingInput } from '@/lib/listings';
import { listingBlocked } from '@/lib/listings/route-helpers';
import { inOrgTxAs, readJson } from '@/lib/org-route';
import { isUlid } from '@/lib/pg/ulid';
import { getProperty } from '@/lib/properties';
import { propertyNotFound } from '@/lib/properties/not-found';

type Ctx = { params: Promise<{ id: string }> };

// 物件的刊登（#760，ADR-0101）。GET 回最近一筆刊登（沒有時 data 是 null）；POST 建立草稿。
// 物件不存在、別的組織的、格式錯誤，回應與 GET /api/properties/[id] 的不存在相同。
export async function GET(_request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!isUlid(id)) return propertyNotFound();
  return inOrgTxAs(async (tx) => {
    await authorize(tx, 'property.read', { type: 'property', id });
    const property = await getProperty(tx, id);
    if (!property) return propertyNotFound();
    return jsonOk({ data: await getLatestListingForProperty(tx, id) });
  });
}

export async function POST(request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!isUlid(id)) return propertyNotFound();
  const body = await readJson(request);
  return inOrgTxAs(async (tx, rc) => {
    await authorize(tx, 'property.manage', { type: 'property', id });
    const property = await getProperty(tx, id);
    if (!property) return propertyNotFound();
    const blocked = await listingBlocked(tx, rc.orgKind, property);
    if (blocked) return blocked;
    const parsed = parseListingInput(body);
    if (!parsed.ok) return jsonError(400, parsed.error);
    try {
      const listingId = await createListing(tx, rc.orgId, property, parsed.value);
      return jsonOk({ data: { id: listingId } }, { status: 201 });
    } catch (error) {
      if (error instanceof ListingAddressUnparsable) return jsonError(409, error.message, 'address_unparsable');
      throw error;
    }
  });
}
