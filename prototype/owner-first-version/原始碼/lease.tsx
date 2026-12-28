// 出租的流程頁：從找承租人到結清，同一個網址一路走完。另外兩頁是填租約，和補上登錄前就有的租約。
import type { DetailItem } from '@/components/reui/templates/DashboardDetailTemplate';
import { CircleCheckIcon, CircleDashedIcon, CircleDotIcon } from 'lucide-react';
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from '@/components/reui/official/ui/item';
import { DocRows, Grid, None, Pairs, Part, Tag, entryActs, putDoc } from './content';
import { FormBody, type FieldDef } from './form';
import { leaseActs, leaseNow, leaseStatus, splitNote, unpaidNote } from './lease-acts';
import { Basis } from './law';
import { EARLY, NO_END, OWN_WORD, R, daysTo, longTerm, mortgageOf, openEnded, renewFrom, termText, titleNo, waitOf, dueAll, afterDue, pending, splitsOf, staying, lastDue, addDays, addMonths, agentOf, amount, caseName, caseOf, cj, depositResult, depositState, holderName, label, oldOf, periodsOf, renewalOf, stepOf, type Case, type Entry, type State, type Step, type Values } from './store';
import { AskPart, SlipPart } from './tenant';
import { ConsentPart, SignPart } from './title';
import { markPairs, selling } from './title-acts';
import { ActButton, FormPage, Leave, More, PATH, Page, existingPath, houseOf, rentPath, useUi, yuan, type Status } from './ui';
import { toDate } from '../../asset-screens/原始碼/fields';

/* R.useOf 是規則函式，不是 React Hook */
/* eslint-disable react-hooks/rules-of-hooks */
const ICON = { done: CircleCheckIcon, current: CircleDotIcon, todo: CircleDashedIcon, error: CircleDotIcon };
/** 走到哪一步。樣子和詳情版型的項目列相同。 */
export const Steps = ({ items }: { items: readonly DetailItem[] }) => (
  <ItemGroup>
    {items.map((x) => {
      const Icon = ICON[x.tone];
      return (
        <Item key={x.id} role="listitem" size="sm" variant="outline">
          <ItemMedia variant="icon">
            <Icon aria-hidden />
          </ItemMedia>
          <ItemContent className="min-w-0">
            <ItemTitle>{x.title}</ItemTitle>
            {x.note && <ItemDescription className="line-clamp-none wrap-anywhere tabular-nums">{x.note}</ItemDescription>}
          </ItemContent>
          <ItemActions>
            <span className="text-muted-foreground">{x.meta}</span>
          </ItemActions>
        </Item>
      );
    })}
  </ItemGroup>
);
export const stepItem = (at: number, i: number, title: string, note: string): DetailItem => ({ id: title, title, note: at > i ? note : null, meta: at > i ? '完成' : at === i ? '現在' : '還沒', tone: at > i ? 'done' : at === i ? 'current' : 'todo' });

const ORDER: Record<Step, number> = { finding: 0, draft: 1, signing: 1, deposit: 2, waiting: 3, blocked: 3, handover: 3, checkin: 3, rescinding: 3, refund: 3, living: 4, owing: 4, settle: 5, closed: 6 };
function progress(s: State, c: Case): DetailItem[] {
  const at = ORDER[stepOf(s, c)];
  const dep = depositState(s, c);
  if (c.renewOf) return [stepItem(at || 1, 1, '談好條件並簽名', `${c.signedOn} 雙方都簽好了`), stepItem(at, 3, '續約開始', '')];
  return [stepItem(at, 0, '找承租人', c.who), stepItem(at, 1, '簽租約', `${c.signedOn} 雙方都簽好了`), ...(c.deposit === 0 ? [] : [stepItem(at, 2, '收押金', dep.held ? `${yuan(dep.held)}，${holderName(s, dep.list[0])}保管` : '')]), stepItem(at, 3, '交屋入住', '')];
}

