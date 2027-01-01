import { useDeferredValue, useRef } from 'react';
import { KanbanIcon, ListIcon, SearchIcon, XIcon } from 'lucide-react';
import { cn } from 'cn';
import { Button } from '@/components/reui/official/ui/button';
import { Input } from '@/components/reui/official/ui/input';
import { ToggleGroup, ToggleGroupItem } from '@/components/reui/official/ui/toggle-group';
import { type Ability, board, featureById, KIND, type Kind, KINDS, type ScopeKey, URGENT_KINDS, verdict } from './data';
import { AbilityRow, gapDetail, Go, KindMark, Nothing, PageTitle, rowClass, Rows, RowsHead, ScopeSwitch, Unread } from './parts';
import { openItem, setParams } from './route';

type Item = Ability & { feature: string };

/** 空白隔開的每個字都要找得到；例子裡的字與狀態也算，所以打「催告」「退租 還沒做」都找得到。 */
export const matches = (text: string, word: string) => word.split(/\s+/).every((w) => text.includes(w));
export const haystack = (a: Ability, name: string) => [a.name, a.text, a.who, name, KIND[a.gate.kind].label, verdict(a), ...a.known, ...a.examples.map((e) => e.text)].join(' ').toLowerCase();

const GROUPS = { step: '照步驟', feature: '照功能', gap: '照還差什麼' } as const;
type By = keyof typeof GROUPS;

