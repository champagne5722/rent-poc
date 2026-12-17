'use client';

// 頁首右側的「第 n／共 m」與上一筆、下一筆（#877，Linear 議題頁的做法）。
// 順序是使用者離開列表時看到的那一份（src/lib/record-order.ts）。直接開網址時沒有順序，整組不顯示。

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { Button } from '@/components/reui/ui/button';
import { recallPosition, type OrderedList, type RecordPosition } from '@/lib/record-order';

export interface RecordPagerProps {
  list: OrderedList;
  id: string;
}

const BASE_PATH: Record<OrderedList, string> = { contracts: '/contracts', cases: '/cases' };

export default function RecordPager({ list, id }: RecordPagerProps) {
  const [position, setPosition] = useState<RecordPosition | null>(null);
  // server 端沒有 sessionStorage，載入後才讀，避免 hydration 不一致
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 換一筆時讀一次瀏覽器存的順序
    setPosition(recallPosition(list, id));
  }, [list, id]);
  if (!position) return null;
  const step = (target: string | null, label: string, icon: React.ReactNode) =>
    target ? (
      <Button asChild variant="ghost" size="icon-sm">
        <Link href={`${BASE_PATH[list]}/${target}`} aria-label={label} title={label}>
          {icon}
        </Link>
      </Button>
    ) : (
      <Button variant="ghost" size="icon-sm" disabled aria-label={label}>
        {icon}
      </Button>
    );
  return (
    <nav aria-label="換一筆" className="flex items-center gap-1">
      <span className="text-xs text-muted-foreground tabular-nums">
        {position.index} / {position.total}
      </span>
      {step(position.prev, '上一筆', <ChevronUp aria-hidden />)}
      {step(position.next, '下一筆', <ChevronDown aria-hidden />)}
    </nav>
  );
}
