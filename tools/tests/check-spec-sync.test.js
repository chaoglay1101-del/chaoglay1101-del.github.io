// 規格書同步檢查（CI 用）。執行：npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkSpecSync, findSkipReason, isCode, parseVersion } from '../_check_spec_sync.mjs';

const base = { spec_version: '1.5' };

test('只改文件或測試時不用同步', () => {
  for (const file of ['README.md', 'AGENTS.md', 'CLAUDE.md', '.claude/skills/sync-spec/SKILL.md', 'tools/tests/a.test.js', 'assets/pdf/Chao_YuChen_CV_EN.pdf', 'tools/_en_keys.json', '.gitattributes']) {
    assert.equal(isCode(file), false, file);
  }
  for (const file of ['index.html', 'assets/js/main.js', 'assets/js/i18n.js', 'tools/_verify_html.py', '.github/workflows/checks.yml', 'robots.txt']) {
    assert.equal(isCode(file), true, file);
  }
  assert.equal(checkSpecSync({ changed: ['README.md', 'tools/tests/x.test.js'], base, head: base }).ok, true);
});

test('改了程式碼，版本沒加也沒寫原因就失敗', () => {
  const result = checkSpecSync({ changed: ['worker/index.js'], base, head: base });
  assert.equal(result.ok, false);
  assert.match(result.message, /worker\/index\.js/);
  assert.match(result.message, /PR 說明/);
});

test('版本號往上加就通過，不能倒退', () => {
  assert.equal(checkSpecSync({ changed: ['worker/index.js', 'spec-sync.json'], base, head: { spec_version: '1.6' } }).ok, true);
  assert.equal(checkSpecSync({ changed: ['src/a.astro', 'spec-sync.json'], base, head: { spec_version: '2.0' } }).ok, true);
  assert.equal(checkSpecSync({ changed: ['src/a.astro', 'spec-sync.json'], base, head: { spec_version: '1.4' } }).ok, false);
  assert.equal(checkSpecSync({ changed: ['src/a.astro', 'spec-sync.json'], base: { spec_version: '1.9' }, head: { spec_version: '1.10' } }).ok, true);
  // 版本倒退時，寫了原因也不行
  assert.equal(checkSpecSync({ changed: ['src/a.astro'], base, head: { spec_version: '1.4' }, notes: ['規格書不受影響：x'] }).ok, false);
});

test('規格書不受影響時，版本不變，原因寫在 PR 說明或 commit 訊息', () => {
  const ok = (notes) => checkSpecSync({ changed: ['index.html'], base, head: base, notes }).ok;
  assert.equal(ok(['## 目標\n\n規格書不受影響：只修正首頁錯字']), true);
  assert.equal(ok(['', '修正錯字\n\n規格書不受影響：只修正首頁錯字\n']), true);
  // agent-hub PR 說明的寫法
  assert.equal(ok(['規格書：不受影響：只改一句文案']), true);
  assert.equal(ok(['- **規格書不受影響：** 只改一句文案']), true);
  // 沒寫原因、或只在句子中間提到
  assert.equal(ok(['規格書不受影響：']), false);
  assert.equal(ok(['這次規格書不受影響：x']), false);
  assert.equal(ok([]), false);
});

test('findSkipReason 取出原因', () => {
  assert.equal(findSkipReason(['a\n規格書不受影響：只改文案\nb']), '只改文案');
  assert.equal(findSkipReason(['規格書：不受影響：測試']), '測試');
  assert.equal(findSkipReason(['規格書已更新到 v1.7']), null);
});

test('版本號格式與第一次加入', () => {
  assert.deepEqual(parseVersion('1.12'), [1, 12]);
  assert.equal(parseVersion('v1.5'), null);
  assert.equal(checkSpecSync({ changed: ['worker/index.js', 'spec-sync.json'], base, head: { spec_version: 'v1.6' } }).ok, false);
  assert.equal(checkSpecSync({ changed: ['worker/index.js', 'spec-sync.json'], base: null, head: { spec_version: '1.6' } }).ok, true);
  assert.equal(checkSpecSync({ changed: ['worker/index.js'], base: null, head: null }).ok, false);
});

function pushFixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'site-spec-sync-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const write = (file, contents) => writeFileSync(join(cwd, file), contents);
  const commit = (message) => {
    git('add', '-A');
    git('commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  };
  const version = (value) => write('spec-sync.json', JSON.stringify({ spec_version: value }));
  const script = fileURLToPath(new URL('../_check_spec_sync.mjs', import.meta.url));
  git('init', '-qb', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  version('1.5');
  const before = commit('initial spec');
  const check = (event, ref = 'HEAD^1', eventName = 'push') => {
    const env = { ...process.env, PR_BODY: '', GITHUB_EVENT_NAME: eventName };
    delete env.GITHUB_EVENT_PATH;
    if (event) {
      env.GITHUB_EVENT_PATH = join(cwd, '.git', 'event.json');
      writeFileSync(env.GITHUB_EVENT_PATH, JSON.stringify(event));
    }
    const result = spawnSync(process.execPath, [script, ref], { cwd, env, encoding: 'utf8' });
    assert.ifError(result.error);
    assert.equal(result.stderr, '');
    return result;
  };
  return { before, check, commit, git, version, write };
}

test('多個 commit 一起推送時，前面的程式碼變更也要同步', (t) => {
  const { before, check, commit, write } = pushFixture(t);
  write('app.js', '// code');
  commit('change code');
  write('README.md', 'docs');
  commit('change docs');
  const result = check({ before });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /app\.js/);
});

test('多個 commit 一起推送時，可以讀到前面的免同步理由', (t) => {
  const { before, check, commit, write } = pushFixture(t);
  write('app.js', '// code');
  commit('change code\n\n規格書不受影響：修正錯字');
  write('style.css', '/* style */');
  commit('change style');
  const result = check({ before });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /修正錯字/);
});

test('基準版本取自推送前的 spec-sync.json', (t) => {
  const { before, check, commit, version, write } = pushFixture(t);
  version('1.6');
  commit('bump spec');
  write('app.js', '// code');
  commit('change code');
  const result = check({ before });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /1\.5.*1\.6/);
});

test('沒有可用的推送事件基準時沿用 HEAD^1', (t) => {
  const { before, check, commit, write } = pushFixture(t);
  write('app.js', '// code');
  commit('change code');
  write('README.md', 'docs');
  commit('change docs');
  for (const event of [undefined, {}, { before: '0'.repeat(40) }, { before: 'a'.repeat(40) }]) {
    assert.equal(check(event).status, 0);
  }
  assert.equal(check({ before }, 'HEAD^1', 'pull_request').status, 0);
  assert.equal(check({ before: '0'.repeat(40) }, before, 'pull_request').status, 1);
});

test('含有先前直接推送變更的 PR 合併仍須檢查', (t) => {
  const { before, check, commit, git, write } = pushFixture(t);
  write('app.js', '// code');
  const parent = commit('change code directly');
  git('checkout', '-qb', 'topic');
  write('README.md', 'docs');
  commit('change docs in PR');
  git('checkout', '-q', 'main');
  git('merge', '--no-ff', '-qm', 'Merge pull request #1', 'topic');
  assert.equal(check({ before: parent }).status, 0);
  assert.equal(check({ before }).status, 1);
});
