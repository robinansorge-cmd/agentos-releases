// AgentOS updates itself, for real: the version people have is installed and opened the way they have it, it finds the newer one by
// itself, "Restart to update" is pressed, and the newer one opens again with the same agents. Whoever installed AgentOS once gets
// every later version this way and no other, so a version that cannot be reached like this must never go out.
// It runs on GitHub's own Windows, Linux and Mac machines only (.github/workflows/first-start.yml): what opens after an update opens on
// the real data folder of whoever sits there.
//
// Usage: OLD_APP=<the installed older AgentOS> NEW_FILES=<folder with the newer release's files> node first-start/update.mjs <folder for pictures>
//          The newer release may still be hidden (a pre-release): the older app asks GitHub for the latest version and is answered from
//          that folder. Nothing in the app is changed for it, its signature stays whole.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { _electron } from 'playwright-core';

if (process.env.GITHUB_ACTIONS !== 'true') {
  console.error('Only on GitHub’s machines: after the update AgentOS opens on the real data folder of this computer.');
  process.exit(2);
}
const OLD = process.env.OLD_APP;
const FILES = path.resolve(process.env.NEW_FILES || 'dl-new');
const OUT = path.resolve(process.argv[2] || 'out');
const { platform } = process;
if (!OLD || !fs.existsSync(OLD)) { console.error(`OLD_APP must point at the installed AgentOS (got: ${OLD ?? 'nothing'})`); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });

