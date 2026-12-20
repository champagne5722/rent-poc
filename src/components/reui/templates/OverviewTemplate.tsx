import Link from 'next/link';
import { Building2, ChevronRight, Package, type LucideIcon } from 'lucide-react';
import { Badge } from '@/components/reui/badge';
import { Frame, FramePanel } from '@/components/reui/frame';
import { Button } from '@/components/reui/ui/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/reui/ui/empty';
import { Item, ItemContent, ItemGroup, ItemMedia, ItemTitle } from '@/components/reui/ui/item';
import { overviewFactText, type OverviewFact } from './overview-fact';
import PageFrame from './PageFrame';

// 頁面範本：總覽（設計系統 v2 的頁面類型之一，第一個套用的是資產總覽）。
// 結構固定：頁首列只有頁面名稱；置中內容欄由上而下是大標題、統計區（至多四格，只放數量）、幾個區段。
// 每一段回答使用者的一個問題；沒有列、也沒有寫 emptyText 的區段整段不出現。
// 區段的列和列表相同，高 44px。列有兩種：一件資產的列（圖示、名稱、次要欄位、事實），與「標籤加數字」的列（左邊是名稱，右邊是件數）。
// 區段標題右側得放一個連結，到完整的列表。
// 這一種頁面沒有篩選、顯示選項、檢視分頁與建立動作，所以範本不提供這些位置。
// 頁面只傳資料（下面的型別），不傳樣式、類別或任意的節點；外觀只在這裡與主題（theme-linear.css）決定。
// 尺寸讀主題變數（--content-*、--section-gap、--control-height、--stat-padding-*），這個檔不寫死數值。
// 文字的規則：畫面上的標題與標籤都要登記在 src/lib/ui-copy/terms.json；data-copy="data" 標出使用者自己的資料（地址、名稱），那些字不比對。
// 元件來源：ReUI 的 Frame（統計區）與 Badge（事實標籤），shadcn/ui 的 Item（列）、Button（連結）、Empty（空狀態）。

export type OverviewIcon = 'property' | 'movable';
export type { OverviewFact };

export interface OverviewStat {
  label: string;
  /** 數量。這一格只放數量，不放金額、估值與比率。 */
  value: number;
  unit: string;
  /** 有對應的列表時，整格連過去。 */
  href?: string;
}

/** 一件資產的列。 */
export interface OverviewItemRow {
  id: string;
  kind?: undefined;
  icon: OverviewIcon;
  /** 使用者自己的資料：地址或名稱。 */
  title: string;
  /** 這一列的名稱不是使用者的資料，是畫面的用詞（例如「使用中」），要和其他標籤一樣登記。 */
  titleIsTerm?: boolean;
  /** 有連結的列整列可點；沒有的只顯示。 */
  href?: string | null;
  /** 要使用者注意的事：帶數字的事實，文字由 overviewFactText 產生。不收字串。 */
  fact?: OverviewFact;
  /** 次要欄位，由左到右，例如資產的類別、契約名稱、輪到誰簽、到期日。排在事實標籤的左邊。 */
  details?: readonly string[];
  /** 最右邊的短欄位，例如剩幾天、報修幾天。 */
  trailing?: string;
}

/** 「標籤加數字」的列：一種狀態或一個類別有幾件。只放件數，不放金額、估值與比率。 */
export interface OverviewCountRow {
  id: string;
  kind: 'count';
  /** 名稱：畫面的用詞（例如「出租中」），要登記。 */
  label: string;
  /** 名稱是使用者自己的資料（例如組織自己取的類別名稱），不比對用詞登記表。 */
  labelIsData?: boolean;
  value: number;
  /** 量詞，例如間、件、項、份。 */
  unit: string;
  fact?: undefined;
}

export type OverviewRowData = OverviewItemRow | OverviewCountRow;

export interface OverviewSectionData {
  id: string;
  title: string;
  /** 標題旁的數量。不傳就不顯示。 */
  count?: number;
  /** 標題右側的去處連結，例如「查看全部」。 */
  link?: { label: string; href: string };
  rows: readonly OverviewRowData[];
  /** 沒有列的時候寫的一句話。不傳時，沒有列的區段整段不出現。 */
  emptyText?: string;
}

export interface OverviewTemplateProps {
  /** 頁面名稱，和側欄的名稱相同。同時是頁首列與內容欄的大標題。 */
  title: string;
  /** 統計區，至多四格。 */
  stats: readonly [OverviewStat?, OverviewStat?, OverviewStat?, OverviewStat?];
  sections: readonly OverviewSectionData[];
  /** 整頁沒有資料時的空狀態；有傳就只顯示它，不顯示統計區與區段。 */
  empty?: { title: string; description: string; action?: { label: string; href: string } };
}

