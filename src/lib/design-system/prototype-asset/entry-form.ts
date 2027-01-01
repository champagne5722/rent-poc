import type { DashboardFormTemplateProps } from '@/components/reui/templates/DashboardFormTemplate';
import type { FormGroupDef, FormValues } from '@/components/reui/templates/form-fields';
import { catsFor, BOOK_CATS } from './book';
import { toDate } from './form';
import { COUNTED } from './money-view';
import { amount, caseName, entryLock, saleOf, type Case, type Entry, type State } from './store';
import { yuan, type Ui } from './ui';

// 記一筆與修正一筆（#1834，規格 #1587）：同一張表單。欄位照規格：收或付、金額、日期、類別、哪裡必填；說明、案件與單據選填。
// 送出走規則檔的 addEntry、fixEntry；擋下的原因原樣寫在按鈕上方。

export const ENTRY_SITUATIONS = { invalid: '欄位錯誤', submitting: '送出中', failed: '送出失敗' } as const;
export type EntrySituation = keyof typeof ENTRY_SITUATIONS;
const ALL = 'all';
const NONE = 'none';
const LONG = '頂樓加蓋與後棟增建之間的伸縮縫防水重做，含鷹架、清運與三個月後回來補第二次的材料費，師傅說下雨天要延後';

/** 選了類別之後的一句話：是什麼、算不算進合計。 */
function catHint(name: string): string {
  const cat = BOOK_CATS.find((c) => c.name === name);
  if (!cat) return '';
  return COUNTED.includes(name) || cat.hint.includes('不算進') ? cat.hint : `${cat.hint}不算進「收入扣掉支出」。`;
}

function groupsOf(s: State, fixing: boolean): FormGroupDef[] {
  const cases = (s.cases as Case[]).filter((c) => c.stage !== 'recruit');
  return [
    {
      id: 'entry',
      rows: [
        [
          { name: 'dir', label: '收到還是付出', kind: 'select', required: '還沒選收到還是付出。', options: [{ value: 'out', label: '付出' }, { value: 'in', label: '收到' }], clears: ['cat'] },
          { name: 'amount', label: '金額（元）', kind: 'text', inputMode: 'numeric', required: '還沒填金額。', check: (text) => (Number.isInteger(amount(text)) && amount(text) > 0 ? undefined : '請填大於 0 的整數。') },
          { name: 'date', label: '日期', kind: 'text', placeholder: '例如：2027-02-10', required: '還沒填日期。', check: (text) => (!toDate(text) ? '日期看不懂，或沒有這一天。' : toDate(text) > s.today ? `今天是 ${s.today}，還沒到這一天。` : undefined) },
        ],
        [
          {
            name: 'cat',
            label: '類別',
            kind: 'select',
            placeholder: '請選',
            required: '還沒選類別。',
            // 賣價記在買賣上，不在這裡另外記一筆（規則檔會擋）
            options: (v) => catsFor(v.dir).filter((c) => !(c.name === '賣出' && v.dir === 'in' && saleOf(s))).map((c) => ({ value: c.name, label: c.name })),
            description: (v) => catHint(v.cat),
          },
        ],
        [{ name: 'item', label: '說明（選填）', kind: 'text', placeholder: '例如：修水塔', description: '沒填就寫類別的名稱。' }],
        ...(s.units.length > 1 ? [[{ name: 'unit', label: '記在哪', kind: 'select', required: '還沒選記在哪。', options: [{ value: ALL, label: '整棟' }, ...s.units.map((u: { id: string; name: string }) => ({ value: u.id, label: u.name }))] } as const]] : []),
        // 修正時案件不變、單據會自己跟到修正後的那一筆
        ...(fixing
          ? []
          : [
              ...(cases.length ? [[{ name: 'case', label: '和哪件事有關（選填）', kind: 'select', options: [{ value: NONE, label: '不連' }, ...cases.map((c) => ({ value: c.id as string, label: `${caseName(s, c)}${c.who && c.type !== 'sale' ? `，${c.who}` : ''}` }))] } as const]] : []),
              [{ name: 'file', label: '單據（選填）', kind: 'file' } as const],
            ]),
      ],
    },
  ];
}

const blank = (s: State): FormValues => ({ dir: 'out', amount: '', date: s.today, cat: '', item: '', unit: ALL, case: NONE, file: '' });
const valuesOf = (s: State, e: Entry): FormValues => ({ dir: e.in ? 'in' : 'out', amount: String(e.in || e.out), date: e.date, cat: e.cat, item: e.item, unit: e.units.length === s.units.length ? ALL : e.units[0] });

type EntryForm = Pick<DashboardFormTemplateProps, 'groups' | 'initialValues' | 'pristineValues' | 'submit' | 'cancel' | 'leave' | 'start' | 'unavailable'>;
export interface EntryPage {
  title: string;
  form: EntryForm;
}
/** money：存好之後去的現金帳；link 補上起點。 */
export function entryPage(ui: Ui, { fix, situation, long, money, link }: { fix?: string; situation?: EntrySituation; long: boolean; money: string; link: (href: string) => string }): EntryPage {
  const { s } = ui;
  const e: Entry | undefined = fix ? s.entries.find((x: Entry) => x.id === fix) : undefined;
  const base = e ? valuesOf(s, e) : blank(s);
  const filled: FormValues = long || situation === 'submitting' || situation === 'failed' ? { ...base, amount: long ? '128000000' : '12000', cat: '持有的支出', item: long ? LONG : '修水塔' } : base;
  const run = async (v: FormValues) => {
    const units = !v.unit || v.unit === ALL ? s.units.map((u: { id: string }) => u.id) : e && e.units[0] === v.unit ? e.units : [v.unit];
    const sum = amount(v.amount);
    const item = v.item.trim() || v.cat;
    const entry = { item, amount: sum, date: toDate(v.date), cat: v.cat, dir: v.dir, units };
    const said = `${v.dir === 'in' ? '收到' : '付出'} ${yuan(sum)}`;
    const why = e ? ui.save([{ type: 'fixEntry', id: e.id, ...entry }], `修正好了：${item}，${said}。`, money) : ui.save([{ type: 'addEntry', ...entry, caseId: v.case && v.case !== NONE ? v.case : undefined, file: v.file || undefined }], `記好了：${item}，${said}。`, money);
    return why ? ({ kind: 'failed', message: why } as const) : ({ kind: 'done', href: link(money) } as const);
  };
  return {
    title: fix ? '修正這一筆' : '記一筆',
    form: {
      groups: groupsOf(s, !!fix),
      initialValues: filled,
      pristineValues: base,
      submit: { label: fix ? '存好修正' : '記下來', run },
      cancel: { label: '取消', href: link(money) },
      leave: { title: '還沒存，要離開嗎？', description: '剛才填的不會留下來。', confirm: '離開', cancel: '繼續填' },
      start: { showErrors: situation === 'invalid', submitting: situation === 'submitting', failure: situation === 'failed' ? '沒有存成功，剛才填的都還在。請再按一次。' : undefined },
      unavailable: fix ? (e ? entryLock(s, e) || undefined : '找不到這一筆。重新整理之後，剛才記的不會留著，請回現金帳再選一次。') : undefined,
    },
  };
}