export function Features({ params, scope }: { params: URLSearchParams; scope: ScopeKey }) {
  const cards = params.get('view') === 'board';
  // 屋主這條路有步驟，預設照屋主會走的順序排；其他範圍沒有步驟，照功能
  const stepped = scope === 'owner' && board.path.length > 0;
  const want = params.get('by') === 'state' ? 'gap' : (params.get('by') ?? '');
  const by: By = want in GROUPS && (want !== 'step' || stepped) ? (want as By) : stepped ? 'step' : 'feature';
  const kind = (params.get('kind') ?? '') as Kind | '';
  const q = params.get('q') ?? '';
  const word = useDeferredValue(q.trim().toLowerCase());
  const input = useRef<HTMLInputElement>(null);
  const open = params.get('open');
  const s = board.scopes[scope];
  const all: Item[] = board.features.flatMap((f) => f.abilities.filter((a) => a.scope === scope).map((a) => ({ ...a, feature: f.id })));
  const shown = all.filter((a) => (!kind || a.gate.kind === kind) && (!word || matches(haystack(a, featureById.get(a.feature)!.name), word)));
  const filtered = Boolean(kind || q);
  const clear = () => { setParams({ kind: '', q: '' }); input.current?.focus(); };
  const who = scope !== 'owner';
  const rows = (list: Item[], place?: (a: Item) => string) => <Rows>{list.map((a) => <AbilityRow key={a.id} ability={a} place={place?.(a)} open={open === a.id} onOpen={() => openItem(a.id)} />)}</Rows>;
  const where = (a: Item) => (a.step ? `第 ${a.step} 步 ${board.path[a.step - 1].step}` : featureById.get(a.feature)!.name);
  const can = (list: Item[]) => <span className="shrink-0 text-muted-foreground"><span className="text-foreground">{list.filter((a) => a.gate.ok).length}</span> / {list.length} 件做得到</span>;

  return (
    <div className="@container flex flex-col gap-4">
      <PageTitle title="功能" description={`${s.name}的 ${s.total} 件事，做得到 ${s.can} 件`}><ScopeSwitch scope={scope} /></PageTitle>
      <Unread source="plan" effect="列不出任何功能。" />
      <div className="flex flex-wrap items-center gap-2" role="toolbar" aria-label="搜尋、篩選與排法">
        <div className="relative order-1 w-56"><SearchIcon aria-hidden="true" className="absolute top-2 left-2.5 size-4 text-muted-foreground" />
          <Input ref={input} data-search aria-label="搜尋這個範圍的事" placeholder="搜尋，例如：押金" value={q} onChange={(e) => setParams({ q: e.target.value })} className="pl-8" /></div>
        {filtered && <Button variant="ghost" size="sm" className="order-2" onClick={clear}><XIcon />清除</Button>}
        <p role="status" className={filtered ? 'order-2 text-sm text-muted-foreground' : 'sr-only'}>{`找到 ${shown.length} 件`}</p>
        <div className="order-2 ml-auto flex gap-2">
          {!cards && <ToggleGroup type="single" variant="outline" spacing={0} value={by} onValueChange={(v) => v && setParams({ by: v === (stepped ? 'step' : 'feature') ? '' : v })} aria-label="照什麼分組">{(Object.keys(GROUPS) as By[]).filter((k) => k !== 'step' || stepped).map((k) => <ToggleGroupItem key={k} value={k}>{GROUPS[k]}</ToggleGroupItem>)}</ToggleGroup>}
          <ToggleGroup type="single" variant="outline" spacing={0} value={cards ? 'board' : 'list'} onValueChange={(v) => v && setParams({ view: v === 'board' ? 'board' : '' })} aria-label="清單或看板"><ToggleGroupItem value="list" aria-label="清單"><ListIcon /></ToggleGroupItem><ToggleGroupItem value="board" aria-label="看板"><KanbanIcon /></ToggleGroupItem></ToggleGroup>
        </div>
        {/* 這一排同時是圖例：每一種記號叫什麼、有幾件 */}
        <ToggleGroup type="single" value={kind} onValueChange={(v) => setParams({ kind: v })} aria-label="只看哪一類" className="order-3 -ml-2 w-full flex-wrap">
          {KINDS.filter((k) => s.kinds[k] > 0 || kind === k || k === 'can').map((k) => <ToggleGroupItem key={k} value={k} title={KIND[k].mean}><KindMark kind={k} />{KIND[k].label}<span className="text-muted-foreground">{s.kinds[k]}</span></ToggleGroupItem>)}
        </ToggleGroup>
      </div>
      {shown.length === 0 && all.length > 0 && <Nothing title="沒有符合的事" action={<Button variant="outline" onClick={clear}>清除篩選</Button>}>換一個字，或換一個範圍再看。</Nothing>}
      {cards ? shown.length > 0 && <Cards shown={shown} open={open} /> : shown.length > 0 && (
        <div className="flex flex-col gap-4">
          <div className="-mb-3"><RowsHead who={who} place={by === 'gap' ? '在哪裡' : undefined} /></div>
          {by === 'gap' && URGENT_KINDS.map((k) => { const list = shown.filter((a) => a.gate.kind === k); return list.length > 0 && <div key={k} role="group" aria-label={KIND[k].label}><Head><KindMark kind={k} /><h2 className="font-medium">{KIND[k].label}</h2><span className="text-muted-foreground">{list.length} 件</span><span className="ml-1 hidden truncate text-muted-foreground @3xl:block">{KIND[k].mean}</span></Head>{rows(list, where)}</div>; })}
          {by === 'step' && board.path.map((p, i) => { const list = shown.filter((a) => a.step === i + 1); return list.length > 0 && <div key={p.step} role="group" aria-label={p.step}><Head><span className="w-4 shrink-0 text-center text-muted-foreground">{i + 1}</span><h2 className="truncate font-medium">{p.step}</h2>{can(list)}{board.stuck?.at === i + 1 && <span className="text-warning">卡在這一步</span>}</Head>{rows(list)}</div>; })}
          {by === 'feature' && s.features.map((f) => {
            const list = shown.filter((a) => a.feature === f.id);
            return list.length > 0 && (
              <div key={f.id} role="group" aria-label={featureById.get(f.id)!.name}>
                <button type="button" data-row={f.id} aria-current={open === f.id} onClick={() => openItem(f.id)} className={cn(rowClass, '-mx-3 mb-0.5 flex h-9 w-[calc(100%+1.5rem)] items-center gap-3 bg-muted/60 px-3 text-sm aria-[current=true]:ring-1 aria-[current=true]:ring-foreground/40 aria-[current=true]:ring-inset')}><span className="w-4 shrink-0" /><h2 className="truncate font-medium">{featureById.get(f.id)!.name}</h2>{can(list)}<span className="ml-auto"><Go /></span></button>
                {rows(list)}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

const Head = ({ children }: { children: React.ReactNode }) => <div className="-mx-3 mb-0.5 flex h-9 items-center gap-3 rounded-lg bg-muted/60 px-3 text-sm">{children}</div>;

/** 看板：一欄一類，由左到右越來越接近做得到。壞了與有已知的錯排最左邊。 */
function Cards({ shown, open }: { shown: Item[]; open: string | null }) {
  const columns = (['broken', 'bug', 'todo', 'half', 'walk', 'can'] as Kind[]).filter((k) => !['broken', 'bug'].includes(k) || shown.some((a) => a.gate.kind === k));
  return (
    <div role="region" aria-label="看板" tabIndex={0} className="-mx-1 grid auto-cols-[minmax(13rem,1fr)] grid-flow-col items-start gap-3 overflow-x-auto px-1 pb-3 outline-none focus-visible:ring-2 focus-visible:ring-foreground/70">
      {columns.map((k) => {
        const list = shown.filter((a) => a.gate.kind === k);
        return (
          <section key={k} aria-label={KIND[k].label} className="flex min-w-0 flex-col gap-1.5 rounded-2xl bg-muted/60 p-2">
            <h2 className="flex items-center gap-2 px-1.5 py-1 text-sm font-medium"><KindMark kind={k} />{KIND[k].label}<span className="font-normal text-muted-foreground">{list.length}</span></h2>
            {list.map((a) => (
              <button key={a.id} type="button" data-row={a.id} aria-current={open === a.id} title={a.text} onClick={() => openItem(a.id)} className={cn(rowClass, 'flex flex-col gap-1 rounded-xl border bg-background p-3 text-sm aria-[current=true]:border-foreground')}>
                <span>{a.name}</span>
                {gapDetail(a) && <span className="line-clamp-2 text-muted-foreground">{gapDetail(a)}</span>}
                <span className="truncate text-xs text-muted-foreground">{a.scope !== 'owner' && `${a.who}・`}{a.step ? `第 ${a.step} 步 ${board.path[a.step - 1].step}` : featureById.get(a.feature)!.name}・驗過 {a.gate.passed} / {a.gate.total}</span>
              </button>))}
            {list.length === 0 && <p className="px-1.5 pb-1 text-sm text-muted-foreground">沒有</p>}
          </section>);
      })}
    </div>
  );
}
