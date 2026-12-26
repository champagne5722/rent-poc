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
  'org.outbox': { readableBy: [], note: '外送動作佇列。案件編號只在換手之後有值（#1593），用來對前一手關上。案件成員一律讀不到' },
};

export const outboxRls: RlsRegistration = { orgTables, caseScopedReads };
