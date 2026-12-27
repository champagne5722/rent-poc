// 一件出租：進度頁與「填寫租約」表單。沿用上一份，只把寫死的 2 樓換成這一件的單位。
import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { PencilIcon, Undo2Icon } from 'lucide-react';
import { PageShell } from '@/components/reui/blocks/sidebar-07/page-shell';
import DashboardDetailTemplate, { type DetailItem } from '@/components/reui/templates/DashboardDetailTemplate';
import { Alert, AlertTitle } from '@/components/reui/official/ui/alert';
import { Button } from '@/components/reui/official/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/reui/official/ui/dialog';
import { FieldGroup, FieldLegend, FieldSeparator, FieldSet } from '@/components/reui/official/ui/field';
import { R, amount, canStepBack, caseName, caseOf, cj, collect, depositOf, label, moveIn, receivedOn, saveTerms, send, setTerms, stepBack, stepOf, termsOf, type Lease, type Step, type Store, type Terms } from './store';
import { PATH, SIDEBAR, ConfirmAction, WaitingSkip, daysTo, depositText, leaseStatus, termsPath, rentPath, useRetype, yuan } from './ui';
import { BAD_DATE, DateField, OneField, toDate } from '../../asset-screens/原始碼/fields';
import { go } from '../../asset-screens/原始碼/next-shim';

interface PageProps {
  /** 哪一件出租。 */
  id: string;
  store: Store;
  onChange: (next: Store) => void;
}

const parentOf = (store: Store) => ({ label: store.state.asset.name, href: PATH.asset });

function Collect({ id, store, onChange }: PageProps) {
  const c = caseOf(store.state, id);
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState(store.state.today);
  const retype = useRetype();
  const [error, setError] = useState('');
  const change = (text: string) => {
    // 離開欄位時內容沒變，錯誤要留著
    if (text !== date) setError('');
    setDate(text);
  };
  const early = toDate(date) !== '' && toDate(date) < c.signedOn;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setDate(store.state.today);
        setError('');
      }}
    >
      <DialogTrigger asChild>
        <Button>記下收到押金</Button>
      </DialogTrigger>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>記下收到押金</DialogTitle>
          <DialogDescription>
            {c.who}交來的押金 {yuan(c.deposit)}，由你保管，退租時要還。
          </DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            const today = store.state.today;
            const day = toDate(date);
            const why = !date.trim() ? '還沒填哪一天收到。' : !day ? BAD_DATE : day > today ? `今天是 ${today}，還沒到這一天。請填真的收到錢的日期。` : '';
            const r = why ? null : collect(store, id, day);
            if (!r || r.blocked) {
              if (day) setDate(day);
              setError(why || r!.blocked);
              document.getElementById('received')?.focus();
              return;
            }
            setOpen(false);
            onChange(r.store);
          }}
        >
          <DateField {...retype} id="received" label="哪一天收到" value={date} error={error} hint={early ? `這天比簽約日 ${c.signedOn} 早。真的是先收到押金的話，可以直接記下來。` : undefined} onText={change} onDone={change} />
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                取消
              </Button>
            </DialogClose>
            <Button type="submit">記下來</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const ORDER: readonly Step[] = ['finding', 'draft', 'signing', 'deposit', 'handover', 'done'];

function progressItems(store: Store, c: Lease): DetailItem[] {
  const s = store.state;
  const now = stepOf(s, c) === 'waiting' ? 'handover' : stepOf(s, c);
  const at = ORDER.indexOf(now);
  const item = (id: Step, title: string, doneNote: string, last: Step = id): DetailItem => {
    const done = at > ORDER.indexOf(last);
    const current = !done && at >= ORDER.indexOf(id);
    return { id, title, note: done ? doneNote : null, meta: done ? '完成' : current ? '現在' : '還沒', tone: done ? 'done' : current ? 'current' : 'todo' };
  };
  const paid = depositOf(s, c);
  return [
    item('finding', '找房客', `${c.who}`),
    item('draft', '簽租約', `${c.signedOn} 雙方都簽好了`, 'signing'),
    ...(c.deposit === 0 ? [] : [item('deposit', '收押金', paid ? depositText(s, c) : '')]),
    item('handover', '交屋入住', `${c.movedIn} 入住`),
  ];
}