const ROWS = 6;
function Rents({ c }: { c: Case }) {
  const ui = useUi();
  const { s } = ui;
  const agent = agentOf(s, c);
  const list = periodsOf(s, c).filter((p) => !s.transfer || p.due <= lastDue(s) || p.paid);
  // 期滿還沒決定續租：下一期還說不定，先不列
  const next = c.closedOn || c.movedOut || staying(s, c) ? undefined : list.find((p) => p.due > s.today);
  const rows = [...list.filter((p) => p.due <= s.today || p.paid), ...(next && !next.paid ? [next] : [])].reverse();
  if (!rows.length) return <None>還沒有要收的租金。</None>;
  const tag = (p: (typeof list)[number]): Status => (p.left < 0 ? { label: `多收了 ${yuan(-p.left)}`, tone: 'warning' } : p.left === 0 ? (p.waived ? { label: '不收了', tone: 'neutral' } : { label: '收到了', tone: 'success' }) : p.due > s.today ? { label: '還沒到', tone: 'neutral' } : pending(s, c, p) ? { label: p.paid ? '收了一部分，還沒決定續租' : '租期滿後的，還沒決定續租', tone: 'neutral' } : c.closedOn ? { label: '沒收齊', tone: 'neutral' } : p.due < s.today ? { label: p.paid ? `還欠 ${yuan(p.left)}，晚了 ${-daysTo(s, p.due)} 天` : `晚了 ${-daysTo(s, p.due)} 天`, tone: 'error' } : { label: p.paid ? '只收到一部分' : '今天要收', tone: 'warning' });
  return (
    <>
      <Grid
        head={['期間', '要付的日子', '狀況', '應收', '收到', '能做的事']}
        first={ROWS}
        unit="期"
        rows={rows.map((p) => {
          const got: Entry[] = s.entries.filter((e: Entry) => e.caseId === c.id && e.period === p.key && !R.voided(s, e));
          return { id: p.key, keep: p.due <= s.today && p.left > 0, cells: [`${p.from} 到 ${p.to}`, p.due, <Tag key="t" status={tag(p)} />, yuan(p.amount), p.paid ? yuan(p.paid) : '', got.length === 1 ? <More key="a" acts={entryActs(ui, got[0])} name={`${p.from.slice(0, 7)} 租金`} /> : null] };
        })}
      />
      {agent && <p className="text-muted-foreground">{cj(`${agent.from} 委託開始後到期的租金，由${agent.who}代收、代記，再交給你。`)}{dueAll(s, c).some((p) => p.due < agent.from) && '更早欠的由你自己收、自己記。'}</p>}
    </>
  );
}
/** 押金結清之後去了哪裡，由帳算出來。 */
function depositText(s: State, c: Case): string {
  const r = depositResult(s, c);
  if (!r) return `${yuan(c.deposit)}，${HOW[depositState(s, c).list.at(-1)!.at]}`;
  if (r.back === r.total) return `${yuan(r.total)}，全部退還`;
  const parts = ([['退還', r.back], ['抵租金', r.rent], ['扣修理費', r.fix], ['當補償', r.comp]] as const).filter(([, n]) => n);
  return `${yuan(r.total)}：${parts.map(([text, n]) => `${text} ${yuan(n)}`).join('、')}`;
}
const HOW: Record<string, string> = { agent: '', seller: '你保管', buyer: '已經交給買方', tenant: '已經退還', renewal: '轉到續約', offset: '拿去抵租金了' };
export const Log = ({ c }: { c: Case }) => (
  <Part title="經過">
    <ul className="flex flex-col gap-2">
      {[...(c.log ?? [])].reverse().map((x: { on: string; text: string }, i: number) => (
        <li key={i} className="flex gap-4">
          <span className="shrink-0 text-muted-foreground tabular-nums">{x.on}</span>
          <span className="wrap-anywhere">{x.text}</span>
        </li>
      ))}
    </ul>
  </Part>
);
export function CaseDocs({ c }: { c: Case }) {
  const ui = useUi();
  const { s } = ui;
  const docs = s.docs.filter((d: Case) => d.onId === c.id);
  return (
    <Part title="文件">
      {docs.length ? <DocRows docs={[...docs].reverse()} where={false} /> : <None>簽好之後，文件會放在這裡。</None>}
      {!s.transfer && c.stage === 'signed' && (
        <div>
          <More acts={[putDoc(ui, 'case', c.id)]} />
        </div>
      )}
    </Part>
  );
}

