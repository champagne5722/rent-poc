// 登記資料能做的事：換新謄本、補房屋標示、放共有人同意書。出租、代管、賣房、資產頁都問這裡。
import type { FieldDef } from './form';
import type { Now } from './lease-acts';
import { toDate } from '../../asset-screens/原始碼/fields';
import { R, badDay, cj, courtSkips, oldDate, markGap, mortgageOf, mortgageTell, oldCopy, saleOf, saleShareOf, seizedWhy, shared, consentCount, consentGap, consentRule, consentSkips, consentsOf, others, pendingConsent, rowKey, seizureOf, shareText, titleNo, type Case, type State, type Values } from './store';
import { PATH, type Act, type Ui } from './ui';

/** 補房屋標示的欄位。名稱照正式系統的登記標示。附屬建物與共有部分不一定有，其他幾項簽租約以前要填。 */
const has = (v: Values) => v.parking === '有';
const cars = (v: Values) => has(v) && Number(v.cars) > 0;
const motos = (v: Values) => has(v) && Number(v.motos) > 0;
const pickOf = (list: string[]) => list.map((x) => ({ value: x, label: x }));
const BASE: (FieldDef & { name: string })[] = [
  { id: 'lotNos', name: '坐落地號', label: '坐落地號', kind: 'text', half: true, placeholder: '例如：56', hint: '房子蓋在哪一塊土地上。' },
  { id: 'area', name: '專有部分面積', label: '專有部分面積（平方公尺）', kind: 'text', half: true, placeholder: '例如：62.15', hint: '只屬於你的空間，全部加起來。' },
  { id: 'floors', name: '各層面積', label: '各層面積', kind: 'text', half: true, placeholder: '例如：三層 62.15' },
  { id: 'use', name: '主要用途', label: '主要用途', kind: 'text', half: true, placeholder: '例如：住家用' },
];
const EXTRA: (FieldDef & { name: string })[] = [
  { id: 'annex', name: '附屬建物', label: '附屬建物', kind: 'text', half: true, placeholder: '例如：陽台 8.2' },
  { id: 'common', name: '共有部分', label: '共有部分', kind: 'text', half: true, placeholder: '例如：大廳 12.3' },
];
const PARK: FieldDef[] = [
  { id: 'parking', label: '有沒有車位', kind: 'select', options: pickOf(['有', '沒有']) },
  { id: 'cars', label: '汽車位幾個', kind: 'number', zero: true, half: true, show: has },
  { id: 'motos', label: '機車位幾個', kind: 'number', zero: true, half: true, show: has },
  { id: 'carLevel', label: '汽車位在地上或地下', kind: 'select', half: true, options: pickOf(['地上', '地下']), show: cars },
  { id: 'carFloor', label: '汽車位在第幾層', kind: 'text', half: true, placeholder: '例如：2', show: cars },
  { id: 'carKind', label: '汽車位是平面或機械', kind: 'select', half: true, options: pickOf(['平面', '機械']), show: cars },
  { id: 'carNo', label: '汽車位編號', kind: 'text', half: true, placeholder: '例如：15', show: cars },
  { id: 'motoFloor', label: '機車位在第幾層', kind: 'text', half: true, placeholder: '例如：地下 1', show: motos },
  { id: 'motoNo', label: '機車位編號', kind: 'text', half: true, placeholder: '例如：7', show: motos },
];
const parkText = (m: Values) => {
  if (m.parking !== '有') return m.parking ?? '';
  const list = [Number(m.cars) > 0 && `汽車位 ${m.cars} 個，${m.carLevel}第 ${m.carFloor} 層，${m.carKind}，編號 ${m.carNo}`, Number(m.motos) > 0 && `機車位 ${m.motos} 個，第 ${m.motoFloor} 層，編號 ${m.motoNo}`].filter(Boolean);
  return list.length ? list.join('；') : '有';
};
export const markPairs = (s: State): [string, string][] => {
  const m: Values = s.mark ?? {};
  const text = (id: string) => (!m[id] ? '還沒填' : id === 'area' ? `${m.area} 平方公尺` : id === 'lotNos' ? `${s.asset.section} ${m.lotNos} 地號` : m[id]);
  return [...BASE, ...EXTRA].map((f): [string, string] => [f.name, text(f.id)]).concat([['車位', parkText(m) ? cj(parkText(m)) : '還沒填']]);
};
const markCheck = (v: Values): Values => ({
  area: v.area && !(/^\d+(\.\d{1,2})?$/.test(v.area) && Number(v.area) > 0) ? '請填數字，最多兩位小數，例如 62.15。' : '',
  cars: has(v) && v.cars && v.motos && !(Number(v.cars) + Number(v.motos)) ? '有車位時，汽車位和機車位不能都是 0。' : '',
});
/** 沒有顯示出來的車位細項不留。 */
const markOf = (old: Values, v: Values): Values => {
  const m = { ...old, ...v };
  for (const f of PARK) if (f.show && !f.show(m)) delete m[f.id];
  return m;
};
export const markAct = ({ s, act }: Ui): Act => ({
  label: s.mark ? '修改房屋標示' : '補上房屋標示',
  ask: () => ({
    title: s.mark ? '修改房屋標示' : '補上房屋標示',
    text: '照謄本「標示部」填，就是寫房子多大、做什麼用的那一段。可以先留空，簽租約以前再補齊。專有部分是只屬於你的空間，共有部分是大家一起用的。',
    fields: [...BASE, ...EXTRA, ...PARK].map((f) => ({ ...f, optional: true })),
    init: s.mark ?? {},
    check: markCheck,
    ok: '存好',
    go: (v) => act([{ type: 'mark', mark: markOf(s.mark ?? {}, v) }], '房屋標示存好了。'),
  }),
});
/** 簽租約以前補齊：只問還缺的、租約用得到的那幾格。 */
export const fillMarkAct = ({ s, act }: Ui): Act => ({
  label: '補齊房屋資料',
  ask: () => {
    const m: Values = s.mark ?? {};
    const gap = markGap(s);
    return {
      title: '補齊租約上的房屋資料',
      text: '照謄本「標示部」填，就是寫房子多大、做什麼用的那一段。這裡只問租約用得到、還沒填的。填過一次，以後的租約不用再填。',
      fields: [...BASE.filter((f) => !m[f.id]), ...(gap.some((x) => x.includes('車')) ? PARK : [])],
      init: m,
      check: markCheck,
      ok: '存好',
      go: (v) => act([{ type: 'mark', mark: markOf(m, v) }], '房屋資料補齊了，可以簽名了。'),
    };
  },
});
/** 租約寫好、房屋標示還沒齊的時候，這一件先做這個。 */
export const markNow = (ui: Ui, edit: Act, drop: Act): Now => ({
  headline: '租約上的房屋資料還沒填齊',
  detail: `還缺：${markGap(ui.s).join('、')}。這些會印在租約上，補齊才能簽名。`,
  main: fillMarkAct(ui),
  second: [edit],
  more: [drop],
});
/** 謄本太舊只提醒，照樣能送。三個月是平台自己定的，法律沒有規定期限。 */
export const gotOnHint = (s: State) => (v: Values) => (toDate(v.gotOn ?? '') && oldDate(toDate(v.gotOn)!, s.today) ? '這份謄本超過 3 個月了。之後可能多了抵押、查封或換了人，建議重新申請一份。仍然可以送出。' : undefined);
export const copyAct = ({ s, act }: Ui, again = false): Act => ({
  label: again ? '換一份再送' : '換新謄本',
  ask: () => ({
    title: '換一份新的謄本',
    text: `現在這一份是 ${s.title.printedOn} 的。買賣、還清貸款之後，登記會變，要申請新的謄本才看得到。核對好以前，畫面仍是現在這一份。`,
    fields: [
      { id: 'file', label: '第二類謄本', kind: 'file', hint: 'PDF 或照片都可以。' },
      { id: 'gotOn', label: '謄本是哪一天申請的', kind: 'date', hint: gotOnHint(s) },
    ],
    check: (v) => ({ gotOn: badDay.newCopy(s, v.gotOn) }),
    ok: '送出新謄本',
    go: (v) => act([{ type: 'newCopy', file: v.file, gotOn: v.gotOn }], '新謄本送出了，等平台核對。'),
  }),
});
export const dropCopy = ({ s, act }: Ui): Act => ({ label: '收回新謄本', ask: () => ({ title: '收回新謄本？', text: `會照舊用 ${s.title.printedOn} 的那一份。`, ok: '收回新謄本', go: () => act([{ type: 'dropCopy' }], '新謄本收回了，照舊用原本那一份。') }) });

