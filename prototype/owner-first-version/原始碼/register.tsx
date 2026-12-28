// 不動產列表、登錄、核對中，和登錄好之後問每個單位誰在用。
import { useEffect } from 'react';
import DashboardListTemplate from '@/components/reui/templates/DashboardListTemplate';
import { Part, Pairs } from './content';
import { FormBody, type FieldDef } from './form';
import { R, another, cj, reviewSkip, run, type Case, type State, type Values } from './store';
import { LEND_TERM, infos, lendTo, whoLine } from './unit-acts';
import { ActButton, FormPage, LIST, Leave, PATH, Page, SIDEBAR, existingPath, useUi, type Status } from './ui';

/* R.useOf 是規則函式，不是 React Hook */
/* eslint-disable react-hooks/rules-of-hooks */
/** 至多幾個單位。原型用得到的範圍。 */
const MAX = 20;
export function ListPage() {
  const { s: current, store } = useUi();
  const status = (s: State): Status => {
    const a = s.asset;
    if (a.stage !== 'ready') return { label: '核對中', tone: 'progress' };
    if (s.transfer) return { label: '以前持有的', tone: 'neutral' };
    const vacant = infos(s).filter((i) => i.kind === 'empty').length;
    return vacant ? { label: `${vacant} 個單位沒有人用`, tone: 'warning' } : s.units.some((u: Case) => R.useOf(s, u.id).kind === 'none') ? { label: '還沒登記誰在用', tone: 'neutral' } : { label: '都有人用', tone: 'success' };
  };
  const all = [{ s: current, href: PATH.house }, ...store.others.map((o, i) => ({ s: o.state, href: `${PATH.past}/${i}` }))].filter(({ s }) => s.asset && s.asset.stage !== 'form');
  // 手上沒有不動產時（還沒登錄，或都賣掉了）才放登錄的按鈕
  const none = all.every(({ s }) => s.transfer);
  return (
    <DashboardListTemplate
      title={LIST.label}
      sidebar={SIDEBAR}
      heading={{ title: LIST.label, description: '你的房子和土地。' }}
      actionNode={!none ? undefined : <ActButton act={{ label: '登錄不動產', href: PATH.add }} primary />}
      tables={[
        {
          id: 'assets',
          label: LIST.label,
          columns: [
            { key: 'title', label: '名稱', kind: 'title' },
            { key: 'status', label: '狀況', kind: 'status' },
            { key: 'use', label: '誰在用', kind: 'text' },
          ],
          rows: all.map(({ s, href }) => ({ id: href, href, values: { title: s.asset.name, status: status(s), use: s.asset.stage === 'ready' ? (s.transfer ? '買方' : whoLine(s)) : '' } })),
          facets: [],
          search: { label: '搜尋名稱', placeholder: '搜尋名稱', keys: ['title'] },
          emptyText: '還沒有不動產。登錄第一間，之後的租約、收支和文件都會跟著它。',
          noMatchText: '沒有符合的不動產。',
        },
      ]}
    />
  );
}

export function AddPage() {
  const { s, store, set, act, move } = useUi();
  // 上一棟賣掉了：這是下一棟，從空白開始填
  const next = !!s.transfer;
  const key = next ? 'next' : 'add';
  const a = next ? null : s.asset;
  const v = store.forms[key] ?? (a ? { name: a.name, address: a.address, count: String(a.count), file: a.file } : {});
  return (
    <FormPage title="登錄不動產" text="填好送出後，會核對權狀。">
      <FormBody
        name="登錄不動產"
        value={v}
        onValue={(v) => set({ ...store, forms: { ...store.forms, [key]: v } })}
        groups={[
          {
            fields: [
              { id: 'name', label: '怎麼稱呼它', kind: 'text', placeholder: '例如：四層透天' },
              { id: 'address', label: '地址', kind: 'text', placeholder: '例如：台北市大安區和平東路二段 100 號' },
              { id: 'count', label: '分成幾個單位', kind: 'number', placeholder: '例如：4', hint: '一層一層分開用，就填幾層。整間一起用，就填 1。' },
              { id: 'file', label: '權狀或謄本', kind: 'file', hint: '照片或 PDF 都可以。' },
            ],
          },
        ]}
        check={(x) => ({ count: Number(x.count) > MAX ? `最多 ${MAX} 個。` : '' })}
        ok="送出核對"
        cancel={<Leave href={PATH.list} />}
        go={(x) => {
          const submit = { type: 'submit', name: x.name, address: x.address, count: Number(x.count), file: x.file };
          if (!next) return act([submit], '', PATH.house);
          set(run(another({ ...store, forms: { ...store.forms, next: {} } }), [submit]).store);
          move(PATH.house);
        }}
      />
    </FormPage>
  );
}

