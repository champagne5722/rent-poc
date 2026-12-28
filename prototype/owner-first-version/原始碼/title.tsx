// 登記內容：資產頁的一段、完整的一頁，和簽約時的共有人同意。
import { Grid, None, Pairs, Part, Strong } from './content';
import { Basis } from './law';
import { HOLD, LIMIT, R, SEIZED_KEEP, addDays, agreedOf, cj, consentCount, consentsOf, copySkips, mineOf, mortgageTell, oldCopy, rowKey, saleShareOf, seizedWhy, seizureOf, shareText, shared, titleNo, daysTo, type Case, type Limit, type Owner, type State, type Title } from './store';
import { copyAct, courtAct, courtSkips, dropCopy, markAct, markPairs, shareSaleActs } from './title-acts';
import { ActButton, PATH, Page, houseOf, useUi, type Act } from './ui';

const age = (s: State) => {
  const n = -daysTo(s, s.title.printedOn);
  return n ? `${n} 天前` : '今天';
};
const source = (s: State) => `依 ${s.title.printedOn} 的謄本，${age(s)}申請的`;

/** 資產頁的「登記內容」：只放最常要查的，其他在下一頁。 */
export function TitlePart() {
  const { s } = useUi();
  const t: Title = s.title;
  const me = mineOf(t);
  return (
    <Part title="登記內容" note={cj(source(s) + (s.recheck?.stage === 'review' ? '。新謄本核對中' : ''))}>
      <Pairs
        items={[
          ['怎麼持有', HOLD[t.hold]],
          ['你的應有部分（持分）', t.hold === 'joint' ? '沒有分開算' : shareText(me)],
          ['哪天登記給你', `${me.on}，${me.cause}`],
          ['建號（房子的編號）', titleNo(s.asset)],
        ]}
      />
      {oldCopy(s) && <p>{oldCopy(s)}</p>}
      <div>
        <ActButton act={{ label: '看全部登記', href: PATH.title }} />
      </div>
    </Part>
  );
}

const limitRow = (s: State, x: Limit) => {
  const off = x.kind === 'mortgage' && s.mortgageCleared && s.mortgageCleared <= s.today;
  return { id: x.kind, muted: off, cells: [<Strong key="k">{LIMIT[x.kind]}</Strong>, x.who, x.on, off ? `${s.mortgageCleared} 塗銷，你記的` : '還在'] };
};
/** 換新謄本只換檔案，沒有名字和建號可以改，所以說法和登錄時不同。 */
const COPY_FAIL = { number: '新謄本的建號不是這間房子。請換成這間的謄本。', name: '新謄本上的所有權人不是你。請確認有沒有拿錯。' };
export function TitlePage() {
  const ui = useUi();
  const { s } = ui;
  const t: Title = s.title;
  const me = mineOf(t);
  const sold = !!s.transfer;
  const re = sold ? null : s.recheck;
  const failed = re?.stage === 'failed';
  const second: Act[] = sold ? [{ label: '看賣掉的經過', href: PATH.sale }] : re ? [dropCopy(ui)] : [copyAct(ui)];
  return (
    <Page
      title="登記內容"
      parent={houseOf(s)}
      status={re ? (failed ? { label: '新謄本要補件', tone: 'warning' } : { label: '新謄本核對中', tone: 'progress' }) : sold ? { label: '以前持有的', tone: 'neutral' } : undefined}
      lead={
        failed
          ? { headline: '新謄本沒有通過核對', detail: `${COPY_FAIL[re.fail as keyof typeof COPY_FAIL]}下面仍是 ${t.printedOn} 的那一份。` }
          : re
            ? { headline: '正在核對新謄本', detail: `${re.submittedOn} 送出。核對好以前，下面仍是 ${t.printedOn} 的那一份。` }
            : sold
              ? { headline: `${s.transfer.date} 起，所有權人是買方`, detail: '下面是賣掉以前的登記，只能看。' }
              : { headline: cj(source(s)), detail: '謄本是地政事務所發的登記資料。申請之後有沒有變動，這裡不會知道。' }
      }
      main={failed ? copyAct(ui, true) : null}
      second={second}
      skips={re && !failed ? copySkips(s) : sold ? [] : courtSkips(s)}
    >
      <Part title="誰持有" note={shared(s) ? (t.hold === 'joint' ? '公同共有是大家一起擁有整間，不分誰佔多少' : '應有部分就是常說的持分，每個人佔幾分之幾') : undefined}>
        {shared(s) ? (
          <Grid head={['登記次序', '所有權人', '應有部分', '哪天登記']} rows={t.owners.map((o: Owner) => ({ id: o.order, cells: [o.order, <Strong key="n">{o.me ? `${o.name}（你）` : o.name}</Strong>, t.hold === 'joint' ? '公同共有' : shareText(o), o.me ? `${o.on}，${o.cause}` : ''] }))} />
        ) : (
          <Pairs items={[['所有權人', `${me.name}（你）`], ['怎麼持有', '單獨所有'], ['應有部分（持分）', '全部'], ['哪天登記', `${me.on}，${me.cause}`]]} />
        )}
        <p className="text-muted-foreground">第二類謄本只看得到部分姓名。{shared(s) && '登記日期只看得到你自己的。'}</p>
      </Part>
      <Part title="房屋標示" note="面積和用途是你照謄本填的，平台沒有核對">
        <Pairs items={[['建號', titleNo(s.asset)], ...markPairs(s)]} />
        {!sold && (
          <div>
            <ActButton act={markAct(ui)} />
          </div>
        )}
      </Part>
      <Part title="抵押與查封" note="抵押是拿房子向銀行借錢；查封是法院限制房子不能處分">
        {t.limits.length ? <Grid head={['種類', '誰登記的', '登記日期', '狀況']} rows={t.limits.map((x) => limitRow(s, x))} /> : <None>這份謄本上沒有抵押，也沒有查封。</None>}
        {!sold && seizureOf(s) && (
          <>
            {s.doneCopy ? <p>{`${s.doneCopy.on} 的新謄本上，所有權人已經是買方。到賣房那一頁記下過戶。`}</p> : seizedWhy(s) ? <p>{seizedWhy(s)}</p> : <p>法院准許的文件核對過了，可以照法院准許的內容簽約。</p>}
            <p>{SEIZED_KEEP}</p>
            {s.court?.stage === 'review' && <p>{`法院文件 ${s.court.on} 送出，平台核對中。`}</p>}
            {courtAct(ui) && (
              <div>
                <ActButton act={courtAct(ui)!} />
              </div>
            )}
          </>
        )}
        {!sold && mortgageTell(s) && <p>{mortgageTell(s)}</p>}
        <Basis of={[...(seizureOf(s) ? (['seized', 'seizedMove'] as const) : []), ...(t.limits.some((x) => x.kind === 'mortgage') ? (['mortgage'] as const) : [])]} />
      </Part>
      <Part title="土地">
        <None>這裡只記得到房子坐落在哪個地號。土地是誰的、有沒有抵押，看不到。</None>
      </Part>
      {s.titles?.length > 0 && (
        <Part title="以前的謄本">
          <Grid head={['日期', '怎麼持有', '抵押與查封']} rows={[...s.titles].reverse().map((x: Title & { limitsText: string }, i: number) => ({ id: `${x.printedOn}-${i}`, cells: [x.printedOn, HOLD[x.hold], x.limitsText] }))} />
        </Part>
      )}
    </Page>
  );
}

