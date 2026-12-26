// #1688 的測試：圖冊來源的摘要值。知識庫的建置與發佈前的檢查用同一個算法。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { atlasDigest } from './atlas-digest.mjs';

test('#1688 摘要值：說明檔、頁面或任何一張 PNG 變了就不同；其他檔不影響', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-digest-'));
  const write = (f, t) => fs.writeFileSync(path.join(dir, f), t);
  fs.mkdirSync(path.join(dir, 'diagrams'));
  write('README.md', 'a');
  write('index.html', 'b');
  write('diagrams/x.png', 'c');
  const seen = [atlasDigest(dir)];
  write('diagrams/x.html', '來源檔');
  assert.equal(atlasDigest(dir), seen[0]);
  for (const f of ['README.md', 'index.html', 'diagrams/x.png', 'diagrams/y.png']) {
    write(f, '改了');
    const d = atlasDigest(dir);
    assert.ok(!seen.includes(d), f);
    seen.push(d);
  }
});
