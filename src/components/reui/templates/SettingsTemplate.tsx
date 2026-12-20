import { Check, CircleAlert, X } from 'lucide-react';
import { Badge } from '@/components/reui/badge';
import { Frame, FramePanel } from '@/components/reui/frame';
import { Alert, AlertDescription, AlertTitle } from '@/components/reui/ui/alert';
import { Button } from '@/components/reui/ui/button';
import { Field, FieldContent, FieldDescription, FieldTitle } from '@/components/reui/ui/field';
import { Input } from '@/components/reui/ui/input';
import PageFrame from './PageFrame';

// 頁面範本：設定（設計系統 v2 的頁面類型之一，第一個套用的是「設計系統」）。
// 結構固定：頁首列只有頁面名稱；置中內容欄由上而下是大標題（24px／600）與幾個區段。
// 一個區段是一個標題加一張白底卡片，卡片裡一列一項設定：左邊是名稱（13px／500）與至多一句說明，右邊是值或控制項（輸入框高 32px）。
// 區段的動作（儲存、還原）在卡片底部靠左；存不了的原因用卡片內的 Alert 寫出來。一頁只有一種生效方式：按儲存才生效。
// 頁面只傳資料（下面的型別），不傳樣式、類別或任意的節點；外觀只在這裡與主題（theme-linear.css）決定。
// 尺寸讀主題變數（--content-*、--section-gap、--control-height、--radius-control），這個檔不寫死數值。
// 文字的規則：畫面上的名稱、說明與按鈕都要登記在 src/lib/ui-copy/terms.json。
// 元件來源：ReUI 的 Frame（卡片）與 Badge，shadcn/ui 的 Field（一列設定）、Input、Button、Alert。

/** 字級的七級。名稱照設計系統草案；類別是 Tailwind 的字級與字重，尺寸的值在主題變數（--text-*）。 */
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

