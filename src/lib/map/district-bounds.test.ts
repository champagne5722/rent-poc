import { describe, expect, it } from 'vitest';
import { LOCATION_BOUNDS } from '../listings/input';
import { districtBounds, TAIWAN_BOUNDS } from './district-bounds';
import districts from './districts.json';

describe('行政區的範圍', () => {
  it('查得到行政區，「台」與「臺」都可以，同名的區不會混在一起', () => {
    const [west, south, east, north] = districtBounds('台北市大安區');
    // 大安森林公園站
    expect(121.5355 > west && 121.5355 < east && 25.0333 > south && 25.0333 < north).toBe(true);
    expect(districtBounds('臺中市大安區')[1]).toBeLessThan(24.5);
  });
  it('讀不到行政區時是臺灣全圖', () => {
    expect(districtBounds(null)).toEqual(TAIWAN_BOUNDS);
    expect(districtBounds('某某市某某區')).toEqual(TAIWAN_BOUNDS);
  });
  it('每個行政區都在刊登能標位置的範圍內', () => {
    const b = LOCATION_BOUNDS;
    const outside = Object.entries(districts as Record<string, number[]>).filter(([, [w, s, e, n]]) => w < b.minLng || s < b.minLat || e > b.maxLng || n > b.maxLat);
    expect(outside).toEqual([]);
  });
});
