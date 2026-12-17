// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { baseMapStyle, NEARBY_ZOOM } from './base-style';
import { FIRST_SYMBOL_LAYER, MAP_COLORS } from './constants';
import stations from './stations.json';

describe('共用底圖樣式', () => {
  const css = readFileSync(new URL('../../app/rent/rent.css', import.meta.url), 'utf8');
  const token = (name: string) => new RegExp(`--front-${name}:\\s*(#[0-9a-f]{6})`).exec(css)?.[1];

  it.each([
    ['primary', 'primary'],
    ['station', 'trust'],
    ['label', 'muted-foreground'],
    ['halo', 'background'],
  ] as const)('%s 的色值和前台 token --front-%s 相同', (key, name) => {
    expect(MAP_COLORS[key]).toBe(token(name));
  });

  it('瀏覽器只向 OpenFreeMap 要圖資', () => {
    const urls = JSON.stringify(baseMapStyle()).match(/https?:\/\/[^/"]+/g);
    expect(new Set(urls)).toEqual(new Set(['https://tiles.openfreemap.org']));
  });

  it('車站在任何縮放都有一層會畫，周邊地點放大後才畫', () => {
    const layers = Object.fromEntries(baseMapStyle().layers.map((l) => [l.id, l]));
    expect(layers['station-far'].minzoom).toBeUndefined();
    expect(layers['station-far'].maxzoom).toBe(layers.station.minzoom);
    expect(layers.station.maxzoom).toBeUndefined();
    for (const id of ['near-shop', 'near-hospital', 'near-university', 'near-park']) expect(layers[id].minzoom).toBe(NEARBY_ZOOM);
    expect(layers[FIRST_SYMBOL_LAYER].type).toBe('symbol');
  });

  it('縮放 12 以下的車站清單含雙北的主要車站', () => {
    const names = (stations as [string, number, number][]).map((s) => s[0]);
    for (const name of ['大安', '板橋', '淡水', '南港展覽館']) expect(names).toContain(name);
  });
});
