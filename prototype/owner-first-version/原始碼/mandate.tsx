// 委託代管的流程頁：找業者、簽約、代管中、結束後交還。
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/reui/official/ui/item';
import { Grid, None, Part, RowLink, Tag } from './content';
import { FormBody } from './form';
import { leaseStatus } from './lease-acts';
import { CaseDocs, Log, Steps, fillYear, stepItem, yearHint } from './lease';
import { backAct, mandateActs, mandateNow, mandateStatus } from './mandate-acts';
import { R, startedNext, depositState, agentEntries, agentHolds, deliveredEntries, handed, amount, backItems, caseName, caseOf, cj, holderName, label, mandateStep, type Case, type Entry, type Values } from './store';
import { ConsentPart } from './title';
import { ActButton, FormPage, Leave, PATH, Page, houseOf, mandatePath, rentPath, useUi, yuan, type Act } from './ui';

export function MandatePage({ id }: { id: string }) {
  const ui = useUi();
  const { s } = ui;
  const m = caseOf(s, id)!;
  const step = mandateStep(s, m);
  const now = mandateNow(ui, m);
  const at = { finding: 0, draft: 1, signing: 1, waiting: 2, running: 3, returning: 3, done: 3 }[step];
  const active = at === 3;
  const holds = agentHolds(s, m);
  const inside = s.cases.filter((c: Case) => c.type === 'lease' && c.movedIn && !c.closedOn && !startedNext(s, c) && c.units.some((u: string) => m.units.includes(u)));
  const waiting: Entry[] = agentEntries(s, m).filter((e: Entry) => !e.settledOn);
  const sum = (k: 'in' | 'out') => agentEntries(s, m).reduce((t: number, e: Entry) => t + e[k], 0);
  const given = (m.delivered ?? []).reduce((t: number, x: { amount: number }) => t + x.amount, 0);
  const items = step === 'returning' || step === 'done' ? backItems(s, m) : [];
  const sold = !!s.transfer;
  // 賣掉之後，業者還沒交清的錢和東西仍要收回來；日期在賣房那一頁改
  return (
    <Page
      title={caseName(s, m)}
      status={mandateStatus(s, m)}
      parent={houseOf(s)}
      lead={{ headline: now.headline, detail: now.detail }}
      main={now.main}
      second={[...(now.second ?? []), ...(sold ? [{ label: '看賣掉的經過', href: PATH.sale }] : [])]}
      more={now.more}
      skip={now.skip ?? now.skips?.[0]}
      skips={now.skips}
      facts={
        m.from
          ? [
              { label: '業者', value: m.who },
              { label: '期間', value: `${m.from} 到 ${R.mandateEnd(m)}` },
              { label: '每月代管費', value: yuan(m.fee) },
              { label: '管哪裡', value: label(s, m.units) },
            ]
          : []
      }
    >
      <ConsentPart c={m} />
      {!active && (
        <Part title="進度">
          <Steps items={[stepItem(at, 0, '找業者', m.who), stepItem(at, 1, '簽委託契約', `${m.signedOn} 雙方都簽好了`), stepItem(at, 2, '開始代管', '')]} />
        </Part>
      )}
      {(step === 'returning' || step === 'done') && (
        <Part title="交還了哪些">
          <ItemGroup>
            {items.map((x) => {
              const act = backAct(ui, m, x);
              const undo = x.done && !sold && (x.key !== 'money' || m.delivered?.length) ? [mandateActs(ui, m).unback(x.key, x.title)] : [];
              return (
                <Item key={x.key} role="listitem" size="sm" variant="outline">
                  <ItemContent className="min-w-0">
                    <ItemTitle>{x.title}</ItemTitle>
                    {x.note && <ItemDescription className="line-clamp-none tabular-nums">{x.note}</ItemDescription>}
                  </ItemContent>
                  <ItemActions>
                    <span className="w-16 text-muted-foreground">{x.done ? '好了' : x.waiting ? '等業者' : '還沒'}</span>
                    {/* 每一列的按鈕同一個位置、同樣寬，沒有要按的也留著位置 */}
                    <div className="w-56">{(act ?? undo[0]) && <ActButton act={act ?? undo[0]} wide />}</div>
                  </ItemActions>
                </Item>
              );
            })}
          </ItemGroup>
        </Part>
      )}
      {step === 'running' && (
        <Part title="現在的承租人">
          {inside.length ? (
            <Grid
              head={['單位', '承租人', '狀況', '到哪天', '押金']}
              rows={inside.map((c: Case) => {
                const d = [...depositState(s, c).before, ...R.deposits(s).filter((x: Case) => x.caseId === c.id && x.held)];
                return {
                  id: c.id,
                  link: true,
                  cells: [
                    <RowLink key="u" href={rentPath(c.id)}>
                      {label(s, c.units)}
                    </RowLink>,
                    c.who,
                    <Tag key="t" status={leaseStatus(s, c)} />,
                    c.to,
                    d.length ? `${yuan(d.reduce((t: number, x: Case) => t + x.amount, 0))}，${`${holderName(s, d[0])}保管`}` : '',
                  ],
                };
              })}
            />
          ) : (
            <None>現在沒有承租人。找承租人和簽約由你自己辦，業者不包這一項。</None>
          )}
        </Part>
      )}
      {active && (
        <Part title={`${m.who}代收的錢`} note={cj(`代收 ${yuan(sum('in'))}，${m.who}記的代管費 ${yuan(sum('out'))}，${given < 0 ? `你已經補給${m.who} ${yuan(-given)}` : `已經交給你 ${yuan(given)}`}，還沒交 ${yuan(Math.max(0, holds.net))}`)}>
          {waiting.length > 0 && <Grid first={6} head={['日期', '項目', '收到', '付出']} rows={[...waiting].reverse().map((e: Entry) => ({ id: e.id, cells: [e.date, e.item, e.in ? yuan(e.in) : '', e.out ? yuan(e.out) : ''] }))} />}
          {waiting.length > 0 && holds.net < 0 && <p>代收的租金不夠扣代管費，還要付{m.who} {yuan(-holds.net)}。付了才算進你的支出。</p>}
          <p className="text-muted-foreground">租金和代管費都由{m.who}自己記，系統不會自動扣。覺得不對，請{m.who}更正。</p>
          {m.delivered?.length ? (
            <Grid
              head={['日期', '包含哪幾期', '代收租金', '代管費', '交給你', '能做的事']}
              rows={[...m.delivered].reverse().map((x: { on: string; amount: number; ids: string[] }, i: number) => {
                const { rent, fee, periods, how, lines } = handed(s, deliveredEntries(s, x));
                const see: Act = { label: '看明細', name: cj(`看明細：${x.on}，${periods}`), ask: () => ({ title: x.amount < 0 ? `${x.on} 你付給${m.who} ${yuan(-x.amount)}` : `${x.on} 交來 ${yuan(x.amount)}`, text: cj(`${how}。`), lines, ok: '看完了', view: true, go: () => '' }) };
                return { id: `${x.on}-${i}`, cells: [x.on, periods, yuan(rent), fee ? yuan(fee) : '', x.amount < 0 ? `你付了 ${yuan(-x.amount)}` : yuan(x.amount), <ActButton key="a" act={see} />] };
              })}
            />
          ) : (
            waiting.length === 0 && <None>還沒有代收的錢。</None>
          )}
        </Part>
      )}
      {m.stage === 'signed' && <CaseDocs c={m} />}
      {(m.log ?? []).length > 0 && <Log c={m} />}
    </Page>
  );
}

