import Link from 'next/link';
import { Check, CircleAlert, X } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/reui/ui/alert';
import { Badge } from '@/components/reui/ui/badge';
import { Button } from '@/components/reui/ui/button';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/reui/ui/card';
import { Empty, EmptyDescription, EmptyHeader } from '@/components/reui/ui/empty';
import { Field, FieldContent, FieldDescription, FieldTitle } from '@/components/reui/ui/field';
import { Input } from '@/components/reui/ui/input';
import { SpecimenPreview, SpecimenRows, specimenItems } from '@/components/reui/showcase/specimens';
import TokenDemo, { type TokenDemoId } from '@/components/reui/showcase/token-demos';
import { StatusBadge } from '@/components/reui/patterns/ListRow';
import type { SpecimenPart } from '@/components/reui/showcase/specimen-ids';
import PageFrame, { type Breadcrumb } from './PageFrame';
import type { DsTheme } from './theme';

// 版型：單欄（#1132、#1128 第三節）。用在總覽與設定；目前有設定變體（data-variant="settings"）與設計系統展示站用的展示變體（showcase），總覽變體由重做資產總覽的票加。
// 區域固定：頁首列（頁面名稱、至多一個主要動作在右端，#1128 D10）、置中內容欄（最寬 --content-max-width）。沒有右欄。
// 內容欄由上而下是幾個區段：一個 h2 標題（右端至多一個次要動作）、一張白底面板，面板裡一列一項設定。
// 可填元素只在設定變體出現（G8）；主要動作只在頁首（G14），區段的動作一律是次要按鈕。
// 存不了的原因寫在區段面板底部的 Alert，輸入框用 aria-describedby 指到它；動作完成的回饋寫在 role="status"。
// 頁面只傳資料（下面的型別），不傳樣式、類別或任意的節點；外觀只在這裡與主題檔決定，尺寸讀主題檔的代號。
// 展示變體（data-variant="showcase"，#1132）：設計系統展示站用。區段可以是一段元件範例（specimen），右邊是真的元件，
// 可填元素只在範例裡（data-slot="specimen"）。
// 沒有權限看這一頁時傳 notice，只顯示原因。
// 元件來源：shadcn/ui 的 Field、Input、Button、Badge、Alert、Empty。

/** 字級的七級裡，設定頁的字級樣本用到的名稱。類別是 Tailwind 的字級與字重，尺寸的值在主題檔（--text-*）。 */
export type TypeLevel = 'title-1' | 'title-2' | 'heading' | 'body-lg' | 'ui' | 'ui-regular' | 'caption';

const TYPE_CLASS: Record<TypeLevel, string> = {
  'title-1': 'text-2xl font-semibold',
  'title-2': 'text-xl font-semibold',
  heading: 'text-base font-semibold',
  'body-lg': 'text-base font-normal',
  ui: 'text-sm font-medium',
  'ui-regular': 'text-sm font-normal',
  caption: 'text-xs font-medium',
};

