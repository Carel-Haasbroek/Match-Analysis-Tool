'use strict';
/*
 * The Clips tab, driven in the real window.
 *
 *   npx electron electron/clipstest.js
 *
 * Its own userData and its own vault, so real notes are never touched, and ffmpeg is
 * replaced by fixtures/fake-ffmpeg.js: what is checked is everything between a person
 * and the encoder - marking, naming, saving, reloading, exporting, and what a second
 * coach working in the same vault can and cannot do to it. Nothing here opens Explorer.
 *
 * The checks that matter most are the ones that look for loss: the notes beside the
 * clips are hashed before and after, and a second coach's work is written into the vault
 * while this window is open and has to survive this window saving.
 */

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, BrowserWindow } = require('electron');

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'vn-clipstest-'));
app.setPath('userData', SANDBOX);

/* The window this opens can end up behind others. Chromium then calls the page hidden and
   pauses silent video "to save power" - which the fixture is - so a playback check fails
   for a reason that has nothing to do with the app. These keep the page counted as visible. */
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-media-suspend');

const VIDEO = path.join(SANDBOX, 'tiny.mp4');
fs.copyFileSync(path.join(__dirname, 'fixtures', 'tiny.mp4'), VIDEO);
const SIZE = fs.statSync(VIDEO).size;
const KEY = 'vnotes:tiny.mp4_' + SIZE;
const OUT = path.join(SANDBOX, 'Out');
const FFLOG = path.join(SANDBOX, 'ffmpeg.log');

/* electron.exe is a node when asked to be, which is how a script stands in for ffmpeg */
const asNode = { ELECTRON_RUN_AS_NODE: '1', FAKE_FFMPEG_LOG: FFLOG };
process.env.VN_TEST_TOOLS = JSON.stringify({
  ffmpeg: { exe: process.execPath, args: [path.join(__dirname, 'fixtures', 'fake-ffmpeg.js')], env: asNode },
  'yt-dlp': { exe: process.execPath, args: [path.join(__dirname, 'fixtures', 'fake-ytdlp.js')], env: asNode }
});

require('./main.js');
const { FolderStore } = require('./folderstore');

const results = [];
function check(name, cond, detail){ results.push({ name, pass: !!cond, detail }); }
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (win, code) => win.webContents.executeJavaScript(code);

/* kept clear of every clip: "Pause at notes" would stop a clip's playback on it */
const NOTES = [{ id: 'n1', time: 4.9, text: 'a note that must survive', author: 'Joe',
  comments: [{ id: 'c1', author: 'Joe', text: 'a note that must survive', at: 1 }] }];

const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const ffCalls = () => (fs.existsSync(FFLOG)
  ? fs.readFileSync(FFLOG, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse).filter((c) => c.argv[0] !== '-version')
  : []);

