// PE-RENT-031 的自動檢查（#1723）：文件和程式、文件和文件說法不同。只管這次真的出過的兩種錯。
//
// 檢查一：教承租人登入的手冊與部署文件，沒有過渡標示。
//   範圍：docs/manual 底下的 .md（目錄 SUMMARY.md 除外）與 docs/deployment.md。
//   「教登入」指：寫承租人（租客、房客）登入、寫 `/tenant` 路徑、以「承租人端」開標題，或叫讀者進入承租人端、「我的案件」。
//   「過渡標示」指：同一個檔裡有「過渡做法」四個字。
//   這一項不看用詞表。承租人登入退場（#1630）後，手冊拿掉登入步驟就不會命中；那時可以整項刪掉。
//
// 檢查二：用詞表（GLOSSARY.md）標成「還沒做」，別的正本卻寫成現在能用。只管下面 RULES 列的三件事：
//   承租人不登入、承租人的免登入連結、條款的法務審閱。
//   範圍：PRODUCT.md、README.md、docs/known-simplifications.md、docs/deployment.md、docs/domain-model.md、
//   docs/data-model.md、docs/agents/feature-list.json 與 docs/manual 底下的 .md。以句子為單位（。；與換行分句）。
//   用詞表那一條拿掉「還沒做」之後，對應的規則自動停用。功能做好時只要改用詞表。
//
// 抓不到的：
//   - 換了說法的句子。比對的是固定的字，不懂語意。
//   - 句子裡有豁免字的。為了不擋一般寫法，整句有「還沒、尚未、必須」這類字（見各條 exempt）就放過，
//     即使那個字說的是別的事。「承租人不進後台」現在就是事實（承租人頁不是後台），所以不列。
//   - 用詞表沒標「還沒做」的事。#1723 校正前的 dev 用詞表沒有這個標示，檢查二對那一版不會紅；
//     反例是拿 dev 的舊文件配校正後的用詞表跑出來的。
//   - RULES 沒列的「還沒做」詞條（例如簽約信、邀請信的連結碼、賣價）。新增這類詞條不會自動納入。
//   - 反方向：做好了卻寫成還沒做；用詞表本身寫錯（例如把四種連結縮成只有邀請信）。
//   - 沒有用詞表詞條的現況說法（押金台帳、畫面是否自動更新、「看不到、沒有」這類範圍過大的句子）。
//   - 決策紀錄、規格、研究與交接文件、設計圖冊、圖檔。決策紀錄寫的是決定，用現在式不代表已經做好。
//   - 過渡標示只看整個檔有沒有，不看它離教登入的那一段多遠。
//
// 可能誤擋的：一句話同時提到免登入連結和「已完成」，說的卻是別的事。遇到時把兩件事拆成兩句。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('../..', import.meta.url));

const TRANSITION_MARK = '過渡做法';

