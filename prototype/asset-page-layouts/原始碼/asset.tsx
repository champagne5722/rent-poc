// 資產頁的三種排法，與不動產列表。
import { ChevronRightIcon } from 'lucide-react';
import Link from 'next/link';
import DashboardDetailTemplate from '@/components/reui/templates/DashboardDetailTemplate';
import DashboardListTemplate from '@/components/reui/templates/DashboardListTemplate';
import { Alert, AlertDescription } from '@/components/reui/official/ui/alert';
import { Button } from '@/components/reui/official/ui/button';
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/reui/official/ui/item';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/reui/official/ui/tabs';
import { go } from '../../asset-screens/原始碼/next-shim';
import { Docs, Grid, Matters, Money, Pairs, Part, Strong, Tags, doing, houseFacts } from './content';
import { MY_TURN, R, stepOf, type State } from './store';
import { LIST, PATH, SIDEBAR, VIEWS, viewPath, yuan, type Layout, type View } from './ui';
import { CaseButton, MainAction, OtherAction, depositLine, goingText, infos, todosOf, useUi, type Info } from './unit';

export const WHOLE = 'whole';
export interface AssetProps {
  view: View;
  /** 排法 B 選了哪一層。放在外面，辦完事回來、切換排法都還在。 */
  picked: string;
  onPick: (id: string) => void;
}

const content = (view: Exclude<View, 'units'>, s: State, unit?: string) => ({ matters: <Matters s={s} unit={unit} />, money: <Money key={unit} s={s} unit={unit} />, docs: <Docs s={s} unit={unit} /> })[view];

/** 頁籤跟著網址走，三種排法共用同一組網址。 */
function Views({ view, first, name, children, unit }: { view: View; first: string; name: string; children: React.ReactNode; unit?: string }) {
  const { store } = useUi();
  return (
    <Tabs value={view} onValueChange={(key) => go(viewPath(key as View))}>
      <TabsList aria-label={name}>
        {(Object.keys(VIEWS) as View[]).map((key) => (
          <TabsTrigger key={key} value={key}>
            {key === 'units' ? first : VIEWS[key]}
          </TabsTrigger>
        ))}
      </TabsList>
      <TabsContent value={view} className="pt-4">
        {view === 'units' ? children : content(view, store.state, unit)}
      </TabsContent>
    </Tabs>
  );
}

function Frame({ s, title, context, action, facts, parent, children }: { s: State; title?: string; context?: string; action?: React.ReactNode; facts?: boolean; parent?: { label: string; href: string }; children: React.ReactNode }) {
  const { store } = useUi();
  return (
    <DashboardDetailTemplate
      title={title ?? s.asset.name}
      context={context}
      sidebar={SIDEBAR}
      parent={parent ?? LIST}
      actionNode={action}
      banner={
        <div role="status" className="empty:hidden">
          {store.notice && (
            <Alert role="note">
              <AlertDescription>{store.notice}</AlertDescription>
            </Alert>
          )}
        </div>
      }
      facts={facts ? houseFacts(s).map(([label, value]) => ({ label, value })) : []}
      tabs={{ label: '內容', current: 'all', items: [{ key: 'all', label: '內容', content: children }] }}
    />
  );
}
const about = (s: State) => (s.units.length > 1 ? `${s.asset.note}底下有 ${s.units.length} 個單位。` : s.asset.note);

/* ---------- 排法 A：先看要處理的事 ---------- */