/* ---------- 查封 ---------- */
/** 法院准許的文件。查封中只有這一條路能繼續簽。 */
export const courtAct = ({ s, act }: Ui): Act | null =>
  !seizureOf(s) || s.court?.stage === 'ok'
    ? null
    : s.court
      ? { label: '收回法院文件', ask: () => ({ title: '收回法院文件？', text: '收回之後可以換一份再送。', ok: '收回', go: () => act([{ type: 'uncourt' }], '法院文件收回了。') }) }
      : { label: '上傳法院准許的文件', ask: () => ({ title: '上傳法院准許的文件', text: '法院書面准許出租時才能用。平台核對過，才能繼續簽約。', fields: [{ id: 'file', label: '法院的文件', kind: 'file' }], law: ['seized'], ok: '送出核對', go: (v) => act([{ type: 'court', file: v.file }], '法院文件送出了，等平台核對。') }) };
/** 寫好了，但房子有查封：先停在這裡，說清楚能怎麼辦。 */
export function seizedNow({ s }: Ui, edit: Act | null, drop: Act): Now | null {
  if (!seizedWhy(s)) return null;
  return { headline: '房子有查封，現在不能簽', detail: seizedWhy(s), main: { label: '看登記', name: '看登記：查封', href: PATH.title }, second: edit ? [edit] : [], more: [drop] };
}
/** 簽了買賣契約、還沒過戶。這時新簽或續約都會影響買方。 */
export const selling = (s: State): boolean => !!saleOf(s) && !s.transfer;
export const SELLING = '這間房子簽了買賣契約，等過戶。要新簽租約、續約或委託，先和買方說好。答應交空屋的，就不要再租出去。';
export const sellingLines = (s: State): string[] => (selling(s) ? [SELLING] : []);
/** 出租、委託、賣掉的第一步就先說：正在賣、查封、抵押、謄本太舊。 */
export const warnLines = (s: State, kind: 'lease' | 'mandate' | 'sale'): string[] => {
  const cleared = s.mortgageCleared && s.mortgageCleared <= s.today;
  return [
    ...(kind === 'sale' ? [] : sellingLines(s)),
    ...(kind === 'sale' ? (seizureOf(s) && !s.doneCopy ? ['這間房子有查封。查封塗銷前，地政機關不辦買賣過戶。先簽約、收訂金，可能交不出房子。'] : []) : seizedWhy(s) ? [seizedWhy(s)] : []),
    ...(kind === 'lease' ? [mortgageTell(s)] : kind === 'sale' && mortgageOf(s) && !cleared ? ['這間房子有抵押。過戶不會讓抵押消失，要和買方說好怎麼還清。'] : []),
    oldCopy(s),
  ].filter(Boolean);
};
export { courtSkips };

