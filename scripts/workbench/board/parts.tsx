import type { ReactNode } from 'react';
import { ChevronRightIcon } from 'lucide-react';
import { cn } from 'cn';
import { Badge } from '@/components/reui/official/ui/badge';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/reui/official/ui/empty';
import { type Ability, board, isBroken, KIND, type Kind, KINDS, type ResultKey, type ScopeKey, type State, STATE } from './data';
import { ToggleGroup, ToggleGroupItem } from '@/components/reui/official/ui/toggle-group';
import { MARKS } from '../marks.mjs';
import { go, setParams } from './route';

type Mark = State | 'flawed';
const INK: Record<Mark, string> = { broken: 'text-destructive', can: 'text-success', walk: 'text-success', half: 'text-foreground', todo: 'text-idle', flawed: 'text-warning' };

// 同一個物件才不會每次重畫都換掉
const HTML = Object.fromEntries(Object.entries(MARKS).map(([k, html]) => [k, { __html: html }])) as Record<Mark, { __html: string }>;

/** 狀態記號，形狀在 ../marks.mjs，圖也用同一份。整個看板只有這一種記號；旁邊一定有字，或由外層寫出名稱。 */
export function StateMark({ state, className }: { state: Mark; className?: string }) {
  return <svg viewBox="0 0 16 16" aria-hidden="true" className={cn('size-4 shrink-0', INK[state], className)} dangerouslySetInnerHTML={HTML[state]} />;
}
/** 一件事歸哪一類的記號：有已知的錯用驚嘆號，其餘和狀態同一組。 */
export const KindMark = ({ kind, className }: { kind: Kind; className?: string }) => <StateMark state={kind === 'bug' ? 'flawed' : kind} className={className} />;
export const RESULT_MARK: Record<ResultKey, Mark> = { pass: 'can', flawed: 'flawed', broken: 'broken', fail: 'broken', stale: 'walk', unverified: 'walk', partial: 'half', built: 'walk', undecided: 'todo', lost: 'todo', none: 'todo' };

export const StateTag = ({ state }: { state: State }) => <span className="flex items-center gap-1.5 text-sm font-medium"><StateMark state={state} />{STATE[state].label}</span>;

const FILL: Record<Kind, string> = { can: 'bg-success', walk: 'bg-success/40', half: 'bg-foreground/50', bug: 'bg-warning', todo: 'bg-idle/35', broken: 'bg-destructive' };
const shown = (kinds: Record<Kind, number>) => KINDS.filter((k) => kinds[k] > 0);
export const say = (kinds: Record<Kind, number>) => shown(kinds).map((k) => `${KIND[k].label} ${kinds[k]} 件`).join('，');

/** 一條細線分成幾類的比例。只是輔助，數字寫在旁邊的圖例。 */
export function Bar({ kinds, className }: { kinds: Record<Kind, number>; className?: string }) {
  return <div role="img" aria-label={say(kinds)} className={cn('flex h-1.5 w-full gap-0.5 overflow-hidden rounded-full', className)}>{shown(kinds).map((k) => <span key={k} className={FILL[k]} style={{ flexGrow: kinds[k] }} />)}</div>;
}

/** 圖例就是入口：每一類幾件，點了看是哪幾件。做得到是 0 的時候也列出來，才看得出其餘做到哪。 */
export function Legend({ kinds }: { kinds: Record<Kind, number> }) {
  return (
    <ul className="-mx-2 flex flex-wrap gap-x-1">
      {KINDS.filter((k) => kinds[k] > 0 || k === 'can').map((k) => <li key={k}><button type="button" title={KIND[k].mean} onClick={() => go('features', { kind: k })} className="flex h-7 items-center gap-1.5 rounded-lg px-2 text-sm outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-foreground/70"><KindMark kind={k} />{KIND[k].label}<span className="text-muted-foreground">{kinds[k]}</span></button></li>)}
    </ul>
  );
}

/** 看的範圍。預設屋主第一版；三個範圍的件數都寫在上面，才知道這一頁的數字算的是誰。 */
export function ScopeSwitch({ scope }: { scope: ScopeKey }) {
  return (
    <ToggleGroup type="single" variant="outline" spacing={0} value={scope} onValueChange={(v) => v && setParams({ scope: v === 'owner' ? '' : v, open: '' })} aria-label="看哪個範圍">
      {(Object.keys(board.scopes) as ScopeKey[]).map((k) => <ToggleGroupItem key={k} value={k}>{board.scopes[k].name}<span className="text-muted-foreground">{board.scopes[k].total}</span></ToggleGroupItem>)}
    </ToggleGroup>
  );
}

