import { describe, expect, it } from 'vitest';
import { boundsOf, circleRing, groupPins } from './geo';

const daan = { lng: 121.5435, lat: 25.0337 };

describe('大概位置的圓圈', () => {
  it('頂點離圓心 200 公尺，首尾相接', () => {
    const ring = circleRing(daan);
    expect(ring[0]).toEqual(ring.at(-1));
    // 緯度 25 度時，經度 0.001 度約 100.8 公尺，緯度 0.001 度約 111.2 公尺
    expect(Math.max(...ring.map((p) => p[0])) - daan.lng).toBeCloseTo(0.001985, 5);
    expect(Math.max(...ring.map((p) => p[1])) - daan.lat).toBeCloseTo(0.001799, 5);
  });

  it('範圍包住所有圓圈，沒有點時是 null', () => {
    const [west, south, east, north] = boundsOf([daan, { lng: 121.56, lat: 25.05 }])!;
    expect(west).toBeLessThan(121.5416);
    expect(south).toBeLessThan(25.032);
    expect(east).toBeGreaterThan(121.5619);
    expect(north).toBeGreaterThan(25.0517);
    expect(boundsOf([])).toBeNull();
  });
});

describe('重疊的標籤合成一組', () => {
  const pins = [
    { id: 'a', ...daan },
    { id: 'b', lng: 121.5445, lat: 25.0339 },
    { id: 'c', lng: 121.57, lat: 25.06 },
  ];
  it('縮小時疊在一起的合併，離得遠的不動', () => {
    expect(groupPins(pins, 13).map((g) => g.ids)).toEqual([['a', 'b'], ['c']]);
  });
  it('放大後分開', () => {
    expect(groupPins(pins, 17).map((g) => g.ids)).toEqual([['a'], ['b'], ['c']]);
  });
  it('縮得很小時全部合成一組，每一間都還在', () => {
    expect(groupPins(pins, 8).map((g) => g.ids.toSorted())).toEqual([['a', 'b', 'c']]);
  });
  it('位置完全相同的租屋，放到最大也分不開', () => {
    expect(groupPins([pins[0], { ...pins[0], id: 'd' }], 22)).toHaveLength(1);
  });
});
