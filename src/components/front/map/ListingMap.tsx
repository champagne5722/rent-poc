'use client';

import { Minus, Plus } from 'lucide-react';
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { createPortal } from 'react-dom';
import type { BaseMap } from '@/lib/map/create-map';
import { boundsOf, circleRing, groupPins, type PinGroup } from '@/lib/map/geo';
import { FIRST_SYMBOL_LAYER, MAP_COLORS, MAP_CREDITS } from '@/lib/map/constants';
import { formatPinRent } from '@/lib/front/format';
import { Button } from '../ui/button';
import { cn } from '../ui/cn';
import type { MapListing } from './map-listing';

// 租屋的地圖（#821，ADR-0109）：租金標籤、200 公尺的圓圈、車站與周邊地點。
// 地圖套件在頁面載入完成後才下載，不和列表搶頻寬。標籤是真的按鈕，用 portal 放進地圖，所以能用鍵盤操作，拖地圖時也能從標籤上開始拖。

export interface ListingMapHandle {
  /** 把焦點放回這一間的標籤。標籤被合成一組時，放到那一組 */
  focusPin(id: string): void;
}

interface Props {
  listings: readonly MapListing[];
  /** 滑鼠或焦點停在哪一張卡片 */
  highlightedId: string | null;
  /** 小卡正在顯示哪一間 */
  selectedId: string | null;
  /** 手機的版面：地圖小，邊緣留少一點；按了標籤後放大到那一間，看得見周邊地點 */
  compact: boolean;
  /** 按了標籤。放到最大也分不開的一組會一次給多間 */
  onSelect(ids: string[]): void;
  /** 按了地圖的空白處 */
  onBackground?(): void;
  /** 操作了地圖：拖動、縮放或按標籤。自動對齊範圍不算 */
  onUse?(): void;
  ref?: Ref<ListingMapHandle>;
}

const AREA = 'listing-area';
const MAX_GROUP_ZOOM = 17;
/** 看得見周邊地點的縮放（樣本驗證過的值）。 */
const CLOSE_ZOOM = 15;
/** 上方是說明與縮放按鈕，下方是圖資來源，左右留半個標籤的寬度。手機的地圖小，留少一點。 */
const edgeOf = (compact: boolean) => (compact ? { top: 32, bottom: 52, left: 52, right: 64 } : { top: 80, bottom: 56, left: 64, right: 72 });

type Status = 'loading' | 'ready' | 'failed';

/** 等頁面載入完、瀏覽器有空時才執行。回傳取消的函式。 */
function whenIdle(run: () => void): () => void {
  let cancel = () => {};
  const schedule = () => {
    if ('requestIdleCallback' in window) {
      const id = requestIdleCallback(run, { timeout: 2000 });
      cancel = () => cancelIdleCallback(id);
    } else {
      const id = setTimeout(run, 200);
      cancel = () => clearTimeout(id);
    }
  };
  if (document.readyState === 'complete') schedule();
  else {
    window.addEventListener('load', schedule, { once: true });
    cancel = () => window.removeEventListener('load', schedule);
  }
  return () => cancel();
}

const areaData = (listings: readonly MapListing[]) => ({
  type: 'FeatureCollection' as const,
  features: listings.map((l) => ({
    type: 'Feature' as const,
    properties: { id: l.id },
    geometry: { type: 'Polygon' as const, coordinates: [circleRing(l)] },
  })),
});

