import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDownIcon, ChevronRightIcon } from 'lucide-react';
import { cn } from 'cn';
import { Badge } from '@/components/reui/official/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/reui/official/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/reui/official/ui/tabs';
import { board, featureById, isBroken } from './data';
import { Go, Ours, PageTitle, rowClass, Rows, Section, StateMark, Unread } from './parts';
import { openItem, setParams } from './route';

/** 圖由 ../diagrams.mjs 畫好；這裡讓每一塊可以點、可以用鍵盤選。 */
function Diagram({ d }: { d: (typeof board.diagrams)[number] }) {
  const ref = useRef<HTMLDivElement>(null);
  // 同一個物件才不會讓 React 每次重畫都把圖換掉（換掉會丟失焦點與上面加的屬性）
  const html = useMemo(() => ({ __html: d.svg }), [d]);
  useEffect(() => {
    const svg = ref.current!.querySelector('svg')!;
    svg.setAttribute('role', 'group');
    svg.querySelectorAll<SVGGElement>('.dg-node').forEach((n) => {
      n.setAttribute('role', 'button'); n.setAttribute('tabindex', '0'); n.setAttribute('aria-label', `${n.dataset.name}，看細節`);
      n.dataset.row = `${d.slug}.${n.dataset.node}`;
    });
  }, [d]);
  const pick = (target: EventTarget) => { const id = (target as Element).closest<SVGGElement>('.dg-node')?.dataset.row; if (id) openItem(id); };
  return (
    // 事件由裡面的每一塊（role=button）冒上來，外層自己不能操作
    <div ref={ref} tabIndex={0} role="region" aria-label={d.title} className="dg-wrap overflow-x-auto outline-none focus-visible:ring-2 focus-visible:ring-foreground/70" onClick={(e) => pick(e.target)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(e.target); } }} dangerouslySetInnerHTML={html} />
  );
}

const Mine = ({ decided }: { decided: boolean }) => (decided ? null : <Ours />);

function Prd() {
  const { prd } = board;
  if (!prd) return <Unread source="plan" effect="產品說明是空的。" />;
  const { owner, others, later } = board.scopes;
  return (
    <div className="flex max-w-5xl flex-col gap-8">
      <p className="text-lg font-medium text-balance">{prd.promise}</p>
      <Section title="為誰解決什麼">
        <dl className="grid grid-cols-2 gap-x-8 gap-y-5">{prd.who.map((w) => <div key={w.who} className="flex flex-col gap-1"><dt className="flex items-center gap-2 text-sm font-medium">{w.who}<Mine decided={w.decided} /></dt><dd className="text-sm text-muted-foreground">{w.problem}</dd><dd className="text-sm">{w.gets}</dd></div>)}</dl>
      </Section>
      <Section title="目標" count="你定的"><ol className="flex flex-col gap-3">{prd.goals.map((g, i) => <li key={g.id} className="flex gap-3 text-sm"><span className="w-4 shrink-0 text-muted-foreground">{i + 1}</span><span>{g.quote}{g.scope && <span className="block text-muted-foreground">{g.scope}</span>}</span></li>)}</ol></Section>
      {[owner, others].map((x) => <Section key={x.name} title={x === owner ? '屋主第一版要做到什麼' : '第一版其他：別的角色，和不在屋主主線上的'} count={`${x.can} / ${x.total} 件做得到，每一件都做得到才算完成`}>
        <Rows>{x.features.map((f) => <li key={f.id}><button type="button" data-row={f.id} onClick={() => openItem(f.id)} className={`${rowClass} flex gap-3 px-3 py-2.5 text-sm`}><StateMark state={f.state} className="mt-0.5" /><span className="min-w-0 flex-1"><span className="flex gap-2"><span className="font-medium">{featureById.get(f.id)!.name}</span><span className="text-muted-foreground">{f.can} / {f.total}</span></span><span className="block text-muted-foreground">{featureById.get(f.id)!.abilities.filter((a) => board.scopes[a.scope] === x).map((a) => a.name).join('、')}</span></span><Go /></button></li>)}</Rows>
      </Section>)}
      <Section title="第一版不做"><ul className="grid grid-cols-2 gap-x-8 text-sm">{[...prd.notDoing, ...later.features.map((f) => ({ text: `${featureById.get(f.id)!.name}：之後再做`, decided: true }))].map((n) => <li key={n.text} className="flex items-start gap-2 border-b py-2"><span className="flex-1">{n.text}</span><Mine decided={n.decided} /></li>)}</ul></Section>
      <Section title="依據的法規" count={prd.lawNote}><ul className="divide-y border-y">{prd.laws.map((l) => <li key={l.law} className="grid grid-cols-[13rem_1fr_1fr] gap-6 py-3 text-sm"><span className="font-medium">{l.law}</span><span className="text-muted-foreground">{l.rule}</span><span>{l.effect}</span></li>)}</ul></Section>
    </div>
  );
}

