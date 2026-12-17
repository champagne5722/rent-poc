import { createHash } from 'node:crypto';
import type { SqlExecutor } from './executor';

// 系統目錄快照與比對（ADR-0111 決議 2）。用途是證明兩個 migration 目錄建出來的資料庫相同。
// 快照是「鍵 → 定義」的清單，一個物件一列，鍵排序過，存成 JSON 後能直接看 diff。
// 這個檔案只能 import node 內建模組，scripts/db/catalog.mjs 會直接執行它。

export type CatalogSnapshot = Record<string, string>;

export interface Difference {
  /** comment 是函式的程式碼相同，只有本體裡的註解不同。 */
  change: 'added' | 'removed' | 'changed' | 'comment';
  key: string;
  before?: string;
  after?: string;
}

/** 白名單的一組。rule 對應 ADR-0111 決議 4。changed 記改動後內容的摘要，內容再變就不算在名單內。 */
export interface AllowedGroup {
  rule: string;
  reason: string;
  removed?: string[];
  added?: string[];
  changed?: Record<string, string>;
  /** 基準不留的回填 migration。空資料庫上沒有差異，只記理由，不影響判定。 */
  omittedMigrations?: string[];
}

const USER_SCHEMA = `n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg\\_%'`;

/** 權限展開成「授權者>被授權者:權限」並排序。沒有設定時用系統預設值，所以「沒設」與「明寫預設值」相同。 */
const acl = (column: string, kind: string, owner: string) => `(
  SELECT coalesce(string_agg(x.item, ' ' ORDER BY x.item), '') FROM (
    SELECT a.grantor::regrole || '>' || CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
           || ':' || a.privilege_type || CASE WHEN a.is_grantable THEN '*' ELSE '' END AS item
      FROM aclexplode(coalesce(${column}, acldefault('${kind}', ${owner}))) a) x)`;