const ICON: Record<OverviewIcon, LucideIcon> = { property: Building2, movable: Package };
const STAT_COLUMNS = ['', 'grid-cols-1', 'grid-cols-2', 'grid-cols-3', 'grid-cols-4'] as const;
const COLUMN = 'mx-auto w-full max-w-(--content-max-width) px-(--content-padding-x) pt-(--content-padding-top) pb-(--content-padding-bottom)';

/** 區段標題的 id，也是統計格連到區段時的錨點。 */
export const overviewSectionAnchor = (sectionId: string) => `overview-${sectionId}`;

function CountRow({ row }: { row: OverviewCountRow }) {
  return (
    <div role="listitem">
      <Item className="rounded-none border-t-border">
        <ItemContent className="min-w-0">
          <ItemTitle data-copy={row.labelIsData ? 'data' : undefined} className={row.labelIsData ? 'block w-full truncate font-normal' : 'font-normal whitespace-nowrap'}>
            {row.label}
          </ItemTitle>
        </ItemContent>
        <span className="shrink-0 font-normal whitespace-nowrap text-muted-foreground">{`${row.value} ${row.unit}`}</span>
      </Item>
    </div>
  );
}

function Row({ row }: { row: OverviewItemRow }) {
  const Icon = ICON[row.icon];
  const body = (
    <>
      <ItemMedia variant="icon">
        <Icon aria-hidden className="text-muted-foreground" />
      </ItemMedia>
      {/* 只有名稱會被截短；事實與次要欄位不縮，看得到完整的字 */}
      <ItemContent className="min-w-0">
        <ItemTitle data-copy={row.titleIsTerm ? undefined : 'data'} className={row.titleIsTerm ? 'whitespace-nowrap' : 'block w-full truncate'}>
          {row.title}
        </ItemTitle>
      </ItemContent>
      {row.details?.map((detail) => (
        <span key={detail} className="shrink-0 font-normal whitespace-nowrap text-muted-foreground">
          {detail}
        </span>
      ))}
      {row.fact && (
        <Badge variant="outline" size="xl" radius="full" className="shrink-0 border-input bg-card text-muted-foreground">
          <span aria-hidden className={`size-2 shrink-0 rounded-full ${row.fact.urgent ? 'bg-destructive' : 'bg-warning'}`} />
          {overviewFactText(row.fact)}
        </Badge>
      )}
      {row.trailing && <span className="shrink-0 font-normal whitespace-nowrap text-tertiary-foreground">{row.trailing}</span>}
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
  const headingId = overviewSectionAnchor(section.id);
  const rows = section.rows;
  if (rows.length === 0 && !section.emptyText) return null;
  return (
    <section aria-labelledby={headingId} className="mt-(--section-gap)">
      <div className="mb-2 flex min-h-(--control-height) items-center gap-2">
        <h2 id={headingId} className="scroll-mt-(--section-gap) text-base font-semibold">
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
          {rows.map((row) => (row.kind === 'count' ? <CountRow key={row.id} row={row} /> : <Row key={row.id} row={row} />))}
        </ItemGroup>
      )}
    </section>
  );
}

function Stat({ stat }: { stat: OverviewStat }) {
  const body = (
    <>
      <div className="truncate text-xs text-muted-foreground">{stat.label}</div>
      <div className="mt-0.5 flex items-baseline gap-1">
        <span className="text-2xl font-semibold text-foreground">{stat.value}</span>
        <span className="font-normal text-muted-foreground">{stat.unit}</span>
      </div>
    </>
  );
  const cell = 'block min-w-0 px-(--stat-padding-x) py-(--stat-padding-y) not-first:border-l';
  return stat.href ? (
    <Link
      href={stat.href}
      data-slot="overview-stat"
      className={`${cell} outline-none transition-colors duration-100 hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset`}
    >
      {body}
    </Link>
  ) : (
    <div data-slot="overview-stat" className={cell}>
      {body}
    </div>
  );
}

export default function OverviewTemplate({ title, stats, sections, empty }: OverviewTemplateProps) {
  const cells = stats.filter((stat): stat is OverviewStat => stat !== undefined);
  return (
    <PageFrame title={title}>
      <div className={COLUMN}>
        <h1 className="text-2xl font-semibold">{title}</h1>
        {empty ? (
          <Empty className="mt-(--section-gap)">
            <EmptyHeader>
              <EmptyTitle>{empty.title}</EmptyTitle>
              <EmptyDescription>{empty.description}</EmptyDescription>
            </EmptyHeader>
            {empty.action && (
              <EmptyContent>
                <Button asChild variant="outline">
                  <Link href={empty.action.href}>{empty.action.label}</Link>
                </Button>
              </EmptyContent>
            )}
          </Empty>
        ) : (
          <>
            {cells.length > 0 && (
              <Frame dense className="mt-6">
                <FramePanel className={`grid p-0 shadow-none ${STAT_COLUMNS[cells.length]}`}>
                  {cells.map((stat) => (
                    <Stat key={stat.label} stat={stat} />
                  ))}
                </FramePanel>
              </Frame>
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