function LayoutA({ view }: AssetProps) {
  const { store } = useUi();
  const s = store.state;
  if (view !== 'units')
    return (
      <Frame s={s} title={VIEWS[view]} parent={{ label: s.asset.name, href: PATH.asset }}>
        {view === 'matters' ? <Matters s={s} titled={false} /> : content(view, s)}
      </Frame>
    );
  const todos = todosOf(s);
  const busy = todos.flatMap((t) => t.going?.units ?? [t.unit!.id]);
  const quiet = infos(s).filter((i) => !busy.includes(i.id));
  const l = R.ledger(s);
  const held = R.depositTotals(s).held;
  const doors: [View, string][] = [
    ['matters', `${doing(s).length ? `${doing(s).length} 件` : '現在沒有'}，也看得到現在與以前的租約`],
    ['money', `${l.none ? '還沒有收支' : `收支剩 ${yuan(l.left)}`}${held ? `，另外保管押金 ${yuan(held)}` : ''}`],
    ['docs', `${s.docs.length} 份`],
  ];
  return (
    <Frame s={s} context={about(s)}>
      <div className="flex flex-col gap-8">
        <Part title="要處理的事" note={todos.length ? `${todos.length} 件${todos.length > 1 ? '，最要緊的排最前面' : ''}` : undefined}>
          {todos.length ? (
            <ItemGroup>
              {todos.map((t, i) => (
                <Item key={t.key} role="listitem" size="sm" variant="outline">
                  <ItemContent className="min-w-0">
                    <ItemTitle>{t.title}</ItemTitle>
                    <ItemDescription className="tabular-nums">{t.detail}</ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    {t.going ? (
                      <CaseButton lease={t.going} primary={i === 0} />
                    ) : (
                      <>
                        <OtherAction unit={t.unit!} />
                        <MainAction unit={t.unit!} primary={i === 0} />
                      </>
                    )}
                  </ItemActions>
                </Item>
              ))}
            </ItemGroup>
          ) : (
            <p className="text-sm text-muted-foreground">現在沒有要處理的事。</p>
          )}
        </Part>
        {quiet.length > 0 && (
          <Part title="現在不用處理">
            <Grid
              head={['單位', '現在怎樣', '能做的事']}
              rows={quiet.map((i) => ({
                id: i.id,
                cells: [
                  <Strong key="n">{i.name}</Strong>,
                  i.going ? `${i.lease ? i.line : goingText(s, i.going).now}。${goingText(s, i.going).detail}` : i.line,
                  <div key="a" className="flex justify-end gap-2">
                    <OtherAction unit={i} />
                    <MainAction unit={i} />
                  </div>,
                ],
              }))}
            />
          </Part>
        )}
        <Part title="其他資料">
          <div className="grid grid-cols-3 gap-2">
            {doors.map(([key, text]) => (
              <Item key={key} asChild size="sm" variant="outline">
                <Link href={viewPath(key)}>
                  <ItemContent className="min-w-0">
                    <ItemTitle>{VIEWS[key]}</ItemTitle>
                    <ItemDescription className="tabular-nums">{text}</ItemDescription>
                  </ItemContent>
                  <ChevronRightIcon className="size-4 text-muted-foreground" aria-hidden />
                </Link>
              </Item>
            ))}
          </div>
        </Part>
        <Part title="房子資料">
          <Pairs items={houseFacts(s)} />
        </Part>
      </div>
    </Frame>
  );
}

/* ---------- 排法 B：先看房子 ---------- */

const PLACE = 'cursor-pointer text-left hover:bg-muted aria-pressed:border-primary aria-pressed:bg-muted';

function Place({ title, text, tags, on, onClick }: { title: string; text: string; tags?: Info['tags']; on: boolean; onClick: () => void }) {
  return (
    <Item asChild size="sm" variant="outline" className={PLACE}>
      <button type="button" aria-pressed={on} onClick={onClick}>
        <ItemContent className="min-w-0">
          <ItemTitle>{title}</ItemTitle>
          <ItemDescription className="tabular-nums">{text}</ItemDescription>
        </ItemContent>
        {tags && <Tags tags={tags} />}
      </button>
    </Item>
  );
}

function LayoutB({ view, picked, onPick }: AssetProps) {
  const { store } = useUi();
  const s = store.state;
  const all = infos(s);
  const single = all.length === 1;
  const unit = single ? all[0] : all.find((i) => i.id === picked);
  const floors = [...new Set(all.map((i) => i.floor))].sort((a, b) => b - a);
  const word = s.asset.word;
  const empty = all.filter((i) => i.kind === 'empty' && !i.going).length;
  const soon = all.filter((i) => i.left !== undefined && !i.going).length;
  const mine = all.filter((i) => i.going && MY_TURN.includes(stepOf(s, i.going))).length;
  const need = [mine && `${mine} ${word}正在辦出租`, empty && `${empty} ${word}沒有人用`, soon && `${soon} ${word}租約快到期`].filter(Boolean);
  return (
    <Frame s={s} context={about(s)}>
      <div className="flex flex-col gap-8">
        {!single && (
          <div role="group" aria-label="選一個單位" className="flex flex-col gap-1">
            <Place title="整棟" text={need.length ? `${need.join('，')}。按那一${word}開始辦` : `每一${word}都有人用`} on={!unit} onClick={() => onPick(WHOLE)} />
            {floors.map((f) => {
              const row = all.filter((i) => i.floor === f);
              return (
                <div key={f} className="flex gap-1 *:flex-1">
                  {row.map((i) => (
                    <Place key={i.id} title={i.name} text={i.kind === 'self' ? `從 ${i.since} 起` : i.line} tags={i.left === undefined ? i.tags : i.tags.slice(1)} on={unit?.id === i.id} onClick={() => onPick(i.id)} />
                  ))}
                </div>
              );
            })}
          </div>
        )}
        <section aria-label={unit?.name ?? '整棟'} className="flex flex-col gap-4">
          <div className="flex min-h-8 flex-wrap items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-medium">{unit?.name ?? '整棟'}</h2>
              {unit?.going && <span className="text-sm text-muted-foreground tabular-nums">{goingText(s, unit.going).detail}</span>}
            </div>
            {unit && (
              <div className="flex gap-2">
                <OtherAction unit={unit} />
                <MainAction unit={unit} primary />
              </div>
            )}
          </div>
          <Views view={view} first="現況" name={`${unit?.name ?? '整棟'}的內容`} unit={single ? undefined : unit?.id}>
            {unit ? (
              <div className="flex flex-col gap-6">
                <Pairs
                  items={[
                    ['誰在用', unit.who || '沒有人用'],
                    ...(unit.lease ? ([['租到哪天', unit.lease.to], ['每月租金', yuan(unit.lease.rent)]] as const) : unit.since ? ([['從哪天起', unit.since]] as const) : []),
                    ...(depositLine(s, unit.lease ?? unit.going) ? ([['押金', depositLine(s, unit.lease ?? unit.going)]] as const) : []),
                    ['誰在管', R.manageOf(s, unit.id).text],
                    ...(unit.going?.from && unit.going !== unit.lease ? ([['下一位房客', unit.going.who], ['從哪天開始', unit.going.from], ['新的每月租金', yuan(unit.going.rent)], ...(unit.lease ? ([['新房客的押金', depositLine(s, unit.going) || '還沒收']] as const) : [])] as const) : []),
                  ]}
                />
                {single && <Pairs items={houseFacts(s).filter(([k]) => k === '誰的' || k === '有什麼限制')} />}
              </div>
            ) : (
              <Pairs items={houseFacts(s)} />
            )}
          </Views>
        </section>
      </div>
    </Frame>
  );
}