/* ---------- 共有的房子賣掉整間 ---------- */
/** 只記錄與提醒，不擋記過戶（土地法第 34 條之 1）。 */
export function shareSaleActs({ s, act }: Ui): { agree: Act; notice: Act } | null {
  if (!shared(s)) return null;
  const x = saleShareOf(s);
  return {
    agree: {
      label: x.file || x.yes.length > 1 ? '修改誰同意' : '記下誰同意賣',
      ask: () => ({
        title: '哪幾位共有人同意賣掉整間？',
        text: '你自己算同意，不用另外選。這是你自己記的，平台沒有核對。',
        fields: [
          { id: 'rows', label: '同意的共有人', kind: 'checks', missing: '還沒選有誰同意。', options: others(s).map((o) => ({ value: rowKey(o), label: o.name, note: s.title.hold === 'joint' ? `登記次序 ${o.order}` : `登記次序 ${o.order}，應有部分 ${shareText(o)}` })) },
          { id: 'file', label: '同意出售的文件', kind: 'file', optional: true },
        ],
        init: { rows: (s.saleShare?.rows ?? []).join(',') },
        law: ['shareSale'],
        ok: '記下來',
        go: (v) => act([{ type: 'saleShare', rows: v.rows.split(','), file: v.file }], '同意賣掉的共有人記好了。'),
      }),
    },
    notice: {
      label: x.notice ? '修改通知日期' : '記下書面通知',
      ask: () => ({
        title: '哪一天書面通知其他共有人？',
        text: '通知要寫賣多少錢、怎麼付，並請對方在 15 天內說要不要用同樣的條件買。15 天沒有回覆，就當作不買。',
        fields: [
          { id: 'date', label: '通知的日期', kind: 'date' },
          { id: 'file', label: '通知的檔案', kind: 'file', optional: true },
        ],
        init: { date: x.notice ?? s.today },
        check: (v): Record<string, string> => ({ date: v.date > s.today ? `今天是 ${s.today}，還沒到這一天。` : '' }),
        law: ['shareSale'],
        ok: '記下來',
        go: (v) => act([{ type: 'saleShare', notice: v.date, noticeFile: v.file }], `記下 ${v.date} 書面通知其他共有人。`),
      }),
    },
  };
}
/* ---------- 共有人同意 ---------- */
const KINDS = ['共有人同意書', '管理約定'];
const consentAct = ({ s, act }: Ui, c: Case): Act => {
  const got = new Set(consentsOf(c).filter((x) => x.stage === 'ok').flatMap((x) => x.rows));
  const left = others(s).filter((o) => !got.has(rowKey(o)));
  return {
    label: '放進同意書',
    ask: () => ({
      title: '放進共有人同意書',
      text: '平台核對過才算數。你自己算同意，不用另外放。',
      fields: [
        { id: 'rows', label: '這份文件上有誰同意', kind: 'checks', missing: '還沒選有誰同意。', options: left.map((o) => ({ value: rowKey(o), label: o.name, note: s.title.hold === 'joint' ? `登記次序 ${o.order}` : `登記次序 ${o.order}，應有部分 ${shareText(o)}` })) },
        { id: 'kind', label: '文件種類', kind: 'select', options: KINDS.map((x) => ({ value: x, label: x })), hint: (v) => (v.kind === '管理約定' ? '共有人之間約好怎麼管理房子的文件，要寫明能出租。' : undefined) },
        { id: 'file', label: '文件檔案', kind: 'file' },
      ],
      init: { kind: KINDS[0] },
      ok: '送出核對',
      go: (v) => act([{ type: 'consent', id: c.id, rows: v.rows.split(','), kind: v.kind, file: v.file }], '同意書送出了，等平台核對。'),
    }),
  };
};
/** 內容寫好、共有人同意還不夠的時候，這一件先做這個。夠了就回 null。 */
export function consentNow(ui: Ui, c: Case, edit: Act, drop: Act): Now | null {
  if (!consentGap(ui.s, c)) return null;
  const wait = pendingConsent(c);
  const back = consentsOf(c).at(-1)?.stage === 'back';
  return {
    headline: wait ? '等平台核對共有人同意書' : back ? '同意書被退回了，請換一份' : '還要其他共有人同意，才能簽名寄出',
    detail: cj(`${consentRule(ui.s)}現在 ${consentCount(ui.s, c)}。`),
    main: wait ? null : consentAct(ui, c),
    second: [edit],
    more: [...(wait ? [{ label: '收回同意書', ask: () => ({ title: '收回同意書？', text: '收回之後可以換一份再送。', ok: '收回同意書', go: () => ui.act([{ type: 'unconsent', id: c.id }], '同意書收回了。') }) } as Act] : []), drop],
    skips: wait ? consentSkips(c) : [],
  };
}

/** 簽名寄出以前要看到的登記資料。 */
export const signLines = (s: State, kind: 'lease' | 'mandate' = 'lease'): string[] => (s.title ? [cj(`登記：${titleNo(s.asset)}`), ...(s.mark?.use ? [cj(`房屋：${s.mark.floors}，專有部分 ${s.mark.area} 平方公尺，${s.mark.use}，${s.mark.parking === '有' ? parkText(s.mark) : '沒有車位'}`)] : []), `抵押與查封：${R.limits(s)}（${s.title.printedOn} 的謄本）`, ...warnLines(s, kind)] : []);
