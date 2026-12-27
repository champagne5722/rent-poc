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
import { Docs, Grid, Matters, Money, Pairs, Part, Strong, Tags, doing, hasContent, houseFacts } from './content';
import { R, type State } from './store';
import { LIST, PATH, SIDEBAR, VIEWS, viewPath, yuan, type Layout, type View } from './ui';
import { CaseButton, MainAction, OtherAction, depositLine, goingText, infos, rentLine, share, todosOf, useUi, type Info } from './unit';

export const WHOLE = 'whole';
export interface AssetProps {
  view: View;
  /** 排法 B 選了哪一層。放在外面，辦完事回來、切換排法都還在。 */
  picked: string;
  onPick: (id: string) => void;
}

const content = (view: Exclude<View, 'units'>, s: State, unit?: string) => ({ matters: <Matters s={s} unit={unit} />, money: <Money key={unit} s={s} unit={unit} />, docs: <Docs s={s} unit={unit} /> })[view];

/** 頁籤跟著網址走，三種排法共用同一組網址。lead 與 action 和頁籤排在同一行，省下高度給內容。 */
function Views({ view, first, name, children, unit, lead, action }: { view: View; first: string; name: string; children: React.ReactNode; unit?: string; lead?: React.ReactNode; action?: React.ReactNode }) {
  const { store } = useUi();
  return (
    <Tabs value={view} onValueChange={(key) => go(viewPath(key as View))}>
      <div className="flex min-h-8 flex-wrap items-center gap-4">
        {lead}
        <TabsList aria-label={name}>
          {(Object.keys(VIEWS) as View[]).map((key) => (
            <TabsTrigger key={key} value={key}>
              {key === 'units' ? first : VIEWS[key]}
            </TabsTrigger>
          ))}
        </TabsList>
        {action && <div className="ml-auto flex gap-2">{action}</div>}
      </div>
      <TabsContent value={view} className="pt-4">
        {view === 'units' ? children : content(view, store.state, unit)}
      </TabsContent>
    </Tabs>
  );
}

