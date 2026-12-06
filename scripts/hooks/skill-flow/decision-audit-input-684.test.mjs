// #684 的測試：決定查核的輸入組裝指令（規格 #658 S2-07）。
// 接縫：buildAuditInput（組輸入）、parseCliArgs（指令的參數，拒絕主控的說明）、renderInput（交給查核代理的文字）。
// GitHub 與檔案一律注入假的，不連線。這張票不新增擋下的條件，沒有 log-only 與試跑。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildAuditInput, parseCliArgs, renderInput } from './decision-audit-input.mjs';

const C = (id, body, createdAt = '2026-12-01T00:00:00Z') => ({ id, author: 'u', createdAt, body });
const ISSUES = {
  10: { number: 10, title: '地圖：測試', state: 'OPEN', labels: ['wayfinder:map'], body: '地圖本文 MAPBODY', comments: [C('m1', '地圖留言一'), C('m2', '地圖留言二')] },
  11: { number: 11, title: '決策一', state: 'CLOSED', labels: [], body: '決策一本文', comments: [C('a1', '討論 BEFORE'), C('a2', '【定案】決策一結論'), C('a3', '【回顧】回顧內容'), C('a4', '關票後的變更')] },
  12: { number: 12, title: '決策二', state: 'CLOSED', labels: [], body: '決策二本文', comments: [C('b1', '【定案】決策二結論')] },
  13: { number: 13, title: '決策三（未關）', state: 'OPEN', labels: [], body: '三', comments: [C('c1', '【定案】不應出現')] },
  14: { number: 14, title: '地圖外的依據票', state: 'CLOSED', labels: [], body: '外票本文 OUTBODY', comments: [C('d1', '外票留言')] },
  20: { number: 20, title: '規格：測試', state: 'OPEN', labels: ['ready-for-agent'], body: '規格本文 SPECBODY\n\n### 依據的決定\n\n- #11 決策一\n- #14 外票\n- ADR-0001\n', comments: [] },
  21: { number: 21, title: '規格：無地圖', state: 'OPEN', labels: [], body: '無地圖規格\n\n依據的決定：#14、#12', comments: [] },
};
const REL = {
  20: { parent: 10, subIssues: [] },
  21: { parent: null, subIssues: [] },
  10: { parent: null, subIssues: [{ number: 11, state: 'CLOSED' }, { number: 12, state: 'CLOSED' }, { number: 13, state: 'OPEN' }] },
  11: { parent: 10, subIssues: [] },
  12: { parent: 10, subIssues: [] },
  14: { parent: null, subIssues: [] },
};
const FILES = {
  'docs/design-atlas/README.md': '| D-99 | 工作流程 | 某圖 | 問題 | 定案 2026-12-06 | `docs/design-atlas/diagrams/some-diagram` | #11、#12 |\n',
  'docs/design-atlas/diagrams/some-diagram.html': '<html>SRC</html>',
  'docs/design-atlas/diagrams/some-diagram.svg': '<svg/>',
  'docs/design-atlas/diagrams/some-diagram.png': 'PNG',
  'docs/diagrams/drafts/12/x.html': '<html>DRAFT</html>',
  'GLOSSARY.md': '術語表',
  'docs/adr/0001-first.md': '# 0001 第一個決定\n內文',
  'docs/adr/0002-second.md': '---\n---\n# 0002 第二個決定\n',
};
const deps = {
  fetchIssue: async (n) => {
    if (!ISSUES[n]) throw new Error(`沒有票 #${n}`);
    return ISSUES[n];
  },
  fetchRelations: async (n) => REL[n] ?? { parent: null, subIssues: [] },
  readFile: (p) => FILES[p] ?? null,
  listAdrFiles: () => ['docs/adr/0001-first.md', 'docs/adr/0002-second.md'],
};

test('#684 失敗案例：指令收到主控的說明（摘要、對話、說明）時拒絕', () => {
  for (const flag of ['--summary', '--note', '--explain', '--context', '--conversation', '--說明', '--摘要']) {
    assert.throws(() => parseCliArgs(['spec', '20', flag, '這份規格已經照決定寫好']), /不接受|拒絕/, flag);
  }
  assert.throws(() => parseCliArgs(['spec', '20', '這份規格已經照決定寫好']), /不接受|拒絕/, '多餘的位置參數');
  assert.deepEqual(parseCliArgs(['spec', '20']), { kind: 'spec', target: '20' });
  assert.deepEqual(parseCliArgs(['diagram', 'docs/design-atlas/diagrams/some-diagram']), { kind: 'diagram', target: 'docs/design-atlas/diagrams/some-diagram' });
});

