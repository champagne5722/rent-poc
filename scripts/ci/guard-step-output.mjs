// workflow 步驟用：檢查輸出檔後才印出並寫進摘要（#1414）。紀錄與摘要用同一份檢查過的內容。
// 用法：node scripts/ci/guard-step-output.mjs <輸出檔> --rc <原結束碼> --title <摘要標題>
// 環境變數 GUARD_SECRET_ENV：以逗號分隔的環境變數名稱，這些變數的值不得出現在輸出裡。
// 結束碼：檢查正常時，原結束碼不是 0 就沿用，輸出被隱藏時原結束碼是 0 也改成 1。
// 檢查程式自己出錯（讀不到輸出檔等）時只印固定訊息，不印例外內容，結束碼一律是 1，不論原結束碼。
import { appendFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { GUARD_FAILED_MESSAGE, guardOutput } from './output-guard.mjs';

function argValue(argv, flag) {
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : undefined;
}

/** 只回傳要寫的字串與結束碼，不碰任何輸出。 */
export function guardStep({ file, rc, title, env }) {
  const names = String(env.GUARD_SECRET_ENV ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const result = guardOutput(readFileSync(file, 'utf8'), env, names);
  const code = rc !== 0 ? rc : result.ok ? 0 : 1;
  return { text: result.text, code, summary: `### ${title}\n\`\`\`\n${result.text}${result.text.endsWith('\n') ? '' : '\n'}\`\`\`\n` };
}

function main() {
  const argv = process.argv.slice(2);
  const summaryFile = process.env.GITHUB_STEP_SUMMARY;
  try {
    const rc = Number(argValue(argv, '--rc') ?? '1');
    const { text, code, summary } = guardStep({
      file: argv[0],
      rc: Number.isInteger(rc) ? rc : 1,
      title: argValue(argv, '--title') ?? '輸出',
      env: process.env,
    });
    if (summaryFile) appendFileSync(summaryFile, summary);
    process.stdout.write(text);
    process.exitCode = code;
  } catch {
    // 不印例外：訊息可能含路徑或輸出內容
    try {
      if (summaryFile) appendFileSync(summaryFile, `### ${argValue(argv, '--title') ?? '輸出'}\n\`\`\`\n${GUARD_FAILED_MESSAGE}\n\`\`\`\n`);
    } catch {
      // 摘要寫不進去時，紀錄仍印固定訊息
    }
    console.log(GUARD_FAILED_MESSAGE);
    process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
