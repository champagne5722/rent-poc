'use client';

// 刊登表單的「位置」欄（#823，ADR-0109 決議 1）：在地圖上點一下標出租屋的位置，再點一次改位置。
// 不用滑鼠時：方向鍵移動地圖，再按「標在地圖中心」。物件有座標時先標出建議的位置，刊登者確認後才算標好。
// 地圖載入失敗時保留原本的位置，表單的其他欄位照常能存。

import { useEffect, useRef, useState } from 'react';
import { MinusOutlined, PlusOutlined } from '@ant-design/icons';
import { Button, Flex, Space, Typography } from 'antd';
import { LISTING_TEXT } from '@/lib/listings/display';
import type { MarkedLocation } from '@/lib/listings/input';
import type { BaseMap } from '@/lib/map/create-map';
import styles from './LocationPicker.module.css';

interface LocationPickerProps {
  /** 物件所在的縣市加鄉鎮市區，例如「臺北市大安區」。讀不到時是 null，地圖顯示臺灣全圖 */
  area: string | null;
  /** 物件資料的座標。只當建議 */
  suggestion: MarkedLocation | null;
  /** 下面三個由 Form.Item 帶入 */
  id?: string;
  value?: MarkedLocation | null;
  onChange?(value: MarkedLocation): void;
}

const T = LISTING_TEXT.location;

/** 標過的點或建議的點附近約 300 公尺，看得清楚巷弄。 */
const around = (p: MarkedLocation): [number, number, number, number] => [p.lng - 0.003, p.lat - 0.0027, p.lng + 0.003, p.lat + 0.0027];

/** 小數 6 位約 0.1 公尺，再細沒有意義。 */
const round = (n: number) => Number(n.toFixed(6));

export default function LocationPicker({ area, suggestion, id, value = null, onChange }: LocationPickerProps) {
  const container = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<BaseMap | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [attempt, setAttempt] = useState(0);
  const pick = (p: { lng: number; lat: number }) => onChange?.({ lat: round(p.lat), lng: round(p.lng) });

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
      if (!cancelled) marker = addMarker(map, point, suggested ? `${styles.marker} ${styles.suggested}` : styles.marker);
    });
    return () => {
      cancelled = true;
      marker?.remove();
    };
  }, [map, point, suggested]);

  if (status === 'failed') {
    return (
      <Flex vertical gap="small" align="start" id={id}>
        <Typography.Text role="status">{T.failed}</Typography.Text>
        <Typography.Text type="secondary">{value ? T.marked : T.missing}</Typography.Text>
        <Button
          onClick={() => {
            setStatus('loading');
            setAttempt((n) => n + 1);
          }}
        >
          {T.retry}
        </Button>
      </Flex>
    );
  }

  return (
    <Flex vertical gap="small" id={id}>
      <div className={styles.frame}>
        <div ref={container} className={styles.map} />
        <span aria-hidden className={styles.center} />
        {map ? (
          <Space.Compact orientation="vertical" className={styles.zoom}>
            <Button aria-label={T.zoomIn} icon={<PlusOutlined />} onClick={() => map.zoomIn()} />
            <Button aria-label={T.zoomOut} icon={<MinusOutlined />} onClick={() => map.zoomOut()} />
          </Space.Compact>
        ) : null}
        {status === 'loading' ? (
          <div className={styles.notice}>
            <Typography.Text type="secondary">{T.loading}</Typography.Text>
          </div>
        ) : null}
      </div>
      <Typography.Text role="status">{value ? T.marked : suggested ? T.suggested : T.hint}</Typography.Text>
      <Flex gap="small" wrap>
        {suggested ? <Button onClick={() => pick(suggestion)}>{T.useSuggestion}</Button> : null}
        <Button disabled={!map} onClick={() => map && pick(map.getCenter())}>
          {T.useCenter}
        </Button>
      </Flex>
    </Flex>
  );
}
