import type { Metadata } from 'next';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { AntdRegistry } from '@ant-design/nextjs-registry';
import AppConfigProvider from '@/components/AppConfigProvider';
import AppShell from '@/components/AppShell';
import { PATH_HEADER } from '@/lib/auth/config';
import { isSessionExemptPath } from '@/lib/auth/session-gate';
import { requestContext } from '@/lib/current-request-context';
import { DS_THEME_COOKIE } from '@/lib/design-system/ds-theme';
import { loadBrandOverrideCss } from '@/lib/design-system/load';
import { designCssText } from '@/lib/design-theme';
import { loadDesignTheme } from '@/lib/design-theme-loader';
import { Unauthenticated } from '@/lib/request-context';
import './globals.css';
import './design-system.css';

export const metadata: Metadata = {
  title: '租房雲端管理平台',
  description: '租賃合約電子簽約與物件管理平台',
};

/** 登入後回到原本要去的頁面。pathname 來自 proxy，不含查詢字串。 */
function loginUrl(pathname: string): string {
  return pathname === '/' ? '/login' : `/login?next=${encodeURIComponent(pathname)}`;
}

/**
 * 整頁載入時驗證登入（MIL-103）。proxy 只檢查 cookie 在不在，這裡才查 session 與成員資格，
 * 失效的 session（登出後的舊 cookie、被移出組織）在重新整理時被導向登入頁。
 * layout 在 client 端換頁時不會重跑，換頁後的資料請求靠各 route 的 requestContext() 把關。
 */
async function requireLogin(): Promise<void> {
  const pathname = (await headers()).get(PATH_HEADER) ?? '/';
  if (isSessionExemptPath(pathname)) return;
  try {
    await requestContext();
  } catch (error) {
    if (!(error instanceof Unauthenticated)) throw error;
    // redirect() 靠丟例外運作，不能放在 try 裡
    redirect(error.reason === 'no_identity' ? '/login?notice=no-identity' : loginUrl(pathname));
  }
}

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  await requireLogin();
  const design = loadDesignTheme();
  // 平台營運者在「設定 › 設計系統」存的品牌色（#1132）。沒有覆寫或讀不到時是空字串，不輸出任何東西
  const brandCss = await loadBrandOverrideCss();
  // 設計系統展示站的尺寸主題（#1222）：後台外框靠它判斷應用組合的 ReUI 版要不要讓出位置（src/lib/design-system/official-shell.ts）
  const dsThemeCookie = (await cookies()).get(DS_THEME_COOKIE)?.value;
  return (
    <html lang="zh-Hant-TW">
      <head>
        {/* legacy-antd-theme.yaml 的 CSS 變數（--color-*、--type-* 等），給 globals.css 與 design-system.css 引用 */}
        <style dangerouslySetInnerHTML={{ __html: designCssText(design) }} />
        {/* 覆寫新版頁面的品牌色（--brand 與跟著它的三個變數）。內容只由 brandOverrideCss 產生，值必須是小寫 #rrggbb 才會輸出 */}
        {brandCss && <style data-brand-override dangerouslySetInnerHTML={{ __html: brandCss }} />}
      </head>
      <body>
        <AntdRegistry>
          <AppConfigProvider design={design}>
            <AppShell dsThemeCookie={dsThemeCookie}>{children}</AppShell>
          </AppConfigProvider>
        </AntdRegistry>
      </body>
    </html>
  );
}