export function ListingMap({ listings, highlightedId, selectedId, compact, onSelect, onBackground, onUse, ref }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const pins = useRef(new globalThis.Map<string, HTMLButtonElement>());
  const [status, setStatus] = useState<Status>('loading');
  const [attempt, setAttempt] = useState(0);
  const [map, setMap] = useState<BaseMap | null>(null);
  const [zoom, setZoom] = useState<number | null>(null);
  // 地圖只建立一次，事件發生時才讀最新的值
  const latest = useRef({ compact, onBackground, onUse });
  useEffect(() => {
    latest.current = { compact, onBackground, onUse };
  });

  const bounds = boundsOf(listings);
  const initialBounds = useRef(bounds);

  useEffect(() => {
    let removed = false;
    let remove = () => {};
    const cancel = whenIdle(() => {
      import('@/lib/map/create-map')
        .then(({ createBaseMap }) => {
          if (removed || !container.current || !initialBounds.current) return;
          const created = createBaseMap({
            container: container.current,
            bounds: initialBounds.current,
            padding: edgeOf(latest.current.compact),
            maxInitialZoom: 15,
            showAttribution: false,
            onReady: () => setStatus('ready'),
            onFail: () => setStatus((s) => (s === 'ready' ? s : 'failed')),
          });
          remove = created.remove;
          created.map.on('click', (event) => {
            if (event.originalEvent.target === created.map.getCanvas()) latest.current.onBackground?.();
          });
          created.map.on('movestart', (event) => {
            if (event.originalEvent) latest.current.onUse?.();
          });
          created.map.on('zoomend', () => setZoom(created.map.getZoom()));
          setZoom(created.map.getZoom());
          setMap(created.map);
        })
        .catch(() => {
          if (!removed) setStatus('failed');
        });
    });
    return () => {
      removed = true;
      cancel();
      remove();
      setMap(null);
    };
  }, [attempt]);

  const groups = map && zoom !== null ? groupPins(listings, zoom) : [];
  const activeId = highlightedId ?? selectedId;

  // 標籤跟著地圖移動。位置直接寫進元素，不經過 React，拖動時才不會卡
  const place = useCallback(
    (current: readonly PinGroup[]) => {
      if (!map) return;
      const { clientWidth, clientHeight } = map.getContainer();
      for (const group of current) {
        const el = pins.current.get(group.ids.join());
        if (!el) continue;
        const p = map.project([group.lng, group.lat]);
        el.style.transform = `translate(${Math.round(p.x)}px, ${Math.round(p.y)}px) translate(-50%, -50%)`;
        // 看不到的標籤也不能用 Tab 走到
        el.style.visibility = p.x < -20 || p.y < -10 || p.x > clientWidth + 20 || p.y > clientHeight + 10 ? 'hidden' : 'visible';
      }
    },
    [map],
  );
  useLayoutEffect(() => {
    if (!map) return;
    const update = () => place(groups);
    update();
    map.on('move', update);
    map.on('resize', update);
    return () => {
      map.off('move', update);
      map.off('resize', update);
    };
  });

  useEffect(() => {
    if (!map || status !== 'ready') return;
    map.addSource(AREA, { type: 'geojson', data: areaData(listings), promoteId: 'id' });
    const on = ['boolean', ['feature-state', 'on'], false] as ['boolean', ['feature-state', 'on'], false];
    map.addLayer({ id: AREA, type: 'fill', source: AREA, paint: { 'fill-color': MAP_COLORS.primary, 'fill-opacity': ['case', on, 0.26, 0.13] } }, FIRST_SYMBOL_LAYER);
    map.addLayer({ id: `${AREA}-line`, type: 'line', source: AREA, paint: { 'line-color': MAP_COLORS.primary, 'line-opacity': 0.55, 'line-width': 1.2 } }, FIRST_SYMBOL_LAYER);
    return () => {
      if (!map.getStyle()) return;
      map.removeLayer(`${AREA}-line`);
      map.removeLayer(AREA);
      map.removeSource(AREA);
    };
  }, [map, status, listings]);

  useEffect(() => {
    if (!map || status !== 'ready' || !activeId) return;
    const feature = { source: AREA, id: activeId };
    map.setFeatureState(feature, { on: true });
    return () => {
      if (map.getStyle() && map.getSource(AREA)) map.setFeatureState(feature, { on: false });
    };
  }, [map, status, activeId, listings]);

  useImperativeHandle(ref, () => ({
    focusPin(id) {
      for (const [key, el] of pins.current) if (key.split(',').includes(id)) return el.focus();
      map?.getCanvas().focus();
    },
  }));

  const zoomBy = (step: 1 | -1) => {
    onUse?.();
    if (step > 0) map?.zoomIn();
    else map?.zoomOut();
  };
  const rentOf = (id: string) => formatPinRent(listings.find((l) => l.id === id)?.rent ?? 0);

  function press(group: PinGroup) {
    onUse?.();
    const members = listings.filter((l) => group.ids.includes(l.id));
    if (members.length === 1 || groupPins(members, MAX_GROUP_ZOOM).length === 1) {
      // 往上移一點，小卡才不會蓋住這一間
      if (compact) map?.easeTo({ center: [group.lng, group.lat], zoom: Math.max(map.getZoom(), CLOSE_ZOOM), offset: [0, -60], duration: 300 });
      return onSelect(group.ids);
    }
    const area = boundsOf(members);
    if (map && area) map.fitBounds(area, { padding: edgeOf(compact), maxZoom: MAX_GROUP_ZOOM });
  }

  if (status === 'failed') {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 bg-section p-6 text-center">
        <p role="status" className="text-foreground">
          地圖暫時無法顯示。列表的租屋都能照常詢問。
        </p>
        <Button
          variant="outline"
          onClick={() => {
            setStatus('loading');
            setAttempt((n) => n + 1);
          }}
        >
          重新載入地圖
        </Button>
      </div>
    );
  }

  return (
    <div className="relative h-full overflow-hidden bg-section">
      {/* maplibre 的樣式會把容器設成 position: relative，所以用寬高撐滿，不用 absolute */}
      <div ref={container} className="size-full [&_.maplibregl-canvas:focus-visible]:-outline-offset-4" />
      {map
        ? createPortal(
            groups.map((group) => {
              const key = group.ids.join();
              const active = activeId !== null && group.ids.includes(activeId);
              const single = group.ids.length === 1;
              return (
                <button
                  key={key}
                  type="button"
                  ref={(el) => {
                    if (!el) return;
                    pins.current.set(key, el);
                    return () => {
                      pins.current.delete(key);
                    };
                  }}
                  aria-label={single ? undefined : `這裡有 ${group.ids.length} 間租屋`}
                  aria-pressed={selectedId !== null && group.ids.includes(selectedId)}
                  onClick={() => press(group)}
                  className={cn(
                    // 看得到的標籤高 32px，上下用透明的外框補到 44px，手指才按得準
                    'group absolute top-0 left-0 z-10 flex min-h-11 min-w-11 cursor-pointer items-center justify-center rounded-full bg-transparent',
                    active && 'z-20',
                  )}
                >
                  <span
                    className={cn(
                      'tabular rounded-full border px-3 py-1 text-sm leading-5 font-semibold whitespace-nowrap shadow-md transition-colors',
                      active ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-background text-foreground group-hover:bg-accent',
                    )}
                  >
                    {single ? rentOf(key) : `${group.ids.length} 間`}
                  </span>
                </button>
              );
            }),
            map.getCanvasContainer(),
          )
        : null}
      {/* 圖資來源由頁面自己畫，和列表一起出現。等地圖套件載入後才畫的話，手機上它會是最晚出現的一大塊文字 */}
      <p className="absolute right-0 bottom-0 max-lg:bottom-4 z-10 bg-background/80 px-1.5 text-xs leading-5 text-foreground">
        地圖資料{' '}
        {MAP_CREDITS.map((c, i) => (
          <span key={c.href}>
            {i > 0 ? '、' : null}
            <a href={c.href} target="_blank" rel="noopener" className="hover:underline">
              {c.name}
            </a>
          </span>
        ))}
      </p>
      {status === 'loading' ? <p className="pointer-events-none absolute inset-x-0 top-1/2 text-center text-sm text-muted-foreground">地圖載入中</p> : null}
      {map ? (
        <div className="absolute top-3 right-3 z-30 flex flex-col overflow-hidden rounded-control border border-border bg-background shadow-card">
          <button type="button" aria-label="放大地圖" onClick={() => zoomBy(1)} className="flex size-11 cursor-pointer items-center justify-center bg-background text-foreground -outline-offset-2 hover:bg-accent">
            <Plus aria-hidden className="size-5" />
          </button>
          <button type="button" aria-label="縮小地圖" onClick={() => zoomBy(-1)} className="flex size-11 cursor-pointer items-center justify-center border-t border-border bg-background text-foreground -outline-offset-2 hover:bg-accent">
            <Minus aria-hidden className="size-5" />
          </button>
        </div>
      ) : null}
    </div>
  );
}