/** 內容是字的表：欄名在上，第一欄是這一列在講什麼。長句照寬度折行。 */
const Grid = ({ head, rows, first = 'w-44' }: { head: string[]; rows: string[][]; first?: string }) => (
  <div className="-mx-2"><Table><TableHeader><TableRow>{head.map((h) => <TableHead key={h} className="text-xs font-normal text-muted-foreground">{h}</TableHead>)}</TableRow></TableHeader>
    <TableBody>{rows.map((r) => <TableRow key={r[0]}>{r.map((c, i) => <TableCell key={head[i]} className={cn('align-top whitespace-normal', i === 0 && `${first} font-medium`)}>{c}</TableCell>)}</TableRow>)}</TableBody></Table></div>
);
const Pairs = ({ list }: { list: { q: string; a: string }[] }) => <dl className="flex flex-col gap-3 text-sm">{list.map((x) => <div key={x.q} className="flex flex-col gap-x-6 gap-y-0.5 @2xl:flex-row"><dt className="w-44 shrink-0 font-medium">{x.q}</dt><dd className="min-w-0 flex-1">{x.a}</dd></div>)}</dl>;
/** 先看圖，要看字再展開。 */
const Fold = ({ open, onToggle, children }: { open: boolean; onToggle: () => void; children: React.ReactNode }) => <button type="button" aria-expanded={open} onClick={onToggle} className="flex h-7 w-fit items-center gap-1 rounded-md text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-foreground/70">{open ? <ChevronDownIcon aria-hidden="true" className="size-4" /> : <ChevronRightIcon aria-hidden="true" className="size-4" />}{children}</button>;
const TONE: Record<string, string> = { 撐得住: 'text-muted-foreground', 設計要補: 'text-warning', 規則缺: 'text-warning', 文件打架: 'text-warning' };

