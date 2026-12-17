'use client';

import { useRef } from 'react';
import { SHEET_LABEL, sheetTop, snapSheet, stepSheet, tapSheet, type SheetSize } from './sheet';

// 手機列表面板的把手（#822）。拖動、按下與方向鍵都能切換高度（WCAG 2.5.7：拖動必須有替代方式）。

interface Props {
  size: SheetSize;
  /** 面板可以佔的全部高度（px） */
  heightOf(): number;
  /** 拖動中面板上緣離頂端幾 px。放開時給 null */
  onDrag(top: number | null): void;
  onSize(size: SheetSize): void;
  count: number;
}

export function SheetHandle({ size, heightOf, onDrag, onSize, count }: Props) {
  const drag = useRef<{ startY: number; top: number; moved: boolean } | null>(null);
  const suppressClick = useRef(false);

  function end() {
    const d = drag.current;
    drag.current = null;
    if (!d?.moved) return;
    suppressClick.current = true;
    onDrag(null);
    onSize(snapSheet(size, d.top, heightOf()));
  }

  return (
    <button
      type="button"
      className="flex min-h-[84px] w-full cursor-grab touch-none flex-col items-center justify-center bg-transparent px-5 pt-5 pb-2 -outline-offset-4 select-none active:cursor-grabbing"
      onPointerDown={(e) => {
        suppressClick.current = false;
        if (e.button !== 0) return;
        drag.current = { startY: e.clientY, top: 0, moved: false };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        const delta = e.clientY - d.startY;
        if (!d.moved && Math.abs(delta) < 4) return;
        const height = heightOf();
        d.moved = true;
        d.top = Math.max(0, Math.min(sheetTop('map', height), sheetTop(size, height) + delta));
        onDrag(d.top);
      }}
      onLostPointerCapture={end}
      onClick={() => {
        if (suppressClick.current) suppressClick.current = false;
        else onSize(tapSheet(size));
      }}
      onKeyDown={(e) => {
        if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
        e.preventDefault();
        onSize(stepSheet(size, e.key === 'ArrowUp' ? 'up' : 'down'));
      }}
    >
      <span aria-hidden className="absolute top-2 h-1 w-10 rounded-full bg-border" />
      <span className="font-heading text-lg leading-7 text-foreground">{count} 間租屋可以詢問</span>
      <span className="text-xs leading-5 text-muted-foreground">圓圈是大概位置，不是門牌</span>
      <span className="sr-only">
        。列表面板目前是{SHEET_LABEL[size]}，按下改成{SHEET_LABEL[tapSheet(size)]}
      </span>
    </button>
  );
}
