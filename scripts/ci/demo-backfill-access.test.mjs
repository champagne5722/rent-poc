// 補示範資料的權限設定腳本（#1252）。gcloud、gh、cloud-sql-proxy 與種子登入閘門（開關種子登入的兩個資料庫函式）的安裝都是替身，不連任何真實環境。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const at = (p) => fileURLToPath(new URL(p, import.meta.url));
const SETUP = at('../demo-backfill/setup-access.mjs');
const PROJECT = 'secret-project-42';
const SA = `rent-poc-backfill@${PROJECT}.iam.gserviceaccount.com`;
const DEPLOYER = `rent-poc-deployer@${PROJECT}.iam.gserviceaccount.com`;
const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

function cloud(changes = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'backfill-access-'));
  dirs.push(dir);
  for (const name of ['gcloud', 'gh']) {
    copyFileSync(at('./fixtures-backfill-access/fake-cloud.mjs'), path.join(dir, `${name}.mjs`));
    writeFileSync(path.join(dir, name), `#!/bin/sh\nexec "${process.execPath}" "${path.join(dir, `${name}.mjs`)}" "$@"\n`);
    chmodSync(path.join(dir, name), 0o755);
  }
  copyFileSync(at('./fixtures-backfill-access/fake-cloud.mjs'), path.join(dir, 'gate.mjs'));
  writeFileSync(path.join(dir, 'cloud-sql-proxy'), `#!/bin/sh\nexec "${process.execPath}" -e 'const i=process.argv.indexOf("--port");require("net").createServer((s)=>s.end()).listen(Number(process.argv[i+1]),"127.0.0.1")' -- "$@"\n`);
  chmodSync(path.join(dir, 'cloud-sql-proxy'), 0o755);
  const stateFile = path.join(dir, 'state.json');
  const log = path.join(dir, 'log');
  writeFileSync(log, '');
  writeFileSync(stateFile, JSON.stringify({
    vars: {}, sqlUsers: [{ name: 'postgres', type: 'BUILT_IN' }], flags: [{ name: 'log_min_duration_statement', value: '500' }],
    secrets: { 'dottedsign-client-id': { value: 'x' }, 'dottedsign-client-secret': { value: 'y' }, 'cloudsql-postgres-password': { value: 'admin-pw-9' } },
    policies: { project: { bindings: [{ role: 'roles/cloudsql.client', members: [`serviceAccount:${DEPLOYER}`] }] } },
    ...changes,
  }));
  const state = () => JSON.parse(readFileSync(stateFile, 'utf8'));
  return {
    state,
    change: (fn) => {
      const s = state();
      fn(s);
      writeFileSync(stateFile, JSON.stringify(s));
    },
    calls: () => readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)),
    run: (...args) => {
      const r = spawnSync(process.execPath, [SETUP, ...args], {
        env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, PROJECT, FAKE_STATE: stateFile, FAKE_LOG: log, GATE_SCRIPT: path.join(dir, 'gate.mjs'), PROXY_PORT: '54453', RETRY_MS: '1' },
        encoding: 'utf8', timeout: 60_000,
      });
      return { status: r.status, text: `${r.stdout}${r.stderr}` };
    },
  };
}
// 設定好的狀態只做一次，給不測設定過程的測試用
let done;
const ready = () => {
  if (!done) {
    const c = cloud();
    assert.equal(c.run('--apply').status, 0);
    done = c.state();
  }
  return cloud(structuredClone(done));
};
const WRITES = /^(create|create-oidc|update-oidc|add-iam-policy-binding|patch|set|add|delete|remove-iam-policy-binding|undelete|disable)$/;
const writes = (c) => c.calls().filter((a) => a.slice(1).some((w) => WRITES.test(w)));

test('不帶參數只列出會做的變更，不寫入', () => {
  const c = cloud();
  const before = c.state();
  const r = c.run();
  assert.equal(r.status, 0, r.text);
  assert.match(r.text, /會做的變更/);
  assert.match(r.text, /service-accounts create/);
  assert.match(r.text, /沒有執行任何變更/);
  assert.deepEqual(writes(c), []);
  assert.deepEqual({ ...c.state(), policies: { project: c.state().policies.project } }, before);
});

