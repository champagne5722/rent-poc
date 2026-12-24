// 整體測試（#687）：對照表登記的每一道檢查，都有一個以上會被擋下的案例。
// 案例是測試檔裡的一個 test。這裡登記每道檢查的案例在哪個檔、名稱含哪一段字。
// 改壞一道檢查，它的案例就失敗。新增一道檢查卻沒有登記案例，整體測試就失敗。
// 這個檔只讀測試檔的名稱，不執行測試。測試由 CI 的 skill-flow-tests 工作用 npm run test:scripts 全部執行。

/**
 * 每道檢查會被擋下的案例。
 * file：測試檔，相對於 scripts/hooks/skill-flow。
 * name：案例名稱含的一段字，名稱的完整字串必須有「擋」。
 * 新增檢查時，在這裡加一列，案例取自真實發生的那一次，沒有時用最接近的假操作。
 */
export const BLOCK_CASES = {
  'S1-02': [{ file: 'diagram-source-667.test.mjs', name: '#667 假操作：交一張來源檔在三個位置以外的圖' }],
  'S1-03': [{ file: 'final-comment-665.test.mjs', name: 'S1-03 取自 2026-12-05：主控載入 grilling 後 6 秒重送定案留言' }],
  'S1-04': [{ file: 'final-comment-665.test.mjs', name: 'S1-04（假操作：沒改文件也沒寫理由）' }],
  'S1-05': [{ file: 'final-comment-665.test.mjs', name: 'S1-05（假操作：產品地圖底下的票，只載入 grilling）' }],
  'R-01': [{ file: 'matt-read-670.test.mjs', name: '#608 第二輪：留言引用 ask-matt/SKILL.md，只讀了片段' }],
  'R-02': [{ file: 'basis-671.test.mjs', name: '#608 回顧第 2 項：以「提案」開頭、含 Q1 到 Q4、沒有「依據」段的留言' }],
  'S1-08': [{ file: 'atlas-checks-666.test.mjs', name: 'S1-08：假操作，定案留言沒有圖的答案那一行' }],
  'S1-09': [
    { file: 'atlas-checks-666.test.mjs', name: 'S1-09：取自關 #605 時' },
    { file: 'review-fixes-658-spec.test.mjs', name: '第 9 條：這個對話送過定案留言的票答「畫，放圖冊」，圖冊目錄沒有那張票，發佈頁面被擋下' },
  ],
  'S1-10': [{ file: 'atlas-checks-666.test.mjs', name: 'S1-10：取自 #622，定案圖被主控自己放進圖冊' }],
  'S1-06': [{ file: 'stop-checks-668.test.mjs', name: '關 #605 時：答「畫，放圖冊」的票，圖不在圖冊的目錄，主控結束回合' }],
  'R-03': [{ file: 'chat-command-672.test.mjs', name: '擋下：#608 關票後的回覆把 /retro 放在 bash 區塊' }],
  'R-05': [{ file: 'ticket-text-674.test.mjs', name: '#622 第二輪：回覆的提問有一句理由沒有寫到票上' }],
  'R-04': [{ file: 'diagram-draft-673.test.mjs', name: '#609 第一輪：派工單含 diagram-design 與票號' }],
  'S1-07': [{ file: 'answer-675.test.mjs', name: '假操作（無真實案例）：使用者回答 Q1 後，主控結束回合' }],
  'S2-01': [{ file: 'progress-677.test.mjs', name: 'S2-01（#677 驗收）：主控關票後，進度表的摘要值沒有更新' }],
  'S2-02': [{ file: 'atlas-fresh-678.test.mjs', name: 'S2-02：假操作，依據的票有新的定案留言，圖沒有換也沒有更新紀錄' }],
  'S2-03': [{ file: 'demo-679.test.mjs', name: 'S2-03（#679 驗收）：進度表有功能是 Done，它的合併提交不在 demo 分支' }],
  'S2-04': [{ file: 'push-dev-680.test.mjs', name: 'S2-04 驗收條件 3：git push origin dev 擋下' }],
  'S2-05': [
    { file: 'basis-line-681.test.mjs', name: '#681 本文格式：沒有「依據的決定：」那一行的票被擋下' },
    { file: 'spec-edit-681.test.mjs', name: '#658 改本文：規格改了本文、回合結束時沒有留言，擋下' },
    { file: 'atlas-update-681.test.mjs', name: '圖冊更新紀錄：新增的一筆沒有票號或 ADR，被擋下' },
  ],
  'S2-06': [{ file: 'adr-spread-682.test.mjs', name: '驗收條件 5（假操作，無真實案例）：改到 ADR、PR 本文沒有擴散清單的合併，擋下' }],
  'S2-10': [{ file: 'review-gate-1364.test.mjs', name: 'S2-10 取自 #1364 的 12 張 PR：沒有審查紀錄，合併被擋下' }],
  'S2-11': [
    { file: 'shadcn-guard-1365.test.mjs', name: '驗收 1：init、apply、add 帶 --overwrite（含短寫）或 --all（含短寫）被擋下，訊息寫得出原因與該用的做法' },
    { file: 'shadcn-guard-1365.test.mjs', name: '閘門：npx shadcn@latest init 擋下，結束碼 2，stderr 有訊息與判斷紀錄' },
  ],
  'S2-07': [
    { file: 'decision-audit-685.test.mjs', name: '#658 第一則留言的做法：主控刪掉報告的一條再送出' },
    { file: 'decision-audit-685.test.mjs', name: '處理結果少一列：擋下' },
    { file: 'decision-audit-685.test.mjs', name: '產出在查核之後改過：報告過期' },
  ],
  'S2-09': [{ file: 'error-log-686.test.mjs', name: '假操作（最接近 #622 回顧留言 7441274508）：送出回顧留言後結束回合' }],
};