/** 每個查詢回傳 key 與 value。 */
const CATALOG_QUERIES = [
  `SELECT 'role ' || rolname AS key,
          concat_ws(' ', 'super=' || rolsuper, 'inherit=' || rolinherit, 'createrole=' || rolcreaterole, 'createdb=' || rolcreatedb,
                    'login=' || rolcanlogin, 'replication=' || rolreplication, 'bypassrls=' || rolbypassrls, 'config=' || rolconfig::text) AS value
     FROM pg_roles WHERE rolname NOT LIKE 'pg\\_%'`,
  `SELECT 'membership ' || m.roleid::regrole || ' to ' || m.member::regrole AS key,
          string_agg(concat_ws(' ', 'admin=' || admin_option, 'inherit=' || inherit_option, 'set=' || set_option, 'by=' || grantor::regrole), '; ' ORDER BY grantor::regrole::text) AS value
     FROM pg_auth_members m WHERE m.member::regrole::text NOT LIKE 'pg\\_%' GROUP BY m.roleid, m.member`,
  `SELECT 'database' AS key, 'owner=' || d.datdba::regrole || ' acl=' || ${acl('d.datacl', 'd', 'd.datdba')} AS value
     FROM pg_database d WHERE d.datname = current_database()`,
  `SELECT 'sequence-parameters ' || n.nspname || '.' || c.relname AS key,
          concat_ws(' ', format_type(s.seqtypid, NULL), 'start=' || s.seqstart, 'increment=' || s.seqincrement, 'min=' || s.seqmin, 'max=' || s.seqmax, 'cache=' || s.seqcache, 'cycle=' || s.seqcycle) AS value
     FROM pg_sequence s JOIN pg_class c ON c.oid = s.seqrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE ${USER_SCHEMA}`,
  `SELECT 'extension ' || extname AS key, extversion AS value FROM pg_extension`,
  `SELECT 'schema ' || n.nspname AS key, 'owner=' || n.nspowner::regrole || ' acl=' || ${acl('n.nspacl', 'n', 'n.nspowner')} AS value
     FROM pg_namespace n WHERE ${USER_SCHEMA}`,
  `SELECT 'default-acl ' || d.defaclrole::regrole || ' ' || coalesce(n.nspname, '*') || ' ' || d.defaclobjtype::text AS key,
          ${acl('d.defaclacl', 'r', 'd.defaclrole')} AS value
     FROM pg_default_acl d LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace`,
  `SELECT CASE c.relkind WHEN 'v' THEN 'view ' WHEN 'm' THEN 'matview ' WHEN 'S' THEN 'sequence ' WHEN 'f' THEN 'foreign-table ' ELSE 'table ' END
            || n.nspname || '.' || c.relname AS key,
          concat_ws(E'\\n', 'owner=' || c.relowner::regrole, 'kind=' || c.relkind::text || c.relpersistence::text || c.relreplident::text,
            'rls=' || c.relrowsecurity || ' force=' || c.relforcerowsecurity, 'options=' || c.reloptions::text,
            'acl=' || CASE c.relkind WHEN 'S' THEN ${acl('c.relacl', 's', 'c.relowner')} ELSE ${acl('c.relacl', 'r', 'c.relowner')} END,
            CASE WHEN c.relkind IN ('v', 'm') THEN pg_get_viewdef(c.oid) END) AS value
     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f') AND ${USER_SCHEMA}`,
  // 欄位的位置不算已刪除的欄位
  `SELECT 'column ' || n.nspname || '.' || c.relname || '.' || a.attname AS key,
          concat_ws(' ', '#' || (SELECT count(*) FROM pg_attribute b WHERE b.attrelid = a.attrelid AND b.attnum > 0 AND b.attnum <= a.attnum AND NOT b.attisdropped),
            format_type(a.atttypid, a.atttypmod), CASE WHEN a.attnotnull THEN 'NOT NULL' END,
            'DEFAULT ' || pg_get_expr(d.adbin, d.adrelid), 'generated=' || nullif(a.attgenerated::text, ''), 'identity=' || nullif(a.attidentity::text, ''),
            'collation=' || nullif(a.attcollation, t.typcollation)::regcollation::text,
            'acl=' || CASE WHEN a.attacl IS NOT NULL THEN ${acl('a.attacl', 'c', 'c.relowner')} END) AS value
     FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
     JOIN pg_type t ON t.oid = a.atttypid LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f', 'c') AND a.attnum > 0 AND NOT a.attisdropped AND ${USER_SCHEMA}`,
  `SELECT 'constraint ' || n.nspname || '.' || coalesce(r.relname, t.typname) || '.' || c.conname AS key,
          pg_get_constraintdef(c.oid) || CASE WHEN c.convalidated THEN '' ELSE ' (未驗證)' END AS value
     FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
     LEFT JOIN pg_class r ON r.oid = c.conrelid LEFT JOIN pg_type t ON t.oid = c.contypid WHERE ${USER_SCHEMA}`,
  `SELECT 'index ' || n.nspname || '.' || i.relname AS key, pg_get_indexdef(i.oid) || CASE WHEN x.indisvalid THEN '' ELSE ' (無效)' END AS value
     FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid JOIN pg_namespace n ON n.oid = i.relnamespace WHERE ${USER_SCHEMA}`,
  `SELECT 'trigger ' || n.nspname || '.' || c.relname || '.' || t.tgname AS key, pg_get_triggerdef(t.oid) || ' enabled=' || t.tgenabled::text AS value
     FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE NOT t.tgisinternal AND ${USER_SCHEMA}`,
  `SELECT 'policy ' || n.nspname || '.' || c.relname || '.' || p.polname AS key,
          concat_ws(E'\\n', 'cmd=' || p.polcmd::text || ' permissive=' || p.polpermissive,
            'roles=' || (SELECT string_agg(CASE r WHEN 0 THEN 'PUBLIC' ELSE r::regrole::text END, ',' ORDER BY r::regrole::text) FROM unnest(p.polroles) r),
            'using=' || pg_get_expr(p.polqual, p.polrelid), 'check=' || pg_get_expr(p.polwithcheck, p.polrelid)) AS value
     FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE ${USER_SCHEMA}`,
  `SELECT 'function ' || n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' AS key,
          'owner=' || p.proowner::regrole || E'\\nacl=' || ${acl('p.proacl', 'f', 'p.proowner')} || E'\\n'
            || CASE WHEN p.prokind IN ('a', 'w') THEN p.prosrc ELSE pg_get_functiondef(p.oid) END AS value
     FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE ${USER_SCHEMA}`,
  // 表的列型別與陣列型別跟著表走，不另外列
  `SELECT 'type ' || n.nspname || '.' || t.typname AS key,
          concat_ws(' ', 'owner=' || t.typowner::regrole, 'kind=' || t.typtype::text, 'base=' || format_type(nullif(t.typbasetype, 0), t.typtypmod), 'notnull=' || t.typnotnull,
            'default=' || t.typdefault, 'labels=' || (SELECT string_agg(e.enumlabel, ',' ORDER BY e.enumsortorder) FROM pg_enum e WHERE e.enumtypid = t.oid)) AS value
     FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace LEFT JOIN pg_class c ON c.oid = t.typrelid
    WHERE ${USER_SCHEMA} AND t.typelem = 0 AND (t.typrelid = 0 OR c.relkind = 'c')`,
  `SELECT 'description ' || pg_describe_object(d.classoid, d.objoid, d.objsubid) AS key, d.description AS value
     FROM pg_description d WHERE d.objoid >= 16384`,
];

/** 列數超過這個值時只記筆數與雜湊（段碼資料有一萬多列）。 */
const MAX_INLINE_ROWS = 200;

interface DataTable extends Record<string, unknown> {
  name: string;
  ident: string;
}

