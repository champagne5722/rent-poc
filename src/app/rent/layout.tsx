import type { Metadata } from 'next';
import { Huninn } from 'next/font/google';
import { FRONT_BRAND, FrontFooter, FrontHeader } from '@/components/front/FrontChrome';
import { UsageActivity } from '@/components/front/UsageTracking';
import './rent.css';

// 標題字（ADR-0107 決議 5）。內文用系統的繁中字型，設定在 rent.css。
const huninn = Huninn({ weight: '400', subsets: ['latin'], variable: '--font-huninn', display: 'swap', adjustFontFallback: false });

export const metadata: Metadata = {
  title: { default: `${FRONT_BRAND}：找租屋`, template: `%s｜${FRONT_BRAND}` },
  description: '由屋主本人刊登的租屋，不用註冊就能送出詢問。',
};

// 前台自己的版面，不套後台殼層（src/lib/nav.ts 的 shellFor 對 /rent 回 'front'）。
// 免登入的規則在 src/lib/auth/session-gate.ts。Tailwind 的樣式只在這個 layout 之下載入。
export default function RentLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <div className={`front-site group/site ${huninn.variable} flex min-h-dvh flex-col`}>
      <UsageActivity />
      <FrontHeader />
      <main className="flex-1">{children}</main>
      <FrontFooter />
    </div>
  );
}