export function RentPage({ id }: { id: string }) {
  const ui = useUi();
  const { s } = ui;
  const c = caseOf(s, id)!;
  const step = stepOf(s, c);
  const now = leaseNow(ui, c);
  const dep = depositState(s, c);
  const lived = ['living', 'owing', 'settle', 'closed'].includes(step);
  const sold = !!s.transfer;
  const old = oldOf(s, c);
  const next = renewalOf(s, c);
  const pair = old ? { label: '看上一份租約', href: rentPath(old.id) } : null;
  // 賣掉之後只能看；已經搬走、錢還沒退的，和過戶以前送出、還在等承租人確認的，仍由你辦完
  const open = !sold || !!c.refusedOn || ['settle', 'refund'].includes(step) || !!waitOf(c) || (step === 'closed' && !!c.lateSettle);
  // 過戶以前欠的租金仍是你的，賣掉之後也能記收到
  const owed = sold && !open ? dueAll(s, c).reduce((t, p) => t + p.left, 0) : 0;
  // 收到了、還沒分給買方的
  const share = sold ? splitsOf(s).filter((x) => x.caseId === c.id && x.left > 0) : [];
  const shareText = share.map((x) => splitNote(s, x)).join('。');
  const after = sold && afterDue(s, c).length > 0;
  const beforeSum = dep.before.reduce((t, d) => t + d.amount, 0);
  return (
    <Page
      title={caseName(s, c)}
      status={leaseStatus(s, c)}
      parent={houseOf(s)}
      lead={owed ? { headline: `過戶以前的租金還有 ${yuan(owed)}沒收`, detail: `房子賣掉了，過戶以前到期的由你收，收到之後在這裡記。${unpaidNote(s, c, dueAll(s, c))}。${share.length ? `已經收到的，還有 ${yuan(share.reduce((t, x) => t + x.left, 0))}要交給買方。` : ''}${c.owedWhy ? `結清時寫的原因：${c.owedWhy}` : ''}` } : share.length && !open ? { headline: `收到的租金，有 ${yuan(share.reduce((t, x) => t + x.left, 0))}要交給買方`, detail: `${shareText}。交了之後，到交接清單記下來。` } : after && !open ? { headline: '租期滿後的錢，還沒記', detail: `租約到 ${c.to} 就滿了，對方還住著。過戶以前你收到的，在這裡記。${unpaidNote(s, c, afterDue(s, c))}。` } : sold && !open ? { headline: '房子賣掉了，這裡只能看', detail: c.stage === 'signed' ? '租約後來怎樣，在賣房那一頁看。' : '過戶時還沒簽完。要不要租，由買方和對方重新簽。' } : { headline: now.headline, detail: now.detail }}
      main={open ? now.main : owed ? leaseActs(ui, c).rent : share.length ? { label: '去交接清單', href: PATH.sale } : after ? leaseActs(ui, c).take : null}
      second={open ? [...(now.second ?? []).filter((a, i, all) => all.findIndex((b) => b.label === a.label) === i), ...(selling(s) ? [{ label: '回賣房頁', href: PATH.sale }] : []), ...(step === 'closed' && next && !now.second?.length ? [{ label: '看續約', href: rentPath(next.id) }] : [])] : share.length && !owed ? [] : [{ label: share.length ? '去交接清單' : '看賣掉的經過', href: PATH.sale }]}
      more={!open ? [] : [...(now.more ?? []), ...(pair ? [pair] : [])].filter((a, i, all) => all.findIndex((b) => b.label === a.label) === i)}
      skips={open ? now.skips : []}
      facts={
        c.from
          ? [
              { label: '承租人', value: c.who },
              { label: '租期', value: termText(c) },
              ...(c.paper ? [{ label: '這份紀錄', value: OWN_WORD }] : []),
              ...(c.movedOut && c.endedBy !== '續約' ? [{ label: '搬走', value: c.movedOut }] : []),
              { label: '每月租金', value: yuan(c.rent) },
              { label: '押金', value: beforeSum ? `${yuan(beforeSum)}，${holderName(s, dep.before[0])}保管，還記在上一份租約` : !c.deposit && !depositResult(s, c) ? '不收' : dep.held ? `${yuan(dep.held)}，${holderName(s, dep.list.find((d) => d.held)!)}保管` : (lived || c.rescindedOn) && (dep.list.length || depositResult(s, c)) ? depositText(s, c) : `${yuan(c.deposit)}，${old && !lived ? '開始時從上一份轉來' : '還沒收'}` },
              ...(c.comp ? [{ label: '另外補償', value: yuan(c.comp) }] : []),
            ]
          : []
      }
    >
      {open && !!now.others?.length && (
        <Part title="還有這些事">
          <ItemGroup>
            {now.others.map((m) => (
              <Item key={m.kind} role="listitem" size="sm" variant="outline">
                <ItemContent className="min-w-0">
                  <ItemTitle>{m.headline}</ItemTitle>
                  <ItemDescription className="line-clamp-none tabular-nums">{m.detail}</ItemDescription>
                </ItemContent>
                <ItemActions>
                  {(m.second ?? []).map((a) => (
                    <ActButton key={a.label} act={a} />
                  ))}
                  {m.main && <ActButton act={m.main} />}
                </ItemActions>
              </Item>
            ))}
          </ItemGroup>
        </Part>
      )}
      {(lived || c.stage === 'signed') && !c.closedOn && !c.rescindedOn && !sold && <MortgagePart c={c} />}
      <AskPart c={c} />
      <SlipPart c={c} />
      <ConsentPart c={c} />
      <SignPart c={c} />
      {!lived && step !== 'refund' && (
        <Part title="進度">
          <Steps items={progress(s, c)} />
        </Part>
      )}
      {lived && (
        <Part title="每月租金">
          <Rents c={c} />
        </Part>
      )}
      {(lived || c.stage === 'signed' || c.rescindedOn) && <CaseDocs c={c} />}
      {(c.log ?? []).length > 0 && <Log c={c} />}
    </Page>
  );
}

