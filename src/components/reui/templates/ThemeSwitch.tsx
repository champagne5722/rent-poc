'use client';

import { buttonVariants } from '@/components/reui/ui/button';
import { cn } from '@/lib/utils';
import { DS_THEME_COOKIE, DS_THEME_PARAM, dsThemeHref, type DsTheme } from './theme';

// 設計系統展示站的尺寸切換（#1132 試做）：「Linear 尺寸」與「ReUI 預設」兩個連結，放在頁首右端。
// 只有展示站各頁傳 theme 給版型時才出現；其他後台頁面沒有它。
// 選擇寫進網址參數（可以分享）與 cookie（換到展示站的別頁時延續），兩邊顏色相同，只換尺寸。
// 換頁用整頁載入：主題掛在根節點的 :has() 上，整頁重載最單純，而且版型只能匯入同目錄的檔案（G4），用不了 next/navigation。
const OPTIONS: readonly { value: DsTheme; label: string }[] = [
  { value: 'linear', label: 'Linear 尺寸' },
  { value: 'reui', label: 'ReUI 預設' },
];

export default function ThemeSwitch({ theme }: { theme: DsTheme }) {
  return (
    <nav aria-label="尺寸主題" data-slot="theme-switch" className="flex items-center gap-1 rounded-lg bg-muted p-0.5">
      {OPTIONS.map((option) => (
        <a
          key={option.value}
          href={`?${DS_THEME_PARAM}=${option.value}`}
          aria-current={option.value === theme ? 'true' : undefined}
          onClick={(event) => {
            event.preventDefault();
            document.cookie = `${DS_THEME_COOKIE}=${option.value}; path=/; max-age=31536000; samesite=lax`;
            window.location.assign(dsThemeHref(window.location.pathname, new URLSearchParams(window.location.search), option.value));
          }}
          className={cn(buttonVariants({ variant: option.value === theme ? 'outline' : 'ghost', size: 'xs' }), option.value === theme ? 'text-foreground' : 'text-muted-foreground')}
        >
          {option.label}
        </a>
      ))}
    </nav>
  );
}
