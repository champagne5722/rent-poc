// K15：Form 內沒有用 Col 排成多欄（backoffice-ui 的 references/checklist.md）。
// 同一個檔案內，Form 的後代有 <Col> 就回報，每個 Col 一筆。
//
// 豁免：短而相關的欄位（起迄日、縣市與鄉鎮市區）可以並排，但必須用單行註解寫原因：
//   // ui-exempt K15: 起迄日短而相關
// JSX 子節點的位置寫成 {/* ui-exempt K15: 起迄日短而相關 */}。原因至少 4 個字，沒有原因的註解不算。
// 註解的位置有三種，都算掛在那個元素上：
// 1. 元素開頭標籤的範圍內（寫在屬性之間）。
// 2. 元素起始行的前一行。
// 3. 與元素起始行同一行。
// 註解掛在 Row 上時，那個 Row 底下的 Col 都豁免。掛在 Col 上時，只豁免那個 Col。
//
// 已知限制：
// - 只看同檔。Form 在 A 檔，Col 在 B 檔的元件裡，抓不到。
// - Col 在 Form 之外再被傳進來（children 屬性、render prop 的函式）看不到。
// - 改名匯入（import { Col as C }）與成員寫法（<Antd.Col>）抓不到。
// 選項 allow：這個檔案容許的違反數量，預設 0。豁免的 Col 不計入，基準法與 no-inline-style 相同。

import { allowSchema, jsxName, reportWithAllow } from './ui-structure-support.mjs';

const MIN_REASON_LENGTH = 4;
const EXEMPT = /^\s*ui-exempt\s+K15\s*:\s*(.*?)\s*$/s;

const MESSAGE =
  'K15 表單用欄排成多欄：Form 裡有 Col。改法：欄位改成單欄由上而下排列。起迄日、縣市與鄉鎮市區這類短而相關的欄位，在上一行加註解 // ui-exempt K15: <原因>，原因至少 4 個字。見 backoffice-ui 的 references/page-types.md 表單一節。';

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: { description: 'Form 內不得用 Col 排成多欄，短而相關的欄位用 ui-exempt K15 註解豁免（K15）' },
    schema: allowSchema,
  },
  create(context) {
    const sourceCode = context.sourceCode;
    const cols = [];
    return {
      JSXElement(node) {
        if (jsxName(node) !== 'Col') return;
        const chain = [];
        let inForm = false;
        for (let parent = node.parent; parent; parent = parent.parent) {
          if (parent.type !== 'JSXElement') continue;
          const name = jsxName(parent);
          if (name === 'Form') {
            inForm = true;
            break;
          }
          if (name === 'Row') chain.push(parent);
        }
        if (inForm) cols.push({ node, owners: [node, ...chain] });
      },
      'Program:exit'(program) {
        const exemptComments = sourceCode.getAllComments().filter((comment) => {
          const match = EXEMPT.exec(comment.value.replace(/^\*+/, ''));
          return match !== null && [...match[1]].length >= MIN_REASON_LENGTH;
        });
        const isExempt = (owner) =>
          exemptComments.some(
            (comment) =>
              (comment.range[0] >= owner.openingElement.range[0] && comment.range[1] <= owner.openingElement.range[1]) ||
              comment.loc.end.line === owner.loc.start.line - 1 ||
              comment.loc.start.line === owner.loc.start.line,
          );
        const found = cols.filter((col) => !col.owners.some(isExempt)).map((col) => ({ node: col.node, message: MESSAGE }));
        reportWithAllow(context, found, 'K15', program);
      },
    };
  },
};

export default rule;
