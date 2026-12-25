import { openPgliteMovableEnv } from '@/lib/movables/movable-test-env';
import { describeOwnerReceiptReads } from './receipt-reads-suite';

// PGlite 版。真實 PostgreSQL 版在 receipt-reads.pg.test.ts。
describeOwnerReceiptReads('屋主讀業者登錄的入帳（PGlite）', openPgliteMovableEnv);