const WARN: Partial<Record<Kind, string>> = { bug: 'text-warning', broken: 'text-destructive' };
/** 還差什麼，一句話：先是固定的幾個字（窄的時候只剩這幾個字），後面才是細節。 */
export function gapDetail(a: Ability) {
  const g = a.gate;
  if (g.kind === 'bug' || g.kind === 'broken') return [a.known.join('；'), a.work === 'fixing' ? '正在修' : ''].filter(Boolean).join('，');
  if (g.kind === 'half') return (g.blocks.length === 1 ? `都${g.blocks[0].text.replace(/^\d+ 條/, '')}` : g.blocks.map((b) => b.text).join('、')) + (a.work ? '，正在做' : '');
  if (g.kind === 'todo') return a.work ? '正在做' : g.blocks.some((b) => b.kind === 'undecided') ? '還沒決定怎麼做' : '';
  return '';
}

/** 清單的欄名。和下面每一列同一組寬度，所以每一欄對得起來。數字緊跟在名字後面，原因接在數字後面，一列從左讀到右不用跳。 */
export const RowsHead = ({ who = false, place }: { who?: boolean; place?: string }) => (
  <div aria-hidden="true" className="-mx-3 flex h-7 items-end gap-3 px-3 pb-1 text-xs text-muted-foreground">
    <span className="w-4 shrink-0" />{who && <span className="w-14 shrink-0">誰用</span>}<span className="w-36 shrink-0 @3xl:w-44">這件事</span><span className="w-10 shrink-0">驗過</span><span className="min-w-0 flex-1">還差什麼</span>
    {place && <span className="hidden w-32 shrink-0 @4xl:block">{place}</span>}
  </div>
);

/** 一件事佔一行：記號、短名、驗過幾條、還差什麼。窄的時候收掉細節，記號、短名、數字與那幾個字一定留著。 */
export function AbilityRow({ ability: a, open, onOpen, place }: { ability: Ability; open: boolean; onOpen: () => void; place?: string }) {
  const g = a.gate; const detail = gapDetail(a);
  // 檢查全過卻有已知的錯：數字旁邊直接說這個數字不代表能用
  const odd = g.kind === 'bug' && g.passed === g.total;
  return (
    <li>
      <button type="button" data-row={a.id} aria-current={open} onClick={onOpen} className={cn(rowClass, 'flex h-9 items-center gap-3 px-3 text-sm')}>
        <KindMark kind={g.kind} />
        {a.scope !== 'owner' && <span className="w-14 shrink-0 truncate text-muted-foreground">{a.who}</span>}
        <span className="w-36 shrink-0 truncate @3xl:w-44" title={a.text}>{a.name}</span>
        <span className="w-10 shrink-0 text-muted-foreground"><span className="sr-only">驗過 </span>{g.passed}/{g.total}</span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground" title={detail || undefined}><span className={WARN[g.kind]}>{g.ok ? '' : odd ? `${g.brief}，檢查全過也不算` : g.brief}</span>{detail && <span className="hidden @xl:inline">：{detail}</span>}</span>
        {place !== undefined && <span className="hidden w-32 shrink-0 truncate text-muted-foreground @4xl:block">{place}</span>}
      </button>
    </li>
  );
}

export function Section({ title, count, action, children, className }: { title: string; count?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn('flex min-w-0 flex-col gap-2', className)}>
      <div className="flex min-h-8 items-center gap-2"><h2 className="shrink-0 text-base font-medium">{title}</h2>{count !== undefined && <span className="min-w-0 truncate text-sm text-muted-foreground">{count}</span>}<div className="ml-auto shrink-0">{action}</div></div>
      {children}
    </section>
  );
}

export function PageTitle({ title, description, children }: { title: string; description: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div className="flex flex-col gap-1"><h1 className="text-2xl font-semibold tracking-tight">{title}</h1><p className="text-sm text-muted-foreground">{description}</p></div>
      {children}
    </div>
  );
}

/** 來源讀不到時，那一段寫原因，不寫成「沒有」。 */
export function Unread({ source, effect }: { source: string; effect: string }) {
  const b = isBroken(source);
  return b ? <p className="text-sm text-destructive">這次沒有讀到「{b.name}」，{effect}</p> : null;
}

export function Nothing({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return <Empty className="border"><EmptyHeader><EmptyTitle>{title}</EmptyTitle>{children && <EmptyDescription>{children}</EmptyDescription>}</EmptyHeader>{action}</Empty>;
}

export const Draft = () => <Badge variant="outline">草稿</Badge>;
/** 主控整理、使用者沒有親口說過的句子。 */
export const Ours = () => <Badge variant="outline">主控整理，不是你的原話</Badge>;
export const Go = () => <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-idle" />;
export const Key = ({ children }: { children: ReactNode }) => <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded-md border bg-background px-1.5 font-sans text-xs text-muted-foreground">{children}</kbd>;
export const rowClass = 'w-full rounded-lg text-left outline-none transition-colors hover:bg-muted/70 focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-foreground/70 focus-visible:ring-inset aria-[current=true]:bg-muted';

/** 清單：不加外框，靠對齊的欄撐出層次。列往左右各多出 12px，滑過的底色才不會貼著字。 */
export const Rows = ({ children }: { children: ReactNode }) => <ul className="-mx-3 flex flex-col">{children}</ul>;