export type SingleValue =
  /** 唯讀的值，例如「28px」。 */
  | { kind: 'text'; text: string }
  /** 唯讀的顏色：色塊加色碼，不只靠顏色。 */
  | { kind: 'color'; hex: string }
  /** 可以改的顏色：選色器加色碼輸入框，兩個改的是同一個值。只在設定變體使用。 */
  | {
      kind: 'colorInput';
      /** 輸入框裡的字，打到一半時可能還不是合法的色碼。 */
      value: string;
      /** 選色器顯示的顏色：必須是 #rrggbb。value 還不合法時傳上一個合法的值。 */
      swatch: string;
      invalid: boolean;
      /** 輸入框給報讀器的名稱。 */
      inputLabel: string;
      /** 選色器給報讀器的名稱。 */
      pickerLabel: string;
      onChange: (value: string) => void;
    }
  /** 一項檢查的結果：通過或沒通過（圖示加文字），加上實際的值。 */
  | { kind: 'check'; pass: boolean; status: string; text: string }
  /** 字級的樣本：用那一級的字寫 sample，右邊是尺寸。 */
  | { kind: 'type'; level: TypeLevel; sample: string; text: string }
  /** 連到另一頁。 */
  | { kind: 'link'; href: string; text: string }
  /** 間距、高度或圓角：畫出實際的樣子，旁邊寫數值。px 來自主題檔的值。 */
  | { kind: 'measure'; shape: 'width' | 'height' | 'radius'; px: number; text: string }
  /** 業務狀態：真的狀態標籤，旁邊寫它對到哪一種狀態色。名稱與色調來自狀態呈現表。 */
  | { kind: 'status'; label: string; tone: 'neutral' | 'progress' | 'success' | 'warning' | 'error'; maps: string }
  /** 色票加對比：色塊、色碼、對底色的對比值與通過與否。 */
  | { kind: 'contrast'; hex: string; text: string; pass: boolean; status: string };

/** 卡片區段的一張卡片：上半是元件的真實範例（不能操作），下半是名稱與一句說明，整張卡片連到 href。 */
export interface SingleGalleryItem {
  id: string;
  title: string;
  description: string;
  href: string;
  /** 範例的元件代號。沒有時卡片只有文字。 */
  specimen?: string;
  /** 沒有範例時，預覽區改放的一句使用說明。 */
  usage?: string;
}

export interface SingleRow {
  id: string;
  label: string;
  /** 至多一句。 */
  description?: string;
  /** 沒有值時整列只有名稱與說明，例如一條規則。 */
  value?: SingleValue;
}

/** 按鈕型的動作：頁首的主要動作，或區段的次要動作。 */
export interface SingleAction {
  label: string;
  disabled?: boolean;
  onClick: () => void;
}

export interface SingleSection {
  id: string;
  title: string;
  /** 區段標題右端的次要動作，至多一個。 */
  action?: SingleAction;
  rows: readonly SingleRow[];
  /** 展示變體：這一段是元件的範例（範例、變體、尺寸或狀態），一項一列，右邊是真的元件。有它時不看 rows。 */
  specimen?: { id: string; part: SpecimenPart };
  /** 這一段由哪些自動檢查守住：text 是畫面上的白話，detail（檔案位置與檢查代號）只放在滑過提示。 */
  /** 代號頁：這一段是一組語意代號的實際外觀示範。有它時 rows 顯示在示範下面。 */
  demo?: TokenDemoId;
  /** 區段開頭的一句白話說明。 */
  note?: string;
  /** 展示變體：一格一張卡片。有它時不看 rows。 */
  gallery?: readonly SingleGalleryItem[];
  /** 存不了的原因：標題一句，下面一行一項。 */
  error?: { title: string; lines: readonly string[] };
  /** 動作完成後的一句回饋。傳了（含空字串）就保留 role="status" 的容器，報讀器才讀得到後來出現的內容。 */
  notice?: string;
}

export interface SingleTemplateProps {
  /** 頁面名稱，和側欄的名稱相同。 */
  title: string;
  /** 上一層。有它時頁首是麵包屑「上一層 › 頁面名稱」；trail 是中間的層。 */
  crumb?: Omit<Breadcrumb, 'current'>;
  /** settings：設定頁，內容欄可以有可填欄位（G8）。showcase：設計系統展示站，可填元素只在元件範例裡。 */
  variant: 'settings' | 'showcase';
  /** 頁首右端的主要動作，至多一個。 */
  action?: SingleAction;
  sections: readonly SingleSection[];
  /** 目前身分看不到這一頁：只顯示原因。 */
  notice?: string;
  /** 設計系統展示站的尺寸主題（#1132 試做）。reui：區段是 ReUI 的卡片，尺寸用 ReUI 預設。沒傳時外觀不變，頁首也沒有切換開關。 */
  theme?: DsTheme;
}

