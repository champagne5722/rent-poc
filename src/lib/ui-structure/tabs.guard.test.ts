import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { CASE_TAB_LABEL, caseTabsPlan } from '@/lib/case-detail-tabs';
import { STATUTORY_CASE_KINDS } from '@/lib/cases/case-kind';
import { LEASE_CASE_STATES, MANAGEMENT_CASE_STATES } from '@/lib/cases/transitions';
import { registrationsTabLabel } from '@/lib/properties/registration-display';
import { readRepoFile, uiStructureSources } from './source-scan';

// K19：頁籤 2 到 6 項，每個標籤 2 到 6 個中文字（backoffice-ui 的 references/navigation.md「頁籤」）。
// 守門測試用 TypeScript 的語法樹找出範圍內每一處頁籤：<Tabs items={…}> 與 DetailPage 的 tabs={{ items: … }}。
// items 是陣列字面量時，直接量項數與字面量標籤。標籤是函式（registrationsTabLabel(n)）時，用代表性的數字呼叫後量。
// items 是變數或 map 時，必須在 DYNAMIC_ITEMS 登記並說明由誰保證，否則測試失敗。

const MIN_TABS = 2;
const MAX_TABS = 6;
const MIN_CHARS = 2;
const MAX_CHARS = 6;

/** 標籤是函式呼叫時，用這些代表性的數字呼叫後量字數。 */
const LABEL_FUNCTIONS: Readonly<Record<string, (n: number) => string>> = {
  registrationsTabLabel,
};
const SAMPLE_COUNTS = [0, 1, 9, 10, 99, 100, 1000];

/** items 不是陣列字面量的地方，與保證它的測試。 */
const DYNAMIC_ITEMS: Readonly<Record<string, string>> = {
  'src/components/CaseDetail.tsx': 'items 來自 caseTabsPlan，下面的「案件詳情」測試列舉所有輸入',
  'src/components/ContractDetail.tsx': 'items 是同檔的 tabItems 陣列字面量：簽署、合約內容、文件與歷程三項；新版型（#786）去掉簽署，剩兩項',
  'src/components/page/DetailPage.tsx': '版型把頁面傳來的 items 轉成 antd 的 Tabs，項數與標籤由各頁面的呼叫處檢查',
};

interface TabsSite {
  file: string;
  line: number;
  kind: 'array' | 'dynamic';
  /** 陣列字面量的項數；dynamic 是 0。 */
  count: number;
  labels: string[];
}

/** 量字數：去掉數字與空白後，剩下的必須全是中文字。 */
function cjkOf(label: string): string {
  return label.replace(/[\s0-9]/g, '');
}

function sitesOf(file: string, source: string): TabsSite[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const sites: TabsSite[] = [];
  const lineOf = (node: ts.Node) => sf.getLineAndCharacterOfPosition(node.getStart()).line + 1;

  const readItems = (expr: ts.Expression, node: ts.Node) => {
    const target = ts.isParenthesizedExpression(expr) ? expr.expression : expr;
    if (!ts.isArrayLiteralExpression(target)) {
      sites.push({ file, line: lineOf(node), kind: 'dynamic', count: 0, labels: [] });
      return;
    }
    const labels: string[] = [];
    for (const element of target.elements) {
      if (!ts.isObjectLiteralExpression(element)) continue;
      const prop = element.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && p.name.getText(sf) === 'label');
      if (!prop) continue;
      const init = prop.initializer;
      if (ts.isStringLiteral(init) || ts.isNoSubstitutionTemplateLiteral(init)) labels.push(init.text);
      else if (ts.isCallExpression(init) && ts.isIdentifier(init.expression) && LABEL_FUNCTIONS[init.expression.text]) {
        for (const n of SAMPLE_COUNTS) labels.push(LABEL_FUNCTIONS[init.expression.text](n));
      } else {
        labels.push(`<<無法判斷的標籤：${init.getText(sf)}>>`);
      }
    }
    sites.push({ file, line: lineOf(node), kind: 'array', count: target.elements.length, labels });
  };

  const visit = (node: ts.Node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      if (node.tagName.getText(sf) === 'Tabs') {
        const attr = node.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText(sf) === 'items');
        if (attr?.initializer && ts.isJsxExpression(attr.initializer) && attr.initializer.expression) readItems(attr.initializer.expression, node);
      }
    }
    if (ts.isJsxAttribute(node) && node.name.getText(sf) === 'tabs' && node.initializer && ts.isJsxExpression(node.initializer)) {
      const value = node.initializer.expression;
      const items =
        value && ts.isObjectLiteralExpression(value)
          ? value.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && p.name.getText(sf) === 'items')
          : undefined;
      // tabs 的值不是物件字面量（變數、函式呼叫、展開）時，記成動態，沒登記的檔案會讓測試失敗。
      if (items) readItems(items.initializer, node);
      else sites.push({ file, line: lineOf(node), kind: 'dynamic', count: 0, labels: [] });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return sites;
}

const CASE_STATES = [...new Set([...LEASE_CASE_STATES, ...MANAGEMENT_CASE_STATES])];

const ALL_SITES = uiStructureSources().flatMap((file) => sitesOf(file, readRepoFile(file)));

