'use strict';
/*
 * The views along the top - Home, Video editor, Notes - and the editor itself.
 *
 *   npx electron electron/editortest.js
 *
 * Runs the real window in a sandbox userData, with yt-dlp and ffmpeg replaced by the
 * stand-ins in fixtures/, and every request to the web refused. It checks that the editor
 * page lists the videos on this computer, that a video opened from it comes up as the
 * editor (clips only, no note-taking), that a download started there lands in the editor,
 * and that the Notes tab and Home take you back without losing anything.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, BrowserWindow, session } = require('electron');

const ROOT = path.join(__dirname, '..');
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'vn-editortest-'));
app.setPath('userData', SANDBOX);
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');

const VIDEO = path.join(SANDBOX, 'Round_1_Amy.mp4');
fs.copyFileSync(path.join(__dirname, 'fixtures', 'tiny.mp4'), VIDEO);
const SIZE = fs.statSync(VIDEO).size;
const KEY = 'vnotes:Round_1_Amy.mp4_' + SIZE;
const OUT = path.join(SANDBOX, 'Video Notes');
const asNode = { ELECTRON_RUN_AS_NODE: '1', FAKE_YTDLP_PAYLOAD: VIDEO };
process.env.VN_TEST_TOOLS = JSON.stringify({
  'yt-dlp': { exe: process.execPath, args: [path.join(__dirname, 'fixtures', 'fake-ytdlp.js')], env: asNode },
  ffmpeg: { exe: process.execPath, args: [path.join(__dirname, 'fixtures', 'fake-ffmpeg.js')], env: asNode }
});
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
const state = (win) => run(win, `({
  home: !document.getElementById('home').classList.contains('hidden'),
  editorHome: !document.getElementById('editor-home').classList.contains('hidden'),
  workspace: !document.querySelector('.workspace').classList.contains('hidden'),
  editing: document.querySelector('.app').classList.contains('editing'),
  tab: (document.querySelector('.top-tab.selected') || {}).id,
  notesTab: !document.getElementById('session-tab').classList.contains('hidden'),
  clipsSelected: document.getElementById('tab-clips').classList.contains('selected'),
  notePaneShown: getComputedStyle(document.getElementById('tab-notes')).display !== 'none',
  createNoteShown: getComputedStyle(document.getElementById('mark-btn')).display !== 'none'
})`);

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
      const NOTES = [{ id: 'n1', time: 1.2, text: 'Hips too high', author: 'Joe', comments: [] }];
      await run(win, `(async function(){
        await window.storage.set('vnotes:prefs', JSON.stringify({ userName: 'Joe', authorId: 'test', downloadDir: ${JSON.stringify(OUT)}, downloadAck: true }));
        await window.storage.set('vnotes:index', JSON.stringify([
          { key: ${JSON.stringify(KEY)}, kind: 'file', label: 'Round_1_Amy.mp4', fileName: 'Round_1_Amy.mp4', fileSize: ${SIZE}, filePath: ${JSON.stringify(VIDEO)}, noteCount: 1, lastOpened: Date.now() - 60e3 },
          { key: 'vnotes:yt:abcdefghijk', kind: 'youtube', label: 'A YouTube session', videoId: 'abcdefghijk', noteCount: 3, lastOpened: Date.now() - 7200e3 }
        ]));
        await window.storage.set(${JSON.stringify(KEY)}, ${JSON.stringify(JSON.stringify(NOTES))});
      })()`);
      await run(win, `location.reload()`);
      await wait(2500);

      console.log('\nthe tabs');
      let s = await state(win);
      check('it starts on Home, with Home selected', s.home && s.tab === 'recent-btn', s);
      check('the Video editor tab is beside it', await run(win, `document.getElementById('recent-btn').nextElementSibling.id === 'editor-btn'`));
      check('there is no Notes tab before a video is open', !s.notesTab, s);

      console.log('\nthe editor page');
      await run(win, `document.getElementById('editor-btn').click()`);
      await wait(500);
      s = await state(win);
      check('Video editor opens its own page', s.editorHome && !s.home && !s.workspace && s.tab === 'editor-btn', s);
      check('it lists the video files, not the YouTube sessions',
        await run(win, `document.querySelectorAll('#editor-list .recent-row').length`) === 1);
      check('it says which tools it has', /Downloader 2099\.01\.01/.test(await run(win, `document.getElementById('editor-tools').textContent`)));
      await run(win, `document.getElementById('editor-url').value = 'not a link'; document.getElementById('editor-dl-btn').click()`);
      await wait(200);
      check('a link that is not YouTube is turned down there', /YouTube/.test(await run(win, `document.getElementById('editor-dl-error').textContent`)));
      check('and nothing starts', !(await run(win, `document.getElementById('download-modal').classList.contains('open')`)));

      console.log('\na video, as the editor');
      await run(win, `document.querySelector('#editor-list .recent-row').click()`);
      await waitFor(win, `document.getElementById('tab-clips').classList.contains('selected')`, 8000);
      s = await state(win);
      check('it opens with the clips as the side panel', s.workspace && s.editing && s.clipsSelected, s);
      check('and the note-taking put away', !s.notePaneShown && !s.createNoteShown, s);
      check('Video editor stays the selected tab, and Notes appears', s.tab === 'editor-btn' && s.notesTab, s);
      const seekTo = (t) => run(win, `(function(){ var e = document.getElementById('seek'); e.value = ${t}; e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      const key = (k) => run(win, `document.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)}, bubbles: true }))`);
      await seekTo(0.8); await wait(150); await key('i'); await seekTo(2.4); await wait(150); await key('o'); await key('c');
      await wait(400);
      check('I, O and C make a clip', await run(win, `document.querySelectorAll('#clips-list .clip-row').length`) === 1);
      await run(win, `document.getElementById('mark-btn').click()`);
      await wait(200);
      check('no note can be started in the editor', !(await run(win, `document.getElementById('draw-toolbar').classList.contains('active')`)));

      console.log('\nback to the notes, and round again');
      await run(win, `document.getElementById('session-tab').click()`);
      await wait(400);
      s = await state(win);
      check('Notes shows the same video with its notes', s.workspace && !s.editing && s.tab === 'session-tab' && s.notePaneShown, s);
      check('its note is still there', await run(win, `document.querySelectorAll('#notes-list .note-item').length`) === 1);
      check('and the clip made in the editor is in its Clips tab',
        await run(win, `document.getElementById('tab-clips').click(), document.querySelectorAll('#clips-list .clip-row').length`) === 1);
      await run(win, `document.getElementById('editor-btn').click()`);
      await wait(400);
      s = await state(win);
      check('Video editor goes straight back to the open video', s.workspace && s.editing && s.clipsSelected, s);
      await run(win, `document.getElementById('editor-change-btn').click()`);
      await wait(300);
      check('Other video... goes to the editor page', (await state(win)).editorHome);

      console.log('\na download from the editor page');
      await run(win, `document.getElementById('editor-url').value = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'; document.getElementById('editor-dl-btn').click()`);
      const looked = await waitFor(win, `!document.getElementById('dl-card').classList.contains('hidden')`, 10000);
      check('the download window looks the video up', looked);
      await run(win, `document.getElementById('dl-start').click()`);
      check('it downloads', await waitFor(win, `!document.getElementById('download-modal').classList.contains('open')`, 20000));
      await waitFor(win, `document.querySelector('.app').classList.contains('editing') && !document.querySelector('.workspace').classList.contains('hidden')`, 8000);
      s = await state(win);
      check('and the new file opens in the editor', s.workspace && s.editing && s.tab === 'editor-btn', s);

      console.log('\nHome');
      await run(win, `document.getElementById('recent-btn').click()`);
      await wait(500);
      s = await state(win);
      check('Home shows the sessions again', s.home && !s.workspace && !s.editorHome && s.tab === 'recent-btn', s);
      check('and the notes are on disk untouched', await run(win, `window.storage.get(${JSON.stringify(KEY)}).then(function(r){ return JSON.parse(r.value).length; })`) === 1);
    } catch (err) {
      failures++;
      console.log('  FAIL test ran without throwing  -> ' + (err && err.stack || err));
    }
    if (failures){ console.log('\n' + failures + ' FAILURE(S)'); app.exit(1); }
    else { console.log('\neditor checks passed'); app.exit(0); }
  }, 250);
  setTimeout(() => { console.log('timeout'); app.exit(1); }, 120000);
});
