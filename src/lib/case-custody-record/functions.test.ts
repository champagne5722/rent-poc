import { openPgliteMovableEnv } from '../movables/movable-test-env';
import { describeCustodyFunctions } from './functions-suite';

// PGlite 版。真實 PostgreSQL 版在 functions.pg.test.ts。
describeCustodyFunctions('定義者函式的讀取界線（PGlite）', openPgliteMovableEnv);
