// 前台測試用的刊登樣本
import type { PublishedListing } from '@/lib/listings/public';

export const sampleListing: PublishedListing = {
  id: '01JZ0000000000000000000001',
  title: '大安森林公園旁兩房',
  description: '第一行\n第二行',
  rent: 18000,
  deposit: 36000,
  management_fee: 0,
  available_from: null,
  building_age: 12,
  legal_use: '住宅',
  city: '臺北市',
  district: '大安區',
  public_address: '臺北市大安區和平東路二段',
  property_type: '整層住家',
  size: 22.5,
  equipment: [{ name: '冷氣', quantity: 2 }, { name: '洗衣機', quantity: 1 }],
  lister_label: '屋主自租',
  published_at: '2026-12-01T00:00:00.000Z',
  approx_lat: 25.02612,
  approx_lng: 121.54321,
  cover_photo_id: null,
};
