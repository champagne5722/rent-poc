import Link from 'next/link';
import { SearchX } from 'lucide-react';
import { buttonVariants } from './ui/button';

// 格式錯誤、不存在與已下架的租屋都顯示這一頁，不說明原因（ADR-0028）。
export function ListingNotFound() {
  return (
    <div className="mx-auto flex max-w-xl flex-col items-center gap-4 px-5 py-20 text-center">
      <SearchX aria-hidden="true" className="size-10 text-muted-foreground" strokeWidth={1.5} />
      <h1 className="font-heading text-3xl text-foreground">找不到這間租屋</h1>
      <p className="text-muted-foreground">這間租屋可能已經出租或下架，也可能是網址有誤。</p>
      <Link href="/rent/search" className={buttonVariants({ variant: 'primary' })}>
        看其他租屋
      </Link>
    </div>
  );
}
