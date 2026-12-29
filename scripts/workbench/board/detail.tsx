import { useEffect, useRef, useState } from 'react';
import { ChevronDownIcon, ChevronRightIcon, ChevronUpIcon, ExternalLinkIcon, Maximize2Icon, Minimize2Icon, XIcon } from 'lucide-react';
import { cn } from 'cn';
import { Badge } from '@/components/reui/official/ui/badge';
import { Button } from '@/components/reui/official/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/reui/official/ui/dialog';
import { type Ability, abilityById, board, decisionById, type Example, featureById, KIND, type ResultKey, SAID, type ScopeKey, URGENT_KINDS, verdict } from './data';
import { gapDetail, Go, KindMark, RESULT_MARK, rowClass, StateMark, StateTag } from './parts';
import { openItem, setParams } from './route';

/** 例子的幾種結果，擋住的在前、驗過的在後。short 是摘要那一句用的說法。 */
const GROUPS: { short: string; keys: ResultKey[] }[] = [
  { short: '有已知的錯', keys: ['flawed'] }, { short: '這次沒過', keys: ['broken', 'fail'] }, { short: '還缺算數的檢查', keys: ['none', 'lost'] }, { short: '還沒決定怎麼做', keys: ['undecided'] },
  { short: '只驗到一部分', keys: ['partial'] }, { short: '做好了、還沒在示範站走過', keys: ['built', 'stale', 'unverified'] }, { short: '驗過了', keys: ['pass'] },
];
const rank = (e: Example) => GROUPS.findIndex((x) => x.keys.includes(e.key));

const OWED = ['自動檢查', '法規核對', '示範站走查', '有人實際試過'];

/**
 * 還欠哪幾種證明：第一屏說完幾條驗過、還欠哪一種各幾條；每一條只露短標題與欠哪一種。
 * 展開一條看得到全文、逐筆做過的查驗（哪一種、哪一天、哪一版示範站、結果）與打得開的紀錄；沒有紀錄就寫沒有紀錄。
 */
function Proof({ a }: { a: Ability }) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const list = [...a.examples].sort((x, y) => rank(x) - rank(y));
  const left = list.filter((e) => e.key !== 'pass');
  const owed = OWED.map((k) => [k, left.filter((e) => e.owes.includes(k)).length] as const).filter(([, n]) => n).map(([k, n]) => `${k} ${n} 條`);
  const open2 = left.filter((e) => e.key === 'undecided').length;
  const at = list.map((e, i) => (e.bugged ? i + 1 : 0)).filter(Boolean);
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-medium">驗收例子</h3>
      <p className="text-sm">{list.length} 條裡驗過 {list.length - left.length} 條。{owed.length > 0 && `還欠：${owed.join('、')}。`}{open2 > 0 && `${open2} 條還沒決定怎麼做。`}<span className="text-muted-foreground">點一條看做過哪些查驗與紀錄。</span></p>
      {a.gate.kind === 'bug' && <p className="text-sm text-muted-foreground">{at.length ? `已知的錯在下面第 ${at.join('、')} 條；修好並重驗那一條，這個錯才算驗過。` : '已知的錯不在這幾條裡：修好後要補一條能重現它的例子，才驗得到。'}</p>}
      <ol className="-mx-2 flex flex-col">{list.map((e, i) => (
        <li key={e.id} className="flex flex-col">
          <button type="button" aria-expanded={Boolean(open[e.id])} onClick={() => setOpen({ ...open, [e.id]: !open[e.id] })} className={cn(rowClass, 'flex items-start gap-2.5 px-2 py-1.5 text-sm')}>
            <StateMark state={RESULT_MARK[e.key]} className="mt-0.5" />
            <span className="flex min-w-0 flex-1 flex-col"><span className="truncate">{i + 1}　{e.title}</span><span className={cn('truncate', e.bugged ? 'text-warning' : 'text-muted-foreground')}>{e.key === 'pass' ? '驗過了' : e.lack}{e.bugged && '，已知的錯在這一條'}</span></span>
            {open[e.id] ? <ChevronDownIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-idle" /> : <ChevronRightIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-idle" />}
          </button>
          {open[e.id] && <div className="mb-2 ml-8.5 flex max-w-2xl flex-col gap-2 pr-2 text-sm">
            <p>{e.text}</p>
            <div className="flex flex-col gap-1 text-muted-foreground"><p className="text-foreground">做過的查驗</p>
              {e.proofs.length ? <ul className="flex flex-col gap-1">{e.proofs.map((x, n) => <li key={`${x.kind}${n}`}>{x.kind}：{[x.when, x.version].filter(Boolean).join('，')}{(x.when || x.version) && '，'}{x.result}。{x.basis}{x.links.length ? x.links.map((l) => <a key={l.label} href={l.href} target="_blank" rel="noreferrer" aria-label={`${l.label}（${x.kind}）`} className="mr-3 inline-flex min-h-6 items-center rounded-md text-foreground underline decoration-border underline-offset-4 outline-none hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-foreground/70">{l.label}</a>) : '沒有可以打開的紀錄。'}</li>)}</ul> : <p>沒有任何查驗的紀錄。</p>}</div>
            {e.owes.length > 0 && <p className="text-muted-foreground"><span className="text-foreground">還欠</span>　{e.owes.map((k) => `${k}（${e.proofs.some((x) => x.kind.startsWith(k)) ? '有做過，但不算或沒過' : '沒有紀錄'}）`).join('、')}。</p>}
          </div>}
        </li>))}</ol>
    </section>
  );
}

