// 各畫面共用的小件：網址、外框、能做的一件事（按鈕與「其他」選單）、原型的快轉與最下面的橫條。
import { createContext, use, useId, useRef, type ReactNode } from 'react';
import { ArrowRightIcon, ChevronDownIcon, FastForwardIcon, RotateCcwIcon, Undo2Icon } from 'lucide-react';
import Link from 'next/link';
import { PageShell } from '@/components/reui/blocks/sidebar-07/page-shell';
import type { StatusTag } from '@/components/reui/blocks/tasks/status-tag';
import DashboardDetailTemplate from '@/components/reui/templates/DashboardDetailTemplate';
import { Alert, AlertDescription } from '@/components/reui/official/ui/alert';
import { Button } from '@/components/reui/official/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/reui/official/ui/dropdown-menu';
import { officialSidebar } from '@/lib/design-system/official-sidebar';
import { NAV_LABEL } from '@/lib/nav/labels';
import { go } from '../../asset-screens/原始碼/next-shim';
import type { Ask } from './form';
import { R, START_LABEL, dateSkips, type Skip, type StartKey, type State, type Store } from './store';

export type Status = React.ComponentProps<typeof StatusTag>['status'];
const HOUSE = '/properties/house';
export const PATH = { list: '/properties', add: '/properties/new', next: '/properties/next', todo: '/properties/todo', past: '/properties/past', house: HOUSE, who: `${HOUSE}/who`, entry: `${HOUSE}/money/new`, sale: `${HOUSE}/sale`, title: `${HOUSE}/title` };
export const rentPath = (id: string) => `${HOUSE}/rent/${id}`;
export const mandatePath = (id: string) => `${HOUSE}/mandate/${id}`;
export const casePath = (c: { type: string; id: string }) => (c.type === 'lease' ? rentPath(c.id) : c.type === 'mandate' ? mandatePath(c.id) : PATH.sale);
export const termsPath = (c: { type: string; id: string }) => `${casePath(c)}/terms`;
/** 承租人從連結打開的那一頁（示意）。 */
export const tenantPath = (id: string) => `${HOUSE}/rent/${id}/tenant`;
/** 租約全文，得列印。 */
export const leaseTextPath = (id: string) => `${HOUSE}/rent/${id}/text`;
export const existingPath = (unit: string) => `${HOUSE}/existing/${unit}`;
/** 資產頁的四塊內容，各有自己的網址。換排法時網址不變。 */
export const VIEWS = { units: '單位', matters: '正在辦的事', money: '現金帳', docs: '文件' } as const;
export type View = keyof typeof VIEWS;
export const viewPath = (view: View) => (view === 'units' ? HOUSE : `${HOUSE}/${view}`);
export const LIST = { label: NAV_LABEL.properties, href: PATH.list };
export const SIDEBAR = officialSidebar({ pathname: PATH.list, identity: { kind: 'owner', label: '陳先生' }, account: { displayName: '陳先生', orgName: '屋主' } }).sidebar;
/** 「我的待辦」那一頁，側欄選到的是另一項。 */
export const TODO_SIDEBAR = { ...SIDEBAR, selected: 'workbench' };
export const yuan = (n: number) => `${R.money(n)}\u00a0元`;
export const houseOf = (s: State) => ({ label: s.asset?.name ?? '', href: PATH.house });

/* ---------- 能做的一件事 ---------- */
export interface Act {
  label: string;
  /** 給報讀器的全名：同一頁有好幾顆同名按鈕時，寫清楚是哪一個。 */
  name?: string;
  /** 三選一：打開對話框、去另一頁、直接做。 */
  ask?: () => Ask;
  href?: string;
  run?: () => void;
  /** 現在做不到的原因。有寫就不能按，原因寫在旁邊。 */
  off?: string;
}
export interface Ui {
  store: Store;
  s: State;
  set: React.Dispatch<React.SetStateAction<Store>>;
  /** 做幾個動作。成功時寫一行結果，path 有給就換頁；被擋下時回原因，什麼都不變。 */
  act: (actions: object[], notice: string, path?: string) => string;
  move: (path: string) => void;
  open: (ask: Ask) => void;
}
export const UiContext = createContext<Ui>(null!);
export const useUi = () => use(UiContext);

const start = (ui: Ui, act: Act) => (act.ask ? ui.open(act.ask()) : act.href ? go(act.href) : act.run?.());
/** 給另一種排法的按鈕與選單用。 */
export const startAct = start;

export function ActButton({ act, primary, wide }: { act: Act; primary?: boolean; wide?: boolean }) {
  const ui = useUi();
  const why = useId();
  const variant = primary ? 'default' : 'outline';
  const width = wide ? 'w-full' : undefined;
  if (act.off)
    return (
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span id={why} className="max-w-sm text-sm text-balance wrap-anywhere text-muted-foreground">
          {act.off}
        </span>
        <Button variant="outline" disabled aria-label={act.name} aria-describedby={why}>
          {act.label}
        </Button>
      </div>
    );
  if (act.href)
    return (
      <Button asChild variant={variant} className={width}>
        <Link href={act.href} aria-label={act.name}>
          {act.label}
          <ArrowRightIcon data-icon="inline-end" />
        </Link>
      </Button>
    );
  return (
    <Button variant={variant} className={width} aria-label={act.name} onClick={() => start(ui, act)}>
      {act.label}
    </Button>
  );
}

