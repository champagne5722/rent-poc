// 後台畫面文字的檢查工具。只給測試用，不被頁面匯入。
// 三件事：把渲染出來的 HTML 換成「畫面上的字」，比對用詞登記表（terms.json），找出禁用的詞與句型（banned.json）。
// 不匯入 typescript，所以 e2e（e2e/flows/design-system-copy.e2e.ts）也能用。掃原始碼的部分在 source-copy.ts。
// 用法在 registry.guard.test.ts 與 banned.guard.test.ts；要檢查的路由取自路由登記表，渲染設定在 pages.ts。

import { readdirSync } from 'node:fs';
import { join } from 'node:path';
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

/** 明確登記的例外：這一段字得用這幾條規則擋的詞（規則名見 banned.json，詞彙表的詞寫成 avoid:詞），理由必須寫。 */
export interface CopyException {
  text: string;
  rules: string[];
  reason: string;
}

export const TERMS = registry.terms as Term[];
export const EXCEPTIONS = (registry as { exceptions?: CopyException[] }).exceptions ?? [];
export const PLACEHOLDERS: Record<string, string> = registry.placeholders;

/** 來源必須是詞彙表、同類產品或既有名稱的種類。其餘（action、empty、aria、message：按鈕、空狀態、給報讀器的名稱、說明與錯誤的句子）得用 generic。 */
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

/** 掃原始碼時，樣板字串的 ${...} 與 JSX 的 {...} 換成這個字（source-copy.ts）。 */
export const SOURCE_HOLE = '◯';

/**
 * 這段字對得到登記的這一筆嗎。fromSource 是原始碼裡的字：◯（程式算出來的部分）可以是任何字，
 * 所以「◯（超過 3 日）」對得到「{n} 天（超過 3 日）」，「第 ◯／共 ◯」對得到「第 {n}／共 {n}」。固定的字一個都不能差。
 */
export function matchesTermText(text: string, termText: string, fromSource = false): boolean {
  if (termPattern(termText).test(text)) return true;
  if (!fromSource || !text.includes(SOURCE_HOLE)) return false;
  return new RegExp(`^${text.split(SOURCE_HOLE).map(escape).join('.+?')}$`).test(termText);
}

const COMPILED = TERMS.map((term) => ({ term, pattern: termPattern(term.text) }));

/** 這段字對到登記表的哪一筆；沒登記是 null。用頓號連起來的清單（例如業別稱謂），每一項各自對得到才算登記。 */
export function registeredTermOf(text: string, fromSource = false): Term | null {
  const whole = fromSource ? TERMS.find((t) => matchesTermText(text, t.text, true)) : COMPILED.find((c) => c.pattern.test(text))?.term;
  if (whole) return whole;
  const items = text.split('、');
  if (items.length < 2) return null;
  const terms = items.map((item) => COMPILED.find((c) => c.pattern.test(item.trim()))?.term);
  return terms.every(Boolean) ? terms[0]! : null;
}