/** 商業設計：這套系統為什麼這樣設計。主角是「一間房子的一生」，圖上每一塊點了看對應的需求；其餘四段是誰負責、規則從哪來、取捨、六個情境。 */
function Design({ open }: { open: string | null }) {
  const b = board.business!; const [all, setAll] = useState(false); const [words, setWords] = useState(false);
  const life = board.diagrams.find((d) => d.slug === 'product-life'); const chain = board.diagrams.find((d) => d.slug === 'product-chain');
  return (
    <div className="flex flex-col gap-10">
      <section aria-labelledby="life" className="flex flex-col gap-4">
        <div className="flex flex-col gap-1"><div className="flex flex-wrap items-center gap-x-3"><h2 id="life" className="text-base font-medium">{b.title}</h2>{b.from === 'draft' && <Badge variant="outline">草稿，還沒寫進產品說明</Badge>}</div><p className="max-w-3xl text-sm">{b.core}</p></div>
        {life && (board.features.length ? <Diagram d={life} /> : <Unread source="plan" effect="圖上標不出能不能用。" />)}
        {life && <p className="max-w-3xl text-sm text-muted-foreground">{life.desc}上面一排每一塊是一個事件，點了看它對應的需求做到哪；{life.scope}。</p>}
        <Pairs list={b.why} />
        <p className="max-w-3xl text-sm text-muted-foreground">{b.gaps}</p>
      </section>
      <Section title="誰對誰負責" count="三種把房子交出去的方式，差別在住的人的合約是跟誰簽的">
        {chain && <Diagram d={chain} />}
        <p className="max-w-3xl text-sm text-muted-foreground">{b.platform}</p>
        {chain && <Fold open={words} onToggle={() => setWords(!words)}>用文字對照三種方式</Fold>}
        {(words || !chain) && <Grid head={['方式', '合約怎麼簽', '所以']} rows={b.chains.map((c) => [c.way, c.contract, c.note])} />}
        <h3 className="pt-2 text-sm font-medium">誰能替誰決定</h3>
        <Grid head={['誰', '能替誰決定', '依據']} rows={b.deciders.map((d) => [d.who, d.can, d.basis])} />
        <h3 className="pt-2 text-sm font-medium">任何事件都不變的 {b.invariants.length} 件</h3>
        <ol className="flex max-w-3xl list-decimal flex-col gap-1 pl-5 text-sm">{b.invariants.map((x) => <li key={x}>{x}</li>)}</ol>
        <Fold open={all} onToggle={() => setAll(!all)}>每個事件誰發起、要誰同意、什麼不能變（{b.events.length} 個事件）</Fold>
        {all && <Grid head={['事件', '誰發起，要誰同意', '之後跟著變', '絕不能變']} rows={b.events.map((e) => [e.event, e.who, e.changes, e.never])} />}
      </Section>
      <Section title="規則從哪裡來，衝突時誰贏" count="五個來源，排在上面的贏；下面的可以比上面嚴，不能比上面鬆">
        <Grid head={['來源', '是什麼', '例子']} first="w-56" rows={b.sources.map((x, i) => [`${i + 1}　${x.name}`, x.who, x.example])} />
        <Pairs list={b.sourceNotes} />
      </Section>
      <Section title="不做什麼，放棄了什麼">
        <p className="max-w-3xl text-sm">{b.notDoing}</p>
        <Grid head={['選了什麼', '放棄了什麼', '為什麼']} first="w-56" rows={b.tradeoffs.map((t) => [t.chose, t.gave, t.why])} />
      </Section>
      <Section title="六個情境走一遍" count="點情境看走一遍發生什麼">
        <p className="max-w-3xl text-sm">{b.cases.summary}</p>
        <div aria-hidden="true" className="-mx-3 flex h-8 items-center gap-3 px-3 text-xs text-muted-foreground"><span className="w-36 shrink-0">情境</span>{b.cases.columns.map((c) => <span key={c} className="min-w-0 flex-1">{c}</span>)}<span className="w-4 shrink-0" /></div>
        <Rows>{b.cases.rows.map((r, i) => <li key={r.name}><button type="button" data-row={`case-${i + 1}`} aria-current={open === `case-${i + 1}`} onClick={() => openItem(`case-${i + 1}`)} className={cn(rowClass, 'flex h-9 items-center gap-3 px-3 text-sm')}><span className="w-36 shrink-0 truncate">{r.name}</span>{r.cells.map((c, j) => <span key={b.cases.columns[j]} className={cn('min-w-0 flex-1 truncate', TONE[c])}><span className="sr-only">{b.cases.columns[j]}：</span>{c}</span>)}<Go /></button></li>)}</Rows>
      </Section>
    </div>
  );
}

export function Product({ params }: { params: URLSearchParams }) {
  const tab = params.get('tab') === 'prd' ? 'prd' : 'design';
  return (
    <div className="@container flex flex-col gap-6">
      <PageTitle title="產品" description="這套系統為什麼這樣設計、為誰做、怎樣算完成。點圖上的一塊看對應的需求。" />
      <Tabs value={tab} onValueChange={(v) => setParams({ tab: v === 'design' ? '' : v, open: '' })} className="gap-6">
        <TabsList><TabsTrigger value="design">商業設計</TabsTrigger><TabsTrigger value="prd">產品說明</TabsTrigger></TabsList>
        <TabsContent value="design">{board.business ? <Design open={params.get('open')} /> : <Unread source="plan" effect="商業設計讀不到。" />}{!board.business && !isBroken('plan') && <p className="text-sm text-muted-foreground">商業設計還沒有寫進來。</p>}</TabsContent>
        <TabsContent value="prd"><Prd /></TabsContent>
      </Tabs>
    </div>
  );
}