const STAGE = { review: { label: '核對中', tone: 'progress' }, ok: { label: '同意', tone: 'success' }, back: { label: '同意書被退回', tone: 'warning' } } as const;
/** 這份契約，每一位共有人同意了沒。單獨所有的房子沒有這一段。 */
export function ConsentPart({ c }: { c: Case }) {
  const { s } = useUi();
  if (!shared(s) || !(c.stage === 'draft' ? c.from : c.consents?.length)) return null;
  const last = (o: Owner) => {
    const mine = consentsOf(c).filter((x) => x.rows.includes(rowKey(o)));
    return mine.find((x) => x.stage === 'ok') ?? mine.at(-1);
  };
  const state = (o: Owner) => {
    const x = last(o);
    return o.me ? '同意' : x ? STAGE[x.stage].label : '還沒';
  };
  const { met } = agreedOf(s, c);
  return (
    <Part title="共有人同意" note={cj(`${met ? '夠了，' : ''}${consentCount(s, c)}`)} foot={<Basis of={['shareRent']} />}>
      <Grid head={['所有權人', '應有部分', '同意了嗎']} rows={s.title.owners.map((o: Owner) => ({ id: o.order, cells: [<Strong key="n">{o.me ? `${o.name}（你）` : o.name}</Strong>, s.title.hold === 'joint' ? '公同共有' : shareText(o), state(o)] }))} />
    </Part>
  );
}
/** 租約會用到的登記資料。還缺的在右上角補。 */
export function SignPart({ c }: { c: Case }) {
  const { s } = useUi();
  if (c.stage !== 'draft' || !c.from) return null;
  const pick = markPairs(s).filter(([k]) => !['附屬建物', '共有部分'].includes(k));
  return (
    <Part title="租約上的登記資料" note="面積和用途是你照謄本填的，平台沒有核對">
      <Pairs items={[['建號', titleNo(s.asset)], ...pick, ['抵押與查封', R.limits(s)]]} />
    </Part>
  );
}
/** 共有的房子要賣掉整間：誰同意、有沒有書面通知、優先購買。只提醒，不擋記過戶。 */
export function SharedSale() {
  const ui = useUi();
  const { s } = ui;
  const a = shareSaleActs(ui);
  if (!a || s.transfer) return null;
  const x = saleShareOf(s);
  const late = x.notice ? addDays(x.notice, 15) : '';
  return (
    <Part title="其他共有人要同意" note={cj(x.text)} foot={<Basis of={['shareSale']} />}>
      <p>{s.title.hold === 'joint' ? '這間房子是公同共有。照法律算同意的比例之前，先問地政士。' : cj(x.met ? '同意的比例夠了。' : '賣掉整間，要人數和應有部分都過半，或應有部分超過 3 分之 2。現在還不夠。')}</p>
      <p>{x.notice ? `${x.notice} 書面通知了其他共有人。${s.today <= late ? `${late} 以前，他們能用同樣的條件優先買。` : `15 天過了，沒有回覆的當作不買。`}` : '還沒記書面通知。沒同意的共有人要事先書面通知，他們能用同樣的條件優先買，賣得的錢也要照應有部分給他們。'}</p>
      <div className="flex flex-wrap gap-2">
        <ActButton act={a.agree} />
        <ActButton act={a.notice} />
      </div>
    </Part>
  );
}
