// 掃原始碼裡給使用者看的字串（只給測試用，不被頁面匯入）。禁用的詞與句型在 banned.json，詞彙表 _Avoid_ 欄的詞與例外的比對在 check.ts。
import ts from 'typescript';
import { copyHitsIn, type AvoidEntry, type BannedHit } from './check';

/** 字串所在行或上一行有這個標記時略過，標記後寫理由。 */
export const COPY_OK_MARKER = 'copy-ok:';
const HAN = /[\u4e00-\u9fff]/;

export interface SourceHit extends BannedHit {
  file: string;
  line: number;
  text: string;
}

/**
 * 掃一個原始檔裡給使用者看的字串：字串字面值、樣板字串與 JSX 文字，只看含中文的。
 * 註解與識別字不是字串節點，所以不會被掃到（註解得照常寫「健康度」這類內部的詞）。import 的路徑與 className 沒有中文，自然略過。
 */
export function scanSourceCopy(file: string, content: string, avoid: readonly AvoidEntry[] = []): SourceHit[] {
  const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const lines = content.split('\n');
  const hits: SourceHit[] = [];
  const check = (node: ts.Node, text: string) => {
    if (!HAN.test(text)) return;
    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line;
    if (lines[line]?.includes(COPY_OK_MARKER) || lines[line - 1]?.includes(COPY_OK_MARKER)) return;
    for (const hit of copyHitsIn(text, avoid)) hits.push({ ...hit, file, line: line + 1, text: text.trim().slice(0, 60) });
  };
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isJsxText(node)) check(node, node.text);
    // 樣板字串整句一起看，${...} 的位置放一個佔位字，句型才比對得到
    else if (ts.isTemplateExpression(node)) check(node, node.head.text + node.templateSpans.map((s) => `◯${s.literal.text}`).join(''));
    ts.forEachChild(node, visit);
  };
  visit(source);
  return hits;
}

/** 掃描會看的字串（含中文的字串字面值、樣板字串與 JSX 文字）。測試用它確認登記的例外還用得到。 */
export function copyStringsOf(file: string, content: string): string[] {
  const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isJsxText(node)) out.push(node.text.trim());
    else if (ts.isTemplateExpression(node)) out.push(node.head.text + node.templateSpans.map((s) => `◯${s.literal.text}`).join(''));
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out.filter((t) => HAN.test(t));
}

export const formatSourceHit = (h: SourceHit) => `${h.file}:${h.line} 「${h.text}」用了「${h.match}」。${h.reason}改法：${h.rewrite}`;


const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * 一個原始檔裡寫的字（所有字串字面值、樣板字串與 JSX 文字），轉成比對式。展示站的字寫在資料檔（catalog.ts 等），
 * 畫面上對得到這些字就算有來源，不用再逐句抄進 terms.json（一個事實只放一處）。
 * 樣板字串的 ${...} 換成「任何字」；固定文字不到兩個字的樣板不收，免得什麼字都對得到。
 */
export function sourceLiterals(file: string, content: string): RegExp[] {
  const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out = new Map<string, RegExp>();
  const add = (parts: string[]) => {
    // 列的次要文字用「 · 」把幾件事連在一起（ListRow），畫面上每一件各自算一段字
    if (parts.length === 1 && parts[0].includes(' · ')) for (const piece of parts[0].split(' · ')) add([piece.trim()]);
    const key = parts.join('\u0000');
    if (out.has(key) || !key.trim()) return;
    if (parts.length > 1 && (parts.join('').match(/[\u4e00-\u9fff]/g) ?? []).length < 2) return;
    out.set(key, new RegExp(`^${parts.map(escapeRe).join('.+?')}$`));
  };
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) add([node.text.trim()]);
    else if (ts.isJsxText(node)) add([node.text.trim()]);
    else if (ts.isTemplateExpression(node)) add([node.head.text, ...node.templateSpans.map((s) => s.literal.text)]);
    // JSX 的「第 {n} 期租金」：文字與 {…} 夾在一起，React 輸出成一段字
    else if ((ts.isJsxElement(node) || ts.isJsxFragment(node)) && node.children.length > 1 && node.children.every((c) => ts.isJsxText(c) || ts.isJsxExpression(c)) && node.children.some((c) => ts.isJsxExpression(c) && c.expression)) {
      const parts = [''];
      for (const child of node.children) {
        if (ts.isJsxText(child)) parts[parts.length - 1] += child.text.replace(/\s*\n\s*/g, ' ');
        else parts.push('');
      }
      add(parts.map((p, i) => (i === 0 ? p.trimStart() : i === parts.length - 1 ? p.trimEnd() : p)));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return [...out.values()];
}
