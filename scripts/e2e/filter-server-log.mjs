// 失敗時外殼（run-e2e.sh）印伺服器 log 的最後 40 行。log mailer 會把信件內文（含登入驗證碼）印進伺服器 log，
// 而 CI 的輸出是公開的，所以印出前濾掉：
// - 「[mailer:log]」那一行，與接著的信件內文，直到下一行像是請求紀錄、狀態符號、錯誤或堆疊為止。
// - 其他地方出現、獨立的 6 位數字（可能是驗證碼）。
// 用法：node scripts/e2e/filter-server-log.mjs < log

const NEW_ENTRY = /^\s*(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) |^\s*[✓○⚠▲⨯▶]|^\s*at |^(Error|Warning|TypeError|RangeError)\b|^\[(?!mailer:log)\w/;

export function filterServerLog(text) {
  const kept = [];
  let inMail = false;
  for (const line of String(text).split('\n')) {
    if (line.startsWith('[mailer:log]')) {
      inMail = true;
      continue;
    }
    if (inMail && !NEW_ENTRY.test(line)) continue;
    inMail = false;
    kept.push(line.replace(/(?<!\d)\d{6}(?!\d)/g, '******'));
  }
  return kept.join('\n');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  let input = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) input += chunk;
  process.stdout.write(filterServerLog(input));
}
