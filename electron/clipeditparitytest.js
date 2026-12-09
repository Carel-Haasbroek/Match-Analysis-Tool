'use strict';
/*
 * The picture in the Clips tab's editor against the picture ffmpeg really makes.
 *
 *   npx electron electron/clipeditparitytest.js
 *
 * The editor shows a preview, drawn on a canvas, of what a clip will look like once it is saved;
 * the saved file is made by ffmpeg from the same description. They are two separate pieces of
 * machinery that have to agree about which way is "right", the order of turning and mirroring,
 * and where a crop lands - and the only way to know is to run both and look.
 *
 * So for each edit this opens the clip's editor and reads the preview, then runs the exporter's
 * own command line through a real ffmpeg, reads the first frame of what it made, and compares
 * the two on a grid of points. A picture with nothing the same left to right or top to bottom
 * (colour bars, a rainbow strip, a counter) is the source, so a preview that is turned the wrong
 * way, or a file that is, is a large difference and not a small one.
 *
 * It needs a real ffmpeg: VN_REAL_FFMPEG, else the one `npm run tools` fetches into build/tools,
 * else whatever is on PATH. With none, it says so and passes, since there is nothing to compare.
 * An old build is accepted (see adapt()) and named in the output.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { app, BrowserWindow } = require('electron');

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'vn-parity-'));
app.setPath('userData', SANDBOX);
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-media-suspend');

const cx = require('./clipexport.js');
const VIDEO = path.join(SANDBOX, 'tiny.mp4');
fs.copyFileSync(path.join(__dirname, 'fixtures', 'tiny.mp4'), VIDEO);
const SIZE = fs.statSync(VIDEO).size;
const KEY = 'vnotes:tiny.mp4_' + SIZE;

const results = [];
function check(name, cond, detail){ results.push({ name, pass: !!cond, detail }); }
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (win, code) => win.webContents.executeJavaScript(code);

/* ---------- a real ffmpeg, if there is one ---------- */
function findFfmpeg(){
  const tried = [];
  const candidates = [process.env.VN_REAL_FFMPEG, path.join(__dirname, '..', 'build', 'tools', 'ffmpeg.exe'), 'ffmpeg'];
  for (const c of candidates){
    if (!c) continue;
    tried.push(c);
    const r = spawnSync(c, ['-version'], { encoding: 'utf8' });
    if (!r.error && r.status === 0) return { exe: c, version: (r.stdout || '').split('\n')[0] };
  }
  return { exe: null, tried };
}
const FF = findFfmpeg();

/* An old build (2013's, say) does not know -hide_banner, and refuses an optional audio map on a
   video with no sound. Neither has anything to do with the picture, so they are taken off for
   such a build and the filters - the thing being compared - go through untouched. A current
   build gets the exporter's arguments exactly. */
function adapt(args){
  const modern = spawnSync(FF.exe, ['-hide_banner', '-version'], { encoding: 'utf8' }).status === 0;
  if (modern) return args;
  const a = args.filter((x) => x !== '-hide_banner');
  const i = a.indexOf('0:a:0?');
  if (i > 0) a.splice(i - 1, 2);
  return a.map((x) => (x === 'aac' ? 'libvo_aacenc' : x));
}

