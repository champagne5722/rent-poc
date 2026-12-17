import Link from 'next/link';

// 前台品牌名還沒有定案，先用「租屋」。改名只改這一行。
export const FRONT_BRAND = '租屋';

export function FrontHeader() {
  return (
    <header className="max-lg:group-has-data-wide/site:hidden border-b border-border bg-background">
      {/* 找租屋頁有地圖時佔滿整個畫面（data-wide）：桌機的標頭跟著對齊，手機不顯示標頭與頁尾，把空間留給地圖 */}
      <div className="mx-auto flex min-h-16 max-w-6xl items-center justify-between gap-4 px-5 lg:px-10 lg:group-has-data-wide/site:max-w-none">
        <Link href="/rent" className="inline-flex min-h-11 min-w-11 items-center font-heading text-xl text-foreground">
          {FRONT_BRAND}
        </Link>
        <nav aria-label="主要選單" className="flex items-center gap-1 text-base">
          <Link href="/rent/search" className="inline-flex min-h-11 items-center rounded-control px-3 text-foreground hover:bg-accent">
            找租屋
          </Link>
          {/* 後台是另一個殼層，用一般連結整頁載入 */}
          <a href="/login" className="inline-flex min-h-11 items-center rounded-control px-3 text-sm text-muted-foreground hover:bg-accent">
            我是刊登者
          </a>
        </nav>
      </div>
    </header>
  );
}

export function FrontFooter() {
  return (
    <footer className="max-lg:group-has-data-wide/site:hidden border-t border-border bg-section">
      <div className="mx-auto max-w-6xl px-5 py-8 text-sm text-muted-foreground lg:px-10">
        <p className="font-heading text-base text-foreground">{FRONT_BRAND}</p>
        <p className="mt-1 max-w-prose">
          每一間租屋都由屋主本人刊登。平台轉交你的詢問，不替你約時間、不帶看、不收定金。
        </p>
      </div>
    </footer>
  );
}
