import { CirclePlusIcon } from 'lucide-react';
import { DashboardContent } from '@/components/reui/blocks/dashboard-01/dashboard-content';
import { DashboardShell, sidebarFromPreview } from '@/components/reui/blocks/dashboard-01/dashboard-shell';
import type { AccountActions } from '@/components/reui/blocks/dashboard-01/nav-user';
import { Button } from '@/components/reui/ui/button';
import { Empty, EmptyDescription, EmptyHeader } from '@/components/reui/ui/empty';
import type { ShellTemplateProps } from './ShellTemplate';

// 應用組合「外框」的 ReUI 版（#1222）：整頁就是 shadcn/ui 官方 Dashboard 範例的外框（blocks/dashboard-01/dashboard-shell.tsx），
// 不是放在後台外框裡的縮小示範。後台外框在這一頁讓出位置（src/lib/design-system/official-shell.ts）。
// 頁首照官方範例圖：左邊標題、右端一個動作（size="sm" 加 h-7，前面有實心圓的加號）。
// 展示站的尺寸切換與回設計系統的路不放在這一頁：使用者 2026-12-23 要它和官方範例圖一樣。尺寸在設計系統的總覽切換。
export default function DashboardShellTemplate({ title, previews, notice, account }: ShellTemplateProps & { account?: AccountActions }) {
  const [data] = previews;
  if (notice || !data) {
    return (
      <DashboardShell sidebar={{ org: '', menu: { top: [], groups: [], bottom: [] }, settingsLabel: '', selected: '', user: { name: '', org: '' } }} title={title} template="shell">
        <Empty>
          <EmptyHeader>
            <EmptyDescription>{notice ?? ''}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      </DashboardShell>
    );
  }
  return (
    <DashboardShell
      sidebar={sidebarFromPreview(data, account)}
      title={data.record}
      template="shell"
      actions={
        <Button size="sm" className="h-7" disabled={data.action.disabled}>
          <CirclePlusIcon className="fill-primary-foreground text-primary" aria-hidden />
          {data.action.label}
        </Button>
      }
    >
      <p className="sr-only">{data.description}</p>
      <DashboardContent data={data} />
    </DashboardShell>
  );
}
