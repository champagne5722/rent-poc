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
import DashboardListTemplate from './DashboardListTemplate';
import type { ListTemplateProps } from './ListTemplate';

// 原型的版型（#1222、ADR-0119）：官方的外框，內容最上面固定標示這是原型與假資料，可以切換沒有資料、載入失敗等狀況。
// 列表（list）用應用組合「資料列表」的同一個版型；還沒做的頁（pending）寫明尚未製作。確認後串接時，頁面改用 DashboardListTemplate，拿掉這一層。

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
  situations?: { label: string; current: string; options: readonly { id: string; label: string; href: string }[] };
  list?: Pick<ListTemplateProps, 'tables' | 'action' | 'status'>;
  pending?: { title: string; description: string; back: { label: string; href: string } };
  /** 沒有權限時的原因。有這一項時不顯示任何資料。 */
  notice?: string;
}

function Banner({ mark, situations }: Pick<PrototypeTemplateProps, 'mark' | 'situations'>) {
  const router = useRouter();
  return (
    <Alert role="note" data-slot="prototype-banner">
      <FlaskConicalIcon aria-hidden />
      <AlertTitle>{mark.title}</AlertTitle>
      <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
        {mark.note}
        {situations && (
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            aria-label={situations.label}
            className="flex-wrap"
            value={situations.current}
            onValueChange={(id) => {
              const next = situations.options.find((option) => option.id === id);
              if (next) router.push(next.href, { scroll: false });
            }}
          >
            {situations.options.map((option) => (
              <ToggleGroupItem key={option.id} value={option.id}>
                {option.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        )}
      </AlertDescription>
    </Alert>
  );
}

export default function PrototypeTemplate({ title, description = '', mark, shell, account, parent = HOME, situations, list, pending, notice }: PrototypeTemplateProps) {
  if (notice || list) {
    return (
      <DashboardListTemplate
        // 換狀況就重新開始：上一種狀況的搜尋、篩選與頁數不留下來
        key={situations?.current}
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
      <h1 data-slot="page-heading" className="text-2xl font-semibold tracking-tight">
        {title}
      </h1>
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