/** 不常做的、要更正的，收在「其他」裡。只有一件時直接給按鈕。 */
export function More({ acts, name }: { acts: readonly Act[]; name?: string }) {
  const ui = useUi();
  const trigger = useRef<HTMLButtonElement>(null);
  const picked = useRef<Act | null>(null);
  if (!acts.length) return null;
  if (acts.length === 1) return <ActButton act={{ ...acts[0], name: acts[0].name ?? (name && !acts[0].label.includes(name) ? `${acts[0].label}：${name}` : undefined) }} />;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button ref={trigger} variant="outline" aria-label={name ? `其他：${name}` : undefined}>
          其他
          <ChevronDownIcon data-icon="inline-end" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-auto"
        // 選單收完、焦點回到按鈕之後才打開對話框，關掉對話框時焦點才回得來
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          trigger.current?.focus();
          const act = picked.current;
          picked.current = null;
          if (act) start(ui, act);
        }}
      >
        {acts.map((a) => (
          <DropdownMenuItem key={a.label} disabled={!!a.off} onSelect={() => (picked.current = a)}>
            <div className="flex max-w-xs flex-col">
              {a.label}
              {a.off && <span className="wrap-anywhere whitespace-normal">{a.off}</span>}
            </div>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** 等對方或等日子的步驟，產品沒有按鈕。虛線灰底和最下面的橫條相同，看得出不是產品功能。 */
export function SkipBox({ skip, others = [] }: { skip: Skip | null; others?: readonly Skip[] }) {
  const { store, set } = useUi();
  if (!skip) return null;
  return (
    <aside aria-label="原型快轉" className="flex items-center gap-3 rounded-2xl border border-dashed border-muted-foreground bg-muted py-1.5 pr-1.5 pl-4 text-sm">
      <span>原型</span>
      <Button variant="outline" onClick={() => set(skip.go(store))}>
        <FastForwardIcon data-icon="inline-start" />
        {skip.label}
      </Button>
      {others.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline">
              換一種結果
              <ChevronDownIcon data-icon="inline-end" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-auto">
            {others.map((k) => (
              <DropdownMenuItem key={k.label} onSelect={() => set(k.go(store))}>
                {k.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </aside>
  );
}

/* ---------- 外框 ---------- */
/** 剛做完的事寫在標題下面，標題和右上角的按鈕不會被往下推。 */
export const Notice = () => {
  const { store } = useUi();
  return (
    <div role="status" className="not-empty:mb-6">
      {store.notice && (
        <Alert role="note">
          <AlertDescription className="wrap-anywhere">{store.notice}</AlertDescription>
        </Alert>
      )}
    </div>
  );
};
interface PageProps {
  title: string;
  status?: Status;
  context?: string;
  lead?: { headline: string; detail?: string };
  facts?: readonly { label: string; value: string }[];
  /** 右上角：其他、次要、快轉、主要，依這個順序。 */
  more?: readonly Act[];
  second?: readonly Act[];
  skip?: Skip | null;
  /** 會有好幾種結果的快轉：第一個是按鈕，其他在選單裡。 */
  skips?: readonly Skip[];
  main?: Act | null;
  parent?: { label: string; href: string };
  sidebar?: typeof SIDEBAR;
  children?: ReactNode;
}
export function Page({ title, status, context, lead, facts, more = [], second = [], skips = [], skip = skips[0], main, parent = LIST, sidebar = SIDEBAR, children }: PageProps) {
  const any = more.length || second.length || skip || main;
  return (
    <DashboardDetailTemplate
      title={title}
      status={status}
      context={context}
      sidebar={sidebar}
      parent={parent}
      actionNode={
        any ? (
          <div className="flex flex-wrap items-center justify-end gap-2">
            <More acts={more} />
            {second.map((a) => (
              <ActButton key={a.label} act={a} />
            ))}
            {/* 右上角只有一顆，不用再寫是哪一個單位 */}
            {main && <ActButton act={{ ...main, name: undefined }} primary />}
            <SkipBox skip={skip ?? null} others={skips.slice(1)} />
          </div>
        ) : undefined
      }
      lead={lead}
      facts={facts}
      tabs={{
        label: '內容',
        current: 'all',
        items: [
          {
            key: 'all',
            label: '內容',
            content: (
              <div>
                <Notice />
                <div className="flex flex-col gap-8 text-sm">{children}</div>
              </div>
            ),
          },
        ],
      }}
    />
  );
}
/** 整頁表單的外框。 */
export function FormPage({ title, text, parent = LIST, children }: { title: string; text: string; parent?: { label: string; href: string }; children: ReactNode }) {
  return (
    <PageShell sidebar={SIDEBAR} parent={parent} title={title} template="form">
      <div className="@container/main flex w-full max-w-3xl flex-1 flex-col gap-6">
        <div data-slot="page-heading" className="flex flex-col gap-1">
          <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
          <p className="text-muted-foreground">{text}</p>
        </div>
        {/* 上一頁的結果跟著過來，沒有就不佔位置 */}
        <div className="empty:hidden *:last:mb-0">
          <Notice />
        </div>
        {children}
      </div>
    </PageShell>
  );
}
export const Leave = ({ href, label = '先離開' }: { href: string; label?: string }) => (
  <Button asChild variant="outline">
    <Link href={href}>{label}</Link>
  </Button>
);

/* ---------- 配色 ---------- */
/** 同一個檔裡切換的四套：現行的黑白，加三套亮色。值在 style.css，這裡只有名稱。 */
export const SCHEMES = { bw: '黑白（現行）', indigo: '靛藍', teal: '青藍', plum: '葡萄紫' } as const;
export type Scheme = keyof typeof SCHEMES;

/* ---------- 最下面的橫條 ---------- */
/** 產品畫面以外的一條：假資料標示、今天是哪天、跳到起點、快轉、倒回、重來。 */
export function PrototypeBar({ at, onStart, scheme, onScheme }: { at: StartKey; onStart: (key: StartKey) => void; scheme: Scheme; onScheme: (key: Scheme) => void }) {
  const { store, s, set, move, open } = useUi();
  const picked = useRef<Skip | null>(null);
  /** 中間有收租日：先說清楚這是示範，再問要不要代記。 */
  const jumpAsk = (k: Skip): Ask => ({
    title: `快轉到 ${k.label.slice(0, 10)}`,
    text: '這是示範用的工具，不是產品功能。正式系統不會自己記收款，收到錢要由你記。',
    fields: [
      {
        id: 'rents',
        label: '中間到期的租金怎麼辦',
        kind: 'radio',
        options: [
          { value: 'paid', label: '當作都收到了，幫我記好', note: '只有示範才會這樣' },
          { value: 'none', label: '不要記，留給我自己記', note: '還沒記的會列成欠租' },
        ],
      },
    ],
    init: { rents: 'paid' },
    ok: '快轉',
    go: (v) => set((v.rents === 'none' ? k.bare! : k.go)(store)),
  });
  const skips = s.asset?.stage === 'ready' ? dateSkips(s) : [];
  return (
    <aside aria-label="原型" className="fixed inset-x-0 bottom-0 z-20 flex h-(--prototype-bar) items-center gap-3 border-0 max-md:flex-wrap max-md:content-center max-md:gap-x-2 max-md:gap-y-1 max-md:px-2 border-t border-dashed bg-muted px-4 text-xs whitespace-nowrap text-muted-foreground">
      <span>原型，假資料</span>
      <span className="tabular-nums">今天是 {s.today}</span>
      <div role="group" aria-label="從這裡開始" className="flex flex-wrap items-center gap-1">
        <span aria-hidden>從這裡開始</span>
        {(Object.keys(START_LABEL) as StartKey[]).map((key) => (
          <Button key={key} size="xs" variant={key === at ? 'outline' : 'ghost'} aria-pressed={key === at} onClick={() => onStart(key)}>
            {START_LABEL[key]}
          </Button>
        ))}
      </div>
      <div role="group" aria-label="配色" className="flex flex-wrap items-center gap-1">
        <span aria-hidden>配色</span>
        {(Object.keys(SCHEMES) as Scheme[]).map((key) => (
          <Button key={key} size="xs" variant={key === scheme ? 'outline' : 'ghost'} aria-pressed={key === scheme} onClick={() => onScheme(key)}>
            {SCHEMES[key]}
          </Button>
        ))}
      </div>
      <div className="ml-auto flex items-center gap-1">
        {store.rewind && (
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              const { store: before, path } = store.rewind!;
              set(before);
              move(path);
            }}
          >
            <Undo2Icon data-icon="inline-start" />
            {store.rewind.label}
          </Button>
        )}
        {skips.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="xs" variant="ghost">
                <FastForwardIcon data-icon="inline-start" />
                快轉日期
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              side="top"
              className="w-auto"
              // 選單收完才開對話框，和「其他」選單相同
              onCloseAutoFocus={() => {
                const k = picked.current;
                picked.current = null;
                if (k) open(jumpAsk(k));
              }}
            >
              {skips.map((k) => (
                <DropdownMenuItem key={k.label} className="tabular-nums" onSelect={() => (k.bare ? (picked.current = k) : set(k.go(store)))}>
                  {k.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        <Button size="xs" variant="ghost" onClick={() => onStart('begin')}>
          <RotateCcwIcon data-icon="inline-start" />
          重來
        </Button>
      </div>
    </aside>
  );
}
