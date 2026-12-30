import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

// 人員身分開交易，型別上就必須帶當事人與角色；不確認成員資格的交易只能走明確的入口（議題 #1789）。
// 這裡用 TypeScript 編譯器實際編幾段「正式程式可能寫出來」的程式：漏掉的寫法必須編不過，正確的寫法必須編得過。
// 編的是正式程式用的 withTx（database.ts），和檔名、寫法的形狀無關：轉交的脈絡、呼叫別名、展開，都由型別擋。不需要資料庫。

const ROOT = path.join(__dirname, '..', '..', '..');
const EXAMPLE = path.join(__dirname, 'tx-entry-example.ts'); // 只存在記憶體

const HEAD = `import { withTx } from './database';
import { toDbContext, type RequestContext } from '../request-context';
import { joiningOrg, ownSession, settledWork, systemWork, unattendedOrg } from './with-tx';
declare const rc: Extract<RequestContext, { kind: 'org' }>;
declare const orgId: string;
declare const partyId: string;
const fn = async () => 1;
`;

/** 每一段各自編一次，回每一段的錯誤訊息。 */
function compile(snippets: readonly string[]): string[][] {
  const config = ts.readConfigFile(path.join(ROOT, 'tsconfig.json'), ts.sys.readFile);
  const { options } = ts.parseJsonConfigFileContent(config.config, ts.sys, ROOT);
  const compilerOptions: ts.CompilerOptions = { ...options, noEmit: true, incremental: false, composite: false, plugins: [] };
  const source = HEAD + snippets.map((body, i) => `export async function example${i}() {\n${body}\n}\n`).join('');
  const host = ts.createCompilerHost(compilerOptions);
  const { getSourceFile, fileExists, readFile } = host;
  host.getSourceFile = (name, ...rest) => (path.resolve(name) === EXAMPLE ? ts.createSourceFile(name, source, ts.ScriptTarget.ES2022, true) : getSourceFile.call(host, name, ...rest));
  host.fileExists = (name) => path.resolve(name) === EXAMPLE || fileExists.call(host, name);
  host.readFile = (name) => (path.resolve(name) === EXAMPLE ? source : readFile.call(host, name));
  const program = ts.createProgram([EXAMPLE], compilerOptions, host);
  const file = program.getSourceFile(EXAMPLE)!;
  const starts = snippets.map((_, i) => source.indexOf(`export async function example${i}()`));
  const errors: string[][] = snippets.map(() => []);
  for (const d of [...program.getSyntacticDiagnostics(file), ...program.getSemanticDiagnostics(file)]) {
    const message = ts.flattenDiagnosticMessageText(d.messageText, ' ');
    const index = starts.findLastIndex((start) => (d.start ?? 0) >= start);
    // 開頭的 import 編不過（例如入口不存在）算在每一段
    if (index < 0) errors.forEach((e) => e.push(message));
    else errors[index].push(message);
  }
  return errors;
}

const MUST_NOT_COMPILE: ReadonlyArray<readonly [name: string, code: string]> = [
  ['沒帶當事人的組織脈絡', `await withTx({ kind: 'org', orgId }, fn);`],
  ['帶了當事人、沒帶角色', `await withTx({ kind: 'org', orgId, partyId }, fn);`],
  ['自己寫系統工作的常值', `await withTx({ kind: 'org', orgId, system: true }, fn);`],
  ['自己寫不確認成員資格的例外', `await withTx({ kind: 'org', orgId, partyId, membership: 'settling' }, fn);`],
  ['自己寫沒有人員身分的標記', `await withTx({ kind: 'org', orgId, unattended: true }, fn);`],
  ['呼叫別名（把 withTx 存成別的名字）', `const run = withTx; await run({ kind: 'org', orgId }, fn);`],
  ['先存成變數再轉交', `const ctx = { kind: 'org' as const, orgId }; await withTx(ctx, fn);`],
  ['經過共用函式轉交', `const forward = (c: Parameters<typeof withTx>[0]) => withTx(c, fn); await forward({ kind: 'org', orgId });`],
  ['把人員脈絡的當事人拿掉', `const { partyId: _dropped, ...rest } = toDbContext(rc); void _dropped; await withTx(rest, fn);`],
  ['把系統工作加上當事人', `await withTx({ ...systemWork(orgId), partyId }, fn);`],
  ['把人員脈絡改成不確認的例外', `await withTx({ ...toDbContext(rc), membership: 'settling' }, fn);`],
];

const MUST_COMPILE: ReadonlyArray<readonly [name: string, code: string]> = [
  ['請求身分轉成的人員脈絡', `await withTx(toDbContext(rc), fn);`],
  ['自己寫但帶齊當事人與角色', `await withTx({ kind: 'org', orgId, partyId, role: 'staff' }, fn);`],
  ['成員管理（仍然確認，只是先鎖管理員）', `await withTx({ ...toDbContext(rc), membership: 'managing' }, fn);`],
  ['系統工作的入口', `await withTx(systemWork(orgId), fn); await withTx(systemWork(orgId, { kind: 'case', id: orgId }), fn);`],
  ['沒有人員身分的組織範圍工作的入口', `await withTx(unattendedOrg(orgId), fn);`],
  ['加入的入口', `await withTx(joiningOrg(orgId, partyId), fn);`],
  ['登入紀錄的入口', `await withTx(ownSession(orgId, partyId), fn);`],
  ['已成立的工作的入口', `await withTx(settledWork(rc), fn); await withTx(settledWork(toDbContext(rc)), fn);`],
  ['沒有組織的脈絡（案件成員、登入）照舊', `await withTx({ kind: 'party', partyId }, fn); await withTx({ kind: 'control' }, fn);`],
];

describe('正式程式開交易的型別', () => {
  const bad = MUST_NOT_COMPILE;
  const good = MUST_COMPILE;
  const errors = compile([...bad, ...good].map(([, code]) => code));

  it.each(bad.map(([name], i) => [name, i] as const))('編不過：%s', (_name, i) => {
    expect(errors[i].length).toBeGreaterThan(0);
  });

  it.each(good.map(([name], i) => [name, bad.length + i] as const))('編得過：%s', (_name, i) => {
    expect(errors[i]).toEqual([]);
  });
});
