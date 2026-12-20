import Link from 'next/link';
import { Building2, ChevronRight, Package, type LucideIcon } from 'lucide-react';
import { Badge } from '@/components/reui/badge';
import { Frame, FramePanel } from '@/components/reui/frame';
import { Button } from '@/components/reui/ui/button';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/reui/ui/empty';
import { Item, ItemContent, ItemGroup, ItemMedia, ItemTitle } from '@/components/reui/ui/item';
import PageFrame from './PageFrame';

// 頁面範本：總覽（設計系統 v2 的頁面類型之一，第一個套用的是資產總覽）。
// 結構固定：頁首列只有頁面名稱；置中內容欄最寬 960px，由上而下是大標題、一行說明、統計區（至多四格，只放件數）、幾個區段。
// 區段的列和列表相同，高 44px，每段至多五列，超過用區段標題右側的連結到模組列表。
// 這一種頁面沒有篩選、顯示選項、檢視分頁與建立動作，所以範本不提供這些位置。
// 頁面只傳資料（下面的型別），不傳樣式、類別或任意的節點；外觀只在這裡與主題（theme-linear.css）決定。
// 元件來源：ReUI 的 Frame（統計區）與 Badge（狀態標籤），shadcn/ui 的 Item（列）、Button（連結）、Empty（空狀態）。

export type OverviewTone = 'danger' | 'warning' | 'success' | 'neutral';
export type OverviewIcon = 'property' | 'movable';

export interface OverviewStat {
  label: string;
  /** 件數。這一格只放數量，不放金額、估值與比率。 */
  value: number;
  unit: string;
}

export interface OverviewRowData {
  id: string;
  icon: OverviewIcon;
  title: string;
  /** 有連結的列整列可點；沒有的只顯示。 */
  href?: string | null;
  /** 狀態標籤：圓點加文字，不單靠顏色。 */
  badge?: { tone: OverviewTone; label: string };
  /** 次要欄位，例如原因、目前的流動。 */
  meta?: string;
  /** 最右邊的短欄位，例如件數。 */
  trailing?: string;
}

export interface OverviewSectionData {
  id: string;
  title: string;
  /** 標題旁的件數。不傳就不顯示。 */
  count?: number;
  /** 標題右側的去處連結，例如「在不動產查看」。 */
  link?: { label: string; href: string };
  rows: readonly OverviewRowData[];
  /** 沒有列的時候寫的一句話。 */
  emptyText: string;
  /** 區段內容之後的註記：使用者必須知道的事實，一行一則。 */
  notes?: readonly string[];
}

export interface OverviewTemplateProps {
  /** 頁面名稱，和側欄的名稱相同。同時是頁首列與內容欄的大標題。 */
  title: string;
  description: string;
  /** 統計區，至多四格。 */
  stats: readonly [OverviewStat?, OverviewStat?, OverviewStat?, OverviewStat?];
  /** 統計區之後的註記：件數怎麼算、判斷的範圍等使用者必須知道的事實，一行一則。 */
  notes?: readonly string[];
  sections: readonly OverviewSectionData[];
  /** 整頁沒有資料時的空狀態；有傳就只顯示它，不顯示統計區與區段。 */
  empty?: { title: string; description: string };
}

/** 每段至多列出的列數。 */
export const OVERVIEW_SECTION_ROW_LIMIT = 5;

const ICON: Record<OverviewIcon, LucideIcon> = { property: Building2, movable: Package };
const DOT: Record<OverviewTone, string> = { danger: 'bg-destructive', warning: 'bg-warning', success: 'bg-success', neutral: 'bg-tertiary-foreground' };
const STAT_COLUMNS = ['', 'grid-cols-1', 'grid-cols-2', 'grid-cols-3', 'grid-cols-4'] as const;

