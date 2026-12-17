// 建立共用底圖（#821）。只從 client component 用動態 import 載入，地圖套件才不會進頁面的主要程式。
import { Map as MapLibre, AttributionControl, Marker, type PaddingOptions } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { baseMapStyle } from './base-style';
import { drawMapIcons } from './icons';

export type BaseMap = MapLibre;

export interface BaseMapOptions {
  container: HTMLElement;
  /** 一開始的範圍：[西, 南, 東, 北] */
  bounds: [number, number, number, number];
  /** 範圍離地圖邊緣多遠，留給蓋在地圖上的說明與按鈕 */
  padding: PaddingOptions;
  /** 範圍很小時最多放大到多少 */
  maxInitialZoom: number;
  /** 由頁面自己顯示圖資來源時給 false。來源必須一直看得到（ADR-0109 決議 4） */
  showAttribution: boolean;
  /** 底圖第一次畫好 */
  onReady(map: MapLibre): void;
  /** 圖資拿不到。地圖可能還在，由呼叫端決定要不要移除 */
  onFail(): void;
}

/** 在地圖上放一個只給看的記號，外觀由 className 決定。回傳移除的方法。 */
export function addMarker(map: MapLibre, at: { lng: number; lat: number }, className: string): { remove(): void } {
  const element = document.createElement('div');
  element.className = className;
  element.setAttribute('aria-hidden', 'true');
  return new Marker({ element }).setLngLat([at.lng, at.lat]).addTo(map);
}

/** 這個時間內底圖沒有畫好，就當成載入失敗。之後又畫好時仍會呼叫 onReady。 */
const READY_TIMEOUT_MS = 15_000;

/** 建立地圖。回傳移除地圖的函式。瀏覽器不支援 WebGL 時丟出例外。 */
export function createBaseMap(options: BaseMapOptions): { map: MapLibre; remove(): void } {
  const map = new MapLibre({
    container: options.container,
    style: baseMapStyle(),
    bounds: options.bounds,
    fitBoundsOptions: { padding: options.padding, maxZoom: options.maxInitialZoom },
    maxZoom: 18,
    minZoom: 6,
    dragRotate: false,
    pitchWithRotate: false,
    touchPitch: false,
    attributionControl: false,
    localIdeographFontFamily: '"PingFang TC", "Noto Sans TC", "Microsoft JhengHei", sans-serif',
    locale: { 'Map.Title': '地圖', 'AttributionControl.ToggleAttribution': '顯示圖資來源' },
  });
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();
  if (options.showAttribution) map.addControl(new AttributionControl({ compact: false }), 'bottom-right');
  for (const { name, image } of drawMapIcons()) map.addImage(name, image, { pixelRatio: 2 });

  const timer = setTimeout(options.onFail, READY_TIMEOUT_MS);
  let tileErrors = 0;
  let catalogFailed = false;
  let loaded = false;
  map.on('error', (event) => {
    if (loaded) return;
    if ('tile' in event) tileErrors += 1;
    else if ('sourceId' in event) catalogFailed = true;
  });
  map.on('load', () => {
    loaded = true;
    clearTimeout(timer);
    // 圖資的目錄或圖磚讀不到時，地圖套件仍然回報載入完成，畫面只有底色
    const blank = catalogFailed || (tileErrors > 0 && map.querySourceFeatures('openmaptiles', { sourceLayer: 'transportation' }).length === 0);
    if (blank) options.onFail();
    else options.onReady(map);
  });
  return {
    map,
    remove() {
      clearTimeout(timer);
      map.remove();
    },
  };
}
