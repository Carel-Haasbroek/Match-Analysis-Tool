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

/*
 * What the editor's preview is held against: the video's own frame, mapped by hand.
 *
 * The fixture is colour bars with a rainbow strip near the bottom, a circle and a counter at
 * the right - nothing about it is the same left to right or top to bottom - so a picture that
 * is mirrored, flipped or turned the wrong way is not the one it should be. Each of the eight
 * ways a picture can be turned and mirrored is written out here as where a point of the result
 * comes from in the source, from first principles (a clockwise quarter turn carries the source's
 * top-left corner to the top-right), without looking at the app's own arithmetic.
 *
 * `distance` is the average difference, 0 to 255, between the preview and what the source gives
 * under one of those mappings, over a grid of points. The right one is close to nothing.
 */
const PROBE = `window.__probe = (function(){
  var vid = document.getElementById('video');
  function sample(ctx, W, H, u, v){
    var px = Math.min(W - 3, Math.max(0, Math.round(u * W) - 1)), py = Math.min(H - 3, Math.max(0, Math.round(v * H) - 1));
    var d = ctx.getImageData(px, py, 3, 3).data, s = [0, 0, 0];
    for (var i = 0; i < d.length; i += 4){ s[0] += d[i]; s[1] += d[i + 1]; s[2] += d[i + 2]; }
    return [s[0] / 9, s[1] / 9, s[2] / 9];
  }
  function source(turn, mirror){
    return function(u, v){
      if (mirror) u = 1 - u;                                  /* the mirror is the last thing done */
      if (turn === 0) return [u, v];
      if (turn === 90) return [v, 1 - u];
      if (turn === 180) return [1 - u, 1 - v];
      return [1 - v, u];
    };
  }
  function distance(turn, mirror, crop){
    var cv = document.querySelector('.clip-editor canvas'), ctx = cv.getContext('2d');
    var raw = document.createElement('canvas'); raw.width = vid.videoWidth; raw.height = vid.videoHeight;
    var rctx = raw.getContext('2d'); rctx.drawImage(vid, 0, 0);
    var map = source(turn, mirror), N = 16, total = 0;
    for (var i = 0; i < N; i++) for (var j = 0; j < N; j++){
      var u = (i + 0.5) / N, v = (j + 0.5) / N;
      var a = sample(ctx, cv.width, cv.height, u, v);
      var m = map(crop ? crop.x + u * crop.w : u, crop ? crop.y + v * crop.h : v);
      var b = sample(rctx, raw.width, raw.height, m[0], m[1]);
      total += (Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2])) / 3;
    }
    return total / (N * N);
  }
  /* which of the eight it is closest to, and how far that is from the next closest */
  function best(crop){
    var all = [];
    [0, 90, 180, 270].forEach(function(t){ [false, true].forEach(function(m){
      all.push({ turn: t, mirror: m, d: distance(t, m, crop) });
    }); });
    all.sort(function(a, b){ return a.d - b.d; });
    return { turn: all[0].turn, mirror: all[0].mirror, d: all[0].d, next: all[1].d };
  }
  function shape(){
    var c = document.querySelector('.clip-editor canvas');
    return { w: c.width, h: c.height, cssW: parseFloat(c.style.width), cssH: parseFloat(c.style.height) };
  }
  return { distance: distance, best: best, shape: shape };
})(); 0`;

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
        download: !document.getElementById('clips-yt').classList.contains('hidden'),
        list: !document.getElementById('clips-list').classList.contains('hidden') &&
              !document.getElementById('clips-bar').classList.contains('hidden'),
        inTab: !!document.querySelector('#pane-clips #clip-control'),
        oldBar: !!document.querySelector('.controls-bar'),
        share: !document.getElementById('share-clip-btn').classList.contains('hidden'),
        duration: document.getElementById('time-display').textContent
      })`);
      check('a video file shows the Clips tab and the in/out controls', ui.tab && ui.control, JSON.stringify(ui));
      check('the controls are in the Clips tab, not in a bar of their own over the player', ui.inTab && !ui.oldBar, JSON.stringify(ui));
      check('Notes is the tab it opens on', ui.notesSelected, JSON.stringify(ui));
      check('the button adds a clip; it does not make a clip session or offer a download',
            ui.add && !ui.make && !ui.download && !ui.share, JSON.stringify(ui));
      check('and the list of clips and what to do with them are there', ui.list, JSON.stringify(ui));
      check('the video loaded and has its five seconds', /\/ 0:05$/.test(ui.duration), ui.duration);

      /* I and O work from the Notes tab, and say what they did where the person is looking */
      await seekTo(win, 0.5);
      await key(win, 'i');
      const told = await run(win, `({ notice: document.getElementById('status').textContent,
        tab: document.getElementById('tab-notes').classList.contains('selected') })`);
      check('pressing I over the Notes tab says where the clip starts, and what to do next',
            told.tab && /Clip starts at 0:00 — press O where it ends/.test(told.notice), JSON.stringify(told));
      await run(win, `document.getElementById('clip-reset-btn').click()`);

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

      /* the strip draws each clip where it is and as wide as it is long. A short one used to be
         stretched to a fifth of the strip and ran off its end; the marks being made right now
         are drawn by the same code, so a short pending one stands in for it without adding a
         clip. */
      await seekTo(win, 4.6);
      await run(win, `document.getElementById('clip-in-btn').click()`);
      await seekTo(win, 4.8);
      await run(win, `document.getElementById('clip-out-btn').click()`);
      const geo = await run(win, `(function(){
        var d = document.getElementById('video').duration;
        return { d: d, bars: Array.from(document.querySelectorAll('.mark-range')).map(function(b){
          return { pending: b.classList.contains('pending'), left: parseFloat(b.style.left), width: parseFloat(b.style.width) };
        }) };
      })()`);
      const want = (a, b) => ({ left: a / geo.d * 100, width: (b - a) / geo.d * 100 });
      const near = (bar, w) => Math.abs(bar.left - w.left) < 0.3 && Math.abs(bar.width - w.width) < 0.3;
      const solid = geo.bars.filter((b) => !b.pending), pend = geo.bars.filter((b) => b.pending);
      check('each clip is drawn on the strip where it is, as wide as it is long',
            solid.length === 2 && near(solid[0], want(1, 3)) && near(solid[1], want(3.5, 4.5)), JSON.stringify(geo));
      check('and a short one is not stretched, nor does it run past the end',
            pend.length === 1 && near(pend[0], want(4.6, 4.8)) && pend[0].left + pend[0].width <= 100, JSON.stringify(geo));
      await run(win, `document.getElementById('clip-reset-btn').click()`);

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

      /* ---------- editing a clip ---------- */
      await run(win, `window.__errs = []; window.addEventListener('error', function(e){ window.__errs.push(String(e.message)); }); 0`);
      await run(win, `document.getElementById('tab-clips').click()`);
      await run(win, `(function(){ var q = document.getElementById('clips-quick'); if (q.checked) q.click(); })()`);
      await run(win, PROBE);
      const toolBtn = (name, row) => `document.querySelectorAll('#clips-list .clip-row')[${row}].querySelector('[data-tool="${name}"]')`;
      const press = async (row, name) => {
        const done = await run(win, `(function(){ var b = ${toolBtn(name, row)}; if (b && !b.disabled) b.click(); return !!b && !b.disabled; })()`);
        await wait(450);
        return done;
      };
      const clipsOnDisk = async () => (JSON.parse(await run(win, `window.storage.get(${JSON.stringify('vnotes:clips:' + KEY)}).then(function(r){ return r && r.value; })`) || '{}').clips || []);
      const clipNamed = async (n) => (await clipsOnDisk()).filter((c) => c.name === n)[0];
      const tagsOf = (row) => run(win, `[].slice.call(document.querySelectorAll('#clips-list .clip-row')[${row}].querySelectorAll('.clip-edits .tag')).map(function(t){ return t.textContent; })`);
      /* a pointer dragged across the preview, as a hand would */
      const drag = (fromU, fromV, toU, toV) => run(win, `(function(){
        var cv = document.querySelector('.clip-editor canvas'), r = cv.getBoundingClientRect();
        function fire(type, u, v){
          cv.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 7, button: 0,
            clientX: r.left + u * r.width, clientY: r.top + v * r.height }));
        }
        fire('pointermove', ${fromU}, ${fromV}); fire('pointerdown', ${fromU}, ${fromV});
        for (var i = 1; i <= 6; i++) fire('pointermove', ${fromU} + (${toU} - ${fromU}) * i / 6, ${fromV} + (${toV} - ${fromV}) * i / 6);
        fire('pointerup', ${toU}, ${toV});
        return true;
      })()`).then(() => wait(450));
      const looks = async (name, turn, mirror, crop) => {
        const s = await run(win, `window.__probe.best(${JSON.stringify(crop || null)})`);
        check(name, s.turn === turn && s.mirror === mirror && s.d < 14 && s.next - s.d > 5, JSON.stringify(s));
        return s;
      };

      await seekTo(win, 0.6);
      rows = await rowsOf(win);
      const amyAt = rows.map((r) => r.name).indexOf('Amy');
      const benAt = rows.map((r) => r.name).indexOf('Ben');
      check('there are clips to edit', amyAt >= 0 && benAt >= 0, JSON.stringify(rows));
      check('every clip has an Edit button, and no editor is open until one is asked for',
            await run(win, `[].slice.call(document.querySelectorAll('#clips-list .clip-row')).every(function(r){
              var b = r.querySelector('[data-tool="open"]'); return b && b.textContent === 'Edit' && !b.disabled; })`) &&
            (await run(win, `document.querySelectorAll('.clip-editor').length`)) === 0);

      await press(amyAt, 'open');
      const opened = await run(win, `({ editors: document.querySelectorAll('.clip-editor').length,
        label: document.querySelectorAll('#clips-list .clip-row')[${amyAt}].querySelector('[data-tool="open"]').textContent,
        inRow: !!document.querySelectorAll('#clips-list .clip-row')[${amyAt}].querySelector('.clip-editor canvas'),
        t: document.getElementById('video').currentTime,
        summary: document.querySelector('.clip-editor .ed-summary').textContent })`);
      check('Edit opens the editor in that clip\'s row, and the button becomes Done', opened.editors === 1 && opened.inRow && opened.label === 'Done', JSON.stringify(opened));
      check('the video goes to the clip\'s first moment, so the preview shows the clip', Math.abs(opened.t - 1) < 0.15, String(opened.t));
      check('with nothing changed, it says so', /Nothing changed/.test(opened.summary), opened.summary);
      check('the hint under the list steps aside while an editor is open, to leave room for it',
            await run(win, `document.getElementById('clips-hint').classList.contains('hidden')`));
      const flat = await run(win, `window.__probe.shape()`);
      check('the preview is drawn at the video\'s own shape', flat.cssW > flat.cssH && Math.abs(flat.cssW / flat.cssH - 320 / 240) < 0.03, JSON.stringify(flat));
      await looks('and shows the video\'s own picture', 0, false);

      await press(amyAt, 'mirror');
      await looks('Mirror swaps left and right', 0, true);
      await press(amyAt, 'mirror');
      await looks('pressed again, it puts them back', 0, false);
      check('and nothing is left stored for a clip with nothing done to it', !(await clipNamed('Amy')).edit, JSON.stringify(await clipNamed('Amy')));
      await press(amyAt, 'flip');
      await looks('Flip swaps top and bottom', 180, true);
      await press(amyAt, 'flip');
      await looks('and back', 0, false);
      await press(amyAt, 'right');
      await looks('Turn right is a quarter turn clockwise', 90, false);
      const turned = await run(win, `window.__probe.shape()`);
      check('and the preview is then tall, as the picture is', turned.cssH > turned.cssW && Math.abs(turned.cssW / turned.cssH - 240 / 320) < 0.03, JSON.stringify(turned));
      await press(amyAt, 'left');
      await looks('Turn left undoes it', 0, false);
      await press(amyAt, 'left');
      await looks('and again goes the other way, a quarter turn anticlockwise', 270, false);
      await press(amyAt, 'right');
      await looks('back to how it was filmed', 0, false);

      /* what the buttons do is relative to what is on screen: turn, then mirror what is seen */
      await press(amyAt, 'right');
      await press(amyAt, 'mirror');
      await looks('mirroring a turned picture mirrors what is seen', 90, true);
      let amy = await clipNamed('Amy');
      check('and that is saved on the clip, as it is described', amy.edit && amy.edit.turn === 90 && amy.edit.mirror === true &&
            Object.keys(amy.edit).length === 2, JSON.stringify(amy));

      /* ---------- cropping ---------- */
      await press(amyAt, 'crop');
      amy = await clipNamed('Amy');
      check('Crop starts with a box over most of the picture', amy.edit.crop && Math.abs(amy.edit.crop.x - 0.1) < 1e-6 && Math.abs(amy.edit.crop.w - 0.8) < 1e-6, JSON.stringify(amy.edit));
      const boxing = await run(win, `({ shape: window.__probe.shape(), shapes: document.querySelectorAll('.clip-editor [data-tool^="shape-"]').length,
        label: document.querySelector('.clip-editor [data-tool="crop"]').textContent })`);
      check('while it is on, the whole picture is shown to point at', Math.abs(boxing.shape.cssW / boxing.shape.cssH - 240 / 320) < 0.03 && boxing.label === 'Done cropping', JSON.stringify(boxing));
      check('with the shapes a box can be held to', boxing.shapes === 6, JSON.stringify(boxing));
      await press(amyAt, 'shape-1:1');
      amy = await clipNamed('Amy');
      let ratio = (amy.edit.crop.w * 240) / (amy.edit.crop.h * 320);
      check('1:1 makes the box square, in pixels of the turned picture', Math.abs(ratio - 1) < 0.02, JSON.stringify(amy.edit.crop) + ' ' + ratio);
      const square = amy.edit.crop;
      await press(amyAt, 'crop');
      const kept = await run(win, `window.__probe.shape()`);
      check('Done cropping shows just the part kept - a square', Math.abs(kept.cssW / kept.cssH - 1) < 0.03, JSON.stringify(kept));
      await looks('and it is that part of the picture, turned and mirrored as it was', 90, true, square);

      await press(amyAt, 'crop');
      await drag(square.x + square.w / 2, square.y + square.h / 2, square.x + square.w / 2 + 0.04, square.y + square.h / 2 - 0.03);
      amy = await clipNamed('Amy');
      /* the largest square in a portrait picture is as wide as the picture, so it can only slide up
         and down: the sideways part of the drag has nowhere to go, and the box never leaves the picture */
      check('dragging inside the box moves it, keeps its size, and never lets it off the picture',
            Math.abs(amy.edit.crop.x - square.x) < 1e-6 && Math.abs(amy.edit.crop.y - (square.y - 0.03)) < 0.012 &&
            Math.abs(amy.edit.crop.w - square.w) < 1e-6 && Math.abs(amy.edit.crop.h - square.h) < 1e-6 &&
            amy.edit.crop.x >= 0 && amy.edit.crop.x + amy.edit.crop.w <= 1 + 1e-9,
            JSON.stringify({ was: square, now: amy.edit.crop }));
      const moved = amy.edit.crop;
      await drag(moved.x + moved.w, moved.y + moved.h, moved.x + moved.w - 0.1, moved.y + moved.h - 0.05);
      amy = await clipNamed('Amy');
      ratio = (amy.edit.crop.w * 240) / (amy.edit.crop.h * 320);
      check('dragging a corner resizes it, and a held shape stays square',
            amy.edit.crop.w < moved.w - 0.05 && Math.abs(ratio - 1) < 0.02 &&
            Math.abs(amy.edit.crop.x - moved.x) < 1e-6 && Math.abs(amy.edit.crop.y - moved.y) < 1e-6,
            JSON.stringify({ was: moved, now: amy.edit.crop, ratio: ratio }));
      await press(amyAt, 'shape-free');
      const freed = (await clipNamed('Amy')).edit.crop;
      await drag(freed.x + freed.w, freed.y + freed.h / 2, freed.x + freed.w - 0.12, freed.y + freed.h / 2);
      amy = await clipNamed('Amy');
      check('with the shape free, an edge moves on its own',
            amy.edit.crop.w < freed.w - 0.06 && Math.abs(amy.edit.crop.h - freed.h) < 1e-6, JSON.stringify({ was: freed, now: amy.edit.crop }));
      await drag(0.01, 0.01, 0.2, 0.2);
      check('and dragging outside the box does nothing', JSON.stringify((await clipNamed('Amy')).edit.crop) === JSON.stringify(amy.edit.crop));
      const kept2 = amy.edit.crop;
      await press(amyAt, 'crop');
      await looks('the crop stays on the same part of the picture', 90, true, kept2);

      /* ---------- speed and sound ---------- */
      await press(amyAt, 'speed-0.5');
      amy = await clipNamed('Amy');
      check('a speed is saved', amy.edit.speed === 0.5, JSON.stringify(amy.edit));
      check('and the one in use is marked', await run(win, `document.querySelector('.clip-editor [data-tool="speed-0.5"]').classList.contains('selected') &&
        !document.querySelector('.clip-editor [data-tool="speed-1"]').classList.contains('selected')`));
      await press(amyAt, 'mute');
      check('Remove the sound is saved', (await clipNamed('Amy')).edit.mute === true);
      await press(amyAt, 'mute');
      check('and unticked, taken away again, not left as false', (await clipNamed('Amy')).edit.mute === undefined, JSON.stringify((await clipNamed('Amy')).edit));
      const said = await run(win, `document.querySelector('.clip-editor .ed-summary').textContent`);
      check('the editor says what has been done, in words', said === 'Mirrored, turned right · Cropped · 0.5× speed', said);
      check('and that speed and sound are in the file, not the preview', await run(win, `/Speed and sound are in the saved file/.test(document.querySelector('.clip-editor').textContent)`));

      /* Done closes it, and the row keeps a short account */
      await press(amyAt, 'open');
      const closed = await run(win, `({ editors: document.querySelectorAll('.clip-editor').length,
        label: document.querySelectorAll('#clips-list .clip-row')[${amyAt}].querySelector('[data-tool="open"]').textContent })`);
      check('Done closes the editor', closed.editors === 0 && closed.label === 'Edit', JSON.stringify(closed));
      check('and the hint comes back', await run(win, `!document.getElementById('clips-hint').classList.contains('hidden') &&
        document.getElementById('clips-hint').textContent.length > 20`));
      const tags = await tagsOf(amyAt);
      check('and the row says what was done to the clip', JSON.stringify(tags) === JSON.stringify(['Mirrored, turned right', 'Cropped', '0.5× speed']), JSON.stringify(tags));
      rows = await rowsOf(win);
      check('a clip that had been saved says that it has changed since', /Changed since saved/.test(rows[amyAt].state), JSON.stringify(rows[amyAt]));

      /* ---------- the saved file is made from the same description ---------- */
      await clickRowButton(win, amyAt, 'Export');
      const amySaved = await waitFor(win, `/Saved/.test(document.querySelectorAll('#clips-list .clip-row')[${amyAt}].querySelector('.clip-state').textContent)`, 10000);
      check('exporting an edited clip works', amySaved, JSON.stringify(await rowsOf(win)));
      const ex = ffCalls().pop();
      const vf = ex && ex.argv[ex.argv.indexOf('-vf') + 1];
      check('ffmpeg is told to turn, then mirror, then crop, then change the speed, in that order',
            /^transpose=1,hflip,crop=w=trunc\(iw\*[\d.]+\/2\)\*2:h=trunc\(ih\*[\d.]+\/2\)\*2:x=trunc\(iw\*[\d.]+\/2\)\*2:y=trunc\(ih\*[\d.]+\/2\)\*2,scale=trunc\(iw\/2\)\*2:trunc\(ih\/2\)\*2,setpts=PTS\/0\.5$/.test(vf || ''), vf);
      check('with the sound slowed to match, and the crop as drawn',
            ex.argv[ex.argv.indexOf('-af') + 1] === 'atempo=0.5' &&
            vf.indexOf('iw*' + kept2.w + '/2') > 0 && vf.indexOf('x=trunc(iw*' + kept2.x + '/2)') > 0, JSON.stringify(ex.argv));
      check('and for the stretch of video it was cut from, as before',
            ex.argv[ex.argv.indexOf('-ss') + 1] === '1.000' && Math.abs(parseFloat(ex.argv[ex.argv.indexOf('-t') + 1]) - 2.4) < 0.1, JSON.stringify(ex.argv));
      rows = await rowsOf(win);
      check('afterwards it is saved, as that edit', /Saved/.test(rows[amyAt].state) && !/Changed/.test(rows[amyAt].state), JSON.stringify(rows[amyAt]));

      /* a clip with only some things done, and the buttons that take them back */
      await press(benAt, 'open');
      await press(benAt, 'flip');
      await press(benAt, 'mute');
      await press(benAt, 'crop');
      check('Crop on a clip with other edits adds the crop to them', (await clipNamed('Ben')).edit.crop && (await clipNamed('Ben')).edit.mute === true);
      await press(benAt, 'clearcrop');
      let benNow = await clipNamed('Ben');
      check('Clear takes the crop away and leaves the rest', benNow.edit && !benNow.edit.crop && benNow.edit.mute === true && benNow.edit.turn === 180 && benNow.edit.mirror === true, JSON.stringify(benNow.edit));
      await press(benAt, 'reset');
      benNow = await clipNamed('Ben');
      check('Reset takes everything away, and nothing is stored but the clip', !benNow.edit && /Nothing changed/.test(await run(win, `document.querySelector('.clip-editor .ed-summary').textContent`)), JSON.stringify(benNow));
      check('and then there is nothing to reset', await run(win, `document.querySelector('.clip-editor [data-tool="reset"]').disabled`));
      await press(benAt, 'flip');
      await press(benAt, 'mute');
      await press(benAt, 'open');
      await clickRowButton(win, benAt, 'Export');
      await waitFor(win, `/Saved/.test(document.querySelectorAll('#clips-list .clip-row')[${benAt}].querySelector('.clip-state').textContent)`, 10000);
      const exBen = ffCalls().pop();
      const vfBen = exBen && exBen.argv[exBen.argv.indexOf('-vf') + 1];
      check('a flipped clip is given a vertical flip, nothing more', vfBen === 'vflip,scale=trunc(iw/2)*2:trunc(ih/2)*2', vfBen);
      check('and a muted one has no sound taken from the video at all',
            exBen.argv.indexOf('-af') < 0 && exBen.argv.indexOf('-c:a') < 0 && exBen.argv.indexOf('0:a:0?') < 0, JSON.stringify(exBen.argv));

      /* quick cut cannot do any of this, and the window says so rather than doing it wrong */
      await run(win, `document.getElementById('clips-quick').click()`);
      await clickRowButton(win, amyAt, 'Again');
      await waitFor(win, `!document.querySelector('#clips-list .clip-bar') && /Saved/.test(document.querySelectorAll('#clips-list .clip-row')[${amyAt}].querySelector('.clip-state').textContent)`, 10000);
      const exQuick = ffCalls().pop();
      check('a quick cut of an edited clip is still re-encoded, with its edit', exQuick.argv.indexOf('libx264') >= 0 && exQuick.argv.indexOf('copy') < 0 &&
            /^transpose=1,hflip,crop=/.test(exQuick.argv[exQuick.argv.indexOf('-vf') + 1]), JSON.stringify(exQuick.argv));
      await run(win, `document.getElementById('clips-quick').click()`);

      /* ---------- it all comes back ---------- */
      const errsBefore = await run(win, `window.__errs`);
      check('the page raised no errors while editing', errsBefore.length === 0, JSON.stringify(errsBefore));
      await reopen(win);
      await run(win, `window.__errs = []; window.addEventListener('error', function(e){ window.__errs.push(String(e.message)); }); 0`);
      await run(win, `document.getElementById('tab-clips').click()`);
      rows = await rowsOf(win);
      check('after a reload the edits are on the clips', JSON.stringify(await tagsOf(rows.map((r) => r.name).indexOf('Amy'))) === JSON.stringify(['Mirrored, turned right', 'Cropped', '0.5× speed']) &&
            JSON.stringify(await tagsOf(rows.map((r) => r.name).indexOf('Ben'))) === JSON.stringify(['Flipped', 'No sound']), JSON.stringify(rows));
      check('and a clip saved with its edits still knows its file is its own', rows.every((r) => /Saved/.test(r.state) && !/Changed/.test(r.state)), JSON.stringify(rows));
      check('with no editor open until asked', (await run(win, `document.querySelectorAll('.clip-editor').length`)) === 0);

      /* turning the whole session changes the picture every saved file was made from */
      await run(win, `document.getElementById('rotate-btn').click()`);
      await wait(400);
      rows = await rowsOf(win);
      check('turning the session says that the saved files were made with it the other way', rows.every((r) => /Changed since saved/.test(r.state)), JSON.stringify(rows));
      check('and warns that a crop was drawn on the picture as it was', /crop is drawn on the picture/.test(await run(win, `document.getElementById('status').textContent`)), await run(win, `document.getElementById('status').textContent`));
      await run(win, `document.getElementById('rotate-btn').click(); document.getElementById('rotate-btn').click(); document.getElementById('rotate-btn').click()`);
      await wait(400);
      rows = await rowsOf(win);
      check('turned all the way round, they are the right ones again', rows.every((r) => /Saved/.test(r.state) && !/Changed/.test(r.state)), JSON.stringify(rows));
      const errsSoFar = await run(win, `window.__errs`);
      check('nor after a reload, turning the session round', errsSoFar.length === 0, JSON.stringify(errsSoFar));

      /* ---------- a second coach in the same vault ---------- */
      const other = new FolderStore(vault, 'sam-9z9z');
      const ckey = 'vnotes:clips:' + KEY;
      await run(win, `document.getElementById('tab-clips').click()`);
      other.set(ckey, JSON.stringify({ clips: [{ id: 'sam-1', name: 'Cat', start: 0.5, end: 0.9, edit: { mirror: true, speed: 0.5 } }] }));
      await reopen(win);
      await run(win, `document.getElementById('tab-clips').click()`);
      rows = await rowsOf(win);
      check('another coach\'s clip appears with nothing imported', rows.some((r) => r.name === 'Cat'), JSON.stringify(rows));
      check('with what she did to it, shown on it', JSON.stringify(await tagsOf(rows.map((r) => r.name).indexOf('Cat'))) === JSON.stringify(['Mirrored', '0.5× speed']),
            JSON.stringify(await tagsOf(rows.map((r) => r.name).indexOf('Cat'))));

      /* while this window stays open, she deletes one of hers and adds another - one with
         an edit that this version cannot make sense of... */
      const junkEdit = { turn: 'sideways', crop: 7, speed: 'slow', mute: 'yes', somethingNew: { a: 1 } };
      other.set(ckey, JSON.stringify({ clips: [{ id: 'sam-2', name: 'Dan', start: 4.6, end: 4.9, edit: junkEdit }], removed: { clips: ['sam-1'] } }));
      const samFile = () => sessionFiles().filter((n) => /^clips\./.test(n) && n !== clipsFile)[0];
      const samBefore = sha(path.join(sessionDir, samFile()));
      /* ...and this one renames a clip of its own, from a list that is now out of date */
      await typeName(win, 1, 'Amy S');
      await wait(700);
      const after = JSON.parse(other.get(ckey));
      const names = after.clips.map((c) => c.name).sort();
      check('renaming here does not delete what she added meanwhile', names.indexOf('Dan') >= 0, names.join(', '));
      check('nor bring back what she deleted', names.indexOf('Cat') < 0, names.join(', '));
      check('and the rename itself landed', names.indexOf('Amy S') >= 0 && names.indexOf('Ben') >= 0, names.join(', '));
      check('the renamed clip kept everything done to it', JSON.stringify((after.clips.filter((c) => c.name === 'Amy S')[0] || {}).edit) ===
            JSON.stringify((await clipNamed('Amy S')).edit) && !!(await clipNamed('Amy S')).edit.crop, JSON.stringify(after.clips));
      check('her file was not touched by any of it', sha(path.join(sessionDir, samFile())) === samBefore);
      check('an edit this version cannot read is left exactly as she wrote it',
            JSON.stringify(after.clips.filter((c) => c.name === 'Dan')[0].edit) === JSON.stringify(junkEdit), JSON.stringify(after.clips));

      /* ---------- removing a clip ---------- */
      /* Ben was made here and has a file saved from him */
      await sayYes(win);
      const beforeRemoval = await rowsOf(win);
      const benRowAt = beforeRemoval.map((r) => r.name).indexOf('Ben');
      await run(win, `document.querySelectorAll('#clips-list .clip-del')[${benRowAt}].click()`);
      await wait(600);
      rows = await rowsOf(win);
      check('removing a clip takes it off the list', benRowAt >= 0 && rows.length === beforeRemoval.length - 1 && !rows.some((r) => r.name === 'Ben'), JSON.stringify(rows));
      check('but never deletes a file that was saved from it', fs.existsSync(path.join(OUT, 'Clips', 'A session', 'Ben.mp4')) && fs.existsSync(amyFile));
      await reopen(win);
      await run(win, `document.getElementById('tab-clips').click()`);
      /* a reload shows the vault as it now is: what the other coach added is there too,
         and the clip she deleted is not */
      const reloadedNames = (await rowsOf(win)).map((r) => r.name).sort().join('|');
      check('after a reload it stays removed, and the other coach\'s current clips are there', reloadedNames === 'Amy S|Dan', reloadedNames);
      const reloaded = (await rowsOf(win)).map((r) => r.name);
      check('her clip with an edit this version cannot read shows no edit, and is otherwise an ordinary clip',
            (await tagsOf(reloaded.indexOf('Dan'))).length === 0 &&
            (await run(win, `document.querySelectorAll('#clips-list .clip-row')[${reloaded.indexOf('Dan')}].querySelector('.clip-range-text').textContent`)) === '0:04 – 0:04 · 1s');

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
      const backedClips = [].concat.apply([], Object.keys(backup.clips || {}).map((k) => backup.clips[k]));
      const amyBacked = backedClips.filter((c) => c.name === 'Amy S')[0];
      check('and what was done to each, so a restored clip is the one that was saved',
            amyBacked && amyBacked.edit && amyBacked.edit.turn === 90 && amyBacked.edit.mirror === true && amyBacked.edit.speed === 0.5 &&
            amyBacked.edit.crop && amyBacked.edit.crop.w > 0, JSON.stringify(amyBacked));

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
      check('the clip that came back has its edits', JSON.stringify(await tagsOf(restoredRows.map((r) => r.name).indexOf('Amy S'))) ===
            JSON.stringify(['Mirrored, turned right', 'Cropped', '0.5× speed']), JSON.stringify(await tagsOf(restoredRows.map((r) => r.name).indexOf('Amy S'))));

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