function Row({ row }: { row: OverviewRowData }) {
  const Icon = ICON[row.icon];
  const body = (
    <>
      <ItemMedia variant="icon">
        <Icon aria-hidden className="text-muted-foreground" />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="block w-full truncate">{row.title}</ItemTitle>
      </ItemContent>
      {row.badge && (
        <Badge variant="outline" size="xl" radius="full" className="border-input bg-card text-muted-foreground">
          <span aria-hidden className={`size-2 shrink-0 rounded-full ${DOT[row.badge.tone]}`} />
          {row.badge.label}
        </Badge>
      )}
      {row.meta && <span className="max-w-1/2 shrink truncate font-normal text-muted-foreground">{row.meta}</span>}
      {row.trailing && <span className="shrink-0 font-normal text-tertiary-foreground">{row.trailing}</span>}
      {/* 沒有連結的列留同樣的寬度，同一段裡最右邊的欄位才對得齊 */}
      {row.href ? <ChevronRight aria-hidden className="size-4 shrink-0 text-tertiary-foreground" /> : <span aria-hidden className="size-4 shrink-0" />}
    </>
  );
  return (
    <div role="listitem">
      {row.href ? (
        <Item asChild className="rounded-none border-t-border">
          <Link href={row.href}>{body}</Link>
        </Item>
      ) : (
        <Item className="rounded-none border-t-border">{body}</Item>
      )}
    </div>
  );
}

function Section({ section }: { section: OverviewSectionData }) {
  const headingId = `overview-${section.id}`;
  const rows = section.rows.slice(0, OVERVIEW_SECTION_ROW_LIMIT);
  const hidden = section.rows.length - rows.length;
  return (
    <section aria-labelledby={headingId} className="mt-8">
      <div className="mb-2 flex min-h-7 items-center gap-2">
        <h2 id={headingId} className="text-base font-semibold">
          {section.title}
        </h2>
        {section.count !== undefined && <span className="font-normal text-tertiary-foreground">{section.count}</span>}
        {section.link && (
          <Button asChild variant="ghost" className="ml-auto">
            <Link href={section.link.href}>
              {section.link.label}
              <ChevronRight aria-hidden />
            </Link>
          </Button>
        )}
      </div>
      {rows.length === 0 ? (
        <p className="border-t py-3 font-normal text-muted-foreground">{section.emptyText}</p>
      ) : (
        <ItemGroup>
          {rows.map((row) => (
            <Row key={row.id} row={row} />
          ))}
        </ItemGroup>
      )}
      {hidden > 0 && <p className="border-t py-3 font-normal text-muted-foreground">{`只列出前 ${OVERVIEW_SECTION_ROW_LIMIT} 件，另有 ${hidden} 件。`}</p>}
      {section.notes?.map((note) => (
        <p key={note} className="mt-2 font-normal text-muted-foreground">
          {note}
        </p>
      ))}
    </section>
  );
}

export default function OverviewTemplate({ title, description, stats, notes, sections, empty }: OverviewTemplateProps) {
  const cells = stats.filter((stat): stat is OverviewStat => stat !== undefined);
  return (
    <PageFrame title={title}>
      <div className="mx-auto w-full max-w-240 px-8 pt-12 pb-8">
        <h1 className="text-2xl font-semibold">{title}</h1>
        <p className="mt-1 font-normal text-muted-foreground">{description}</p>
        {empty ? (
          <Empty className="mt-8">
            <EmptyHeader>
              <EmptyTitle>{empty.title}</EmptyTitle>
              <EmptyDescription>{empty.description}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <>
            {cells.length > 0 && (
              <Frame dense className="mt-6">
                <FramePanel className={`grid p-0 shadow-none ${STAT_COLUMNS[cells.length]}`}>
                  {cells.map((stat) => (
                    <div key={stat.label} data-slot="overview-stat" className="min-w-0 px-4 py-3.5 not-first:border-l">
                      <div className="truncate text-xs text-muted-foreground">{stat.label}</div>
                      <div className="mt-0.5 flex items-baseline gap-1">
                        <span className="text-2xl font-semibold">{stat.value}</span>
                        <span className="font-normal text-muted-foreground">{stat.unit}</span>
                      </div>
                    </div>
                  ))}
                </FramePanel>
              </Frame>
            )}
            {notes && notes.length > 0 && (
              <div className="mt-3 flex flex-col gap-1 font-normal text-muted-foreground">
                {notes.map((note) => (
                  <p key={note}>{note}</p>
                ))}
              </div>
            )}
            {sections.map((section) => (
              <Section key={section.id} section={section} />
            ))}
          </>
        )}
      </div>
    </PageFrame>
  );
}
