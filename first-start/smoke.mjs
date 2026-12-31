// AgentOS, started the way a new person starts it: installed from the download, an empty data folder, nothing set up.
// Runs on a real Windows or Linux machine (GitHub's, through .github/workflows/first-start.yml) and on a Mac.
// It answers five things: does the window come up, does the background service answer, does the first screen show,
// does the claude program inside start on this system, and does an added login share the folder of all conversations
// (a link that Windows makes in its own way). No model is called and nothing is signed in.
//
// Usage: SMOKE_APP=<the installed AgentOS program> node first-start/smoke.mjs <folder for the screenshot>
//          EXPECT_SIGNIN_SCREEN=1   also require the public build’s Claude sign-in screen
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// (in AgentOS's own source it starts without an icon in this Mac's Dock: tests/quiet.mjs; on GitHub's machines as it is)
const quiet = new URL('../../tests/quiet.mjs', import.meta.url);
const { _electron } = await import(fs.existsSync(quiet) ? quiet.href : 'playwright-core');

const APP = process.env.SMOKE_APP;
const OUT = path.resolve(process.argv[2] || 'out');
if (!APP || !fs.existsSync(APP)) {
  console.error(`SMOKE_APP must point at the installed AgentOS program (got: ${APP ?? 'nothing'})`);
  process.exit(2);
}
fs.mkdirSync(OUT, { recursive: true });

let failed = 0;
const ok = (name, pass, extra = '') => { if (!pass) failed++; console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${extra ? ' · ' + extra : ''}`); };
/** Asks again until the answer is there (a page function that returns a promise must be awaited here, not in the page). */
async function until(ask, ms, every = 500) {
  const end = Date.now() + ms;
  for (;;) {
    try { const v = await ask(); if (v) return v; } catch { /* not ready yet */ }
    if (Date.now() > end) return null;
    await new Promise((r) => setTimeout(r, every));
  }
}

// its own new data folder: never a real one, and nothing of this machine's Claude or Codex logins
const DATA = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agentos-first-')));
const env = Object.fromEntries(Object.entries({
  ...process.env,
  AGENTOS_DATA: DATA,
  AGENTOS_NO_LOGIN_ITEM: '1',
  AGENTOS_QUIET_WINDOWS: '1',
  AGENTOS_CLAUDE_HOME: path.join(DATA, 'claude-home'),
  AGENTOS_ACCOUNTS_ROOT: path.join(DATA, 'claude-accounts'),
  AGENTOS_CODEX_ACCOUNTS_ROOT: path.join(DATA, 'codex-accounts'),
  CODEX_HOME: path.join(DATA, 'codex-home'),
}).filter(([k]) => k !== 'ELECTRON_RUN_AS_NODE'));
fs.mkdirSync(env.CODEX_HOME);

console.log(`${os.type()} ${os.release()} · ${os.arch()} · ${path.basename(APP)}`);

// 1 · the claude program inside the package starts on this system (it is a large program of its own)
const resources = process.platform === 'darwin' ? path.resolve(path.dirname(APP), '..', 'Resources') : path.join(path.dirname(fs.realpathSync(APP)), 'resources');
const scope = path.join(resources, 'app', 'node_modules', '@anthropic-ai');
const claude = fs.existsSync(scope)
  ? fs.readdirSync(scope).map((d) => path.join(scope, d, process.platform === 'win32' ? 'claude.exe' : 'claude')).filter((p) => fs.existsSync(p))
  : [];
if (!claude.length) ok('the claude program is inside the package', false, `nothing under ${scope}`);
for (const exe of claude) {
  const r = spawnSync(exe, ['--version'], { encoding: 'utf8', timeout: 60_000 });
  const said = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim().split('\n')[0];
  // a package for Linux carries two (for glibc and for musl systems): the one that is not this system's may not start
  const other = claude.length > 1 && r.status !== 0;
  if (other) console.log(`     ${path.basename(path.dirname(exe))}: not this system's (${said.slice(0, 80) || r.error?.code || 'did not start'})`);
  else ok(`the claude program starts (${path.basename(path.dirname(exe))})`, r.status === 0, said.slice(0, 80));
}
if (claude.length > 1 && !claude.some((exe) => spawnSync(exe, ['--version'], { timeout: 60_000 }).status === 0)) ok('one of the claude programs starts on this system', false);