export function RentPage({ id, store, onChange }: PageProps) {
  const s = store.state;
  const c = caseOf(s, id);
  const step = stepOf(s, c);
  const where = label(s, c.units);
  const email = termsOf(store, id).email;
  const terms = c.from ? [`房客：${c.who}`, `租期：${c.from} 到 ${c.to}`, `每月租金：${yuan(c.rent)}`, `押金：${c.deposit ? yuan(c.deposit) : '不收'}`, `寄到：${email}`] : [];
  const lead: Record<Step, { headline: string; detail: string }> = {
    finding: { headline: '找到房客了嗎？', detail: '談好租金和租期之後，按「填寫租約」。還在找的話，可以先離開，之後再回來。' },
    draft: { headline: '租約寫好了，請你簽名', detail: `先看過下面的內容，要改就按「修改租約」。你簽名之後，租約會寄到 ${email}，請${c.who}簽。` },
    signing: { headline: `你簽好了，等${c.who}簽名`, detail: `租約已經寄到 ${email}。對方簽好後，這裡會自動變成下一步。` },
    deposit: { headline: `租約簽好了，向${c.who}收押金`, detail: `押金 ${yuan(c.deposit)}。收到錢之後，按「記下收到押金」。` },
    waiting: { headline: `等到 ${c.from} 交屋`, detail: '現在不用做什麼。到那天再回來記下入住。' },
    handover: { headline: cj(`可以把${where}交給${c.who}了`), detail: '一起看過屋況、交了鑰匙之後，按「記下入住」。' },
    done: { headline: cj(`${c.who}住在${where}`), detail: `租到 ${c.to}，還有 ${daysTo(s, c.to)} 天。` },
  };
  const primary = {
    finding: (
      <Button asChild>
        <Link href={termsPath(id)}>填寫租約</Link>
      </Button>
    ),
    draft: <ConfirmAction label="簽名並寄出" title={`簽名，並把租約寄給${c.who}？`} description="寄出後，內容就不能直接改了。" lines={terms} confirm="簽名並寄出" onConfirm={() => onChange(send(store, id))} />,
    signing: <WaitingSkip store={store} lease={c} onChange={onChange} />,
    deposit: <Collect id={id} store={store} onChange={onChange} />,
    waiting: <WaitingSkip store={store} lease={c} onChange={onChange} />,
    handover: (
      <ConfirmAction
        label="記下入住"
        title={cj(`${c.who}今天入住${where}？`)}
        description={`日期會記成今天，${s.today}。請確認屋況看過了，鑰匙也交了。`}
        confirm="記下入住"
        onConfirm={() => {
          onChange(moveIn(store, id));
          go(PATH.asset);
        }}
      />
    ),
    done: null,
  }[step];
  // 退回上一步：回到上一個畫面的樣子。會撤銷已完成紀錄的，先說清楚會改變什麼
  const goBack = () => {
    onChange(stepBack(store, id));
    if (step === 'finding') go(PATH.asset);
    if (step === 'draft') go(termsPath(id));
  };
  const paid = depositOf(s, c);
  const undo =
    step === 'finding'
      ? { title: cj(`先不出租${where}？`), description: cj(`這件事會拿掉，填過的租約內容也會清掉。${where}現在的狀況不變。`), confirm: '先不出租', cancel: '繼續找房客' }
      : step === 'signing'
      ? { title: `把寄給${c.who}的租約收回來？`, description: `收回後${c.who}就不能簽這一份。你可以改內容，再寄一次。`, confirm: '收回租約' }
      : step === 'done'
        ? { title: `取消${c.who}的入住紀錄？`, description: cj(`${c.movedIn} 的入住紀錄和點交紀錄會拿掉，${where}變回「已簽約，還沒入住」。租約和押金不變。`), confirm: '取消入住紀錄' }
        : paid
          ? { title: '取消收到押金的紀錄？', description: cj(`${receivedOn(s, paid)} 收到的 ${yuan(paid.amount)}會從現金帳拿掉，${where}變回等你收押金。租約不變。`), confirm: '取消押金紀錄' }
          : null;
  const backButton = !canStepBack(store, c) ? null : undo ? (
    <ConfirmAction outline icon={<Undo2Icon data-icon="inline-start" />} label={step === 'finding' ? '先不出租' : '退回上一步'} {...undo} onConfirm={goBack} />
  ) : (
    <Button variant="outline" onClick={goBack}>
      <PencilIcon data-icon="inline-start" />
      修改租約
    </Button>
  );
  return (
    <DashboardDetailTemplate
      title={caseName(s, c)}
      status={leaseStatus(s, c)}
      sidebar={SIDEBAR}
      parent={parentOf(store)}
      actionNode={
        <div className="flex flex-wrap items-center gap-2">
          {backButton}
          {primary}
        </div>
      }
      lead={{ ...lead[step], link: step === 'done' ? { label: `回到${s.asset.name}`, href: PATH.asset } : undefined }}
      facts={
        c.from
          ? [
              { label: '房客', value: c.who },
              { label: '租期', value: `${c.from} 到 ${c.to}` },
              { label: '每月租金', value: yuan(c.rent) },
              { label: '押金', value: c.deposit ? yuan(c.deposit) : '不收' },
            ]
          : []
      }
      sections={[{ id: 'progress', title: '進度', block: { kind: 'items', items: progressItems(store, c) } }]}
    />
  );
}

