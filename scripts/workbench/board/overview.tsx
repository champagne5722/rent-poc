import { type ReactNode, useState } from 'react';
import { ChevronDownIcon, ChevronRightIcon, CircleAlertIcon } from 'lucide-react';
import { cn } from 'cn';
import { abilityById, board, clock, isBroken, kindsOf, type ScopeKey, STATE, type Step, strayNote, tally, weekSays, workOf } from './data';
import { AbilityRow, Draft, Go, KindMark, Legend, PageTitle, rowClass, Rows, RowsHead, ScopeSwitch, Section } from './parts';
import { go, openItem } from './route';

const linkClass = 'min-h-6 w-fit rounded-md text-left underline decoration-border underline-offset-4 outline-none hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-foreground/70';
const listOf = (p: Step) => p.abilities.map((id) => abilityById.get(id)!);
const steps = (list: number[]) => `第 ${list.join('、')} 步`;

/** 最上面的幾行事實：左邊是問題，右邊是答案。每一行的問題與答案各自對齊同一條線。 */
const Fact = ({ q, children }: { q: string; children: ReactNode }) => (
  <div className="flex flex-col gap-x-6 gap-y-0.5 @xl:flex-row"><dt className="w-20 shrink-0 text-muted-foreground @xl:leading-7">{q}</dt><dd className="flex min-w-0 flex-1 flex-col gap-1.5 @xl:leading-7">{children}</dd></div>
);

/** 卡在哪與先做什麼分開寫：卡在哪是路上第一個走不通的地方，先做什麼是照理由排的順序。兩個不同時，直接寫出卡住的那一步排第幾。 */
function Stuck() {
  const { stuck } = board; const first = board.note?.next[0];
  const list = stuck ? listOf(board.path[stuck.at - 1]) : [];
  return (
    <>
      <Fact q="卡在哪">{stuck
        ? <p><button type="button" data-row={`step-${stuck.at}`} data-aside="" onClick={() => openItem(`step-${stuck.at}`)} className={cn(linkClass, 'font-medium')}>第 {stuck.at} 步「{stuck.step}」</button>：這一步的 {tally(kindsOf(list), '件事')}，屋主照順序走到這裡就走不下去。</p>
        : <p>每一步都有東西可以走。還差的看下面每一步。</p>}</Fact>
      <Fact q="先做什麼">{first
        ? <><p><span className="text-muted-foreground">土豆姐（AI）的建議：</span><span className="font-medium">{first.do}</span>{first.steps.length > 0 && `（${steps(first.steps)}）`}。{first.why}</p>
          <p className="text-muted-foreground">{board.note!.principle && `排序的原則：${board.note!.principle}`}{stuck && !first.steps.includes(stuck.at) && <span className={stuck.rank ? undefined : 'text-warning'}>{stuck.rank ? `卡住的第 ${stuck.at} 步是擋住流程的，排第 ${stuck.rank}。` : `卡住的第 ${stuck.at} 步還沒有排進去。`}</span>}</p></>
        : <p className="text-muted-foreground">還沒有人寫先後順序。</p>}</Fact>
    </>
  );
}

/** 主控寫的判斷。句子是人寫的，狀態是算的；提到的事可以展開核對，對不起來的自己標出來。 */
function Note({ hours }: { hours: number }) {
  const { note } = board; const [open, setOpen] = useState(false);
  if (!note) return <Section title="現在的狀況"><p className="text-sm text-muted-foreground">還沒有人寫。上面的數字與結論是系統算的，照常可以看。</p></Section>;
  const late = hours > board.noteDays * 24;
  const off = note.refs.filter((r) => r.wrote);
  return (
    <section aria-labelledby="note" className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1"><h2 id="note" className="text-base font-medium">現在的狀況</h2>{note.draft && <Draft />}
        <p className={cn('text-sm', late ? 'text-destructive' : 'text-muted-foreground')}>{late ? `${clock(note.at)} 寫的，超過 ${board.noteDays} 天沒有更新，可能不是現況` : `土豆姐（AI）${clock(note.at)} 寫的`}</p></div>
      <p className="max-w-3xl text-sm leading-6 text-pretty">{note.text}</p>
      <Warn list={[...off.map((r) => `「${abilityById.get(r.id)!.name}」寫的時候是「${r.wrote}」，現在算出來是「${STATE[abilityById.get(r.id)!.state].label}」`), ...note.general]} />
      {note.refs.length > 0 && <>
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex h-7 w-fit items-center gap-1 rounded-md text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-foreground/70">{open ? <ChevronDownIcon aria-hidden="true" className="size-4" /> : <ChevronRightIcon aria-hidden="true" className="size-4" />}這段話提到 {note.refs.length} 件事，{off.length ? `${off.length} 件和現在算出來的不同` : '都和現在算出來的一樣'}</button>
        {open && <Rows>{note.refs.map((r) => { const a = abilityById.get(r.id)!; return <AbilityRow key={r.id} ability={a} open={false} onOpen={() => openItem(r.id)} />; })}</Rows>}
      </>}
    </section>
  );
}
const Warn = ({ list }: { list: string[] }) => list.map((w) => <p key={w} className="flex items-start gap-1.5 text-sm text-warning"><CircleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />{w}</p>);

