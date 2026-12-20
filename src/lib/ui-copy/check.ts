// 後台畫面文字的檢查工具。只給測試用，不被頁面匯入。
// 三件事：把渲染出來的 HTML 換成「畫面上的字」，比對用詞登記表（terms.json），找出禁用的詞與句型（banned.json）。
// 用法在 registry.guard.test.ts 與 banned.guard.test.ts；要檢查的頁面登記在 pages.ts。

import ts from 'typescript';
import banned from './banned.json';
import registry from './terms.json';

export type TermSource =
  | { type: 'glossary'; term: string; quote?: string }
  | { type: 'product'; name: string; theirTerm: string; url: string }
  | { type: 'code'; file: string; symbol: string }
  | { type: 'generic'; reason: string };

export interface Term {
  text: string;
  kind: string;
  source: TermSource;
  note?: string;
  /** 這一筆得保留 GLOSSARY _Avoid_ 欄的哪些詞，與理由（例如法定文件名）。 */
  keepsAvoided?: { words: string[]; reason: string };
}

export const TERMS = registry.terms as Term[];
export const PLACEHOLDERS: Record<string, string> = registry.placeholders;

/** 來源必須是詞彙表、同類產品或既有名稱的種類。其餘（action、empty、aria）得用 generic。 */
export const DOMAIN_KINDS = ['page', 'heading', 'stat', 'unit', 'fact', 'status', 'detail'] as const;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 登記的文字換成比對用的正規表示式：{n}、{date} 這些位置換成 placeholders 的樣式。 */
export function termPattern(text: string): RegExp {
  const source = text
    .split(/(\{[a-z]+\})/)
    .map((part) => {
      const name = /^\{([a-z]+)\}$/.exec(part)?.[1];
      if (!name) return escape(part);
      const pattern = PLACEHOLDERS[name];
      if (!pattern) throw new Error(`登記表用了沒有定義的位置 {${name}}：「${text}」`);
      return `(?:${pattern})`;
    })
    .join('');
  return new RegExp(`^${source}$`);
}

const COMPILED = TERMS.map((term) => ({ term, pattern: termPattern(term.text) }));

/** 這段字對到登記表的哪一筆；沒登記是 null。 */
export function registeredTermOf(text: string): Term | null {
  return COMPILED.find((c) => c.pattern.test(text))?.term ?? null;
}

const ENTITY: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#x27;': "'", '&#39;': "'" };
const decode = (s: string) => s.replace(/&(amp|lt|gt|quot|#x27|#39);/g, (m) => ENTITY[m] ?? m);
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
/** 給使用者看或給報讀器讀的屬性。 */
const TEXT_ATTRIBUTES = ['aria-label', 'title', 'alt', 'placeholder'];

/**
 * 畫面上的字：HTML 裡的文字節點與給人讀的屬性，一段一筆。
 * data-copy="data" 的元素裡是使用者自己的資料（地址、名稱），不算畫面的用詞，略過。只有數字的字也略過。
 * 輸入是 React 輸出的靜態 HTML（renderToStaticMarkup），所以用簡單的掃描就夠。
 */
export function visibleCopyOf(html: string): string[] {
  const out: string[] = [];
  const stack: { tag: string; data: boolean }[] = [];
  const inData = () => stack.some((s) => s.data);
  const push = (raw: string) => {
    const text = decode(raw).trim();
    if (text && !/^\d+$/.test(text)) out.push(text);
  };
  const token = /<!--[\s\S]*?-->|<\/([a-zA-Z][\w-]*)\s*>|<([a-zA-Z][\w-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>|([^<]+)/g;
  for (let m = token.exec(html); m; m = token.exec(html)) {
    const [, close, open, attrs, text] = m;
    if (close) {
      while (stack.length > 0 && stack.pop()!.tag !== close);
    } else if (open) {
      const data = /\sdata-copy="data"/.test(attrs);
      if (!data && !inData()) {
        for (const name of TEXT_ATTRIBUTES) {
          const value = new RegExp(`\\s${name}="([^"]*)"`).exec(attrs)?.[1];
          if (value) push(value);
        }
      }
      if (!VOID.has(open) && !attrs.trimEnd().endsWith('/')) stack.push({ tag: open, data });
    } else if (text && !inData()) push(text);
  }
  return out;
}

export interface BannedHit {
  /** 命中的詞，或句型的 id。 */
  rule: string;
  match: string;
  reason: string;
  rewrite: string;
}

const BANNED_PATTERNS = banned.patterns.map((p) => ({ ...p, re: new RegExp(p.regex) }));

/** 這段字裡的禁用詞與禁用句型。 */
export function bannedHitsIn(text: string): BannedHit[] {
  const hits: BannedHit[] = [];
  for (const w of banned.words) if (text.includes(w.word)) hits.push({ rule: w.word, match: w.word, reason: w.reason, rewrite: w.rewrite });
  for (const p of BANNED_PATTERNS) {
    const m = p.re.exec(text);
    if (m) hits.push({ rule: p.id, match: m[0], reason: p.reason, rewrite: p.rewrite });
  }
  return hits;
}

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
export function scanSourceCopy(file: string, content: string): SourceHit[] {
  const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const lines = content.split('\n');
  const hits: SourceHit[] = [];
  const check = (node: ts.Node, text: string) => {
    if (!HAN.test(text)) return;
    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line;
    if (lines[line]?.includes(COPY_OK_MARKER) || lines[line - 1]?.includes(COPY_OK_MARKER)) return;
    for (const hit of bannedHitsIn(text)) hits.push({ ...hit, file, line: line + 1, text: text.trim().slice(0, 60) });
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

export const formatSourceHit = (h: SourceHit) => `${h.file}:${h.line} 「${h.text}」用了「${h.match}」。${h.reason}改法：${h.rewrite}`;

/**
 * GLOSSARY.md 各詞條 _Avoid_ 欄的詞。括號裡的說明不算；本身也是另一個詞條名稱的詞（易混淆，不是禁用）略過。
 * 判斷方式與共用正本 ste100 的 glossary 規則相同。
 */
export function glossaryAvoidWords(glossary: string): string[] {
  const heads = new Set([...glossary.matchAll(/^\*\*(.+?)（/gm)].map((m) => m[1]));
  const words = [...glossary.matchAll(/^_Avoid_[:：]\s*(.+)$/gm)].flatMap((m) =>
    m[1]
      .replace(/[（(][^）)]*[）)]/g, '')
      .split(/[、,，]/)
      .map((w) => w.trim()),
  );
  return [...new Set(words.filter((w) => w.length > 1 && !heads.has(w)))];
}
