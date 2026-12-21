#!/usr/bin/env node
// gcloud、gh 與種子登入閘門（開關種子登入的兩個資料庫函式）安裝腳本的替身（#1252 的設定腳本測試）。狀態存在 FAKE_STATE 指的 JSON 檔，每次呼叫記在 FAKE_LOG。
// 只認得設定腳本用到的指令；不認得的一律失敗，腳本多做了別的事測試會發現。
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const tool = path.basename(process.argv[1]).replace(/\.mjs$/, '');
const argv = process.argv.slice(2);
appendFileSync(process.env.FAKE_LOG, `${JSON.stringify([tool, ...argv])}\n`);
const state = JSON.parse(readFileSync(process.env.FAKE_STATE, 'utf8'));
const save = () => writeFileSync(process.env.FAKE_STATE, JSON.stringify(state));
const set = (change) => {
  change();
  save();
};
const out = (v) => console.log(typeof v === 'string' ? v : JSON.stringify(v));
const fail = (m) => {
  console.error(m);
  process.exit(1);
};
const flag = (name) => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const words = argv.filter((a) => !a.startsWith('--'));
const cmd = words.join(' ');
const stdin = () => readFileSync(0, 'utf8');
const found = (v) => (v === undefined ? fail('ERROR: NOT_FOUND: 資源不存在') : v);

if (tool === 'gate') {
  if (argv[0] === '--check') process.exit(state.gate === process.env.BACKFILL_DB_LOGIN ? 0 : 3);
  if (!state.sqlUsers.some((u) => u.name === process.env.BACKFILL_DB_LOGIN)) fail('沒有專用資料庫使用者');
  state.gate = process.env.BACKFILL_DB_LOGIN;
  save();
  process.exit(0);
}
if (tool === 'gh') {
  if (cmd.startsWith('api repos/')) out({ id: 111, owner: { id: 222 }, full_name: 'acme/site' });
  else if (cmd.startsWith('repo view')) out({ nameWithOwner: 'acme/site' });
  else if (cmd.startsWith('variable list')) out(Object.entries(state.vars).map(([name, value]) => ({ name, value })));
  else if (cmd.startsWith('variable set')) {
    state.vars[words[2]] = flag('body');
    save();
  } else fail(`gh 替身不認得：${cmd}`);
  process.exit(0);
}

const POLICY = [
  [/^projects (\S+)-iam-policy/, () => 'project'],
  [/^secrets (\S+)-iam-policy/, () => `secret:${words[2]}`],
  [/^storage buckets (\S+)-iam-policy/, () => `bucket:${words[3]}`],
  [/^iam service-accounts (\S+)-iam-policy/, () => 'sa'],
];
for (const [re, keyOf] of POLICY) {
  const m = re.exec(cmd);
  if (!m) continue;
  const key = keyOf();
  const policy = (state.policies[key] ??= { bindings: [] });
  if (m[1] === 'get') out(policy);
  else if (m[1] === 'add') {
    const raw = flag('condition');
    if (raw === undefined && policy.bindings.some((b) => b.condition)) fail('Adding a binding without specifying a condition to a policy containing conditions is prohibited in non-interactive mode.');
    const condition = raw && raw !== 'None' ? { expression: /expression=(.*),title=/.exec(raw)[1], title: /title=(.*)$/.exec(raw)[1] } : undefined;
    policy.bindings.push({ role: flag('role'), members: [flag('member')], ...(condition && { condition }) });
    save();
  } else fail(`替身不接受：${cmd}`);
  process.exit(0);
}
if (state.failWith && !cmd.startsWith('projects describe')) fail(state.failWith);
const provider = 'iam workload-identity-pools providers';
if (cmd.startsWith('projects describe')) out({ projectId: words[2], projectNumber: '987654321' });
else if (cmd.startsWith('iam service-accounts describe')) out(found(state.sa));
else if (cmd.startsWith('iam service-accounts create')) set(() => (state.sa = { uniqueId: '100000000000000000001' }));
else if (cmd.startsWith('iam service-accounts keys list')) out(state.keys ?? []);
else if (cmd.startsWith('iam workload-identity-pools describe')) out(found(state.pool));
else if (cmd.startsWith('iam workload-identity-pools create')) set(() => (state.pool = { state: 'ACTIVE' }));
else if (cmd.startsWith(`${provider} list`)) out(state.provider ? [state.provider, ...(state.extraProviders ?? [])] : []);
else if (cmd.startsWith(`${provider} describe`)) out(found(state.provider));
else if (cmd.startsWith(`${provider} create-oidc`) || cmd.startsWith(`${provider} update-oidc`)) {
  const mapping = Object.fromEntries(flag('attribute-mapping').split(',').map((p) => [p.slice(0, p.indexOf('=')), p.slice(p.indexOf('=') + 1)]));
  state.provider = { name: 'x/providers/github-demo-backfill', state: 'ACTIVE', attributeCondition: flag('attribute-condition'), attributeMapping: mapping, oidc: { issuerUri: flag('issuer-uri') } };
  save();
} else if (cmd.startsWith('secrets describe')) out(found(state.secrets[words[2]]));
else if (cmd.startsWith('secrets create')) set(() => (state.secrets[words[2]] = { value: null }));
else if (cmd.startsWith('secrets versions add')) set(() => (state.secrets[words[3]].value = stdin()));
else if (cmd.startsWith('secrets versions access')) out(found(state.secrets[flag('secret')]?.value ?? undefined));
else if (cmd.startsWith('sql instances describe')) out({ settings: { databaseFlags: state.flags } });
else if (cmd.startsWith('sql instances patch')) {
  state.flags = flag('database-flags').replace(/^\^~\^/, '').split('~').map((p) => ({ name: p.split('=')[0], value: p.split('=')[1] }));
  save();
} else if (cmd.startsWith('sql users list')) out(state.sqlUsers);
else if (cmd.startsWith('sql users create')) set(() => state.sqlUsers.push({ name: words[3], type: 'CLOUD_IAM_SERVICE_ACCOUNT' }));
else fail(`gcloud 替身不認得：${cmd}`);
