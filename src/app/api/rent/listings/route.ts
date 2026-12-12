import { NextRequest } from 'next/server';
import { jsonOk } from '@/lib/http';
import { searchPublishedListings, type ListingSearch } from '@/lib/listings/public';

// 前台的租屋搜尋（#760）。免登入，只讀發布快照（#570 定案）。條件不合法時當作沒帶。
export async function GET(request: NextRequest) {
  const q = request.nextUrl.searchParams;
  const search: ListingSearch = {};
  const city = q.get('city')?.trim();
  if (city && city.length <= 10) search.city = city;
  const district = q.get('district')?.trim();
  if (district && district.length <= 10) search.district = district;
  const rentMax = Number(q.get('rent_max'));
  if (q.get('rent_max') && Number.isInteger(rentMax) && rentMax > 0) search.rentMax = rentMax;
  const type = q.get('type')?.trim();
  if (type && type.length <= 10) search.propertyType = type;
  return jsonOk({ data: await searchPublishedListings(search) });
}
