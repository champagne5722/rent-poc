import { describeMovableCrossOrg } from './cross-org-suite';
import { openPgliteMovableEnv } from './movable-test-env';

describeMovableCrossOrg('動產的兩個跨組織唯讀入口（PGlite）', openPgliteMovableEnv);