test('--apply 做完設定並通過查核；第二次沒有要做的變更', () => {
  const c = cloud();
  const r = c.run('--apply');
  assert.equal(r.status, 0, r.text);
  assert.match(r.text, /查核通過/);
  const s = c.state();
  const roles = (key) => (s.policies[key]?.bindings ?? []).filter((b) => b.members.includes(`serviceAccount:${SA}`)).map((b) => [b.role, b.condition?.expression ?? null]);
  const instance = `resource.name == 'projects/${PROJECT}/instances/rent-poc-demo-pg' && resource.service == 'sqladmin.googleapis.com'`;
  assert.deepEqual(roles('project'), [['roles/cloudsql.client', instance], ['roles/cloudsql.instanceUser', instance]]);
  assert.deepEqual(roles(`bucket:gs://${PROJECT}-files-general`), [['roles/storage.objectViewer', null], ['roles/storage.objectCreator', null]]);
  assert.deepEqual(roles(`bucket:gs://${PROJECT}-files-signed`), [
    ['roles/storage.objectViewer', null],
    ['roles/storage.objectCreator', null],
    ['roles/storage.objectUser', "resource.type == 'storage.googleapis.com/Object' && resource.name.extract('/objects/org/{org}/demo-seed-sent/') != ''"],
  ]);
  for (const name of ['dottedsign-client-id', 'dottedsign-client-secret', 'demo-backfill-project-id']) assert.deepEqual(roles(`secret:${name}`), [['roles/secretmanager.secretAccessor', null]]);
  assert.deepEqual(Object.keys(s.policies).filter((k) => k.startsWith('secret:')).length, 3);
  // 部署用的 service account 沒有增加任何權限
  assert.deepEqual(Object.values(s.policies).flatMap((p) => p.bindings).filter((b) => b.members.includes(`serviceAccount:${DEPLOYER}`)).length, 1);
  // 既有的資料庫旗標保留
  assert.deepEqual(s.flags, [{ name: 'log_min_duration_statement', value: '500' }, { name: 'cloudsql.iam_authentication', value: 'on' }]);
  assert.equal(s.vars.BACKFILL_SA_ID, '100000000000000000001');
  assert.equal(s.vars.BACKFILL_WIF_PROVIDER, 'projects/987654321/locations/global/workloadIdentityPools/rent-poc-backfill/providers/github-demo-backfill');

  const count = writes(c).length;
  const again = c.run('--apply');
  assert.equal(again.status, 0, again.text);
  assert.match(again.text, /沒有要做的變更/);
  assert.equal(writes(c).length, count);
});

test('只有 demo 分支上手動啟動的 demo-backfill 拿得到身分', () => {
  const s = ready().state();
  const ref = 'acme/site/.github/workflows/demo-backfill.yml@refs/heads/demo';
  assert.equal(s.provider.oidc.issuerUri, 'https://token.actions.githubusercontent.com');
  // 把條件當成 JavaScript 執行：這個條件只用到兩種語言寫法相同的運算子，has() 用替身
  const allowed = (claims) => new Function('assertion', `return ${s.provider.attributeCondition.replace(/has\(assertion\.(\w+)\)/g, "('$1' in assertion)").replaceAll('==', '===')}`)(claims);
  const ok = { repository_id: '111', repository_owner_id: '222', ref: 'refs/heads/demo', event_name: 'workflow_dispatch', workflow_ref: ref, job_workflow_ref: ref };
  assert.equal(allowed(ok), true);
  const withoutJobRef = { ...ok };
  delete withoutJobRef.job_workflow_ref;
  assert.equal(allowed(withoutJobRef), true);
  for (const change of [
    { repository_id: '112' }, { repository_owner_id: '223' }, { ref: 'refs/heads/dev' }, { event_name: 'push' },
    { workflow_ref: 'acme/site/.github/workflows/ci-deploy.yml@refs/heads/demo' },
    { workflow_ref: 'acme/site/.github/workflows/demo-backfill.yml@refs/heads/feature' },
    // demo-backfill 呼叫的驗收 workflow 也拿不到
    { job_workflow_ref: 'acme/site/.github/workflows/demo-acceptance.yml@refs/heads/demo' },
  ]) assert.equal(allowed({ ...ok, ...change }), false, JSON.stringify(change));
  assert.deepEqual(s.policies.sa.bindings, [{
    role: 'roles/iam.workloadIdentityUser',
    members: [`principalSet://iam.googleapis.com/projects/987654321/locations/global/workloadIdentityPools/rent-poc-backfill/attribute.workflow_ref/${ref}`],
  }]);
});

