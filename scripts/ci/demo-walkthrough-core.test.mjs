import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as core from './demo-walkthrough-core.mjs';
import { BUSINESSES, DRAFT_PREPARATION, REQUIRED_SHOTS, createRecorder, draftPrepOnApi, fromSnapshots, missingShots, renderWalkthroughSummary, shotFileName } from './demo-walkthrough-core.mjs';

const shooter = () => {
  const taken = [];
  return { taken, shoot: async (file) => void taken.push(file) };
};

test('五種業務固定：租賃、委託管理、包租、轉租、委託租賃', () => {
  assert.deepEqual(BUSINESSES.map((b) => b.label), ['租賃', '委託管理', '包租', '轉租', '委託租賃']);
});

test('shotFileName：業務代號加兩位序號加去掉符號的步驟名稱，不含路徑分隔字元', () => {
  assert.equal(shotFileName('lease', 3, '資產詳情：發起流動 / 選單'), 'lease/03-資產詳情-發起流動-選單.png');
  assert.doesNotMatch(shotFileName('lease', 1, '../../etc'), /\.\./);
});

test('一個業務的步驟失敗：停在那一步，之後的步驟不執行，其他業務照走', async () => {
  const { shoot, taken } = shooter();
  const rec = createRecorder({ shoot });
  const ran = [];
  await rec.business('lease', async (b) => {
    await b.step('開資產列表', 'screen', async () => void ran.push('a'), { shot: true });
    await b.step('新增案件', 'screen', async () => { throw new Error('找不到「新增租賃案件」'); });
    await b.step('送簽', 'screen', async () => void ran.push('c'));
  });
  await rec.business('management', async (b) => {
    await b.step('開資產詳情', 'screen', async () => void ran.push('m'), { shot: true });
  });
  assert.deepEqual(ran, ['a', 'm']);
  const [lease, mgmt] = rec.businesses();
  assert.equal(lease.ok, false);
  assert.deepEqual({ n: lease.stoppedAt.n, label: lease.stoppedAt.label, mode: lease.stoppedAt.mode }, { n: 2, label: '新增案件', mode: 'screen' });
  assert.match(lease.stoppedAt.detail, /找不到/);
  assert.equal(mgmt.ok, true);
  // 失敗的那一步也留一張截圖，看得出停在哪個畫面
  assert.ok(taken.some((f) => f.startsWith('lease/02-')));
});

test('步驟名稱重複或 shot 缺席不影響序號；走 API 的步驟標明模式', async () => {
  const { shoot } = shooter();
  const rec = createRecorder({ shoot });
  await rec.business('sublease', async (b) => {
    await b.step('備資料', 'api', async () => {});
    await b.step('送簽', 'screen', async () => {}, { shot: true });
  });
  const steps = rec.steps();
  assert.deepEqual(steps.map((s) => [s.n, s.mode, s.shot !== null]), [[1, 'api', false], [2, 'screen', true]]);
});

test('失敗原因寫進紀錄前遮掉簽署連結與祕密值', async () => {
  const rec = createRecorder({ shoot: async () => {}, secrets: ['hunter2'] });
  await rec.business('lease', async (b) => {
    await b.step('簽署', 'api', async () => { throw new Error('連結 https://sign.example.com/x?code=abc 密碼 hunter2'); });
  });
  const detail = rec.steps()[0].detail;
  assert.doesNotMatch(detail, /sign\.example|abc|hunter2/);
});

test('截圖失敗不讓步驟失敗，但記下沒有截圖', async () => {
  const rec = createRecorder({ shoot: async () => { throw new Error('page closed'); } });
  await rec.business('lease', async (b) => {
    await b.step('開頁', 'screen', async () => {}, { shot: true });
  });
  assert.equal(rec.steps()[0].ok, true);
  assert.equal(rec.steps()[0].shot, null);
});

test('missingShots：必備截圖有登記步驟代號而且通過才算有', async () => {
  const { shoot } = shooter();
  const rec = createRecorder({ shoot });
  await rec.business('lease', async (b) => {
    await b.step('資產列表', 'screen', async () => {}, { shot: true, shotId: 'asset-list-flow-menu' });
  });
  const missing = missingShots(rec.steps()).map((m) => m.id);
  assert.ok(!missing.includes('asset-list-flow-menu'));
  assert.ok(missing.includes('sublease-consent-delivery'));
  assert.equal(REQUIRED_SHOTS.length, new Set(REQUIRED_SHOTS.map((s) => s.id)).size);
});

test('摘要：每個業務一列結果，失敗列寫出停在哪一步，附版本與對象', async () => {
  const { shoot } = shooter();
  const rec = createRecorder({ shoot });
  await rec.business('lease', async (b) => { await b.step('開頁', 'screen', async () => {}, { shot: true }); });
  await rec.business('management', async (b) => { await b.step('新增案件', 'screen', async () => { throw new Error('沒有按鈕'); }); });
  const md = renderWalkthroughSummary(rec, { target: 'local', commit: 'abc1234' });
  assert.match(md, /abc1234/);
  assert.match(md, /\| 租賃 \| 通過/);
  assert.match(md, /\| 委託管理 \| 失敗.*第 1 步.*新增案件.*screen/);
  assert.match(md, /委託租賃 \| 未執行/);
});

test('失敗原因拿掉終端機色碼', async () => {
  const rec = createRecorder({ shoot: async () => {} });
  await rec.business('lease', async (b) => {
    await b.step('找列', 'screen', async () => { throw new Error('\u001b[2mexpect(\u001b[22m\u001b[31mlocator\u001b[39m)\u001b[2m.toBeVisible()\u001b[22m'); });
  });
  assert.equal(rec.steps()[0].detail, 'expect(locator).toBeVisible()');
});

test('摘要列出目前用 API 代替、還沒走畫面的步驟', async () => {
  const rec = createRecorder({ shoot: async () => {} });
  await rec.business('lease', async (b) => {
    await b.step('備草稿', 'api', async () => {}, { gap: '契約欄位、執業人員、簽名框、交付日' });
    await b.step('備物件', 'api', async () => {});
  });
  const md = renderWalkthroughSummary(rec, { target: 'local', commit: 'x' });
  assert.match(md, /目前用 API 代替、還沒走畫面的步驟[\s\S]*租賃：1\. 備草稿（契約欄位、執業人員、簽名框、交付日）/);
  assert.doesNotMatch(md, /租賃：2\. 備物件/);
});

test('單步超過上限：記成失敗並停在那一步，其他業務照走', async () => {
  const rec = createRecorder({ shoot: async () => {}, stepTimeoutMs: { screen: 30, api: 30 } });
  await rec.business('lease', async (b) => {
    await b.step('卡住的步驟', 'screen', () => new Promise(() => {}));
    await b.step('不會執行', 'screen', async () => {});
  });
  await rec.business('management', async (b) => { await b.step('正常', 'screen', async () => {}); });
  const [lease, mgmt] = rec.businesses();
  assert.equal(lease.ok, false);
  assert.match(lease.stoppedAt.detail, /逾時/);
  assert.equal(lease.stoppedAt.n, 1);
  assert.equal(mgmt.ok, true);
});