const COLUMN = 'mx-auto flex w-full max-w-(--content-max-width) flex-col gap-(--section-gap) px-(--content-padding-x) pt-(--content-padding-top) pb-(--content-padding-bottom)';
const VALUE_TEXT = 'font-normal whitespace-nowrap text-muted-foreground tabular-nums';

/** 色塊：有邊線的小方塊。顏色是資料（主題的值或使用者選的值），用 SVG 的 fill 帶入，不寫行內樣式。 */
function Swatch({ hex }: { hex: string }) {
  return (
    <svg aria-hidden data-slot="swatch" viewBox="0 0 20 20" className="size-5 shrink-0 overflow-hidden rounded-md border border-input">
      <rect width="20" height="20" fill={hex} />
    </svg>
  );
}

/** 間距是一條橫條、高度是一條直條、圓角是一個有圓角的方塊；尺寸照實際的 px 畫。 */
function MeasureShape({ shape, px }: { shape: 'width' | 'height' | 'radius'; px: number }) {
  if (shape === 'radius') {
    return (
      <svg aria-hidden viewBox="0 0 48 48" width={48} height={48} className="shrink-0 text-primary">
        <rect x={1} y={1} width={46} height={46} rx={px} fill="var(--brand-subtle)" stroke="currentColor" />
      </svg>
    );
  }
  const [w, h] = shape === 'width' ? [px, 8] : [8, px];
  return (
    <svg aria-hidden viewBox={`0 0 ${w} ${h}`} width={w} height={h} className="shrink-0 text-primary">
      <rect width={w} height={h} fill="currentColor" />
    </svg>
  );
}