export async function takeCatalogSnapshot(db: SqlExecutor): Promise<CatalogSnapshot> {
  const entries = new Map<string, string>();
  for (const sql of CATALOG_QUERIES) {
    const { rows } = await db.query<{ key: string; value: string | null }>(sql);
    for (const r of rows) {
      if (entries.has(r.key)) throw new Error(`快照的鍵重複：${r.key}`);
      entries.set(r.key, r.value ?? '');
    }
  }
  const tables = await db.query<DataTable>(
    `SELECT n.nspname || '.' || c.relname AS name, format('%I.%I', n.nspname, c.relname) AS ident
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind = 'r' AND ${USER_SCHEMA} AND n.nspname || '.' || c.relname <> 'control.schema_migrations'`,
  );
  for (const { name, ident } of tables.rows) {
    const { rows } = await db.query<{ row: Record<string, unknown> }>(`SELECT to_jsonb(t) AS row FROM ${ident} t`);
    if (rows.length === 0) continue;
    const lines = rows.map(({ row }) => JSON.stringify(maskVolatile(name, row))).sort();
    entries.set(
      `data ${name}`,
      lines.length > MAX_INLINE_ROWS ? `${lines.length} 列 sha256=${valueDigest(lines.join('\n'))}` : lines.join('\n'),
    );
  }
  return Object.fromEntries([...entries].sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** 每次建庫都不同的值換成固定文字：剛產生的時間，與 migration 內隨機產生的祕密（只留長度）。 */
function maskVolatile(table: string, row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(row).sort()) {
    const value = row[key];
    if (typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value) && Math.abs(Date.now() - Date.parse(value)) < 3_600_000) out[key] = '<建庫時間>';
    else if (table === 'control.listing_location_secret' && typeof value === 'string') out[key] = `<隨機 ${value.length} 字元>`;
    else out[key] = value;
  }
  return out;
}

/** 移除 SQL 註解，與它前面的空白。整行都是註解時移除整行。字串、加引號的識別字與 dollar quote 的內容不動。 */
export function stripSqlComments(sql: string): string {
  const token = /'(?:[^']|'')*'|"(?:[^"]|"")*"|\$([A-Za-z_]\w*)?\$[\s\S]*?\$\1\$|--[^\n]*|\/\*/g;
  let out = '';
  let at = 0;
  for (let m = token.exec(sql); m; m = token.exec(sql)) {
    if (m[0] === '/*') {
      out += sql.slice(at, m.index);
      at = endOfBlockComment(sql, m.index);
      token.lastIndex = at;
    } else if (m[0].startsWith('--')) {
      out = (out + sql.slice(at, m.index)).replace(/[ \t]+$/, '');
      at = m.index + m[0].length;
      // 整行都是註解時，連同換行一起移除
      if (out.endsWith('\n') && sql[at] === '\n') at += 1;
      token.lastIndex = at;
    }
  }
  return out + sql.slice(at);
}

/** PostgreSQL 的區塊註解可以巢狀。 */
function endOfBlockComment(sql: string, start: number): number {
  const mark = /\/\*|\*\//g;
  mark.lastIndex = start;
  let depth = 0;
  for (let m = mark.exec(sql); m; m = mark.exec(sql)) {
    depth += m[0] === '/*' ? 1 : -1;
    if (depth === 0) return mark.lastIndex;
  }
  return sql.length;
}

/** 函式定義去掉本體註解。pg_get_functiondef 的本體包在 $function$ 裡。 */
function codeOf(value: string): string {
  return value.replace(/(AS (\$function\w*\$))([\s\S]*)(\2)/, (_all, open: string, _tag: string, body: string, close: string) => open + stripSqlComments(body) + close);
}

export function diffSnapshots(before: CatalogSnapshot, after: CatalogSnapshot): Difference[] {
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  const diffs: Difference[] = [];
  for (const key of keys) {
    const b = before[key];
    const a = after[key];
    if (b === a) continue;
    if (a === undefined) diffs.push({ change: 'removed', key, before: b });
    else if (b === undefined) diffs.push({ change: 'added', key, after: a });
    else diffs.push({ change: key.startsWith('function ') && codeOf(b) === codeOf(a) ? 'comment' : 'changed', key, before: b, after: a });
  }
  return diffs;
}

export function valueDigest(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 16);
}

/** unexpected 是名單外的差異，unused 是名單上沒有發生的項目。兩者都空才算通過。註解差異不算。 */
export function judgeDifferences(diffs: Difference[], allowed: AllowedGroup[]): { unexpected: Difference[]; unused: string[] } {
  const pending = new Map<string, string>();
  for (const g of allowed) {
    for (const key of g.removed ?? []) pending.set(`removed ${key}`, g.rule);
    for (const key of g.added ?? []) pending.set(`added ${key}`, g.rule);
    for (const [key, digest] of Object.entries(g.changed ?? {})) pending.set(`changed ${key} ${digest}`, g.rule);
  }
  const unexpected: Difference[] = [];
  for (const d of diffs) {
    if (d.change === 'comment') continue;
    const id = d.change === 'changed' ? `changed ${d.key} ${allowedDigest(d.after ?? '')}` : `${d.change} ${d.key}`;
    if (!pending.delete(id)) unexpected.push(d);
  }
  return { unexpected, unused: [...pending].map(([id, rule]) => `${rule} ${id}`) };
}

/** 白名單要記的摘要：函式不含本體註解。 */
export function allowedDigest(value: string): string {
  return valueDigest(codeOf(value));
}