// 2 · the app
let app;
let page;
let version;
const start = async () => {
  app = await _electron.launch({ executablePath: APP, env, timeout: 120_000 });
  page = await app.firstWindow({ timeout: 120_000 });
};
const stop = async () => {
  await page.evaluate(() => window.sb.call('service.stop')).catch(() => {});
  await app.close().catch(() => {});
  app = null;
  await new Promise((r) => setTimeout(r, 3000));
};
const since = (v, from) => { const n = (x) => String(x ?? '0').split('.').reduce((a, b) => a * 1000 + Number(b), 0); return n(v) >= n(from); };
try {
  await start();
  const shown = await until(() => page.$('.wall, .company, .welcome, .topbar'), 90_000);
  ok('the window comes up', !!shown);

  const answers = await until(() => page.evaluate(() => window.sb.call('state.get').then((r) => !!r?.ok)), 90_000);
  ok('the background service answers', !!answers);

  if (answers) {
    const s = await page.evaluate(() => window.sb.call('state.get').then((r) => ({ auth: r.result.settings.claudeAuth, mode: r.result.settings.defaultPermissionMode, accounts: r.result.accounts.length })));
    console.log(`     claude runs on: ${s.auth} · new agents start in: ${s.mode} · accounts: ${s.accounts}`);
    version = await page.evaluate(() => window.sb.call('auth.status').then((r) => r.result).catch(() => null));
    if (version) console.log(`     version ${version.version} · ${version.channel} build`);
  }

  // the start screen of an app with no agents yet: both builds offer Claude sign-in, or the first agent if signed in. An empty box is the moment before the app knows which.
  const first = await until(() => page.evaluate(() => {
    const box = document.querySelector('.empty-wall');
    const words = box?.textContent?.replace(/\s+/g, ' ').trim();
    return words ? { h1: box.querySelector('h1')?.textContent?.trim() ?? '', words: words.slice(0, 70), key: !!box.querySelector('input') } : null;
  }), 30_000);
  ok('the start screen shows', !!first, first ? `“${first.h1 || first.words}”` : 'no start screen after 30 s');
  // (from 0.16.87 on one screen for both: "Connect Claude" and "Connect ChatGPT", once the app knows that nobody is signed in; before, its headline said "Sign in to Claude")
  if (process.env.EXPECT_SIGNIN_SCREEN === '1') {
    const offers = () => page.evaluate(() => [document.querySelector('.empty-wall h1')?.textContent?.trim() ?? '', ...[...document.querySelectorAll('.empty-wall .quick-action > span')].map((b) => b.firstChild?.textContent + (b.childNodes[1]?.nodeType === 3 ? b.childNodes[1].textContent : ''))]);
    const signIn = !first?.key && (await until(async () => (await offers()).some((t) => t === 'Sign in to Claude' || t === 'Connect Claude'), 60_000));
    ok('it offers Claude sign-in', !!signIn, signIn ? '' : `it offers: ${(await offers()).join(' | ')}`);
  }
  // Optional check for older published installers.
  if (process.env.EXPECT_KEY_SCREEN === '1') ok('it asks for a Claude key (the legacy build)', !!first && first.h1 === 'Connect Claude' && first.key);

  await page.screenshot({ path: path.join(OUT, `first-start-${process.platform}.png`) }).catch(() => {});

  // 3 · (0.16.79) an added Claude login shares the folder of all conversations: by a link from its first moment on (Windows: a
  // junction), and one that kept its conversations to itself (older versions, on a new computer) gives them there at the next start
  if (answers && since(version?.version, '0.16.79')) {
    const made = await page.evaluate(() => window.sb.call('accounts.create', { name: 'Second', kind: 'claude-login' }));
    const own = made?.ok && made.result?.configDir ? path.join(made.result.configDir, 'projects') : null;
    const all = path.join(env.AGENTOS_CLAUDE_HOME, 'projects');
    const linked = () => { try { return fs.lstatSync(own).isSymbolicLink() && fs.realpathSync(own) === fs.realpathSync(all); } catch { return false; } };
    ok('an added login shares the folder of all conversations', !!own && linked(), own ? '' : JSON.stringify(made)?.slice(0, 200));
    if (own) {
      await stop();
      if (linked()) fs.unlinkSync(own);
      fs.mkdirSync(path.join(own, 'demo'), { recursive: true });
      fs.writeFileSync(path.join(own, 'demo', 'one.jsonl'), '{}\n');
      await start();
      await until(() => page.evaluate(() => window.sb.call('state.get').then((r) => !!r?.ok)), 90_000);
      ok('a login that kept its conversations to itself gives them to the shared folder', !!(await until(() => linked() && fs.existsSync(path.join(all, 'demo', 'one.jsonl')), 20_000)),
        `link ${linked()} · in the shared folder ${fs.existsSync(path.join(all, 'demo', 'one.jsonl'))}`);
    }
  }
  await stop();
} catch (e) {
  ok('the app starts', false, String(e?.message ?? e).split('\n')[0].slice(0, 300));
  if (page) await page.screenshot({ path: path.join(OUT, `first-start-failed-${process.platform}.png`) }).catch(() => {});
} finally {
  if (app) await app.close().catch(() => {});
}

console.log(`\n${failed ? 'FAILED' : 'STARTS'} on ${os.type()} · ${failed} failed`);
process.exit(failed ? 1 : 0);
