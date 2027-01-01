import { lineOf, matterColumns, matterRow, pastTab, soldTodo } from './asset-view';
import { isDoing, isOver } from './case-docs';
import { saleLeft } from './sale-rows';
import { cj, mandateStep, type Case, type State } from './store';
import type { Ui } from './ui';
import { diffOf } from './undo';
import { todosOf } from './unit-acts';
import type { Block, PageView } from './view';

// 正在辦的事（#1834）：每一份合約、委託與買賣走到哪裡，哪一件在等你。名稱是使用者 2026-12-26 指定的。
// 等你辦的和資產主頁的待辦同一份，只留和合約、委託、買賣有關的；房子本身的（例如查封）留在資產主頁。

/** 過戶之後，委託還做到約定的那一天，不算結束。 */
const ended = (s: State, c: Case) => (c.type === 'mandate' ? mandateStep(s, c) === 'done' : isOver(s, c));

export function assetMattersView(ui: Ui): PageView {
  const { s } = ui;
  const mine = (key: string) => key === 'sale' || s.cases.some((c: Case) => key === c.id || key.startsWith(`${c.id}-`));
  const todosIn = (x: Ui) => todosOf(x).filter((t) => mine(t.key));
  const lines = s.transfer ? soldTodo(ui) : todosIn(ui).map((t) => lineOf(ui, t));
  const left = s.transfer ? saleLeft(ui).all : 0;
  const cases: Case[] = [...s.cases].reverse();
  const doing = cases.filter((c) => isDoing(s, c) || (left > 0 && c.type === 'sale'));
  const running = cases.filter((c) => !doing.includes(c) && !ended(s, c));
  const over = cases.filter((c) => !doing.includes(c) && !running.includes(c));
  const table = (name: string, title: string | undefined, list: readonly Case[]): Block => ({ kind: 'table', name, title, note: title ? `${list.length} 件` : undefined, columns: matterColumns, rows: list.map((c) => matterRow(ui, c)), first: 10, per: '件' });
  const none = !doing.length && !running.length;
  return {
    title: '正在辦的事',
    statuses: s.transfer ? [{ label: '以前持有的', tone: 'neutral' }] : [],
    context: cj(`${s.asset.name}的合約、委託與買賣`),
    actions: [],
    menu: [],
    changed: diffOf(ui.store.last?.before, s, (x) => (x.transfer ? 0 : todosIn({ ...ui, s: x }).length)).text,
    main: [
      ...(none && !lines.length ? [] : [{ kind: 'todo', title: '等你辦的', count: lines.length ? `${lines.length} 件` : undefined, hero: true, empty: '現在沒有等你辦的。', lines } as const]),
      ...(doing.length ? [table('doing', '還沒辦完', doing)] : []),
      ...(running.length ? [table('running', '現在有效', running)] : []),
      ...(none ? [{ kind: 'empty', text: s.transfer ? '交接都辦完了，沒有正在辦的事。' : '現在沒有合約、委託或買賣。要出租、委託或賣掉，從資產主頁開始。' } as const] : []),
    ],
    tabs: s.cases.length ? [{ key: 'over', label: '以前的', count: over.length, blocks: over.length ? [table('over', undefined, over)] : [{ kind: 'empty', text: '還沒有結束的合約、委託或買賣。' }] }, pastTab(s)] : [],
  };
}
