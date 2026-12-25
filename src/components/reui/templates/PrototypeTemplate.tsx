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
import DashboardFormTemplate, { type DashboardFormTemplateProps } from './DashboardFormTemplate';
import DashboardListTemplate from './DashboardListTemplate';
import FormDialogTemplate, { type FormDialogTemplateProps } from './FormDialogTemplate';
import type { ListTemplateProps } from './ListTemplate';

// 原型的版型（#1222、ADR-0119）：官方的外框，內容最上面固定標示這是原型與假資料，可以切換沒有資料、載入失敗等狀況。
// 列表（list）用應用組合「資料列表」的同一個版型，詳情（detail）用詳情頁的版型 DashboardDetailTemplate，表單（form）用表單頁的版型 DashboardFormTemplate；
// 沒有自己版型的內容（content，例如簽名框編輯器，#1536）由主元件傳入，放在官方外框裡；還沒做的頁（pending）寫明尚未製作。確認後串接時，頁面改用 Dashboard*Template，拿掉這一層。

export interface Situations {
  label: string;
  current: string;
  options: readonly { id: string; label: string; href: string }[];
  /** 這一組切換的名稱顯示在按鈕前面。有好幾組切換、光看按鈕分不出哪一組是什麼時用。 */
  showLabel?: boolean;
  /** 再按一次目前選的那一個時做的事（例如重新開始這個狀況）。沒傳時再按沒有反應，其他原型頁維持原樣（#1537）。 */
  onReselect?: () => void;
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
  /**
   * 列表的主要動作改成打開對話框的按鈕（#1354）：按鈕是這個版型畫的（列表的主要動作，官方預設大小），對話框用 FormDialogTemplate。
   * 有這一項時不畫 list.action 的連結。resetKey 變了就整個重新開始（換對話框的狀況）。
   */
  listDialog?: { label: string; resetKey: string; dialog: Omit<FormDialogTemplateProps, 'trigger'> };
  /** 表單：版型、欄位與送出照 DashboardFormTemplate。title 與麵包屑用上面的。 */
  form?: Omit<DashboardFormTemplateProps, 'title' | 'shell' | 'account' | 'parent' | 'banner' | 'notice'>;
  /** 詳情：版型、資料與區塊照 DashboardDetailTemplate。title 與麵包屑用上面的。 */
  detail?: Omit<DashboardDetailTemplateProps, 'title' | 'shell' | 'account' | 'parent' | 'banner' | 'notice'>;
  /** 官方外框裡的內容，由主元件傳入。版型不知道內容是什麼，也不匯入它（ADR-0118 決議 1）。 */
  content?: React.ReactNode;
  /**
   * 沒有後台外框的整頁內容（#1537）：給簽署人、承租人這類不登入、看不到後台的人用的頁。
   * 最上面只有固定的「原型，假資料」標示與狀況切換，下面就是那個人看到的整頁，沒有側欄、頁首與麵包屑。內容由主元件傳入，版型不匯入它。
   * 有這一項時，form、detail、list、content、pending 都不畫；沒有權限時（notice）只顯示原因。
   */
  standalone?: React.ReactNode;
  pending?: { title: string; description: string; back: { label: string; href: string }; /** 上一頁送出後的結果（例如「已送出登錄申請」）。 */ result?: string };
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
        {groups.map((group) => {
          const toggle = (
            <ToggleGroup
              key={group.label}
              type="single"
              variant="outline"
              size="sm"
              aria-label={group.label}
              className="flex-wrap"
              value={group.current}
              onValueChange={(id) => {
                // 單選的切換再按目前選的那一個時，收到空字串
                if (id === '') return group.onReselect?.();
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
          );
          return group.showLabel ? (
            <div key={group.label} className="flex w-full flex-wrap items-center gap-2">
              <span className="text-sm font-medium">{group.label}</span>
              {toggle}
            </div>
          ) : (
            toggle
          );
        })}
      </AlertDescription>
    </Alert>
  );
}

export default function PrototypeTemplate({ title, description = '', mark, shell, account, parent = HOME, situations, list, listDialog, detail, form, content, standalone, pending, notice }: PrototypeTemplateProps) {
  if (standalone !== undefined) {
    // 根節點的類別與屬性和 ReuiRoot 相同（官方設定的顏色、字型與根字級）。data-template 讓渲染後的文字檢查找得到這一頁的版型根元素（e2e/flows/design-system-copy.e2e.ts）。內容自己帶 ReuiRoot，所以這裡不再包一層提供者
    return (
      <div className="reui-root min-h-svh bg-background" data-ds="linear" data-theme="reui" data-official="" data-template="prototype-standalone" data-slot="prototype-standalone">
        <div data-slot="prototype-bar" className="px-4 pt-4 sm:px-6 sm:pt-6">
          <Banner mark={mark} situations={situations} />
        </div>
        {notice ? (
          <div className="flex flex-col gap-4 p-4 sm:px-6">
            {/* 沒有內容時仍要有一個 h1（frontend-guidance H1） */}
            <h1 className="text-base font-medium">{title}</h1>
            <Alert role="status">
              <AlertDescription>{notice}</AlertDescription>
            </Alert>
          </div>
        ) : (
          standalone
        )}
      </div>
    );
  }
  if (form) {
    const current = situations && 'current' in situations ? situations.current : undefined;
    // 換狀況就重新開始：上一種狀況填的內容與錯誤不留下來
    return <DashboardFormTemplate key={current} {...form} title={title} shell={shell} account={account} parent={parent} notice={notice} banner={<Banner mark={mark} situations={situations} />} />;
  }
  if (detail) {
    const current = situations === undefined ? [] : 'options' in situations ? [situations.current] : situations.map((group) => group.current);
    return <DashboardDetailTemplate key={[title, ...current, detail.tabs?.current].join('|')} {...detail} title={title} shell={shell} account={account} parent={parent} notice={notice} banner={<Banner mark={mark} situations={situations} />} />;
  }
  if (notice || list) {
    return (
      <DashboardListTemplate
        // 換狀況就重新開始：上一種狀況的搜尋、篩選與頁數不留下來
        key={situations === undefined ? undefined : 'current' in situations ? situations.current : situations.map((group) => group.current).join('|')}
        title={title}
        views={[]}
        {...list}
        actionNode={listDialog && <FormDialogTemplate key={listDialog.resetKey} {...listDialog.dialog} trigger={<Button>{listDialog.label}</Button>} />}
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
      <Banner mark={mark} situations={situations} />
      <div data-slot="page-heading" className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
      </div>
      {content}
      {pending?.result && (
        <Alert role="status">
          <AlertDescription>{pending.result}</AlertDescription>
        </Alert>
      )}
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