/* ---------- 排法 C：先說要做什麼 ---------- */

function LayoutC({ view }: AssetProps) {
  const { store, ask } = useUi();
  const s = store.state;
  const all = infos(s);
  const free = all.filter((i) => i.kind === 'empty' && !i.going);
  const only = all.length === 1 ? [all[0].id] : [];
  const canRent = all.some((i) => !i.going);
  return (
    <Frame
      s={s}
      context={about(s)}
      facts
      action={
        <div className="flex gap-2">
          {free.length > 0 && (
            <Button variant="outline" onClick={() => ask({ kind: 'self', units: only })}>
              改成自己住
            </Button>
          )}
          {canRent && (
            <Button variant={free.length ? 'default' : 'outline'} onClick={() => ask({ kind: 'rent', units: only })}>
              出租
            </Button>
          )}
        </div>
      }
    >
      <Views view={view} first="單位" name="資產內容">
        <Grid
          head={['單位', '狀況', '誰在用', '到哪天', '押金', '能做的事']}
          rows={all.map((i) => ({
            id: i.id,
            cells: [
              <Strong key="n">{i.name}</Strong>,
              <Tags key="t" tags={i.tags} />,
              i.who,
              i.to,
              i.deposit,
              <div key="a" className="flex justify-end">
                {i.kind === 'self' && !i.going ? <OtherAction unit={i} /> : /* 只有一個單位時，右上角已經有「出租」 */ only.length && i.kind === 'empty' && !i.going ? null : <MainAction unit={i} />}
              </div>,
            ],
          }))}
        />
      </Views>
    </Frame>
  );
}

const LAYOUT = { A: LayoutA, B: LayoutB, C: LayoutC };
export function AssetPage({ layout, ...props }: AssetProps & { layout: Layout }) {
  const Page = LAYOUT[layout];
  return <Page {...props} />;
}

export function ListPage() {
  const s = useUi().store.state;
  const { vacant, text } = R.useSummary(s);
  return (
    <DashboardListTemplate
      title={LIST.label}
      sidebar={SIDEBAR}
      heading={{ title: LIST.label, description: '你的房子和土地。' }}
      tables={[
        {
          id: 'assets',
          label: LIST.label,
          columns: [
            { key: 'title', label: '名稱', kind: 'title' },
            { key: 'status', label: '狀況', kind: 'status' },
            { key: 'use', label: '誰在用', kind: 'text' },
          ],
          rows: [{ id: 'house', href: PATH.asset, values: { title: s.asset.name, status: vacant ? { label: `${vacant} 個單位沒有人用`, tone: 'warning' } : { label: '都有人用', tone: 'success' }, use: text } }],
          facets: [],
          search: { label: '搜尋名稱', placeholder: '搜尋名稱', keys: ['title'] },
          emptyText: '目前沒有資產。',
          noMatchText: '沒有符合的資產。',
        },
      ]}
    />
  );
}
