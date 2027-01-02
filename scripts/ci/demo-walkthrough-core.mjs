import { redact, scrubLinks } from './demo-acceptance-core.mjs';
import { SELF_RENTAL_EXAMPLES } from './demo-walkthrough-examples.mjs';

export { SELF_RENTAL_EXAMPLES };

// 走查（#1278）的純邏輯：步驟紀錄、停在哪一步、必備截圖的對照與摘要。不碰網路與瀏覽器。五種業務走查（five-businesses.walk.ts）與屋主自租走查（self-rental.walk.ts）共用。
// 走查的步驟在 e2e/walkthrough/，這裡只管紀錄。規則：
// - 一個業務的某一步失敗，記成失敗，其他業務照走。預設停在那一步，不改用 API 繞過；步驟帶 keepGoing 時，失敗仍記成失敗，呼叫端得接著跑標明「用 API 接續」的步驟，但接續的步驟不讓失敗的那一步變成通過。
// - 失敗的那一步也留一張截圖，看得出停在哪個畫面。
// - 失敗原因與摘要不得含密碼、驗證碼、token 與簽署連結的完整網址。

/**
 * 簽署連結之外，再遮 email 與六到八位數的驗證碼。驗證碼只遮「有標示」的：驗證碼、OTP、code 後面的六到八位數字，或夾在標籤之間的六到八位數字（>123456<，/demo/otp 頁的樣子）。
 * 不遮沒有標示的六位數字：金額（600000）、日期與地址裡的數字不能被誤遮。
 */
