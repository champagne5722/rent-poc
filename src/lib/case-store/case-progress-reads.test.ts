import { openPgliteMovableEnv } from '@/lib/movables/movable-test-env';
import { describeCaseProgressReads } from './case-progress-reads-suite';

// PGlite 版。真實 PostgreSQL 版在 case-progress-reads.pg.test.ts。
describeCaseProgressReads('案件成員與主辦組織讀到同一個到簽約的進度（PGlite）', openPgliteMovableEnv);
