import { copyHeed } from './asset-view';
import { docAbout, docAct, docsOf, putDocAny } from './case-docs';
import { cj } from './store';
import type { Ui } from './ui';
import { diffOf } from './undo';
import type { Block, PageView, TabView } from './view';

// 文件（#1834，規格 #1587 的使用者原話：文件掛在資產下，再關聯到案件）：這間房子的每一份文件，和它跟什麼有關。

/* eslint-disable @typescript-eslint/no-explicit-any */
const FIRST = 10;
export function assetDocsView(ui: Ui): PageView {
  const { s } = ui;
  const docs = docsOf(s);
  const tableOf = (name: string, list: readonly any[], empty: string): Block[] =>
    list.length
      ? [
          {
            kind: 'table',
            name,
            columns: [{ label: '文件' }, { label: '和什麼有關' }, { label: '日期' }],
            rows: list.map((d) => {
              const about = docAbout(s, d);
              return { id: d.id, name: d.name, cells: [{ strong: d.name }, about.href ? { href: about.href, text: about.text } : about.text, d.date ?? ''], acts: { main: docAct(ui, d) } };
            }),
            first: FIRST,
            per: '份',
          },
        ]
      : [{ kind: 'empty', text: empty }];
  const tab = (key: string, label: string, list: readonly any[], empty: string): TabView => ({ key, label, count: list.length, blocks: tableOf(key, list, empty) });
  const on = (...kinds: string[]) => docs.filter((d) => kinds.includes(d.on));
  const heeds = s.transfer ? [] : copyHeed(s);
  return {
    title: '文件',
    statuses: s.transfer ? [{ label: '以前持有的', tone: 'neutral' }] : [],
    context: cj(`${s.asset.name}，${docs.length ? `一共 ${docs.length} 份${docs[0].date ? `，最近一份是 ${docs[0].date}` : ''}` : '還沒有文件'}`),
    // 房子賣掉以後只能看（規則檔），不放按了會被擋下的按鈕
    primary: s.transfer ? undefined : putDocAny(ui),
    actions: [],
    menu: [],
    changed: diffOf(ui.store.last?.before, s, () => 0).text,
    main: [...(heeds.length ? [{ kind: 'heeds', title: '要知道', items: heeds } as const] : []), ...(docs.length ? [] : [{ kind: 'empty', text: '還沒有文件。謄本、保單、合約都可以放進來。' } as const])],
    tabs: docs.length
      ? [
          tab('all', '全部', docs, ''),
          tab('case', '合約與買賣', on('case'), '還沒有合約、委託或買賣的文件。簽好之後會自動放進來。'),
          tab('entry', '單據', on('entry'), '還沒有單據。記一筆的時候可以附上。'),
          tab('house', '房子本身', docs.filter((d) => !['case', 'entry'].includes(d.on)), '還沒有房子本身的文件，例如謄本、保單。'),
        ]
      : [],
  };
}
