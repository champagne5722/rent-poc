// 登記資料能做的事：換新謄本、補房屋標示、放共有人同意書。出租、代管、賣房、資產頁都問這裡。
import type { FieldDef } from './form';
import type { Now } from './lease-acts';
import { R, badDay, cj, consentCount, consentGap, consentRule, consentSkips, consentsOf, others, pendingConsent, rowKey, seizureOf, shareText, titleNo, type Case, type State, type Values } from './store';
import type { Act, Ui } from './ui';

/** 補房屋標示的欄位。名稱照正式系統的登記標示。全部能之後再補。 */
const MARK: (FieldDef & { name: string })[] = [
  { id: 'area', name: '專有部分面積', label: '專有部分面積（平方公尺）', kind: 'text', half: true, optional: true, placeholder: '例如：62.15' },
  { id: 'use', name: '主要用途', label: '主要用途', kind: 'text', half: true, optional: true, placeholder: '例如：住家用' },
  { id: 'floors', name: '各層面積', label: '各層面積', kind: 'text', optional: true, placeholder: '例如：三層 62.15' },
  { id: 'annex', name: '附屬建物', label: '附屬建物', kind: 'text', half: true, optional: true, placeholder: '例如：陽台 8.2' },
  { id: 'common', name: '共有部分', label: '共有部分', kind: 'text', half: true, optional: true, placeholder: '例如：大廳 12.3' },
  { id: 'lotNos', name: '坐落地號', label: '坐落地號', kind: 'text', half: true, optional: true, placeholder: '例如：56' },
  { id: 'parking', name: '車位', label: '車位', kind: 'select', half: true, optional: true, options: ['有', '沒有'].map((x) => ({ value: x, label: x })) },
];
export const markPairs = (s: State): [string, string][] => MARK.map((f) => [f.name, s.mark?.[f.id] ? (f.id === 'area' ? `${s.mark.area} 平方公尺` : f.id === 'lotNos' ? `${s.asset.section} ${s.mark.lotNos} 地號` : s.mark[f.id]) : '還沒填']);
export const markAct = ({ s, act }: Ui): Act => ({
  label: s.mark ? '修改房屋標示' : '補上房屋標示',
  ask: () => ({
    title: s.mark ? '修改房屋標示' : '補上房屋標示',
    text: '照謄本「標示部」填，就是寫房子多大、做什麼用的那一段。沒有的留空。專有部分是只屬於你的空間，共有部分是大家一起用的。',
    fields: MARK,
    init: s.mark ?? {},
    check: (v): Values => (v.area && !(Number(v.area) > 0) ? { area: '請填數字，例如 62.15。' } : ({} as Values)),
    ok: '存好',
    go: (v) => act([{ type: 'mark', mark: v }], '房屋標示存好了。'),
  }),
});
export const copyAct = ({ s, act }: Ui, again = false): Act => ({
  label: again ? '換一份再送' : '換新謄本',
  ask: () => ({
    title: '換一份新的謄本',
    text: `現在這一份是 ${s.title.printedOn} 的。買賣、還清貸款之後，登記會變，要申請新的謄本才看得到。核對好以前，畫面仍是現在這一份。（系統還沒做換謄本，這裡先畫出來。）`,
    fields: [
      { id: 'file', label: '第二類謄本', kind: 'file', hint: 'PDF 或照片都可以。' },
      { id: 'gotOn', label: '謄本是哪一天申請的', kind: 'date' },
    ],
    check: (v) => ({ gotOn: badDay.newCopy(s, v.gotOn) }),
    ok: '送出新謄本',
    go: (v) => act([{ type: 'newCopy', file: v.file, gotOn: v.gotOn }], '新謄本送出了，等平台核對。'),
  }),
});
export const dropCopy = ({ s, act }: Ui): Act => ({ label: '收回新謄本', ask: () => ({ title: '收回新謄本？', text: `會照舊用 ${s.title.printedOn} 的那一份。`, ok: '收回新謄本', go: () => act([{ type: 'dropCopy' }], '新謄本收回了，照舊用原本那一份。') }) });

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
export const signLines = (s: State): string[] => (s.title ? [cj(`登記：${titleNo(s.asset)}`), `抵押與查封：${R.limits(s)}（${s.title.printedOn} 的謄本）`, ...(seizureOf(s) ? ['有查封時，房子可能被拍賣。先讓對方知道，再決定要不要簽。'] : [])] : []);
