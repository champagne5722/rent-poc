#!/usr/bin/env node
// 補示範資料的權限設定（#1252）。只做一次；能重複執行，已經符合的項目不動。
//
// 用法（在 repo 根目錄，用有權限的人自己的 gcloud 與 gh 登入）：
//   PROJECT=<專案 ID> node scripts/demo-backfill/setup-access.mjs            只列出會做的變更，不改任何東西
//   PROJECT=<專案 ID> node scripts/demo-backfill/setup-access.mjs --apply    執行上面列出的變更，再查核
//   PROJECT=<專案 ID> node scripts/demo-backfill/setup-access.mjs --verify   只查核
//
// 只新增：不刪除任何資源，不收回任何身分的權限。收回的步驟由人執行，見 docs/deployment.md 的「補示範資料的權限設定」。
// 輸出把專案 ID 與專案編號換成代號，密碼不印出。
// 結束碼：0 完成，1 失敗或查核不通過，2 參數錯誤。
// 測試用替身，不連真實環境：scripts/ci/demo-backfill-access.test.mjs。環境變數 GATE_SCRIPT、PROXY_PORT、RETRY_MS 只給測試用。
import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const NAME = 'rent-poc-backfill'; // service account、身分池與資料庫使用者共用的名稱
const PROVIDER = 'github-demo-backfill';
const INSTANCE = 'rent-poc-demo-pg';
const REGION = 'asia-east1';
const WORKFLOW = '.github/workflows/demo-backfill.yml';
const REF = 'refs/heads/demo';
const ISSUER = 'https://token.actions.githubusercontent.com';
const PROJECT_SECRET = 'demo-backfill-project-id';

// 限定單一執行個體的條件。官方文件只寫 roles/cloudsql.client（cloudsql.instances.connect）適用，
// 沒有寫 roles/cloudsql.instanceUser（cloudsql.instances.login）是否適用，也還沒有實測。
// 不適用時專用身分登入不了資料庫，退路在 docs/deployment.md 的「第一次執行：確認登得進資料庫」。
const instanceOnly = { title: 'demo-instance-only', of: (p) => `resource.name == 'projects/${p}/instances/${INSTANCE}' && resource.service == 'sqladmin.googleapis.com'` };
// 覆寫與刪除只限送簽 PDF 的暫存區 org/<組織>/demo-seed-sent/（src/lib/demo-seed/mock-data/seed/signing.ts 的 sentPdfKey）
const sentPdfOnly = { title: 'demo-seed-sent-only', of: () => "resource.type == 'storage.googleapis.com/Object' && resource.name.extract('/objects/org/{org}/demo-seed-sent/') != ''" };

/** 給專用 service account 的全部授權。docResource 是 docs/deployment.md 授權清單裡的寫法，測試比對兩邊。 */
export const GRANTS = [
  { on: 'secret', resource: () => 'dottedsign-client-id', role: 'roles/secretmanager.secretAccessor', docResource: '`dottedsign-client-id`' },
  { on: 'secret', resource: () => 'dottedsign-client-secret', role: 'roles/secretmanager.secretAccessor', docResource: '`dottedsign-client-secret`' },
  { on: 'secret', resource: () => PROJECT_SECRET, role: 'roles/secretmanager.secretAccessor', docResource: `\`${PROJECT_SECRET}\`` },
  { on: 'bucket', resource: (p) => `gs://${p}-files-general`, role: 'roles/storage.objectViewer', docResource: '`<專案 ID>-files-general`' },
  { on: 'bucket', resource: (p) => `gs://${p}-files-general`, role: 'roles/storage.objectCreator', docResource: '`<專案 ID>-files-general`' },
  { on: 'bucket', resource: (p) => `gs://${p}-files-signed`, role: 'roles/storage.objectViewer', docResource: '`<專案 ID>-files-signed`' },
  { on: 'bucket', resource: (p) => `gs://${p}-files-signed`, role: 'roles/storage.objectCreator', docResource: '`<專案 ID>-files-signed`' },
  { on: 'bucket', resource: (p) => `gs://${p}-files-signed`, role: 'roles/storage.objectUser', condition: sentPdfOnly, docResource: '`<專案 ID>-files-signed`' },
  { on: 'project', resource: (p) => p, role: 'roles/cloudsql.client', condition: instanceOnly, docResource: `\`${INSTANCE}\`` },
  { on: 'project', resource: (p) => p, role: 'roles/cloudsql.instanceUser', condition: instanceOnly, docResource: `\`${INSTANCE}\`` },
];
/** 能冒用 service account 的角色。出現在專案層級時，不必經過專用的身分提供者就能使用專用 service account。 */
const IMPERSONATION = ['roles/iam.serviceAccountTokenCreator', 'roles/iam.serviceAccountUser', 'roles/iam.workloadIdentityUser', 'roles/iam.serviceAccountAdmin', 'roles/iam.serviceAccountKeyAdmin', 'roles/editor', 'roles/owner'];
const POLICY_COMMAND = { project: ['projects'], secret: ['secrets'], bucket: ['storage', 'buckets'], sa: ['iam', 'service-accounts'] };