describe('K19 頁籤', () => {
  it('掃得到頁籤（自我檢查：至少 4 處，含物件列表、物件詳情、合約詳情、案件詳情）', () => {
    const files = new Set(ALL_SITES.map((s) => s.file));
    expect(ALL_SITES.length).toBeGreaterThanOrEqual(4);
    for (const f of [
      'src/components/PropertyListTabs.tsx',
      'src/components/PropertyDetail.tsx',
      'src/components/ContractDetail.tsx',
      'src/components/CaseDetail.tsx',
    ]) {
      expect(files.has(f), `掃不到 ${f} 的頁籤`).toBe(true);
    }
  });

  it('tabs 的值是變數時，偵測得到並標成動態（不會靜默略過）', () => {
    expect(sitesOf('x.tsx', 'const a = <DetailPage tabs={cfg} />;').map((s) => s.kind)).toEqual(['dynamic']);
    expect(sitesOf('x.tsx', 'const a = <DetailPage tabs={{ ...cfg }} />;').map((s) => s.kind)).toEqual(['dynamic']);
    expect(sitesOf('x.tsx', "const a = <DetailPage tabs={{ items: [{ key: 'a', label: '概況' }] }} />;").map((s) => s.kind)).toEqual(['array']);
  });

  it('items 不是陣列字面量的地方都有登記', () => {
    const unregistered = ALL_SITES.filter((s) => s.kind === 'dynamic' && !DYNAMIC_ITEMS[s.file]);
    expect(
      unregistered.map((s) => `${s.file}:${s.line}`),
      'K19：這些頁籤的 items 不是陣列字面量，也沒有登記。改法：改成字面量，或在 DYNAMIC_ITEMS 登記由誰保證項數與標籤，見 backoffice-ui 的「頁籤」。',
    ).toEqual([]);
  });

  it(`陣列字面量的頁籤有 ${MIN_TABS} 到 ${MAX_TABS} 項，標籤是 ${MIN_CHARS} 到 ${MAX_CHARS} 個中文字`, () => {
    for (const site of ALL_SITES.filter((s) => s.kind === 'array')) {
      const count = site.count;
      const where = `${site.file}:${site.line}`;
      expect(count, `K19 頁籤項數不在 ${MIN_TABS} 到 ${MAX_TABS}：${where}。改法：拆分或合併頁籤，見 backoffice-ui 的「頁籤」。`).toBeGreaterThanOrEqual(MIN_TABS);
      expect(count, `K19 頁籤項數不在 ${MIN_TABS} 到 ${MAX_TABS}：${where}`).toBeLessThanOrEqual(MAX_TABS);
      for (const label of site.labels) {
        const cjk = cjkOf(label);
        expect(cjk, `K19 標籤「${label}」不是中文字：${where}`).toMatch(/^[一-鿿]+$/);
        expect([...cjk].length, `K19 標籤「${label}」要 ${MIN_CHARS} 到 ${MAX_CHARS} 個中文字：${where}。改法：改短標籤，見 backoffice-ui 的「頁籤」。`).toBeGreaterThanOrEqual(MIN_CHARS);
        expect([...cjk].length, `K19 標籤「${label}」要 ${MIN_CHARS} 到 ${MAX_CHARS} 個中文字：${where}`).toBeLessThanOrEqual(MAX_CHARS);
      }
    }
  });

  it('案件詳情：頁籤標籤都是 2 到 6 個中文字；項數是 1（不畫頁籤列）或 2 到 6，列舉所有輸入（#260）', () => {
    for (const label of Object.values(CASE_TAB_LABEL)) {
      expect([...label].length, `K19 案件詳情的標籤「${label}」`).toBeGreaterThanOrEqual(MIN_CHARS);
      expect([...label].length, `K19 案件詳情的標籤「${label}」`).toBeLessThanOrEqual(MAX_CHARS);
    }
    let checked = 0;
    for (const caseKind of STATUTORY_CASE_KINDS) {
      for (const state of CASE_STATES) {
        for (const showLedger of [false, true]) {
          for (const showSettlement of [false, true]) {
            for (const hasEvents of [false, true]) {
              const { tabs, defaultKey } = caseTabsPlan({ caseKind, state, showLedger, showSettlement, hasEvents });
              const where = `${caseKind}/${state}/ledger=${showLedger}/settlement=${showSettlement}/events=${hasEvents}`;
              // 只剩一個頁籤時 CaseDetail 不畫頁籤列（plan.tabs.length < 2），所以 1 項合規。
              if (tabs.length !== 1) {
                expect(tabs.length, `K19 案件詳情的頁籤項數：${where}`).toBeGreaterThanOrEqual(MIN_TABS);
                expect(tabs.length, `K19 案件詳情的頁籤項數：${where}`).toBeLessThanOrEqual(MAX_TABS);
              }
              expect(tabs.map((t) => t.key), `K19 預設頁籤要在清單內：${where}`).toContain(defaultKey);
              checked += 1;
            }
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(100);
  });

  it('物件列表的「登錄申請」標籤帶數量時，字數仍在範圍內（數字不算字）', () => {
    for (const n of SAMPLE_COUNTS) {
      expect([...cjkOf(registrationsTabLabel(n))].length).toBeGreaterThanOrEqual(MIN_CHARS);
      expect([...cjkOf(registrationsTabLabel(n))].length).toBeLessThanOrEqual(MAX_CHARS);
    }
  });
});
