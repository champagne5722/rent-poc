'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { FlaskConicalIcon } from 'lucide-react';
import { HOME, PageShell, sidebarFromPreview } from '@/components/reui/blocks/sidebar-07/page-shell';
import type { AccountActions } from '@/components/reui/blocks/sidebar-07/nav-user';
import type { ShellPreviewData } from '@/components/reui/showcase/ShellPreview';
import { Alert, AlertDescription, AlertTitle } from '@/components/reui/official/ui/alert';
import { Button } from '@/components/reui/official/ui/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/reui/official/ui/empty';
import { ToggleGroup, ToggleGroupItem } from '@/components/reui/official/ui/toggle-group';
import DashboardDetailTemplate, { type DashboardDetailTemplateProps } from './DashboardDetailTemplate';
import DashboardListTemplate from './DashboardListTemplate';
import type { ListTemplateProps } from './ListTemplate';

// 原型的版型（#1222、ADR-0119）：官方的外框，內容最上面固定標示這是原型與假資料，可以切換沒有資料、載入失敗等狀況。
// 列表（list）用應用組合「資料列表」的同一個版型，詳情（detail）用詳情頁的版型 DashboardDetailTemplate；還沒做的頁（pending）寫明尚未製作。
// 確認後串接時，頁面改用 DashboardListTemplate 或 DashboardDetailTemplate，拿掉這一層。

export interface Situations {
  label: string;
  current: string;
  options: readonly { id: string; label: string; href: string }[];
}

export interface PrototypeTemplateProps {
  title: string;
  /** 標題下的一行說明。 */
  description?: string;
  /** 固定顯示在最上面的標示：這一頁是原型、內容是假資料。 */
  mark: { title: string; note: string };
  shell: ShellPreviewData;
  account?: AccountActions;
  /** 麵包屑的上一層。沒有寫是首頁。 */
  parent?: { label: string; href: string };
  /** 標示列上的切換。可以有多組（例如案件狀態一組、狀況一組）。 */
  situations?: Situations | readonly Situations[];
  list?: Pick<ListTemplateProps, 'tables' | 'action' | 'status'>;
  /** 詳情：版型、資料與區塊照 DashboardDetailTemplate。title 與麵包屑用上面的。 */
  detail?: Omit<DashboardDetailTemplateProps, 'title' | 'shell' | 'account' | 'parent' | 'banner' | 'notice'>;
  pending?: { title: string; description: string; back: { label: string; href: string } };
  /** 沒有權限時的原因。有這一項時不顯示任何資料。 */
  notice?: string;
}

function Banner({ mark, situations }: Pick<PrototypeTemplateProps, 'mark' | 'situations'>) {
  const router = useRouter();
  const groups: readonly Situations[] = situations === undefined ? [] : 'options' in situations ? [situations] : situations;
  return (
    <Alert role="note" data-slot="prototype-banner">
      <FlaskConicalIcon aria-hidden />
      <AlertTitle>{mark.title}</AlertTitle>
      <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
        {mark.note}
        {groups.map((group) => (
          <ToggleGroup
            key={group.label}
            type="single"
            variant="outline"
            size="sm"
            aria-label={group.label}
            className="flex-wrap"
            value={group.current}
            onValueChange={(id) => {
              const next = group.options.find((option) => option.id === id);
              if (next) router.push(next.href, { scroll: false });
            }}
          >
            {group.options.map((option) => (
              <ToggleGroupItem key={option.id} value={option.id}>
                {option.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        ))}
      </AlertDescription>
    </Alert>
  );
}

export default function PrototypeTemplate({ title, description = '', mark, shell, account, parent = HOME, situations, list, detail, pending, notice }: PrototypeTemplateProps) {
  if (detail) {
    const current = situations === undefined ? [] : 'options' in situations ? [situations.current] : situations.map((group) => group.current);
    return <DashboardDetailTemplate key={[title, ...current, detail.tabs?.current].join('|')} {...detail} title={title} shell={shell} account={account} parent={parent} notice={notice} banner={<Banner mark={mark} situations={situations} />} />;
  }
  if (notice || list) {
    return (
      <DashboardListTemplate
        // 換狀況就重新開始：上一種狀況的搜尋、篩選與頁數不留下來
        key={situations && 'current' in situations ? situations.current : undefined}
        title={title}
        views={[]}
        {...list}
        notice={notice}
        shell={shell}
        account={account}
        heading={{ title, description }}
        banner={<Banner mark={mark} situations={situations} />}
      />
    );
  }
  return (
    <PageShell sidebar={sidebarFromPreview(shell, account)} parent={parent} title={title} template="shell">
      <Banner mark={mark} />
      <div data-slot="page-heading" className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
      </div>
      {pending && (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>{pending.title}</EmptyTitle>
            <EmptyDescription>{pending.description}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button asChild variant="outline">
              <Link href={pending.back.href}>{pending.back.label}</Link>
            </Button>
          </EmptyContent>
        </Empty>
      )}
    </PageShell>
  );
}
