import { openPgliteMovableEnv } from '@/lib/movables/movable-test-env';
import { describeHostedListingRead } from './hosted-read-suite';

describeHostedListingRead('屋主唯讀業者在自己物件上的刊登（PGlite）', openPgliteMovableEnv);
