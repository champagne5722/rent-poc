import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { jsonOk } from '@/lib/http';
import { setListingCover } from '@/lib/listings/photos';
import { listingNotFound } from '@/lib/listings/route-helpers';
import { inOrgTx } from '@/lib/org-route';

type Ctx = { params: Promise<{ id: string; photoId: string }> };

// 把一張照片設成封面（#866）。刊登中的刊登，前台立即換成這一張。
export async function POST(_request: NextRequest, { params }: Ctx) {
  const { id, photoId } = await params;
  return inOrgTx(async (tx) => {
    await authorize(tx, 'property.manage', { type: 'org' });
    return (await setListingCover(tx, id, photoId)) ? jsonOk({ data: { id: photoId } }) : listingNotFound();
  });
}
