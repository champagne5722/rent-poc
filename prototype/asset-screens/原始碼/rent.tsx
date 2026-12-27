// 2 樓出租這一件事：進度頁與「填寫租約」表單。
import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { Undo2Icon } from 'lucide-react';
import { PageShell } from '@/components/reui/blocks/sidebar-07/page-shell';
import DashboardDetailTemplate, { type DetailItem } from '@/components/reui/templates/DashboardDetailTemplate';
import { Alert, AlertTitle } from '@/components/reui/official/ui/alert';
import { Button } from '@/components/reui/official/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/reui/official/ui/dialog';
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSeparator, FieldSet } from '@/components/reui/official/ui/field';
import { Input } from '@/components/reui/official/ui/input';
import { R, UNIT, amount, back, canStepBack, collect, depositOf, leaseOf, moveIn, saveTerms, send, stepOf, type Step, type Store, type Terms } from './store';
import { ASSET, PATH, SIDEBAR, ConfirmAction, depositText, leaseStatus, yuan } from './ui';
import { go } from './next-shim';

interface PageProps {
  store: Store;
  onChange: (next: Store) => void;
}

const PARENT = { label: ASSET, href: PATH.asset };

function OneField({ id, label, error, hint, ...input }: { id: string; label: string; error?: string; hint?: string } & React.ComponentProps<typeof Input>) {
  const described = [error ? `${id}-error` : hint && `${id}-hint`].filter(Boolean).join(' ') || undefined;
  return (
    <Field data-invalid={error ? true : undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input id={id} name={id} aria-invalid={error ? true : undefined} aria-required aria-describedby={described} autoComplete="off" {...input} />
      {hint && !error && <FieldDescription id={`${id}-hint`}>{hint}</FieldDescription>}
      {error && <FieldError id={`${id}-error`}>{error}</FieldError>}
    </Field>
  );
}

const halfTyped = (id: string) => (document.getElementById(id) as HTMLInputElement | null)?.validity?.badInput;
const HALF = '日期沒填完整，或沒有這一天。請把年、月、日都填好。';

function Collect({ store, onChange }: PageProps) {
  const c = leaseOf(store.state);
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState(store.state.today);
  const [error, setError] = useState('');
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
            const why = halfTyped('received') ? HALF : !date ? '還沒填哪一天收到。' : date > today ? `今天是 ${today}，還沒到這一天。請填真的收到錢的日期。` : '';
            const r = why ? null : collect(store, date);
            if (!r || r.blocked) {
              setError(why || r!.blocked);
              document.getElementById('received')?.focus();
              return;
            }
            setOpen(false);
            onChange(r.store);
          }}
        >
          <OneField id="received" label="哪一天收到" type="date" value={date} error={error} onChange={(e) => { setDate(e.target.value); setError(''); }} />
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