/**
 * 設計上不擋下的檢查，可以沒有案例。狀態必須是 log-only，改成 block 就必須補案例。
 * S1-01 每次工具呼叫都放行並留一筆紀錄，沒有擋下的條件（#664）。
 */
export const LOG_ONLY_BY_DESIGN = {
  'S1-01': 'S1-01 每次工具呼叫都放行並留一筆紀錄，沒有擋下的條件（#664）',
};

/**
 * CI 只記錄的工作（#1110）。工作先只記錄，結束碼一律是 0，所以不是對照表的檢查，也不在 BLOCK_CASES。
 * 每個工作登記一個以上判定不合格的案例：測試檔與名稱的一段字，完整名稱必須有「不合格」。
 * ci-flow-check-1110.test.mjs 驗證登記的案例在測試檔找得到。工作改成擋下時，改登記到 BLOCK_CASES。
 * skill-flow-commit-records 已依 #1110 留言 7886755363改成擋下，移到 CI_BLOCK_JOBS。
 */

export const CI_LOG_ONLY_JOBS = {
  'skill-flow-spec-audit': [{ file: 'ci-flow-check-1110.test.mjs', name: '追到地圖：不合格' }],
};

/**
 * CI 擋下的工作（#1110）。工作不是對照表的檢查，所以不放 BLOCK_CASES（那裡的編號必須在對照表）。
 * 每個工作登記一個以上會被擋下的案例：完整名稱必須有「擋」。ci-flow-check-1110.test.mjs 驗證登記的案例在測試檔找得到。
 */
export const CI_BLOCK_JOBS = {
  'skill-flow-commit-records': [{ file: 'ci-flow-check-1110.test.mjs', name: '流程紀錄：沒有 trailer 的 commit 判定不合格並擋下' }],
};

const NAME_AT_LINE_START = /^\s*test\((['"`])((?:\\.|(?!\1)[^\\])*)\1/;

/** 取出測試檔裡每個 test 的名稱。註解裡的 test 不算。 */
export const testNamesOf = (source) => {
  const names = [];
  for (const line of String(source).split('\n')) {
    const m = NAME_AT_LINE_START.exec(line);
    if (m) names.push(m[2]);
  }
  return names;
};

/**
 * 找出沒有案例的檢查。回傳 [{ id, message }]，空陣列代表每一道檢查都有案例。
 * map：對照表。cases：案例登記表。readTestFile：讀測試檔全文的函式，讀不到就丟錯。
 */
export const findUncoveredChecks = (map, { cases = BLOCK_CASES, readTestFile, logOnlyByDesign = LOG_ONLY_BY_DESIGN }) => {
  const problems = [];
  const checks = map?.checks ?? {};
  const fix = '到 scripts/hooks/skill-flow/block-cases.mjs 的 BLOCK_CASES 登記一個會被擋下的案例';
  const namesCache = new Map();
  const namesIn = (file) => {
    if (!namesCache.has(file)) namesCache.set(file, testNamesOf(readTestFile(file)));
    return namesCache.get(file);
  };

  for (const [id, entry] of Object.entries(checks)) {
    const registered = cases[id] ?? [];
    if (registered.length === 0) {
      if (logOnlyByDesign[id] && entry?.status !== 'block') continue;
      problems.push({ id, message: `對照表的檢查 ${id} 沒有會被擋下的案例。${fix}，再補寫那個測試。` });
      continue;
    }
    for (const { file, name } of registered) {
      let names;
      try {
        names = namesIn(file);
      } catch {
        problems.push({ id, message: `檢查 ${id} 登記的測試檔 ${file} 讀不到。改成正確的檔名。` });
        continue;
      }
      const hits = names.filter((n) => n.includes(name));
      if (hits.length === 0) problems.push({ id, message: `檢查 ${id} 登記的案例在 ${file} 找不到：「${name}」。改成現有測試名稱的一段字。` });
      else if (!hits.some((n) => n.includes('擋'))) problems.push({ id, message: `檢查 ${id} 登記的案例「${name}」不是會被擋下的案例（測試名稱沒有「擋」）。改登記會被擋下的案例。` });
    }
  }

  for (const id of Object.keys(cases)) {
    if (!(id in checks)) problems.push({ id, message: `登記表有 ${id}，但對照表沒有這道檢查。從 BLOCK_CASES 刪掉這一列。` });
  }
  return problems;
};
