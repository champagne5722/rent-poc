import assert from 'node:assert/strict';
import { test } from 'node:test';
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
      throw new Error('寄給 lin.zhiming@example.com 的驗證碼 123456，租金 600000，日期 2026-12-22，台北市大安區和平東路二段 106 號 3 樓，<td>654321</td>，OTP: 111222');
    });
  });
  const detail = rec.steps()[0].detail;
  assert.doesNotMatch(detail, /lin\.zhiming|example\.com|123456|654321|111222/);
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