let failed = 0;
/** `wrong`: said only when it is not so */
const ok = (name, pass, wrong = '') => { if (!pass) failed++; console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${!pass && wrong ? ' · ' + wrong : ''}`); return pass; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(ask, ms, every = 500) {
  const end = Date.now() + ms;
  for (;;) {
    try { const v = await ask(); if (v) return v; } catch { /* not yet */ }
    if (Date.now() > end) return null;
    await sleep(every);
  }
}

// ── the newer release, as GitHub would hand it out ───────────────────────────────────────────────────────────────
const feed = { darwin: 'latest-mac.yml', win32: 'latest.yml', linux: 'latest-linux.yml' }[platform];
const NEW = /^version: (\S+)/m.exec(fs.readFileSync(path.join(FILES, feed), 'utf8'))[1];
const TAG = `v${NEW}`;
const asked = [];
const server = http.createServer((req, res) => {
  const name = path.basename(decodeURIComponent(new URL(req.url, 'http://x').pathname));
  asked.push(name);
  if (name === 'releases.atom') {
    res.writeHead(200, { 'Content-Type': 'application/atom+xml' });
    return res.end(`<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom"><entry><id>${TAG}</id><link rel="alternate" type="text/html" href="https://github.com/x/y/releases/tag/${TAG}"/><title>AgentOS ${NEW}</title><content type="html">New.</content></entry></feed>`);
  }
  if (name === 'latest') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ tag_name: TAG })); }
  const file = path.join(FILES, name);
  if (!fs.existsSync(file)) { res.writeHead(404); return res.end(); }
  const { size } = fs.statSync(file);
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
  const from = range ? Number(range[1]) : 0;
  const to = range && range[2] ? Number(range[2]) : size - 1;
  res.writeHead(range ? 206 : 200, { 'Content-Type': 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Content-Length': to - from + 1, ...(range ? { 'Content-Range': `bytes ${from}-${to}/${size}` } : {}) });
  fs.createReadStream(file, { start: from, end: to }).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const HERE = `http://127.0.0.1:${server.address().port}`;

// ── which version is installed, which one runs ───────────────────────────────────────────────────────────────────
const IS_IMAGE = OLD.endsWith('.AppImage');
/** An AppImage carries its version in its name and gets the new one with the new file; the others are exchanged where they stand. */
const imageNow = () => fs.readdirSync(path.dirname(OLD)).filter((n) => n.endsWith('.AppImage')).map((n) => path.join(path.dirname(OLD), n))[0] ?? null;
const appNow = () => (IS_IMAGE ? imageNow() : OLD);
function versionThere() {
  try {
    if (IS_IMAGE) return /(\d+\.\d+\.\d+)/.exec(path.basename(imageNow()))?.[1] ?? null;
    const resources = platform === 'darwin' ? path.resolve(path.dirname(OLD), '..', 'Resources') : path.join(path.dirname(fs.realpathSync(OLD)), 'resources');
    return JSON.parse(fs.readFileSync(path.join(resources, 'app', 'package.json'), 'utf8')).version;
  } catch { return null; /* it is being exchanged this moment */ }
}
/** The windows' own program (not its helpers, not the service), by process id. */
function running() {
  if (platform === 'win32') {
    const said = execFileSync('powershell', ['-NoProfile', '-Command', "Get-CimInstance Win32_Process -Filter \"Name='AgentOS.exe'\" | ForEach-Object { \"$($_.ProcessId) $($_.CommandLine)\" }"], { encoding: 'utf8' });
    return said.split(/\r?\n/).filter((l) => l.trim() && !/--type=|service\.mjs/.test(l)).map((l) => Number.parseInt(l, 10));
  }
  const name = platform === 'darwin' ? /AgentOS\.app\/Contents\/MacOS\/AgentOS(\s|$)/ : /\/agentos(\s|$)/i;
  return execFileSync('ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8', maxBuffer: 1 << 26 }).split('\n')
    .filter((l) => name.test(l) && !/--type=|service\.mjs|first-start|xvfb-run|\.AppImage(\s|$)/.test(l)).map((l) => Number.parseInt(l, 10));
}

const env = Object.fromEntries(Object.entries({ ...process.env, AGENTOS_NO_LOGIN_ITEM: '1' }).filter(([k]) => k !== 'ELECTRON_RUN_AS_NODE' && k !== 'AGENTOS_DATA'));
const open = async () => {
  const app = await _electron.launch({ executablePath: appNow(), env, timeout: 120_000 });
  const page = await app.firstWindow({ timeout: 120_000 });
  return { app, page };
};
const call = async (page, method, params) => {
  const r = await page.evaluate(([m, p]) => window.sb.call(m, p), [method, params]);
  if (!r?.ok) throw new Error(`${method}: ${r?.error}`);
  return r.result;
};
const shot = (page, name) => page.screenshot({ path: path.join(OUT, `${name}-${platform}-${process.arch}.png`) }).catch(() => {});

const FROM = versionThere();
console.log(`${os.type()} ${os.release()} · ${os.arch()} · ${FROM} → ${NEW}`);
let app; let page;
try {
  // 1 · the older one, with two agents in it
  ({ app, page } = await open());
  await app.evaluate(({ session }, here) => {
    session.fromPartition('electron-updater', { cache: false }).webRequest.onBeforeRequest({ urls: ['https://github.com/*'] }, (d, go) => {
      go({ redirectURL: `${here}/${d.url.split('?')[0].split('/').pop()}` });
    });
  }, HERE);
  ok(`${FROM} opens and its service answers`, !!(await until(() => call(page, 'state.get'), 90_000)));
  const names = ['Checkout flow', 'Termine prüfen'];
  for (const title of names) {
    const made = await call(page, 'pane.create', { kind: 'claude', cwd: os.homedir(), win: 'main' });
    await call(page, 'pane.update', { id: made.id, patch: { title } });
  }
  const before = (await call(page, 'state.get')).panes.map((p) => `${p.id} ${p.title}`).sort();
  ok('two agents stand on its wall', names.every((n) => before.some((b) => b.endsWith(n))), before.join(' · '));

  // 2 · it finds the newer one by itself (it looks ten seconds after its start) and offers it
  const state = () => page.evaluate(() => window.sb.app.updateState());
  let last = null;
  const ready = await until(async () => { last = await state(); return last?.state === 'ready' || last?.state === 'error' ? last : null; }, 240_000);
  ok(`it finds ${NEW} and loads it by itself`, ready?.state === 'ready' && ready.version === NEW, JSON.stringify(last));
  const button = page.getByRole('button', { name: /^Restart/ });
  await until(() => button.isVisible(), 20_000);
  ok('its top bar offers the restart', await button.isVisible());
  await shot(page, 'update-1-offered');
  const old = running();

  // 3 · the press
  const gone = new Promise((r) => app.on('close', r));
  await button.click();
  await Promise.race([gone, sleep(90_000)]);
  app = null;
  ok('the older one quits', !!(await until(() => !running().some((pid) => old.includes(pid)), 60_000)), `still there: ${running().join(', ') || 'nobody'}`);
  ok(`${NEW} is installed in its place`, !!(await until(() => versionThere() === NEW, 240_000)), `there: ${versionThere()}`);
  ok('it opens by itself', !!(await until(() => running().some((pid) => !old.includes(pid)), 120_000)));
  await sleep(8000); // (its window and its service come up)

  // 4 · a look into it: closed the way one closes a window, opened again on the same data
  for (const pid of running()) { try { process.kill(pid); } catch { /* gone by itself */ } }
  await until(() => !running().length, 30_000);
  ({ app, page } = await open());
  const after = await until(async () => { const s = await call(page, 'state.get'); return s.service?.version === NEW ? s : null; }, 120_000);
  ok(`window and service are ${NEW}`, !!after && (await page.evaluate(() => window.sb.app.info())).version === NEW);
  ok('both agents are there with their names', !!after && before.every((b) => after.panes.some((p) => `${p.id} ${p.title}` === b)), after?.panes.map((p) => p.title).join(' · '));
  await until(() => page.$('.wall .pane'), 20_000);
  await shot(page, 'update-2-after');
  await page.evaluate(() => window.sb.call('service.stop')).catch(() => {});
} catch (e) {
  ok('the update goes through', false, String(e?.message ?? e).split('\n')[0].slice(0, 300));
  if (page) await shot(page, 'update-failed');
} finally {
  if (app) await app.close().catch(() => {});
  server.close();
}
console.log(`     asked for: ${[...new Set(asked)].join(' · ') || 'nothing'}`);
console.log(`\n${failed ? 'FAILED' : 'UPDATES'} on ${os.type()} ${os.arch()} · ${failed} failed`);
process.exit(failed ? 1 : 0);
