import type { ReactNode } from 'react';
import { cn } from 'cn';
import { abilityById, board, day, featureById, isBroken, type Move, type ScopeKey, STATE, strayNote, weekSays, workOf } from './data';
import { AbilityRow, PageTitle, rowClass, Rows, ScopeSwitch, Section, StateMark, Unread } from './parts';
import { openItem } from './route';

const SAY: Record<Move['move'], (m: Move) => string> = {
  gained: () => '變成做得到', back: () => '恢復做得到', closer: (m) => `前進到「${STATE[m.to].label}」`, lost: (m) => ({ broken: '壞了', walk: '示範站更新過，要重走', half: '退回「做一部分」', todo: '退回「還沒做」', can: '' })[m.to],
};

/** 這七天：每一天哪幾件往前、哪幾件退回，由示範站每次更新的結果算出來。右邊是接下來最快會變做得到的。 */
export function Time({ open, scope }: { open: string | null; scope: ScopeKey }) {
  const s = board.scopes[scope];
  const all = board.features.flatMap((f) => f.abilities).filter((a) => a.scope === scope);
  const days = new Map<string, Move[]>();
  for (const e of s.week?.events ?? []) days.set(e.day, [...(days.get(e.day) ?? []), e]);
  const says = weekSays(s);
  const soon = all.filter((a) => a.state === 'walk');
  const doing = workOf(all);
  const rest = all.filter((a) => (a.state === 'todo' || a.state === 'half') && !a.work).length;
  const updates = board.shipped.filter((x) => !s.week || day(x.at) && x.at.slice(0, 10) >= s.week.since);
  const list = (items: typeof all) => <Rows>{items.map((a) => <AbilityRow key={a.id} ability={a} open={open === a.id} onOpen={() => openItem(a.id)} />)}</Rows>;
  const line: (text: ReactNode) => ReactNode = (text) => <p className="text-sm text-muted-foreground">{text}</p>;
  return (
    <div className="@container flex flex-col gap-7">
      <PageTitle title="時間" description="這 7 天多了什麼、退回什麼，接下來會多什麼"><ScopeSwitch scope={scope} /></PageTitle>
      <Unread source="plan" effect="不知道有哪些事。" />
      <div className="grid items-start gap-x-12 gap-y-8 @4xl:grid-cols-2">
        <Section title="這 7 天">
          {line(<span className={says.sure ? undefined : 'font-medium text-foreground'}>{says.text}</span>)}
          {line(says.last ? <>最近一次退回：<button type="button" data-row={says.last.id} onClick={() => openItem(says.last!.id)} className="min-h-6 rounded-md font-medium text-foreground underline decoration-border underline-offset-4 outline-none hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-foreground/70">{says.last.name}</button>，{says.last.text}</> : '留著的紀錄裡沒有任何一件退回過。')}
          {says.sure && days.size === 0 && line('可以比的這幾天，每一件的狀態都沒有變。')}
          {[...days].map(([d, moves]) => (
            <div key={d} className="flex flex-col gap-0.5"><h3 className="pt-1 text-sm text-muted-foreground">{day(`${d}T12:00:00+08:00`)}</h3>
              <Rows>{moves.map((m) => { const a = abilityById.get(m.id)!; return <li key={m.id}><button type="button" data-row={m.id} aria-current={open === m.id} onClick={() => openItem(m.id)} className={cn(rowClass, 'flex items-start gap-2.5 px-3 py-1.5 text-sm')}><StateMark state={m.to} className="mt-0.5" /><span className="min-w-0 flex-1" title={a.text}>{a.name}<span className={cn('block', m.move === 'lost' ? 'text-destructive' : 'text-muted-foreground')}>{SAY[m.move](m)}</span></span></button></li>; })}</Rows></div>))}
        </Section>
        <div className="flex flex-col gap-8">
          <Section title="接下來會多的" count={`${soon.length} 件都做好了，差在示範站走一次`}>{soon.length ? list(soon) : line('目前沒有。')}</Section>
          <Section title="正在做" count={doing.length || undefined}>{doing.length ? list(doing) : null}{strayNote(doing.length) && line(strayNote(doing.length))}{rest > 0 && line(`還差的另外 ${rest} 件，看不出有沒有人在做。都沒有可靠的完成日，所以不寫日期。`)}</Section>
        </div>
      </div>
      {scope === 'owner' && <Section title="示範站上感覺得到的改變" count={isBroken('evidence') ? '這次讀不到' : `${updates.length} 項`}>
        <ul className="grid gap-x-12 @4xl:grid-cols-2">{updates.map((x) => <li key={x.text} className="flex gap-3 border-b py-2 text-sm"><span className="w-20 shrink-0 text-muted-foreground">{day(x.at)}</span><span className="min-w-0 flex-1">{x.text}</span>{x.feature && featureById.has(x.feature) && <button type="button" data-row={x.feature} aria-label={`看${featureById.get(x.feature)!.name}`} onClick={() => openItem(x.feature!)} className="min-h-6 shrink-0 rounded-md text-muted-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-foreground/70">看功能</button>}</li>)}</ul>
        {board.small > 0 && line(`小修正與內部工作另有 ${board.small} 項，沒有逐項列。`)}
      </Section>}
    </div>
  );
}