type Errors = Partial<Record<keyof Terms, string>>;
const FIELDS: readonly (keyof Terms)[] = ['who', 'email', 'from', 'to', 'rent', 'deposit'];
const oneYear = (from: string): string => R.addDays(R.addYears(from, 1), -1);

const EMAIL = /^[^@\s,;]+@[^@\s,;]+\.[^@\s,;.]+$/;

/** 這幾個單位最早哪天能開始租，和卡在哪一個。自己住的從今天起都可以。 */
function earliest(store: Store, c: Lease): { day: string; why: string } {
  const s = store.state;
  return c.units
    .map((u: string) => {
      const use = R.useOf(s, u);
      if (use.kind === 'leased') return { day: R.addDays(use.to, 1), why: cj(`${label(s, [u])}租給${use.who}到 ${use.to}`) };
      if (use.kind === 'empty') return { day: use.from, why: cj(`${label(s, [u])}從 ${use.from} 起才空出來`) };
      return { day: s.today, why: cj(`${label(s, [u])}現在你自己住，最早從今天開始`) };
    })
    .reduce((a: { day: string }, b: { day: string }) => (b.day > a.day ? b : a));
}

function check(store: Store, c: Lease, v: Terms): Errors {
  const e: Errors = {};
  const free = earliest(store, c);
  if (!v.who.trim()) e.who = '還沒填房客姓名。';
  if (!v.email.trim()) e.email = '還沒填房客 Email。租約要寄到這裡。';
  else if (!EMAIL.test(v.email.trim())) e.email = 'Email 格式不對，要像 name@example.com。';
  const from = toDate(v.from);
  const to = toDate(v.to);
  if (!v.from.trim()) e.from = '還沒填開始日。';
  else if (!from) e.from = BAD_DATE;
  else if (from < free.day) e.from = `${free.why}。請選 ${free.day} 或之後的日期。`;
  if (!v.to.trim()) e.to = '還沒填結束日。';
  else if (!to) e.to = BAD_DATE;
  else if (from && to < from) e.to = `結束日比開始日早。請選 ${from} 之後的日期。`;
  const rent = amount(v.rent);
  const deposit = amount(v.deposit);
  if (!v.rent.trim()) e.rent = '還沒填每月租金。';
  else if (!Number.isInteger(rent) || rent <= 0) e.rent = '請填大於 0 的數字，例如 18000。';
  if (!v.deposit.trim()) e.deposit = '還沒填押金。不收就填 0。';
  else if (!Number.isInteger(deposit) || deposit < 0) e.deposit = '請填數字，例如 36000。不收就填 0。';
  // 正式系統已有的規則（src/lib/listings/input.ts）：押金不得超過兩個月租金
  else if (!e.rent && deposit > rent * 2) e.deposit = `押金最多兩個月租金，也就是 ${yuan(rent * 2)}。`;
  return e;
}