const ENTITY: Record<string, string> = { '&nbsp;': ' ', '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#x27;': "'", '&#39;': "'" };
const decode = (s: string) => s.replace(/&(nbsp|amp|lt|gt|quot|#x27|#39);/g, (m) => ENTITY[m] ?? m);
const RAW_TEXT = new Set(['script', 'style']);
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
/** 給使用者看或給報讀器讀的屬性。 */
const TEXT_ATTRIBUTES = ['aria-label', 'title', 'alt', 'placeholder'];

/**
 * 畫面上的字：HTML 裡的文字節點與給人讀的屬性，一段一筆。
 * data-copy="data" 的元素裡是使用者自己的資料（地址、名稱），不算畫面的用詞，略過。只有數字的字也略過。
 * 按鈕與連結有 aria-label 時，報讀器只讀 aria-label，裡面的 sr-only 文字看不到也讀不到，略過（官方的側欄開關）。aria-label 本身照常檢查。
 * 輸入是 React 輸出的靜態 HTML（renderToStaticMarkup），所以用簡單的掃描就夠。
 */
export function visibleCopyOf(html: string): string[] {
  const out: string[] = [];
  const stack: { tag: string; data: boolean; named: boolean }[] = [];
  const inData = () => stack.some((s) => s.data);
  // 列的次要文字用「 · 」把幾件事連在一起（ListRow）。每一件各自算一段字
  const push = (raw: string) => {
    for (const part of decode(raw).split(' · ')) {
      const text = part.trim();
      if (text && !/^\d+$/.test(text)) out.push(text);
    }
  };
  // React 在相鄰的文字節點之間放 <!-- -->（例如「空置 {n} 天」）。同一個元素裡連在一起的文字合成一段
  let buffer = '';
  let bufferHidden = false;
  const flush = () => {
    if (buffer && !bufferHidden) push(buffer);
    buffer = '';
  };
  const token = /<!--[\s\S]*?-->|<\/([a-zA-Z][\w-]*)\s*>|<([a-zA-Z][\w-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>|([^<]+)/g;
  for (let m = token.exec(html); m; m = token.exec(html)) {
    const [whole, close, open, attrs, text] = m;
    if (whole.startsWith('<!--')) continue;
    if (text) {
      if (!buffer) bufferHidden = inData() || RAW_TEXT.has(stack[stack.length - 1]?.tag ?? '');
      buffer += text;
      continue;
    }
    flush();
    if (close) {
      while (stack.length > 0 && stack.pop()!.tag !== close);
    } else if (open) {
      const unread = Boolean(stack[stack.length - 1]?.named) && /\sclass="(?:[^"]*\s)?sr-only(?:\s[^"]*)?"/.test(attrs);
      const data = unread || /\sdata-copy="data"/.test(attrs);
      if (!data && !inData()) {
        for (const name of TEXT_ATTRIBUTES) {
          const value = new RegExp(`\\s${name}="([^"]*)"`).exec(attrs)?.[1];
          if (value) push(value);
        }
      }
      if (!VOID.has(open) && !attrs.trimEnd().endsWith('/')) stack.push({ tag: open, data, named: /^(button|a)$/.test(open) && /\saria-label="[^"]+"/.test(attrs) });
    }
  }
  flush();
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

/** 元件的程式名（單一英文字的，例如 Button、Card；ListRow 這類由 code-name 擋）。畫面上寫中文名稱，程式名是程式用語。名稱取自兩組 shadcn/ui 元件的檔名。 */
const COMPONENT_NAMES = [
  ...new Set(
    ['src/components/reui/ui', 'src/components/reui/official/ui'].flatMap((dir) => readdirSync(join(process.cwd(), dir))).flatMap((file) => /^([a-z]+)\.tsx$/.exec(file)?.[1] ?? []),
  ),
].map((name) => name[0].toUpperCase() + name.slice(1));
const COMPONENT_NAME_RULE = {
  rule: 'component-name',
  reason: '元件的程式名是程式用語，畫面上寫它的中文名稱。',
  rewrite: '改寫元件的中文名稱，例如 Button 寫「按鈕」。',
  re: new RegExp(`(?<![A-Za-z])(?:${COMPONENT_NAMES.join('|')})(?![A-Za-z])`),
};

/** 規則的分組：internal 是程式用語、檢查代號與內部流程文字（e2e 兩支舊的展示站檢查只用這一組）。 */
export type BannedGroup = 'internal';

/** 這段字裡的禁用詞與禁用句型。給 group 時只查那一組。 */
export function bannedHitsIn(text: string, group?: BannedGroup): BannedHit[] {
  const hits: BannedHit[] = [];
  const inGroup = (g?: string) => !group || g === group;
  for (const w of banned.words) if (inGroup((w as { group?: string }).group) && text.includes(w.word)) hits.push({ rule: w.word, match: w.word, reason: w.reason, rewrite: w.rewrite });
  for (const p of BANNED_PATTERNS) {
    const m = inGroup((p as { group?: string }).group) ? p.re.exec(text) : null;
    if (m) hits.push({ rule: p.id, match: m[0], reason: p.reason, rewrite: p.rewrite });
  }
  if (inGroup('internal')) {
    const m = COMPONENT_NAME_RULE.re.exec(text);
    if (m) hits.push({ rule: COMPONENT_NAME_RULE.rule, match: m[0], reason: COMPONENT_NAME_RULE.reason, rewrite: COMPONENT_NAME_RULE.rewrite });
  }
  return hits;
}

/** 這一段字有沒有登記這一條規則的例外。例外只對整段字一模一樣的文字有效（{n} 這類位置可以變）。 */
export function hasException(text: string, rule: string, exceptions: readonly CopyException[] = EXCEPTIONS): boolean {
  return exceptions.some((e) => e.rules.includes(rule) && termPattern(e.text).test(text.trim()));
}

/** 詞彙表 _Avoid_ 欄的詞對到它所在的詞條。 */
export interface AvoidEntry {
  word: string;
  term: string;
}

/**
 * 這段字裡所有不得出現的詞：banned.json 的詞與句型，加上詞彙表 _Avoid_ 欄的詞。
 * 登記表那一筆寫了 keepsAvoided（法定文件名）的詞，與 exceptions 登記的規則，不算。
 */
export function copyHitsIn(text: string, avoid: readonly AvoidEntry[], group?: BannedGroup, exceptions: readonly CopyException[] = EXCEPTIONS): BannedHit[] {
  const keeps = registeredTermOf(text)?.keepsAvoided;
  const hits = bannedHitsIn(text, group);
  if (!group) {
    for (const a of avoid) {
      if (text.includes(a.word) && !keeps?.words.includes(a.word)) {
        hits.push({ rule: `avoid:${a.word}`, match: a.word, reason: `詞彙表 GLOSSARY.md「${a.term}」的 _Avoid_ 欄列了「${a.word}」。`, rewrite: `改用「${a.term}」。` });
      }
    }
  }
  return hits.filter((h) => !hasException(text, h.rule, exceptions));
}

/** 代表數字的位置：{n} 是件數與天數，{px} 是像素，{ratio} 是對比。{any}、{title} 這類什麼字都收的位置不算。 */
export const NUMERIC_PLACEHOLDERS = ['n', 'px', 'ratio'] as const;

/** kind 是 fact（事實標籤）卻沒有數字位置的登記。事實標籤必須帶代表數字的位置，例如「空置 {n} 天」；「空置 {any}」不算。 */
export const bareFactTerms = (terms: readonly Pick<Term, 'kind' | 'text'>[]): string[] =>
  terms.filter((t) => t.kind === 'fact' && !(t.text.match(/\{([a-z]+)\}/g) ?? []).some((h) => (NUMERIC_PLACEHOLDERS as readonly string[]).includes(h.slice(1, -1)))).map((t) => t.text);

/**
 * 登記的例外裡，放行的某一條規則「不套例外時沒有任何一段字會命中」的（過期的放行）。回傳「字／規則」。
 * 例外存在是因為某段字會被某條規則擋下；那段字改掉或規則改了，放行就沒有用，必須拿掉，不然例外會悄悄放行以後的字。
 */
export function staleExceptionRules(exceptions: readonly CopyException[], texts: readonly string[], avoid: readonly AvoidEntry[]): string[] {
  const out: string[] = [];
  for (const e of exceptions) {
    const mine = texts.filter((t) => matchesTermText(t.trim(), e.text, true));
    const hit = new Set(mine.flatMap((t) => copyHitsIn(t, avoid, undefined, []).map((h) => h.rule)));
    for (const rule of e.rules) if (!hit.has(rule)) out.push(`${e.text}／${rule}`);
  }
  return out;
}

/** 登記表有已遷移的路由、pages.ts 的 RENDERERS 卻沒有它的畫面。 */
export const routesWithoutRenderer = (migrated: readonly string[], renderers: Readonly<Record<string, unknown>>): string[] => migrated.filter((r) => !(r in renderers));

/** 這一段字在「沒有登記表的筆」時，有沒有來源：登記表的一筆，或這一頁的資料檔裡寫的字（literals 是它們的比對式）。 */
export function isRegisteredCopy(text: string, literals: readonly RegExp[] = []): boolean {
  return registeredTermOf(text) !== null || literals.some((re) => re.test(text));
}

/**
 * GLOSSARY.md 各詞條 _Avoid_ 欄的詞。括號裡的說明不算；本身也是另一個詞條名稱的詞（易混淆，不是禁用）略過。
 * 判斷方式與共用正本 ste100 的 glossary 規則相同。
 */
export function glossaryAvoidEntries(glossary: string): AvoidEntry[] {
  const heads = new Set([...glossary.matchAll(/^\*\*(.+?)（/gm)].map((m) => m[1]));
  const seen = new Set<string>();
  const out: AvoidEntry[] = [];
  let term = '';
  for (const line of glossary.split('\n')) {
    const head = /^\*\*(.+?)（/.exec(line);
    if (head) term = head[1];
    const avoid = /^_Avoid_[:：]\s*(.+)$/.exec(line);
    if (!avoid) continue;
    for (const raw of avoid[1].replace(/[（(][^）)]*[）)]/g, '').split(/[、,，]/)) {
      const word = raw.trim();
      if (word.length > 1 && !heads.has(word) && !seen.has(word)) {
        seen.add(word);
        out.push({ word, term });
      }
    }
  }
  return out;
}

export const glossaryAvoidWords = (glossary: string): string[] => glossaryAvoidEntries(glossary).map((a) => a.word);