class SetupError extends Error {}

/** 不得印出的值與代號：專案 ID 與專案編號。錯誤訊息（gcloud 的原文）也要換掉。 */
const hidden = new Map();
const redact = (text) => [...hidden].reduce((t, [value, name]) => t.replaceAll(value, name), String(text));

async function main(mode, project) {
  hidden.set(project, '<專案 ID>');
  const say = (text = '') => console.log(redact(text));

  function call(tool, args, { input } = {}) {
    const r = spawnSync(tool, args, { encoding: 'utf8', input: input ?? '', maxBuffer: 64 * 1024 * 1024 });
    if (r.error) throw new SetupError(`執行不了 ${tool}：${r.error.code}`);
    return r;
  }
  const label = (tool, args) => `${tool} ${args.slice(0, 5).join(' ')}`;
  /** 讀現況。missingOk 時，明確的「不存在」回 null；其他失敗（例如沒有權限）一律停下，不當成不存在。 */
  const cache = new Map(); // 同一個查詢在下一次變更之前只問一次
  function read(tool, args, { missingOk = false, json = true } = {}) {
    const key = JSON.stringify([tool, args]);
    const r = cache.get(key) ?? call(tool, args);
    cache.set(key, r);
    if (r.status !== 0) {
      if (missingOk && /NOT_FOUND|not found|does not exist/i.test(r.stderr) && !/PERMISSION_DENIED/i.test(r.stderr)) return null;
      throw new SetupError(`讀不到現況：${label(tool, args)}\n${r.stderr.trim()}`);
    }
    return json ? JSON.parse(r.stdout || 'null') : r.stdout.trim();
  }
  const gcloud = (...args) => [...args, `--project=${project}`];
  const readG = (args, options) => read('gcloud', [...gcloud(...args), ...(options?.json === false ? [] : ['--format=json'])], options);
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const info = read('gcloud', ['projects', 'describe', project, '--format=json']);
  const projectNumber = String(info.projectNumber);
  hidden.set(projectNumber, '<專案編號>');
  const repo = read('gh', ['repo', 'view', '--json', 'nameWithOwner']).nameWithOwner;
  const github = read('gh', ['api', `repos/${repo}`]);

  const sa = `${NAME}@${project}.iam.gserviceaccount.com`;
  const member = `serviceAccount:${sa}`;
  const deployer = `serviceAccount:rent-poc-deployer@${project}.iam.gserviceaccount.com`;
  const runtime = `serviceAccount:rent-poc-runtime@${project}.iam.gserviceaccount.com`;
  const dbLogin = `${NAME}@${project}.iam`;
  const pool = `projects/${projectNumber}/locations/global/workloadIdentityPools/${NAME}`;
  const workflowRef = `${github.full_name}/${WORKFLOW}@${REF}`;
  const principal = `principalSet://iam.googleapis.com/${pool}/attribute.workflow_ref/${workflowRef}`;
  const mapping = { 'google.subject': 'assertion.sub', 'attribute.workflow_ref': 'assertion.workflow_ref' };
  // job_workflow_ref 是「實際執行這個工作的 workflow 檔」：demo-backfill 呼叫的驗收 workflow 會是別的檔，因此拿不到這個身分
  const condition = [
    `assertion.repository_id == '${github.id}'`,
    `assertion.repository_owner_id == '${github.owner.id}'`,
    `assertion.ref == '${REF}'`,
    `assertion.event_name == 'workflow_dispatch'`,
    `assertion.workflow_ref == '${workflowRef}'`,
    `(!has(assertion.job_workflow_ref) || assertion.job_workflow_ref == '${workflowRef}')`,
  ].join(' && ');

  const readPolicy = (on, resource) => readG([...POLICY_COMMAND[on], 'get-iam-policy', resource]) ?? {};
  const bindingsOf = (policy, who) => (policy.bindings ?? []).filter((b) => b.members?.includes(who)).map((b) => ({ role: b.role, expression: b.condition?.expression ?? null }));
  const matches = (b, role, expression) => b.role === role && b.expression === expression;
  const grantCommand = (on, resource, who, role, cond) =>
    gcloud(...POLICY_COMMAND[on], 'add-iam-policy-binding', resource, `--member=${who}`, `--role=${role}`, `--condition=${cond ? `expression=${cond.of(project)},title=${cond.title}` : 'None'}`, '--quiet');

  const poolArgs = ['--location=global', `--workload-identity-pool=${NAME}`];
  /** 曾被人收回（停用或刪除）的資源。還原由人決定，--apply 遇到時停下。 */
  const recalled = new Set();
  const readPool = () => {
    const found = readG(['iam', 'workload-identity-pools', 'describe', NAME, '--location=global'], { missingOk: true });
    if (found?.state === 'DELETED') {
      recalled.add(`身分池已刪除，30 天內名稱不能重用。要重新設定，先還原：gcloud iam workload-identity-pools undelete ${NAME} --location=global --project ${project}`);
      return null;
    }
    if (found?.disabled) recalled.add(`身分池已停用。要重新設定，先啟用：gcloud iam workload-identity-pools update ${NAME} --location=global --project ${project} --no-disabled`);
    return found;
  };
  const readProvider = () => readG(['iam', 'workload-identity-pools', 'providers', 'describe', PROVIDER, ...poolArgs], { missingOk: true });
  const providerOk = (p) =>
    p?.state === 'ACTIVE' && !p.disabled && p.attributeCondition === condition && p.oidc?.issuerUri === ISSUER &&
    Object.keys(p.attributeMapping ?? {}).length === Object.keys(mapping).length && Object.entries(mapping).every(([k, v]) => p.attributeMapping[k] === v);
  const readFlags = () => readG(['sql', 'instances', 'describe', INSTANCE]).settings?.databaseFlags ?? [];
  const readDbUser = () => readG(['sql', 'users', 'list', `--instance=${INSTANCE}`]).some((u) => u.name === dbLogin && u.type === 'CLOUD_IAM_SERVICE_ACCOUNT');
  const readSecretInfo = (name) => readG(['secrets', 'describe', name], { missingOk: true });

  /** 經 Auth Proxy 用管理者身分執行閘門（開關種子登入的兩個資料庫函式）的安裝腳本。args 是 ['--check'] 時只查。密碼只放子行程的環境變數。 */
  async function gate(args) {
    const port = Number(process.env.PROXY_PORT || 54321);
    const password = readG(['secrets', 'versions', 'access', 'latest', '--secret=cloudsql-postgres-password'], { json: false });
    const proxy = spawn('cloud-sql-proxy', ['--gcloud-auth', '--address', '127.0.0.1', '--port', String(port), `${project}:${REGION}:${INSTANCE}`], { stdio: 'ignore' });
    let died = false;
    proxy.on('error', () => { died = true; });
    proxy.on('exit', () => { died = true; });
    try {
      const reachable = () => new Promise((resolve) => {
        const s = net.connect(port, '127.0.0.1', () => { s.destroy(); resolve(true); });
        s.on('error', () => resolve(false));
      });
      let ready = false;
      for (let i = 0; i < 150 && !ready && !died; i += 1) {
        await sleep(200);
        ready = !died && (await reachable());
      }
      if (!ready || died) throw new SetupError('Cloud SQL Auth Proxy 沒有就緒。確認已安裝 cloud-sql-proxy，而且本機 port 沒有被占用');
      const script = process.env.GATE_SCRIPT || fileURLToPath(new URL('../db/create-demo-backfill-gate.mjs', import.meta.url));
      return spawnSync(process.execPath, [script, ...args], {
        encoding: 'utf8',
        env: { ...process.env, ADMIN_DATABASE_URL: `postgres://postgres:${encodeURIComponent(password)}@127.0.0.1:${port}/postgres`, BACKFILL_DB_LOGIN: dbLogin },
      });
    } finally {
      proxy.kill();
    }
  }
  /** 0 已安裝，3 沒安裝或內容不符。其他是查不到。 */
  async function gateInstalled() {
    if (!readDbUser()) return false;
    const r = await gate(['--check']);
    if (r.status === 0) return true;
    if (r.status === 3) return false;
    throw new SetupError(`查不到種子登入閘門的現況：${r.stderr.trim()}`);
  }

  const variables = () => new Map(read('gh', ['variable', 'list', '--json', 'name,value']).map((v) => [v.name, v.value]));
  const saInfo = () => {
    const found = readG(['iam', 'service-accounts', 'describe', sa], { missingOk: true });
    if (found?.disabled) recalled.add(`專用 service account 已停用。要重新設定，先啟用：gcloud iam service-accounts enable ${sa} --project ${project}`);
    return found;
  };

  /** 每一步：done 查現況，commands 是要執行的指令（列出與執行用同一份）。順序就是執行順序，repo 變數最後寫。 */
  const steps = [
    { title: '建立補資料專用的 service account', done: () => { const found = saInfo(); return found !== null && !found.disabled; }, commands: () => [['gcloud', gcloud('iam', 'service-accounts', 'create', NAME, '--display-name=rent-poc demo backfill', '--quiet')]] },
    { title: '建立專用的身分池', done: () => { const found = readPool(); return found !== null && !found.disabled; }, commands: () => [['gcloud', gcloud('iam', 'workload-identity-pools', 'create', NAME, '--location=global', '--display-name=rent-poc demo backfill', '--quiet')]] },
    {
      title: '身分提供者只接受 demo 分支上手動啟動的 demo-backfill',
      done: () => readPool() !== null && providerOk(readProvider()),
      commands: () => [['gcloud', gcloud('iam', 'workload-identity-pools', 'providers', readPool() !== null && readProvider() ? 'update-oidc' : 'create-oidc', PROVIDER, ...poolArgs, `--issuer-uri=${ISSUER}`, `--attribute-mapping=${Object.entries(mapping).map((e) => e.join('=')).join(',')}`, `--attribute-condition=${condition}`, '--quiet')]],
    },
    {
      title: '讓這個 workflow 能使用專用 service account',
      done: () => saInfo() !== null && bindingsOf(readPolicy('sa', sa), principal).some((b) => matches(b, 'roles/iam.workloadIdentityUser', null)),
      commands: () => [['gcloud', grantCommand('sa', sa, principal, 'roles/iam.workloadIdentityUser')]],
    },
    {
      title: `把專案 ID 存成 secret ${PROJECT_SECRET}（讓公開的執行紀錄自動遮蔽它）`,
      done: () => readSecretInfo(PROJECT_SECRET) !== null && readG(['secrets', 'versions', 'access', 'latest', `--secret=${PROJECT_SECRET}`], { missingOk: true, json: false }) === project,
      commands: () => [
        ...(readSecretInfo(PROJECT_SECRET) ? [] : [['gcloud', gcloud('secrets', 'create', PROJECT_SECRET, '--replication-policy=user-managed', `--locations=${REGION}`, '--quiet')]]),
        ['gcloud', gcloud('secrets', 'versions', 'add', PROJECT_SECRET, '--data-file=-', '--quiet'), { input: project }],
      ],
    },
    ...GRANTS.map((g) => ({
      title: `授權：${g.role}，對象 ${g.on === 'project' ? `執行個體 ${INSTANCE}` : g.resource(project)}${g.condition ? '（有條件）' : ''}`,
      done: () => {
        // 還沒建立的 secret 沒有權限設定可讀
        if (g.resource(project) === PROJECT_SECRET && readSecretInfo(PROJECT_SECRET) === null) return false;
        return bindingsOf(readPolicy(g.on, g.resource(project)), member).some((b) => matches(b, g.role, g.condition?.of(project) ?? null));
      },
      commands: () => [['gcloud', grantCommand(g.on, g.resource(project), member, g.role, g.condition)]],
    })),
    {
      title: '打開執行個體的 IAM 資料庫登入（保留既有旗標）',
      done: () => readFlags().some((f) => f.name === 'cloudsql.iam_authentication' && f.value === 'on'),
      commands: () => {
        const flags = [...readFlags().filter((f) => f.name !== 'cloudsql.iam_authentication'), { name: 'cloudsql.iam_authentication', value: 'on' }];
        return [['gcloud', gcloud('sql', 'instances', 'patch', INSTANCE, `--database-flags=^~^${flags.map((f) => `${f.name}=${f.value}`).join('~')}`, '--quiet')]];
      },
    },
    { title: '建立專用 service account 的資料庫使用者（沒有任何業務資料的權限）', done: readDbUser, commands: () => [['gcloud', gcloud('sql', 'users', 'create', dbLogin, `--instance=${INSTANCE}`, '--type=cloud_iam_service_account', '--quiet')]] },
    { title: '安裝種子登入的閘門（開關種子登入的兩個資料庫函式，db/demo-backfill-gate.sql），並讓種子的角色改成不能登入', done: gateInstalled, commands: () => [['gate', []]] },
    {
      title: '寫入 repo 變數 BACKFILL_WIF_PROVIDER',
      done: () => variables().get('BACKFILL_WIF_PROVIDER') === `${pool}/providers/${PROVIDER}`,
      commands: () => [['gh', ['variable', 'set', 'BACKFILL_WIF_PROVIDER', `--body=${pool}/providers/${PROVIDER}`]]],
    },
    {
      title: '寫入 repo 變數 BACKFILL_SA_ID（service account 的數字編號）',
      done: () => { const id = saInfo()?.uniqueId; return id !== undefined && variables().get('BACKFILL_SA_ID') === id; },
      commands: () => [['gh', ['variable', 'set', 'BACKFILL_SA_ID', `--body=${saInfo()?.uniqueId ?? '<建立 service account 後取得>'}`]]],
    },
  ];

  const show = ([tool, args]) => (tool === 'gate' ? 'node scripts/db/create-demo-backfill-gate.mjs（經 Cloud SQL Auth Proxy，管理者身分，postgres 資料庫）' : `${tool} ${args.map((a) => (/[\s'"!&|(){}*<>]/.test(a) ? JSON.stringify(a) : a)).join(' ')}`);

  async function execute([tool, args, options]) {
    // 新建的 service account 與權限要一段時間才傳到所有服務，剛建立時的授權可能失敗，重試幾次
    for (let attempt = 1; ; attempt += 1) {
      cache.clear();
      const r = tool === 'gate' ? await gate(args) : call(tool, args, options);
      cache.clear();
      if (r.status === 0) return;
      if (attempt === 5) throw new SetupError(`失敗：${tool === 'gate' ? '安裝種子登入的閘門' : label(tool, args)}\n${r.stderr.trim()}`);
      await sleep(Number(process.env.RETRY_MS || 10_000));
    }
  }

  const pending = [];
  // 先查完全部現況再動手：讀不到現況時一個變更都不做
  for (const step of steps) if (!(await step.done())) pending.push(step);

  for (const r of recalled) say(`注意：${r}`);
  if (mode === 'apply' && recalled.size > 0) throw new SetupError('有資源曾被收回。還原由人決定，沒有執行任何變更');

  if (mode !== 'verify') {
    if (pending.length === 0) say('沒有要做的變更：每一項都已符合。');
    else {
      say(`會做的變更（${pending.length} 項）：`);
      for (const step of pending) {
        say(`- ${step.title}`);
        for (const c of step.commands()) say(`    ${show(c)}`);
      }
    }
    if (mode === 'plan') {
      if (pending.length > 0) say('\n沒有執行任何變更。確認後加 --apply 執行。');
      return 0;
    }
    if (pending.length > 0) say('\n執行：');
    for (const step of pending) {
      for (const c of step.commands()) await execute(c);
      say(`  完成：${step.title}`);
    }
  }

  say('\n查核：');
  const problems = [];
  const notes = [];
  for (const step of steps) if (!(await step.done())) problems.push(`沒有完成：${step.title}`);
  if (saInfo() !== null) {
    for (const [on, resource] of new Map(GRANTS.map((g) => [`${g.on} ${g.resource(project)}`, [g.on, g.resource(project)]])).values()) {
      if (resource === PROJECT_SECRET && readSecretInfo(PROJECT_SECRET) === null) continue;
      const expected = GRANTS.filter((g) => g.on === on && g.resource(project) === resource);
      for (const b of bindingsOf(readPolicy(on, resource), member)) {
        if (!expected.some((g) => matches(b, g.role, g.condition?.of(project) ?? null))) problems.push(`專用 service account 有清單以外的權限：${b.role}，對象 ${resource}`);
      }
    }
    for (const b of readPolicy('sa', sa).bindings ?? []) {
      for (const who of b.members ?? []) if (who !== principal || b.role !== 'roles/iam.workloadIdentityUser') problems.push(`別的身分能使用專用 service account：${who}（${b.role}）`);
    }
    if (readG(['iam', 'service-accounts', 'keys', 'list', `--iam-account=${sa}`, '--managed-by=user']).length > 0) problems.push('專用 service account 有長期金鑰，不得建立金鑰');
  }
  if (readPool() !== null) {
    const names = readG(['iam', 'workload-identity-pools', 'providers', 'list', ...poolArgs]).map((p) => p.name.split('/').pop());
    if (names.some((n) => n !== PROVIDER)) problems.push('專用身分池有別的提供者，只能有一個');
  }
  // 專案層級的冒用權限繞過身分提供者的條件。別的 service account 由人判斷，不代為收回
  for (const b of readPolicy('project', project).bindings ?? []) {
    if (!IMPERSONATION.includes(b.role)) continue;
    for (const who of b.members ?? []) {
      if (who === deployer || who === runtime) problems.push(`${who === deployer ? '部署用' : '執行用'} service account 在專案層級有 ${b.role}，能使用專案內所有 service account，包含專用的這一個。改成只對需要的 service account 授權`);
      else if (who.startsWith('serviceAccount:') && who !== member) notes.push(`${who} 在專案層級有 ${b.role}，可能使用得到專用 service account，由人判斷是否需要`);
    }
  }
  if (readSecretInfo('demo-seed-database-url') !== null) notes.push('舊做法的 secret demo-seed-database-url 還在。種子登入的閘門安裝後，裡面的密碼已失效，不再使用，刪除由人決定');
  for (const name of ['dottedsign-client-id', 'dottedsign-client-secret']) {
    if (bindingsOf(readPolicy('secret', name), deployer).length > 0) notes.push(`部署用 service account 仍能讀 ${name}（舊做法的授權），部署不需要它`);
  }
  if (bindingsOf(readPolicy('bucket', `gs://${project}-files-general`), deployer).length > 0) notes.push('部署用 service account 仍能寫 general bucket（舊做法的授權），部署不需要它');

  if (problems.length === 0) notes.push('查核只比對設定，沒有實際登入資料庫。登不登得進去，第一次執行 demo-backfill 時才驗得到，見 docs/deployment.md 的「第一次執行：確認登得進資料庫」');

  for (const n of notes) say(`注意：${n}`);
  for (const p of problems) say(`不符：${p}`);
  say(problems.length === 0 ? '查核通過' : `查核不通過（${problems.length} 項）`);
  return problems.length === 0 ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const mode = args.length === 0 ? 'plan' : args.length === 1 && ['--apply', '--verify'].includes(args[0]) ? args[0].slice(2) : null;
  const project = process.env.PROJECT;
  if (!mode || !project) {
    console.error(mode ? '缺少環境變數 PROJECT（專案 ID）' : '參數只能是 --apply 或 --verify；不帶參數時只列出會做的變更');
    process.exit(2);
  }
  try {
    process.exitCode = await main(mode, project);
  } catch (error) {
    const text = error instanceof SetupError ? error.message : `未預期的錯誤：${error?.stack ?? error}`;
    console.error(redact(text));
    process.exitCode = 1;
  }
}
