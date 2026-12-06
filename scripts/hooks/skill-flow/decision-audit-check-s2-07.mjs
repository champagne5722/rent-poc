// 上線前試跑用的檢查模組（#685）：node scripts/hooks/skill-flow/trial-run.mjs --check scripts/hooks/skill-flow/decision-audit-check-s2-07.mjs
// 試跑沒有 SubagentStop 事件，讀不到子代理回報時記下的摘要值，所以不判斷「報告原樣算出的值」那一項。其餘條件照正式的判斷。
import { createAuditCheck } from './decision-audit-checks.mjs';

export default createAuditCheck({ checkRecorded: false });
