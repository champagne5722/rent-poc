// 共用的底圖樣式（#821，ADR-0109 決議 4）：圖資是 OpenFreeMap（OpenMapTiles 格式），樣式在這裡，不讀別人的樣式檔。
// 前台的找租屋頁與後台標位置的表單都用這一份。底圖刻意淡，讓租金標籤與車站是主角。
import type { ExpressionSpecification, LayerSpecification, StyleSpecification } from 'maplibre-gl';
import { FIRST_SYMBOL_LAYER, MAP_COLORS } from './constants';
import stations from './stations.json';

export const TILES_URL = 'https://tiles.openfreemap.org/planet';
const GLYPHS_URL = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';
const SRC = 'openmaptiles';
const STATIONS = 'stations';

/** 周邊地點開始顯示的縮放。 */
export const NEARBY_ZOOM = 14.4;

const NAME: ExpressionSpecification = ['coalesce', ['get', 'name:zh-Hant'], ['get', 'name']];
const FONT = ['Noto Sans Regular'];

const by = (key: string, ...values: string[]): ExpressionSpecification => ['in', ['get', key], ['literal', values]];
const widths = (...stops: number[]): ExpressionSpecification => ['interpolate', ['exponential', 1.5], ['zoom'], ...stops] as ExpressionSpecification;

function road(id: string, filter: ExpressionSpecification, minzoom: number, width: ExpressionSpecification, color: string): LayerSpecification {
  return {
    id, type: 'line', source: SRC, 'source-layer': 'transportation', minzoom, filter,
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': color, 'line-width': width },
  };
}

function roadName(id: string, filter: ExpressionSpecification, minzoom: number): LayerSpecification {
  return {
    id, type: 'symbol', source: SRC, 'source-layer': 'transportation_name', minzoom, filter,
    layout: { 'symbol-placement': 'line', 'symbol-spacing': 320, 'text-field': NAME, 'text-font': FONT, 'text-size': 12 },
    paint: { 'text-color': MAP_COLORS.label, 'text-halo-color': MAP_COLORS.halo, 'text-halo-width': 1.4 },
  };
}

function nearby(id: string, filter: ExpressionSpecification, icon: string, color: string): LayerSpecification {
  return {
    id, type: 'symbol', source: SRC, 'source-layer': 'poi', minzoom: NEARBY_ZOOM, filter,
    layout: {
      'icon-image': icon, 'icon-size': 0.6, 'text-field': NAME, 'text-font': FONT, 'text-size': 12,
      'text-offset': [0, 1], 'text-anchor': 'top', 'text-max-width': 7, 'text-optional': true, 'symbol-sort-key': ['get', 'rank'],
    },
    paint: { 'text-color': color, 'text-halo-color': MAP_COLORS.halo, 'text-halo-width': 1.6 },
  };
}

const stationLook = (iconSize: number, textSize: number) => ({
  layout: {
    'icon-image': 'station', 'icon-size': iconSize, 'text-field': NAME, 'text-font': FONT, 'text-size': textSize,
    'text-offset': [0, 1.1] as [number, number], 'text-anchor': 'top' as const, 'text-optional': true,
  },
  paint: { 'text-color': MAP_COLORS.station, 'text-halo-color': MAP_COLORS.halo, 'text-halo-width': 1.8 },
});

const MAJOR = by('class', 'primary', 'secondary', 'tertiary', 'trunk');
const MINOR = by('class', 'minor', 'service', 'track');

export function baseMapStyle(): StyleSpecification {
  const c = MAP_COLORS;
  return {
    version: 8,
    glyphs: GLYPHS_URL,
    sources: {
      [SRC]: { type: 'vector', url: TILES_URL },
      [STATIONS]: {
        type: 'geojson',
        data: {
          type: 'FeatureCollection',
          features: (stations as [string, number, number][]).map(([name, lng, lat]) => ({
            type: 'Feature', properties: { name }, geometry: { type: 'Point', coordinates: [lng, lat] },
          })),
        },
      },
    },
    layers: [
      { id: 'land', type: 'background', paint: { 'background-color': c.land } },
      { id: 'green', type: 'fill', source: SRC, 'source-layer': 'landcover', filter: by('class', 'wood', 'grass'), paint: { 'fill-color': c.green, 'fill-opacity': 0.7 } },
      { id: 'park', type: 'fill', source: SRC, 'source-layer': 'park', paint: { 'fill-color': c.green, 'fill-opacity': 0.7 } },
      { id: 'water', type: 'fill', source: SRC, 'source-layer': 'water', paint: { 'fill-color': c.water } },
      { id: 'waterway', type: 'line', source: SRC, 'source-layer': 'waterway', paint: { 'line-color': c.water, 'line-width': 1.5 } },
      { id: 'building', type: 'fill', source: SRC, 'source-layer': 'building', minzoom: 14, paint: { 'fill-color': c.building, 'fill-outline-color': c.buildingLine } },
      road('rail', by('class', 'rail'), 11, widths(11, 0.8, 16, 2), c.rail),
      road('road-minor-line', MINOR, 13, widths(13, 1.5, 16, 8, 18, 20), c.roadLine),
      road('road-major-line', MAJOR, 10, widths(10, 1, 14, 6, 18, 34), c.roadLine),
      road('road-motorway-line', by('class', 'motorway'), 8, widths(8, 1, 14, 8, 18, 38), c.roadLine),
      road('road-minor', MINOR, 13, widths(13, 0.8, 16, 6.5, 18, 18), c.road),
      road('road-major', MAJOR, 10, widths(10, 0.6, 14, 4.5, 18, 31), c.road),
      road('road-motorway', by('class', 'motorway'), 8, widths(8, 0.6, 14, 6.5, 18, 35), c.road),
      roadName(FIRST_SYMBOL_LAYER, MINOR, 15),
      roadName('name-major', MAJOR, 12.5),
      {
        id: 'place', type: 'symbol', source: SRC, 'source-layer': 'place', maxzoom: 13, filter: by('class', 'city', 'town', 'suburb'),
        layout: { 'text-field': NAME, 'text-font': FONT, 'text-size': 13 },
        paint: { 'text-color': c.label, 'text-halo-color': c.halo, 'text-halo-width': 1.6 },
      },
      nearby('near-shop', by('subclass', 'supermarket', 'marketplace', 'mall', 'department_store'), 'shop', c.label),
      nearby('near-hospital', ['==', ['get', 'subclass'], 'hospital'], 'hospital', c.label),
      nearby('near-university', ['==', ['get', 'subclass'], 'university'], 'university', c.label),
      nearby('near-park', ['all', ['==', ['get', 'subclass'], 'park'], ['has', 'name']], 'park', c.park),
      // 圖資在縮放 12 以下沒有車站，改用自己的清單（scripts/map/build-stations.mjs）
      { id: 'station-far', type: 'symbol', source: STATIONS, maxzoom: 12, ...stationLook(0.5, 11) },
      { id: 'station', type: 'symbol', source: SRC, 'source-layer': 'poi', minzoom: 12, filter: by('subclass', 'station', 'subway', 'halt'), ...stationLook(0.85, 13) },
    ],
  };
}
