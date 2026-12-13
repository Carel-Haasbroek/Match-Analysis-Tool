'use strict';
/*
 * Where things go: the vault picked in the top bar, the folder a new session is made in,
 * and the folder exported clips are saved to.
 *
 *   npx electron electron/placetest.js
 *
 * Runs the real window in a sandbox with two vaults - the app's own and a second one that
 * already holds a session and two folders - ffmpeg replaced by the stand-in in fixtures/,
 * and every request to the web refused. Nothing outside the sandbox is read or written.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, BrowserWindow, session, dialog } = require('electron');

const ROOT = path.join(__dirname, '..');
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'vn-placetest-'));
app.setPath('userData', SANDBOX);
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');

/* the second vault: one session (with two notes) and two plain folders */
const SQUAD = path.join(SANDBOX, 'Drive', 'Squad');
fs.mkdirSync(path.join(SQUAD, 'Inherited session'), { recursive: true });
fs.mkdirSync(path.join(SQUAD, 'Comp 2026', 'Day 1'), { recursive: true });
fs.writeFileSync(path.join(SQUAD, 'library.json'), JSON.stringify([
  { key: 'vnotes:inherited.mp4_9', kind: 'file', label: 'inherited.mp4',
    customName: 'Inherited session', noteCount: 2, lastOpened: Date.now() - 3600e3 }
]));
fs.writeFileSync(path.join(SQUAD, 'paths.json'), JSON.stringify({ 'vnotes:inherited.mp4_9': 'Inherited session' }));
const INHERITED = path.join(SQUAD, 'Inherited session', 'session.json');
fs.writeFileSync(INHERITED, JSON.stringify({
  key: 'vnotes:inherited.mp4_9', saved: new Date().toISOString(),
  notes: [{ id: 'i1', time: 1, text: 'from the other coach' }, { id: 'i2', time: 2, text: 'and another' }]
}));
const INHERITED_BYTES = fs.readFileSync(INHERITED);

const VIDEO = path.join(SANDBOX, 'Round_2_Ben.mp4');
fs.copyFileSync(path.join(__dirname, 'fixtures', 'tiny.mp4'), VIDEO);
const OUT = path.join(SANDBOX, 'Managed downloads');
/* two more videos, for a folder choice given up and one made before a restart */
const VIDEO_C = path.join(SANDBOX, 'Given_up.mp4');
const VIDEO_D = path.join(SANDBOX, 'After_restart.mp4');
fs.copyFileSync(VIDEO, VIDEO_C);
fs.copyFileSync(VIDEO, VIDEO_D);
let nextVideo = VIDEO;

const asNode = { ELECTRON_RUN_AS_NODE: '1' };
process.env.VN_TEST_TOOLS = JSON.stringify({
  ffmpeg: { exe: process.execPath, args: [path.join(__dirname, 'fixtures', 'fake-ffmpeg.js')], env: asNode }
});

/* answer the two native pickers this test needs: a folder (the vault) and a video */
dialog.showOpenDialog = async (win, opts) => {
  const props = (opts && opts.properties) || [];
  if (props.indexOf('openDirectory') >= 0) return { canceled: false, filePaths: [SQUAD] };
  return { canceled: false, filePaths: [nextVideo] };
};

require(path.join(ROOT, 'electron', 'main.js'));

