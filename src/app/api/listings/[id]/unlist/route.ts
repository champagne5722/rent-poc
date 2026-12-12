import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { jsonOk } from '@/lib/http';
import { getListing, unlistListing } from '@/lib/listings';
import { listingNotFound } from '@/lib/listings/route-helpers';
import { inOrgTx } from '@/lib/org-route';
import { isUlid } from '@/lib/pg/ulid';

type Ctx = { params: Promise<{ id: string }> };

// 手動下架（#760，ADR-0101 決議 7：刊登者能隨時手動下架）。不是刊登中時不做事，回目前的狀態。
export async function POST(_request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!isUlid(id)) return listingNotFound();
  return inOrgTx(async (tx) => {
    await authorize(tx, 'property.manage', { type: 'org' });
    const listing = await getListing(tx, id);
    if (!listing) return listingNotFound();
    if (listing.status === 'published') await unlistListing(tx, id, 'manual');
    return jsonOk({ data: { id, status: listing.status === 'draft' ? 'draft' : 'unlisted' } });
  });
}
