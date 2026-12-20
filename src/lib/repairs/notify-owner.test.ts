import { openPgliteMovableEnv } from '@/lib/movables/movable-test-env';
import { describeNotifyRepairToOwner } from './notify-owner-suite';

describeNotifyRepairToOwner('報修通知屋主的函式（PGlite）', openPgliteMovableEnv);