export type SettingValue =
  /** 唯讀的值，例如「28px」。 */
  | { kind: 'text'; text: string }
  /** 唯讀的顏色：色塊加色碼。 */
  | { kind: 'color'; hex: string }
  /** 可以改的顏色：選色器加色碼輸入框，兩個改的是同一個值。 */
  | {
      kind: 'colorInput';
      /** 輸入框裡的字，使用者打到一半時可能還不是合法的色碼。 */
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
  /** 一項檢查的結果：通過或沒通過（圖示加文字，不只靠顏色），加上實際的值。 */
  | { kind: 'check'; pass: boolean; status: string; text: string }
  /** 字級的樣本：用那一級的字寫 sample，右邊是尺寸。 */
  | { kind: 'type'; level: TypeLevel; sample: string; text: string }
  /** 真的按鈕：主要、次要、文字、危險四種外觀。只給人看，按了沒有作用。 */
  | { kind: 'buttons'; labels: { primary: string; outline: string; ghost: string; destructive: string } }
  /** 真的按鈕：三種高度。 */
  | { kind: 'buttonSizes'; labels: { sm: string; default: string; lg: string } }
  /** 真的標籤（Badge）。dot 是狀態的圓點。 */
  | { kind: 'badges'; items: readonly { label: string; dot?: 'success' | 'warning' | 'destructive' }[] };

export interface SettingRow {
  id: string;
  label: string;
  /** 至多一句。 */
  description?: string;
  value: SettingValue;
}

export interface SettingAction {
  id: string;
  label: string;
  /** primary 是這一頁唯一的主要按鈕。 */
  variant: 'primary' | 'default';
  disabled?: boolean;
  onClick: () => void;
}

export interface SettingsSectionData {
  id: string;
  title: string;
  rows: readonly SettingRow[];
  /** 存不了的原因：標題一句，下面一行一項。 */
  error?: { title: string; lines: readonly string[] };
  /** 動作完成後的一句回饋，報讀器會讀出來。 */
  notice?: string;
  /** 卡片底部靠左的動作。 */
  actions?: readonly SettingAction[];
}

export interface SettingsTemplateProps {
  /** 頁面名稱，和側欄的名稱相同。同時是頁首列與內容欄的大標題。 */
  title: string;
  sections: readonly SettingsSectionData[];
}

const COLUMN = 'mx-auto w-full max-w-(--content-max-width) px-(--content-padding-x) pt-(--content-padding-top) pb-(--content-padding-bottom)';
const DOT = { success: 'bg-success', warning: 'bg-warning', destructive: 'bg-destructive' } as const;
const VALUE_TEXT = 'font-normal whitespace-nowrap text-muted-foreground tabular-nums';

/** 色塊：一個有邊線的小方塊。顏色是資料（主題的值或使用者選的值），用 SVG 的 fill 帶入，不寫行內樣式。 */
function Swatch({ hex }: { hex: string }) {
  return (
    <svg aria-hidden data-slot="swatch" viewBox="0 0 20 20" className="size-5 shrink-0 rounded-md border border-input">
      <rect width="20" height="20" fill={hex} />
    </svg>
  );
}

function Value({ value, errorId }: { value: SettingValue; errorId?: string }) {
  switch (value.kind) {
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
            className="w-10 shrink-0 cursor-pointer bg-card p-1"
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
            className="w-28 bg-card font-normal tabular-nums"
          />
        </span>
      );
    case 'check':
      return (
        <span className="flex items-center gap-3">
          <span className={VALUE_TEXT}>{value.text}</span>
          <Badge variant="outline" size="xl" radius="full" className={`border-input bg-card ${value.pass ? 'text-muted-foreground' : 'text-destructive'}`}>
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
    case 'buttons':
      return (
        <span data-slot="specimen" className="flex flex-wrap items-center justify-end gap-2">
          <Button type="button">{value.labels.primary}</Button>
          <Button type="button" variant="outline">
            {value.labels.outline}
          </Button>
          <Button type="button" variant="ghost">
            {value.labels.ghost}
          </Button>
          <Button type="button" variant="destructive">
            {value.labels.destructive}
          </Button>
        </span>
      );
    case 'buttonSizes':
      return (
        <span data-slot="specimen" className="flex flex-wrap items-center justify-end gap-2">
          <Button type="button" variant="outline" size="sm">
            {value.labels.sm}
          </Button>
          <Button type="button" variant="outline">
            {value.labels.default}
          </Button>
          <Button type="button" variant="outline" size="lg">
            {value.labels.lg}
          </Button>
        </span>
      );
    case 'badges':
      return (
        <span data-slot="specimen" className="flex flex-wrap items-center justify-end gap-2">
          {value.items.map((item) => (
            <Badge key={item.label} variant="outline" size="xl" radius="full" className="border-input bg-card text-muted-foreground">
              {item.dot && <span aria-hidden className={`size-2 shrink-0 rounded-full ${DOT[item.dot]}`} />}
              {item.label}
            </Badge>
          ))}
        </span>
      );
  }
}

function Row({ row, errorId }: { row: SettingRow; errorId?: string }) {
  return (
    <Field orientation="horizontal" data-slot="setting-row" className="min-h-12 items-center gap-6 px-4 py-2 not-first:border-t has-[>[data-slot=field-content]]:items-center">
      <FieldContent>
        <FieldTitle>{row.label}</FieldTitle>
        {row.description && <FieldDescription>{row.description}</FieldDescription>}
      </FieldContent>
      <Value value={row.value} errorId={errorId} />
    </Field>
  );
}

function Section({ section }: { section: SettingsSectionData }) {
  const headingId = `settings-${section.id}`;
  const errorId = section.error ? `${headingId}-error` : undefined;
  return (
    <section aria-labelledby={headingId} className="mt-(--section-gap)">
      <div className="mb-2 flex min-h-(--control-height) items-center">
        <h2 id={headingId} className="text-base font-semibold">
          {section.title}
        </h2>
      </div>
      <Frame dense className="[--frame-radius:var(--radius-control)]">
        <FramePanel className="p-0 shadow-none">
          {section.rows.map((row) => (
            <Row key={row.id} row={row} errorId={errorId} />
          ))}
          {section.error && (
            <div className="border-t p-4">
              <Alert id={errorId} variant="destructive">
                <CircleAlert aria-hidden />
                <AlertTitle>{section.error.title}</AlertTitle>
                <AlertDescription>
                  {section.error.lines.map((line) => (
                    <p key={line} className="mb-0!">
                      {line}
                    </p>
                  ))}
                </AlertDescription>
              </Alert>
            </div>
          )}
          {section.actions && (
            <div className="flex items-center gap-2 border-t px-4 py-3">
              {section.actions.map((action) => (
                <Button key={action.id} type="button" variant={action.variant === 'primary' ? 'default' : 'outline'} disabled={action.disabled} onClick={action.onClick}>
                  {action.label}
                </Button>
              ))}
              {/* 回饋的容器一直在，內容出現時報讀器才會讀 */}
              <span role="status" className="font-normal text-muted-foreground">
                {section.notice}
              </span>
            </div>
          )}
        </FramePanel>
      </Frame>
    </section>
  );
}

export default function SettingsTemplate({ title, sections }: SettingsTemplateProps) {
  return (
    <PageFrame title={title}>
      <div className={COLUMN}>
        <h1 className="text-2xl font-semibold">{title}</h1>
        {sections.map((section) => (
          <Section key={section.id} section={section} />
        ))}
      </div>
    </PageFrame>
  );
}