/** 房子有抵押時：這份租約在抵押之前還是之後，結果不同（民法第 866 條、強制執行法第 98 條）。 */
function MortgagePart({ c }: { c: Case }) {
  const { s } = useUi();
  const m = mortgageOf(s);
  if (!m || (s.mortgageCleared && s.mortgageCleared <= s.today)) return null;
  const after = c.signedOn >= m.on;
  return (
    <Part title="抵押和這份租約" foot={<Basis of={['mortgage']} />}>
      <p>{after ? `抵押 ${m.on} 就登記了，這份租約 ${c.signedOn} 才簽。之後房子如果被拍賣，這份租約可能被法院解除。` : `這份租約 ${c.signedOn} 就簽了，比 ${m.on} 登記的抵押早。之後房子如果被拍賣，租約不會因為這筆抵押被解除。`}</p>
    </Part>
  );
}

/** 租約全文：簽名前後都能看、能列印。原型只列出填過的內容。 */
export function LeaseTextPage({ id }: { id: string }) {
  const { s } = useUi();
  const c = caseOf(s, id)!;
  const t = s.title;
  return (
    <Page title="租約全文" parent={{ label: caseName(s, c), href: rentPath(id) }} lead={{ headline: cj(`${label(s, c.units)}，${c.who}`), detail: '印出來，或選「另存為 PDF」下載。原型只列出你填的內容；正式系統會帶入政府公告的契約書全文。' }} main={{ label: '列印／下載', run: () => window.print() }}>
      <Part title="雙方">
        <Pairs items={[['出租人', s.asset.claim], ['承租人', c.who], ['承租人 Email', c.email || '沒有，用紙本']]} />
      </Part>
      <Part title="房屋">
        <Pairs items={[['地址', s.asset.address], ['租哪裡', label(s, c.units)], ['建號', titleNo(s.asset)], ...markPairs(s).filter(([k]) => !['附屬建物', '共有部分'].includes(k))]} />
      </Part>
      <Part title="租期與錢">
        <Pairs items={[['租期', termText(c)], ['每月租金', yuan(c.rent)], ['押金', c.deposit ? yuan(c.deposit) : '不收'], ['每月哪天付', `${Number(c.from.slice(8))} 日`]]} />
      </Part>
      <Part title="第 14 條：提早結束">
        <p>{c.early ? EARLY[c.early as keyof typeof EARLY] : '沒有寫'}</p>
      </Part>
      <Part title="他項權利與查封" foot={<Basis of={['mortgage']} />}>
        <p>{t.limits.length ? `有。${c.limitsText ?? R.limits(s)}` : '沒有。'}</p>
      </Part>
      <Part title="審閱期">
        <p>承租人至少有 3 天可以帶回去看，再決定簽不簽。</p>
      </Part>
      <Part title="簽名">
        <div className="grid gap-8 sm:grid-cols-2">
          {[['出租人', s.asset.claim], ['承租人', c.who]].map(([role, name]) => (
            <dl key={role} className="flex break-inside-avoid flex-col gap-4">
              {/* 名字寫在左邊，線上留白給人簽 */}
              <div className="flex h-16 items-end border-b border-foreground pb-1">
                <dt>{`${role}簽名`}</dt>
                <dd className="text-muted-foreground">{`（${name}）`}</dd>
              </div>
              <div className="flex h-10 items-end justify-between border-b border-foreground pb-1">
                <dt>簽約日期</dt>
                <dd className="text-muted-foreground">年　　　月　　　日</dd>
              </div>
            </dl>
          ))}
        </div>
      </Part>
    </Page>
  );
}

