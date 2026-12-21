import Link from 'next/link';
import { buttonVariants } from '@/components/reui/ui/button';
import { cn } from '@/lib/utils';

// 頁首的切換（#1222）：同一頁的幾種樣子，選擇寫在網址，重新整理後不變。外觀和尺寸切換（ThemeSwitch）相同。只有設計系統展示站用。
export interface ModeSwitchProps {
  label: string;
  options: readonly { label: string; href: string; current: boolean }[];
}

export default function ModeSwitch({ label, options }: ModeSwitchProps) {
  return (
    <nav aria-label={label} data-slot="mode-switch" className="flex items-center gap-1 rounded-lg bg-muted p-0.5">
      {options.map((option) => (
        <Link
          key={option.href}
          href={option.href}
          prefetch={false}
          aria-current={option.current ? 'true' : undefined}
          className={cn(buttonVariants({ variant: option.current ? 'outline' : 'ghost', size: 'xs' }), option.current ? 'text-foreground' : 'text-muted-foreground')}
        >
          {option.label}
        </Link>
      ))}
    </nav>
  );
}