function Frame({ s, title, context, action, facts, parent, children }: { s: State; title?: string; context?: string; action?: React.ReactNode; facts?: boolean; parent?: { label: string; href: string }; children: React.ReactNode }) {
  const { store } = useUi();
  // 剛做完的事寫在標題下面：標題和右上角的按鈕才不會被往下推
  const body = (
    <div>
      <div role="status" className="not-empty:mb-6">
        {store.notice && (
          <Alert role="note">
            <AlertDescription>{store.notice}</AlertDescription>
          </Alert>
        )}
      </div>
      {children}
    </div>
  );
  return (
    <DashboardDetailTemplate
      title={title ?? s.asset.name}
      context={context}
      sidebar={SIDEBAR}
      parent={parent ?? LIST}
      actionNode={action}
      facts={facts ? houseFacts(s).map(([label, value]) => ({ label, value })) : []}
      tabs={{ label: '內容', current: 'all', items: [{ key: 'all', label: '內容', content: body }] }}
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
                  (i.going ? `${i.lease ? i.line : goingText(s, i.going).now}。${goingText(s, i.going).detail}` : i.line) + (i.together && (i.going ? `${i.together}。` : `，${i.together}`)),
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

/** 一個可以按的地方。整塊都能按，名稱畫底線，和其他能按進去看的列相同。右邊的動作是另一顆按鈕。 */
function Place({ title, text, tags = [], on, onClick, wide, action }: { title: string; text: string; tags?: Info['tags']; on: boolean; onClick: () => void; wide?: boolean; action?: React.ReactNode }) {
  return (
    <Item size="xs" variant="outline" className={`relative min-h-10 hover:bg-muted has-aria-pressed:border-primary has-aria-pressed:bg-muted ${wide ? 'py-1!' : ''}`}>
      <button type="button" aria-pressed={on} onClick={onClick} className={`flex min-w-0 flex-1 cursor-pointer items-center gap-x-3 text-left outline-none after:absolute after:inset-0 after:rounded-2xl focus-visible:after:ring-3 focus-visible:after:ring-ring/50 ${wide ? '' : 'justify-between'}`}>
        <span className={wide ? 'contents' : 'flex min-w-0 flex-col gap-0.5'}>
          <span className={`font-medium underline underline-offset-4 ${wide ? 'w-10 shrink-0' : ''}`}>{title}</span>
          <span className="text-muted-foreground tabular-nums">{text}</span>
        </span>
        {tags.length > 0 && <Tags tags={tags} />}
      </button>
      {action && <ItemActions className="relative">{action}</ItemActions>}
    </Item>
  );
}

/** 整棟的一句話。每一個單位只算一次：已經在辦的，不再算進沒有人用或快到期。 */
function summary(all: Info[], word: string): string {
  const going = all.filter((i) => i.going).length;
  const empty = all.filter((i) => i.kind === 'empty' && !i.going).length;
  const soon = all.filter((i) => i.left !== undefined && !i.going).length;
  const rest = [empty && `${empty} ${word}沒有人用`, soon && `${soon} ${word}租約快到期`].filter(Boolean).join('，');
  return [going && `${going} ${word}正在辦出租`, rest && (going ? `另外 ${rest}` : rest)].filter(Boolean).join('，') || `每一${word}都有人用`;
}

function LayoutB({ view, picked, onPick }: AssetProps) {
  const { store } = useUi();
  const s = store.state;
  const all = infos(s);
  const single = all.length === 1;
  const unit = single ? all[0] : all.find((i) => i.id === picked);
  const floors = [...new Set(all.map((i) => i.floor))].sort((a, b) => b - a);
  // 一層只有一個單位時，一排放得下動作，直接放在那一層。一層好幾間時放不下，選了才出現在下面
  const wide = floors.length === all.length;
  const pick = (id: string) => {
    onPick(id);
    // 那一層在這個頁籤沒有東西可看，就回到它的現況
    if (id !== WHOLE && !hasContent(view, s, id)) go(viewPath('units'));
  };
  const name = unit?.name ?? '整棟';
  return (
    <Frame s={s} context={about(s)}>
      <div className="flex flex-col gap-6">
        {!single && (
          <div role="group" aria-label="選一個單位" className="flex flex-col gap-1">
            <Place wide title="整棟" text={summary(all, s.asset.word) + (wide ? '' : `。按那一${s.asset.word}開始辦`)} on={!unit} onClick={() => pick(WHOLE)} />
            {floors.map((f) => (
              <div key={f} className="flex gap-1 *:flex-1">
                {all
                  .filter((i) => i.floor === f)
                  .map((i) => (
                    <Place
                      key={i.id}
                      wide={wide}
                      title={i.name}
                      text={[i.kind === 'self' ? `從 ${i.since} 起` : i.line, i.together].filter(Boolean).join('，')}
                      tags={i.left === undefined ? i.tags : i.tags.slice(1)}
                      on={unit?.id === i.id}
                      onClick={() => pick(i.id)}
                      action={wide && <MainAction unit={i} primary={unit?.id === i.id} />}
                    />
                  ))}
              </div>
            ))}
          </div>
        )}
        <section aria-label={name}>
          <Views
            view={view}
            first="現況"
            name={`${name}的內容`}
            unit={single ? undefined : unit?.id}
            lead={<h2 className="text-base font-medium">{name}</h2>}
            action={
              unit && (
                <>
                  <OtherAction unit={unit} />
                  {(single || !wide) && <MainAction unit={unit} primary />}
                </>
              )
            }
          >
            {unit ? (
              <div className="flex flex-col gap-6">
                {unit.going && <p className="tabular-nums">{`${goingText(s, unit.going).now}。${goingText(s, unit.going).detail}`}</p>}
                <Pairs
                  items={[
                    ['誰在用', unit.who || '沒有人用'],
                    ...(unit.lease ? ([['租到哪天', unit.lease.to], ['每月租金', rentLine(s, unit.lease)]] as const) : unit.since ? ([['從哪天起', unit.since]] as const) : []),
                    ...(depositLine(s, unit.lease ?? unit.going) ? ([['押金', depositLine(s, unit.lease ?? unit.going)]] as const) : []),
                    ['誰在管', R.manageOf(s, unit.id).text],
                    ...(unit.going?.from && unit.going !== unit.lease ? ([['下一位房客', unit.going.who], ['從哪天開始', unit.going.from], ['新的每月租金', rentLine(s, unit.going)], ...(unit.lease ? ([['新房客的押金', depositLine(s, unit.going) || '還沒收']] as const) : [])] as const) : []),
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

const Note = ({ children }: { children: string }) => children && <div className="text-muted-foreground">{children}</div>;

function LayoutC({ view }: AssetProps) {
  const { store, ask } = useUi();
  const s = store.state;
  const all = infos(s);
  const single = all.length === 1;
  // 只有一個單位、而且現在就能辦時，不用再勾
  const only = (ok: boolean) => (single && ok ? [all[0].id] : []);
  // 和排法 A 同一份順序，直接寫在表上
  const todos = todosOf(s);
  const order = (i: Info) => todos.findIndex((t) => (t.going ? t.going.units.includes(i.id) : t.unit!.id === i.id)) + 1;
  return (
    <Frame
      s={s}
      context={about(s)}
      facts
      action={
        // 兩顆一直都在，樣子也不變。沒有單位能選時，對話框裡會寫原因
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => ask({ kind: 'self', units: only(all[0].kind === 'empty' && !all[0].going) })}>
            改成自己住
          </Button>
          <Button onClick={() => ask({ kind: 'rent', units: only(!all[0].going) })}>出租</Button>
        </div>
      }
    >
      <Views view={view} first="單位" name="資產內容">
        <Grid
          head={['單位', '狀況', '幾天', '先辦哪件', '誰在用', '到哪天', '押金', '能做的事']}
          rows={all.map((i) => ({
            id: i.id,
            cells: [
              <Strong key="n">{i.name}</Strong>,
              <div key="t" className="flex flex-col gap-1">
                <Tags tags={i.left === undefined ? i.tags : i.tags.filter((t) => !t.label.startsWith('剩 '))} />
                <Note>{i.together}</Note>
              </div>,
              i.kind === 'empty' ? i.line : i.left === undefined ? '' : `剩 ${i.left} 天`,
              order(i) ? `第 ${order(i)} 件` : '',
              i.who,
              i.to,
              <div key="d">
                {i.deposit}
                <Note>{i.deposit.endsWith('元') ? share(s, i.lease ?? i.going) : ''}</Note>
              </div>,
              <div key="a" className="flex justify-end gap-2">
                {(i.kind === 'self' || i.left !== undefined) && <OtherAction unit={i} />}
                {/* 只有一個單位時，右上角已經有「出租」 */}
                {(!single || i.going || i.lease) && <MainAction unit={i} />}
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