/* ---------- 填租約 ---------- */
const oneYear = (from: string) => addDays(addMonths(from, 12), -1);
/** 開始日填好時，先帶一年的結束日；自己改過就不再動它。 */
export const fillYear = (v: Values, changed: string): Values => {
  const from = toDate(v.from ?? '');
  return changed === 'from' && from && (!v.to || v.to === v.autoTo) ? { ...v, to: oneYear(from), autoTo: oneYear(from) } : v;
};
export const yearHint = (v: Values) => (v.to && v.to === v.autoTo ? '先幫你填滿一年，可以改。' : undefined);

/** 這幾個單位最早哪天能開始租，和卡在哪一個。 */
function earliest(s: State, c: Case): { day: string; why: string; stuck?: string } {
  const old = oldOf(s, c);
  if (old && (openEnded(s, old) || staying(s, old))) return { day: renewFrom(s, old), why: `原本的租金算到 ${addDays(renewFrom(s, old), -1)}` };
  if (old) return { day: addDays(old.to, 1), why: `上一份租到 ${old.to}` };
  return c.units
    .map((u: string) => {
      const x = R.useOf(s, u);
      const where = label(s, [u]);
      if (x.kind === 'leased' && x.to === NO_END) return { day: NO_END, why: '', stuck: cj(`${where}租給${x.who}，沒有期限。要先記下${x.who}住到哪天。`) };
      if (x.kind === 'leased') return { day: addDays(x.to, 1), why: cj(`${where}租給${x.who}到 ${x.to}`) };
      const out = s.cases.find((o: Case) => o.type === 'lease' && o.units.includes(u) && o.movedOut >= s.today);
      if (out) return { day: addDays(out.movedOut, 1), why: cj(`${where}${out.who} ${out.movedOut} 才搬走`) };
      if (x.kind === 'lend' && x.to === NO_END) return { day: NO_END, why: '', stuck: cj(`${where}借給${x.who}，沒有定到哪天。要先記下${x.who}搬走。`) };
      if (x.kind === 'lend') return { day: addDays(x.to, 1), why: cj(`${where}借給${x.who}到 ${x.to}`) };
      return { day: s.today, why: '已經過去的日子不能選' };
    })
    .reduce((a: { day: string }, b: { day: string }) => (b.day > a.day ? b : a));
}
const RENT_FIELDS = (hint = '最多兩個月租金。不收就填 0。') => ({
  legend: '租金與押金',
  fields: [
    { id: 'rent', label: '每月租金（元）', kind: 'money', half: true, placeholder: '例如：18000' },
    { id: 'deposit', label: '押金（元）', kind: 'money', half: true, zero: true, missing: '還沒填押金。不收就填 0。', placeholder: '例如：36000', hint },
  ] as const,
});
const NOTARY: FieldDef = {
  id: 'notarized',
  label: '租約有沒有公證',
  kind: 'select',
  optional: true,
  options: [
    { value: 'no', label: '沒有公證' },
    { value: 'yes', label: '有公證' },
  ],
  hint: '五年以上或沒有期限的租約，沒有公證的話，房子賣掉時買方可以不接。沒選就當作沒有。',
};
const tooMuch = (v: Values) => (amount(v.deposit) > amount(v.rent) * 2 ? `押金最多兩個月租金，也就是 ${yuan(amount(v.rent) * 2)}。` : '');