test('每一步與結束都通知存檔；沒收尾的紀錄還原成失敗並寫停在下一步', async () => {
  const saved = new Map();
  const rec = createRecorder({ shoot: async () => {}, onUpdate: (key, snap) => saved.set(key, structuredClone(snap)) });
  await rec.business('lease', async (b) => {
    await b.step('一', 'screen', async () => {});
    await b.step('二', 'screen', async () => {});
  });
  assert.equal(saved.get('lease').finished, true);
  assert.equal(saved.get('lease').steps.length, 2);
  const midway = { ...saved.get('lease'), finished: false };
  const restored = fromSnapshots([midway]);
  assert.equal(restored.businesses()[0].ok, false);
  assert.equal(restored.businesses()[0].stoppedAt.n, 3);
  assert.equal(restored.steps().length, 2);
  const md = renderWalkthroughSummary(restored, { target: 'local', commit: 'x' });
  assert.match(md, /租賃 \| 失敗 \| 停在第 3 步/);
  assert.match(md, /委託管理 \| 未執行/);
});

test('要求截圖卻沒存到的步驟列進缺少的截圖（含骨架等不到消失）', async () => {
  const rec = createRecorder({ shoot: async () => { throw new Error('骨架沒有消失'); } });
  await rec.business('lease', async (b) => { await b.step('進入草稿', 'screen', async () => {}, { shot: true }); });
  assert.ok(missingShots(rec.steps()).some((m) => m.id === 'step:lease:1'));
  assert.match(renderWalkthroughSummary(rec, { target: 'local', commit: 'x' }), /租賃第 1 步「進入草稿」沒有存到截圖/);
});

test('有 API 代替的步驟：結果寫「N 步用 API 代替」，失敗的步驟也留在清單', async () => {
  const rec = createRecorder({ shoot: async () => {} });
  await rec.business('lease', async (b) => {
    await b.step('備草稿', 'api', async () => {}, { gap: '填契約欄位' });
    await b.step('簽署', 'api', async () => {}, { gap: '模擬簽署' });
  });
  await rec.business('management', async (b) => {
    await b.step('備草稿', 'api', async () => { throw new Error('壞了'); }, { gap: '委託範圍' });
  });
  const md = renderWalkthroughSummary(rec, { target: 'local', commit: 'x' });
  assert.match(md, /租賃 \| 通過 \| 走到合約生效（2 步用 API 代替）/);
  assert.match(md, /委託管理：1\. 備草稿（委託範圍）/);
});

test('草稿的四步固定：填契約欄位、指派執業人員、放簽名框、記錄交付契約全文的日期', () => {
  assert.deepEqual([...DRAFT_PREPARATION], ['填契約欄位', '指派執業人員', '放簽名框', '記錄交付契約全文的日期']);
});

test('draftPrepOnApi：草稿四步用 API 做的步驟被找出來，走畫面的與別的 API 步驟不算', async () => {
  const rec = createRecorder({ shoot: async () => {} });
  await rec.business('management', async (b) => {
    await b.step('備申請：屋主送出、業者接受', 'api', async () => {});
    await b.step('草稿：填契約欄位', 'screen', async () => {});
    await b.step('草稿：指派執業人員', 'api', async () => {});
    await b.step('草稿：放簽名框與記錄交付契約全文的日期', 'api', async () => {});
  });
  assert.deepEqual(draftPrepOnApi(rec.steps()).map((s) => s.label), ['草稿：指派執業人員', '草稿：放簽名框與記錄交付契約全文的日期']);
});

test('摘要：草稿四步仍用 API 時列在專屬的區段；全部走畫面時沒有這一段', async () => {
  const bad = createRecorder({ shoot: async () => {} });
  await bad.business('lease', async (b) => { await b.step('草稿：填契約欄位', 'api', async () => {}, { gap: '舊做法' }); });
  assert.match(renderWalkthroughSummary(bad, { target: 'local', commit: 'x' }), /草稿四步沒有走畫面[\s\S]*租賃：1\. 草稿：填契約欄位/);
  const good = createRecorder({ shoot: async () => {} });
  await good.business('lease', async (b) => { await b.step('草稿：填契約欄位', 'screen', async () => {}); });
  assert.doesNotMatch(renderWalkthroughSummary(good, { target: 'local', commit: 'x' }), /草稿四步沒有走畫面/);
});

test('必備截圖含指派的三種狀態、兩種離開提醒與交付日被清空', () => {
  const ids = REQUIRED_SHOTS.map((s) => s.id);
  for (const id of ['practitioner-incomplete', 'practitioner-saved', 'practitioner-after-reload', 'leave-notice-list', 'leave-notice-footer', 'review-cleared-after-assign', 'review-old-date-blocked', 'review-cleared-after-edit']) assert.ok(ids.includes(id), id);
  // 名稱要等於實際拍到的事：指派使交付日被清空是在包租驗證，改欄位使交付日被清空是在委託租賃驗證
  const shot = (id) => REQUIRED_SHOTS.find((x) => x.id === id);
  assert.equal(shot('review-cleared-after-assign').business, 'master_lease');
  assert.match(shot('review-cleared-after-assign').description, /指派/);
  assert.equal(shot('review-cleared-after-edit').business, 'master_lease');
  assert.match(shot('review-cleared-after-edit').description, /租期迄日/);
  assert.equal(shot('review-old-date-blocked').business, 'master_lease');
  assert.match(shot('review-old-date-blocked').description, /舊日期被擋下/);
  assert.match(shot('practitioner-incomplete').description, /送簽前還差/);
  assert.equal(REQUIRED_SHOTS.find((s) => s.id === 'leave-notice-list').business, 'master_lease');
  assert.equal(REQUIRED_SHOTS.find((s) => s.id === 'leave-notice-footer').business, 'management');
});

test('失敗原因遮掉 email 與帶標示的六位數驗證碼，不遮日期、金額與地址裡的數字', async () => {
  const rec = createRecorder({ shoot: async () => {} });
  await rec.business('lease', async (b) => {
    await b.step('登入', 'api', async () => {
      throw new Error('寄給 lin.zhiming@example.com 的驗證碼 123456，租金 600000，日期 2026-12-22，台北市大安區和平東路二段 106 號 3 樓，<td>654321</td>，OTP: 111222，驗證碼 87654321');
    });
  });
  const detail = rec.steps()[0].detail;
  assert.doesNotMatch(detail, /lin\.zhiming|example\.com|123456|654321|111222|87654321/);
  for (const keep of ['600000', '2026-12-22', '二段 106 號 3 樓']) assert.ok(detail.includes(keep), keep);
});

test('步驟逾時：通知呼叫端收拾頁面（在失敗截圖之後）；一般失敗與通過不通知；逾時後原操作的失敗不外漏', async () => {
  const order = [];
  const rec = createRecorder({
    shoot: async () => void order.push('shot'),
    stepTimeoutMs: { screen: 30, api: 30 },
    onTimeout: async (key, step) => void order.push(`timeout:${key}:${step.n}`),
  });
  await rec.business('lease', async (b) => {
    await b.step('卡住後才失敗', 'screen', () => new Promise((_, reject) => setTimeout(() => reject(new Error('頁面已關閉')), 80)));
  });
  await rec.business('management', async (b) => {
    await b.step('一般失敗', 'screen', async () => { throw new Error('找不到'); });
  });
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.deepEqual(order, ['shot', 'timeout:lease:1', 'shot']);
});

test('摘要：略過的欄位寫出是哪個業務的；沒有略過就沒有這一段', async () => {
  const rec = createRecorder({ shoot: async () => {} });
  await rec.business('lease', async (b) => { await b.step('草稿：填契約欄位', 'screen', async () => {}); });
  assert.doesNotMatch(renderWalkthroughSummary(rec, { target: 'local', commit: 'x' }), /略過/);
  const md = renderWalkthroughSummary(rec, { target: 'local', commit: 'x', skipped: [{ business: 'management', fields: ['mandatary.phone', 'manager.phone'] }] });
  assert.match(md, /畫面上沒有的欄位（略過）[\s\S]*委託管理：mandatary\.phone、manager\.phone/);
});