export function scrubWalkthroughText(text) {
  return scrubLinks(text)
    // 網址裡的 email 會把 @ 編碼成 %40，也要遮（#1767）
    .replace(/[\w.+-]+(?:@|%40)[\w-]+(?:\.[\w-]+)+/gi, '***')
    .replace(/(驗證碼|otp|passcode|code)(\s*[:：=是為]?\s*["'「]?)\d{6,8}(?!\d)/gi, '$1$2***')
    .replace(/(?<=>)\d{6,8}(?=<)/g, '***');
}

export const BUSINESSES = [
  { key: 'lease', label: '租賃' },
  { key: 'management', label: '委託管理' },
  { key: 'master_lease', label: '包租' },
  { key: 'sublease', label: '轉租' },
  { key: 'letting_mandate', label: '委託租賃' },
];

/** 票 #1278 驗收條件要求的截圖。步驟以 shotId 登記，通過而且有截圖才算有。 */
export const REQUIRED_SHOTS = [
  { id: 'asset-list-flow-menu', business: 'lease', description: '資產列表的「發起流動」' },
  { id: 'asset-detail-flow-menu', business: 'lease', description: '資產詳情的「發起流動」' },
  { id: 'management-created-by-practice', business: 'management', description: '業者直接建立委託管理案件' },
  { id: 'letting-mandate-created-by-practice', business: 'letting_mandate', description: '業者直接建立委託租賃案件' },
  { id: 'sublease-awaiting-in-list', business: 'sublease', description: '包租生效、還沒轉租時，業者的資產列表寫待轉租（#1323）' },
  { id: 'sublet-asset-list', business: 'sublease', description: '整戶分租後的資產列表' },
  { id: 'sublet-asset-detail', business: 'sublease', description: '整戶分租後的資產詳情' },
  { id: 'sublease-consent-delivery', business: 'sublease', description: '轉租送簽時每位承租人的附件二交付狀態' },
  // 執業人員簽章區（#1282）與交付日（#1164）：指派選到一半、存好、重新整理後還在；沒選完時離開的兩種提醒；指派使交付日被清空（包租）；清空後填回舊日期被擋下（包租）；改租期迄日使交付日被清空並重填（包租）
  { id: 'practitioner-incomplete', business: 'master_lease', description: '指派選到一半：頁首狀態與「送簽前還差」（清單有尚未指派的項目）' },
  { id: 'leave-notice-list', business: 'master_lease', description: '指派沒選完，點「送簽前還差」的離開連結：提醒在連結旁' },
  { id: 'leave-notice-footer', business: 'management', description: '指派沒選完，按「儲存並回到文件頁」：提醒在按鈕旁' },
  { id: 'practitioner-saved', business: 'master_lease', description: '指派選完並存好' },
  { id: 'practitioner-after-reload', business: 'master_lease', description: '重新整理後指派還在' },
  { id: 'review-cleared-after-assign', business: 'master_lease', description: '包租先記錄選填的交付日，再指派執業人員，交付日被清空，畫面跟著更新' },
  { id: 'review-old-date-blocked', business: 'master_lease', description: '交付日被清空後，填回改動前的舊日期被擋下，畫面寫原因與最早能填的日期' },
  { id: 'review-cleared-after-edit', business: 'master_lease', description: '改租期迄日後，交付日被清空，畫面跟著更新，改動日當天重填後記錄' },
];

/** 票 #1278 驗收條件：這四步必須走畫面，不得用 API 準備。步驟名稱含這些詞的，方式必須是 screen。 */
export const DRAFT_PREPARATION = ['填契約欄位', '指派執業人員', '放簽名框', '記錄交付契約全文的日期'];

/** 方式是 API、名稱卻屬於草稿四步的步驟。 */
export function draftPrepOnApi(steps) {
  return steps.filter((s) => s.mode === 'api' && DRAFT_PREPARATION.some((word) => s.label.includes(word)));
}

/** 截圖檔名：業務代號/兩位序號-步驟名稱。步驟名稱的符號與路徑字元換成連字號。 */
export function shotFileName(businessKey, n, label) {
  const slug = String(label)
    .replace(/[\s/\\:：，,。.、「」『』()（）"'?？*<>|]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return `${businessKey}/${String(n).padStart(2, '0')}-${slug || 'step'}.png`;
}

/** 單步的時間上限：畫面步驟 120 秒，API 與簽署步驟 240 秒。步驟可用 timeoutMs 覆寫（示範站的簽署步驟見 DEMO_SIGN_STEP_TIMEOUT_MS）。 */
export const STEP_TIMEOUT_MS = { screen: 120_000, api: 240_000 };

// ---- 示範站那一段（#1278）：時間上限、營運者帳號、標頭、版本 ----

/** 示範站的簽署：等點點簽沙盒簽完、網站收到完成通知，最多 30 分鐘（同部署後驗收的 EFFECT_TIMEOUT_MS）。 */
export const DEMO_SIGN_TIMEOUT_MS = 30 * 60_000;
/** 示範站簽署那一步的上限：比簽署等待多 2 分鐘，簽署自己的逾時先到，錯誤訊息寫得出等了多久、簽了幾位。 */
export const DEMO_SIGN_STEP_TIMEOUT_MS = DEMO_SIGN_TIMEOUT_MS + 2 * 60_000;
/** 屋主自租走查的測試上限（本機）。self-rental.walk.ts 寫成字面值，workflows-walkthrough.test.mjs 加總用。 */
export const SELF_RENTAL_BASE_TIMEOUT_MS = 900_000;

/**
 * 屋主自租走查的測試上限：示範站多加簽署那一步的上限，以及送簽那一步（SEND_STEP_TIMEOUT_MS）與失敗後輪詢案件狀態（SEND_SETTLE_MS），
 * 步驟上限不會大於測試上限。本機照舊 900 秒。
 */
export function selfRentalTimeoutMs(targetName) {
  return targetName === 'demo' ? SELF_RENTAL_BASE_TIMEOUT_MS + DEMO_SIGN_STEP_TIMEOUT_MS + SEND_STEP_TIMEOUT_MS + SEND_SETTLE_MS : SELF_RENTAL_BASE_TIMEOUT_MS;
}

/** 示範站的平台營運者：示範資料的審核部帳號（src/lib/demo-seed/mock-data/organizations.ts），登入走 /demo/otp。本機用 BASELINE_OPERATOR_EMAIL。 */
export const DEMO_OPERATOR_EMAIL = 'ops.reviewer@example.com';

/**
 * 結束前收拾（下架自己的刊登）的上限。Playwright 1.65 在測試逾時後，afterEach 與 fixture 的收尾共用一段時間，
 * 長度是專案上限與這個測試上限較大的那個（node_modules/playwright/lib/worker/workerProcessEntry.js 的 afterHooksSlot），
 * 示範站約 54 分鐘，太長。所以收拾自己限 2 分鐘，workflow 的 timeout-minutes 才算得準。
 */
export const CLEANUP_TIMEOUT_MS = 120_000;

/** 示範站兩條走查各自的收拾紀錄檔名：少任何一份，workflow 都要印出對應的刊登名稱請人工確認。 */
export const CLEANUP_FILES = {
  main: 'cleanup-main.txt',
  rules: 'cleanup-rules.txt',
};

/**
 * 檢查示範站兩條走查的收拾紀錄是否齊全。缺任何一份就回傳對應的人工確認警語（帶出該條走查的刊登名稱）。
 * @param {{ mainCleaned: boolean, rulesCleaned: boolean, run?: { listingTitle?: string, rulesListingTitle?: string } }} state
 * @returns {string[]}
 */
export function missingCleanupWarnings({ mainCleaned, rulesCleaned, run = {} }) {
  const warnings = [];
  const mainTitle = typeof run?.listingTitle === 'string' ? run.listingTitle.trim() : '';
  const rulesTitle = typeof run?.rulesListingTitle === 'string' ? run.rulesListingTitle.trim() : '';
  if (!mainCleaned) {
    warnings.push(`**請人工確認：** 屋主自租主線走查結束前的收拾沒有跑完（例如手動取消），請到示範站的找租屋頁確認名稱帶「測試」的刊登${mainTitle ? `「${mainTitle}」` : ''}已下架。`);
  }
  if (!rulesCleaned) {
    warnings.push(`**請人工確認：** 規則與紙本簽走查結束前的收拾沒有跑完（例如手動取消），請到示範站的找租屋頁確認名稱帶「測試」的刊登${rulesTitle ? `「${rulesTitle}」` : ''}已下架。`);
  }
  return warnings;
}

/**
 * 示範站 workflow 寫入步驟摘要時要補印的收拾資訊：
 * - 缺任何一份收拾紀錄檔時，照原規則印出對應刊登名稱的人工確認警語（missingCleanupWarnings）。
 * - 若沒有產生走查摘要（summary.md 不存在），把已存在的收拾紀錄內容直接印出來，避免下架失敗警語漏出。
 * @param {{ hasSummary: boolean, mainCleanup: string | null, rulesCleanup: string | null, run?: { listingTitle?: string, rulesListingTitle?: string } }} state
 * @returns {string[]}
 */
export function cleanupSummaryLines({ hasSummary, mainCleanup, rulesCleanup, run = {} }) {
  const lines = [];
  if (!hasSummary) {
    if (mainCleanup !== null) {
      const text = scrubWalkthroughText(mainCleanup).trim();
      lines.push(`- 結束前的收拾（主線）：${text || '（空檔）'}`);
    }
    if (rulesCleanup !== null) {
      const text = scrubWalkthroughText(rulesCleanup).trim();
      lines.push(`- 結束前的收拾（規則與紙本簽）：${text || '（空檔）'}`);
    }
  }
  lines.push(
    ...missingCleanupWarnings({
      mainCleaned: mainCleanup !== null,
      rulesCleaned: rulesCleanup !== null,
      run,
    }),
  );
  return lines;
}

/**
 * 示範站第 7 步送簽的時間。產品送簽時同步建立點點簽的任務，可能很慢：
 * - 等送簽回應最多 SEND_RESPONSE_TIMEOUT_MS；讀不到或逾時時，再輪詢案件狀態 SEND_SETTLE_MS，看有沒有進入簽署中。
 * - 這一步的上限 SEND_STEP_TIMEOUT_MS 容得下兩段，加上確認視窗消失與送簽提示各 30 秒、按鈕與截圖 30 秒，所以不會在送簽還在跑時先逾時、誤判沒送出。
 * 不論結果都不重送：一次執行最多送簽一次。
 */
export const SEND_RESPONSE_TIMEOUT_MS = 90_000;
export const SEND_SETTLE_MS = 90_000;
export const SEND_STEP_TIMEOUT_MS = 300_000;

/** 審核台待核對清單的上限：最多 200 筆，舊的在前（src/lib/practice-entities/desk.ts 的 review_queue）。畫面沒有搜尋或篩選。 */
export const DESK_QUEUE_LIMIT = 200;

/** 審核台找不到自己那一筆時的訊息。清單到上限時，寫明可能是新的那一筆排在 200 筆之後。 */
export function deskMissingMessage(orgName, count) {
  const full = count >= DESK_QUEUE_LIMIT;
  return `審核台的待核對有 ${count} 筆，找不到「${orgName}」這一筆${full ? `：清單上限 ${DESK_QUEUE_LIMIT} 筆、舊的在前，可能是清單超過上限，新的這一筆排不進來` : ''}`;
}

/**
 * 取得簽署連結的回應怎麼處理：200 而且有連結才簽；其他情況等一下再按。
 * 點點簽的任務建好後約 10 秒才能簽，這段時間回 400035 task_not_waiting（docs/dottedsign-integration.md）；最後一位簽完、網站還沒更新時也取不到。
 * 部署後驗收的 contractToEffectFlow 同樣繼續等。retry 是原因，不含網址。
 */
export function signLinkOutcome(status, body) {
  const link = body?.data?.sign_link;
  if (status === 200 && typeof link === 'string' && link) return { link };
  const reason = [body?.error_key, body?.error ?? body?.message].filter(Boolean).map(String).join(' ').slice(0, 120);
  return { retry: scrubLinks(status === 200 ? '回應 200 但沒有連結' : `回應 ${status}${reason ? ` ${reason}` : ''}`) };
}

/**
 * 示範站上會列出別人資料的共用清單頁：審核台的清單（各組織的待核對項目）與前台的找租屋清單（既有的刊登）。
 * 回傳 'desk'、'rent' 或 null。核對畫面、單一租屋頁與詢問頁只有自己的資料，不算。
 */
export function sharedListPage(url) {
  let pathname;
  try {
    pathname = new URL(url).pathname.replace(/\/$/, '');
  } catch {
    return null;
  }
  if (pathname === '/desk') return 'desk';
  if (pathname === '/rent' || pathname === '/rent/search') return 'rent';
  return null;
}

/**
 * 讀網站版本，maxAgeMs 內重用上一次的結果，不每一步都呼叫 gcloud。讀失敗回「讀不到」，同樣重用 maxAgeMs：
 * gcloud 一直逾時時，不讓每一步都多等一次逾時。
 * 代價：版本改變最多晚 maxAgeMs 才看得到，受影響的步驟可能標晚一步。
 */
export function cachedReader(read, { maxAgeMs = 60_000, now = Date.now } = {}) {
  let cached = null;
  return async () => {
    if (cached && now() - cached.at < maxAgeMs) return cached.value;
    let value;
    try {
      value = await read();
    } catch {
      value = '讀不到';
    }
    cached = { value, at: now() };
    return value;
  };
}

/** 示範站走查這次走到哪裡（workflow 的手動輸入 until，經環境變數 WALK_UNTIL 傳入）。文字和 demo-walkthrough.yml 的選項相同。 */
export const WALK_SCOPE_OPTIONS = {
  'before-send': '走到送簽前（第 1 到 6 步，不用點點簽額度）',
  all: '九步全走（用 1 份點點簽額度）',
};

/** WALK_UNTIL 轉成 before-send 或 all。沒有設定時九步全走（本機走查）。不認得的值明確失敗，不猜。 */
export function walkScope(value) {
  if (!value) return 'all';
  const found = Object.entries(WALK_SCOPE_OPTIONS).find(([, label]) => label === value);
  if (!found) throw new Error(`WALK_UNTIL 只能是「${Object.values(WALK_SCOPE_OPTIONS).join('」或「')}」`);
  return found[0];
}

/** 點點簽沙盒額度用完時摘要寫的話。額度的規則見協調者 2026-12-24 的通知（執行 51590234841）。 */
export const SANDBOX_QUOTA_NOTE = '點點簽沙盒額度用完，不是產品的問題：沙盒的上限是往回算 24 小時 20 份，請等額度恢復後再跑';

/**
 * 送簽（POST /api/contracts/<id>/send）的回應是不是點點簽沙盒額度用完。兩種形狀都算：
 * - 新版（#1445）：產品回 429，本文的 code 是 task_quota_exceeded，訊息不含點點簽的原始回應
 *   （src/lib/signing-module/module.ts 的 signingErrorResponse）。
 * - 舊版（示範站還沒更新時會遇到）：點點簽建任務回 403 over_task_usage（error_code 403032），
 *   產品轉成 502，訊息帶原文（src/lib/dottedsign.ts 的 dsRequest）。
 * 其他狀態與其他失敗都不算。
 */
export function sandboxQuotaExhausted(status, text) {
  const body = String(text);
  if (status === 429) {
    try {
      return JSON.parse(body)?.code === 'task_quota_exceeded';
    } catch {
      return false;
    }
  }
  return status === 502 && /over_task_usage|\b403032\b/.test(body);
}

// ---- 例子的證據（#1767）：先失敗、後通過，以及畫面還做不到的缺口 ----

/**
 * 改壞模式（環境變數 WALK_BREAK=1，只准本機與 CI）：每個新檢查先在「條件還沒具備」時跑一次，必須因為指定的原因失敗，再照正常條件跑。
 * 這種執行一定是紅的，編號就是「先失敗」的證據。示範站不准用：改壞的步驟會多建資料，而且紅燈會被當成示範站壞了。
 */
export function breakMode(value, targetName) {
  if (!value) return false;
  if (value !== '1') throw new Error('WALK_BREAK 只能是 1 或不設定');
  if (targetName === 'demo') throw new Error('改壞模式不得對示範站執行');
  return true;
}

/** 屋主自租第二條走查（規則與紙本簽）的測試上限。self-rental.walk.ts 寫成字面值，workflow 的時間上限加總用。 */
export const SELF_RENTAL_RULES_TIMEOUT_MS = 900_000;

/** 改壞的那一次檢查的結果文字。caught：因為指定的原因失敗；wrong：失敗了但原因不對；missed：沒有失敗，檢查沒有作用。 */
export const BROKEN_RESULT = { caught: '如預期失敗', wrong: '失敗了，但原因不是指定的那一個', missed: '沒有失敗：這個檢查抓不到錯' };

const dedupStrings = (list) => [...new Set(list.map((s) => String(s ?? '').trim()).filter(Boolean))];

/** 每個檢查對應到哪幾個例子（從清單反查）。 */
function examplesByCheckOf(manifest) {
  const map = new Map();
  for (const ex of manifest ?? []) {
    for (const c of ex.checks) {
      const ids = map.get(c.id) ?? [];
      if (!ids.includes(ex.id)) ids.push(ex.id);
      map.set(c.id, ids);
    }
  }
  return map;
}

/** 一個步驟對應到哪幾個例子（含明確標的 examples 與從檢查清單反查的）。 */
function stepExamples(step, examplesByCheck) {
  const ids = new Set(step.examples ?? []);
  for (const cid of step.checks ?? []) {
    for (const id of examplesByCheck.get(cid) ?? []) ids.add(id);
  }
  return [...ids].sort();
}

/**
 * 檢查清單與程式掛載的一致性：沒有人掛上的檢查，或出現清單外的檢查／例子，都會列出來讓測試變紅。
 * @param {typeof SELF_RENTAL_EXAMPLES} manifest
 * @param {Iterable<string>} usedCheckIds
 * @param {Iterable<string>} [usedExampleIds]
 */
export function validateExampleBinding(manifest, usedCheckIds, usedExampleIds = []) {
  const knownExamples = new Set(manifest.map((e) => e.id));
  const knownChecks = new Set(manifest.flatMap((e) => e.checks.map((c) => c.id)));
  const usedChecks = new Set(usedCheckIds);
  const usedExamples = new Set(usedExampleIds);
  return {
    unattachedChecks: [...knownChecks].filter((id) => !usedChecks.has(id)),
    unknownChecks: [...usedChecks].filter((id) => !knownChecks.has(id)),
    unknownExamples: [...usedExamples].filter((id) => !knownExamples.has(id)),
  };
}

/** 單一檢查的判定狀態：missing、failed、not_run、partial、passed。 */
function evaluateCheck(matched, missingLabel) {
  if (matched.length === 0) return { status: 'missing', reason: `未執行：${missingLabel}`, steps: [] };
  const failed = matched.filter((s) => (!s.ok && !s.blocked) || s.apiFallback);
  if (failed.length > 0) {
    const reasons = dedupStrings(failed.map((s) => (s.apiFallback ? (s.gap || `${s.label}（畫面失敗改用 API 接續）`) : (s.detail || s.label))));
    return { status: 'failed', reason: reasons.join('；'), steps: matched };
  }
  const blocked = matched.filter((s) => s.blocked);
  if (blocked.length > 0) {
    return { status: 'not_run', reason: dedupStrings(blocked.map((s) => s.blocked)).join('；'), steps: matched };
  }
  const partial = matched.filter((s) => s.knownGap || s.gap);
  if (partial.length > 0) {
    const reasons = dedupStrings(partial.flatMap((s) => [s.knownGap, s.gap]));
    return { status: 'partial', reason: reasons.join('；'), steps: matched };
  }
  const skipped = matched.filter((s) => s.skipped);
  if (skipped.length === matched.length) {
    const reasons = dedupStrings(skipped.map((s) => s.detail));
    return { status: 'not_run', reason: reasons.join('；') || `未執行：${missingLabel}`, steps: matched };
  }
  if (skipped.length > 0) {
    const reasons = dedupStrings(skipped.map((s) => s.detail));
    return { status: 'partial', reason: reasons.join('；') || `未執行：${missingLabel}`, steps: matched };
  }
  return { status: 'passed', reason: '', steps: matched };
}

/** 把同一個例子底下多個檢查的狀態收成四種判定之一：通過、只做到一部分、失敗、沒有執行。 */
function aggregateChecks(id, checkStates) {
  const seen = new Set();
  const allSteps = [];
  for (const cs of checkStates) {
    for (const s of cs.steps) {
      if (!seen.has(s)) {
        seen.add(s);
        allSteps.push(s);
      }
    }
  }
  if (checkStates.some((c) => c.status === 'failed')) {
    return { id, result: '失敗', reason: dedupStrings(checkStates.filter((c) => c.status === 'failed').map((c) => c.reason)).join('；'), steps: allSteps };
  }
  if (checkStates.length > 0 && checkStates.every((c) => c.status === 'passed')) {
    return { id, result: '通過', reason: '', steps: allSteps };
  }
  if (checkStates.every((c) => c.status === 'missing' || c.status === 'not_run')) {
    return { id, result: '沒有執行', reason: dedupStrings(checkStates.map((c) => c.reason)).join('；'), steps: allSteps };
  }
  return { id, result: '只做到一部分', reason: dedupStrings(checkStates.filter((c) => c.status !== 'passed').map((c) => c.reason)).join('；'), steps: allSteps };
}

/**
 * 每個例子的結果：收成單一規則，判定只有四種（通過、只做到一部分、失敗、沒有執行）。改壞的那幾次不算。
 * 有傳入 manifest（例如 SELF_RENTAL_EXAMPLES）時：
 * - 以清單為底，逐一檢查每個例子列出的必要檢查是否全部通過；
 * - 缺任何一個檢查、中途停掉、畫面失敗改用 API 接續（apiFallback）、用 API 代替或簽署是模擬的（gap / knownGap），都不能判通過；
 * - 步驟上出現清單外的例子或檢查會直接丟出錯誤。
 * 沒傳入 manifest 時（簡短單元測試），對步驟裡標記的 examples 套用同一套四種判定規則。
 * @param {any[]} steps
 * @param {typeof SELF_RENTAL_EXAMPLES | null} [manifest]
 */
export function exampleResults(steps, manifest = null) {
  if (manifest) {
    const knownExamples = new Set(manifest.map((e) => e.id));
    const knownChecks = new Set(manifest.flatMap((e) => e.checks.map((c) => c.id)));
    for (const s of steps) {
      for (const id of s.examples ?? []) {
        if (!knownExamples.has(id)) throw new Error(`步驟「${s.label}」標了清單外的例子：${id}`);
      }
      for (const cid of s.checks ?? []) {
        if (!knownChecks.has(cid)) throw new Error(`步驟「${s.label}」標了清單外的檢查：${cid}`);
      }
    }
    const activeSteps = steps.filter((s) => !s.broken);
    return manifest
      .map((ex) => {
        const states = ex.checks.map((c) => {
          const matched = activeSteps.filter((s) => (s.checks ?? []).includes(c.id));
          return evaluateCheck(matched, c.label);
        });
        return aggregateChecks(ex.id, states);
      })
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }
  const byId = new Map();
  for (const s of steps) {
    if (s.broken) continue;
    for (const id of s.examples ?? []) {
      const list = byId.get(id) ?? [];
      list.push(s);
      byId.set(id, list);
    }
  }
  return [...byId.entries()]
    .map(([id, list]) => aggregateChecks(id, list.map((s) => evaluateCheck([s], s.label))))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

const REQUEST_METHODS = ['fetch', 'get', 'post', 'put', 'patch', 'delete', 'head'];

/**
 * 讓 Playwright 的 APIRequestContext（page.request 與 context.request 是同一個）每次請求都補 headersFor(網址) 回的標頭。
 * 第一層保護的標頭只能給示範站：headersFor 對其他網址回空物件，那些請求原樣送出。page.request 不經 context.route，所以要另外補（#1278）。
 * 網址可以是相對路徑（以 baseURL 解析），也可以是 Request 物件。
 */
export function addOriginHeaders(request, headersFor) {
  for (const method of REQUEST_METHODS) {
    const original = request[method];
    if (typeof original !== 'function') continue;
    request[method] = (target, options = {}) => {
      const url = typeof target === 'string' ? target : String(target?.url?.() ?? '');
      const extra = headersFor(url);
      if (Object.keys(extra).length === 0) return original.call(request, target, options);
      return original.call(request, target, { ...options, headers: { ...(options.headers ?? {}), ...extra } });
    };
  }
}

/**
 * 示範站當下的版本：Cloud Run 服務（gcloud run services describe --format=json）的映像標籤，就是部署的 commit（ci-deploy.yml 的 IMAGE）。
 * 只回 commit 前 9 碼，不回映像路徑（含專案 ID）。新 revision 還沒就緒時，流量仍在舊版本，標成部署中。
 */
export function demoVersionOf(service) {
  const image = String(service?.spec?.template?.spec?.containers?.[0]?.image ?? '');
  const tag = image.includes(':') ? image.slice(image.lastIndexOf(':') + 1) : '';
  if (!/^[0-9a-f]{7,40}$/.test(tag)) return '讀不到';
  const short = tag.slice(0, 9);
  const { latestCreatedRevisionName: created, latestReadyRevisionName: ready } = service?.status ?? {};
  return created && ready && created !== ready ? `部署中（新版本 ${short} 還沒就緒）` : short;
}

/**
 * 步驟紀錄器。
 * shoot：拍一張截圖到指定的相對檔名（由呼叫端綁定頁面與輸出目錄）。
 * secrets：失敗原因寫進紀錄前先遮掉的值。傳入的陣列可以事後再加值（帳號建好之後才知道 email），每次遮罩都讀當下的內容。
 * onTimeout：步驟逾時、失敗截圖拍完之後呼叫。逾時的操作還在原來的頁面上跑，呼叫端在這裡關掉那個頁面，後面的業務才不受干擾。
 * businesses：認得的業務清單，預設是五種業務。屋主自租走查（self-rental.walk.ts）傳自己的清單。
 * version（選填，示範站用）：每一步結束時讀當下的網站版本，記在步驟的 version。讀不到時記「讀不到」，不讓步驟失敗。
 * screenText（選填，示範站用）：步驟失敗時讀畫面上的文字，遮罩後記在步驟的 screenText，摘要列出，看得出卡在哪個畫面。
 * 沒傳這兩項時，步驟紀錄沒有這兩個欄位（本機走查不變）。
 * @param {{ shoot: (file: string) => Promise<void>, secrets?: string[], onUpdate?: (key: string, snapshot: any) => void, stepTimeoutMs?: { screen: number, api: number }, onTimeout?: (key: string, step: any) => Promise<void> | void, businesses?: Array<{ key: string, label: string }>, version?: () => Promise<string>, screenText?: () => Promise<string> }} options
 */
export function createRecorder({ shoot, secrets = [], onUpdate = () => {}, stepTimeoutMs = STEP_TIMEOUT_MS, onTimeout = () => {}, businesses: known = BUSINESSES, version, screenText }) {
  const businesses = [];
  const steps = [];
  // 終端機色碼（ESC[...m）會讓摘要的錯誤訊息變成亂碼，先拿掉
  const scrub = (text) => scrubWalkthroughText(redact(String(text).replace(/\u001b\[[0-9;]*m/g, ''), secrets));
  const clean = (text) => scrub(text).slice(0, 300);
  /** 選填的紀錄欄位：沒有對應的選項時不加欄位。讀取失敗或逾時不影響步驟。 */
  async function extras(step) {
    if (version) {
      let timer;
      step.version = await Promise.race([Promise.resolve().then(version), new Promise((resolve) => (timer = setTimeout(resolve, 20_000, '讀不到')))]).catch(() => '讀不到');
      clearTimeout(timer);
    }
    if (!step.ok && screenText) step.screenText = scrub(await Promise.resolve().then(screenText).catch(() => '（讀不到畫面文字）')).replace(/\s+/g, ' ').trim().slice(0, 600);
    return step;
  }

  async function takeShot(key, n, label) {
    try {
      const file = shotFileName(key, n, label);
      await shoot(file);
      return file;
    } catch {
      return null; // 截圖失敗不讓步驟失敗；紀錄裡 shot 是 null，必備截圖的對照會發現
    }
  }

  async function business(key, fn) {
    const info = known.find((b) => b.key === key);
    if (!info) throw new Error(`未知的業務：${key}`);
    const record = { key, label: info.label, ok: true, stoppedAt: null };
    businesses.push(record);
    let n = 0;
    // 每一步與結束都通知呼叫端存檔：Playwright 測試失敗或逾時後會換行程，記憶體裡的紀錄會消失
    const publish = (finished) => onUpdate(key, { business: { ...record }, steps: steps.filter((x) => x.business === key), finished });
    class Stop extends Error {}
    // keepGoing：這一步失敗時記成失敗（業務停在第一個失敗的步驟），但不中斷，呼叫端得標明「用 API 接續」再往下走，看得到後面的畫面。
    // step 回傳這一步有沒有通過；沒有 keepGoing 的失敗照舊中斷這個業務。
    const b = {
      // examples：這一步證明哪幾個例子（清單的編號）。
      // checks：這一步對應的檢查代號（對照 SELF_RENTAL_EXAMPLES 裡的 checks）。
      // apiFallback：畫面操作失敗後改用 API 接續的補跑步驟，例子對照一律判失敗，不可算通過。
      // broken：改壞模式的那一次，{ what: 哪裡改壞, because: 必須出現在失敗原因裡的樣式 }。永遠不中斷，結果永遠不算通過，也不當成「停在哪一步」。
      // knownGap：畫面還做不到的例子，{ issue: 票號, what: 缺什麼, because: 必須出現在失敗原因裡的樣式 }。檢查照原本的例子跑；
      //   因為指定的原因失敗就記成缺口（不算通過，也不讓整條走查變紅）；原因不對仍是失敗；檢查通過了也記失敗，提醒把缺口標記拿掉。
      async step(label, mode, run, { shot = false, shotId = null, gap = null, timeoutMs = stepTimeoutMs[mode] ?? stepTimeoutMs.api, keepGoing = false, examples = [], checks = [], apiFallback = false, broken = null, knownGap = null } = {}) {
        n += 1;
        const tags = {
          ...(examples.length > 0 ? { examples } : {}),
          ...(checks.length > 0 ? { checks } : {}),
          ...(apiFallback ? { apiFallback: true } : {}),
        };
        const fail = (step, stopped = true) => {
          steps.push(step);
          record.ok = false;
          if (stopped) record.stoppedAt ??= step;
          publish(false);
        };
        const started = Date.now();
        let timer;
        let timedOut = false;
        try {
          const running = Promise.resolve().then(run);
          running.catch(() => {}); // 逾時之後原操作才失敗時，不讓它變成沒人接的例外
          await Promise.race([
            running,
            new Promise((_, reject) => {
              timer = setTimeout(() => {
                timedOut = true;
                reject(new Error(`逾時：這一步超過 ${Math.round(timeoutMs / 1000)} 秒`));
              }, timeoutMs);
            }),
          ]);
          clearTimeout(timer);
        } catch (error) {
          clearTimeout(timer);
          const first = String(error instanceof Error ? error.message : error).split('\n')[0];
          const expected = !timedOut && (broken ?? knownGap)?.because.test(first);
          if (knownGap && expected) {
            const file = await takeShot(key, n, `${label}-缺口`);
            steps.push(await extras({ business: key, n, label, mode, ok: true, detail: clean(first), knownGap: clean(`${knownGap.what}（${knownGap.issue}）`), shot: file, shotExpected: true, shotId: null, gap, ms: Date.now() - started, ...tags }));
            publish(false);
            return true;
          }
          if (broken) {
            fail(await extras({ business: key, n, label, mode, ok: false, detail: clean(first), broken: { what: clean(broken.what), result: expected ? 'caught' : 'wrong' }, shot: await takeShot(key, n, `${label}-改壞`), shotExpected: false, shotId: null, gap, ms: Date.now() - started, ...tags }), false);
            if (timedOut) await Promise.resolve().then(() => onTimeout(key, steps.at(-1))).catch(() => {});
            return false;
          }
          const failShot = await takeShot(key, n, `${label}-失敗`);
          const step = await extras({ business: key, n, label, mode, ok: false, detail: clean(first), shot: failShot, shotExpected: true, shotId: null, gap, ms: Date.now() - started, ...tags });
          // 不是產品的問題而沒有走完（例如點點簽沙盒額度用完）：錯誤帶 blocked 說明，摘要照它寫，不寫成產品失敗
          if (typeof error?.blocked === 'string') step.blocked = clean(error.blocked);
          fail(step);
          if (timedOut) {
            try {
              await onTimeout(key, step);
            } catch {
              // 收拾失敗不改變這一步的結果
            }
          }
          if (keepGoing) return false;
          throw new Stop(step.detail);
        }
        if (broken) {
          fail(await extras({ business: key, n, label, mode, ok: false, detail: '改壞之後檢查仍然通過，抓不到錯', broken: { what: clean(broken.what), result: 'missed' }, shot: await takeShot(key, n, `${label}-改壞`), shotExpected: false, shotId: null, gap, ms: Date.now() - started, ...tags }), false);
          return false;
        }
        if (knownGap) {
          fail(await extras({ business: key, n, label, mode, ok: false, detail: `缺口已經補上（${knownGap.issue}）：請把這一步改成一般的檢查`, shot: await takeShot(key, n, label), shotExpected: true, shotId: null, gap, ms: Date.now() - started, ...tags }));
          return false;
        }
        const file = shot ? await takeShot(key, n, label) : null;
        steps.push(await extras({ business: key, n, label, mode, ok: true, detail: '', shot: file, shotExpected: shot, shotId, gap, ms: Date.now() - started, ...tags }));
        publish(false);
        return true;
      },
      /** 這次沒有執行的步驟：記下原因，不算失敗，不要求截圖。 */
      skip(label, reason, { examples = [], checks = [] } = {}) {
        n += 1;
        steps.push({
          business: key,
          n,
          label,
          mode: 'screen',
          ok: true,
          skipped: true,
          detail: clean(reason),
          shot: null,
          shotExpected: false,
          shotId: null,
          gap: null,
          ms: 0,
          ...(examples.length > 0 ? { examples } : {}),
          ...(checks.length > 0 ? { checks } : {}),
        });
        publish(false);
      },
    };
    try {
      await fn(b);
    } catch (error) {
      if (!(error instanceof Stop)) {
        // 步驟以外的例外（程式錯誤）也算這個業務失敗，不拖垮其他業務
        const step = { business: key, n: n + 1, label: '（步驟之外）', mode: 'api', ok: false, detail: clean(String(error instanceof Error ? error.message : error).split('\n')[0]), shot: null, shotExpected: false, shotId: null, gap: null, ms: 0 };
        steps.push(step);
        record.ok = false;
        record.stoppedAt ??= step;
      }
    }
    publish(true);
  }

  return { business, steps: () => steps, businesses: () => businesses };
}

/**
 * 缺少的截圖：必備截圖裡沒有「通過而且有截圖」的項目，加上要求截圖（shotExpected）卻沒存到的步驟
 * （截圖失敗，或載入中的骨架等不到消失）。
 */
export function missingShots(steps, requiredShots = REQUIRED_SHOTS, businesses = BUSINESSES) {
  const required = requiredShots.filter((req) => !steps.some((s) => s.ok && s.shot && s.shotId === req.id));
  const unsaved = steps
    .filter((s) => s.shotExpected && !s.shot)
    .map((s) => ({ id: `step:${s.business}:${s.n}`, business: s.business, description: `${businesses.find((b) => b.key === s.business)?.label ?? s.business}第 ${s.n} 步「${s.label}」沒有存到截圖` }));
  return [...required, ...unsaved];
}

/**
 * 從每個業務存下來的紀錄還原成 recorder 的形狀（businesses()、steps()）。沒有紀錄的業務不列（摘要寫未執行）；
 * 紀錄沒有收尾（finished 是 false）代表測試被逾時或行程中止，記成失敗並寫停在哪一步。
 */
export function fromSnapshots(snapshots) {
  const businesses = [];
  const steps = [];
  for (const snap of snapshots) {
    const record = { ...snap.business };
    if (!snap.finished && record.ok) {
      const last = snap.steps.at(-1);
      record.ok = false;
      record.stoppedAt = { business: record.key, n: (last?.n ?? 0) + 1, label: '（測試逾時或行程中止）', mode: 'screen', ok: false, detail: `執行到第 ${(last?.n ?? 0) + 1} 步時測試被中止，沒有收尾`, shot: null, shotExpected: false, gap: null };
    }
    businesses.push(record);
    steps.push(...snap.steps);
  }
  return { businesses: () => businesses, steps: () => steps };
}

/** 讀得到的版本：commit 前幾碼。「讀不到」與「部署中…」不算。 */
const isKnownVersion = (version) => typeof version === 'string' && /^[0-9a-f]{7,40}$/.test(version);

const cell = (text) => String(text).replaceAll('|', '\\|');

/**
 * workflow 的步驟摘要（Markdown）。target 是 local（PR 當下的程式）或 demo（示範站）。skipped 是畫面上沒有而略過的欄位，依業務。
 * title、businesses、requiredShots 預設是五種業務走查的；屋主自租走查傳自己的。
 * @param {any} recorder
 * notes（選填）：「說明」一段的條列，例如示範站走查改動了哪些只限假資料的設定。
 * 步驟有 version（示範站）時，步驟表多一欄示範站版本，並另列版本改變的步驟；步驟有 screenText 時，另列走不通的步驟的畫面原文。
 * @param {{ target: string, commit: string, skipped?: Array<{ business: string, fields: string[] }>, title?: string, businesses?: Array<{ key: string, label: string }>, requiredShots?: typeof REQUIRED_SHOTS, notes?: string[], exampleManifest?: typeof SELF_RENTAL_EXAMPLES | null }} options
 */
export function renderWalkthroughSummary(recorder, { target, commit, skipped = [], title = '五種業務走查', businesses = BUSINESSES, requiredShots = REQUIRED_SHOTS, notes = [], exampleManifest = null }) {
  const done = new Map(recorder.businesses().map((b) => [b.key, b]));
  const lines = [`## ${title}（對象：${target === 'demo' ? '示範站' : 'PR 當下的程式，簽署走 mock'}，commit：${commit || '未知'}）`, '', '| 業務 | 結果 | 說明 |', '|---|---|---|'];
  for (const { key, label } of businesses) {
    const b = done.get(key);
    if (!b) lines.push(`| ${label} | 未執行 | |`);
    else if (b.ok) {
      const mine = recorder.steps().filter((x) => x.business === key);
      const api = mine.filter((x) => x.gap).length;
      const notRunCount = mine.filter((x) => x.skipped).length;
      const gapCount = mine.filter((x) => x.knownGap).length;
      const ran = mine.length - notRunCount - gapCount;
      const reached = notRunCount + gapCount > 0
        ? [`有執行的 ${ran} 步都通過`, ...(gapCount > 0 ? [`${gapCount} 步是畫面還做不到的缺口`] : []), ...(notRunCount > 0 ? [`${notRunCount} 步這次沒有執行`] : [])].join('；')
        : '走到合約生效';
      lines.push(`| ${label} | 通過 | ${reached}${api > 0 ? `（${api} 步用 API 代替）` : ''} |`);
    }
    else if (!b.stoppedAt) lines.push(`| ${label} | 失敗（改壞模式） | 只有改壞的檢查失敗，其他步驟都通過，明細見「先失敗」 |`);
    else if (b.stoppedAt.blocked) lines.push(`| ${label} | 沒有走完 | 停在第 ${b.stoppedAt.n} 步「${cell(b.stoppedAt.label)}」：${cell(b.stoppedAt.blocked)}（${cell(b.stoppedAt.detail)}） |`);
    else lines.push(`| ${label} | 失敗 | 停在第 ${b.stoppedAt.n} 步「${cell(b.stoppedAt.label)}」（${b.stoppedAt.mode}）：${cell(b.stoppedAt.detail)} |`);
  }
  const versioned = recorder.steps().some((s) => 'version' in s);
  lines.push('', '### 步驟', '', `| 業務 | 步驟 | 方式 | 結果 | 截圖 |${versioned ? ' 示範站版本 |' : ''}`, `|---|---|---|---|---|${versioned ? '---|' : ''}`);
  const changes = [];
  let previous = null;
  for (const s of recorder.steps()) {
    const label = businesses.find((b) => b.key === s.business)?.label ?? s.business;
    let version = '';
    if (versioned) {
      // 讀不到與部署中只是當下不確定，不算改變，也不取代上一次讀到的版本
      const known = isKnownVersion(s.version);
      const changed = known && previous !== null && s.version !== previous;
      if (changed) changes.push({ s, from: previous });
      version = ` ${cell(s.version ?? '')}${changed ? '（版本改變）' : ''} |`;
      if (known) previous = s.version;
    }
    const result = s.broken ? `改壞：${BROKEN_RESULT[s.broken.result]}` : s.knownGap ? '缺口' : s.skipped ? '這次沒有執行' : s.blocked ? `沒有走完：${cell(s.blocked.split('，')[0])}` : s.ok ? '通過' : '失敗';
    lines.push(`| ${label} | ${s.n}. ${cell(s.label)} | ${s.mode === 'screen' ? '畫面' : 'API／備資料'} | ${result} | ${s.shot ?? ''} |${version}`);
  }
  if (versioned) {
    const first = recorder.steps().find((s) => isKnownVersion(s.version))?.version ?? '讀不到';
    lines.push('', '### 示範站版本', '', `- 開始時：${cell(first)}`);
    if (changes.length === 0) lines.push('- 途中沒有改變');
    for (const { s, from } of changes) lines.push(`- 第 ${s.n} 步「${cell(s.label)}」：${cell(from)} 變成 ${cell(s.version)}，這一步受影響`);
  }
  const notRun = recorder.steps().filter((s) => s.skipped);
  if (notRun.length > 0) {
    lines.push('', '### 這次沒有執行的步驟', '');
    for (const s of notRun) lines.push(`- ${businesses.find((b) => b.key === s.business)?.label ?? s.business}：${s.n}. ${cell(s.label)}（${cell(s.detail)}）`);
  }
  const examplesByCheck = examplesByCheckOf(exampleManifest);
  const brokenSteps = recorder.steps().filter((s) => s.broken);
  if (brokenSteps.length > 0) {
    const caught = brokenSteps.filter((s) => s.broken.result === 'caught').length;
    lines.push('', '### 先失敗：改壞條件後，同一組檢查有沒有失敗', '', `共 ${brokenSteps.length} 項，${caught} 項如預期失敗。`, '', '| 例子 | 步驟 | 哪裡改壞 | 結果 | 失敗原因 |', '|---|---|---|---|---|');
    for (const s of brokenSteps) lines.push(`| ${stepExamples(s, examplesByCheck).join('、')} | ${s.n} | ${cell(s.broken.what)} | ${BROKEN_RESULT[s.broken.result]} | ${cell(s.detail)} |`);
  }
  const known = recorder.steps().filter((s) => s.knownGap);
  if (known.length > 0) {
    lines.push('', '### 缺口：例子要求、畫面還做不到', '');
    for (const s of known) lines.push(`- ${stepExamples(s, examplesByCheck).join('、')}：${cell(s.knownGap)}。檢查結果：${cell(s.detail)}`);
  }
  const examples = exampleResults(recorder.steps(), exampleManifest);
  if (examples.length > 0) {
    lines.push('', '### 例子對照', '', '| 例子 | 結果 | 原因 | 步驟 |', '|---|---|---|---|');
    for (const e of examples) {
      const stepList = e.steps.map((s) => `${businesses.find((b) => b.key === s.business)?.label ?? s.business} ${s.n}. ${cell(s.label)}`).join('；');
      lines.push(`| ${e.id} | ${e.result} | ${cell(e.reason)} | ${stepList} |`);
    }
  }
  const stuck = recorder.steps().filter((s) => !s.ok && s.screenText);
  if (stuck.length > 0) {
    lines.push('', '### 走不通的步驟：畫面原文', '');
    for (const s of stuck) lines.push(`- ${businesses.find((b) => b.key === s.business)?.label ?? s.business}：${s.n}. ${cell(s.label)}：${cell(s.screenText)}`);
  }
  // 完成的定義（#1278 留言）：填契約欄位、指派執業人員、放簽名框、記錄交付契約全文的日期都要走畫面。
  // 目前用 API 代替的步驟列在這裡，避免把「通過」誤讀成全部走畫面。
  const gaps = recorder.steps().filter((s) => s.gap);
  if (gaps.length > 0) {
    lines.push('', '### 目前用 API 代替、還沒走畫面的步驟', '');
    for (const s of gaps) lines.push(`- ${businesses.find((b) => b.key === s.business)?.label ?? s.business}：${s.n}. ${cell(s.label)}（${cell(s.gap)}）`);
  }
  const onApi = draftPrepOnApi(recorder.steps());
  if (onApi.length > 0) {
    lines.push('', '### 草稿四步沒有走畫面', '');
    for (const s of onApi) lines.push(`- ${businesses.find((b) => b.key === s.business)?.label ?? s.business}：${s.n}. ${cell(s.label)}`);
  }
  const skippedLines = skipped.filter((x) => x.fields.length > 0);
  if (skippedLines.length > 0) {
    lines.push('', '### 畫面上沒有的欄位（略過）', '');
    for (const x of skippedLines) lines.push(`- ${businesses.find((b) => b.key === x.business)?.label ?? x.business}：${x.fields.map(cell).join('、')}`);
  }
  const missing = missingShots(recorder.steps(), requiredShots, businesses);
  if (missing.length > 0) lines.push('', '### 缺少的截圖', '', ...missing.map((m) => `- ${m.description}（${m.id}）`));
  if (notes.length > 0) lines.push('', '### 說明', '', ...notes.map((n) => `- ${cell(n)}`));
  return `${lines.join('\n')}\n`;
}
