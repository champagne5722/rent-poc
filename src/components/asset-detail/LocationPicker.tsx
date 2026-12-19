'use client';

// 刊登表單的「位置」欄（#823，ADR-0109 決議 1，新版 #965）：在地圖上點一下標出租屋的位置，再點一次改位置。
// 不用滑鼠時：方向鍵移動地圖，再按「標在地圖中心」。物件有座標時先標出建議的位置，刊登者確認後才算標好。
// 地圖載入失敗時保留原本的位置，表單的其他欄位照常能儲存。地圖套件在需要時才下載。

import { useEffect, useRef, useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import { Button } from '@/components/reui/ui/button';
import { LISTING_TEXT } from '@/lib/listings/display';
import type { MarkedLocation } from '@/lib/listings/input';
import type { BaseMap } from '@/lib/map/create-map';

interface LocationPickerProps {
  /** 物件所在的縣市加鄉鎮市區，例如「臺北市大安區」。讀不到時是 null，地圖顯示臺灣全圖 */
  area: string | null;
  /** 物件資料的座標。只當建議 */
  suggestion: MarkedLocation | null;
  id?: string;
  value: MarkedLocation | null;
  onChange(value: MarkedLocation): void;
}

const T = LISTING_TEXT.location;

/** 標過的點或建議的點附近約 300 公尺，看得清楚巷弄。 */
const around = (p: MarkedLocation): [number, number, number, number] => [p.lng - 0.003, p.lat - 0.0027, p.lng + 0.003, p.lat + 0.0027];

/** 小數 6 位約 0.1 公尺，再細沒有意義。 */
const round = (n: number) => Number(n.toFixed(6));

const MARKER = 'size-4 rounded-full border-2 border-white bg-primary shadow-md';
const SUGGESTED_MARKER = 'size-5 rounded-full border-2 border-dashed border-primary bg-primary/10';

export default function LocationPicker({ area, suggestion, id, value, onChange }: LocationPickerProps) {
  const container = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<BaseMap | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [attempt, setAttempt] = useState(0);
  const pick = (p: { lng: number; lat: number }) => onChange({ lat: round(p.lat), lng: round(p.lng) });

  // 地圖只建立一次，事件發生時才讀最新的值
  const latest = useRef({ pick, value, suggestion, area });
  useEffect(() => {
    latest.current = { pick, value, suggestion, area };
  });

  useEffect(() => {
    let removed = false;
    let remove = () => {};
    Promise.all([import('@/lib/map/create-map'), import('@/lib/map/district-bounds')])
      .then(([{ createBaseMap }, { districtBounds }]) => {
        if (removed || !container.current) return;
        const start = latest.current.value ?? latest.current.suggestion;
        const created = createBaseMap({
          container: container.current,
          bounds: start ? around(start) : districtBounds(latest.current.area),
          padding: { top: 8, bottom: 8, left: 8, right: 8 },
          maxInitialZoom: 16,
          showAttribution: true,
          onReady: () => setStatus('ready'),
          onFail: () => setStatus((s) => (s === 'ready' ? s : 'failed')),
        });
        remove = created.remove;
        created.map.on('click', (event) => latest.current.pick(event.lngLat));
        setMap(created.map);
      })
      .catch(() => {
        if (!removed) setStatus('failed');
      });
    return () => {
      removed = true;
      remove();
      setMap(null);
    };
  }, [attempt]);

  const point = value ?? suggestion;
  const suggested = value === null && suggestion !== null;
  useEffect(() => {
    if (!map || !point) return;
    let marker: { remove(): void } | null = null;
    let cancelled = false;
    void import('@/lib/map/create-map').then(({ addMarker }) => {
      if (!cancelled) marker = addMarker(map, point, suggested ? SUGGESTED_MARKER : MARKER);
    });
    return () => {
      cancelled = true;
      marker?.remove();
    };
  }, [map, point, suggested]);

  if (status === 'failed') {
    return (
      <div id={id} className="flex flex-col items-start gap-2 text-sm">
        <p role="status">{T.failed}</p>
        <p className="text-muted-foreground">{value ? T.marked : T.missing}</p>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => {
            setStatus('loading');
            setAttempt((n) => n + 1);
          }}
        >
          {T.retry}
        </Button>
      </div>
    );
  }

  return (
    <div id={id} className="flex flex-col gap-2 text-sm">
      <div className="relative h-80 overflow-hidden rounded-md border bg-muted">
        <div ref={container} className="size-full [&_.maplibregl-canvas]:cursor-crosshair" />
        <span
          aria-hidden
          className="pointer-events-none absolute left-1/2 top-1/2 size-5 -translate-x-1/2 -translate-y-1/2 bg-[linear-gradient(currentColor,currentColor),linear-gradient(currentColor,currentColor)] bg-[length:1px_100%,100%_1px] bg-center bg-no-repeat text-muted-foreground"
        />
        {map && (
          <div className="absolute right-2 top-2 flex flex-col gap-1">
            <Button type="button" size="icon-sm" variant="outline" aria-label={T.zoomIn} onClick={() => map.zoomIn()}>
              <Plus aria-hidden />
            </Button>
            <Button type="button" size="icon-sm" variant="outline" aria-label={T.zoomOut} onClick={() => map.zoomOut()}>
              <Minus aria-hidden />
            </Button>
          </div>
        )}
        {status === 'loading' && <div className="absolute inset-0 flex items-center justify-center text-muted-foreground">{T.loading}</div>}
      </div>
      <p role="status">{value ? T.marked : suggested ? T.suggested : T.hint}</p>
      <div className="flex flex-wrap gap-2">
        {suggested && suggestion && (
          <Button type="button" size="sm" variant="outline" onClick={() => pick(suggestion)}>
            {T.useSuggestion}
          </Button>
        )}
        <Button type="button" size="sm" variant="outline" disabled={!map} onClick={() => map && pick(map.getCenter())}>
          {T.useCenter}
        </Button>
      </div>
    </div>
  );
}
