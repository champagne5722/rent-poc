import { Empty, EmptyDescription, EmptyHeader } from '@/components/reui/ui/empty';
import { DashboardPage } from '@/components/reui/blocks/dashboard-01/dashboard-page';
import ShellPreview, { type ShellPreviewData } from '@/components/reui/showcase/ShellPreview';
import PageFrame, { type Breadcrumb } from './PageFrame';
import type { DsTheme } from './theme';

// 外框的示範頁（#1132）：在頁面裡由上而下畫出幾個完整的後台外框（側欄、頁首、內容區、右欄）。
// 只給設計系統展示站用，不是第四種版型：產品頁的外框由 AppShell 與 PageFrame 提供，頁面選單欄、列表或資訊頁。
// 示範本身在 showcase/ShellPreview.tsx（來源與授權寫在那個檔）。ReUI 版改用 shadcn/ui 官方 dashboard-01 整頁的原始碼（blocks/dashboard-01，#1222）。

export interface ShellTemplateProps {
  title: string;
  crumb: Omit<Breadcrumb, 'current'>;
  previews: readonly ShellPreviewData[];
  /** 目前身分看不到這一頁：只顯示原因。 */
  notice?: string;
  theme?: DsTheme;
}

export default function ShellTemplate({ title, crumb, previews, notice, theme }: ShellTemplateProps) {
  return (
    <PageFrame template="shell" title={title} breadcrumb={crumb} theme={theme}>
      <h1 className="sr-only">{title}</h1>
      {notice ? (
        <Empty>
          <EmptyHeader>
            <EmptyDescription>{notice}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="flex flex-col gap-(--section-gap) p-(--content-padding-x)">
          {previews.map((preview) => {
            const headingId = `shell-${preview.id}`;
            return (
              <section key={preview.id} aria-labelledby={headingId}>
                <h2 id={headingId} data-type={theme === 'reui' ? 'title' : undefined} className={theme === 'reui' ? 'mb-3' : 'mb-3 text-base font-semibold'}>
                  {preview.title}
                </h2>
                <p className="sr-only">{preview.description}</p>
                {theme === 'reui' ? <DashboardPage data={preview} /> : <ShellPreview data={preview} />}
              </section>
            );
          })}
        </div>
      )}
    </PageFrame>
  );
}