// 屋主自租走查（#1278 第一段）：用同一套紀錄器，但業務清單、必備截圖與摘要標題由呼叫端給。
const SELF = [{ key: 'self_rental', label: '屋主自租' }];

test('自訂業務清單：紀錄器接受呼叫端給的業務，不認得的仍擋下', async () => {
  const rec = createRecorder({ shoot: async () => {}, businesses: SELF });
  await rec.business('self_rental', async (b) => {
    await b.step('登錄物件', 'screen', async () => {});
  });
  assert.equal(rec.businesses()[0].label, '屋主自租');
  await assert.rejects(() => rec.business('lease', async () => {}), /未知的業務/);
});

test('keepGoing：這一步失敗記成失敗並停在這一步，但後面的步驟照走；step 回傳這一步通過沒有', async () => {
  const rec = createRecorder({ shoot: async () => {}, businesses: SELF });
  const results = [];
  await rec.business('self_rental', async (b) => {
    results.push(await b.step('審核台判定', 'screen', async () => { throw new Error('找不到「送出判定」'); }, { keepGoing: true }));
    results.push(await b.step('用 API 接續：審核台判定', 'api', async () => {}, { gap: '畫面失敗，用 API 接續' }));
    results.push(await b.step('刊登並發布', 'screen', async () => { throw new Error('沒有「發布」'); }, { keepGoing: true }));
  });
  assert.deepEqual(results, [false, true, false]);
  const [biz] = rec.businesses();
  assert.equal(biz.ok, false);
  // 停在第一個失敗的步驟，不被後面的失敗蓋掉
  assert.deepEqual({ n: biz.stoppedAt.n, label: biz.stoppedAt.label }, { n: 1, label: '審核台判定' });
  assert.deepEqual(rec.steps().map((s) => [s.n, s.ok]), [[1, false], [2, true], [3, false]]);
});