/** 接下來先做哪幾段：順序與理由由主控寫，這裡另外照規則核對有沒有漏。每一段點開就是那幾件事的名字與現在還差什麼；第一段預設打開。 */
function Next({ open }: { open: string | null }) {
  const next = board.note?.next ?? []; const { stuck } = board;
  const [shut, setShut] = useState<Record<number, boolean>>({});
  if (!next.length) return null;
  const bugs = board.features.flatMap((f) => f.abilities).filter((a) => a.scope === 'owner' && a.gate.kind === 'bug');
  const out = (board.note?.bugsOut ?? []).map((id) => abilityById.get(id)!);
  return (
    <Section title="接下來先做" count="照先後；順序與理由是土豆姐（AI）寫的">
      <ol className="-mx-3 flex flex-col">{next.map((n, i) => {
        const list = n.items.map((id) => abilityById.get(id)!); const shown = !(shut[i] ?? i > 0);
        const here = stuck && n.steps.includes(stuck.at) ? board.path[stuck.at - 1] : null;
        // 這一段為什麼是這幾件：全部是有已知的錯的事時，說清楚有沒有收齊
        const allBugs = list.length > 0 && list.every((a) => a.gate.kind === 'bug');
        return (
          <li key={n.do} className="flex flex-col">
            <button type="button" aria-expanded={shown} onClick={() => setShut({ ...shut, [i]: shown })} className={cn(rowClass, 'flex items-start gap-3 px-3 py-2 text-sm')}>
              <span className="w-4 shrink-0 text-center font-medium">{i + 1}</span>
              <span className="flex min-w-0 flex-1 flex-col"><span><span className="font-medium">{n.do}</span><span className="ml-3 text-muted-foreground">{n.steps.length > 0 && `${steps(n.steps)}，`}{tally(kindsOf(list))}</span></span><span className="text-muted-foreground">{n.why}</span>
                {allBugs && <span className="text-muted-foreground">{out.length ? <span className="text-warning">屋主第一版有已知的錯的共 {bugs.length} 件，這一段收了 {list.length} 件；「{out.map((a) => a.name).join('」「')}」也有已知的錯，沒有排進任何一段。</span> : `屋主第一版有已知的錯的 ${bugs.length} 件都在這一段。`}</span>}
                {here && <span className="text-muted-foreground">卡住的第 {stuck!.at} 步共 {here.abilities.length} 件，要每一件都做得到才算通，現在 {here.kinds.can} 件。{stuck!.left.length > 0 && <span className="text-warning">這一步的「{stuck!.left.map((id) => abilityById.get(id)!.name).join('」「')}」還沒排進任何一段。</span>}</span>}
                <Warn list={n.warnings} /></span>
              {shown ? <ChevronDownIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-idle" /> : <ChevronRightIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-idle" />}
            </button>
            {shown && <ul className="mb-2 ml-7 flex flex-col">{list.map((a) => <AbilityRow key={a.id} ability={a} open={open === a.id} onOpen={() => openItem(a.id)} />)}</ul>}
          </li>);
      })}</ol>
    </Section>
  );
}