export function ReviewPage() {
  const { s, act } = useUi();
  const a = s.asset;
  return (
    <Page
      title={a.name}
      status={{ label: '核對中', tone: 'progress' }}
      lead={{ headline: '正在核對你的權狀', detail: '大約 3 個工作天。核對好之後，就能登記誰在用、開始出租。' }}
      second={[{ label: '收回修改', ask: () => ({ title: '收回來修改？', text: '改好之後要再送出一次，重新核對。', ok: '收回修改', go: () => act([{ type: 'unsubmit' }], '', PATH.add) }) }]}
      skip={reviewSkip(s)}
    >
      <Part title="你送出的資料">
        <Pairs items={[['地址', a.address], ['分成幾個單位', String(a.count)], ['權狀或謄本', a.file], ['哪天送出', a.submittedOn]]} />
      </Part>
    </Page>
  );
}

const WHO = [
  { value: 'skip', label: '先跳過' },
  { value: 'self', label: '自己住' },
  { value: 'lend', label: '借給別人，沒收租金' },
  { value: 'leased', label: '已經租給別人' },
  { value: 'empty', label: '沒有人用' },
];
export function WhoPage() {
  const { s, store, set, act } = useUi();
  const units = s.units.filter((u: Case) => R.useOf(s, u.id).kind === 'none');
  useEffect(() => set((now) => ({ ...now, forms: { ...now.forms, asked: {} } })), [set]);
  const v: Values = { ...Object.fromEntries(units.flatMap((u: Case) => [[`${u.id}-kind`, 'skip'], [`${u.id}-term`, 'date']])), ...store.forms.who };
  const fields = (u: Case): FieldDef[] => [
    { id: `${u.id}-kind`, label: u.name, kind: 'select', options: WHO, hint: (x) => (x[`${u.id}-kind`] === 'leased' ? '存好之後，接著補上現在的租約。' : undefined) },
    { id: `${u.id}-who`, label: '借給誰', kind: 'text', half: true, placeholder: '例如：弟弟', show: (x) => x[`${u.id}-kind`] === 'lend' },
    { id: `${u.id}-term`, label: '借多久', kind: 'select', half: true, options: LEND_TERM, show: (x) => x[`${u.id}-kind`] === 'lend' },
    { id: `${u.id}-to`, label: '借到哪一天', kind: 'date', show: (x) => x[`${u.id}-kind`] === 'lend' && x[`${u.id}-term`] !== 'open' },
  ];
  return (
    <FormPage title="現在誰在用？" text="從今天起算。不確定的先跳過，之後隨時可以補。" parent={{ label: s.asset.name, href: PATH.house }}>
      <FormBody
        name="現在誰在用"
        value={v}
        onValue={(next) => set({ ...store, forms: { ...store.forms, who: next } })}
        groups={[{ fields: units.flatMap(fields) }]}
        check={(x) => Object.fromEntries(units.map((u: Case) => [`${u.id}-to`, x[`${u.id}-kind`] === 'lend' && x[`${u.id}-term`] !== 'open' && x[`${u.id}-to`] && x[`${u.id}-to`] < s.today ? `要在今天 ${s.today} 之後。` : '']))}
        ok="存好"
        cancel={<Leave href={PATH.house} label="之後再說" />}
        go={(x) => {
          const kind = (u: Case) => x[`${u.id}-kind`];
          const now = units.filter((u: Case) => ['self', 'lend', 'empty'].includes(kind(u)));
          const leased = units.filter((u: Case) => kind(u) === 'leased');
          return act(now.map((u: Case) => ({ type: 'use', unit: u.id, kind: kind(u), who: kind(u) === 'lend' ? x[`${u.id}-who`] : '', to: kind(u) === 'lend' ? lendTo(x[`${u.id}-term`], x[`${u.id}-to`]) : null })), now.length ? cj(`記好了 ${now.length} 個單位。`) : '', leased[0] ? existingPath(leased[0].id) : PATH.house);
        }}
      />
    </FormPage>
  );
}
