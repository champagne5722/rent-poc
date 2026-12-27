// 各畫面共用的小件：外框資料、金額、狀態標籤、按下先確認的按鈕、最下面的原型列。
import { useRef, type ReactNode } from 'react';
import { ArrowRightIcon, FastForwardIcon, RotateCcwIcon, Undo2Icon } from 'lucide-react';
import Link from 'next/link';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/components/reui/official/ui/alert-dialog';
import { Button } from '@/components/reui/official/ui/button';
import type { StatusTag } from '@/components/reui/blocks/tasks/status-tag';
import { officialSidebar } from '@/lib/design-system/official-sidebar';
import { NAV_LABEL } from '@/lib/nav/labels';
import { R, depositOf, fastForward, restart, type Lease, type State, type Store } from './store';

export const PATH = { list: '/properties', asset: '/properties/house' };
export const rentPath = (id: string) => `${PATH.asset}/rent/${id}`;
export const termsPath = (id: string) => `${rentPath(id)}/terms`;
/** 資產頁的四塊內容。三種排法共用同一組網址，切換排法才會停在同一塊。 */
export const VIEWS = { units: '單位', matters: '正在辦的事', money: '現金帳', docs: '文件' } as const;
export type View = keyof typeof VIEWS;
export const viewPath = (view: View) => (view === 'units' ? PATH.asset : `${PATH.asset}/${view}`);

export const LAYOUTS = {
  A: { name: '先看要處理的事', claim: '打開就告訴你先做哪一件' },
  B: { name: '先看房子', claim: '照樓層看，按哪一層就辦哪一層' },
  C: { name: '先說要做什麼', claim: '先按要做的事，再勾哪幾層' },
} as const;
export type Layout = keyof typeof LAYOUTS;
export const LIST = { label: NAV_LABEL.properties, href: PATH.list };

export const SIDEBAR = officialSidebar({ pathname: PATH.list, identity: { kind: 'owner', label: '陳先生' }, account: { displayName: '陳先生', orgName: '屋主' } }).sidebar;

export const daysTo = (s: State, date: string) => Math.round((Date.parse(date) - Date.parse(s.today)) / 864e5);
export const yuan = (n: number) => `${R.money(n)} 元`;

type Status = React.ComponentProps<typeof StatusTag>['status'];
/** 一件出租現在的狀況，用屋主看得懂的字。 */
export function leaseStatus(s: State, c: Lease): Status {
  if (c.stage === 'recruit') return { label: '找房客中', tone: 'progress' };
  if (c.stage === 'draft') return { label: '租約還沒送出', tone: 'neutral' };
  if (c.stage === 'signing') return { label: '等對方簽名', tone: 'progress' };
  if (!c.movedIn) return { label: '已簽約，還沒入住', tone: 'warning' };
  return s.today > c.to ? { label: '租期過了還沒搬', tone: 'error' } : { label: '出租中', tone: 'success' };
}

/** 日期欄位：進去之後第一次按，選取整個日期，直接打字會取代原本的，不會接在後面。再按一次才放游標，改其中幾個字。 */
export function useRetype() {
  const fresh = useRef(false);
  return {
    onFocus: (e: React.FocusEvent<HTMLInputElement>) => {
      fresh.current = true;
      e.currentTarget.select();
    },
    onKeyDown: () => {
      fresh.current = false;
    },
    // 已經整個選取時（例如對話框一打開），瀏覽器會在 click 之後取消選取，所以第一次按下先擋住
    onMouseDown: (e: React.MouseEvent<HTMLInputElement>) => {
      if (fresh.current && document.activeElement === e.currentTarget) e.preventDefault();
    },
    // 用滑鼠按進去時，瀏覽器在聚焦之後會再放一次游標，所以放開時重選。自己拖曳選了一段的不動
    onClick: (e: React.MouseEvent<HTMLInputElement>) => {
      const box = e.currentTarget;
      if (fresh.current && box.selectionStart === box.selectionEnd) box.select();
      fresh.current = false;
    },
  };
}

