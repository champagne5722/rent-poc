import { cn } from 'cn';
import { ToggleGroup, ToggleGroupItem } from '@/components/reui/official/ui/toggle-group';
import { board, type Decision, type DecisionState, SAID } from './data';
import { Nothing, PageTitle, rowClass, Rows, Section, StateMark, Unread } from './parts';
import { openItem, setParams } from './route';

const ORDER: DecisionState[] = ['broken', 'can', 'walk', 'half', 'todo', 'none', 'keep'];
const mark = (s: DecisionState) => <StateMark state={s === 'none' || s === 'keep' ? 'todo' : s} />;

/** 你說過的每一件事，和它現在在哪。「現在在哪」由對到的那幾件事算，不是誰填的。 */
export function Decisions({ params }: { params: URLSearchParams }) {
  const state = params.get('state') ?? '';
  const open = params.get('open');
  const mine = board.decisions.filter((d) => d.own);
  const others = state ? [] : board.decisions.filter((d) => !d.own);
  const of = (s: DecisionState) => mine.filter((d) => d.state === s);
  const row = (d: Decision) => (
    <li key={d.id}>
      <button type="button" data-row={d.id} aria-current={open === d.id} onClick={() => openItem(d.id)} className={cn(rowClass, 'flex min-h-9 items-center gap-3 px-3 py-1.5 text-sm')}>
        {mark(d.state)}<span className="min-w-0 flex-1">{d.text}</span>
        <span className="w-12 shrink-0 text-right text-muted-foreground">{d.quote?.date.slice(5).replace('-', '/')}</span>
      </button>
    </li>
  );
  return (
    <div className="@container flex flex-col gap-6">
      <PageTitle title="你說過的事" description="你定過的每一件，現在在哪；做到了就可以去示範站試" />
      <Unread source="register" effect="列不出你說過的事。" />
      {mine.length > 0 && (
        <ToggleGroup type="single" value={state} onValueChange={(v) => setParams({ state: v })} aria-label="只看哪一種" className="-ml-2 flex-wrap">
          {ORDER.filter((s) => of(s).length).map((s) => <ToggleGroupItem key={s} value={s} title={SAID[s].mean}>{mark(s)}{SAID[s].label}<span className="text-muted-foreground">{of(s).length}</span></ToggleGroupItem>)}
        </ToggleGroup>
      )}
      {mine.length > 0 && state && !of(state as DecisionState).length && <Nothing title="這一種目前沒有" />}
      {ORDER.filter((s) => (!state || s === state) && of(s).length).map((s) => <Section key={s} title={SAID[s].label} count={`${of(s).length} 件，${SAID[s].mean}`}><Rows>{of(s).map(row)}</Rows></Section>)}
      {others.length > 0 && <Section title="不是你說的，是我們先這樣做" count="不同意哪一條，跟土豆姐說就會改"><Rows>{others.map(row)}</Rows></Section>}
      <p className="text-xs text-muted-foreground">{board.decisionsDraft && '這份清單還在核對，內容可能會再改。'}{board.hidden > 0 && `有 ${board.hidden} 條還沒有白話說明，沒有列出。`}</p>
    </div>
  );
}
