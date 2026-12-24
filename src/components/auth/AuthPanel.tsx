import type { ReactNode } from 'react';
import ReuiRoot from '@/components/reui/ReuiRoot';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/reui/official/ui/card';
import { Skeleton } from '@/components/reui/official/ui/skeleton';
import { PRODUCT_NAME } from './product-name';

// 登入頁的外框（#1520，ADR-0121 決議 3）：置中的一張官方卡片，卡片上方是產品名稱，不做品牌設計。
// 登入、第一次登入選身分、載入中的骨架（AuthPanelSkeleton）與登入後的簡單落點頁共用，載入完成後版面不位移。
// 根節點帶 data-official：官方設定的顏色、字型與根字級由 theme-official.css 套上。使用者提供新的設計系統後會整個重做。

export function AuthFrame({ children }: { children: ReactNode }) {
  return (
    <ReuiRoot data-ds="linear" data-theme="reui" data-official="" className="flex min-h-svh items-center justify-center bg-background p-6">
      <main className="flex w-full max-w-sm flex-col gap-4">
        {/* 品牌名稱放在卡片外，用內文字重，不用標題層級，避免跟卡片的頁面標題搶 */}
        <p className="text-sm font-medium text-muted-foreground">{PRODUCT_NAME}</p>
        {children}
      </main>
    </ReuiRoot>
  );
}

export default function AuthPanel({ title, description, children }: { title: string; description?: ReactNode; children: ReactNode }) {
  return (
    <AuthFrame>
      <Card>
        <CardHeader>
          {/* 頁面標題用原生 h1（frontend-guidance H1、A1）；字級與字重由 CardTitle 決定 */}
          <CardTitle className="text-base font-medium">
            <h1>{title}</h1>
          </CardTitle>
          {description && <CardDescription>{description}</CardDescription>}
        </CardHeader>
        <CardContent className="flex flex-col gap-4">{children}</CardContent>
      </Card>
    </AuthFrame>
  );
}

/** 登入頁載入中：標題、說明、輸入框、按鈕各一塊骨架，版面與 email 步驟對齊。載入中用 progressbar，不用 live region（frontend-guidance A9）。 */
export function AuthPanelSkeleton() {
  return (
    <AuthFrame>
      <Card role="progressbar" aria-busy="true" aria-label="載入中">
        <CardHeader>
          <Skeleton className="h-5 w-16" />
          <Skeleton className="h-4 w-full" />
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
        </CardContent>
      </Card>
    </AuthFrame>
  );
}