export function MandateTermsPage({ id }: { id: string }) {
  const { s, store, set, act } = useUi();
  const m = caseOf(s, id)!;
  const saved: Values = m.from ? { who: m.who, email: m.email ?? '', from: m.from, to: m.to, fee: String(m.fee) } : {};
  return (
    <FormPage title="填寫委託契約" text={cj(`${label(s, m.units)}。業者負責收租、修繕和點交；找承租人、簽約和押金仍由你自己辦。`)} parent={houseOf(s)}>
      <FormBody
        name="填寫委託契約"
        value={store.forms[id] ?? saved}
        onValue={(next) => set({ ...store, forms: { ...store.forms, [id]: next } })}
        fill={fillYear}
        groups={[
          {
            legend: '業者',
            fields: [
              { id: 'who', label: '業者名稱', kind: 'text', placeholder: '例如：安心代管' },
              { id: 'email', label: '業者 Email', kind: 'email', placeholder: '例如：name@example.com', hint: '委託契約會寄到這裡，請業者簽名。' },
            ],
          },
          {
            legend: '期間與費用',
            fields: [
              { id: 'from', label: '開始日', kind: 'date', half: true },
              { id: 'to', label: '結束日', kind: 'date', half: true, hint: yearHint },
              { id: 'fee', label: '每月代管費（元）', kind: 'money', placeholder: '例如：2000', hint: '由業者每個月自己記，系統不會自動扣。你看得到業者記了多少、還有多少沒交給你。' },
            ],
          },
        ]}
        check={(x) => ({ from: x.from < s.today ? `已經過去的日子不能選。請選 ${s.today} 或之後的日期。` : '', to: x.to < x.from ? `結束日比開始日早。請選 ${x.from} 之後的日期。` : '' })}
        ok="存好，下一步"
        cancel={<Leave href={mandatePath(id)} />}
        go={(x) => act([{ type: 'terms', id, who: x.who, email: x.email, from: x.from, to: x.to, fee: amount(x.fee) }], '', mandatePath(id))}
      />
    </FormPage>
  );
}