/* the first frame of what the exporter's command line makes, as raw rgb */
function exportedFrame(edit, rotation){
  const out = path.join(SANDBOX, 'out-' + Math.random().toString(36).slice(2) + '.mp4');
  const args = adapt(cx.buildClipArgs({ src: VIDEO, start: 1, end: 2, out, edit, rotation }));
  const made = spawnSync(FF.exe, args, { encoding: 'utf8', maxBuffer: 1 << 26 });
  if (made.status !== 0) return { error: (made.stderr || '').split('\n').slice(-4).join(' | '), args };
  const probe = spawnSync(FF.exe, ['-i', out], { encoding: 'utf8' }).stderr || '';
  const dim = /Video:.*?,\s*(\d{2,5})x(\d{2,5})/.exec(probe);
  const raw = spawnSync(FF.exe, ['-i', out, '-vframes', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { maxBuffer: 1 << 27 });
  fs.rmSync(out, { force: true });
  if (!dim || raw.status !== 0) return { error: 'could not read the frame back: ' + probe.split('\n').slice(-3).join(' | '), args };
  return { w: +dim[1], h: +dim[2], data: raw.stdout, args };
}

const COLS = 24, ROWS = 24;
function gridOf(frame){
  const cells = [];
  for (let j = 0; j < ROWS; j++) for (let i = 0; i < COLS; i++){
    const px = Math.min(frame.w - 3, Math.max(0, Math.round((i + 0.5) / COLS * frame.w) - 1));
    const py = Math.min(frame.h - 3, Math.max(0, Math.round((j + 0.5) / ROWS * frame.h) - 1));
    const s = [0, 0, 0];
    for (let dy = 0; dy < 3; dy++) for (let dx = 0; dx < 3; dx++){
      const at = ((py + dy) * frame.w + (px + dx)) * 3;
      s[0] += frame.data[at]; s[1] += frame.data[at + 1]; s[2] += frame.data[at + 2];
    }
    cells.push([s[0] / 9, s[1] / 9, s[2] / 9]);
  }
  return cells;
}
function differ(a, b){
  let t = 0;
  for (let i = 0; i < a.length; i++) t += (Math.abs(a[i][0] - b[i][0]) + Math.abs(a[i][1] - b[i][1]) + Math.abs(a[i][2] - b[i][2])) / 3;
  return t / a.length;
}

/* the same grid, read off the preview's canvas */
const GRID = `window.__grid = function(cols, rows){
  var cv = document.querySelector('.clip-editor canvas'), ctx = cv.getContext('2d'), out = [];
  for (var j = 0; j < rows; j++) for (var i = 0; i < cols; i++){
    var px = Math.min(cv.width - 3, Math.max(0, Math.round((i + .5) / cols * cv.width) - 1));
    var py = Math.min(cv.height - 3, Math.max(0, Math.round((j + .5) / rows * cv.height) - 1));
    var d = ctx.getImageData(px, py, 3, 3).data, s = [0, 0, 0];
    for (var k = 0; k < d.length; k += 4){ s[0] += d[k]; s[1] += d[k + 1]; s[2] += d[k + 2]; }
    out.push([s[0] / 9, s[1] / 9, s[2] / 9]);
  }
  return { w: cv.width, h: cv.height, cells: out };
}; 0`;

/* what is done to each clip: a name, and the edit as it is stored */
const CASES = [
  ['as filmed', null],
  ['mirrored', { mirror: true }],
  ['flipped', { turn: 180, mirror: true }],
  ['turned right', { turn: 90 }],
  ['turned left', { turn: 270 }],
  ['turned half way', { turn: 180 }],
  ['turned right, then mirrored', { turn: 90, mirror: true }],
  ['turned left, then mirrored', { turn: 270, mirror: true }],
  ['cropped to the middle', { crop: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 } }],
  ['cropped to the right third', { crop: { x: 0.6667, y: 0, w: 0.3333, h: 1 } }],
  ['cropped to a corner', { crop: { x: 0, y: 0, w: 0.4, h: 0.3 } }],
  ['turned right and cropped', { turn: 90, crop: { x: 0, y: 0.2, w: 1, h: 0.5 } }],
  ['mirrored, turned left and cropped', { turn: 270, mirror: true, crop: { x: 0.1, y: 0.1, w: 0.6, h: 0.5 } }]
];

function finish(){
  let failed = 0;
  for (const r of results){
    if (!r.pass) failed++;
    console.log((r.pass ? '  ok   ' : '  FAIL ') + r.name + (r.pass || !r.detail ? '' : '  -> ' + r.detail));
  }
  console.log(failed ? '\n' + failed + ' FAILURE(S)\n' : '\nedit parity checks passed\n');
  try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch (e) {}
  app.exit(failed ? 1 : 0);
}