const TEACHES_TENANT_LOGIN = [
  // 「承租人登入」「承租人 email 登入」「承租人用……登入」。中間有「不、免、未、無、毋」的是在說不用登入。
  /(?:承租人|租客|房客)(?:要?用[^。；，|不免未無毋]{0,20}|的?\s*email\s*|自己)?\s*登入/,
  /(?:^|[\s`（(「：|])\/tenant(?![\w-])/,
  /^#{1,6}\s*承租人端/,
  /(?:進入|回到|使用)(?:\[承租人端|「我的案件」)/,
];

const RULES = [
  {
    name: '承租人不登入',
    term: '使用者（User）',
    claim: /承租人(?:沒有帳號|(?:不登入|不能登入)(?!後台)|沒有使用者端)/,
    // 用簽署連結簽合約本來就不用登入
    exempt: /已定|還沒|尚未|之後|(?:簽署|簽約|簽合約)時/,
  },
  {
    name: '承租人的免登入連結',
    term: '免登入連結（Login-free Link）',
    claim: /(?=.*(?:免登入連結|信裡的連結|合約交付連結|點交確認連結|報修連結|同意確認連結))(?=.*(?<!「|規格)(?:已開始做|已做好|已完成|已上線|已經能|現在能用|現在可以用))/,
    // 附件二的交付連結已經做了。「已完成」這類畫面引文與「規格已完成」不算（見 claim）
    exempt: /還沒|尚未|附件二/,
  },
  {
    name: '條款的法務審閱',
    term: '主約（Main Contract）',
    claim: /(?:經|通過)法務審閱|法務審閱過/,
    // 要求、條件與疑問句不算寫成現況
    exempt: /必須|要求|[需須要應待](?:經|通過)|才能|是否|未|沒有|還沒/,
  },
];

const CLAIM_FILES = [
  'PRODUCT.md',
  'README.md',
  'docs/known-simplifications.md',
  'docs/deployment.md',
  'docs/domain-model.md',
  'docs/data-model.md',
  'docs/agents/feature-list.json',
];

function manualFiles(root) {
  return fs
    .readdirSync(path.join(root, 'docs/manual'), { recursive: true })
    .map((p) => `docs/manual/${String(p).split(path.sep).join('/')}`)
    .filter((p) => p.endsWith('.md'))
    .sort();
}

const read = (root, rel) => fs.readFileSync(path.join(root, rel), 'utf8');

/** 檢查一。回傳沒有過渡標示卻教承租人登入的位置，每個檔只報第一行。 */
function findUnmarkedLogin(file, text) {
  if (file === 'docs/manual/SUMMARY.md' || text.includes(TRANSITION_MARK)) return [];
  const i = text.split('\n').findIndex((line) => TEACHES_TENANT_LOGIN.some((re) => re.test(line)));
  return i < 0 ? [] : [`${file}:${i + 1}`];
}

/** 用詞表裡一個詞條的全文（標題行到下一個空行）。找不到回傳 null。 */
function glossaryEntry(glossary, term) {
  const lines = glossary.split('\n');
  const start = lines.findIndex((line) => line.startsWith(`**${term}**`));
  if (start < 0) return null;
  const end = lines.findIndex((line, i) => i > start && line.trim() === '');
  return lines.slice(start, end < 0 ? lines.length : end).join('\n');
}

/** 檢查二。回傳把「還沒做」寫成現況的句子。 */
function findDoneClaims(glossary, file, text) {
  const active = RULES.filter((rule) => glossaryEntry(glossary, rule.term)?.includes('還沒做'));
  const hits = [];
  text.split('\n').forEach((line, i) => {
    for (const sentence of line.split(/[。；]/)) {
      for (const rule of active) {
        if (rule.claim.test(sentence) && !rule.exempt.test(sentence)) hits.push(`${file}:${i + 1}（${rule.name}）`);
      }
    }
  });
  return hits;
}

test('教承租人登入的手冊與部署文件都有「過渡做法」標示', () => {
  const files = [...manualFiles(REPO), 'docs/deployment.md'];
  const hits = files.flatMap((f) => findUnmarkedLogin(f, read(REPO, f)));
  assert.deepEqual(hits, [], `這些檔教承租人登入，沒有過渡標示。承租人登入已定要退場（ADR-0100、#1630），請在檔內寫明是「${TRANSITION_MARK}」`);
});

test('檢查二用到的用詞表詞條都還在', () => {
  const glossary = read(REPO, 'GLOSSARY.md');
  const missing = RULES.map((r) => r.term).filter((term) => glossaryEntry(glossary, term) === null);
  assert.deepEqual(missing, [], '用詞表找不到這些詞條。詞條改名時，請一起改本檔的 RULES，否則那條規則會失效');
});

test('用詞表標成還沒做的事，別的正本沒有寫成現在能用', () => {
  const glossary = read(REPO, 'GLOSSARY.md');
  const files = [...CLAIM_FILES, ...manualFiles(REPO)];
  const hits = files.flatMap((f) => findDoneClaims(glossary, f, read(REPO, f)));
  assert.deepEqual(hits, [], '用詞表寫這件事還沒做，這些句子卻寫成現況。請寫明「已定、還沒做」；功能真的做好了，就改用詞表');
});

// 以下是反例：#1723 校正前 dev 上的原句，以及不該擋的寫法。
test('反例：校正前教登入而沒有標示的原句會被抓到', () => {
  for (const line of [
    '11. 承租人登入，開啟 `/tenant/cases/<案件 ID>`，在「點交」分頁按「確認入住點交紀錄」。',
    '前置條件：你有一個案件。你用合約上的承租人 email 登入。',
    '- 承租人用自己的 email 登入確認。',
    '| 只有承租人身分 | `/tenant` |',
    '## 承租人端',
    '進入「我的案件」，使用[承租人端：我的案件](../roles/tenant.md)。',
  ]) {
    assert.deepEqual(findUnmarkedLogin('docs/manual/x.md', line), ['docs/manual/x.md:1'], line);
    assert.deepEqual(findUnmarkedLogin('docs/manual/x.md', `${line}\n這是過渡做法。`), [], line);
  }
});

test('不擋：沒有教承租人登入的句子', () => {
  for (const line of [
    '簽合約時，承租人用簽署連結，不用登入。',
    '承租人不必登入。',
    '帳號另有業者或承租人身分時，登入後落在「我的待辦」。',
    '承租人先簽，屋主後簽。屋主登入後台查看。',
    '- [承租人端：我的案件](../roles/tenant.md)',
    '程式在 `src/lib/tenant/`。',
    '承租人用連結即可簽署而無需登入。',
  ]) {
    assert.deepEqual(findUnmarkedLogin('docs/manual/x.md', line), [], line);
  }
});

const FIXTURE_GLOSSARY = RULES.map((r) => `**${r.term}**：\n說明。已定、還沒做。\n`).join('\n');

test('反例：校正前把還沒做寫成現況的原句會被抓到', () => {
  for (const line of [
    '- 承租人沒有帳號（ADR-0100）。',
    '- 承租人沒有帳號，不登入平台，用簽署連結處理合約。',
    '"note": "退租與終止的更正、承租人的免登入連結，規格已定，已開始做。"',
    '- 合約條款由平台鎖定。主約條文經法務審閱，房東不能改寫。',
  ]) {
    assert.notDeepEqual(findDoneClaims(FIXTURE_GLOSSARY, 'x.md', line), [], line);
  }
});

test('不擋：寫明還沒做的句子，以及用詞表已改成做好了', () => {
  for (const line of [
    '承租人不登入（ADR-0100）已定、還沒做。',
    '承租人的免登入連結規格已定，排在最後，還沒開始做。',
    '附件二的交付連結已完成，合約交付連結的其他部分另做。',
    '主約條文必須經法務審閱。',
    '範本尚未經法務審閱。',
    '範本上線前要經法務審閱。',
    '正式環境送簽前需通過法務審閱。',
    '條款經法務審閱後才能送簽。',
    '系統記錄範本是否經法務審閱。',
    '簽署時承租人不登入。',
    '承租人不進後台。',
    '承租人不能登入後台。',
    '按信裡的連結簽署，簽完狀態是「已完成」。',
    '免登入連結的規格已完成，功能另做。',
  ]) {
    assert.deepEqual(findDoneClaims(FIXTURE_GLOSSARY, 'x.md', line), [], line);
  }
  const done = FIXTURE_GLOSSARY.replaceAll('已定、還沒做', '已上線');
  assert.deepEqual(findDoneClaims(done, 'x.md', '承租人沒有帳號。'), []);
});