test('輸出不含專案 ID、專案編號與密碼', () => {
  const c = cloud();
  for (const args of [[], ['--apply'], ['--verify']]) assert.doesNotMatch(c.run(...args).text, /secret-project-42|987654321|admin-pw-9/);
});

test('最後才寫 repo 變數：前面任何一步失敗，workflow 保持略過', () => {
  const c = cloud();
  c.run('--apply');
  const order = writes(c);
  assert.deepEqual(order.slice(-2).map((a) => a.slice(0, 3)), [['gh', 'variable', 'set'], ['gh', 'variable', 'set']]);
  assert.equal(order.filter((a) => a[0] === 'gh').length, 2);
});

test('--verify 找得出設定不符，而且不修改', () => {
  const cases = {
    身分提供者的條件被放寬: (s) => { s.provider.attributeCondition = "assertion.repository_id == '111'"; },
    '別的身分能使用 service account': (s) => s.policies.sa.bindings.push({ role: 'roles/iam.serviceAccountTokenCreator', members: [`serviceAccount:${DEPLOYER}`] }),
    '專用 service account 多了專案角色': (s) => s.policies.project.bindings.push({ role: 'roles/editor', members: [`serviceAccount:${SA}`] }),
    '專用 service account 對已簽文件多了刪除權限': (s) => s.policies[`bucket:gs://${PROJECT}-files-signed`].bindings.push({ role: 'roles/storage.objectUser', members: [`serviceAccount:${SA}`] }),
    '部署用 service account 在專案層級能使用所有 service account': (s) => s.policies.project.bindings.push({ role: 'roles/iam.serviceAccountUser', members: [`serviceAccount:${DEPLOYER}`] }),
    有長期金鑰: (s) => { s.keys = [{ name: 'k' }]; },
    身分池多了別的提供者: (s) => { s.extraProviders = [{ name: 'x/providers/other' }]; },
    'service account 被停用': (s) => { s.sa.disabled = true; },
    身分池被停用: (s) => { s.pool.disabled = true; },
    閘門不見了: (s) => { delete s.gate; },
  };
  assert.equal(ready().run('--verify').status, 0);
  for (const [name, breakIt] of Object.entries(cases)) {
    const c = ready();
    c.change(breakIt);
    const count = writes(c).length;
    const r = c.run('--verify');
    assert.equal(r.status, 1, `${name}\n${r.text}`);
    assert.match(r.text, /查核不通過/, name);
    assert.equal(writes(c).length, count, name);
  }
});

test('查核通過時寫明沒有實際登入，以及哪一步第一次驗到（執行個體條件對資料庫登入是否生效，官方文件沒有寫）', () => {
  const r = ready().run('--verify');
  assert.equal(r.status, 0, r.text);
  assert.match(r.text, /注意：查核只比對設定，沒有實際登入資料庫。.*第一次執行 demo-backfill/);
  assert.match(r.text.trimEnd(), /\n查核通過$/);
});