test('自訂摘要：標題、業務清單與必備截圖由呼叫端給，不列五種業務的必備截圖', async () => {
  const rec = createRecorder({ shoot: async () => {}, businesses: SELF });
  await rec.business('self_rental', async (b) => {
    await b.step('登錄物件', 'screen', async () => {}, { shot: true, shotId: 'self-register' });
    await b.step('簽署：模擬簽署完成', 'api', async () => {}, { gap: '模擬簽署' });
  });
  const required = [{ id: 'self-register', business: 'self_rental', description: '登錄物件' }, { id: 'self-active', business: 'self_rental', description: '案件頁生效中' }];
  const md = renderWalkthroughSummary(rec, { target: 'local', commit: 'abc', businesses: SELF, requiredShots: required, title: '屋主自租走查' });
  assert.match(md, /^## 屋主自租走查（對象：PR 當下的程式，簽署走 mock，commit：abc）/);
  assert.match(md, /\| 屋主自租 \| 通過 \|/);
  assert.doesNotMatch(md, /租賃 \| 未執行|資產列表的「發起流動」/);
  assert.match(md, /- 屋主自租：2\. 簽署：模擬簽署完成（模擬簽署）/);
  assert.match(md, /- 案件頁生效中（self-active）/);
  assert.deepEqual(missingShots(rec.steps(), required).map((m) => m.id), ['self-active']);
});

// ---- 示範站那一段（#1278）：標頭、版本、畫面原文、時間上限 ----
import {
  DEMO_OPERATOR_EMAIL,
  DEMO_SIGN_STEP_TIMEOUT_MS,
  DEMO_SIGN_TIMEOUT_MS,
  SELF_RENTAL_BASE_TIMEOUT_MS,
  addOriginHeaders,
  demoVersionOf,
  selfRentalTimeoutMs,
} from './demo-walkthrough-core.mjs';

test('addOriginHeaders：page.request 的每種方法都補標頭，只給 headersFor 回非空的網址；原本的標頭與選項保留', async () => {
  const calls = [];
  const request = {};
  for (const m of ['fetch', 'get', 'post', 'put', 'patch', 'delete', 'head']) request[m] = async (url, options) => void calls.push({ m, url, options });
  const headersFor = (url) => (new URL(url, 'https://demo.example').origin === 'https://demo.example' ? { Authorization: 'Basic x' } : {});
  addOriginHeaders(request, headersFor);
  await request.get('/api/contracts/1', { timeout: 5 });
  await request.post('https://demo.example/api/x', { data: { a: 1 }, headers: { 'x-a': '1' } });
  await request.fetch('https://tiles.openfreemap.org/planet', { method: 'GET' });
  await request.delete('/api/y');
  assert.deepEqual(calls[0], { m: 'get', url: '/api/contracts/1', options: { timeout: 5, headers: { Authorization: 'Basic x' } } });
  assert.deepEqual(calls[1].options, { data: { a: 1 }, headers: { 'x-a': '1', Authorization: 'Basic x' } });
  assert.deepEqual(calls[2].options, { method: 'GET' }, '其他網站不送標頭');
  assert.equal(calls[3].options.headers.Authorization, 'Basic x');
});

test('addOriginHeaders：傳入 Request 物件時用它的網址判斷', async () => {
  const seen = [];
  const request = { fetch: async (req, options) => void seen.push(options) };
  addOriginHeaders(request, (url) => (url.startsWith('https://demo.example') ? { Authorization: 'Basic x' } : {}));
  await request.fetch({ url: () => 'https://demo.example/a' });
  await request.fetch({ url: () => 'https://other.example/a' });
  assert.deepEqual(seen, [{ headers: { Authorization: 'Basic x' } }, {}]);
});

test('demoVersionOf：取映像的 commit 前 9 碼，不含專案與映像路徑；新 revision 還沒就緒時標部署中', () => {
  const service = (image, created, ready) => ({ spec: { template: { spec: { containers: [{ image }] } } }, status: { latestCreatedRevisionName: created, latestReadyRevisionName: ready } });
  const sha = '0123456789abcdef0123456789abcdef01234567';
  assert.equal(demoVersionOf(service(`asia-east1-docker.pkg.dev/my-project-123/rent-poc/app:${sha}`, 'r-2', 'r-2')), '012345678');
  assert.equal(demoVersionOf(service(`asia-east1-docker.pkg.dev/my-project-123/rent-poc/app:${sha}`, 'r-3', 'r-2')), '部署中（新版本 012345678 還沒就緒）');
  assert.equal(demoVersionOf(service('asia-east1-docker.pkg.dev/my-project-123/rent-poc/app:latest', 'r', 'r')), '讀不到');
  assert.equal(demoVersionOf(null), '讀不到');
  assert.doesNotMatch(demoVersionOf(service(`x/my-project-123/app:${sha}`, 'a', 'b')), /my-project/);
});

test('recorder 的 version：每一步結束時記下當時的版本（通過與失敗都記）；讀版本失敗不影響步驟', async () => {
  const { shoot } = shooter();
  const versions = ['aaaaaaaaa', 'aaaaaaaaa', 'bbbbbbbbb'];
  const rec = createRecorder({ shoot, version: async () => versions.shift() ?? (() => { throw new Error('gcloud 失敗'); })() });
  await rec.business('lease', async (b) => {
    await b.step('一', 'screen', async () => {});
    await b.step('二', 'screen', async () => {});
    await b.step('三', 'screen', async () => { throw new Error('壞了'); }, { keepGoing: true });
    await b.step('四', 'screen', async () => {});
  });
  assert.deepEqual(rec.steps().map((s) => s.version), ['aaaaaaaaa', 'aaaaaaaaa', 'bbbbbbbbb', '讀不到']);
  assert.deepEqual(rec.steps().map((s) => s.ok), [true, true, false, true]);
});

test('recorder 沒有 version 時，步驟紀錄沒有 version 欄位（本機走查不變）', async () => {
  const { shoot } = shooter();
  const rec = createRecorder({ shoot });
  await rec.business('lease', async (b) => {
    await b.step('一', 'screen', async () => {});
  });
  assert.equal('version' in rec.steps()[0], false);
});

test('recorder 的 screenText：失敗的步驟記下畫面原文（遮掉 email、連結、驗證碼與密碼）；通過的步驟不記', async () => {
  const { shoot } = shooter();
  const rec = createRecorder({ shoot, secrets: ['pw-123'], screenText: async () => '無法送簽：請先記錄交付日 a@example.com https://sign.example/x?code=abc 驗證碼 123456 pw-123' });
  await rec.business('lease', async (b) => {
    await b.step('一', 'screen', async () => {});
    await b.step('二', 'screen', async () => { throw new Error('壞了'); });
  });
  const [ok, failed] = rec.steps();
  assert.equal('screenText' in ok, false);
  assert.match(failed.screenText, /無法送簽：請先記錄交付日/);
  assert.doesNotMatch(failed.screenText, /example\.com|https:|abc|123456|pw-123/);
});

test('摘要：有版本時步驟表多一欄示範站版本，版本改變的步驟標出來；另列版本改變的步驟', async () => {
  const { shoot } = shooter();
  const versions = ['aaaaaaaaa', 'aaaaaaaaa', 'bbbbbbbbb'];
  const rec = createRecorder({ shoot, version: async () => versions.shift() });
  await rec.business('lease', async (b) => {
    await b.step('一', 'screen', async () => {});
    await b.step('二', 'screen', async () => {});
    await b.step('三', 'screen', async () => {});
  });
  const md = renderWalkthroughSummary(rec, { target: 'demo', commit: 'abc' });
  assert.match(md, /\| 業務 \| 步驟 \| 方式 \| 結果 \| 截圖 \| 示範站版本 \|/);
  assert.match(md, /\| 1\. 一 \|.*\| aaaaaaaaa \|/);
  assert.match(md, /\| 3\. 三 \|.*\| bbbbbbbbb（版本改變） \|/);
  assert.match(md, /### 示範站版本[\s\S]*開始時：aaaaaaaaa[\s\S]*第 3 步「三」：aaaaaaaaa 變成 bbbbbbbbb，這一步受影響/);
});

test('摘要：沒有版本時步驟表照舊五欄（本機走查不變）', async () => {
  const { shoot } = shooter();
  const rec = createRecorder({ shoot });
  await rec.business('lease', async (b) => {
    await b.step('一', 'screen', async () => {});
  });
  const md = renderWalkthroughSummary(rec, { target: 'local', commit: 'abc' });
  assert.match(md, /\| 業務 \| 步驟 \| 方式 \| 結果 \| 截圖 \|\n/);
  assert.doesNotMatch(md, /示範站版本|畫面原文|### 說明/);
});

test('摘要：失敗步驟的畫面原文與說明（notes）各自成段', async () => {
  const { shoot } = shooter();
  const rec = createRecorder({ shoot, screenText: async () => '送簽回應 400 | 請先記錄交付日' });
  await rec.business('lease', async (b) => {
    await b.step('送簽', 'screen', async () => { throw new Error('壞了'); });
  });
  const md = renderWalkthroughSummary(rec, { target: 'demo', commit: 'abc', notes: ['交付日填 4 天前，只限假資料'] });
  assert.match(md, /### 走不通的步驟：畫面原文\n\n- 租賃：1\. 送簽：送簽回應 400 \\\| 請先記錄交付日/);
  assert.match(md, /### 說明\n\n- 交付日填 4 天前，只限假資料/);
});

test('示範站的時間上限：簽署的步驟上限大於簽署等待的上限，而且不超過測試上限；本機的測試上限不變', () => {
  assert.equal(DEMO_SIGN_TIMEOUT_MS, 30 * 60_000);
  assert.ok(DEMO_SIGN_STEP_TIMEOUT_MS > DEMO_SIGN_TIMEOUT_MS, '簽署自己的等待先到期，錯誤訊息才寫得出等了多久');
  assert.ok(DEMO_SIGN_STEP_TIMEOUT_MS <= selfRentalTimeoutMs('demo') - SELF_RENTAL_BASE_TIMEOUT_MS, '其他步驟仍有原本的時間');
  assert.equal(selfRentalTimeoutMs('local'), SELF_RENTAL_BASE_TIMEOUT_MS);
  assert.equal(SELF_RENTAL_BASE_TIMEOUT_MS, 900_000);
});

test('示範站的平台營運者是示範資料的審核部帳號，email 是 example.com', () => {
  assert.equal(DEMO_OPERATOR_EMAIL, 'ops.reviewer@example.com');
});

test('摘要：讀不到版本與部署中不算版本改變，也不取代上一次讀到的版本', async () => {
  const { shoot } = shooter();
  const versions = ['aaaaaaaaa', '讀不到', '部署中（新版本 bbbbbbbbb 還沒就緒）', 'aaaaaaaaa', 'bbbbbbbbb'];
  const rec = createRecorder({ shoot, version: async () => versions.shift() });
  await rec.business('lease', async (b) => {
    for (const label of ['一', '二', '三', '四', '五']) await b.step(label, 'screen', async () => {});
  });
  const md = renderWalkthroughSummary(rec, { target: 'demo', commit: 'abc' });
  assert.match(md, /\| 2\. 二 \|.*\| 讀不到 \|/);
  assert.doesNotMatch(md, /第 2 步|第 3 步|第 4 步/);
  assert.match(md, /第 5 步「五」：aaaaaaaaa 變成 bbbbbbbbb，這一步受影響/);
  assert.match(md, /\| 5\. 五 \|.*\| bbbbbbbbb（版本改變） \|/);
});

// ---- PR 1442 審查的修正 ----
import { CLEANUP_TIMEOUT_MS, DESK_QUEUE_LIMIT, cachedReader, deskMissingMessage, sharedListPage, signLinkOutcome } from './demo-walkthrough-core.mjs';

test('signLinkOutcome：200 而且有連結才簽；任務還沒準備好（400035 task_not_waiting）等一下再按，不失敗；原因不含連結', () => {
  assert.deepEqual(signLinkOutcome(200, { data: { sign_link: 'https://x' } }), { link: 'https://x' });
  const waiting = signLinkOutcome(400, { error: '點點簽任務還沒準備好', error_key: 'task_not_waiting' });
  assert.equal(waiting.link, undefined);
  assert.match(waiting.retry, /400/);
  assert.match(waiting.retry, /task_not_waiting/);
  assert.match(signLinkOutcome(200, { data: {} }).retry, /沒有連結/);
  assert.doesNotMatch(signLinkOutcome(409, { error: 'see https://sign.example/x?code=abc' }).retry, /https|abc/);
  assert.match(signLinkOutcome(500, null).retry, /500/);
});

test('sharedListPage：審核台清單與前台的找租屋清單是共用清單頁；核對畫面、自己的租屋頁與後台其他頁不是', () => {
  const base = 'https://demo.example';
  assert.equal(sharedListPage(`${base}/desk`), 'desk');
  assert.equal(sharedListPage(`${base}/desk?view=resolved`), 'desk');
  assert.equal(sharedListPage(`${base}/rent/search`), 'rent');
  assert.equal(sharedListPage(`${base}/rent/search?q=1`), 'rent');
  assert.equal(sharedListPage(`${base}/rent`), 'rent');
  assert.equal(sharedListPage(`${base}/desk/ownership/01ABC`), null);
  assert.equal(sharedListPage(`${base}/rent/listings/01ABC`), null);
  assert.equal(sharedListPage(`${base}/rent/listings/01ABC/inquiry`), null);
  assert.equal(sharedListPage(`${base}/properties`), null);
  assert.equal(sharedListPage('not a url'), null);
});

test('cachedReader：60 秒內重用上一次的結果，讀失敗的「讀不到」也重用 60 秒（gcloud 一直逾時時不每一步多等）；過期才重讀', async () => {
  let t = 0;
  let calls = 0;
  const values = ['aaaaaaaaa', new Error('x'), 'bbbbbbbbb'];
  const read = cachedReader(async () => {
    calls += 1;
    const v = values.shift();
    if (v instanceof Error) throw v;
    return v;
  }, { maxAgeMs: 60_000, now: () => t });
  assert.equal(await read(), 'aaaaaaaaa');
  t = 59_000;
  assert.equal(await read(), 'aaaaaaaaa');
  assert.equal(calls, 1);
  t = 61_000;
  assert.equal(await read(), '讀不到');
  t = 100_000;
  assert.equal(await read(), '讀不到', '讀失敗也重用，不重讀');
  assert.equal(calls, 2);
  t = 122_000;
  assert.equal(await read(), 'bbbbbbbbb');
  assert.equal(calls, 3);
});

test('deskMissingMessage：找不到自己那一筆時寫明清單筆數，到上限時寫可能是超過上限', () => {
  assert.equal(DESK_QUEUE_LIMIT, 200);
  assert.match(deskMissingMessage('測試屋主', 200), /200 筆.*上限 200 筆.*舊的在前.*可能是清單超過上限/);
  const fewer = deskMissingMessage('測試屋主', 12);
  assert.match(fewer, /12 筆/);
  assert.doesNotMatch(fewer, /超過上限/);
});

test('結束前的收拾有自己的上限：2 分鐘', () => {
  assert.equal(CLEANUP_TIMEOUT_MS, 120_000);
});

// ---- PR 1442 第二輪：分段執行、沙盒額度用完 ----
import { SANDBOX_QUOTA_NOTE, sandboxQuotaExhausted, walkScope } from './demo-walkthrough-core.mjs';

test('walkScope：兩個選項對到走到送簽前與九步全走；沒有設定時九步全走（本機）；其他值明確失敗', () => {
  assert.equal(walkScope('走到送簽前（第 1 到 6 步，不用點點簽額度）'), 'before-send');
  assert.equal(walkScope('九步全走（用 1 份點點簽額度）'), 'all');
  assert.equal(walkScope(undefined), 'all');
  assert.equal(walkScope(''), 'all');
  assert.throws(() => walkScope('全部'), /WALK_UNTIL/);
});

test('sandboxQuotaExhausted：送簽回 429 task_quota_exceeded（新版），或 502 加 over_task_usage、403032（舊版）才算額度用完；其他失敗不算', () => {
  const body = '{"error":"點點簽 API /v1/sign_tasks 失敗（403）：{\\"error_code\\":403032,\\"error_message\\":\\"over task usage\\",\\"error_key\\":\\"over_task_usage\\"}"}';
  assert.equal(sandboxQuotaExhausted(502, body), true);
  assert.equal(sandboxQuotaExhausted(502, '{"error":"點點簽 API 失敗（403）：error_code 403032"}'), true);
  // 新版網站（#1445）：額度用完回 429，code 是 task_quota_exceeded，訊息不含 over_task_usage
  const fresh = '{"error":"點點簽測試環境每 24 小時最多送出 20 份，目前已用完，最早可在 2026/12/25 04:18（台北時間）之後再送簽","code":"task_quota_exceeded"}';
  assert.equal(sandboxQuotaExhausted(429, fresh), true);
  assert.equal(sandboxQuotaExhausted(429, '{"error":"太多請求"}'), false);
  assert.equal(sandboxQuotaExhausted(429, 'not json'), false);
  assert.equal(sandboxQuotaExhausted(500, fresh), false);
  assert.equal(sandboxQuotaExhausted(502, '{"error":"點點簽 API /v1/sign_tasks 失敗（500）"}'), false);
  assert.equal(sandboxQuotaExhausted(400, '{"error":"請先記錄交付日"}'), false);
  assert.equal(sandboxQuotaExhausted(200, 'over_task_usage'), false);
  assert.match(SANDBOX_QUOTA_NOTE, /點點簽沙盒額度用完，不是產品的問題/);
  assert.match(SANDBOX_QUOTA_NOTE, /往回算 24 小時 20 份/);
  assert.match(SANDBOX_QUOTA_NOTE, /請等額度恢復後再跑/);
});

test('recorder 的 skip：沒有執行的步驟記成「這次沒有執行」並寫原因，不算失敗，不要求截圖', async () => {
  const { shoot, taken } = shooter();
  const rec = createRecorder({ shoot, businesses: [{ key: 'self_rental', label: '屋主自租' }] });
  await rec.business('self_rental', async (b) => {
    await b.step('6. 草稿', 'screen', async () => {}, { shot: true, shotId: 'draft' });
    b.skip('7. 送簽', '這次選走到送簽前');
    b.skip('8. 簽署', '這次選走到送簽前');
  });
  const steps = rec.steps();
  assert.deepEqual(steps.map((s) => [s.n, s.skipped ?? false]), [[1, false], [2, true], [3, true]]);
  assert.equal(rec.businesses()[0].ok, true);
  assert.equal(taken.length, 1);
  assert.deepEqual(missingShots(steps, [{ id: 'draft', business: 'self_rental', description: '草稿' }], [{ key: 'self_rental', label: '屋主自租' }]), []);
  const md = renderWalkthroughSummary(rec, { target: 'demo', commit: 'x', title: 't', businesses: [{ key: 'self_rental', label: '屋主自租' }], requiredShots: [] });
  assert.match(md, /\| 屋主自租 \| 通過 \| 有執行的 1 步都通過；2 步這次沒有執行 \|/);
  assert.match(md, /\| 2\. 7\. 送簽 \| 畫面 \| 這次沒有執行 \|/);
  assert.match(md, /### 這次沒有執行的步驟\n\n- 屋主自租：2\. 7\. 送簽（這次選走到送簽前）/);
});

test('步驟丟出帶 blocked 的錯誤：記成沒有走完，摘要寫原因（例如沙盒額度用完），不寫成產品失敗', async () => {
  const { shoot } = shooter();
  const rec = createRecorder({ shoot, businesses: [{ key: 'self_rental', label: '屋主自租' }] });
  await rec.business('self_rental', async (b) => {
    await b.step('7. 確認送簽', 'screen', async () => {
      throw Object.assign(new Error('送簽回應 502'), { blocked: SANDBOX_QUOTA_NOTE });
    }, { keepGoing: true });
    b.skip('8. 簽署', '第 7 步送簽沒有成功，這次不再送簽');
  });
  const [step] = rec.steps();
  assert.equal(step.ok, false);
  assert.equal(step.blocked, SANDBOX_QUOTA_NOTE);
  const md = renderWalkthroughSummary(rec, { target: 'demo', commit: 'x', title: 't', businesses: [{ key: 'self_rental', label: '屋主自租' }], requiredShots: [] });
  assert.match(md, /\| 屋主自租 \| 沒有走完 \| 停在第 1 步「7\. 確認送簽」：點點簽沙盒額度用完，不是產品的問題/);
  assert.match(md, /\| 1\. 7\. 確認送簽 \| 畫面 \| 沒有走完：點點簽沙盒額度用完 \|/);
  assert.doesNotMatch(md, /\| 屋主自租 \| 失敗 \|/);
});

test('沒有 skip 也沒有 blocked 時摘要照舊（九步全走與本機的判斷不變）', async () => {
  const { shoot } = shooter();
  const rec = createRecorder({ shoot });
  await rec.business('lease', async (b) => {
    await b.step('一', 'screen', async () => {});
  });
  const md = renderWalkthroughSummary(rec, { target: 'local', commit: 'x' });
  assert.match(md, /\| 租賃 \| 通過 \| 走到合約生效 \|/);
  assert.doesNotMatch(md, /沒有執行|沒有走完/);
});

// ---- #1767：先失敗、後通過，以及畫面還做不到的缺口 ----

const run = async (body) => {
  const { shoot } = shooter();
  const rec = createRecorder({ shoot, businesses: SELF });
  await rec.business('self_rental', body);
  return rec;
};
const summary = (rec) => renderWalkthroughSummary(rec, { target: 'local', commit: 'abc', businesses: SELF, requiredShots: [] });
const boom = (message) => async () => { throw new Error(message); };

test('改壞模式：只接受 1，示範站一律拒絕', async () => {
  const { breakMode } = await import('./demo-walkthrough-core.mjs');
  assert.equal(breakMode(undefined, 'demo'), false);
  assert.equal(breakMode('', 'local'), false);
  assert.equal(breakMode('1', 'local'), true);
  assert.throws(() => breakMode('1', 'demo'), /不得對示範站執行/);
  assert.throws(() => breakMode('yes', 'local'), /只能是 1/);
});

test('改壞的那一次：不管結果如何，整條都不算通過，但不中斷、不當成停在哪一步', async () => {
  const broken = { what: '還沒送出就檢查', because: /清單有這間/ };
  const rec = await run(async (b) => {
    await b.step('如預期', 'screen', boom('清單有這間\n細節'), { broken, examples: ['F01-C01-E01'] });
    await b.step('原因不對', 'screen', boom('找不到頁面'), { broken });
    await b.step('抓不到錯', 'screen', async () => {}, { broken });
    await b.step('正常條件', 'screen', async () => {}, { examples: ['F01-C01-E01'] });
  });
  assert.deepEqual(rec.steps().map((s) => [s.ok, s.broken?.result]), [[false, 'caught'], [false, 'wrong'], [false, 'missed'], [true, undefined]]);
  const [business] = rec.businesses();
  assert.equal(business.ok, false);
  assert.equal(business.stoppedAt ?? null, null);
  const text = summary(rec);
  assert.match(text, /失敗（改壞模式）/);
  assert.match(text, /共 3 項，1 項如預期失敗/);
  assert.match(text, /\| F01-C01-E01 \| 通過 \|/, '改壞的那一次不算進例子的結果');
});

test('改壞模式逾時：不是指定的原因，不算如預期失敗', async () => {
  const { shoot } = shooter();
  const rec = createRecorder({ shoot, businesses: SELF });
  await rec.business('self_rental', async (b) => {
    await b.step('卡住', 'screen', () => new Promise(() => {}), { broken: { what: 'x', because: /./ }, timeoutMs: 20 });
  });
  assert.equal(rec.steps()[0].broken.result, 'wrong');
});

test('缺口：因為指定的原因失敗才算缺口，不讓整條變紅，也不寫成通過（例子對照寫只做到一部分與原因）', async () => {
  const knownGap = { issue: '#1771', what: '沒有樓層別', because: /沒有寫：樓層別/ };
  const rec = await run(async (b) => {
    await b.step('四項', 'screen', boom('租屋頁沒有寫：樓層別'), { knownGap, examples: ['F17-C01-E05'] });
  });
  assert.equal(rec.businesses()[0].ok, true);
  const text = summary(rec);
  assert.match(text, /1 步是畫面還做不到的缺口/);
  assert.match(text, /F17-C01-E05：沒有樓層別（#1771）/);
  assert.match(text, /\| F17-C01-E05 \| 只做到一部分 \| 沒有樓層別（#1771） \|/);
  assert.doesNotMatch(text, /走到合約生效/);
});

test('缺口：原因不對，或檢查已經通過，都算失敗', async () => {
  const knownGap = { issue: '#1771', what: '沒有樓層別', because: /沒有寫：樓層別/ };
  const other = await run((b) => b.step('四項', 'screen', boom('網頁打不開'), { knownGap, keepGoing: true }));
  assert.equal(other.businesses()[0].ok, false);
  const fixed = await run((b) => b.step('四項', 'screen', async () => {}, { knownGap, keepGoing: true }));
  assert.equal(fixed.businesses()[0].ok, false);
  assert.match(fixed.steps()[0].detail, /缺口已經補上（#1771）/);
});

test('例子對照：判定只有四種（通過、只做到一部分、失敗、沒有執行），缺項／缺口／API 代替都不能判通過', async () => {
  const { exampleResults } = await import('./demo-walkthrough-core.mjs');
  const step = (over) => ({ ok: true, label: '步驟', examples: ['A'], ...over });
  const row = (...steps) => exampleResults(steps)[0];
  assert.equal(row(step(), step()).result, '通過');
  assert.equal(row(step({ skipped: true, detail: '未執行原因' })).result, '沒有執行');
  assert.equal(row(step(), step({ skipped: true, detail: '後半沒跑' })).result, '只做到一部分');
  assert.match(row(step(), step({ skipped: true, detail: '後半沒跑' })).reason, /後半沒跑/);
  assert.equal(row(step({ skipped: true }), step({ knownGap: '少欄位（#1）' })).result, '只做到一部分');
  assert.equal(row(step({ gap: '用 API 代替' }), step()).result, '只做到一部分');
  assert.equal(row(step({ knownGap: 'x' }), step({ ok: false, detail: '壞了' }), step()).result, '失敗');
  assert.equal(row(step({ apiFallback: true, gap: '畫面失敗改用 API 接續' }), step()).result, '失敗');
  assert.deepEqual(exampleResults([step({ examples: undefined }), step({ ok: false, broken: {} })]), []);
});

test('遮蔽：網址裡編碼過的 email 也要遮掉', async () => {
  const { scrubWalkthroughText } = await import('./demo-walkthrough-core.mjs');
  assert.equal(scrubWalkthroughText('連結帶 signer=walk.tenant%40example.com 與 a@example.com'), '連結帶 signer=*** 與 ***');
});

// ---- PR 1779 盲審必改 1–3：單一判定規則（審查報告情境 A、B、C） ----

const TWO_WALKTHROUGHS = [
  { key: 'self_rental', label: '屋主自租' },
  { key: 'self_rental_rules', label: '規則與紙本簽' },
];

test('審查情境 A（必改 2）：畫面操作失敗後用 API 接續、下游驗證照過，例子必須判失敗而非通過', async () => {
  const { shoot } = shooter();
  const rec = createRecorder({ shoot, businesses: TWO_WALKTHROUGHS });
  await rec.business('self_rental', async (b) => {
    await b.step('3. 確認發布：刊登中', 'screen', boom('找不到發布按鈕'), { keepGoing: true, checks: ['main-publish-listing'] });
    await b.step('用 API 接續：建立並發布刊登', 'api', async () => {}, {
      gap: '「3. 確認發布：刊登中」在畫面上走不通，用 API 接續（這一步仍記成失敗）',
      apiFallback: true,
      checks: ['main-publish-listing'],
    });
    await b.step('3. 前台搜得到這間，寫租金與押金，地址只到路段', 'screen', async () => {}, {
      examples: ['F17-C01-E01'],
      checks: ['main-public-listing'],
    });
  });
  const rows = core.exampleResults(rec.steps(), core.SELF_RENTAL_EXAMPLES);
  const row = rows.find((r) => r.id === 'F17-C01-E01');
  assert.equal(row?.result, '失敗');
});

test('審查複審補強（apiFallback 反例）：失敗的畫面步驟本身沒有掛檢查、只有 API 接續步驟掛檢查，例子仍必須判失敗', async () => {
  const { shoot } = shooter();
  const rec = createRecorder({ shoot, businesses: TWO_WALKTHROUGHS });
  await rec.business('self_rental', async (b) => {
    // 模擬 screenGroup 前段畫面失敗：這一步本身不掛 checks 也不掛 examples
    await b.step('3. 按「建立刊登」，填標題、租金、押金，標位置', 'screen', boom('找不到建立刊登'), { keepGoing: true });
    // 只有 API 接續步驟掛了 checks 與 apiFallback: true，且這個接續步驟本身執行成功（ok: true）
    await b.step('用 API 接續：建立並發布刊登', 'api', async () => {}, {
      gap: '「3. 按「建立刊登」，填標題、租金、押金，標位置」在畫面上走不通，用 API 接續（這一步仍記成失敗）',
      apiFallback: true,
      checks: ['main-publish-listing'],
    });
    // 下游前台檢查照過
    await b.step('3. 前台搜得到這間，寫租金與押金，地址只到路段', 'screen', async () => {}, {
      checks: ['main-public-listing'],
    });
  });
  const rows = core.exampleResults(rec.steps(), core.SELF_RENTAL_EXAMPLES);
  const row = rows.find((r) => r.id === 'F17-C01-E01');
  assert.equal(row?.result, '失敗');
  assert.match(row?.reason ?? '', /用 API 接續/);
});

test('審查情境 B（必改 1）：第二條走查中途失敗停止時，只跑一半的例子不得判通過，後面未跑的例子必須列為沒有執行', async () => {
  const { shoot } = shooter();
  const rec = createRecorder({ shoot, businesses: TWO_WALKTHROUGHS });
  await rec.business('self_rental', async (b) => {
    await b.step('2. 按「確認送出判定」：回到審核台', 'screen', async () => {}, { checks: ['main-desk-approve'] });
    await b.step('2. 屋主收到「物件已成立」通知', 'screen', async () => {}, { examples: ['F01-C03-E01'], checks: ['main-established-notice'] });
    await b.step('6. 草稿：最後記錄交付契約全文的日期（4 天前）', 'screen', async () => {}, { examples: ['F05-C02-E01', 'F05-C02-E04'], checks: ['main-review-4days-recorded'] });
    await b.step('6. 草稿：沒有缺項，按「儲存並回到文件頁」', 'screen', async () => {}, { examples: ['F05-C02-E01', 'F05-C02-E04'], checks: ['main-review-4days-sendable'] });
  });
  await rec.business('self_rental_rules', async (b) => {
    await b.step('還沒核對通過的房子不能新增分租單位', 'screen', async () => {}, { examples: ['F01-C04-E02'], checks: ['rules-unit-blocked-unverified'] });
    await b.step('刊登照片：第 11 張傳不上去', 'screen', async () => {}, { examples: ['F17-C01-E04'], checks: ['rules-photo-limit-10'] });
    // 無 keepGoing 的步驟失敗：中止第二條走查，後續步驟不跑
    await b.step('刊登：按「發布」並確認', 'screen', boom('發布失敗'));
    await b.step('刊登照片：前台拿到的檔案沒有拍攝地點、手機型號與原檔名', 'screen', async () => {}, { examples: ['F17-C01-E04'], checks: ['rules-photo-privacy'] });
    await b.step('封存後的房子不能新增分租單位', 'screen', async () => {}, { examples: ['F01-C04-E02'], checks: ['rules-unit-blocked-archived'] });
  });
  const rows = core.exampleResults(rec.steps(), core.SELF_RENTAL_EXAMPLES);
  const byId = (id) => rows.find((r) => r.id === id);
  assert.equal(byId('F01-C04-E02')?.result, '只做到一部分');
  assert.match(byId('F01-C04-E02')?.reason ?? '', /封存後不能新增分租單位/);
  assert.equal(byId('F17-C01-E04')?.result, '只做到一部分');
  assert.match(byId('F17-C01-E04')?.reason ?? '', /前台照片/);
  assert.equal(byId('F01-C03-E01')?.result, '只做到一部分');
  assert.equal(byId('F05-C02-E04')?.result, '只做到一部分');
  assert.equal(byId('F05-C03-E02')?.result, '沒有執行');
});

test('審查情境 C（必改 3）：F05-C03-E01 簽署失敗判失敗、模擬簽署判只做到一部分；F05-C01-E01 登記設備走 API 判只做到一部分', async () => {
  // C1：第 7 步送簽與順序通過，但第 8 步簽署失敗、第 9 步未執行 -> F05-C03-E01 必須判失敗
  const recFail = createRecorder({ shoot: async () => {}, businesses: TWO_WALKTHROUGHS });
  await recFail.business('self_rental', async (b) => {
    await b.step('7. 文件頁按「送簽」：確認視窗', 'screen', async () => {}, { checks: ['main-send-open'] });
    await b.step('7. 按「確認送簽」：送出後的畫面', 'screen', async () => {}, { checks: ['main-send-confirm'] });
    await b.step('7. 送出後等承租人先簽，再輪到屋主', 'screen', async () => {}, { examples: ['F05-C03-E01'], checks: ['main-signing-order'] });
    await b.step('8. 送簽後的文件頁：看得到「取得簽署連結」的入口', 'screen', async () => {}, { checks: ['main-sign-link-entry'] });
    await b.step('8. 簽署：到點點簽沙盒簽完兩位簽署人', 'screen', boom('簽署逾時'), { checks: ['main-sign-complete'] });
    await b.step('9. 案件頁：生效中', 'screen', async () => {}, { checks: ['main-case-active'] });
  });
  const c1 = core.exampleResults(recFail.steps(), core.SELF_RENTAL_EXAMPLES).find((r) => r.id === 'F05-C03-E01');
  assert.equal(c1?.result, '失敗');

  // C2：本機全過但第 8 步是模擬簽署 -> F05-C03-E01 必須判只做到一部分並寫明模擬簽署
  // C3：F05-C01-E01 登記冷氣走 API（#461）-> 必須判只做到一部分並寫明原因
  const recPartial = createRecorder({ shoot: async () => {}, businesses: TWO_WALKTHROUGHS });
  await recPartial.business('self_rental', async (b) => {
    await b.step('7. 文件頁按「送簽」：確認視窗', 'screen', async () => {}, { checks: ['main-send-open'] });
    await b.step('7. 按「確認送簽」：送出後的畫面', 'screen', async () => {}, { checks: ['main-send-confirm'] });
    await b.step('7. 送出後等承租人先簽，再輪到屋主', 'screen', async () => {}, { examples: ['F05-C03-E01'], checks: ['main-signing-order'] });
    await b.step('8. 送簽後的文件頁：看得到「取得簽署連結」的入口', 'screen', async () => {}, { checks: ['main-sign-link-entry'] });
    await b.step('8. 簽署：兩位簽署人模擬簽署完成', 'api', async () => {}, { gap: '模擬簽署（POST /api/mock/advance）', checks: ['main-sign-complete'] });
    await b.step('9. 案件頁：生效中', 'screen', async () => {}, { checks: ['main-case-active'] });
  });
  await recPartial.business('self_rental_rules', async (b) => {
    await b.step('備資料：乙屋登記一台冷氣', 'api', async () => {}, { gap: '登記動產還沒有畫面入口（規格 #461）', checks: ['rules-movable-register'] });
    await b.step('從核對過的乙屋按「發起流動」建立租賃案件，進入草稿', 'screen', async () => {}, { examples: ['F05-C01-E01'], checks: ['rules-create-draft-from-asset'] });
    await b.step('草稿帶入乙屋的地址、預設租金 20000、押金 40000 與設備', 'screen', async () => {}, { examples: ['F05-C01-E01'], checks: ['rules-draft-prefilled'] });
  });
  const rowsPartial = core.exampleResults(recPartial.steps(), core.SELF_RENTAL_EXAMPLES);
  const c2 = rowsPartial.find((r) => r.id === 'F05-C03-E01');
  assert.equal(c2?.result, '只做到一部分');
  assert.match(c2?.reason ?? '', /模擬簽署/);
  const c3 = rowsPartial.find((r) => r.id === 'F05-C01-E01');
  assert.equal(c3?.result, '只做到一部分');
  assert.match(c3?.reason ?? '', /#461/);
});

test('例子清單防呆：沒有人掛上的檢查、清單外的檢查或清單外的例子，都會讓檢查變紅', () => {
  const mini = [{ id: 'F01-C01-E01', item: '登錄', checks: [{ id: 'c1', label: '一' }, { id: 'c2', label: '二' }] }];
  // 沒有人掛上的檢查
  const unattached = core.validateExampleBinding(mini, ['c1']);
  assert.deepEqual(unattached.unattachedChecks, ['c2']);
  // 清單外的檢查與清單外的例子
  const extra = core.validateExampleBinding(mini, ['c1', 'c2', 'c-unknown'], ['F01-C01-E01', 'F99-C99-E99']);
  assert.deepEqual(extra.unknownChecks, ['c-unknown']);
  assert.deepEqual(extra.unknownExamples, ['F99-C99-E99']);
  // 執行期 exampleResults 遇到清單外的例子或檢查也直接丟錯
  assert.throws(() => core.exampleResults([{ ok: true, label: 'x', examples: ['F99-C99-E99'] }], mini), /清單外的例子/);
  assert.throws(() => core.exampleResults([{ ok: true, label: 'x', checks: ['c-unknown'] }], mini), /清單外的檢查/);
});

test('missingCleanupWarnings：兩條走查各自檢查收拾紀錄，少哪一份就印出對應刊登名稱', () => {
  const run = { listingTitle: '測試 主線刊登 A', rulesListingTitle: '測試 規則刊登 B' };
  assert.deepEqual(core.missingCleanupWarnings({ mainCleaned: true, rulesCleaned: true, run }), []);
  const onlyRulesMissing = core.missingCleanupWarnings({ mainCleaned: true, rulesCleaned: false, run });
  assert.equal(onlyRulesMissing.length, 1);
  assert.match(onlyRulesMissing[0], /測試 規則刊登 B/);
  assert.doesNotMatch(onlyRulesMissing[0], /測試 主線刊登 A/);
  const onlyMainMissing = core.missingCleanupWarnings({ mainCleaned: false, rulesCleaned: true, run });
  assert.equal(onlyMainMissing.length, 1);
  assert.match(onlyMainMissing[0], /測試 主線刊登 A/);
  assert.doesNotMatch(onlyMainMissing[0], /測試 規則刊登 B/);
  const bothMissing = core.missingCleanupWarnings({ mainCleaned: false, rulesCleaned: false, run });
  assert.equal(bothMissing.length, 2);
  assert.match(bothMissing[0], /測試 主線刊登 A/);
  assert.match(bothMissing[1], /測試 規則刊登 B/);
  // run.json 還沒寫出來時也不得崩潰，仍輸出人工確認警語
  const noRun = core.missingCleanupWarnings({ mainCleaned: false, rulesCleaned: false, run: {} });
  assert.equal(noRun.length, 2);
  for (const line of noRun) assert.match(line, /請人工確認/);
});

test('cleanupSummaryLines：沒有摘要時直接印出收拾紀錄內容，缺檔照原本警告；有摘要且兩檔都在時不重複印', () => {
  const run = { listingTitle: '測試 主線刊登 A', rulesListingTitle: '測試 規則刊登 B' };
  // 有摘要且兩份收拾都在：summary.md 已有收拾內容，不再重複印
  assert.deepEqual(
    core.cleanupSummaryLines({ hasSummary: true, mainCleanup: '已下架', rulesCleanup: '已下架', run }),
    [],
  );
  // 沒有摘要、兩份收拾都在且第二條寫了請人工確認：直接印出兩份內容
  const noSummaryBoth = core.cleanupSummaryLines({
    hasSummary: false,
    mainCleanup: '刊登不在找租屋頁，不用下架',
    rulesCleanup: '請人工到找租屋頁確認「測試 規則刊登 B」已下架。下架時發生錯誤：500',
    run,
  });
  assert.equal(noSummaryBoth.length, 2);
  assert.match(noSummaryBoth[0], /主線.*刊登不在找租屋頁/);
  assert.match(noSummaryBoth[1], /規則與紙本簽.*請人工到找租屋頁確認「測試 規則刊登 B」已下架/);
  // 沒有摘要、主線有紀錄但第二條缺檔：印出主線內容＋第二條缺檔警語
  const noSummaryMissingRules = core.cleanupSummaryLines({
    hasSummary: false,
    mainCleanup: '主線已下架',
    rulesCleanup: null,
    run,
  });
  assert.equal(noSummaryMissingRules.length, 2);
  assert.match(noSummaryMissingRules[0], /主線已下架/);
  assert.match(noSummaryMissingRules[1], /請人工確認.*測試 規則刊登 B/);
});

test('摘要搭配 exampleManifest：改壞與缺口區段從 checks 反查例子編號，例子對照表含原因欄', async () => {
  const mini = [{ id: 'F17-C01-E05', item: '刊登', checks: [{ id: 'c-specs', label: '四項' }] }];
  const rec = await run(async (b) => {
    await b.step('先失敗：四項', 'screen', boom('沒有寫：樓層別'), { checks: ['c-specs'], broken: { what: '改壞', because: /沒有寫：樓層別/ } });
    await b.step('租屋頁四項', 'screen', boom('租屋頁沒有寫：樓層別'), { checks: ['c-specs'], knownGap: { issue: '#1771', what: '租屋頁沒有樓層別', because: /沒有寫：樓層別/ } });
  });
  const md = renderWalkthroughSummary(rec, { target: 'local', commit: 'abc', businesses: SELF, requiredShots: [], exampleManifest: mini });
  assert.match(md, /\| F17-C01-E05 \| 1 \| 改壞 \| 如預期失敗 \|/);
  assert.match(md, /- F17-C01-E05：租屋頁沒有樓層別（#1771）/);
  assert.match(md, /\| F17-C01-E05 \| 只做到一部分 \| 租屋頁沒有樓層別（#1771） \|/);
});
