// 外送動作佇列（org.outbox）。
import { newUlid } from '../ulid';
import type { CaseScopedRead, OrgTableCase, RlsRegistration } from './types';

const orgTables: Record<string, OrgTableCase> = {
  'org.outbox': {
    async seed(tx, orgId) {
      const id = newUlid();
      await tx.query(
        `INSERT INTO org.outbox (id, org_id, action, subject_type, subject_id, status)
         VALUES ($1, $2, 'void_sign_task', 'contract', $3, 'pending')`,
        [id, orgId, newUlid()],
      );
      return id;
    },
  },
};

const caseScopedReads: Record<string, CaseScopedRead> = {
  'org.outbox': { readableBy: [], note: '外送動作佇列。屬於案件的列記下案件編號（#1594），案件交出去之後對前一手關上。案件成員一律讀不到' },
};

export const outboxRls: RlsRegistration = { orgTables, caseScopedReads };