export function TermsPage({ id, store, onChange }: PageProps) {
  const c = caseOf(store.state, id);
  // 填到一半的內容跟著狀態走：離開再回來，不用重填
  const v = termsOf(store, id);
  const setV = (terms: Terms) => onChange(setTerms(store, id, terms));
  const [errors, setErrors] = useState<Errors>({});
  const [failure, setFailure] = useState('');
  const [filledYear, setFilledYear] = useState(false);

  const type = (name: keyof Terms, text: string) => {
    const next = { ...v, [name]: text };
    setV(next);
    setFailure('');
    if (name === 'to') setFilledYear(false);
    // 輸入中只清掉已經改好的錯誤，不提早出新的
    const now = check(store, c, next);
    setErrors((prev) => Object.fromEntries(Object.entries(prev).filter(([k]) => now[k as keyof Terms])));
  };
  /** 離開欄位，或在月曆選好一天。 */
  const done = (name: keyof Terms, text: string) => {
    let next = { ...v, [name]: text };
    if (name === 'to' && text !== v.to) setFilledYear(false);
    if (name === 'from' && text && !check(store, c, next).from && (!v.to || filledYear)) {
      next = { ...next, to: oneYear(text) };
      setFilledYear(true);
    }
    setV(next);
    const now = check(store, c, next);
    setErrors((prev) => Object.fromEntries([...new Set([...Object.keys(prev), name])].map((k) => [k, now[k as keyof Terms]]).filter(([, m]) => m)));
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const found = check(store, c, v);
    setErrors(found);
    const first = FIELDS.find((f) => found[f]);
    if (first) {
      document.getElementById(first)?.focus();
      return;
    }
    const r = saveTerms(store, id, { ...v, email: v.email.trim(), from: toDate(v.from), to: toDate(v.to) });
    if (r.blocked) {
      setFailure(r.blocked);
      return;
    }
    onChange(r.store);
    go(rentPath(id));
  };
  const field = (name: keyof Terms) => ({ id: name, value: v[name], error: errors[name], onChange: (e: React.ChangeEvent<HTMLInputElement>) => type(name, e.target.value), onBlur: () => done(name, v[name]) });
  const retype = useRetype();
  const day = (name: 'from' | 'to') => ({ ...retype, id: name, value: v[name], error: errors[name], onText: (text: string) => type(name, text), onDone: (text: string) => done(name, text) });

  // 麵包屑至多三層：這頁放「不動產 › 房子」，回那一件出租用「先離開」
  return (
    <PageShell sidebar={SIDEBAR} parent={parentOf(store)} title="填寫租約" template="form">
      <div className="@container/main flex w-full max-w-3xl flex-1 flex-col gap-6">
        <div data-slot="page-heading" className="flex flex-col gap-1">
          <h1 className="text-2xl font-semibold tracking-tight">填寫租約</h1>
          <p className="text-muted-foreground">{label(store.state, c.units)}。把和房客談好的內容填進來。寄出簽名之前都可以改。</p>
        </div>
        <form noValidate aria-label="填寫租約" onSubmit={submit} className="flex flex-col gap-6">
          <FieldGroup>
            <FieldSet>
              <FieldLegend>房客</FieldLegend>
              <OneField {...field('who')} label="房客姓名" placeholder="例如：周小姐" />
              <OneField {...field('email')} label="房客 Email" type="email" placeholder="例如：name@example.com" hint="租約會寄到這裡，請房客簽名。" />
            </FieldSet>
            <FieldSeparator />
            <FieldSet>
              <FieldLegend>租期</FieldLegend>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <DateField {...day('from')} label="開始日" />
                <DateField {...day('to')} label="結束日" hint={filledYear ? '先幫你填滿一年，可以改。' : undefined} />
              </div>
            </FieldSet>
            <FieldSeparator />
            <FieldSet>
              <FieldLegend>租金與押金</FieldLegend>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <OneField {...field('rent')} label="每月租金（元）" inputMode="numeric" placeholder="例如：18000" />
                <OneField {...field('deposit')} label="押金（元）" inputMode="numeric" placeholder="例如：36000" hint="最多兩個月租金。不收就填 0。" />
              </div>
            </FieldSet>
          </FieldGroup>
          {failure && (
            <Alert variant="destructive">
              <AlertTitle>{failure}</AlertTitle>
            </Alert>
          )}
          <div data-slot="form-actions" className="flex flex-wrap gap-2">
            <Button type="submit">存好，下一步</Button>
            <Button asChild variant="outline">
              <Link href={rentPath(id)}>先離開</Link>
            </Button>
          </div>
        </form>
      </div>
    </PageShell>
  );
}
