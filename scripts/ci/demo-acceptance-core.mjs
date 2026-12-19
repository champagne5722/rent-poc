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
    // fn 回傳 { skip: '原因' } 代表這一項因外部限制略過：算通過，摘要寫略過與原因
    const outcome = await fn();
    const skipNote = typeof outcome?.skip === 'string' ? outcome.skip : '';
    results.push({ name, ok: true, detail: skipNote, ms: Date.now() - started, ...(skipNote ? { skipNote } : {}) });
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
    ...results.map((r) => `| ${cell(r.name)} | ${r.skipNote ? '略過' : r.ok ? '通過' : r.skipped ? '略過' : '失敗'} | ${(r.ms / 1000).toFixed(1)} | ${cell(r.detail)} |`),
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

// 簽署中的狀態，與 src/lib/types.ts 的 SIGNING_STATUSES 相同（驗收是獨立的 Node 腳本，不 import 應用程式碼）。
const SIGNING_STATUSES = ['awaiting_tenant', 'awaiting_practitioner', 'awaiting_landlord'];

/** 合約列表（GET /api/contracts 的 data）裡簽署中的合約 id。 */
export function signingContractIds(contracts) {
  return contracts.filter((c) => SIGNING_STATUSES.includes(c.status)).map((c) => c.id);
}

const isRateLimitedResponse = (res) => res.status === 429 || /request_too_frequently|（429）|寄信太頻繁/.test(JSON.stringify(res.body ?? ''));

const errorOf = (res) => `${res.status} ${String(res.body?.error ?? res.body?.message ?? JSON.stringify(res.body ?? '')).slice(0, 200)}`;

/**
 * 點點簽沙盒的「簽署連結與重寄」（#1026）。示範站必須是 live 模式；找一份簽署中的合約：
 * 取得簽署連結要回 200 而且是點點簽的網址（證明送簽時任務真的建在沙盒），再重寄通知要回 200 並帶 resent_to。
 * 取得連結失敗的合約換下一份，全部失敗才失敗。重寄不換合約：連結已通過，重寄失敗就是重寄的問題。
 * 重寄遇到 429 或 request_too_frequently（點點簽限制寄信頻率）不算失敗：回傳的物件帶 skip，驗收記為略過。
 * steps：meta()、listContracts()、getSignLink(id)、resend(id)，由呼叫端接到示範站的 HTTP API。
 */
export async function sandboxSigningFlow(steps) {
  const meta = await steps.meta();
  const mock = meta.body?.data?.mock;
  if (meta.status !== 200 || typeof mock !== 'boolean') throw new Error(`取不到網站模式：/api/meta 回應 ${meta.status}，無法判斷是 mock 還是 live`);
  if (mock) throw new Error('示範站是 mock 模式，沒有連到點點簽沙盒：確認 repo variable DOTTEDSIGN_ENABLED 是 true 並重新部署（DOTTEDSIGN_ENABLED）');
  const ids = signingContractIds(await steps.listContracts());
  if (ids.length === 0) throw new Error('沒有簽署中的合約可以驗證點點簽沙盒');
  let lastError = '';
  for (const id of ids) {
    const link = await steps.getSignLink(id);
    if (link.status !== 200) {
      lastError = `取得簽署連結回應 ${errorOf(link)}`;
      continue;
    }
    const url = String(link.body?.data?.sign_link ?? '');
    let host = '';
    try {
      host = new URL(url).hostname;
    } catch {
      host = '';
    }
    if (host !== 'dottedsign.com' && !host.endsWith('.dottedsign.com')) throw new Error('簽署連結不是點點簽的網址');
    const sent = await steps.resend(id);
    if (isRateLimitedResponse(sent)) return { contractId: id, skip: '點點簽頻率限制，沒有驗到重寄' };
    if (sent.status !== 200) throw new Error(`重寄簽署通知回應 ${errorOf(sent)}`);
    if (typeof sent.body?.data?.resent_to !== 'string') throw new Error('重寄簽署通知的回應沒有 resent_to');
    return { contractId: id };
  }
  throw new Error(lastError);
}