test('舊做法的長期密碼與部署用 service account 的讀取權還在時提醒，不代為收回', () => {
  const c = cloud();
  c.change((s) => {
    s.secrets['demo-seed-database-url'] = { value: 'postgres://old' };
    s.policies['secret:dottedsign-client-id'] = { bindings: [{ role: 'roles/secretmanager.secretAccessor', members: [`serviceAccount:${DEPLOYER}`] }] };
  });
  const r = c.run('--apply');
  assert.equal(r.status, 0, r.text);
  assert.match(r.text, /注意：.*demo-seed-database-url/);
  assert.match(r.text, /注意：.*dottedsign-client-id/);
  assert.equal(c.calls().some((a) => a.some((w) => /delete|remove|disable/.test(w))), false);
});

test('讀不到現況（例如沒有權限）時停下，不當成「不存在」', () => {
  const c = cloud();
  c.change((s) => { delete s.flags; delete s.sqlUsers; s.policies = null; });
  const r = c.run('--apply');
  assert.equal(r.status, 1);
  assert.deepEqual(writes(c), []);
});

test('gcloud 的錯誤原文也遮蔽專案 ID 與專案編號', () => {
  const c = cloud();
  c.change((s) => { s.secrets = { boom: 1 }; s.failWith = `denied on projects/987654321 and ${PROJECT}`; });
  const r = c.run('--apply');
  assert.equal(r.status, 1);
  assert.match(r.text, /denied on projects\/<專案編號> and <專案 ID>/);
});

test('身分池刪除後（30 天內名稱保留）仍列得出其餘還沒收回的項目；--apply 停下並寫出還原指令，不做任何變更', () => {
  const c = ready();
  c.change((s) => { s.pool.state = 'DELETED'; delete s.gate; });
  const plan = c.run();
  assert.equal(plan.status, 0, plan.text);
  assert.match(plan.text, /身分池已刪除/);
  assert.match(plan.text, /會做的變更（3 項）/); // 身分池、身分提供者、閘門
  assert.equal(c.run('--verify').status, 1);
  const count = writes(c).length;
  const apply = c.run('--apply');
  assert.equal(apply.status, 1);
  assert.match(apply.text, /workload-identity-pools undelete rent-poc-backfill/);
  assert.equal(writes(c).length, count);
});

test('service account 或身分池被停用時，--apply 停下並寫出啟用指令', () => {
  for (const [breakIt, command] of [
    [(s) => { s.sa.disabled = true; }, /service-accounts enable/],
    [(s) => { s.pool.disabled = true; }, /workload-identity-pools update rent-poc-backfill .*--no-disabled/],
  ]) {
    const c = ready();
    c.change(breakIt);
    const r = c.run('--apply');
    assert.equal(r.status, 1);
    assert.match(r.text, command);
  }
});

test('不認得的參數時停下，結束碼 2', () => {
  assert.equal(cloud().run('--aply').status, 2);
});

test('缺 PROJECT 時停下，結束碼 2', () => {
  assert.equal(spawnSync(process.execPath, [SETUP], { env: { ...process.env, PROJECT: '' } }).status, 2);
});

test('文件的授權清單與腳本相同', async () => {
  const { GRANTS } = await import('../demo-backfill/setup-access.mjs');
  const doc = readFileSync(at('../../docs/deployment.md'), 'utf8');
  const section = doc.slice(doc.indexOf('#### 補示範資料的權限設定'), doc.indexOf('### 清空 demo 資料'));
  const rows = section.split('\n').filter((l) => l.startsWith('|'));
  for (const g of GRANTS) assert.ok(rows.some((l) => l.includes(`\`${g.role}\``) && l.includes(g.docResource)), `文件缺 ${g.role} 對 ${g.docResource}`);
});

test('切換 wizard 重跑時，對專案與 bucket 的無條件授權寫明 --condition=None（這份設定留下帶條件的授權之後，gcloud 會要求）', () => {
  const wizard = readFileSync(at('../../deploy/cloudsql-cutover-wizard.sh'), 'utf8').replace(/\\\n/g, ' ');
  const grants = wizard.split('\n').filter((l) => /(projects|buckets) add-iam-policy-binding/.test(l));
  assert.equal(grants.length, 3);
  for (const g of grants) assert.match(g, /--condition=None/);
});