/** 結論下面的一句話：為什麼。每一種各幾條列在下面的分組，這裡不重複數。 */
function reason(a: Ability) {
  const g = a.gate; const left = g.total - g.passed;
  if (g.ok) return `${g.total} 條例子都在示範站現在這一版驗過，沒有已知的錯。`;
  if (g.kind === 'bug' || g.kind === 'broken') return `${g.blocks[0].text}。`;
  if (g.kind === 'walk') return left === g.total ? `${g.total} 條例子都做好了，只差從示範站的畫面走一次。` : `${g.total} 條例子裡驗過 ${g.passed} 條，剩下的做好了，只差從示範站的畫面走一次。`;
  if (g.kind === 'todo') return g.blocks.some((b) => b.kind === 'undecided') && !g.blocks.some((b) => b.kind === 'missing') ? '還沒決定要怎麼做。' : `${g.total} 條例子都還沒做${a.work ? '，正在做' : ''}。`;
  return `${g.total} 條例子裡驗過 ${g.passed} 條，還差 ${left} 條${a.work ? '，正在做' : ''}。`;
}

/** 屬性：左邊是名稱，右邊是值，各自對齊。 */
const Prop = ({ name, children }: { name: string; children: React.ReactNode }) => <div className="flex gap-4"><dt className="w-20 shrink-0 text-muted-foreground">{name}</dt><dd className="min-w-0 flex-1">{children}</dd></div>;

/** 一件事的詳情。第一句就是結論：能不能給這個人用，不能的話被什麼擋住；已知的錯寫在最前面，不管檢查過了幾條。 */
function AbilityDetail({ id }: { id: string }) {
  const a = abilityById.get(id)!; const g = a.gate;
  const seen = a.examples.some((e) => e.see);
  const tone = g.kind === 'bug' ? 'text-warning' : g.kind === 'broken' ? 'text-destructive' : undefined;
  return (
    <div className="flex flex-col gap-6 @4xl:grid @4xl:grid-cols-[minmax(0,1fr)_16rem] @4xl:gap-x-10">
        <div className="flex flex-col gap-2">
          <p className="text-sm text-muted-foreground">{a.text}</p>
          <p data-verdict className="flex items-center gap-2 text-base font-medium"><KindMark kind={g.kind} />{verdict(a)}</p>
          <p className={cn('text-sm', tone)}>{reason(a)}</p>{g.kind === 'bug' && g.passed === g.total && <p className="text-sm text-muted-foreground">列出的 {g.total} 條檢查都過了，但這個錯不在檢查裡，所以整件事不算。</p>}
        </div>
        <dl className="grid gap-x-8 gap-y-2 text-sm @xl:grid-cols-2 @4xl:grid-cols-1">
          <Prop name="現在">{KIND[g.kind].label}{a.work && `，${a.work === 'fixing' ? '正在修' : '正在做'}`}</Prop>
          <Prop name="驗過">{g.passed} / {g.total} 條</Prop>
          {a.step && <Prop name="哪一步">第 {a.step} 步　{board.path[a.step - 1].step}</Prop>}
          <Prop name="給誰用">{a.who}・{board.scopes[a.scope].name}</Prop>
          {a.draft && <Prop name="需求的寫法">草稿，還沒有請你看過</Prop>}
        </dl>
      <div className="flex min-w-0 flex-col gap-6 @4xl:col-start-1">
        {a.split ? <Proof a={a} />
          : <section className="flex flex-col gap-1.5"><h3 className="text-sm font-medium">憑什麼</h3>{a.examples[0].why.map((w) => <p key={w} className="text-sm">{w}</p>)}<p className="text-sm text-muted-foreground">這件事還沒拆成一條一條的例子，先整句一起看。</p></section>}
        <p className="text-xs text-muted-foreground">自動檢查全部通過，示範站才會更新；所以示範站上有的檢查就是通過的。</p>
      </div>
      <div className="flex min-w-0 flex-col gap-6 @4xl:col-start-2 @4xl:row-start-2">
        {seen && <Try />}
        {a.said.length > 0 && <List title="你說過的">{a.said.map((x) => { const d = decisionById.get(x)!; return <Item key={x} id={x} side={<span className="shrink-0 text-muted-foreground">{d.quote?.date.slice(5).replace('-', '/')}</span>}>{d.text}</Item>; })}</List>}
        <List title="屬於哪個功能"><Item id={a.feature.id}>{a.feature.name}</Item></List>
      </div>
    </div>
  );
}

