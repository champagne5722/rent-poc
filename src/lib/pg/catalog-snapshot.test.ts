import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { diffSnapshots, judgeDifferences, stripSqlComments, takeCatalogSnapshot, valueDigest } from './catalog-snapshot';

// 系統目錄快照與比對（ADR-0111 決議 2）。seam 是匯出的函式：在小的資料庫上改一件事，確認比對看得到它。

const SETUP = `
  CREATE ROLE owner_a; CREATE ROLE reader_a;
  CREATE SCHEMA s;
  CREATE TABLE s.t (id int PRIMARY KEY, n text NOT NULL DEFAULT 'x', kind text CONSTRAINT t_kind CHECK (kind IN ('a', 'b')), at timestamptz DEFAULT now());
  CREATE INDEX t_n ON s.t (n);
  ALTER TABLE s.t ENABLE ROW LEVEL SECURITY;
  CREATE POLICY p ON s.t USING (n = 'x');
  CREATE FUNCTION s.f() RETURNS trigger LANGUAGE plpgsql SET search_path = s, pg_temp AS $$ BEGIN
    -- 原因甲
    RETURN NEW; END $$;
  CREATE TRIGGER g BEFORE INSERT ON s.t FOR EACH ROW EXECUTE FUNCTION s.f();
  INSERT INTO s.t (id, kind) VALUES (1, 'a');
  CREATE TYPE s.pair AS (a int, b text);
  CREATE SEQUENCE s.q;
`;

let base: PGlite;
beforeAll(async () => {
  base = new PGlite();
  await base.exec(SETUP);
});
afterAll(() => base.close());

async function diffAfter(sql: string) {
  const copy = await base.clone();
  try {
    const before = await takeCatalogSnapshot(copy);
    await copy.exec(sql);
    return diffSnapshots(before, await takeCatalogSnapshot(copy));
  } finally {
    await copy.close();
  }
}

describe('系統目錄快照', () => {
  it('沒有改動時沒有差異', async () => {
    expect((await diffAfter('SELECT 1')).map((d) => d.key)).toEqual([]);
  });

  it.each([
    ['刪除表', 'DROP TABLE s.t', 'removed', 'table s.t'],
    ['欄位的預設值', "ALTER TABLE s.t ALTER n SET DEFAULT 'y'", 'changed', 'column s.t.n'],
    ['欄位可以為空', 'ALTER TABLE s.t ALTER n DROP NOT NULL', 'changed', 'column s.t.n'],
    ['約束的內容', "ALTER TABLE s.t DROP CONSTRAINT t_kind, ADD CONSTRAINT t_kind CHECK (kind IN ('a', 'b', 'c'))", 'changed', 'constraint s.t.t_kind'],
    ['索引', 'DROP INDEX s.t_n', 'removed', 'index s.t_n'],
    ['隔離開關', 'ALTER TABLE s.t FORCE ROW LEVEL SECURITY', 'changed', 'table s.t'],
    ['隔離政策', 'ALTER POLICY p ON s.t USING (true)', 'changed', 'policy s.t.p'],
    ['表的權限', 'GRANT SELECT ON s.t TO reader_a', 'changed', 'table s.t'],
    ['欄位的權限', 'GRANT UPDATE (n) ON s.t TO reader_a', 'changed', 'column s.t.n'],
    ['擁有者', 'ALTER TABLE s.t OWNER TO owner_a', 'changed', 'table s.t'],
    ['觸發器停用', 'ALTER TABLE s.t DISABLE TRIGGER g', 'changed', 'trigger s.t.g'],
    ['函式的本體', "CREATE OR REPLACE FUNCTION s.f() RETURNS trigger LANGUAGE plpgsql SET search_path = s, pg_temp AS $$ BEGIN RETURN NULL; END $$", 'changed', 'function s.f()'],
    ['函式的設定', 'ALTER FUNCTION s.f() SECURITY DEFINER', 'changed', 'function s.f()'],
    ['函式的執行權限', 'REVOKE EXECUTE ON FUNCTION s.f() FROM PUBLIC', 'changed', 'function s.f()'],
    ['預設權限', 'ALTER DEFAULT PRIVILEGES IN SCHEMA s GRANT SELECT ON TABLES TO reader_a', 'added', 'default-acl postgres s r'],
    ['schema 的權限', 'GRANT USAGE ON SCHEMA s TO reader_a', 'changed', 'schema s'],
    ['角色的屬性', 'ALTER ROLE reader_a BYPASSRLS', 'changed', 'role reader_a'],
    ['角色的成員關係', 'GRANT owner_a TO reader_a', 'added', 'membership owner_a to reader_a'],
    ['平台預設資料', "UPDATE s.t SET kind = 'b'", 'changed', 'data s.t'],
    ['複合型別的欄位', 'ALTER TYPE s.pair ALTER ATTRIBUTE a TYPE bigint', 'changed', 'column s.pair.a'],
    ['序列的參數', 'ALTER SEQUENCE s.q INCREMENT 5', 'changed', 'sequence-parameters s.q'],
    ['內建角色的授予', 'GRANT pg_read_all_data TO reader_a', 'added', 'membership pg_read_all_data to reader_a'],
    ['資料庫層級的權限', 'DO $x$ BEGIN EXECUTE format($y$GRANT CREATE ON DATABASE %I TO reader_a$y$, current_database()); END $x$', 'changed', 'database'],
    ['view 的查詢', 'CREATE VIEW s.v AS SELECT id FROM s.t', 'added', 'view s.v'],
  ])('%s的改動比對得到', async (_name, sql, change, key) => {
    expect(await diffAfter(sql)).toContainEqual(expect.objectContaining({ change, key }));
  });

  it('函式只差註解時標成註解差異', async () => {
    const diffs = await diffAfter(
      'CREATE OR REPLACE FUNCTION s.f() RETURNS trigger LANGUAGE plpgsql SET search_path = s, pg_temp AS $$ BEGIN\n    -- 原因乙\n    RETURN NEW; END $$',
    );
    expect(diffs.map((d) => [d.change, d.key])).toEqual([['comment', 'function s.f()']]);
  });
});