export function TermsPage({ id }: { id: string }) {
  const { s, store, set, act } = useUi();
  const c = caseOf(s, id)!;
  const old = oldOf(s, c);
  const saved: Values = c.from ? { who: c.who, email: c.email ?? '', from: c.from, to: c.to, rent: String(c.rent), deposit: String(c.deposit), early: c.early ?? '', notarized: c.notarized ? 'yes' : 'no' } : old ? fillYear({ email: old.email ?? '', from: openEnded(s, old) || staying(s, old) ? (renewFrom(s, old) > s.today ? renewFrom(s, old) : s.today) : s.today > old.to ? s.today : addDays(old.to, 1), rent: String(old.rent), deposit: String(old.deposit), early: old.early ?? '' }, 'from') : {};
  const v = store.forms[id] ?? saved;
  const free = earliest(s, c);
  const where = label(s, c.units);
  return (
    <FormPage title={old ? '填寫續約' : '填寫租約'} text={cj(old ? `${where}，${c.who}。已經帶入現在的條件，改要變的就好。` : `${where}。把和承租人談好的內容填進來。寄出簽名之前都可以改。`)} parent={houseOf(s)}>
      <FormBody
        name={old ? '填寫續約' : '填寫租約'}
        value={v}
        onValue={(next) => set({ ...store, forms: { ...store.forms, [id]: next } })}
        fill={fillYear}
        groups={[
          {
            legend: '承租人',
            fields: [...(old ? [] : [{ id: 'who', label: '承租人姓名', kind: 'text', placeholder: '例如：周小姐' } as const]), { id: 'email', label: '承租人 Email', kind: 'email', optional: true, placeholder: '例如：name@example.com', hint: '簽名、點交確認和收據都寄到這裡。沒有就留空，改用紙本。' }],
          },
          {
            legend: '租期',
            fields: [
              { id: 'from', label: '開始日', kind: 'date', half: true },
              { id: 'to', label: '結束日', kind: 'date', half: true, hint: yearHint },
            ],
          },
          // 五年以上才問公證：沒公證的，賣掉時買方可以不接
          { fields: [{ ...NOTARY, show: (x) => !!toDate(x.from ?? '') && !!toDate(x.to ?? '') && longTerm(toDate(x.from) || '', toDate(x.to) || '') }] },
          RENT_FIELDS(old ? '變多會請你補收，變少會請你退還差額。最多兩個月租金。' : undefined),
          {
            legend: '租約第 14 條',
            fields: [
              {
                id: 'early',
                label: '租期還沒到，一方能不能自己提早結束',
                kind: 'radio',
                missing: '還沒選能不能提早結束。',
                options: [
                  { value: 'yes', label: EARLY.yes, note: '通常要提前一個月說' },
                  { value: 'no', label: EARLY.no },
                ],
              },
            ],
          },
        ]}
        check={(x) => ({ from: free.stuck ? free.stuck : x.from < free.day ? `${free.why}。請選 ${free.day} 或之後的日期。` : '', to: x.to < x.from ? `結束日比開始日早。請選 ${x.from} 之後的日期。` : '', deposit: tooMuch(x) })}
        ok="存好，下一步"
        cancel={<Leave href={rentPath(id)} />}
        go={(x) => act([{ type: 'terms', id, who: x.who ?? c.who, email: x.email, from: x.from, to: x.to, rent: amount(x.rent), deposit: amount(x.deposit), early: x.early, notarized: x.notarized }], '', rentPath(id))}
      />
    </FormPage>
  );
}