const Abilities = ({ list }: { list: Ability[] }) => <>{URGENT_KINDS.map((k) => { const mine = list.filter((a) => a.gate.kind === k); return mine.length > 0 && (
  <section key={k} className="flex flex-col gap-1"><h3 className="flex items-center gap-2 text-sm font-medium"><KindMark kind={k} />{KIND[k].label}<span className="font-normal text-muted-foreground">{mine.length} 件</span></h3>
    <ul className="-mx-2">{mine.map((a) => <li key={a.id}><button type="button" title={a.text} onClick={() => openItem(a.id)} className={cn(rowClass, 'flex items-center gap-2 px-2 py-1.5 text-sm')}><span className="min-w-0 flex-1">{a.name}{gapDetail(a) && <span className="block text-muted-foreground">{gapDetail(a)}</span>}</span><span className="shrink-0 text-muted-foreground">驗過 {a.gate.passed} / {a.gate.total}</span><Go /></button></li>)}</ul></section>); })}</>;

const List = ({ title, children }: { title: string; children: React.ReactNode }) => <section className="flex flex-col gap-1"><h3 className="text-sm font-medium">{title}</h3><ul className="-mx-2">{children}</ul></section>;
const Item = ({ id, mark, children, side }: { id: string; mark?: React.ReactNode; children: React.ReactNode; side?: React.ReactNode }) => <li><button type="button" onClick={() => openItem(id)} className={cn(rowClass, 'flex items-start gap-2 px-2 py-1.5 text-sm')}>{mark}<span className="min-w-0 flex-1">{children}</span>{side ?? <Go />}</button></li>;
const Try = () => <div className="flex flex-col items-start gap-1.5"><Button variant="outline" asChild><a href={board.demo} target="_blank" rel="noreferrer">到示範站看<ExternalLinkIcon /></a></Button><p className="text-xs text-muted-foreground">示範站要先輸入你保管的帳號密碼。</p></div>;

