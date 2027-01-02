import { deflateSync } from 'node:zlib';

// 部署後驗收的純邏輯：驗證碼解析、PDF 判斷、遮密碼、逐項執行與摘要（#1009）；點點簽沙盒的簽署連結與重寄（#1026）；
// 在沙盒簽完一份合約到生效（#1059）。不碰網路與瀏覽器，單元測試在同資料夾。

// 平常 6 碼；同一個 email 累計猜錯多次之後是 8 碼（src/lib/auth/config.ts）
const OTP_DIGITS = '6,8';

/** 從 /demo/otp 的 HTML 取出寄給這個 email 的最新驗證碼（每列依序是時間、收件人、種類、驗證碼，新的在前）。 */
export function parseOtpCode(html, email) {
  const rows = html.match(/<tr[\s\S]*?<\/tr>/g) ?? [];
  const row = rows.find((r) => r.includes(email));
  return row?.match(new RegExp(`>(\\d{${OTP_DIGITS}})<`))?.[1] ?? null;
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

/** 簽署連結與它的 code 是可以代簽的憑證，不得進摘要與紀錄：遮掉網址（含 code 參數）、JWT 與 code= 後面的值。 */
export function scrubLinks(text) {
  return String(text)
    .replace(/https?:\/\/\S+/g, '***')
    .replace(/\bcode=[^\s&"']+/gi, 'code=***')
    .replace(/\beyJ[\w-]*\.[\w-]*\.?[\w-]*/g, '***');
}

const ANSI_STYLE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g'); // Call log 的行帶終端機的色碼

/**
 * 失敗原因：錯誤訊息的第一行。瀏覽器操作逾時時，Playwright 的第一行只寫「Timeout … exceeded」，
 * 另從 Call log 取第一個「waiting for <元件>」，摘要才看得出卡在哪個按鈕或欄位（#1355）。
 */
export function failureReason(message) {
  const lines = String(message).replace(ANSI_STYLE, '').split('\n');
  const waiting = lines.map((line) => line.trim().replace(/^- /, '')).find((line) => /^waiting for (locator|getBy|frameLocator)/.test(line));
  return { first: lines[0], waiting: waiting ? waiting.slice('waiting for '.length) : '' };
}

/**
 * 執行一個驗收項目並記錄結果。失敗不往外丟，讓後面的項目照跑。
 * requires：前置項目（名稱）有任一個沒有通過時，這一項不執行：前置項目有失敗時標為略過並算失敗；
 *   前置項目只是「這次沒驗」時，這一項同樣是「這次沒驗」（#1445）。
 * secrets：失敗原因寫進摘要前先遮掉的值。
 * 三種結果：通過（ok）、失敗、這次沒驗（unverified，不算通過也不算失敗）。
 */
export async function runCheck(results, name, fn, { requires = [], secrets = [] } = {}) {
  const missing = requires.filter((r) => !results.some((x) => x.name === r && x.ok));
  if (missing.length > 0) {
    const onlyUnverified = missing.every((r) => results.some((x) => x.name === r && x.unverified));
    results.push(onlyUnverified
      ? { name, ok: false, unverified: true, detail: `依賴的項目這次沒驗：${missing.join('、')}`, ms: 0 }
      : { name, ok: false, skipped: true, detail: `前置項目沒有通過：${missing.join('、')}`, ms: 0 });
    return;
  }
  const started = Date.now();
  try {
    // fn 回傳 { skip: '原因' } 代表這一項因外部限制略過：算通過，摘要寫略過與原因。
    // 回傳 { notVerified: '原因' } 代表這次沒驗（#1445）：不算通過也不算失敗，摘要寫「這次沒驗」與原因
    const outcome = await fn();
    if (typeof outcome?.notVerified === 'string') {
      results.push({ name, ok: false, unverified: true, detail: outcome.notVerified.slice(0, 300), ms: Date.now() - started });
      return;
    }
    const skipNote = typeof outcome?.skip === 'string' ? outcome.skip : '';
    results.push({ name, ok: true, detail: skipNote || (typeof outcome?.detail === 'string' ? outcome.detail : ''), ms: Date.now() - started, ...(skipNote ? { skipNote } : {}) });
  } catch (error) {
    const { first, waiting } = failureReason(error instanceof Error ? error.message : error);
    // 兩段分開遮再接起來：遮網址的規則會吃到網址後面相連的字，先接再遮會把收尾的括號一起遮掉
    const clean = (text) => scrubLinks(redact(text, secrets));
    results.push({ name, ok: false, detail: `${clean(first)}${waiting ? `（等的是 ${clean(waiting)}）` : ''}`.slice(0, 300), ms: Date.now() - started });
  }
}

/** 失敗的項目。「這次沒驗」不算失敗。 */
export function failedItems(results) {
  return results.filter((r) => !r.ok && !r.unverified).map((r) => r.name);
}

/** 這次沒驗的項目（#1445）。 */
export function unverifiedItems(results) {
  return results.filter((r) => r.unverified).map((r) => r.name);
}

const cell = (text) => String(text).replaceAll('|', '\\|');
const verdict = (r) => (r.unverified ? '這次沒驗' : r.skipNote ? '略過' : r.ok ? '通過' : r.skipped ? '略過' : '失敗');

/** workflow 的步驟摘要（Markdown）。總結句分開寫通過、失敗、這次沒驗；有沒驗或失敗時不寫「全部通過」。帶 uncovered 時另印「做好了、這次沒驗」與「產品還沒做」兩個數量。 */
export function renderSummary(results, origin, { uncovered } = {}) {
  const failed = results.filter((r) => !r.ok && !r.unverified);
  const unverified = results.filter((r) => r.unverified);
  const passed = results.filter((r) => r.ok);
  const notVerified = uncovered?.notVerified ?? 0;
  const notBuilt = uncovered?.notBuilt ?? 0;
  const uncoveredTotal = notVerified + notBuilt;
  const lines = [
    '## 部署後驗收示範站',
    '',
    `網址：${origin}`,
    '',
    failed.length === 0 && unverified.length === 0
      ? `結果：全部通過（${results.length} 項）`
      : `結果：通過 ${passed.length} 項，失敗 ${failed.length} 項，這次沒驗 ${unverified.length} 項。${failed.length > 0 ? '部署不回滾' : '「這次沒驗」不算失敗'}`,
    ...(uncoveredTotal > 0
      ? [`這次沒涵蓋：另有 ${uncoveredTotal} 個例子未完整涵蓋（做好了、這次沒驗 ${notVerified} 個；產品還沒做 ${notBuilt} 個；逐條與票號見 docs/deployment.md「部署後驗收」），全部通過不代表全部例子都做得到。`]
      : []),
    '',
    '| 項目 | 結果 | 秒數 | 說明 |',
    '| -- | -- | -- | -- |',
    ...results.map((r) => `| ${cell(r.name)} | ${verdict(r)} | ${(r.ms / 1000).toFixed(1)} | ${cell(r.detail)} |`),
  ];
  if (failed.length > 0) lines.push('', '失敗項目：', ...failed.map((r) => `- ${r.name}`));
  if (unverified.length > 0) lines.push('', '這次沒驗的項目：', ...unverified.map((r) => `- ${r.name}`));
  return `${lines.join('\n')}\n`;
}

/**
 * 驗收的結束碼與要不要啟動補示範資料。只有「這次沒驗」而沒有失敗時結束碼是 0：ci-deploy 的驗收工作成功，
 * 自動部署（auto-deploy-demo.mjs 的 deployProblem）不回報失敗。補資料只看份數：沒送簽的那一次不記份數，所以不因此啟動。
 */
export function acceptanceOutcome(results, remaining, { allowed }) {
  return { exitCode: failedItems(results).length === 0 ? 0 : 1, refill: Boolean(allowed) && lowKinds(remaining).length > 0 };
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

/** 示範站必須是 live 模式（連到點點簽沙盒）。meta 是 GET /api/meta 的呼叫。 */
async function requireLiveMode(meta) {
  const res = await meta();
  const mock = res.body?.data?.mock;
  if (res.status !== 200 || typeof mock !== 'boolean') throw new Error(`取不到網站模式：/api/meta 回應 ${res.status}，無法判斷是 mock 還是 live`);
  if (mock) throw new Error('示範站是 mock 模式，沒有連到點點簽沙盒：確認 repo variable DOTTEDSIGN_ENABLED 是 true 並重新部署（DOTTEDSIGN_ENABLED）');
}

const isRateLimitedResponse = (res) => res.status === 429 || /request_too_frequently|（429）|寄信太頻繁/.test(JSON.stringify(res.body ?? ''));

// 點點簽沙盒寄不出信：route 的訊息是中文說明（不含 error_key），也可能是原文（#1104）
const isMailFailedResponse = (res) => /mail_failed|點點簽寄信失敗/.test(JSON.stringify(res.body ?? ''));

const errorOf = (res) => `${res.status} ${String(res.body?.error ?? res.body?.message ?? JSON.stringify(res.body ?? '')).slice(0, 200)}`;

/**
 * 點點簽沙盒的「簽署連結與重寄」（#1026）。示範站必須是 live 模式；找一份簽署中的合約：
 * 取得簽署連結要回 200 而且是點點簽的網址（證明送簽時任務真的建在沙盒），再重寄通知要回 200 並帶 resent_to。
 * 取得連結失敗的合約換下一份，全部失敗才失敗。重寄不換合約：連結已通過，重寄失敗就是重寄的問題。
 * 重寄遇到 429 或 request_too_frequently（點點簽限制寄信頻率）不算失敗：回傳的物件帶 skip，驗收記為略過。
 * 重寄回 mail_failed（沙盒寄不出信，示範簽署人用保留網域）也記為略過（#1104）；403、stage_not_found 等其他錯誤仍失敗。
 * 取得連結成功就呼叫 onLink(url)，不論後面重寄的結果，讓呼叫端保留連結給「簽署連結讀得到任務編號」。
 * steps：meta()、listContracts()、getSignLink(id)、resend(id)、onLink(url，選用)，由呼叫端接到示範站的 HTTP API。
 */
export async function sandboxSigningFlow(steps) {
  await requireLiveMode(steps.meta);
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
    steps.onLink?.(url);
    const sent = await steps.resend(id);
    if (isRateLimitedResponse(sent)) return { contractId: id, link: url, skip: '點點簽頻率限制，沒有驗到重寄' };
    if (sent.status !== 200 && isMailFailedResponse(sent)) {
      return { contractId: id, link: url, skip: '點點簽沙盒寄不出信（示範簽署人用保留網域），正式環境照重寄驗證清單驗' };
    }
    if (sent.status !== 200) throw new Error(`重寄簽署通知回應 ${errorOf(sent)}`);
    if (typeof sent.body?.data?.resent_to !== 'string') throw new Error('重寄簽署通知的回應沒有 resent_to');
    return { contractId: id, link: url };
  }
  throw new Error(lastError);
}


// ---- #1059：在點點簽沙盒簽完一份合約到生效 ----
// 做法依點點簽官方文件（developer.dottedsign.com）：
//   Sign a Task for Non-Member Users（docs/05-quick-start-scenarios-07-sign-a-task-for-non-member-users）：簽署連結的 code 參數放在 Code 標頭，
//   依序呼叫 Consent to quick sign、Read a task、Create and upload a signature、Sign a task。簽署人不得是點點簽會員，請求的 IP 前後一致。
// 官方文件沒有的部分：任務編號從 code 讀（見 TASK_ID_CLAIMS）。
// 驗收不持有點點簽金鑰：Code 標頭取代 Authorization。簽署連結與 code 不印出、不寫檔（錯誤訊息只寫步驟、狀態碼與 error_key）。

const SANDBOX_LINK_HOST = 'sandbox.dottedsign.com';
const SANDBOX_API = 'https://api.sandbox.dottedsign.com';
// 猜測，沒有官方依據：官方文件沒有載明簽署連結 code（JWT）的內容，所以不知道任務編號在哪個欄位。
// 先照常見的名稱逐一試；第一次部署後驗收以實際內容收斂成一個欄位名，再刪掉其他的（docs/dottedsign-integration.md）。
const TASK_ID_CLAIMS = ['task_id', 'taskId', 'sign_task_id', 'resource_id'];

/** JWT 的 payload（不驗簽）。格式不對回 null。 */
function jwtPayload(code) {
  try {
    return JSON.parse(Buffer.from(String(code).split('.')[1] ?? '', 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

/**
 * 從 GET /api/contracts/<id>/sign-link 回的簽署連結取出 Quick Sign 要用的 code、任務編號與 API 位址。
 * 只認點點簽沙盒的網址：驗收不得對正式環境簽署。錯誤訊息不含網址與 code。
 */
export function parseSignLink(link) {
  let url;
  try {
    url = new URL(String(link));
  } catch {
    throw new Error('簽署連結不是網址');
  }
  if (url.protocol !== 'https:' || url.hostname !== SANDBOX_LINK_HOST) throw new Error('簽署連結不是點點簽沙盒的網址');
  const code = url.searchParams.get('code');
  if (!code) throw new Error('簽署連結沒有 code 參數');
  const payload = jwtPayload(code);
  const claim = payload ? TASK_ID_CLAIMS.find((key) => Number.isInteger(Number(payload[key])) && Number(payload[key]) > 0) : undefined;
  if (!claim) throw new Error('簽署連結的 code 讀不到任務編號，Quick Sign 的 Read a task 需要它（見 docs/dottedsign-integration.md 的「部署後驗收：簽完到生效」）');
  return { code, taskId: Number(payload[claim]), apiBase: SANDBOX_API };
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** 簽名圖：白底、一條斜線的 PNG（256x96），base64。Create and upload a signature 的 raw 欄位。 */
export function signaturePngBase64() {
  const width = 256;
  const height = 96;
  const rows = [];
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(1 + width * 4, 0xff);
    row[0] = 0; // filter: none
    const x = Math.round(16 + ((height - 1 - y) / (height - 1)) * (width - 32));
    for (let dx = -1; dx <= 1; dx++) {
      const px = x + dx;
      if (px >= 0 && px < width) row.fill(0, 1 + px * 4, 1 + px * 4 + 3); // 黑色，alpha 維持不透明
    }
    rows.push(row);
  }
  const chunk = (type, data) => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc32(body));
    return Buffer.concat([head, body, tail]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // 位元深度
  ihdr[9] = 6; // RGBA
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
  return png.toString('base64');
}

/**
 * 以簽署連結替當前簽署人簽名（Quick Sign）。只能用在沒有點點簽帳號的簽署人，而且在沙盒。
 * fetchImpl 可注入，測試用假的點點簽沙盒。
 */
export async function quickSign(link, { fetchImpl = fetch } = {}) {
  const { code, taskId, apiBase } = parseSignLink(link);
  const call = async (label, path, { method = 'GET', body } = {}) => {
    const response = await fetchImpl(`${apiBase}${path}`, {
      method,
      headers: { Code: code, 'content-type': 'application/json', accept: 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(30_000),
    });
    const json = await response.json().catch(() => null);
    if (!response.ok) throw new Error(`點點簽沙盒${label}回應 ${response.status} ${String(json?.error_key ?? '').slice(0, 80)}`.trim());
    return json?.data ?? {};
  };
  const consent = await call('同意 Quick Sign', '/v1/sign_tasks/consent', { method: 'POST', body: {} });
  const verifyToken = consent.verify_token;
  if (typeof verifyToken !== 'string') throw new Error('點點簽沙盒同意 Quick Sign 的回應沒有 verify_token');
  const read = await call('讀取任務', `/v1/sign_tasks/read?task_id=${taskId}&verify_token=${encodeURIComponent(verifyToken)}`);
  const stage = (read.details ?? []).find((d) => d?.status === 'processing' && Array.isArray(d.field_settings));
  const fields = (stage?.field_settings ?? []).filter((f) => f.field_type === 'signature');
  if (fields.length === 0) throw new Error('點點簽沙盒的任務沒有輪到簽署的欄位');
  const signature = await call('上傳簽名', '/v1/members/signatures', { method: 'POST', body: { raw: signaturePngBase64(), verify_info: { verify_token: verifyToken } } });
  if (!Number.isInteger(signature.signature_id)) throw new Error('點點簽沙盒上傳簽名的回應沒有 signature_id');
  await call('簽署', '/v1/sign_tasks/sign', {
    method: 'POST',
    body: {
      task_id: taskId,
      sign_infos: fields.map((f) => ({ field_object_id: f.field_object_id, field_type: 'signature', field_value: signature.signature_id, field_value_type: 'signature' })),
      verify_info: { verify_token: verifyToken },
    },
  });
}

// 補法：demo-backfill 只補不刪，補到「可送簽的合約有 ACCEPTANCE_CONTRACT_COUNT 份」為止，不用先改數字（#1340）。
// 剩下不到下限時，ci-deploy 在驗收之後自動啟動一次（docs/deployment.md「驗收資料不會用完」）
const REFILL = '到 GitHub Actions 執行 demo-backfill（分支 demo）補驗收組織，補到可送簽的合約有 ACCEPTANCE_CONTRACT_COUNT（src/lib/demo-seed/mock-data/seed/acceptance.ts，目前 20）份為止（docs/deployment.md「補示範資料」）';
export const EXHAUSTED = `驗收合約已用完：${REFILL}`;
export const NO_ACCOUNT = `驗收帳號還沒建立（示範站還沒補驗收組織）：${REFILL}`;
// 簽署中的狀態，同 SIGNING_STATUSES（見上方）
const failureOf = (res) => `${res.status} ${String(res.body?.error ?? res.body?.message ?? '').slice(0, 160)}`.trim();

// 驗收用的消耗品：每次部署後驗收各用掉一份。目標數是種子備的份數（與種子的常數相同，測試會核對）；
// 下限 10：剩下不到 10 份時，驗收結束後自動啟動一次補示範資料。依據見 docs/deployment.md「驗收資料不會用完」。
export const REFILL_TARGET = { contracts: 20, terminations: 30, repairs: 30 };
export const REFILL_FLOOR = { contracts: 10, terminations: 10, repairs: 10 };
const KIND_LABEL = { contracts: '待送簽的合約', terminations: '委託終止用的委託管理案件', repairs: '屋主推進修繕用的報修' };

/** 可送簽的合約：草稿，而且已記錄交付日（種子備的合約審閱期已滿）。 */
export const signableContracts = (contracts) => (Array.isArray(contracts) ? contracts : []).filter((c) => c?.status === 'draft' && c?.review_delivered_on);

/** 低於下限的種類。沒數到的種類（前面的項目失敗、帳號還沒建）不列：數不到就不啟動補資料。 */
export function lowKinds(remaining) {
  return Object.keys(REFILL_FLOOR).filter((kind) => Number.isInteger(remaining?.[kind]) && remaining[kind] < REFILL_FLOOR[kind]);
}

/** 步驟摘要裡「剩幾份」的段落。只有份數與類別。allowed 是 false 時（補資料之後接著跑的驗收）不啟動補資料。 */
export function refillLines(remaining, { allowed }) {
  const counted = Object.keys(REFILL_FLOOR).filter((kind) => Number.isInteger(remaining?.[kind]));
  if (counted.length === 0) return [];
  const low = lowKinds(remaining);
  const lines = ['', '### 驗收資料還剩幾份', '', ...counted.map((kind) => `- ${KIND_LABEL[kind]}：驗收前剩 ${remaining[kind]} 份（目標 ${REFILL_TARGET[kind]}，下限 ${REFILL_FLOOR[kind]}）`)];
  if (low.length > 0) lines.push('', allowed ? `低於下限：${low.map((k) => KIND_LABEL[k]).join('、')}。驗收結束後啟動補示範資料一次。` : `低於下限：${low.map((k) => KIND_LABEL[k]).join('、')}。這次是補資料之後的驗收，補資料之後的驗收不再啟動補資料。`);
  return lines;
}

/**
 * 部署後驗收的「簽完到生效」（#1059）：從驗收組織取一份合約，送簽、每位簽署人以簽署連結簽完、
 * 等網站收到點點簽的完成通知，確認合約已完成、案件生效中。
 * 先接著簽「簽署中」的合約（上一次中斷的），沒有才取待送簽的草稿（已記錄交付日）送簽；兩者都沒有（合約用完）或驗收帳號還沒建立時丟出例外，判失敗，訊息寫出補法。
 * 前置項目（簽署連結讀得到任務編號）沒有通過時，呼叫端不得執行這個函式：那時送簽會白白用掉一份合約。
 * steps：now()、sleep(ms)、accountPresent()（選填，驗收帳號還沒建立時回 false）、meta()、listContracts()、send(id)、getSignLink(id)、
 *   quickSign(link)、getContract(id)、caseOfContract(id)，由呼叫端接到示範站與沙盒。onRemaining(n)（選填）：數完可送簽的合約後呼叫，用完（n 是 0）時也先呼叫再失敗（#1340）。
 * 點點簽通知會延遲且可能亂序（docs/dottedsign-integration.md），所以簽完一位後輪詢，等網站輪到下一位或合約完成。
 */
// ---- #1445：點點簽沙盒每 24 小時只能建 20 個任務，自動流程保留額度給人 ----
// 驗收沒有點點簽的金鑰，額度由示範站的 GET /api/signing-quota 回答（只有數字與時間）。門檻（automation_threshold）由示範站一併回，
// 唯一的定義在 src/lib/signing-module/task-quota.ts 的 AUTOMATION_TASK_THRESHOLD。

// 驗收腳本是 .mjs，目前不 import src 的檔（src/lib/ownership/format.ts 的 formatTaipeiDateTime 是同樣的台北時間寫法），所以這裡留一份自己的。
const TAIPEI_MINUTE = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
function taipeiMinute(iso) {
  const parts = Object.fromEntries(TAIPEI_MINUTE.formatToParts(new Date(iso)).map((p) => [p.type, p.value]));
  return `${parts.year}/${parts.month}/${parts.day} ${parts.hour}:${parts.minute}`;
}

/**
 * 額度查詢的回應（{ status, body }）擋不擋送簽：可以送回 null，不送回原因。查不到或回應不完整時不送：不得當成額度足夠。
 * 最早可再驗的時間：已用 used、門檻 T 時，要釋出 used − T + 1 份才低於門檻，也就是由舊到新第 used − T + 1 份的釋出時間。
 */
export function quotaBlock(res) {
  const d = res?.status === 200 ? res.body?.data : null;
  const valid = d?.applicable === true && [d.used, d.limit, d.automation_threshold].every(Number.isInteger) && Array.isArray(d.release_times);
  if (!valid) return `查不到點點簽沙盒的任務額度（${res ? `回應 ${res.status}` : '查詢失敗'}），這次不送簽`;
  if (d.used < d.automation_threshold) return null;
  const at = d.release_times[d.used - d.automation_threshold];
  const when = typeof at === 'string' && !Number.isNaN(Date.parse(at)) ? `最早可在 ${taipeiMinute(at)}（台北時間）之後再驗` : '查不到最早可再驗的時間';
  return `點點簽沙盒往回 24 小時已建立 ${d.used} 份，達到自動流程的門檻 ${d.automation_threshold} 份（上限 ${d.limit} 份，其餘留給人用），這次不送簽；${when}`;
}

/** 送簽回應是不是任務額度用完：網站的 429 task_quota_exceeded，或舊版網站包成 502 的 over_task_usage。403032 要有字邊界，和 src 的 isOverTaskUsage 一致。 */
const isTaskQuotaResponse = (res) => res.body?.code === 'task_quota_exceeded' || /over_task_usage|\b403032\b/.test(JSON.stringify(res.body ?? ''));

export const EFFECT_TIMEOUT_MS = 30 * 60 * 1000;
// 前 4 分鐘每 5 秒輪詢；之後放慢到每 15 秒，30 分鐘內輪詢約 153 次
const FAST_POLL_MS = 4 * 60 * 1000;
const SLOW_INTERVAL_MS = 15_000;

export async function contractToEffectFlow(steps, { timeoutMs = EFFECT_TIMEOUT_MS, intervalMs = 5_000 } = {}) {
  if (steps.accountPresent && !(await steps.accountPresent())) throw new Error(NO_ACCOUNT);
  await requireLiveMode(steps.meta);
  const contracts = await steps.listContracts();
  const signable = signableContracts(contracts);
  const inProgress = contracts.find((c) => SIGNING_STATUSES.includes(c.status));
  const waiting = inProgress ? null : signable[0];
  // 要建新任務時先查額度（#1445）。達到門檻或查不到時不送簽，這次沒驗；也不數份數，所以不因此啟動補資料
  if (waiting) {
    const blocked = quotaBlock(await (steps.quota ? steps.quota().catch(() => null) : null));
    if (blocked) return { notVerified: blocked };
  }
  // 先數剩幾份可送簽的（用完時是 0），再取合約：用完時下面會失敗，呼叫端仍要拿得到份數去啟動補資料（#1340）
  steps.onRemaining?.(signable.length);
  const target = inProgress ?? waiting;
  if (!target) throw new Error(EXHAUSTED);
  const id = target.id;
  if (waiting) {
    const sent = await steps.send(id);
    // 點點簽以任務額度用完擋下（over_task_usage）：這次沒驗，不判失敗。訊息是網站的說明，不含點點簽的原始回應
    if (sent.status !== 200 && isTaskQuotaResponse(sent)) return { notVerified: `點點簽拒絕建立任務：任務額度已用完（${String(sent.body?.code === 'task_quota_exceeded' ? sent.body.error : '點點簽沙盒回 over_task_usage').slice(0, 160)}），這次沒驗` };
    if (sent.status !== 200) throw new Error(`送簽回應 ${failureOf(sent)}`);
  }

  const started = steps.now();
  const timedOut = () => steps.now() - started > timeoutMs;
  const signed = new Set();
  let lastLink = '';
  for (;;) {
    const contract = await steps.getContract(id);
    if (contract.status === 200 && contract.body?.data?.status === 'completed') break;
    if (timedOut()) throw new Error(`逾時：等了 ${Math.round(timeoutMs / 1000)} 秒，網站還沒收到完成通知（已簽 ${signed.size} 位簽署人，合約狀態 ${contract.body?.data?.status ?? '讀不到'}${lastLink ? `；最後一次取得簽署連結回應 ${lastLink}` : ''}）`);
    const link = await steps.getSignLink(id);
    lastLink = link.status === 200 ? '' : failureOf(link);
    if (link.status === 200) {
      const data = link.body?.data ?? {};
      const key = `${data.role}:${String(data.email).toLowerCase()}`;
      if (!signed.has(key)) {
        // quickSign 自己檢查連結是沙盒網址；錯誤訊息不含連結
        await steps.quickSign(String(data.sign_link));
        signed.add(key);
      }
    }
    // 簽署連結回非 200：任務剛建好還在轉成 waiting，或最後一位簽完、網站還沒更新。輪詢直到逾時
    await steps.sleep(steps.now() - started > FAST_POLL_MS ? Math.max(intervalMs, SLOW_INTERVAL_MS) : intervalMs);
  }
  const waitedSeconds = Math.round((steps.now() - started) / 1000);
  if (signed.size === 0 && waiting) throw new Error('合約已完成，但驗收沒有簽任何一位簽署人');

  const settled = steps.now();
  let theCase = await steps.caseOfContract(id);
  while (theCase?.state !== 'active' && steps.now() - settled <= 30_000) {
    await steps.sleep(intervalMs);
    theCase = await steps.caseOfContract(id);
  }
  if (theCase?.state !== 'active') throw new Error(`合約已完成，但案件狀態是 ${theCase?.state ?? '讀不到'}，必須是生效中（active）`);
  return { contractId: id, caseId: theCase.id, signed: signed.size, waitedSeconds, remaining: signable.length, detail: `可送簽的合約 ${signable.length} 份（驗收前）；簽完到合約生效整段（含簽署）等了 ${waitedSeconds} 秒（上限 ${Math.round(timeoutMs / 1000)} 秒）` };
}
