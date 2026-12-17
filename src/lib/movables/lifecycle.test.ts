import { describeMovableLifecycle } from './lifecycle-suite';
import { openPgliteMovableEnv } from './movable-test-env';

describeMovableLifecycle('動產的持有關係、拆分與汰換（PGlite）', openPgliteMovableEnv);
