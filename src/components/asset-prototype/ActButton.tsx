'use client';

import { useRef } from 'react';
import Link from 'next/link';
import { ChevronDownIcon } from 'lucide-react';
import { Button } from '@/components/reui/official/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from '@/components/reui/official/ui/dropdown-menu';
import type { Act, Ui } from '@/lib/design-system/prototype-asset/ui';

// 一件能做的事畫成一顆官方按鈕，或「其他」選單裡的一項。樣式只用官方的 variant。

type Variant = 'default' | 'outline' | 'ghost';

/** 做一件事：打開對話框、去另一頁，或直接做。 */
export function startAct(ui: Ui, act: Act): void {
  if (act.ask) ui.open(act.ask());
  else if (act.href) ui.move(act.href);
  else act.run?.();
}

/** link：規則檔的網址要補上現在看的是哪一個起點。 */
export function ActButton({ ui, act, link, variant = 'outline' }: { ui: Ui; act: Act; link: (href: string) => string; variant?: Variant }) {
  if (act.href && !act.ask)
    return (
      <Button asChild variant={variant}>
        <Link href={link(act.href)} aria-label={act.name}>
          {act.label}
        </Link>
      </Button>
    );
  return (
    <Button variant={variant} aria-label={act.name} disabled={!!act.off} onClick={() => startAct(ui, act)}>
      {act.label}
    </Button>
  );
}

/** 不常用的動作收在「其他」裡。 */
export function MoreMenu({ ui, acts, of, variant = 'outline' }: { ui: Ui; acts: readonly Act[]; of: string; variant?: Variant }) {
  const picked = useRef<Act | null>(null);
  if (!acts.length) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant={variant} aria-label={`其他：${of}`}>
          其他
          <ChevronDownIcon data-icon="inline-end" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-auto"
        onCloseAutoFocus={() => {
          // 選單關上、焦點回到「其他」之後才打開對話框，對話框關上時焦點才回得來
          const act = picked.current;
          picked.current = null;
          if (act) setTimeout(() => startAct(ui, act));
        }}
      >
        <DropdownMenuGroup>
          {acts.map((act) => (
            <DropdownMenuItem
              key={act.label}
              disabled={!!act.off}
              onSelect={() => {
                picked.current = act;
              }}
            >
              {act.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
