// 資產頁，排法 A：先看要處理的事（使用者選的）。登記內容放在最下面的房子資料之後；要補件、有查封才列進要處理的事。
import { ChevronRightIcon } from 'lucide-react';
import Link from 'next/link';
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/reui/official/ui/item';
import { Grid, None, Pairs, Part, RowLink, Strong, isDoing } from './content';
import { Moved, saleLeft, saleLeftText } from './sale';
import { TitlePart } from './title';
import { COPY_MONTHS, R, oldCopy, mandateStep, book, holderText, beforeSale, cj, goingOf, label, saleOf, type Case, type State } from './store';
import { ActButton, More, PATH, Page, VIEWS, useUi, viewPath, yuan, type Act, type View } from './ui';
import { leaseNow } from './lease-acts';
import { selling } from './title-acts';
import { entrust, infos, todosOf, unitDo, upcomingOf, whoLine } from './unit-acts';

const about = (s: State) => (s.units.length > 1 ? `${s.asset.address}。底下有 ${s.units.length} 個單位。` : `${s.asset.address}。`);
const facts = (s: State, old = false) =>
  [
    ['誰的', holderText(s)],
    ['誰在用', whoLine(s)],
    ['誰在管', R.manageSummary(s).replace(/自己管/g, '你自己管')],
    // 謄本舊了，這一格寫的可能已經不是現在的樣子
    ['有什麼限制', R.limits(s) + (old && oldCopy(s) ? `。謄本超過 ${COPY_MONTHS} 個月，可能已經不同` : '')],
  ] as const;

function Doors() {
  const ui = useUi();
  const { s } = ui;
  const left = s.transfer ? saleLeft(ui).all : 0;
  const l = book(s);
  const held = R.depositTotals(s).held;
  const doing = s.cases.filter((c: Case) => isDoing(s, c)).length;
  const live = (type: string) => s.cases.filter((c: Case) => c.type === type && c.stage === 'signed' && !isDoing(s, c) && !c.closedOn && !(type === 'mandate' && mandateStep(s, c) === 'done')).length;
  const held_ = [live('lease') && `${live('lease')} 份租約`, live('mandate') && `${live('mandate')} 份委託`].filter(Boolean).join('、');
  const doors: [View, string][] = [
    ['matters', s.transfer ? `${left ? `交接還有 ${left} 件` : '交接都辦完了'}，也看得到以前的租約` : cj([doing ? `${doing} 件正在辦` : '沒有正在辦的', held_ && `另外有 ${held_}`].filter(Boolean).join('，'))],
    ['money', `${l.none ? '還沒有收支' : `持有期間的收益 ${yuan(l.left)}`}${held ? `，另外保管押金 ${yuan(held)}` : ''}`],
    ['docs', `${s.docs.length} 份`],
  ];
  return (
    <Part title="其他資料">
      <div className="grid gap-2 sm:grid-cols-3">
        {doors.map(([key, text]) => (
          <Item key={key} asChild size="sm" variant="outline">
            <Link href={viewPath(key)}>
              <ItemContent className="min-w-0">
                <ItemTitle>{VIEWS[key]}</ItemTitle>
                <ItemDescription className="line-clamp-none tabular-nums">{text}</ItemDescription>
              </ItemContent>
              <ChevronRightIcon className="size-4 text-muted-foreground" aria-hidden />
            </Link>
          </Item>
        ))}
      </div>
    </Part>
  );
}

/** 賣掉之後：變成以前持有的，只能看。四項現況停在過戶前一刻。 */
function Sold() {
  const ui = useUi();
  const { s } = ui;
  const left = saleLeft(ui).all;
  const go: Act = { label: left ? '繼續辦交接' : '看賣掉的經過', href: PATH.sale };
  return (
    <Page title={s.asset.name} status={{ label: '以前持有的', tone: 'neutral' }} context={about(s)} lead={{ headline: `${s.transfer.date} 過戶給買方了`, detail: left ? saleLeftText(ui) : '交接都辦完了。這裡留著以前的紀錄。' }} main={left ? go : null} second={left ? [] : [go]}>
      <Part title="賣掉以前的樣子">
        <Pairs items={facts(beforeSale(s))} />
      </Part>
      <Moved ui={ui} />
      <Doors />
    </Page>
  );
}

export function AssetPage() {
  const ui = useUi();
  const { s } = ui;
  if (s.transfer) return <Sold />;
  const todos = todosOf(ui);
  const busy = todos.flatMap((t) => t.units);
  const all = infos(s);
  const quiet = all.filter((i) => !busy.includes(i.id));
  const soon = upcomingOf(s);
  const none = all.filter((i) => i.kind === 'none').length;
  const second: Act[] = [...(none > 1 ? [{ label: '登記誰在用', href: PATH.who }] : []), entrust(ui), { label: saleOf(s) ? '看賣掉的經過' : `賣掉這${s.units.length > 1 ? '棟' : '間'}`, href: PATH.sale }];
  return (
    <Page title={s.asset.name} context={about(s)} second={second}>
      <Part title="要處理的事" note={todos.length ? `${todos.length} 件${todos.length > 1 ? '，最要緊的排最前面' : ''}` : undefined}>
        {todos.length ? (
          <ItemGroup>
            {todos.map((t, i) => (
              <Item key={t.key} role="listitem" size="sm" variant="outline">
                <ItemContent className="min-w-0">
                  <ItemTitle>{t.title}</ItemTitle>
                  <ItemDescription className="line-clamp-none tabular-nums">{t.detail}</ItemDescription>
                </ItemContent>
                <ItemActions>
                  <More acts={t.more} name={t.title} />
                  {t.side && <ActButton act={t.side} />}
                  <ActButton act={t.main} primary={i === 0} />
                </ItemActions>
              </Item>
            ))}
          </ItemGroup>
        ) : (
          <None>現在沒有要處理的事。</None>
        )}
      </Part>
      {quiet.length > 0 && (
        <Part title="現在不用處理">
          <Grid
            head={['單位', '現在怎樣', '能做的事']}
            rows={quiet.map((i) => {
              const { main, side, more } = unitDo(ui, i);
              const going = goingOf(s, i.id);
              const together = i.lease && i.lease.units.length > 1 ? `，和${label(s, i.lease.units.filter((u: string) => u !== i.id))}同一份租約` : '';
              return {
                id: i.id,
                cells: [
                  <Strong key="n">{i.name}</Strong>,
                  cj([i.line + together, i.agent && i.kind !== 'empty' && `${i.agent.who}代管`, going && leaseNow(ui, going).headline, i.kind === 'empty' && !going && selling(s) && '等過戶，留給買方'].filter(Boolean).join('。')),
                  <div key="a" className="contents">
                    <More acts={more} name={i.name} />
                    {side && <ActButton act={side} />}
                    {main && <ActButton act={{ ...main, name: main.name ?? `${main.label}` }} />}
                  </div>,
                ],
              };
            })}
          />
        </Part>
      )}
      {soon.length > 0 && (
        <Part title="接下來 90 天會到期">
          <Grid head={['日期', '什麼事', '還有幾天']} rows={soon.map((x) => ({ id: x.date + x.text, link: !!x.href, cells: [x.date, x.href ? <RowLink key="t" href={x.href}>{x.text}</RowLink> : x.text, `${x.days} 天`] }))} />
        </Part>
      )}
      <Doors />
      <Part title="房子資料">
        <Pairs items={facts(s, true)} />
      </Part>
      <TitlePart />
    </Page>
  );
}