const ended = (s: State, v: Values) => !!toDate(v.to ?? '') && toDate(v.to)! < s.today && !(v.written === 'no' && overYear(v));
const overYear = (v: Values) => !!toDate(v.from ?? '') && !!toDate(v.to ?? '') && addMonths(toDate(v.from)!, 12) <= toDate(v.to)!;
const endHint = (s: State) => (v: Values) => (v.written === 'no' && overYear(v) ? '超過一年又沒有寫下來，法律上當作沒有期限的租約。' : ended(s, v) ? '這一天已經過了。對方還住著的話，請回答下面這一題。' : '沒有說好到哪天，就空著，會記成沒有期限的租約。');
/** 登錄以前就有承租人：把現在的租約補進來。 */
export function ExistingPage({ unit }: { unit: string }) {
  const { s, store, set, act } = useUi();
  const key = `existing-${unit}`;
  const where = label(s, [unit]);
  return (
    <FormPage title="補上現在的租約" text={cj(`${where}已經有承租人。照手上的租約填，不用重新簽，以前收過的租金不用補。這是你自己填的紀錄，承租人沒有確認，也不會改變你們原本的約定。`)} parent={houseOf(s)}>
      <FormBody
        name="補上現在的租約"
        value={store.forms[key] ?? { written: 'yes' }}
        onValue={(next) => set({ ...store, forms: { ...store.forms, [key]: next } })}
        groups={[
          {
            legend: '承租人',
            fields: [
              { id: 'who', label: '承租人姓名', kind: 'text', placeholder: '例如：周小姐' },
              { id: 'email', label: '承租人 Email', kind: 'email', optional: true, placeholder: '例如：name@example.com', hint: '以後的點交確認和續約會寄到這裡。沒有就留空，改用紙本。' },
              {
                id: 'written',
                label: '租約有沒有寫下來',
                kind: 'select',
                options: [
                  { value: 'yes', label: '有寫下來' },
                  { value: 'no', label: '沒有，口頭說好' },
                ],
              },
              { id: 'file', label: '租約的檔案', kind: 'file', optional: true, show: (x) => x.written !== 'no' },
            ],
          },
          {
            legend: '租期',
            fields: [
              { id: 'from', label: '開始日', kind: 'date', half: true, hint: (x) => ((toDate(x.from ?? '') || '9') < '2018-06-27' ? '2018-06-27 以前簽的，租賃住宅條例的有些規定可能不適用。' : undefined) },
              { id: 'to', label: '結束日', kind: 'date', half: true, optional: true, hint: endHint(s) },
              {
                id: 'against',
                label: '租期滿了，對方還住著。你有沒有馬上告訴對方不續租？',
                kind: 'radio',
                missing: '還沒選有沒有告訴對方不續租。',
                options: [
                  { value: 'no', label: '沒有，或不確定', note: '可能已經變成沒有期限的租約。存好之後，再決定要不要續租' },
                  { value: 'yes', label: '有，也留了紀錄', note: '例如訊息、信件或存證信函，看得到日期' },
                ],
                show: (x) => ended(s, x),
              },
              { id: 'askedOn', label: '哪一天告訴對方的', kind: 'date', hint: '法律沒有寫幾天內才算馬上。離到期越久，越可能不算。', show: (x) => ended(s, x) && x.against === 'yes' },
              { ...NOTARY, show: (x) => x.written !== 'no' && !!toDate(x.from ?? '') && (!(x.to ?? '').trim() || !!toDate(x.to)) && longTerm(toDate(x.from) || '', toDate(x.to ?? '') || '') },
            ],
          },
          {
            ...RENT_FIELDS(),
            fields: [
              ...RENT_FIELDS().fields.map((f) => (f.id === 'deposit' ? { ...f, hint: (x: Values) => (tooMuch(x) ? '超過兩個月租金。法律上限是兩個月，多的部分承租人可以拿來抵房租。這裡先照實填。' : '填現在在你手上的金額。沒有就填 0。') } : f)),
              { id: 'recordFrom', label: '從哪一天開始的租金要記在這裡', kind: 'date', optional: true, hint: '空著就從下一次收租開始。更早還沒收到的也想記，就填那一期開始的日子。' },
            ],
          },
        ]}
        check={(x) => ({ from: x.from > s.today ? `這裡補已經開始的租約。還沒開始的，請回去按「出租」。` : '', to: x.to && x.to < x.from ? `結束日比開始日早。請選 ${x.from} 之後的日期。` : '', askedOn: x.askedOn > s.today ? `今天是 ${s.today}，還沒到這一天。` : '', recordFrom: x.recordFrom && x.recordFrom < x.from ? `租約 ${x.from} 才開始。` : '' })}
        ok="存好"
        cancel={<Leave href={PATH.house} label="先不補" />}
        go={(x) => {
          // 登錄時說好幾個單位都有承租人，一個補完接著補下一個
          const rest = s.units.map((u: Case) => u.id).filter((u: string) => u !== unit && store.forms.who?.[`${u}-kind`] === 'leased' && R.useOf(s, u).kind === 'none');
          return act([{ type: 'existing', unit, who: x.who, email: x.email, from: x.from, to: x.to, rent: amount(x.rent), deposit: amount(x.deposit), file: x.written === 'no' ? '' : x.file, written: x.written, notarized: x.notarized, ...(ended(s, x) ? { against: x.against, askedOn: x.askedOn } : {}), recordFrom: x.recordFrom }], cj(`${where}的租約補好了。`), rest[0] ? existingPath(rest[0]) : PATH.house);
        }}
      />
    </FormPage>
  );
}
