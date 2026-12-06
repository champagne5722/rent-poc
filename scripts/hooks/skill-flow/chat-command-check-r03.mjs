// 上線前試跑用的檢查模組（#672）：node scripts/hooks/skill-flow/trial-run.mjs --check scripts/hooks/skill-flow/chat-command-check-r03.mjs
import { createChatCommandCheck } from './chat-command-check.mjs';

export default createChatCommandCheck();