/** 壞了的事有期限：主控三天內修好或寫明原因，過期的留在最上面。不需要你做什麼。 */
function Bad({ scope, open, late }: { scope: ScopeKey; open: string | null; late: boolean }) {
  const list = board.scopes[scope].bad.filter((b) => b.late === late);
  const id = late ? 'bad-late' : 'bad';
  return list.length > 0 && (
    <section aria-labelledby={id} className={cn('flex flex-col gap-1', late && 'rounded-2xl border border-destructive px-5 py-4')}>
      <div className="flex min-h-8 flex-wrap items-baseline gap-x-2"><h2 id={id} className="text-base font-medium">{late ? '壞了，過期還沒修好' : '以前做得到，現在不行的'}</h2><p className="text-sm text-muted-foreground">土豆姐要在 {board.fixDays} 天內修好或寫明原因，你不用處理</p></div>
      <Rows>{list.map((b) => { const a = abilityById.get(b.id)!; const why = b.said ?? a.gate.blocks[0]?.text ?? a.short; return <li key={b.id}><button type="button" data-row={b.id} aria-current={open === b.id} onClick={() => openItem(b.id)} className={cn(rowClass, 'flex min-h-9 items-center gap-3 px-3 py-1.5 text-sm')}><KindMark kind={a.gate.kind} /><span className="w-36 shrink-0 truncate @3xl:w-44" title={a.text}>{a.name}</span><span className="min-w-0 flex-1 truncate text-muted-foreground" title={why ?? undefined}>{why}</span><span className={cn('shrink-0', b.late ? 'font-medium text-destructive' : 'text-muted-foreground')}>{b.late ? `過期 ${b.days - board.fixDays} 天` : b.days ? `第 ${b.days} 天` : '今天'}{b.late && !b.said && '，還沒說明'}</span></button></li>; })}</Rows>
    </section>
  );
}

/** 屋主這條路，照順序一步一列：幾件做得到、其餘差在哪、排第幾處理。 */
function Path({ open }: { open: string | null }) {
  const { stuck } = board; const next = board.note?.next ?? [];
  return (
    <Section title="屋主這條路" count={`${board.path.length} 步，照屋主會走的順序`}>
      <div aria-hidden="true" className="-mx-3 flex h-8 items-center gap-3 px-3 text-xs text-muted-foreground"><span className="w-4 shrink-0" /><span className="w-36 shrink-0 @3xl:w-44">哪一步</span><span className="w-20 shrink-0">做得到</span><span className="hidden w-24 shrink-0 @2xl:block">排第幾處理</span><span className="min-w-0 flex-1">其餘差在哪</span></div>
      <Rows>{board.path.map((p, i) => {
        const id = `step-${i + 1}`; const list = listOf(p); const here = stuck?.at === i + 1;
        const ranks = next.map((n, r) => (n.steps.includes(i + 1) ? r + 1 : 0)).filter(Boolean);
        return (
          <li key={p.step}>
            <button type="button" data-row={id} aria-current={open === id} onClick={() => openItem(id)} className={cn(rowClass, 'flex h-9 items-center gap-3 px-3 text-sm')}>
              <span className="w-4 shrink-0 text-center text-muted-foreground">{i + 1}</span>
              <span className="w-36 shrink-0 truncate @3xl:w-44">{p.step}</span>
              <span className="w-20 shrink-0 text-muted-foreground"><span className="text-foreground">{p.kinds.can}</span>/{list.length} 件</span>
              <span className="hidden w-24 shrink-0 text-muted-foreground @2xl:block">{ranks.length ? `第 ${ranks.join('、')}` : '還沒排'}</span>
              <span className="min-w-0 flex-1 truncate text-muted-foreground">{here && <span className="text-warning">卡在這一步　</span>}{list.length > p.kinds.can ? tally({ ...p.kinds, can: 0 }) : ''}</span>
            </button>
          </li>);
      })}</Rows>
    </Section>
  );
}

/** 有事等你決定：這是整頁唯一需要你動手的地方。 */
const Asks = () => (
  <Section title="等你決定" count={`${board.needsYou.length} 件，回覆土豆姐就好`}>
    <Rows>{board.needsYou.map((c, i) => <li key={c.title}><button type="button" data-row={`ask-${i + 1}`} onClick={() => openItem(`ask-${i + 1}`)} className={cn(rowClass, 'flex items-center gap-3 px-3 py-2 text-sm')}><span className="min-w-0 flex-1"><span className="block font-medium">{c.title}</span>{c.questions.map((q) => <span key={q.text} className="line-clamp-2 text-muted-foreground">{q.text}</span>)}</span><Go /></button></li>)}</Rows>
  </Section>
);

