import { leaseStatus } from './lease-acts';
import { mandateStatus } from './mandate-acts';
import { NO_END, R, caseName, caseOf, cj, label, mandateStep, saleOf, stepOf, termText, waitOf, type Case, type Entry, type State } from './store';
import { casePath, viewPath, type Act, type Status, type Ui } from './ui';

// 兩頁都會用到的：一件事的狀況、一份文件和什麼有關。

/* eslint-disable @typescript-eslint/no-explicit-any */
export const caseStatus = (s: State, c: Case): Status => (c.type === 'lease' ? leaseStatus(s, c) : c.type === 'mandate' ? mandateStatus(s, c) : s.transfer ? { label: '已過戶', tone: 'neutral' } : { label: '等過戶', tone: 'warning' });
/** 真的在辦的：還沒開始的，和還沒收尾的。住進去、管起來之後就不算「正在辦」。 */
export const isDoing = (s: State, c: Case) => s.transfer ? c.type === 'lease' && (['settle', 'refund'].includes(stepOf(s, c)) || !!waitOf(c)) : (c.type === 'lease' ? !['living', 'owing', 'closed'].includes(stepOf(s, c)) : c.type === 'mandate' ? !['running', 'done'].includes(mandateStep(s, c)) : !s.transfer);
export const isOver = (s: State, c: Case) => s.transfer ? !isDoing(s, c) : (c.type === 'lease' ? stepOf(s, c) === 'closed' : c.type === 'mandate' ? mandateStep(s, c) === 'done' : !!s.transfer);

/** 一件事的期間。 */
export const spanOf = (c: Case): string => (!c.from ? '' : c.movedOut || c.to !== NO_END ? `${c.from} 到 ${c.lastDay || (c.movedOut && c.endedBy !== '續約' ? c.movedOut : c.to)}` : termText(c));
/** 新的在前；同一天的，後放的在前。 */
export const docsOf = (s: State): any[] => s.docs.map((d: any, i: number) => ({ d, i })).sort((a: any, b: any) => (a.d.date === b.d.date ? b.i - a.i : a.d.date < b.d.date ? 1 : -1)).map((x: any) => x.d);

export const docAbout = (s: State, d: any): { text: string; href?: string } => {
  const c = d.on === 'case' ? caseOf(s, d.onId) : d.on === 'entry' ? null : undefined;
  if (c) return { text: caseName(s, c) + (c.who && c.type !== 'sale' ? `，${c.who}` : ''), href: casePath(c) };
  if (d.on === 'entry') return { text: s.entries.find((e: Entry) => e.id === d.onId)?.item ?? '', href: viewPath('money') };
  if (d.on === 'reg') return { text: cj(`${label(s, s.regs.find((r: any) => r.id === d.onId)?.units ?? [])}借用`) };
  return { text: s.asset.name };
};
/** 買賣合約的賣價讀買賣案件上那一個，過戶時改了價這裡跟著變。 */
function linesOfDoc(s: State, d: any): string[] {
  const lines: string[] = d.info?.length ? d.info : [`檔案：${d.name}`];
  const sale = saleOf(s);
  return d.id === sale?.doc ? [`賣價：${sale!.price ? `${R.money(sale!.price)} 元` : '還沒填'}`, ...lines] : lines;
}
/** 看一份文件的內容。原型沒有真的檔案，只列出重點。 */
export const docAct = (ui: Ui, d: any): Act => ({
  label: '看內容',
  name: `看內容：${d.name}`,
  ask: () => ({ title: d.name, text: `${d.date}，${docAbout(ui.s, d).text}`, lines: linesOfDoc(ui.s, d), ok: '看完了', cancel: d.own ? '拿掉這份' : undefined, view: true, onCancel: d.own ? () => void ui.act([{ type: 'dropDoc', id: d.id }], `「${d.name}」拿掉了。`) : undefined, go: () => '' }),
});
/** 文件頁的「放一份文件」：多問一欄和什麼有關。 */
export const putDocAny = (ui: Ui): Act => {
  const { s } = ui;
  const cases = s.cases as Case[];
  return {
    label: '放一份文件',
    ask: () => ({
      title: '放一份文件',
      text: '會一直跟著這間房子。單據請附在現金帳的那一筆。',
      fields: [
        { id: 'name', label: '這是什麼', kind: 'text', placeholder: '例如：火險保單' },
        { id: 'file', label: '檔案', kind: 'file' },
        ...(cases.length ? [{ id: 'about', label: '和什麼有關', kind: 'select' as const, options: [{ value: 'asset', label: s.asset.name }, ...cases.map((c) => ({ value: c.id as string, label: caseName(s, c) + (c.who && c.type !== 'sale' ? `，${c.who}` : '') }))] }] : []),
      ],
      init: { about: 'asset' },
      ok: '放好',
      go: (v) => ui.act([{ type: 'putDoc', name: v.name, file: v.file, ...(v.about === 'asset' ? { on: 'asset' } : { on: 'case', onId: v.about }) }], `「${v.name}」放好了。`),
    }),
  };
};
export const putDoc = (ui: Ui, on: 'asset' | 'case', onId?: string): Act => ({
  label: '放一份文件',
  ask: () => ({
    title: '放一份文件',
    text: '會一直跟著這間房子。',
    fields: [
      { id: 'name', label: '這是什麼', kind: 'text', placeholder: '例如：火險保單' },
      { id: 'file', label: '檔案', kind: 'file' },
    ],
    ok: '放好',
    go: (v) => ui.act([{ type: 'putDoc', name: v.name, file: v.file, on, onId }], `「${v.name}」放好了。`),
  }),
});