let failures = 0;
function check(name, cond, detail){
  if (cond) console.log('  ok   ' + name);
  else { failures++; console.log('  FAIL ' + name + (detail !== undefined ? '  -> ' + JSON.stringify(detail) : '')); }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (win, code) => win.webContents.executeJavaScript(code);
async function waitFor(win, expr, ms){
  const end = Date.now() + ms;
  while (Date.now() < end){ if (await run(win, expr)) return true; await wait(150); }
  return false;
}
function walk(dir){
  let out = [];
  for (const d of fs.readdirSync(dir, { withFileTypes: true })){
    const p = path.join(dir, d.name);
    out = out.concat(d.isDirectory() ? walk(p) : [p]);
  }
  return out;
}
const options = (win, id) => run(win, `[].slice.call(document.getElementById(${JSON.stringify(id)}).options).map(function(o){ return o.value + '=' + o.textContent; })`);
const pick = (win, id, value) => run(win, `(function(){ var s = document.getElementById(${JSON.stringify(id)}); s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
const homeNames = (win) => run(win, `[].slice.call(document.querySelectorAll('#recent-list .recent-label')).map(function(e){ return e.textContent; })`);
const treeNames = (win) => run(win, `[].slice.call(document.querySelectorAll('#sessions-tree .recent-label')).map(function(e){ return e.textContent; })`);
async function answerAsk(win, text){
  await waitFor(win, `document.getElementById('ask-modal').classList.contains('open')`, 3000);
  await run(win, `document.getElementById('ask-input').value = ${JSON.stringify(text)}; document.getElementById('ask-form').requestSubmit()`);
  await wait(600);
}

app.whenReady().then(() => {
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['https://*/*', 'http://*/*'] }, (d, cb) => {
    try { const u = new URL(d.url); if (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost'){ cb({ cancel: true }); return; } } catch (e) {}
    cb({});
  });
  const poll = setInterval(async () => {
    const win = BrowserWindow.getAllWindows()[0];
    if (!win || win.webContents.isLoading()) return;
    clearInterval(poll);
    try {
      await wait(1200);
      await run(win, `window.storage.set('vnotes:prefs', JSON.stringify({ userName: 'Joe', authorId: 'test', downloadDir: ${JSON.stringify(OUT)}, downloadAck: true }))`);
      await run(win, `location.reload()`);
      await wait(2500);

      console.log('\nthe vault picker');
      check('it sits left of Home', await run(win,
        `document.getElementById('vault-switch-wrap').nextElementSibling === document.querySelector('.top-tabs') && !document.getElementById('vault-switch-wrap').classList.contains('hidden')`));
      let opts = await options(win, 'vault-switch');
      check('with one vault it shows that vault and "Add a vault"', opts.length === 2 && /^\+=/.test(opts[1]), opts);

      await pick(win, 'vault-switch', '+');
      await waitFor(win, `document.getElementById('vault-switch').options.length === 4`, 6000);
      opts = await options(win, 'vault-switch');
      check('adding a vault from it gives "All vaults" and both', opts.length === 4 && opts[0].indexOf('*=All vaults') === 0, opts);
      check('All vaults is what it shows', await run(win, `document.getElementById('vault-switch').value`) === '*');
      check('Home lists the other vault\'s session', (await homeNames(win)).indexOf('Inherited session') >= 0, await homeNames(win));

      const squadId = await run(win, `[].slice.call(document.getElementById('vault-switch').options).filter(function(o){ return o.textContent === 'Squad'; })[0].value`);
      const ownId = await run(win, `[].slice.call(document.getElementById('vault-switch').options).filter(function(o){ return o.value !== '*' && o.value !== '+' && o.textContent !== 'Squad'; })[0].value`);

      console.log('\na new session, made in a folder of the vault picked');
      await pick(win, 'vault-switch', squadId);
      await wait(1200);
      check('picking a vault makes it where new sessions go', await run(win, `document.querySelector('.vault-row.is-default .vault-name').textContent`) === 'Squad');
      await run(win, `document.getElementById('new-session-btn').click()`);
      await wait(400);
      opts = await options(win, 'segment-folder');
      check('the Folder list has its folders', opts.some((o) => o.indexOf('Comp 2026=') === 0) && opts.some((o) => o.indexOf('Comp 2026/Day 1=') === 0), opts);
      check('and not its sessions', !opts.some((o) => /Inherited/.test(o)), opts);
      check('and offers a new one', opts.some((o) => o.indexOf('__new_folder__') === 0), opts);
      await pick(win, 'segment-folder', 'Comp 2026/Day 1');
      await run(win, `document.getElementById('segment-file-btn').click()`);
      await waitFor(win, `!document.querySelector('.workspace').classList.contains('hidden') && !!document.getElementById('file-name').textContent`, 8000);
      await wait(1000);
      await run(win, `(function(){
        document.getElementById('mark-btn').click();
        setTimeout(function(){
          document.getElementById('note-text').value = 'Hips too high';
          document.getElementById('save-btn').click();
        }, 400);
      })()`);
      await wait(2000);
      const placed = walk(SQUAD).filter((p) => /notes\..+\.json$|session\.json$/.test(p) && p.indexOf('Inherited') < 0);
      check('its notes are saved inside Comp 2026/Day 1', placed.length === 1 && placed[0].indexOf(path.join('Comp 2026', 'Day 1', '')) > 0, placed.map((p) => path.relative(SQUAD, p)));
      check('the session that was already there is untouched', fs.readFileSync(INHERITED).equals(INHERITED_BYTES));

      console.log('\nwhere clips go');
      await run(win, `document.getElementById('tab-clips').click()`);
      await wait(800);
      opts = await options(win, 'clip-dest');
      check('the downloads folder is the first choice', opts[0].indexOf('dl:=Clips / ') === 0, opts);
      check('the picked vault and its folders are offered', opts.some((o) => o.indexOf('v:' + squadId + '|Comp 2026=') === 0) && opts.some((o) => o.indexOf('v:' + squadId + '|=Top of the vault') === 0), opts);
      check('the other vault is not', !opts.some((o) => o.indexOf('v:' + ownId + '|') === 0), opts);

      const seekTo = (t) => run(win, `(function(){ var e = document.getElementById('seek'); e.value = ${t}; e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      const key = (k) => run(win, `document.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)}, bubbles: true }))`);
      const makeAndExport = async (from, to) => {
        await seekTo(from); await wait(150); await key('i'); await seekTo(to); await wait(150); await key('o'); await key('c');
        await wait(400);
        await run(win, `document.activeElement && document.activeElement.blur()`);
        await run(win, `document.getElementById('clips-all-btn').click()`);
        await wait(3500);
      };

      await pick(win, 'clip-dest', 'v:' + squadId + '|Comp 2026');
      await makeAndExport(0.5, 1.5);
      let mp4s = walk(SQUAD).filter((p) => /\.mp4$/.test(p));
      check('a clip saved to a vault folder goes straight into it', mp4s.length === 1 && path.dirname(mp4s[0]) === path.join(SQUAD, 'Comp 2026'), mp4s.map((p) => path.relative(SQUAD, p)));

      await pick(win, 'clip-dest', 'dlf+');
      await answerAsk(win, 'For Ben');
      check('a new downloads folder becomes the choice', await run(win, `document.getElementById('clip-dest').value`) === 'dlf:For Ben');
      await makeAndExport(2.0, 3.0);
      mp4s = fs.existsSync(path.join(OUT, 'For Ben')) ? fs.readdirSync(path.join(OUT, 'For Ben')).filter((n) => /\.mp4$/.test(n)) : [];
      check('and the clip lands in it, in the downloads folder', mp4s.length === 1, mp4s);
      check('not in the vault', walk(SQUAD).filter((p) => /\.mp4$/.test(p)).length === 1);

      await pick(win, 'clip-dest', 'dl:');
      await makeAndExport(3.2, 4.2);
      const plain = walk(OUT).filter((p) => /\.mp4$/.test(p) && p.indexOf(path.join(OUT, 'Clips')) === 0);
      check('the downloads folder choice still uses Clips/<session>', plain.length === 1, walk(OUT).map((p) => path.relative(OUT, p)));
      await run(win, `location.reload()`);
      await wait(2500);
      check('the choice of vault is remembered', await run(win, `document.getElementById('vault-switch').value`) === squadId);

      console.log('\nthe vault picked, on Home and in the editor');
      await run(win, `document.getElementById('recent-btn').click()`);
      await wait(400);
      let names = await homeNames(win);
      check('Home shows only the picked vault', names.indexOf('Inherited session') >= 0 && names.length === 2, names);
      check('the editor lists only its videos', await run(win, `document.getElementById('editor-btn').click(), document.querySelectorAll('#editor-list .recent-row').length`) === 1);
      await pick(win, 'vault-switch', ownId);
      await wait(1200);
      names = await homeNames(win);
      check('the other vault has nothing in it yet, and says so', names.length === 0 &&
        /this vault/.test(await run(win, `document.getElementById('recent-list').textContent`)), names);
      await pick(win, 'vault-switch', '*');
      await wait(800);
      names = await treeNames(win);
      check('All vaults shows everything again', names.length === 2, names);
      check('the downloads folder is said on the editor page', await run(win, `document.getElementById('editor-dl-dir').textContent`) === OUT);
      check('the folder list is only ever of the downloads folder',
        await run(win, `window.desktop.downloadFolders('C:\\\\Windows').then(function(r){ return r.root; })`) === OUT);

      const loaded = (name) => waitFor(win, `!document.querySelector('.workspace').classList.contains('hidden') && document.getElementById('file-name').textContent.indexOf(${JSON.stringify(name)}) === 0`, 8000);
      const addNote = async (text) => {
        await run(win, `document.getElementById('session-tab').click()`);
        await wait(500);
        await run(win, `(function(){
          document.getElementById('mark-btn').click();
          setTimeout(function(){
            document.getElementById('note-text').value = ${JSON.stringify(text)};
            document.getElementById('save-btn').click();
          }, 400);
        })()`);
        await wait(2000);
      };
      const notesOf = (stem) => walk(SQUAD).filter((p) => /notes\..+\.json$/.test(p) && p.indexOf(stem) >= 0).map((p) => path.relative(SQUAD, p));

      console.log('\na folder choice that was given up');
      await pick(win, 'vault-switch', squadId);   /* the steps above made the other vault the default */
      await wait(1200);
      await run(win, `document.getElementById('recent-btn').click()`);
      await wait(300);
      await run(win, `document.getElementById('new-session-btn').click()`);
      await wait(400);
      await pick(win, 'segment-folder', 'Comp 2026');
      await run(win, `document.getElementById('segment-cancel').click()`);
      nextVideo = VIDEO_C;
      await run(win, `document.getElementById('editor-btn').click()`);
      await wait(300);
      await run(win, `document.getElementById('editor-open-btn').click()`);
      await loaded('Given_up');
      await wait(800);
      await addNote('Elbows in');
      let where = notesOf('Given_up');
      check('a video opened after Cancel is not put in that folder', where.length === 1 && where[0].indexOf('Comp 2026') < 0, where);

      console.log('\na folder choice kept across a restart');
      await run(win, `document.getElementById('recent-btn').click()`);
      await wait(300);
      await run(win, `document.getElementById('new-session-btn').click()`);
      await wait(400);
      await pick(win, 'segment-folder', 'Comp 2026');
      nextVideo = VIDEO_D;
      await run(win, `document.getElementById('segment-file-btn').click()`);
      await loaded('After_restart');
      await wait(1000);
      check('nothing is on disk before the first note', notesOf('After_restart').length === 0);
      await run(win, `location.reload()`);
      await wait(2500);
      await run(win, `[].slice.call(document.querySelectorAll('#recent-list .recent-row')).filter(function(r){ return r.textContent.indexOf('After_restart') >= 0; })[0].click()`);
      await loaded('After_restart');
      await wait(800);
      await addNote('Base wider');
      where = notesOf('After_restart');
      check('its first note after a restart still lands in the folder', where.length === 1 && where[0].indexOf('Comp 2026') === 0, where);
      check('and the library no longer waits to place it', await run(win,
        `window.storage.get('vnotes:index').then(function(r){ return JSON.parse(r.value).filter(function(e){ return e.placeIn !== undefined; }).length; })`) === 0);

      console.log('\na downloads subfolder, straight after a start');
      await run(win, `document.getElementById('tab-clips').click()`);
      await wait(600);
      await pick(win, 'clip-dest', 'dlf:For Ben');
      await run(win, `location.reload()`);
      await wait(2200);
      await run(win, `[].slice.call(document.querySelectorAll('#recent-list .recent-row')).filter(function(r){ return r.textContent.indexOf('After_restart') >= 0; })[0].click()`);
      await loaded('After_restart');
      await wait(800);
      await run(win, `document.getElementById('tab-clips').click()`);
      await makeAndExport(0.4, 1.4);
      const benClips = fs.readdirSync(path.join(OUT, 'For Ben')).filter((n) => /\.mp4$/.test(n));
      check('the clip goes into it, not into Clips/<session>', benClips.length === 2, benClips);
      check('the Inherited session is still byte for byte the same', fs.readFileSync(INHERITED).equals(INHERITED_BYTES));
    } catch (err) {
      failures++;
      console.log('  FAIL test ran without throwing  -> ' + (err && err.stack || err));
    }
    if (failures){ console.log('\n' + failures + ' FAILURE(S)'); app.exit(1); }
    else { console.log('\nplace checks passed'); app.exit(0); }
  }, 250);
  setTimeout(() => { console.log('timeout'); app.exit(1); }, 150000);
});