describe('建庫時隨機產生的密值', () => {
  const SECRET = 'a1b2c3d4'.repeat(9);
  const withSecret = async (secret: string) => {
    const copy = await base.clone();
    try {
      await copy.exec(`CREATE SCHEMA control; CREATE TABLE control.listing_location_secret (id boolean PRIMARY KEY DEFAULT true, secret text NOT NULL)`);
      await copy.query('INSERT INTO control.listing_location_secret (secret) VALUES ($1)', [secret]);
      return await takeCatalogSnapshot(copy);
    } finally {
      await copy.close();
    }
  };

  it('快照不含密值，只記有一列與長度，所以兩次建庫相同', async () => {
    const first = await withSecret(SECRET);
    expect(JSON.stringify(first)).not.toContain(SECRET);
    expect(first['data control.listing_location_secret']).toBe('{"id":true,"secret":"<隨機 72 字元>"}');
    expect(first['column control.listing_location_secret.secret']).toContain('text');
    expect(diffSnapshots(first, await withSecret('9'.repeat(72)))).toEqual([]);
  });

  it('長度不同時比對得到', async () => {
    const diffs = diffSnapshots(await withSecret(SECRET), await withSecret('9'.repeat(64)));
    expect(diffs.map((d) => d.key)).toEqual(['data control.listing_location_secret']);
  });
});

describe('移除 SQL 註解', () => {
  it('保留字串、識別字與巢狀字串裡的連字號', () => {
    expect(stripSqlComments(`a -- 甲\n  -- 整行\nb '--x''  --' "--y" $q$ --z $q$ /* 乙 /* 丙 */ */c`)).toBe(`a\nb '--x''  --' "--y" $q$ --z $q$ c`);
  });
});

describe('白名單', () => {
  const diffs = diffSnapshots({ a: '1', b: '1', c: '1' }, { b: '2', c: '1', d: '1' });

  it('差異全部在名單內時通過', () => {
    expect(
      judgeDifferences(diffs, [{ rule: 'C1', reason: '理由', removed: ['a'], added: ['d'], changed: { b: valueDigest('2') } }]),
    ).toEqual({ unexpected: [], unused: [] });
  });

  it('名單外的差異，與內容和名單不符的改動，都不通過', () => {
    const judged = judgeDifferences(diffs, [{ rule: 'C1', reason: '理由', removed: ['a'], changed: { b: valueDigest('3') } }]);
    expect(judged.unexpected.map((d) => d.key)).toEqual(['b', 'd']);
  });

  it('名單上沒有發生的項目要列出來', () => {
    const judged = judgeDifferences(diffs, [{ rule: 'C1', reason: '理由', removed: ['a', 'z'], added: ['d'], changed: { b: valueDigest('2') } }]);
    expect(judged.unused).toEqual(['C1 removed z']);
  });
});
