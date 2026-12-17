// e2e/helpers/wait-for-button.ts 的單元測試（#834）。用假的頁面，不啟動瀏覽器。
import assert from 'node:assert/strict';
import test from 'node:test';
import { waitForButtonOrReload } from '../../e2e/helpers/wait-for-button.ts';

const timeoutError = () => Object.assign(new Error('Timeout 30000ms exceeded'), { name: 'TimeoutError' });

/** outcomes 是每次等待的結果：null 代表等到了，其他是丟出的錯誤。 */
function fakePage(outcomes) {
  const waits = [];
  return {
    waits,
    page: {
      getByRole: (role, { name }) => ({
        waitFor: async ({ timeout }) => {
          waits.push({ role, name, timeout });
          const error = outcomes[waits.length - 1];
          if (error) throw error;
        },
      }),
    },
  };
}

async function run(outcomes) {
  const { page, waits } = fakePage(outcomes);
  let reloads = 0;
  const error = await waitForButtonOrReload(page, { pageName: '前台搜尋', button: 'NT$ 18,000', reload: async () => { reloads += 1; } }).then(() => null, (e) => e);
  return { waits, reloads, error };
}

test('第一次就等到：不重新載入，等待上限是 30 秒', async () => {
  const r = await run([null]);
  assert.equal(r.error, null);
  assert.equal(r.reloads, 0);
  assert.deepEqual(r.waits, [{ role: 'button', name: 'NT$ 18,000', timeout: 30_000 }]);
});

test('第一次逾時：重新載入一次，第二次等到就通過', async () => {
  const r = await run([timeoutError(), null]);
  assert.equal(r.error, null);
  assert.equal(r.reloads, 1);
  assert.equal(r.waits.length, 2);
});

test('兩次都逾時：失敗，訊息寫明哪一頁與等什麼', async () => {
  const r = await run([timeoutError(), timeoutError()]);
  assert.equal(r.reloads, 1);
  assert.equal(r.waits.length, 2);
  assert.match(r.error.message, /前台搜尋/);
  assert.match(r.error.message, /NT\$ 18,000/);
});

test('不是逾時的錯誤直接丟出，不重新載入', async () => {
  const strict = new Error('strict mode violation');
  const r = await run([strict]);
  assert.equal(r.error, strict);
  assert.equal(r.reloads, 0);
});