if (!FF.exe){
  console.log('  skip no ffmpeg to compare with (set VN_REAL_FFMPEG, run `npm run tools`, or put one on PATH); tried ' + FF.tried.join(', '));
  console.log('\nedit parity checks passed (nothing to compare with)\n');
  app.whenReady().then(() => app.exit(0));
} else {
  console.log('  using ' + FF.version + '  [' + FF.exe + ']');
  process.env.VN_TEST_TOOLS = JSON.stringify({});
  require('./main.js');

  app.whenReady().then(() => {
    const poll = setInterval(async () => {
      const wins = BrowserWindow.getAllWindows();
      if (!wins.length) return;
      const win = wins[0];
      if (win.webContents.isLoading()) return;
      clearInterval(poll);

      try {
        await wait(1500);
        const clips = CASES.map((c, i) => {
          /* all start together, so the list orders them by id: padded, that is the order here */
          const rec = { id: 'p' + String(i).padStart(2, '0'), name: c[0], start: 1, end: 2, created: i };
          if (c[1]) rec.edit = c[1];
          return rec;
        });
        await run(win, `(async function(){
          await window.storage.set('vnotes:prefs', JSON.stringify({ userName: 'Joe', authorId: 'test' }));
          await window.storage.set('vnotes:index', JSON.stringify([{
            key: ${JSON.stringify(KEY)}, kind: 'file', label: 'tiny.mp4', customName: 'Parity',
            fileName: 'tiny.mp4', fileSize: ${SIZE}, filePath: ${JSON.stringify(VIDEO)}, noteCount: 0, lastOpened: Date.now()
          }]));
          await window.storage.set(${JSON.stringify('vnotes:clips:' + KEY)}, ${JSON.stringify(JSON.stringify({ clips }))});
        })()`);
        await wait(600);
        await run(win, `location.reload()`);
        await wait(2500);
        await run(win, `document.querySelectorAll('.recent-row .recent-label')[0].click()`);
        await wait(2500);
        await run(win, `document.getElementById('tab-clips').click()`);
        await run(win, GRID);
        const names = await run(win, `[].slice.call(document.querySelectorAll('#clips-list .clip-name')).map(function(i){ return i.value; })`);
        check('the clips are there to look at', names.length === CASES.length, JSON.stringify(names));

        /* the same cases with the session turned the way a sideways video is put right */
        for (const rotation of [0, 90]){
          if (rotation){
            await run(win, `document.getElementById('rotate-btn').click()`);
            await wait(400);
          }
          const label = rotation ? ' (session turned 90°)' : '';
          const plain = exportedFrame(null, rotation);
          check('a real ffmpeg makes the plain clip' + label, !plain.error, plain.error);
          if (plain.error) continue;
          const plainGrid = gridOf(plain);

          for (let i = 0; i < CASES.length; i++){
            const [name, edit] = CASES[i];
            await run(win, `document.querySelectorAll('#clips-list .clip-row')[${i}].querySelector('[data-tool="open"]').click()`);
            await wait(550);
            const seen = await run(win, `window.__grid(${COLS}, ${ROWS})`);
            await run(win, `document.querySelectorAll('#clips-list .clip-row')[${i}].querySelector('[data-tool="open"]').click()`);
            await wait(150);

            const made = exportedFrame(edit, rotation);
            if (made.error){ check(name + label + ': ffmpeg made it', false, made.error); continue; }
            const sameShape = Math.abs(seen.w / seen.h - made.w / made.h) < 0.04;
            const d = differ(seen.cells, gridOf(made));
            const unedited = differ(seen.cells, plainGrid);
            check(name + label + ': the preview and the file are the same shape (' + made.w + '×' + made.h + ')', sameShape,
                  'preview ' + seen.w + '×' + seen.h + ', file ' + made.w + '×' + made.h);
            check(name + label + ': and the same picture (difference ' + d.toFixed(1) + ' of 255)', d < 16, 'difference ' + d.toFixed(1));
            if (edit && sameShape){
              /* a measure that could not tell an edited picture from the plain one would pass anything */
              check(name + label + ': and is not just the plain picture (' + unedited.toFixed(1) + ' away from that)', unedited > d + 6,
                    'from the plain clip ' + unedited.toFixed(1) + ', from the file ' + d.toFixed(1));
            }
          }
        }
      } catch (err) {
        check('test ran without throwing', false, String(err && err.stack || err));
      }
      finish();
    }, 250);

    setTimeout(() => {
      check('finished within the time allowed (stopped after: ' + (results.length ? results[results.length - 1].name : 'nothing') + ')', false);
      finish();
    }, 240000);
  });
}
