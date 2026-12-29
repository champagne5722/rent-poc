'use client';

import { useEffect, useRef } from 'react';
import { CircleCheckIcon, Undo2Icon } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/reui/official/ui/alert';
import { Button } from '@/components/reui/official/ui/button';
import type { Act, Ui } from '@/lib/design-system/prototype-asset/ui';
import { startAct } from './ActButton';

/** 剛做完的事：做了什麼、哪裡變了、改回來。用官方的 Alert 放在頁首下面，跟著頁面捲動，不蓋住內容。 */
export default function ResultNote({ ui, changed, undo }: { ui: Ui; changed: readonly string[]; undo: Act | null }) {
  const box = useRef<HTMLDivElement>(null);
  const { notice, last } = ui.store;
  useEffect(() => {
    // 按下去的那顆按鈕已經不在了，焦點會掉到整頁：移到結果這裡，鍵盤才接得下去
    if (last && document.activeElement === document.body) box.current?.focus();
  }, [last]);
  if (!notice) return null;
  return (
    <Alert ref={box} role="note" tabIndex={-1} data-slot="asset-result">
      <CircleCheckIcon aria-hidden />
      <AlertTitle>{notice}</AlertTitle>
      <AlertDescription className="flex flex-col items-start gap-2">
        {changed.length > 0 && <span>{`${changed.join('。')}。`}</span>}
        {undo && (
          <Button variant="outline" size="sm" onClick={() => startAct(ui, undo)}>
            <Undo2Icon data-icon="inline-start" aria-hidden />
            {undo.label}
          </Button>
        )}
      </AlertDescription>
    </Alert>
  );
}
