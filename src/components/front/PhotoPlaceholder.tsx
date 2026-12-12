import { cn } from './ui/cn';

// Phase 1 沒有照片。占位用區塊底色加行政區文字，標明刊登者尚未提供照片。這是文字，不是圖片，所以沒有 alt。
export function PhotoPlaceholder({ area, className }: { area: string; className?: string }) {
  return (
    <div className={cn('flex aspect-[4/3] w-full flex-col items-center justify-center gap-1 bg-section text-center', className)}>
      <p className="font-heading text-xl text-foreground">{area}</p>
      <p className="text-sm text-muted-foreground">刊登者尚未提供照片</p>
    </div>
  );
}
