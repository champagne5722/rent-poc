import { describeAssetInventory } from './inventory-suite';
import { openPgliteMovableEnv } from './movable-test-env';

describeAssetInventory('資產清冊（PGlite）', openPgliteMovableEnv);