export function Overview({ open, scope, noteHours }: { open: string | null; scope: ScopeKey; noteHours: number }) {
  const s = board.scopes[scope];
  const all = board.features.flatMap((f) => f.abilities).filter((a) => a.scope === scope);
  // 自動走查讀不到時不寫 0 件，那會看起來像全部壞了
  const blind = Boolean(isBroken('acceptance') || isBroken('deploys'));
  const doing = workOf(all); const fixing = doing.filter((a) => a.work === 'fixing').length;
  const says = weekSays(s);
  const who = scope === 'owner' ? '屋主' : '使用者';
  const title = !s.total ? '這個範圍沒有讀到任何一件' : blind ? `這次無法確認能不能給${who}用` : s.can === s.total ? `可以給${who}用了` : `還不能給${who}用`;
  const ask = board.needsYou[0];
  return (
    <div className="@container flex flex-col gap-8">
      <div className="flex flex-col gap-6">
        <PageTitle title={title} description={`${s.name}共 ${s.total} 件事。${board.lastUpdate ? `示範站 ${clock(board.lastUpdate)} 更新的版本，看板 ${clock(board.takenAt)} 算的` : `看板 ${clock(board.takenAt)} 算的，不知道示範站是哪一版`}`}><ScopeSwitch scope={scope} /></PageTitle>
        {s.total > 0 && <dl aria-label="現在怎麼樣" className="flex flex-col gap-3 text-sm">
          <Fact q="做到哪">
            <p><span className="text-base font-semibold">{blind ? '這次無法確認' : s.can}</span>{!blind && ` / ${s.total} 件做得到`}{!blind && s.walk > 0 && `，另外 ${s.walk} 件做好了、只差在示範站走一次`}。</p>
            <Legend kinds={s.kinds} />
          </Fact>
          {scope === 'owner' && <Stuck />}
          <Fact q="等你決定">{ask ? <p><button type="button" data-row="ask-1" data-aside="" onClick={() => openItem('ask-1')} className={cn(linkClass, 'font-medium')}>{board.needsYou.length} 件</button>：{ask.title}{board.needsYou.length > 1 && ' 等'}</p>
            : <p className="text-muted-foreground">{!board.cardsRead ? '這次讀不到，不知道有沒有。請直接問土豆姐。' : board.cardsUnmarked ? `標明是這個專案的，沒有。另外有 ${board.cardsUnmarked} 件在等你、但沒寫是哪個專案，土豆姐要補。` : '現在沒有。'}</p>}</Fact>
          <Fact q="這 7 天"><p><button type="button" onClick={() => go('time')} className={cn(linkClass, !says.sure && 'font-medium')}>{says.text}</button></p>
            <p>{says.last ? <>最近一次退回：<button type="button" data-row={says.last.id} data-aside="" onClick={() => openItem(says.last!.id)} className={cn(linkClass, 'font-medium')}>{says.last.name}</button>，{says.last.text}</> : '留著的紀錄裡沒有任何一件退回過。'}</p>
            <p>正在做 {doing.length} 件{fixing > 0 && `，其中 ${fixing} 件在修已知的錯`}。<span className="text-muted-foreground">{strayNote(doing.length)}</span></p></Fact>
        </dl>}
      </div>
      <Bad scope={scope} open={open} late />
      {scope === 'owner' && <Next open={open} />}
      {scope === 'owner' && <Note hours={noteHours} />}
      {scope === 'owner' ? board.path.length > 0 && <Path open={open} />
        : <Section title="有哪些事" count={`${s.name} ${s.total} 件`}><RowsHead who /><Rows>{all.map((a) => <AbilityRow key={a.id} ability={a} open={open === a.id} onOpen={() => openItem(a.id)} />)}</Rows></Section>}
      <Bad scope={scope} open={open} late={false} />
      {board.needsYou.length > 0 && <Asks />}
      <p className="max-w-3xl text-xs text-muted-foreground">「做得到」只算在示範站現在這一版完整驗過、而且沒有已知的錯的：有畫面的事要從畫面走過，擋下錯誤與算數字的規則看自動檢查。信件與簡訊還沒有真的寄出。{s.draft > 0 && `這 ${s.draft} 句「誰能做什麼」都是草稿，還沒有請你看過。`}畫面好不好看另外算，目前沒有一件挑過。</p>
    </div>
  );
}
