// 自動啟動補示範資料（#1340）。由 .github/workflows/ci-deploy.yml 的 refill 工作呼叫，用法與條件見 docs/deployment.md 的「驗收資料不會用完」。
//
//   node scripts/ci/demo-refill.mjs
//
// 部署後驗收（demo-acceptance.mjs）數到驗收資料剩下不到下限時，輸出 refill=true；ci-deploy 的 refill 工作才會執行這支腳本。
// 做法和 auto-deploy-demo.mjs 啟動 ci-deploy 相同：用 workflow_dispatch 啟動 demo-backfill.yml，ref 是 demo。
// 不改補資料的身分條件（demo 分支加 workflow_dispatch）、不改雲端權限、不改補資料 workflow 的觸發方式。
// 補資料之後接著跑的驗收沒有 refill 工作，所以不會再啟動補資料。
// 「已有一次」包含排隊、執行中，以及被併發群組擋住的 pending、waiting、requested。
// 輸出只有類別（started、running、not-demo、failed）。repo 是公開的，GitHub 的錯誤原文不印出。
import { pathToFileURL } from 'node:url';
import { ghApi, safeReason } from './auto-deploy-demo.mjs';

const WORKFLOW = 'demo-backfill.yml';
export const ACTIVE_STATUSES = ['queued', 'in_progress', 'pending', 'waiting', 'requested'];

/** 回傳 'started'、'running'（已有一次排隊或執行中，不重複啟動）、'not-demo'（不在 demo 分支）或 'failed'。 */
export async function startRefill({ env, api, log = console.error }) {
  if (env.REF !== 'refs/heads/demo') {
    log('補示範資料：不在 demo 分支，不啟動');
    return 'not-demo';
  }
  const repo = env.REPO;
  try {
    // 被併發群組擋住的執行，狀態是 pending、waiting 或 requested；只查 queued 與 in_progress 會漏掉，造成重複啟動（#1340）
    for (const status of ACTIVE_STATUSES) {
      const { workflow_runs: runs } = await api(`repos/${repo}/actions/workflows/${WORKFLOW}/runs?branch=demo&event=workflow_dispatch&status=${status}&per_page=1`);
      if (runs.length > 0) {
        log('補示範資料：已有一次在排隊或執行，不重複啟動');
        return 'running';
      }
    }
    await api(`repos/${repo}/actions/workflows/${WORKFLOW}/dispatches`, { ref: 'demo' });
    log('補示範資料：已啟動一次');
    return 'started';
  } catch (error) {
    log(`補示範資料：啟動失敗，${safeReason(error)}`);
    return 'failed';
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await startRefill({ env: process.env, api: async (path, body) => ghApi(path, body) });
  console.log(`refill=${result}`);
  if (result === 'failed') {
    console.error('::error::自動啟動補示範資料失敗');
    process.exitCode = 1;
  }
}
