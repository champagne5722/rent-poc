// 各畫面共用的小件：外框資料、金額、狀態標籤、按下先確認的按鈕、最下面的原型列。
import type { ReactNode } from 'react';
import { FastForwardIcon, RotateCcwIcon, Undo2Icon } from 'lucide-react';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/components/reui/official/ui/alert-dialog';
import { Button } from '@/components/reui/official/ui/button';
import type { StatusTag } from '@/components/reui/blocks/tasks/status-tag';
import { officialSidebar } from '@/lib/design-system/official-sidebar';
import { NAV_LABEL } from '@/lib/nav/labels';
import { R, canRestart, depositOf, fastForward, lastDemo, restart, back, type Lease, type State, type Store } from './store';

export const ASSET = '四層透天';
export const PATH = { list: '/properties', asset: '/properties/house', rent: '/properties/house/2f', terms: '/properties/house/2f/terms' };
export const LIST = { label: NAV_LABEL.properties, href: PATH.list };

export const SIDEBAR = officialSidebar({ pathname: PATH.list, identity: { kind: 'owner', label: '陳先生' }, account: { displayName: '陳先生', orgName: '屋主' } }).sidebar;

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

export function depositText(s: State, c: Lease | undefined): string {
  const d = c && depositOf(s, c);
  if (!d) return '';
  return `${yuan(d.amount)}，${d.at === 'agent' ? '代管公司保管' : '你保管'}`;
}

export function ConfirmAction({ label, title, description, lines = [], confirm, outline, icon, onConfirm }: { label: string; title: string; description: string; lines?: readonly string[]; confirm: string; outline?: boolean; icon?: ReactNode; onConfirm: () => void }) {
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
          <AlertDialogCancel>先不要</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>{confirm}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** 等對方或等日子的那兩步，產品沒有按鈕。這一塊放在平常主要按鈕的位置，虛線灰底和最下面的原型列相同，看得出不是產品功能。 */
export function WaitingSkip({ store, onChange }: { store: Store; onChange: (next: Store) => void }) {
  const forward = fastForward(store);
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

/** 產品畫面以外的一條：假資料標示、今天是哪天、快轉、重來。虛線上緣與灰底，和產品分開。 */
export function PrototypeBar({ store, showForward, onChange }: { store: Store; showForward: boolean; onChange: (next: Store) => void }) {
  const forward = showForward ? fastForward(store) : null;
  const undo = lastDemo(store);
  return (
    <aside aria-label="原型" className="fixed inset-x-0 bottom-0 z-20 flex h-10 items-center gap-4 border-0 border-t border-dashed bg-muted px-4 text-xs text-muted-foreground">
      <span>原型，假資料</span>
      <span className="tabular-nums">今天是 {store.state.today}</span>
      <div className="ml-auto flex items-center gap-2">
        {undo && (
          <Button size="xs" variant="ghost" onClick={() => onChange(back(store))}>
            <Undo2Icon data-icon="inline-start" />
            {undo}
          </Button>
        )}
        {forward && (
          <>
            <span>不用真的等：</span>
            <Button size="xs" variant="outline" onClick={() => onChange(forward.go())}>
              <FastForwardIcon data-icon="inline-start" />
              {forward.label}
            </Button>
          </>
        )}
        <Button size="xs" variant="ghost" disabled={!canRestart(store)} onClick={() => onChange(restart(store))}>
          <RotateCcwIcon data-icon="inline-start" />
          重來
        </Button>
      </div>
    </aside>
  );
}
