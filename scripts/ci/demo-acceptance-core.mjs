// 部署後驗收（#1009）的純邏輯：驗證碼解析、PDF 判斷、遮密碼、逐項執行與摘要。不碰網路與瀏覽器，單元測試在同資料夾。

const OTP_LENGTH = 6;

/** 從 /demo/otp 的 HTML 取出寄給這個 email 的最新驗證碼（每列依序是時間、收件人、種類、驗證碼，新的在前）。 */
export function parseOtpCode(html, email) {
  const rows = html.match(/<tr[\s\S]*?<\/tr>/g) ?? [];
  const row = rows.find((r) => r.includes(email));
  return row?.match(new RegExp(`>(\\d{${OTP_LENGTH}})<`))?.[1] ?? null;
}

/** 開頭是 %PDF- 才算 PDF。 */
export function isPdf(bytes) {
  return Buffer.from(bytes).subarray(0, 5).toString('latin1') === '%PDF-';
}

/** 把祕密值遮掉。空字串不處理（否則整段文字都被遮）。 */
export function redact(text, secrets) {
  let out = String(text);
  for (const secret of secrets) {
    if (!secret) continue;
    out = out.split(secret).join('***');
    out = out.split(Buffer.from(secret).toString('base64')).join('***');
  }
  return out;
}

/**
 * 執行一個驗收項目並記錄結果。失敗不往外丟，讓後面的項目照跑。
 * requires：前置項目（名稱）有任一個沒有通過時，這一項不執行，標為略過並算失敗。
 * secrets：失敗原因寫進摘要前先遮掉的值。
 */
export async function runCheck(results, name, fn, { requires = [], secrets = [] } = {}) {
  const missing = requires.filter((r) => !results.some((x) => x.name === r && x.ok));
  if (missing.length > 0) {
    results.push({ name, ok: false, skipped: true, detail: `前置項目沒有通過：${missing.join('、')}`, ms: 0 });
    return;
  }
  const started = Date.now();
  try {
    await fn();
    results.push({ name, ok: true, detail: '', ms: Date.now() - started });
  } catch (error) {
    const first = String(error instanceof Error ? error.message : error).split('\n')[0];
    results.push({ name, ok: false, detail: redact(first, secrets).slice(0, 300), ms: Date.now() - started });
  }
}

export function failedItems(results) {
  return results.filter((r) => !r.ok).map((r) => r.name);
}

const cell = (text) => String(text).replaceAll('|', '\\|');

/** workflow 的步驟摘要（Markdown）。 */
export function renderSummary(results, origin) {
  const failed = results.filter((r) => !r.ok);
  const lines = [
    '## 部署後驗收示範站',
    '',
    `網址：${origin}`,
    '',
    failed.length === 0 ? `結果：全部通過（${results.length} 項）` : `結果：失敗 ${failed.length} 項，通過 ${results.length - failed.length} 項。部署不回滾`,
    '',
    '| 項目 | 結果 | 秒數 | 說明 |',
    '| -- | -- | -- | -- |',
    ...results.map((r) => `| ${cell(r.name)} | ${r.ok ? '通過' : r.skipped ? '略過' : '失敗'} | ${(r.ms / 1000).toFixed(1)} | ${cell(r.detail)} |`),
  ];
  if (failed.length > 0) lines.push('', '失敗項目：', ...failed.map((r) => `- ${r.name}`));
  return `${lines.join('\n')}\n`;
}

/**
 * 第一層 Basic Auth 的標頭只能送給示範站自己：scheme、host、port 都相同才送，沒有密碼不送。
 * 不用 Playwright 的 httpCredentials：Playwright 1.65（Chromium 158）設了它之後，任何導覽都卡到逾時（#1009）。
 */
export function shouldSendAuth(requestUrl, origin, password) {
  if (!password) return false;
  try {
    return new URL(requestUrl).origin === new URL(origin).origin;
  } catch {
    return false;
  }
}

export function basicAuthHeader(user, password) {
  return `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
}

/** 給 page.request 等不經 route 的呼叫用：同 origin 回 { Authorization }，其他回空物件。 */
export function authHeadersFor(requestUrl, { origin, user, password }) {
  return shouldSendAuth(requestUrl, origin, password) ? { Authorization: basicAuthHeader(user, password) } : {};
}

/** 瀏覽器 context 的所有請求：同 origin 補 Authorization，其他 origin 原樣放行。context 只要有 route 方法。 */
export async function installOriginAuth(context, config) {
  await context.route('**/*', (route) => {
    const request = route.request();
    const extra = authHeadersFor(request.url(), config);
    return Object.keys(extra).length > 0 ? route.continue({ headers: { ...request.headers(), ...extra } }) : route.continue();
  });
}