function FeatureDetail({ id, scope }: { id: string; scope: ScopeKey }) {
  const f = featureById.get(id)!;
  const mine = f.abilities.filter((a) => a.scope === scope);
  const rest = f.abilities.filter((a) => a.scope !== scope);
  const sum = board.scopes[scope].features.find((x) => x.id === id);
  const [design, setDesign] = useState<string | null>(null);
  const d = design ? board.designs[design] : null;
  return (
    <>
      {sum && <div className="flex items-center gap-3 text-sm text-muted-foreground"><StateTag state={sum.state} /><span>{board.scopes[scope].name}，{sum.can} / {sum.total} 件做得到</span></div>}
      <Abilities list={mine} />
      {rest.length > 0 && <section className="flex flex-col gap-1"><h3 className="text-sm font-medium">不在這個範圍的<span className="ml-2 font-normal text-muted-foreground">{rest.length}</span></h3><ul className="-mx-2">{rest.map((a) => <li key={a.id}><button type="button" onClick={() => openItem(a.id)} className={cn(rowClass, 'flex items-center gap-2 px-2 py-1.5 text-sm')}><StateMark state={a.state} /><span className="min-w-0 flex-1" title={a.text}>{a.name}</span><span className="shrink-0 text-muted-foreground">{a.who}</span></button></li>)}</ul></section>}
      {f.designs.length > 0 && <section className="flex flex-col gap-1"><h3 className="text-sm font-medium">設計圖</h3><ul className="-mx-2">{f.designs.map((x) => <li key={x}><button type="button" onClick={() => setDesign(x)} className={cn(rowClass, 'flex items-center gap-2 rounded-xl px-2 py-2 text-sm')}><span className="min-w-0 flex-1">{board.designs[x].title}<span className="block text-xs text-muted-foreground">最後確認 {board.designs[x].reviewed}{board.designs[x].late && '，之後決定改過，圖可能過時'}</span></span><Go /></button></li>)}</ul></section>}
      <Dialog open={Boolean(d)} onOpenChange={(o) => !o && setDesign(null)}>
        <DialogContent className="max-h-[92svh] overflow-auto sm:max-w-[min(94vw,80rem)]">
          <DialogTitle>{d?.title}</DialogTitle><DialogDescription>{d?.question}</DialogDescription>
          {/* eslint-disable-next-line @next/next/no-img-element -- 單一檔案，不經過 Next */}
          {d && <img alt={d.title} src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(d.svg)}`} className="w-full rounded-xl border" />}
        </DialogContent>
      </Dialog>
    </>
  );
}

function DecisionDetail({ id }: { id: string }) {
  const d = decisionById.get(id)!;
  const state = d.state;
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1"><span className="flex items-center gap-1.5 text-sm font-medium"><StateMark state={state === 'none' || state === 'keep' ? 'todo' : state} />{SAID[state].label}</span><span className="text-sm text-muted-foreground">{SAID[state].mean}</span>{!d.own && <Badge variant="outline">不是你說的</Badge>}</div>
      {d.quote ? <figure className="flex flex-col gap-1 border-l-2 pl-3"><blockquote className="text-sm">「{d.quote.text}」</blockquote><figcaption className="text-xs text-muted-foreground">你在 {d.quote.date} {d.quote.spoken ? '說的（語音轉文字）' : '說的'}</figcaption></figure>
        : d.own && <p className="text-sm text-muted-foreground">紀錄裡只有別人的整理，沒有你的原話。</p>}
      {d.needs.length > 0 && <List title="變成了哪幾件事">{d.needs.map((n) => { const a = abilityById.get(n)!; return <Item key={n} id={n} mark={<KindMark kind={a.gate.kind} className="mt-0.5" />} side={<span className="shrink-0 text-muted-foreground">{a.gate.brief}</span>}>{a.name}</Item>; })}</List>}
      {state === 'can' && <Try />}
      {state !== 'can' && d.missing.length > 0 && <section className="flex flex-col gap-2"><h3 className="text-sm font-medium">還差什麼</h3><ul className="flex list-disc flex-col gap-1 pl-5 text-sm">{d.missing.map((m) => <li key={m}>{m}</li>)}</ul></section>}
    </>
  );
}

/** 等你決定的一件：只列卡片上真的寫了的，沒寫建議就說沒寫。 */
function AskDetail({ ask }: { ask: (typeof board.needsYou)[number] }) {
  return (
    <>
      {ask.questions.length === 0 && <p className="text-sm text-muted-foreground">卡片上沒有寫題目，請直接問土豆姐。</p>}
      {ask.questions.map((q) => (
        <section key={q.text} className="flex flex-col gap-2"><h3 className="text-sm font-medium">{q.text}</h3>
          {q.options.length > 0 && <ul className="flex list-disc flex-col gap-1 pl-5">{q.options.map((o) => <li key={o} className="text-sm">{o}{o === q.recommended && <Badge variant="secondary" className="ml-2">建議</Badge>}</li>)}</ul>}
          {q.context.length > 0 && <div className="flex flex-col gap-1.5 text-sm text-muted-foreground">{q.context.map((c) => <p key={c}>{c}</p>)}</div>}
          <p className="text-sm text-muted-foreground">{q.recommended ? '卡片沒有寫不決定會怎樣。' : '卡片沒有寫建議，也沒有寫不決定會怎樣。'}想先知道，直接問土豆姐。</p></section>
      ))}
      {ask.goal && <section className="flex flex-col gap-1"><h3 className="text-sm font-medium">決定之後要做到的</h3><p className="text-sm">{ask.goal}</p></section>}
    </>
  );
}

/** 網址上的 open 對到哪一種內容；對不到時回 null，不開詳情。 */
export function detailOf(id: string | null, scope: ScopeKey = 'owner') {
  if (!id) return null;
  const f = featureById.get(id);
  if (f) return { title: f.name, body: <FeatureDetail id={id} scope={scope} /> };
  const a = abilityById.get(id);
  if (a) return { title: a.name, body: <AbilityDetail id={id} /> };
  const d = decisionById.get(id);
  if (d) return { title: d.text, body: <DecisionDetail id={id} /> };
  const ask = board.needsYou[Number(id.match(/^ask-(\d+)$/)?.[1]) - 1];
  if (ask) return { title: ask.title, body: <AskDetail ask={ask} /> };
  const story = board.business?.cases.rows[Number(id.match(/^case-(\d+)$/)?.[1]) - 1];
  if (story) return { title: story.name, body: <>{([['走一遍', story.walk], ['撐不住或還缺的地方', story.gap], ['建議', story.advice]] as const).map(([t, text]) => <section key={t} className="flex flex-col gap-1.5"><h3 className="text-sm font-medium">{t}</h3><p className="text-sm">{text}</p></section>)}<dl className="flex flex-col gap-2 text-sm">{board.business!.cases.columns.map((c, i) => <Prop key={c} name={c}>{story.cells[i]}</Prop>)}</dl><p className="text-xs text-muted-foreground">照文件與程式判斷，沒有在系統裡實際走過。</p></> };
  const step = board.path[Number(id.match(/^step-(\d+)$/)?.[1]) - 1];
  const [, slug, at] = id.match(/^(product-\w+)\.(\d+)$/) ?? [];
  const node = board.diagrams.find((d) => d.slug === slug)?.nodes[Number(at) - 1];
  const part = step ? { title: step.step, note: '屋主這條路的一步', ...step } : node && { title: node.name, note: node.sub, ...node };
  if (!part) return null;
  const list = part.abilities.map((a) => abilityById.get(a)!);
  return {
    title: part.title,
    body: <><div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground"><StateTag state={part.state} /><span>{list.filter((x) => x.state === 'can').length} / {list.length} 件做得到</span><span>{part.note}</span></div><Abilities list={list} /></>,
  };
}

export function DetailPanel({ id, scope, full, onClose, onStep }: { id: string; scope: ScopeKey; full: boolean; onClose: () => void; onStep: (by: 1 | -1) => void }) {
  const detail = detailOf(id, scope);
  const scroll = useRef<HTMLDivElement>(null);
  // 打開後焦點進詳情，讀完直接用上下鍵捲、Tab 走裡面的項目
  useEffect(() => { scroll.current?.scrollTo(0, 0); scroll.current?.focus({ preventScroll: true }); }, [id]);
  if (!detail) return null;
  return (
    <aside aria-label="詳情" data-detail className={cn('@container flex flex-col bg-background', full ? 'min-w-0 flex-1' : 'min-w-0 flex-1 border-l')}>
      {/* 放大成整頁時清單收起來，頁面仍要有一個最上層的標題 */}
      {full && <h1 className="sr-only">詳情</h1>}
      <div className="flex items-center gap-1 border-b px-3 py-2"><Button variant="ghost" size="icon-sm" aria-label="上一個" onClick={() => onStep(-1)}><ChevronUpIcon /></Button><Button variant="ghost" size="icon-sm" aria-label="下一個" onClick={() => onStep(1)}><ChevronDownIcon /></Button>
        <Button variant="ghost" size="icon-sm" className="ml-auto" aria-label={full ? '縮回側欄，和清單並排' : '放大成整頁'} onClick={() => setParams({ full: full ? '' : '1' })}>{full ? <Minimize2Icon /> : <Maximize2Icon />}</Button><Button variant="ghost" size="icon-sm" aria-label="關閉詳情" onClick={onClose}><XIcon /></Button></div>
      {/* 會捲動的區域必須能用鍵盤聚焦 */}
      <div ref={scroll} tabIndex={0} role="region" aria-label={detail.title} className="flex-1 overflow-y-auto outline-none"><div className={cn('flex max-w-5xl flex-col gap-6 px-6 pt-5 pb-10', full && 'mx-auto')}><h2 className="-mb-4 text-lg font-semibold text-balance">{detail.title}</h2>{detail.body}</div></div>
    </aside>
  );
}
