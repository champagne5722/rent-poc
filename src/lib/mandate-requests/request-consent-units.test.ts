import { describe, expect, it } from 'vitest';
import type { PropertyGroup } from '../types';
import { requestConsentUnits } from './page-load';

// 申請詳情的共有人同意書面板要的單位資料（MIL-227 畫面段丙）：單位所在的物件編號與地址加單位種類。

const unit = (rentalUnitId: string, propertyId: string, unitType: 'whole' | 'sublet', label: string | null = null) =>
  ({
    id: propertyId,
    rental_unit_id: rentalUnitId,
    unit: { suffix: '0000', label, floor: null, unit_type: unitType, status: 'active', display_code: null },
  }) as unknown as PropertyGroup['units'][number];

const groups = [
  { id: 'G1', address: '台北市大安區和平東路一段 1 號', units: [unit('U1', 'P1', 'whole'), unit('U2', 'P2', 'sublet', '301')] },
  { id: 'G2', address: '台北市中山區南京東路二段 2 號', units: [unit('U3', 'P3', 'whole')] },
] as unknown as PropertyGroup[];

describe('requestConsentUnits', () => {
  it('依申請的單位順序回傳，帶物件編號與地址加單位種類', () => {
    expect(requestConsentUnits(groups, ['U3', 'U2'])).toEqual([
      { unitId: 'U3', propertyId: 'P3', label: '台北市中山區南京東路二段 2 號（整戶）' },
      { unitId: 'U2', propertyId: 'P2', label: '台北市大安區和平東路一段 1 號（分租 301）' },
    ]);
  });

  it('找不到的單位略過', () => {
    expect(requestConsentUnits(groups, ['U9', 'U1']).map((u) => u.unitId)).toEqual(['U1']);
  });
});
