import { openPgliteMovableEnv } from '@/lib/movables/movable-test-env';
import { describeSubleaseOwnerRead } from './owner-read-suite';

describeSubleaseOwnerRead('屋主讀轉租通知的四項（PGlite）', openPgliteMovableEnv);
