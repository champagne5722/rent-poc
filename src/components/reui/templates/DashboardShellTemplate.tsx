import { DashboardContent } from '@/components/reui/blocks/dashboard-01/dashboard-content';
import { DashboardShell, sidebarFromPreview } from '@/components/reui/blocks/dashboard-01/dashboard-shell';
import { Button } from '@/components/reui/ui/button';
import { Empty, EmptyDescription, EmptyHeader } from '@/components/reui/ui/empty';
import type { ShellTemplateProps } from './ShellTemplate';
import ShowcaseBar from './ShowcaseBar';

// 應用組合「外框」的 ReUI 版（#1222）：整頁就是 shadcn/ui 官方 dashboard-01 的外框（blocks/dashboard-01/dashboard-shell.tsx），
// 不是放在後台外框裡的縮小示範。後台外框在這一頁讓出位置（src/lib/design-system/official-shell.ts）。
// 側欄收合用頁首的側欄開關實際操作（官方的 offcanvas：整條移出畫面），不另外畫一個收合的示範。
// 頁首照官方：側欄開關、分隔線、標題、右端一個動作。示範用的切換與回設計系統的路在內容最下面（ShowcaseBar）。
export default function DashboardShellTemplate({ title, crumb, previews, notice }: ShellTemplateProps) {
  const [data] = previews;
  const bar = <ShowcaseBar title={title} crumb={crumb} theme="reui" />;
  if (notice || !data) {
    return (
      <DashboardShell sidebar={{ org: '', menu: { top: [], groups: [], bottom: [] }, settingsLabel: '', selected: '', user: { name: '', org: '' } }} title={title} template="shell" footer={bar}>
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
      sidebar={sidebarFromPreview(data)}
      title={data.record}
      template="shell"
      actions={
        <Button size="sm" disabled={data.action.disabled}>
          {data.action.label}
        </Button>
      }
      footer={bar}
    >
      <p className="sr-only">{data.description}</p>
      <DashboardContent data={data} />
    </DashboardShell>
  );
}