function progressItems(store: Store): DetailItem[] {
  const s = store.state;
  const c = leaseOf(s);
  const now = stepOf(s) === 'waiting' ? 'handover' : stepOf(s);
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

export function RentPage({ store, onChange }: PageProps) {
  const s = store.state;
  const c = leaseOf(s);
  const step = stepOf(s);
  const terms = c.from ? [`房客：${c.who}`, `租期：${c.from} 到 ${c.to}`, `每月租金：${yuan(c.rent)}`, `押金：${yuan(c.deposit)}`] : [];
  const lead: Record<Exclude<Step, 'vacant'>, { headline: string; detail: string }> = {
    finding: { headline: '找到房客了嗎？', detail: '談好租金和租期之後，按「填寫租約」。還在找的話，可以先離開，之後再回來。' },
    draft: { headline: '租約寫好了，請你簽名', detail: `先看過下面的內容。你簽名之後，租約會寄給${c.who}簽。` },
    signing: { headline: `你簽好了，等${c.who}簽名`, detail: `租約已經寄給${c.who}。對方簽好後，這裡會自動變成下一步。` },
    deposit: { headline: `租約簽好了，向${c.who}收押金`, detail: `押金 ${yuan(c.deposit)}。收到錢之後，按「記下收到押金」。` },
    waiting: { headline: `等到 ${c.from} 交屋`, detail: '現在不用做什麼。到那天再回來記下入住。' },
    handover: { headline: `可以把 2 樓交給${c.who}了`, detail: '一起看過屋況、交了鑰匙之後，按「記下入住」。' },
    done: { headline: `${c.who}已經入住 2 樓`, detail: `租到 ${c.to}。` },
  };
  const primary = {
    finding: (
      <Button asChild>
        <Link href={PATH.terms}>填寫租約</Link>
      </Button>
    ),
    draft: <ConfirmAction label="簽名並寄出" title={`簽名，並把租約寄給${c.who}？`} description="寄出後，內容就不能直接改了。" lines={terms} confirm="簽名並寄出" onConfirm={() => onChange(send(store).store)} />,
    signing: null,
    deposit: <Collect store={store} onChange={onChange} />,
    waiting: null,
    handover: (
      <ConfirmAction
        label="記下入住"
        title={`${c.who}今天入住 2 樓？`}
        description={`日期會記成今天，${s.today}。請確認屋況看過了，鑰匙也交了。`}
        confirm="記下入住"
        onConfirm={() => {
          onChange(moveIn(store).store);
          go(PATH.asset);
        }}
      />
    ),
    done: null,
    vacant: null,
  }[step];
  // 退回上一步：回到上一個畫面的樣子。寄出去的租約要先說清楚後果
  const stepBack = () => {
    onChange(back(store));
    if (step === 'finding') go(PATH.asset);
    if (step === 'draft') go(PATH.terms);
  };
  const backButton = !canStepBack(store) ? null : step === 'signing' ? (
    <ConfirmAction outline icon={<Undo2Icon data-icon="inline-start" />} label="退回上一步" title={`把寄給${c.who}的租約收回來？`} description={`收回後${c.who}就不能簽這一份。你可以改內容，再寄一次。`} confirm="收回租約" onConfirm={stepBack} />
  ) : (
    <Button variant="outline" onClick={stepBack}>
      <Undo2Icon data-icon="inline-start" />
      退回上一步
    </Button>
  );
  return (
    <DashboardDetailTemplate
      title="2 樓出租"
      status={leaseStatus(s, c)}
      sidebar={SIDEBAR}
      parent={PARENT}
      actionNode={
        <div className="flex gap-2">
          {backButton}
          {primary}
        </div>
      }
      lead={{ ...lead[step as Exclude<Step, 'vacant'>], link: step === 'done' ? { label: `回到${ASSET}`, href: PATH.asset } : undefined }}
      facts={
        c.from
          ? [
              { label: '房客', value: c.who },
              { label: '租期', value: `${c.from} 到 ${c.to}` },
              { label: '每月租金', value: yuan(c.rent) },
              { label: '押金', value: yuan(c.deposit) },
            ]
          : []
      }
      sections={[{ id: 'progress', title: '進度', block: { kind: 'items', items: progressItems(store) } }]}
    />
  );
}

type Errors = Partial<Record<keyof Terms, string>>;
const FIELDS: readonly (keyof Terms)[] = ['who', 'from', 'to', 'rent', 'deposit'];
const oneYear = (from: string): string => R.addDays(R.addYears(from, 1), -1);

function check(store: Store, v: Terms): Errors {
  const e: Errors = {};
  const free = R.useOf(store.state, UNIT).from;
  if (!v.who.trim()) e.who = '還沒填房客姓名。';
  if (halfTyped('from')) e.from = HALF;
  else if (!v.from) e.from = '還沒填開始日。';
  else if (v.from < free) e.from = `2 樓從 ${free} 起才空出來，請選這天或之後的日期。`;
  if (halfTyped('to')) e.to = HALF;
  else if (!v.to) e.to = '還沒填結束日。';
  else if (v.from && v.to < v.from) e.to = `結束日比開始日早。請選 ${v.from} 之後的日期。`;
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

export function TermsPage({ store, onChange }: PageProps) {
  // 填到一半的內容跟著狀態走：離開再回來，不用重填
  const v = store.terms;
  const setV = (terms: Terms) => onChange({ ...store, terms });
  const [errors, setErrors] = useState<Errors>({});
  const [failure, setFailure] = useState('');
  const [filledYear, setFilledYear] = useState(false);

  const change = (name: keyof Terms) => (e: React.ChangeEvent<HTMLInputElement>) => {
    const next = { ...v, [name]: e.target.value };
    setV(next);
    setFailure('');
    if (name === 'to') setFilledYear(false);
    // 輸入中只清掉已經改好的錯誤，不提早出新的
    const now = check(store, next);
    setErrors((prev) => Object.fromEntries(Object.entries(prev).filter(([k]) => now[k as keyof Terms])));
  };
  const blur = (name: keyof Terms) => () => {
    let next = v;
    if (name === 'from' && v.from && !check(store, v).from && (!v.to || filledYear)) {
      next = { ...v, to: oneYear(v.from) };
      setV(next);
      setFilledYear(true);
    }
    const now = check(store, next);
    setErrors((prev) => Object.fromEntries([...new Set([...Object.keys(prev), name])].map((k) => [k, now[k as keyof Terms]]).filter(([, m]) => m)));
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const found = check(store, v);
    setErrors(found);
    const first = FIELDS.find((f) => found[f]);
    if (first) {
      document.getElementById(first)?.focus();
      return;
    }
    const r = saveTerms(store, v);
    if (r.blocked) {
      setFailure(r.blocked);
      return;
    }
    onChange(r.store);
    go(PATH.rent);
  };
  const field = (name: keyof Terms) => ({ id: name, value: v[name], error: errors[name], onChange: change(name), onBlur: blur(name) });

  return (
    <PageShell sidebar={SIDEBAR} parent={{ label: '2 樓出租', href: PATH.rent }} title="填寫租約" template="form">
      <div className="@container/main flex w-full max-w-3xl flex-1 flex-col gap-6">
        <div data-slot="page-heading" className="flex flex-col gap-1">
          <h1 className="text-2xl font-semibold tracking-tight">填寫租約</h1>
          <p className="text-muted-foreground">把和房客談好的內容填進來。寄出簽名之前都可以改。</p>
        </div>
        <form noValidate aria-label="填寫租約" onSubmit={submit} className="flex flex-col gap-6">
          <FieldGroup>
            <FieldSet>
              <FieldLegend>房客</FieldLegend>
              <OneField {...field('who')} label="房客姓名" placeholder="例如：周小姐" />
            </FieldSet>
            <FieldSeparator />
            <FieldSet>
              <FieldLegend>租期</FieldLegend>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <OneField {...field('from')} label="開始日" type="date" />
                <OneField {...field('to')} label="結束日" type="date" hint={filledYear ? '先幫你填滿一年，可以改。' : undefined} />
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
              <Link href={PATH.rent}>先離開</Link>
            </Button>
          </div>
        </form>
      </div>
    </PageShell>
  );
}