async function openSession(win){
  await run(win, `document.querySelectorAll('.recent-row .recent-label')[0].click()`);
  await wait(2500);
}
async function reopen(win){
  await run(win, `location.reload()`);
  await wait(2500);
  await openSession(win);
}
const seekTo = async (win, t) => {
  await run(win, `(function(){ var s = document.getElementById('seek'); s.value = ${t};
    s.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await wait(250);
};
const key = (win, k) => run(win, `document.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)}, bubbles: true }))`);
const rowsOf = (win) => run(win, `[].slice.call(document.querySelectorAll('#clips-list .clip-row')).map(function(r){
  return { id: r.dataset.id, name: r.querySelector('.clip-name').value,
           range: r.querySelector('.clip-range-text').textContent,
           state: r.querySelector('.clip-state').textContent,
           current: r.classList.contains('current') };
})`);
/* A reload brings the real confirm() back, and a real one stops the whole window until
   somebody answers it - so it is stubbed again before every deletion. (The trailing 0:
   an assignment evaluates to the function, which cannot be sent back across the process
   boundary.) */
const sayYes = (win) => run(win, `window.confirm = function(){ return true; }; 0`);
const typeName = (win, index, text) => run(win, `(function(){
  var i = document.querySelectorAll('#clips-list .clip-name')[${index}];
  i.value = ${JSON.stringify(text)};
  i.dispatchEvent(new Event('change', { bubbles: true }));
  i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
})()`);
const clickRowButton = (win, index, label) => run(win, `(function(){
  var row = document.querySelectorAll('#clips-list .clip-row')[${index}];
  var b = [].slice.call(row.querySelectorAll('button')).filter(function(x){ return x.textContent.trim() === ${JSON.stringify(label)}; })[0];
  if (b) b.click();
  return !!b;
})()`);
async function waitFor(win, test, ms){
  const until = Date.now() + (ms || 8000);
  while (Date.now() < until){
    if (await run(win, test)) return true;
    await wait(150);
  }
  return false;
}

app.whenReady().then(() => {
  const poll = setInterval(async () => {
    const wins = BrowserWindow.getAllWindows();
    if (!wins.length) return;
    const win = wins[0];
    if (win.webContents.isLoading()) return;
    clearInterval(poll);

    try {
      await wait(1500);
      await run(win, `(async function(){
        await window.storage.set('vnotes:prefs', JSON.stringify({ userName: 'Joe', authorId: 'test',
          downloadDir: ${JSON.stringify(OUT)}, downloadAck: true }));
        await window.storage.set('vnotes:index', JSON.stringify([{
          key: ${JSON.stringify(KEY)}, kind:'file', label:'tiny.mp4', customName:'A session',
          fileName:'tiny.mp4', fileSize:${SIZE}, filePath:${JSON.stringify(VIDEO)},
          noteCount:1, lastOpened: Date.now()
        }]));
        await window.storage.set(${JSON.stringify(KEY)}, ${JSON.stringify(JSON.stringify(NOTES))});
      })()`);
      await wait(600);
      await run(win, `location.reload()`);
      await wait(2500);
      await openSession(win);

      const vault = (await run(win, `window.desktop.dataDir()`)).dir;
      const sessionDir = path.join(vault, 'A session');
      const sessionFiles = () => fs.readdirSync(sessionDir, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name);
      const notFiles = () => sessionFiles().filter((n) => !/^clips\./.test(n));
      /* the coach's file is named however the app named it: read it, do not assume it */
      const notesFile = () => sessionFiles().filter((n) => /^notes\..+\.json$/.test(n))[0] || '';
      const hashes = () => { const o = {}; notFiles().forEach((n) => { o[n] = sha(path.join(sessionDir, n)); }); return JSON.stringify(o); };
      const notesBefore = hashes();
      const myNotes = notesFile();
      const clipsFile = myNotes.replace(/^notes\./, 'clips.');
      check('the seeded session has its notes on disk', !!myNotes, notesBefore);

      /* ---------- what a video file offers ---------- */
      const ui = await run(win, `({
        tab: !document.getElementById('tab-clips').classList.contains('hidden'),
        notesSelected: document.getElementById('tab-notes').classList.contains('selected'),
        control: !document.getElementById('clip-control').classList.contains('hidden'),
        add: !document.getElementById('clip-add-btn').classList.contains('hidden'),
        make: !document.getElementById('clip-make-btn').classList.contains('hidden'),
        download: !document.getElementById('clip-download-btn').classList.contains('hidden'),
        share: !document.getElementById('share-clip-btn').classList.contains('hidden'),
        duration: document.getElementById('time-display').textContent
      })`);
      check('a video file shows the Clips tab and the in/out controls', ui.tab && ui.control, JSON.stringify(ui));
      check('Notes is the tab it opens on', ui.notesSelected, JSON.stringify(ui));
      check('the button adds a clip; it does not make a clip session or offer a download',
            ui.add && !ui.make && !ui.download && !ui.share, JSON.stringify(ui));
      check('the video loaded and has its five seconds', /\/ 0:05$/.test(ui.duration), ui.duration);

      /* ---------- mark and add, with the keyboard ---------- */
      await seekTo(win, 1);
      await key(win, 'i');
      await seekTo(win, 3);
      await key(win, 'o');
      const marked = await run(win, `({
        range: document.getElementById('clip-range').textContent,
        enabled: !document.getElementById('clip-add-btn').disabled,
        pending: document.querySelectorAll('.mark-range.pending').length,
        edges: document.querySelectorAll('.mark.clip-edge').length
      })`);
      check('I and O set the marks and show them on the strip',
            marked.range === '0:01 – 0:03' && marked.enabled && marked.edges === 2 && marked.pending === 1,
            JSON.stringify(marked));

      await key(win, 'c');
      await wait(400);
      const added = await run(win, `(function(){
        var a = document.activeElement;
        return {
          clipsTab: document.getElementById('tab-clips').classList.contains('selected'),
          paneShown: !document.getElementById('pane-clips').classList.contains('hidden'),
          notesPaneHidden: document.getElementById('pane-notes').classList.contains('hidden'),
          heading: document.getElementById('clips-heading').textContent,
          focusedName: !!(a && a.classList.contains('clip-name')),
          selectedAll: !!(a && a.selectionStart === 0 && a.selectionEnd === a.value.length && a.value.length > 0),
          value: a && a.value,
          marksCleared: document.getElementById('clip-range').textContent,
          bar: document.querySelectorAll('.mark-range:not(.pending)').length
        };
      })()`);
      check('C adds the clip and shows it in the Clips tab', added.clipsTab && added.paneShown && added.notesPaneHidden && added.heading === 'Clips (1)', JSON.stringify(added));
      check('with the cursor in its name, all of it selected, ready to type over',
            added.focusedName && added.selectedAll && /^Clip 0:01.0:03$/.test(added.value), JSON.stringify(added));
      check('and the marks are cleared for the next one, with the clip drawn on the strip',
            added.marksCleared === '—' && added.bar === 1, JSON.stringify(added));

      await typeName(win, 0, 'Amy');
      await wait(500);

      const stored = JSON.parse(await run(win, `window.storage.get(${JSON.stringify('vnotes:clips:' + KEY)}).then(function(r){ return r && r.value; })`) || '{}');
      check('the name is saved', stored.clips && stored.clips.length === 1 && stored.clips[0].name === 'Amy' &&
            stored.clips[0].start === 1 && stored.clips[0].end === 3, JSON.stringify(stored));
      check('in a file of this coach\'s own, beside the notes', !!myNotes && sessionFiles().indexOf(clipsFile) >= 0, sessionFiles().join(', '));
      check('and the notes and everything else are byte for byte as they were', hashes() === notesBefore, hashes());

      /* ---------- a second clip, with the buttons ---------- */
      await seekTo(win, 3.5);
      await run(win, `document.getElementById('clip-in-btn').click()`);
      await seekTo(win, 4.5);
      await run(win, `document.getElementById('clip-out-btn').click()`);
      await run(win, `document.getElementById('clip-add-btn').click()`);
      await wait(400);
      await typeName(win, 1, 'Ben');
      await wait(400);
      let rows = await rowsOf(win);
      check('two clips, in the order of the video', rows.length === 2 && rows[0].name === 'Amy' && rows[1].name === 'Ben', JSON.stringify(rows));
      check('with their times shown', rows[0].range === '0:01 – 0:03 · 2s' && rows[1].range === '0:03 – 0:04 · 1s', JSON.stringify(rows));

      /* ---------- it all comes back after a reload ---------- */
      await reopen(win);
      rows = await rowsOf(win);
      const head = await run(win, `({ heading: document.getElementById('clips-heading').textContent,
        selected: document.getElementById('tab-clips').classList.contains('selected') })`);
      check('after a reload the clips are still there, named', rows.length === 2 && rows[0].name === 'Amy' && rows[1].name === 'Ben', JSON.stringify(rows));
      check('the tab counts them, and a session opens on Notes again', head.heading === 'Clips (2)' && !head.selected, JSON.stringify(head));

      /* ---------- trimming and playing ---------- */
      await run(win, `document.getElementById('tab-clips').click()`);
      await seekTo(win, 3.2);
      await clickRowButton(win, 1, 'In');
      await wait(400);
      const trimmed = JSON.parse(await run(win, `window.storage.get(${JSON.stringify('vnotes:clips:' + KEY)}).then(function(r){ return r.value; })`));
      const ben = trimmed.clips.filter((c) => c.name === 'Ben')[0];
      check('In moves a clip\'s start to where the video is, and that is what is saved',
            ben && Math.abs(ben.start - 3.2) < 0.15 && ben.end === 4.5, JSON.stringify(ben));

      await seekTo(win, 0);
      await run(win, `document.querySelectorAll('#clips-list .clip-play')[0].click()`);
      await wait(600);
      const playing = await run(win, `({ t: document.getElementById('video').currentTime,
        paused: document.getElementById('video').paused,
        current: document.querySelectorAll('#clips-list .clip-row.current').length })`);
      check('playing a clip starts it at its start', playing.t >= 0.9 && playing.t < 2.2, JSON.stringify(playing));
      check('and marks it as the current one', playing.current === 1, JSON.stringify(playing));
      const stopped = await waitFor(win, `document.getElementById('video').paused`, 5000);
      const endT = await run(win, `document.getElementById('video').currentTime`);
      check('it stops by itself at the clip\'s end', stopped && Math.abs(endT - 3) < 0.35, 'paused ' + stopped + ' at ' + endT);

      /* ---------- exporting, through the stand-in for ffmpeg ---------- */
      await clickRowButton(win, 0, 'Export');
      const saved = await waitFor(win, `document.querySelectorAll('#clips-list .clip-row')[0].querySelector('.clip-state').textContent.indexOf('Saved') >= 0`, 10000);
      const amyFile = path.join(OUT, 'Clips', 'A session', 'Amy.mp4');
      check('Export saves the clip and says so', saved, JSON.stringify(await rowsOf(win)));
      check('as a file under the downloads folder, in a folder for the session, named for the person',
            fs.existsSync(amyFile) && fs.statSync(amyFile).size > 0, amyFile);
      const call = ffCalls().pop();
      check('ffmpeg was given the video, the start and the length',
            call && call.argv[call.argv.indexOf('-i') + 1] === VIDEO &&
            call.argv[call.argv.indexOf('-ss') + 1] === '1.000' && call.argv[call.argv.indexOf('-t') + 1] === '2.000',
            call && JSON.stringify(call.argv));
      check('re-encoded, not copied, unless asked', call && call.argv.indexOf('libx264') >= 0 && call.argv.indexOf('copy') < 0);
      check('the video itself was not touched', fs.statSync(VIDEO).size === SIZE);
      check('a Show button appears for the saved clip', await run(win, `[].slice.call(document.querySelectorAll('#clips-list .clip-row')[0].querySelectorAll('button')).some(function(b){ return b.textContent.trim() === 'Show'; })`));

      await reopen(win);
      await run(win, `document.getElementById('tab-clips').click()`);
      rows = await rowsOf(win);
      check('after a reload it still knows Amy was saved', /Saved/.test(rows[0].state) && !/Saved/.test(rows[1].state), JSON.stringify(rows));

      /* a changed range is a different clip: the old file is not what it describes */
      await seekTo(win, 3.4);
      await clickRowButton(win, 0, 'Out');
      await wait(400);
      rows = await rowsOf(win);
      check('changing a saved clip says so', /Changed since saved/.test(rows[0].state), JSON.stringify(rows));

      /* ---------- export all, never overwriting ---------- */
      const label = await run(win, `document.getElementById('clips-all-btn').textContent`);
      check('Export all counts what is still to do', /Export all \(2\)/.test(label), label);
      await run(win, `document.getElementById('clips-all-btn').click()`);
      const both = await waitFor(win, `[].slice.call(document.querySelectorAll('#clips-list .clip-state')).every(function(s){ return s.textContent.indexOf('Saved') >= 0; })`, 15000);
      check('both clips are saved', both, JSON.stringify(await rowsOf(win)));
      const clipDir = path.join(OUT, 'Clips', 'A session');
      const made = fs.readdirSync(clipDir).sort();
      check('the first Amy was not overwritten: the changed one is a new file', made.indexOf('Amy.mp4') >= 0 && made.indexOf('Amy (2).mp4') >= 0 && made.indexOf('Ben.mp4') >= 0, made.join(', '));
      check('and nothing half-made is left', made.every((n) => !/\.part$/.test(n)), made.join(', '));

      /* ---------- quick cut ---------- */
      await run(win, `document.getElementById('clips-quick').click()`);
      await clickRowButton(win, 1, 'Again');
      await waitFor(win, `document.querySelectorAll('#clips-list .clip-row')[1].querySelector('.clip-state').textContent.indexOf('Saved') >= 0 && !document.querySelector('#clips-list .clip-bar')`, 10000);
      const quick = ffCalls().pop();
      check('Quick cut copies the streams instead', quick && quick.argv.indexOf('copy') >= 0 && quick.argv.indexOf('libx264') < 0, quick && JSON.stringify(quick.argv));
      await reopen(win);
      check('and is remembered', await run(win, `document.getElementById('tab-clips').click(), document.getElementById('clips-quick').checked`));

      /* ---------- a second coach in the same vault ---------- */
      const other = new FolderStore(vault, 'sam-9z9z');
      const ckey = 'vnotes:clips:' + KEY;
      await run(win, `document.getElementById('tab-clips').click()`);
      other.set(ckey, JSON.stringify({ clips: [{ id: 'sam-1', name: 'Cat', start: 0.5, end: 0.9 }] }));
      await reopen(win);
      await run(win, `document.getElementById('tab-clips').click()`);
      rows = await rowsOf(win);
      check('another coach\'s clip appears with nothing imported', rows.some((r) => r.name === 'Cat'), JSON.stringify(rows));

      /* while this window stays open, she deletes one of hers and adds another... */
      other.set(ckey, JSON.stringify({ clips: [{ id: 'sam-2', name: 'Dan', start: 4.6, end: 4.9 }], removed: { clips: ['sam-1'] } }));
      /* ...and this one renames a clip of its own, from a list that is now out of date */
      await typeName(win, 1, 'Amy S');
      await wait(700);
      const after = JSON.parse(other.get(ckey));
      const names = after.clips.map((c) => c.name).sort();
      check('renaming here does not delete what she added meanwhile', names.indexOf('Dan') >= 0, names.join(', '));
      check('nor bring back what she deleted', names.indexOf('Cat') < 0, names.join(', '));
      check('and the rename itself landed', names.indexOf('Amy S') >= 0 && names.indexOf('Ben') >= 0, names.join(', '));

      /* ---------- removing a clip ---------- */
      /* Ben was made here and has a file saved from him */
      await sayYes(win);
      const beforeRemoval = await rowsOf(win);
      const benAt = beforeRemoval.map((r) => r.name).indexOf('Ben');
      await run(win, `document.querySelectorAll('#clips-list .clip-del')[${benAt}].click()`);
      await wait(600);
      rows = await rowsOf(win);
      check('removing a clip takes it off the list', benAt >= 0 && rows.length === beforeRemoval.length - 1 && !rows.some((r) => r.name === 'Ben'), JSON.stringify(rows));
      check('but never deletes a file that was saved from it', fs.existsSync(path.join(OUT, 'Clips', 'A session', 'Ben.mp4')) && fs.existsSync(amyFile));
      await reopen(win);
      await run(win, `document.getElementById('tab-clips').click()`);
      /* a reload shows the vault as it now is: what the other coach added is there too,
         and the clip she deleted is not */
      const reloadedNames = (await rowsOf(win)).map((r) => r.name).sort().join('|');
      check('after a reload it stays removed, and the other coach\'s current clips are there', reloadedNames === 'Amy S|Dan', reloadedNames);

      /* ---------- backup and restore: only ever adds ---------- */
      await run(win, `(function(){
        var make = URL.createObjectURL.bind(URL);
        window.__blobs = [];
        URL.createObjectURL = function(b){ window.__blobs.push(b); return make(b); };
        HTMLAnchorElement.prototype.click = function(){};
        document.getElementById('backup-btn').click();
      })()`);
      await wait(1200);
      const backup = JSON.parse(await run(win, `window.__blobs.length ? window.__blobs[window.__blobs.length - 1].text() : '{}'`));
      const backedUp = Object.keys(backup.clips || {}).reduce((n, k) => n + backup.clips[k].length, 0);
      check('a backup carries the clips', backedUp === (await rowsOf(win)).length && backedUp >= 2, JSON.stringify(backup.clips));
      check('and the notes beside them', Object.keys(backup.videos || {}).length === 1);

      /* remove one more here, then restore the backup: it comes back, nothing else changes */
      const countBefore = (await rowsOf(win)).length;
      const keepNames = (await rowsOf(win)).map((r) => r.name).sort().join('|');
      await sayYes(win);
      await run(win, `document.querySelectorAll('#clips-list .clip-del')[0].click()`);
      await wait(600);
      check('one removed', (await rowsOf(win)).length === countBefore - 1);
      await run(win, `(function(){
        var f = new File([${JSON.stringify(JSON.stringify(backup))}], 'backup.json', { type: 'application/json' });
        var dt = new DataTransfer(); dt.items.add(f);
        var input = document.getElementById('restore-input');
        input.files = dt.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await wait(1500);
      const restoredRows = await rowsOf(win);
      check('restoring brings the removed clip back', restoredRows.length === countBefore, JSON.stringify(restoredRows));
      check('and leaves the others exactly as they were', restoredRows.map((r) => r.name).sort().join('|') === keepNames, restoredRows.map((r) => r.name).join('|'));

      /* restoring the same backup twice adds nothing */
      const filesBefore = sessionFiles().map((n) => n + ':' + sha(path.join(sessionDir, n))).join('|');
      await run(win, `(function(){
        var f = new File([${JSON.stringify(JSON.stringify(backup))}], 'backup.json', { type: 'application/json' });
        var dt = new DataTransfer(); dt.items.add(f);
        var input = document.getElementById('restore-input');
        input.files = dt.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await wait(1500);
      const filesAfter = sessionFiles().map((n) => n + ':' + sha(path.join(sessionDir, n))).join('|');
      check('restoring it again changes nothing on disk', filesBefore === filesAfter);
      check('the notes are still byte for byte what they were at the start', JSON.parse(hashes())[myNotes] === JSON.parse(notesBefore)[myNotes]);
    } catch (err) {
      check('test ran without throwing', false, String(err && err.stack || err));
    }

    finish();
  }, 250);

  /* A window that is stuck says nothing, so a timeout reports what had passed and where
     it stopped - otherwise "timed out" is all there is to go on. */
  setTimeout(() => {
    check('finished within the time allowed (stopped after: ' +
          (results.length ? results[results.length - 1].name : 'nothing') + ')', false);
    finish();
  }, 240000);
});

function finish(){
  let failed = 0;
  for (const r of results){
    if (!r.pass) failed++;
    console.log((r.pass ? '  ok   ' : '  FAIL ') + r.name +
                (r.pass || !r.detail ? '' : '  -> ' + r.detail));
  }
  console.log(failed ? '\n' + failed + ' FAILURE(S)\n' : '\nclips checks passed\n');
  try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch (e) {}
  app.exit(failed ? 1 : 0);
}
