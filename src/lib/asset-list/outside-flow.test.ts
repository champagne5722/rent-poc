import { openPgliteMovableEnv } from '@/lib/movables/movable-test-env';
import { describeOutsideFlow } from './outside-flow-suite';

describeOutsideFlow('別的組織造成的流動狀況（PGlite）', openPgliteMovableEnv);