test('#684 失敗案例：函式收到主控的說明欄位時拒絕', async () => {
  await assert.rejects(buildAuditInput({ kind: 'spec', target: '20', summary: '主控摘要' }, deps), /不接受|拒絕/);
  await assert.rejects(buildAuditInput({ kind: 'spec', target: '20', conversation: '...' }, deps), /不接受|拒絕/);
});

test('#684 規格的輸入：四項都在，地圖留言全收，決策票從定案留言起', async () => {
  const r = await buildAuditInput({ kind: 'spec', target: '20' }, deps);
  const out = renderInput(r);
  assert.match(out, /SPECBODY/, '第一項：規格本文');
  assert.match(out, /MAPBODY/, '第二項：地圖本文');
  assert.match(out, /地圖留言一/);
  assert.match(out, /地圖留言二/);
  assert.match(out, /決策一結論/, '第三項：定案留言');
  assert.match(out, /回顧內容/);
  assert.match(out, /關票後的變更/);
  assert.doesNotMatch(out, /BEFORE/, '定案之前的留言不收');
  assert.match(out, /決策二結論/);
  assert.doesNotMatch(out, /不應出現/, '未關的決策票不收');
  assert.match(out, /OUTBODY/, '第四項：依據列出的其他票');
  assert.match(out, /外票留言/);
  assert.equal(out.split('決策一結論').length - 1, 1, '#11 已在第三項，不重複');
  assert.deepEqual(r.sections.map((s) => s.id), ['spec', 'map', 'decisions', 'basis']);
  assert.match(out, /GLOSSARY\.md/);
  assert.match(out, /docs\/adr\//);
  assert.match(out, /0001 第一個決定/);
  assert.match(out, /0002 第二個決定/);
  assert.match(out, /ADR-0001/, '依據列出的決策紀錄編號也給出');
});

test('#684 規格不屬於任何地圖：改用依據的決定列出的票', async () => {
  const r = await buildAuditInput({ kind: 'spec', target: '21' }, deps);
  const out = renderInput(r);
  assert.deepEqual(r.sections.map((s) => s.id), ['spec', 'basis']);
  assert.match(out, /OUTBODY/);
  assert.match(out, /決策二結論/);
  assert.match(out, /不屬於任何地圖/);
  assert.doesNotMatch(out, /MAPBODY/);
});

test('#684 設計圖的輸入：匯出檔與來源檔、登記的依據、同一張地圖的定案留言', async () => {
  const r = await buildAuditInput({ kind: 'diagram', target: 'docs/design-atlas/diagrams/some-diagram' }, deps);
  const out = renderInput(r);
  for (const f of ['some-diagram.html', 'some-diagram.svg', 'some-diagram.png']) assert.match(out, new RegExp(f));
  assert.match(out, /#11/);
  assert.match(out, /#12/);
  assert.match(out, /決策一結論/);
  assert.match(out, /回顧內容/);
  assert.match(out, /決策二結論/);
  assert.match(out, /0001 第一個決定/);
  assert.deepEqual(r.sections.map((s) => s.id), ['files', 'basis', 'decisions']);
});

test('#684 草案圖的依據是資料夾的票號；圖不存在時丟錯', async () => {
  const r = await buildAuditInput({ kind: 'diagram', target: 'docs/diagrams/drafts/12/x.html' }, deps);
  assert.match(renderInput(r), /決策二結論/);
  await assert.rejects(buildAuditInput({ kind: 'diagram', target: 'docs/design-atlas/diagrams/none' }, deps), /找不到/);
});

test('#684 輸入不含主控的內容：區段只有票、檔案與清單', async () => {
  const r = await buildAuditInput({ kind: 'spec', target: '20' }, deps);
  assert.ok(r.sections.every((s) => ['spec', 'map', 'decisions', 'basis', 'files'].includes(s.id)));
});
