import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { recordPublishResult } from '@/lib/front-usage/record';
import { jsonError, jsonOk } from '@/lib/http';
import { getListing, listingAreaOf, publishListing } from '@/lib/listings';
import { listingBlocked, listingNotFound, LOCATION_MISSING_CODE } from '@/lib/listings/route-helpers';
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
  const response = await inOrgTxAs(async (tx, rc) => {
    await authorize(tx, 'property.manage', { type: 'org' });
    const listing = await getListing(tx, id);
    if (!listing) return listingNotFound();
    if (listing.status === 'published') return jsonOk({ data: { id, status: 'published' } });
    const property = await getProperty(tx, listing.property_id);
    if (!property) return listingNotFound();
    const blocked = await listingBlocked(tx, rc.orgKind, property);
    if (blocked) return blocked;
    // 物件地址改成讀不到縣市區後，草稿留著舊的地址。發布前擋下，前台不會出現與物件不符的地址（條例第 13 條第 1 項）
    if (!listingAreaOf(property.address)) return jsonError(409, '物件地址讀不到縣市與鄉鎮市區，修正物件地址後才能發布', 'address_unparsable');
    if (await hasActiveLeaseForProperty(property.id, tx)) return jsonError(409, '這個租賃單位有生效中的租約，不能刊登', 'unit_leased');
    // 沒有位置的租屋上不了前台的地圖（#818 主控的決定第 3 點）。已經在刊登中的刊登在上面就回應了，不受影響
    if (listing.marked_lat === null) return jsonError(409, '這筆刊登還沒有標位置。按「修改」在地圖上標出租屋的位置，再發布', LOCATION_MISSING_CODE);
    if (!(await publishListing(tx, id))) return jsonError(409, '這個租賃單位已有刊登中的刊登', 'unit_already_listed');
    return jsonOk({ data: { id, status: 'published' } });
  });
  // 交易結束後才記，另開一個沒有組織脈絡的交易（#824）
  await recordPublishResult(response);
  return response;
}