function Gallery({ items, theme }: { items: readonly SingleGalleryItem[]; theme?: DsTheme }) {
  if (theme === 'reui') {
    return (
      <ul className="grid grid-cols-3 gap-4">
        {items.map((item) => (
          <li key={item.id} className="flex">
            <Card data-slot="gallery-card" className="relative w-full gap-0 py-0 hover:ring-(--brand-border)">
              {item.specimen && <SpecimenPreview id={item.specimen} usage={item.usage} />}
              <CardHeader className="py-4">
                <CardTitle>
                  {/* 連結蓋滿整張卡片：點卡片任何地方都進元件頁 */}
                  <Link href={item.href} className="after:absolute after:inset-0 focus-visible:outline-none after:focus-visible:rounded-xl after:focus-visible:ring-3 after:focus-visible:ring-ring/50">
                    {item.title}
                  </Link>
                </CardTitle>
                <CardDescription>{item.description}</CardDescription>
              </CardHeader>
            </Card>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <ul className="grid grid-cols-3 gap-4">
      {items.map((item) => (
        <li key={item.id} data-slot="gallery-card" className="relative flex flex-col overflow-hidden rounded-(--radius-surface) border bg-card hover:border-(--brand-border)">
          {item.specimen && <SpecimenPreview id={item.specimen} usage={item.usage} />}
          <div className="flex flex-col gap-1 p-4">
            {/* 連結蓋滿整張卡片：點卡片任何地方都進元件頁 */}
            <Link href={item.href} className="font-medium after:absolute after:inset-0 focus-visible:outline-none after:focus-visible:rounded-(--radius-surface) after:focus-visible:ring-3 after:focus-visible:ring-ring/50">
              {item.title}
            </Link>
            <p className="text-muted-foreground">{item.description}</p>
          </div>
        </li>
      ))}
    </ul>
  );
}

function Value({ value, errorId }: { value: SingleValue; errorId?: string }) {
  switch (value.kind) {
    case 'measure':
      return (
        <span data-slot="measure" className="flex items-center gap-3">
          <MeasureShape shape={value.shape} px={value.px} />
          <span className={VALUE_TEXT}>{value.text}</span>
        </span>
      );
    case 'link':
      return (
        <Link href={value.href} data-slot="setting-link" className="shrink-0 font-medium whitespace-nowrap text-primary underline-offset-4 hover:underline">
          {value.text}
        </Link>
      );
    case 'text':
      return <span className={VALUE_TEXT}>{value.text}</span>;
    case 'color':
      return (
        <span className="flex items-center gap-2">
          <Swatch hex={value.hex} />
          <span className={VALUE_TEXT}>{value.hex}</span>
        </span>
      );
    case 'colorInput':
      return (
        <span data-slot="setting-control" className="flex items-center gap-2">
          <Input
            type="color"
            aria-label={value.pickerLabel}
            value={value.swatch}
            onChange={(event) => value.onChange(event.target.value)}
            className="h-(--control-height) w-10 shrink-0 cursor-pointer bg-card p-1"
          />
          <Input
            type="text"
            aria-label={value.inputLabel}
            aria-invalid={value.invalid || undefined}
            aria-describedby={value.invalid ? errorId : undefined}
            value={value.value}
            onChange={(event) => value.onChange(event.target.value)}
            spellCheck={false}
            autoComplete="off"
            maxLength={7}
            className="h-(--control-height) w-28 bg-card font-normal tabular-nums"
          />
        </span>
      );
    case 'check':
      return (
        <span className="flex items-center gap-3">
          <span className={VALUE_TEXT}>{value.text}</span>
          <Badge variant="outline" className={value.pass ? 'text-muted-foreground' : 'text-destructive'}>
            {value.pass ? <Check aria-hidden className="text-success" /> : <X aria-hidden />}
            {value.status}
          </Badge>
        </span>
      );
    case 'status':
      return (
        <span data-slot="status-value" className="flex items-center gap-3">
          <StatusBadge status={{ label: value.label, tone: value.tone }} />
          <span className={VALUE_TEXT}>{value.maps}</span>
        </span>
      );
    case 'contrast':
      return (
        <span className="flex items-center gap-3">
          <Swatch hex={value.hex} />
          <span className={VALUE_TEXT}>{value.hex}</span>
          <span className={VALUE_TEXT}>{value.text}</span>
          <Badge variant="outline" className={value.pass ? 'text-muted-foreground' : 'text-destructive'}>
            {value.pass ? <Check aria-hidden className="text-success" /> : <X aria-hidden />}
            {value.status}
          </Badge>
        </span>
      );
    case 'type':
      return (
        <span className="flex min-w-0 items-baseline gap-4">
          <span className={`truncate text-foreground ${TYPE_CLASS[value.level]}`}>{value.sample}</span>
          <span className={VALUE_TEXT}>{value.text}</span>
        </span>
      );
  }
}

/** 區段的內容：元件範例或一列一項設定，加上存不了的原因。linear 放在白底面板裡，reui 放在卡片的內容區。 */
function SectionBody({ section, errorId, theme }: { section: SingleSection; errorId?: string; theme?: DsTheme }) {
  return (
    <>
      {section.note && (
        <p data-type="hint" className={theme === 'reui' ? 'px-4 py-3' : 'px-4 pt-3 pb-1'}>
          {section.note}
        </p>
      )}
      {section.demo && <TokenDemo id={section.demo} />}
      {section.specimen ? (
        <SpecimenRows id={section.specimen.id} part={section.specimen.part} />
      ) : (
        section.rows.map((row) => (
          <Field key={row.id} orientation="horizontal" data-slot="setting-row" className="min-h-12 items-center gap-6 px-4 py-2 not-first:border-t">
            <FieldContent className={theme === 'reui' ? 'self-center' : undefined}>
              <FieldTitle>{row.label}</FieldTitle>
              {row.description && <FieldDescription>{row.description}</FieldDescription>}
            </FieldContent>
            {row.value && (theme === 'reui' ? <span className="self-center"><Value value={row.value} errorId={errorId} /></span> : <Value value={row.value} errorId={errorId} />)}
          </Field>
        ))
      )}
      {section.error && (
        <div className="border-t p-4">
          <Alert id={errorId} variant="destructive">
            <CircleAlert aria-hidden />
            <AlertTitle>{section.error.title}</AlertTitle>
            {section.error.lines.length > 0 && (
              <AlertDescription>
                {section.error.lines.map((line) => (
                  <p key={line}>{line}</p>
                ))}
              </AlertDescription>
            )}
          </Alert>
        </div>
      )}
    </>
  );
}

function Section({ section, theme }: { section: SingleSection; theme?: DsTheme }) {
  // 元件頁的範例段沒有內容（還沒寫、或元件沒有這種選項）時整段不顯示，不寫「還沒做」這類內部說明
  if (section.specimen && specimenItems(section.specimen.id, section.specimen.part).kind !== 'items') return null;
  const headingId = `single-${section.id}`;
  const errorId = section.error ? `${headingId}-error` : undefined;
  const actionNode = section.action && (
    <Button type="button" variant="outline" className="ml-auto" disabled={section.action.disabled} onClick={section.action.onClick}>
      {section.action.label}
    </Button>
  );
  const notice = section.notice !== undefined && (
    <p role="status" className={theme === 'reui' && !section.notice ? 'sr-only' : 'mt-2 min-h-5 text-muted-foreground'}>
      {section.notice}
    </p>
  );
  // ReUI 預設：一個區段一張卡片，標題列有分隔線，內容在卡片的內容區（#1132）。圖庫的卡片是每個元件一張，標題留在卡片外
  if (theme === 'reui' && !section.gallery) {
    return (
      <section aria-labelledby={headingId} data-slot="single-section">
        <Card className="gap-0 py-0">
          <CardHeader className="border-b py-4">
            <CardTitle>
              <h2 id={headingId}>{section.title}</h2>
            </CardTitle>
            {actionNode && <CardAction>{actionNode}</CardAction>}
          </CardHeader>
          <CardContent className="px-0">
            <SectionBody section={section} errorId={errorId} theme={theme} />
          </CardContent>
        </Card>
        {notice}
      </section>
    );
  }
  return (
    <section aria-labelledby={headingId} data-slot="single-section">
      <div className="mb-2 flex min-h-(--control-height) items-center gap-2">
        <h2 id={headingId} data-type={theme === 'reui' ? 'title' : undefined} className={theme === 'reui' ? undefined : 'text-base font-semibold'}>
          {section.title}
        </h2>
        {actionNode}
      </div>
      {section.gallery ? (
        <Gallery items={section.gallery} theme={theme} />
      ) : (
        <div className="overflow-hidden rounded-(--radius-surface) border bg-card">
          <SectionBody section={section} errorId={errorId} theme={theme} />
        </div>
      )}
      {notice}
    </section>
  );
}

export default function SingleTemplate({ title, crumb, variant, action, sections, notice, theme }: SingleTemplateProps) {
  const actionNode =
    action && !notice ? (
      <Button type="button" size={theme === 'reui' ? 'lg' : undefined} disabled={action.disabled} onClick={action.onClick}>
        {action.label}
      </Button>
    ) : null;
  return (
    <PageFrame template="single" variant={variant} title={title} breadcrumb={crumb} action={actionNode} theme={theme}>
      {notice ? (
        <Empty>
          <EmptyHeader>
            {crumb && <h1 className="sr-only">{title}</h1>}
            <EmptyDescription>{notice}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className={COLUMN}>
          {/* 頁首是麵包屑時沒有 h1：頁面標題給報讀器 */}
          {crumb && <h1 className="sr-only">{title}</h1>}
          {sections.map((section) => (
            <Section key={section.id} section={section} theme={theme} />
          ))}
        </div>
      )}
    </PageFrame>
  );
}
