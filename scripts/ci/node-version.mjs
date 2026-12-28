// `npm run verify` 用的 Node 主版本必須和 CI 相同（#1721，PE-RENT-009、016、086）。
// 起因：雲端容器的 /usr/local/bin/node 是 Node 22，scripts/verify.sh 又把這個目錄排到 PATH 最前面。
// 指定了 Node 26 卻實際用 Node 22 跑：node 測試那一步不會啟動，一小時多的 verify 白跑，還三次被寫成「用 Node 26 跑過」。
// CI 的版本只有一份定義：.github/workflows/ci-deploy.yml 的 `node-version:`。
import { readFileSync } from 'node:fs';
import path from 'node:path';

const CI_WORKFLOW = '.github/workflows/ci-deploy.yml';

/** 工作流程檔文字裡 `node-version:` 的主版本（去掉重複）。 */
export function nodeMajorsIn(text) {
  return [...new Set([...String(text).matchAll(/^\s*node-version:\s*['"]?(\d+)/gm)].map((m) => Number(m[1])))];
}

/** CI 用的 Node 主版本。檔讀不到、沒有寫版本或寫了不只一種時丟出例外。 */
export function ciNodeMajor(root) {
  const majors = nodeMajorsIn(readFileSync(path.join(root, CI_WORKFLOW), 'utf8'));
  if (majors.length !== 1) throw new Error(`${CI_WORKFLOW} 的 node-version 必須剛好一種，現在是 ${majors.length === 0 ? '沒有' : majors.join('、')}`);
  return majors[0];
}

/**
 * 這個行程的 Node 和 CI 的主版本相同時回 null，不同或查不出 CI 的版本時回要印出的幾行說明。
 * `version` 是 process.versions.node 的格式（沒有 v），測試可替換。
 */
export function nodeVersionProblem(root, version = process.versions.node) {
  let wanted;
  try {
    wanted = ciNodeMajor(root);
  } catch (error) {
    return [`Node 版本檢查：查不出 CI 用的版本（${error.message}）。不得當成通過。`];
  }
  const major = Number(String(version).split('.')[0]);
  if (major === wanted) return null;
  return [
    `Node 版本檢查：這次實際用的是 Node ${version}，CI 用 Node ${wanted}。不得用這一輪的結果當成驗證通過。`,
    `scripts/verify.sh 會把 /opt/homebrew/bin、/usr/local/bin 排到 PATH 最前面，只在自己的 PATH 前面加 Node ${wanted} 沒有用。`,
    `做法見 docs/agents/environment.md「開發環境」：讓這兩個目錄的其中一個先找到 Node ${wanted} 的 node、npm、npx。`,
  ];
}