export function depositText(s: State, c: Lease | undefined): string {
  const d = c && depositOf(s, c);
  if (!d) return '';
  return `${yuan(d.amount)}，${d.at === 'agent' ? '代管公司保管' : '你保管'}`;
}

export function ConfirmAction({ label, title, description, lines = [], confirm, cancel = '先不要', outline, icon, onConfirm }: { label: string; title: string; description: string; lines?: readonly string[]; confirm: string; cancel?: string; outline?: boolean; icon?: ReactNode; onConfirm: () => void }) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant={outline ? 'outline' : 'default'}>
          {icon}
          {label}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="wrap-anywhere">{title}</AlertDialogTitle>
          <AlertDialogDescription className="wrap-anywhere">{description}</AlertDialogDescription>
        </AlertDialogHeader>
        {lines.length > 0 && (
          <ul className="flex flex-col gap-1 text-sm">
            {lines.map((line) => (
              <li key={line} className="wrap-anywhere">
                {line}
              </li>
            ))}
          </ul>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>{cancel}</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>{confirm}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** 等對方或等日子的那兩步，產品沒有按鈕。這一塊放在平常主要按鈕的位置，虛線灰底和最下面的原型列相同，看得出不是產品功能。 */
export function WaitingSkip({ store, lease, onChange }: { store: Store; lease: Lease; onChange: (next: Store) => void }) {
  const forward = fastForward(store, lease);
  if (!forward) return null;
  return (
    <aside aria-label="原型快轉" className="flex items-center gap-3 rounded-2xl border border-dashed border-muted-foreground bg-muted py-1.5 pr-1.5 pl-4 text-sm">
      <span>原型：不用真的等，按這裡往下走</span>
      <Button variant="outline" onClick={() => onChange(forward.go())}>
        <FastForwardIcon data-icon="inline-start" />
        {forward.label}
      </Button>
    </aside>
  );
}

/** 產品畫面以外的一條：假資料標示、今天是哪天、切換排法、重來。虛線上緣與灰底，和產品分開。 */
export function PrototypeBar({ store, layout, onLayout, onChange }: { store: Store; layout: Layout; onLayout: (next: Layout) => void; onChange: (next: Store) => void }) {
  return (
    <aside aria-label="原型" className="fixed inset-x-0 bottom-0 z-20 flex h-10 items-center gap-4 border-0 border-t border-dashed bg-muted px-4 text-xs text-muted-foreground">
      <span>原型，假資料</span>
      <span className="tabular-nums">今天是 {store.state.today}</span>
      <div role="group" aria-label="切換排法" className="flex items-center gap-1">
        {(Object.keys(LAYOUTS) as Layout[]).map((key) => (
          <Button key={key} size="xs" variant={key === layout ? 'outline' : 'ghost'} aria-pressed={key === layout} onClick={() => onLayout(key)}>
            排法 {key}
          </Button>
        ))}
      </div>
      <span className="text-foreground">
        {LAYOUTS[layout].name}：{LAYOUTS[layout].claim}
      </span>
      <div className="ml-auto flex items-center gap-2">
        {store.rewind && (
          <Button size="xs" variant="ghost" onClick={() => onChange(store.rewind!.store)}>
            <Undo2Icon data-icon="inline-start" />
            {store.rewind.label}
          </Button>
        )}
        <Button size="xs" variant="ghost" onClick={() => onChange(restart(store))}>
          <RotateCcwIcon data-icon="inline-start" />
          重來
        </Button>
      </div>
    </aside>
  );
}

/** 帶箭頭的連結按鈕，去看一件出租。 */
export function GoButton({ href, primary, children, name }: { href: string; primary?: boolean; children: ReactNode; name: string }) {
  return (
    <Button asChild variant={primary ? 'default' : 'outline'}>
      <Link href={href} aria-label={name}>
        {children}
        <ArrowRightIcon data-icon="inline-end" />
      </Link>
    </Button>
  );
}
