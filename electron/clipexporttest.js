'use strict';
/*
 * Cutting clips, without anyone's real footage.
 *
 *   node electron/clipexporttest.js
 *
 * The first half is offline: ffmpeg is replaced by fixtures/fake-ffmpeg.js, so what is
 * proved is everything the app does around the encoder - the file name a student gets,
 * what is put on the command line, that an existing clip is never overwritten, what is
 * said when something goes wrong, and that Cancel stops the whole tree.
 *
 * The second half uses the real ffmpeg, and runs only if this machine has one that the
 * app would ship (build/tools/ after `npm run tools`). The one on PATH is never used, and
 * a missing one is a skip, not a failure: it generates a short test card, cuts a clip out
 * of it, and measures what came out.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const { Tools } = require('./tools');
const cx = require('./clipexport');

let failures = 0;
function ok(name, cond, detail){
  if (cond) console.log('  ok   ' + name);
  else { failures++; console.log('  FAIL ' + name + (detail ? '  -> ' + detail : '')); }
}
function eq(name, a, b){ ok(name, a === b, JSON.stringify(a) + ' != ' + JSON.stringify(b)); }
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const FAKE = path.join(__dirname, 'fixtures', 'fake-ffmpeg.js');
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'vn-cliptest-'));
const LOG = path.join(SANDBOX, 'calls.log');
process.env.FAKE_FFMPEG_LOG = LOG;
const calls = () => (fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : []);

const fakeTools = () => new Tools({ config: {}, fixed: { ffmpeg: { exe: process.execPath, args: [FAKE] } } });

function names(){
  console.log('\nthe name a student gets');
  eq('a plain name is kept', cx.safeFileName('Amy'), 'Amy');
  eq('a time loses its colon', cx.safeFileName('Round 2 12:03–12:41'), 'Round 2 12.03–12.41');
  eq('characters Windows refuses become spaces', cx.safeFileName('a<b>c:d"e/f\\g|h?i*j'), 'a b c d e f g h i j');
  eq('and the spaces are tidied', cx.safeFileName('  Amy   (  1st  )  '), 'Amy ( 1st )');
  eq('no trailing dot or space, which Windows silently drops', cx.safeFileName('Amy. . '), 'Amy');
  eq('no leading dot either', cx.safeFileName('...hidden'), 'hidden');
  eq('a reserved device name is not used as it is', cx.safeFileName('CON'), '_CON');
  eq('even with an extension', cx.safeFileName('nul.txt'), '_nul.txt');
  eq('nothing at all falls back', cx.safeFileName('   '), 'Clip');
  eq('and the fallback can be chosen', cx.safeFileName('???', 'Session'), 'Session');
  eq('null is nothing', cx.safeFileName(null), 'Clip');
  eq('a long name is cut to a hundred characters', Array.from(cx.safeFileName('x'.repeat(300))).length, 100);
  ok('without breaking an emoji in half',
     (() => { const n = cx.safeFileName('a'.repeat(99) + '😀😀'); return !/[\ud800-\udbff]$/.test(n); })());
  eq('accents and other scripts survive', cx.safeFileName('Zoë – 张伟'), 'Zoë – 张伟');

  const dir = fs.mkdtempSync(path.join(SANDBOX, 'u-'));
  eq('the first name is free', cx.uniquePath(dir, 'Amy', '.mp4'), path.join(dir, 'Amy.mp4'));
  fs.writeFileSync(path.join(dir, 'Amy.mp4'), 'x');
  eq('the second gets (2)', cx.uniquePath(dir, 'Amy', '.mp4'), path.join(dir, 'Amy (2).mp4'));
  fs.writeFileSync(path.join(dir, 'Amy (2).mp4'), 'x');
  eq('and the third (3)', cx.uniquePath(dir, 'Amy', '.mp4'), path.join(dir, 'Amy (3).mp4'));
}

function commandLines(){
  console.log('\nwhat goes on the command line');
  const base = { src: 'C:\\Videos\\stream [abc].mp4', start: 120.5, end: 150, out: 'C:\\Out\\Amy.mp4.part' };
  let a = cx.buildClipArgs(base);

  ok('every argument is a string', a.every((x) => typeof x === 'string'));
  eq('the cut starts where it was asked', a[a.indexOf('-ss') + 1], '120.500');
  ok('and the seek comes before the input, which is the fast way', a.indexOf('-ss') < a.indexOf('-i'));
  eq('the source is passed whole, spaces and brackets included', a[a.indexOf('-i') + 1], base.src);
  eq('-t is how long to keep, not where to stop', a[a.indexOf('-t') + 1], '29.500');
  ok('and it comes before the input too, so it counts the source\'s seconds', a.indexOf('-t') < a.indexOf('-i'));
  eq('the output is last', a[a.length - 1], base.out);
  eq('as an mp4, whatever the temporary name ends in', a[a.indexOf('-f') + 1], 'mp4');
  ok('it will overwrite only its own temporary file', a.indexOf('-y') >= 0);
  ok('video is re-encoded as H.264', a.indexOf('libx264') >= 0 && a.indexOf('-crf') >= 0);
  ok('sound as AAC', a[a.indexOf('-c:a') + 1] === 'aac');
  ok('the first video and the first audio only, and audio is optional',
     a.indexOf('0:v:0') >= 0 && a.indexOf('0:a:0?') >= 0);
  ok('and it plays on a phone straight away', a.indexOf('+faststart') >= 0 && a.indexOf('yuv420p') >= 0);
  ok('an odd-sized picture cannot stop it', /scale=trunc\(iw\/2\)\*2:trunc\(ih\/2\)\*2/.test(a[a.indexOf('-vf') + 1]));
  ok('progress is read from a pipe', a[a.indexOf('-progress') + 1] === 'pipe:1');
  ok('it never waits for a keypress', a.indexOf('-nostdin') >= 0);

  a = cx.buildClipArgs(Object.assign({}, base, { quick: true }));
  ok('a quick cut copies instead of encoding', a.indexOf('copy') >= 0 && a.indexOf('libx264') < 0);

  eq('no turn, no filter', cx.rotationFilter(0), '');
  eq('a quarter turn clockwise', cx.rotationFilter(90), 'transpose=1');
  eq('half a turn', cx.rotationFilter(180), 'hflip,vflip');
  eq('a quarter turn the other way', cx.rotationFilter(270), 'transpose=2');
  eq('-90 is 270', cx.rotationFilter(-90), 'transpose=2');
  eq('450 is 90', cx.rotationFilter(450), 'transpose=1');
  eq('nonsense is no turn', cx.rotationFilter('sideways'), '');

  a = cx.buildClipArgs(Object.assign({}, base, { rotation: 90 }));
  ok('a turned picture is turned in the clip', /^transpose=1,scale=/.test(a[a.indexOf('-vf') + 1]));
  a = cx.buildClipArgs(Object.assign({}, base, { rotation: 90, quick: true }));
  ok('and a quick cut cannot turn it, so it is encoded after all', a.indexOf('libx264') >= 0 && a.indexOf('copy') < 0);
}

/* the command line for a clip that has had things done to it */
function edits(){
  console.log('\nwhat an edit puts on the command line');
  const base = { src: 'C:\\Videos\\stream.mp4', start: 10, end: 14, out: 'C:\\Out\\Amy.mp4.part' };
  const make = (extra) => cx.buildClipArgs(Object.assign({}, base, extra));
  const vf = (a) => a[a.indexOf('-vf') + 1];
  const EVEN = 'scale=trunc(iw/2)*2:trunc(ih/2)*2';
  const has = (a, x) => a.indexOf(x) >= 0;

  eq('mirrored', vf(make({ edit: { mirror: true } })), 'hflip,' + EVEN);
  eq('flipped is a vertical flip and nothing more', vf(make({ edit: { turn: 180, mirror: true } })), 'vflip,' + EVEN);
  eq('turned right', vf(make({ edit: { turn: 90 } })), 'transpose=1,' + EVEN);
  eq('turned left', vf(make({ edit: { turn: 270 } })), 'transpose=2,' + EVEN);
  eq('turned half way', vf(make({ edit: { turn: 180 } })), 'hflip,vflip,' + EVEN);
  eq('mirrored after a quarter turn', vf(make({ edit: { turn: 90, mirror: true } })), 'transpose=1,hflip,' + EVEN);
  eq('and after the other quarter', vf(make({ edit: { turn: 270, mirror: true } })), 'transpose=2,hflip,' + EVEN);
  eq('the session\'s turn and the clip\'s add up', vf(make({ rotation: 90, edit: { turn: 90 } })), 'hflip,vflip,' + EVEN);
  eq('all the way round is none', vf(make({ rotation: 270, edit: { turn: 90 } })), EVEN);
  eq('the session\'s turn alone is as before', vf(make({ rotation: 90 })), 'transpose=1,' + EVEN);
  eq('a clip with no edit is as before', vf(make({})), EVEN);
  eq('and so is one whose edit changes nothing', vf(make({ edit: { turn: 0, speed: 1, mirror: false } })), EVEN);

  eq('a crop is given as fractions of the picture it is cut from',
     vf(make({ edit: { crop: { x: 0.25, y: 0.1, w: 0.5, h: 0.8 } } })),
     'crop=w=trunc(iw*0.5/2)*2:h=trunc(ih*0.8/2)*2:x=trunc(iw*0.25/2)*2:y=trunc(ih*0.1/2)*2,' + EVEN);
  eq('after any turning and mirroring, because that is where it was drawn',
     vf(make({ edit: { turn: 90, mirror: true, crop: { x: 0, y: 0, w: 1, h: 0.5 } } })),
     'transpose=1,hflip,crop=w=trunc(iw*1/2)*2:h=trunc(ih*0.5/2)*2:x=trunc(iw*0/2)*2:y=trunc(ih*0/2)*2,' + EVEN);
  ok('a small fraction is never written with an exponent', !/e-/.test(vf(make({ edit: { crop: { x: 0.0001, y: 0.0001, w: 0.0501, h: 0.0501 } } }))));
  eq('and keeps its four places', cx.cropFilter({ x: 0.1235, y: 0, w: 0.3333, h: 0.5 }),
     'crop=w=trunc(iw*0.3333/2)*2:h=trunc(ih*0.5/2)*2:x=trunc(iw*0.1235/2)*2:y=trunc(ih*0/2)*2');

  let a = make({ edit: { speed: 0.5 } });
  eq('slow motion stretches the picture', vf(a), EVEN + ',setpts=PTS/0.5');
  eq('and the sound with it', a[a.indexOf('-af') + 1], 'atempo=0.5');
  eq('a quarter speed is two halves of the sound', make({ edit: { speed: 0.25 } })[make({ edit: { speed: 0.25 } }).indexOf('-af') + 1], 'atempo=0.5,atempo=0.5');
  eq('twice as fast', vf(make({ edit: { speed: 2 } })), EVEN + ',setpts=PTS/2');
  eq('and its sound', make({ edit: { speed: 2 } })[make({ edit: { speed: 2 } }).indexOf('-af') + 1], 'atempo=2');
  eq('one and a half', make({ edit: { speed: 1.5 } })[make({ edit: { speed: 1.5 } }).indexOf('-af') + 1], 'atempo=1.5');
  eq('three quarters', make({ edit: { speed: 0.75 } })[make({ edit: { speed: 0.75 } }).indexOf('-af') + 1], 'atempo=0.75');
  eq('four times is two doubles', cx.tempoFilters(4).join(','), 'atempo=2,atempo=2');
  eq('a speed between steps is a half and the rest', cx.tempoFilters(0.3).join(','), 'atempo=0.5,atempo=0.6');
  eq('as filmed is nothing at all', cx.tempoFilters(1).length, 0);
  eq('and so is nonsense', cx.tempoFilters('fast').length + cx.tempoFilters(-2).length + cx.tempoFilters(0).length, 0);
  ok('as filmed adds no sound filter', !has(make({}), '-af') && !has(make({ edit: { mirror: true } }), '-af'));
  eq('the length asked for is still the source\'s, however slow', a[a.indexOf('-t') + 1], '4.000');

  a = make({ edit: { mute: true } });
  ok('muting takes no sound at all', !has(a, '0:a:0?') && !has(a, '-c:a') && !has(a, '-af'), JSON.stringify(a));
  ok('but still has the picture', has(a, '0:v:0') && has(a, 'libx264'));
  a = make({ edit: { mute: true, speed: 0.5 } });
  ok('and a muted slow clip has no sound filter either', !has(a, '-af') && vf(a).indexOf('setpts=PTS/0.5') > 0);
  ok('with sound, the first audio track is taken if there is one', has(make({ edit: { mirror: true } }), '0:a:0?') && has(make({ edit: { mirror: true } }), 'aac'));

  a = make({ quick: true, edit: { mirror: true } });
  ok('a quick cut cannot mirror, so it is encoded after all', has(a, 'libx264') && !has(a, 'copy'));
  a = make({ quick: true, edit: { mute: true } });
  ok('nor drop the sound without re-encoding the rest', has(a, 'libx264') && !has(a, 'copy'));
  a = make({ quick: true, edit: { speed: 0.5 } });
  ok('nor change the speed', has(a, 'libx264') && !has(a, 'copy'));
  a = make({ quick: true, edit: { crop: { x: 0, y: 0, w: 0.5, h: 0.5 } } });
  ok('nor crop', has(a, 'libx264') && !has(a, 'copy'));
  a = make({ quick: true, edit: { speed: 1 } });
  ok('but an edit that changes nothing leaves it a copy', has(a, 'copy') && !has(a, 'libx264'));
  ok('the trim is still exact for an edited clip', make({ edit: { mirror: true } })[make({ edit: { mirror: true } }).indexOf('-ss') + 1] === '10.000');

  const junk = [null, 5, 'mirror', [1, 2], { turn: 'x', speed: NaN, crop: { x: 'a' } }, { speed: -3 }, { crop: 7 }];
  junk.forEach((j, i) => {
    const out = make({ edit: j });
    ok('rubbish for an edit (' + i + ') is ignored or made safe, never put on the command line',
       out.every((x) => typeof x === 'string' && !/NaN|undefined|Infinity/.test(x)), JSON.stringify(out));
  });
  eq('a speed beyond the range is held to it', make({ edit: { speed: 100 } })[make({ edit: { speed: 100 } }).indexOf('-af') + 1], 'atempo=2,atempo=2');
  eq('and the other end', make({ edit: { speed: 0.01 } })[make({ edit: { speed: 0.01 } }).indexOf('-af') + 1], 'atempo=0.5,atempo=0.5');
}

function readingOutput(){
  console.log('\nreading what ffmpeg says');
  eq('a time line is seconds', cx.parseProgress('out_time=00:01:02.500000').time, 62.5);
  eq('hours count', cx.parseProgress('out_time=01:00:00.000000').time, 3600);
  eq('the end is the end', cx.parseProgress('progress=end').done, true);
  eq('the middle is not', cx.parseProgress('progress=continue'), null);
  eq('a time ffmpeg does not know yet is not a time', cx.parseProgress('out_time=N/A'), null);
  eq('a frame count is read', cx.parseProgress('frame=48').frame, 48);
  ok('a file with frames is a clip, however small', !cx.looksEmpty({ size: 900, reported: true, frames: 3, encoded: 0 }));
  ok('so is one with time but no frame count (sound only)', !cx.looksEmpty({ size: 900, reported: true, frames: 0, encoded: 1.2 }));
  ok('a header with nothing encoded is not', cx.looksEmpty({ size: 262, reported: true, frames: 0, encoded: 0 }));
  ok('nor is a large one with nothing encoded', cx.looksEmpty({ size: 50000, reported: true, frames: 0, encoded: 0 }));
  ok('a run that said nothing is judged on its size', !cx.looksEmpty({ size: 300, reported: false }) && cx.looksEmpty({ size: 0, reported: false }));
  eq('nothing is nothing', cx.parseProgress(''), null);

  const cases = [
    ['av_interleaved_write_frame(): No space left on device', 'space'],
    ['Error opening output file x.mp4: Permission denied', 'denied'],
    ['C:\\v\\x.mp4: No such file or directory', 'source'],
    ['x.mp4: Invalid data found when processing input', 'unreadable'],
    ['Unrecognized option \'hide_banner\'.', 'tool'],
    ['Unknown encoder \'libx264\'', 'tool'],
    ['something never seen before', 'failed']
  ];
  cases.forEach((c) => eq('"' + c[0].slice(0, 42) + '" is ' + c[1], cx.classifyError(c[0]).code, c[1]));
  ok('every message is a sentence for a person',
     cases.every((c) => /^[A-Z].+[.]$/.test(cx.classifyError(c[0]).message)));
}

async function offline(){
  console.log('\nexporting, against the stand-in');
  const src = path.join(SANDBOX, 'stream [abc].mp4');
  fs.writeFileSync(src, Buffer.alloc(8192, 3));
  const out = path.join(SANDBOX, 'Videos');
  const events = [];
  const ex = cx.createExporter({ tools: fakeTools(), onProgress: (p) => events.push(p) });
  const job = (extra) => Object.assign({ id: 'c1', src, start: 120, end: 150, name: 'Amy', sessionName: 'Sub Kings : 25 Dec', dir: out }, extra || {});

  delete process.env.FAKE_FFMPEG_MODE;
  let r = await ex.exportClip(job());
  ok('a clip is made', r.ok, JSON.stringify(r));
  eq('under Clips, in a folder for the session, named for the student',
     r.path, path.join(out, 'Clips', 'Sub Kings 25 Dec', 'Amy.mp4'));
  ok('a file is there, and no half-finished one beside it',
     fs.existsSync(r.path) && !fs.existsSync(r.path + '.part') && fs.readdirSync(path.dirname(r.path)).length === 1,
     fs.readdirSync(path.dirname(r.path)).join(', '));
  ok('progress arrived, rising to the end',
     events.length >= 3 && events[events.length - 1].phase === 'done' &&
     events.filter((e) => e.phase === 'exporting').every((e) => e.percent >= 0 && e.percent <= 100));
  ok('and every event says which clip it is for', events.every((e) => e.id === 'c1'));
  ok('the source was not touched', fs.statSync(src).size === 8192);

  const a = calls().pop().argv;
  eq('ffmpeg was given the temporary name', a[a.length - 1], r.path + '.part');
  eq('and the clip\'s own length', a[a.indexOf('-t') + 1], '30.000');

  r = await ex.exportClip(job());
  eq('the same name again is a new file, not an overwrite', path.basename(r.path), 'Amy (2).mp4');
  eq('and again', path.basename((await ex.exportClip(job())).path), 'Amy (3).mp4');
  eq('and the first is still exactly as it was', fs.statSync(path.join(out, 'Clips', 'Sub Kings 25 Dec', 'Amy.mp4')).size, 4096);

  r = await ex.exportClip(job({ name: '  CON  ', sessionName: '???' }));
  ok('a dangerous name is made safe', r.ok && path.basename(r.path) === '_CON.mp4' && path.basename(path.dirname(r.path)) === 'Session', r.path);

  /* ---------- an edited clip goes through the same door ---------- */
  events.length = 0;
  r = await ex.exportClip(job({ name: 'Mirrored slow', rotation: 90, edit: { mirror: true, speed: 0.5, crop: { x: 0, y: 0, w: 0.5, h: 0.5 } } }));
  ok('an edited clip is made', r.ok, JSON.stringify(r));
  const ea = calls().pop().argv;
  const evf = ea[ea.indexOf('-vf') + 1];
  ok('with the edit on the command line, after the session\'s own turn',
     /^transpose=1,hflip,crop=w=trunc\(iw\*0\.5\/2\)\*2.*,setpts=PTS\/0\.5$/.test(evf), evf);
  eq('and the sound slowed to match', ea[ea.indexOf('-af') + 1], 'atempo=0.5');
  eq('still asking for the clip\'s own length of source', ea[ea.indexOf('-t') + 1], '30.000');
  ok('and still finishing at a hundred per cent', events.length && events[events.length - 1].phase === 'done');
  r = await ex.exportClip(job({ name: 'Nonsense edit', edit: { turn: 'x', crop: 'all', speed: 'fast' } }));
  ok('an edit that is nonsense is ignored rather than refused', r.ok, JSON.stringify(r));
  const na = calls().pop().argv;
  ok('and the clip is the plain one', na[na.indexOf('-vf') + 1] === 'scale=trunc(iw/2)*2:trunc(ih/2)*2' && na.indexOf('-af') < 0);
  r = await ex.exportClip(job({ name: 'Quick edited', quick: true, edit: { mirror: true } }));
  const qa = calls().pop().argv;
  ok('a quick cut with an edit is encoded, as the window says it will be', r.ok && qa.indexOf('libx264') >= 0 && qa.indexOf('copy') < 0);

  /* ---------- refusals, before anything is started ---------- */
  const n = calls().length;
  eq('an end before the start is refused', (await ex.exportClip(job({ start: 50, end: 40 }))).error.code, 'range');
  eq('an empty clip is refused', (await ex.exportClip(job({ start: 5, end: 5 }))).error.code, 'range');
  eq('so is a negative start', (await ex.exportClip(job({ start: -1, end: 5 }))).error.code, 'range');
  eq('and a start that is not a number', (await ex.exportClip(job({ start: 'x' }))).error.code, 'range');
  eq('and a clip longer than eight hours', (await ex.exportClip(job({ start: 0, end: 9 * 3600 }))).error.code, 'range');
  eq('a missing source is reported as one', (await ex.exportClip(job({ src: path.join(SANDBOX, 'gone.mp4') }))).error.code, 'source');
  eq('a source that is not absolute is refused', (await ex.exportClip(job({ src: 'stream.mp4' }))).error.code, 'source');
  eq('a folder that is not absolute is refused', (await ex.exportClip(job({ dir: 'Videos' }))).error.code, 'folder');
  eq('and ffmpeg was never started for any of them', calls().length, n);

  const small = cx.createExporter({ tools: fakeTools(), freeBytes: () => 1000 });
  eq('a drive that is too full is refused before anything is written', (await small.exportClip(job())).error.code, 'space');
  eq('still without starting ffmpeg', calls().length, n);

  const none = cx.createExporter({ tools: new Tools({ packaged: true, userData: path.join(SANDBOX, 'nowhere'), resources: path.join(SANDBOX, 'nowhere'), config: {} }) });
  const nr = await none.exportClip(job());
  ok('with no ffmpeg it says so, unless this machine has built one', nr.ok || nr.error.code === 'tools');

  /* ---------- failures while it runs ---------- */
  const before = fs.readdirSync(path.join(out, 'Clips', 'Sub Kings 25 Dec')).length;
  process.env.FAKE_FFMPEG_MODE = 'fail';
  r = await ex.exportClip(job({ name: 'Broken' }));
  eq('an unreadable video is reported as one', r.error && r.error.code, 'unreadable');
  process.env.FAKE_FFMPEG_MODE = 'nospace';
  r = await ex.exportClip(job({ name: 'Broken' }));
  eq('a drive that fills up part-way is reported as one', r.error && r.error.code, 'space');
  process.env.FAKE_FFMPEG_MODE = 'empty';
  r = await ex.exportClip(job({ name: 'Broken' }));
  eq('a run that wrote nothing is not called a clip', r.error && r.error.code, 'empty');
  ok('and none of them left anything behind',
     fs.readdirSync(path.join(out, 'Clips', 'Sub Kings 25 Dec')).length === before,
     fs.readdirSync(path.join(out, 'Clips', 'Sub Kings 25 Dec')).join(', '));
  delete process.env.FAKE_FFMPEG_MODE;
}

async function cancelling(){
  console.log('\ncancelling');
  const src = path.join(SANDBOX, 'long.mp4');
  fs.writeFileSync(src, Buffer.alloc(1024, 3));
  const kidFile = path.join(SANDBOX, 'ffkid.pid');
  process.env.FAKE_FFMPEG_MODE = 'slow';
  process.env.FAKE_FFMPEG_KID = kidFile;

  const events = [];
  const ex = cx.createExporter({ tools: fakeTools(), onProgress: (p) => events.push(p) });
  const out = path.join(SANDBOX, 'Slow');
  const job = { id: 's1', src, start: 0, end: 60, name: 'Slow one', sessionName: 'S', dir: out };

  const running = ex.exportClip(job);
  for (let i = 0; i < 60 && !(events.length && fs.existsSync(kidFile)); i++) await wait(100);
  ok('an export is under way', events.length > 0 && fs.existsSync(kidFile));
  eq('the exporter says it is busy', ex.isBusy(), true);
  eq('a second is turned away', (await ex.exportClip(job)).error.code, 'busy');

  const kid = parseInt(fs.readFileSync(kidFile, 'utf8'), 10);
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
  ok('it has a child process of its own', alive(kid));

  ex.cancel();
  const res = await running;
  eq('cancelling ends it as cancelled', res.error && res.error.code, 'cancelled');
  eq('and the exporter is free again', ex.isBusy(), false);
  let gone = false;
  for (let i = 0; i < 40 && !gone; i++){ gone = !alive(kid); if (!gone) await wait(100); }
  ok('the process it had started is gone too', gone);
  ok('and no half clip is left in the folder',
     !fs.existsSync(path.join(out, 'Clips', 'S')) || fs.readdirSync(path.join(out, 'Clips', 'S')).length === 0,
     fs.existsSync(path.join(out, 'Clips', 'S')) ? fs.readdirSync(path.join(out, 'Clips', 'S')).join(', ') : '');
  delete process.env.FAKE_FFMPEG_MODE;
  delete process.env.FAKE_FFMPEG_KID;
}

/* ---------- the real thing ---------- */

const run = (exe, args) => new Promise((resolve) => {
  execFile(exe, args, { windowsHide: true, timeout: 120000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
    resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout), stderr: String(stderr) });
  });
});

/* what ffmpeg reports about a file: its length in seconds and its picture size */
async function inspect(exe, file){
  const r = await run(exe, ['-hide_banner', '-i', file]);
  const d = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(r.stderr);
  const v = /Video:.*?,\s*(\d{2,5})x(\d{2,5})/.exec(r.stderr);
  return {
    seconds: d ? (+d[1]) * 3600 + (+d[2]) * 60 + parseFloat(d[3]) : null,
    width: v ? +v[1] : null, height: v ? +v[2] : null,
    h264: /Video:\s*h264/.test(r.stderr), aac: /Audio:\s*aac/.test(r.stderr)
  };
}

async function real(){
  console.log('\nwith the real ffmpeg');
  const tools = new Tools({ config: {} });
  const ff = tools.find('ffmpeg');
  if (!ff){ console.log('  skip no ffmpeg in build/tools (run `npm run tools` to fetch it); the offline checks above still ran'); return; }

  const enc = await run(ff.exe, ['-hide_banner', '-encoders']);
  if (enc.code !== 0 || !/libx264/.test(enc.stdout) || !/\baac\b/.test(enc.stdout)){
    console.log('  skip the ffmpeg in build/tools cannot encode H.264 and AAC');
    return;
  }

  const dir = path.join(SANDBOX, 'real');
  fs.mkdirSync(dir, { recursive: true });
  const src = path.join(dir, 'card [test].mp4');
  const made = await run(ff.exe, ['-hide_banner', '-y',
    '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=25:duration=6',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6',
    '-c:v', 'libx264', '-g', '125', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', src]);
  ok('a six second test card is made', made.code === 0 && fs.existsSync(src), made.stderr.slice(-300));
  const source = await inspect(ff.exe, src);
  ok('and it is six seconds', source.seconds !== null && Math.abs(source.seconds - 6) < 0.3, JSON.stringify(source));

  const ex = cx.createExporter({ tools });
  const job = (x) => Object.assign({ id: 'r1', src, start: 2, end: 4, name: 'Real', sessionName: 'Real session', dir }, x || {});

  let r = await ex.exportClip(job());
  ok('a clip of 2 to 4 seconds is made', r.ok, JSON.stringify(r));
  let info = r.ok ? await inspect(ff.exe, r.path) : {};
  ok('it is two seconds long, to a frame', info.seconds !== null && Math.abs(info.seconds - 2) < 0.15, JSON.stringify(info));
  ok('H.264 and AAC, at the size of the source', info.h264 && info.aac && info.width === 320 && info.height === 240, JSON.stringify(info));

  r = await ex.exportClip(job({ name: 'Turned', rotation: 90 }));
  info = r.ok ? await inspect(ff.exe, r.path) : {};
  ok('a quarter turn swaps width and height', r.ok && info.width === 240 && info.height === 320, JSON.stringify(info) + ' ' + JSON.stringify(r));

  r = await ex.exportClip(job({ name: 'Quick', quick: true, start: 0, end: 3 }));
  info = r.ok ? await inspect(ff.exe, r.path) : {};
  ok('a quick cut works too, and starts at the beginning', r.ok && info.seconds !== null && info.seconds > 2 && info.seconds < 3.5, JSON.stringify(info) + ' ' + JSON.stringify(r));

  /* ---------- what an edit does to a real clip ---------- */
  const edited = async (name, extra, want) => {
    const res = await ex.exportClip(job(Object.assign({ name }, extra)));
    const i = res.ok ? await inspect(ff.exe, res.path) : {};
    ok(name, res.ok && want(i), JSON.stringify(i) + ' ' + JSON.stringify(res.error || ''));
    return i;
  };
  const sized = (w, h) => (i) => i.width === w && i.height === h && i.seconds !== null && Math.abs(i.seconds - 2) < 0.2;
  await edited('mirrored is the same size and length', { edit: { mirror: true } }, sized(320, 240));
  await edited('flipped is too', { edit: { turn: 180, mirror: true } }, sized(320, 240));
  await edited('turned right swaps the sides', { edit: { turn: 90 } }, sized(240, 320));
  await edited('so does turned left, mirrored', { edit: { turn: 270, mirror: true } }, sized(240, 320));
  await edited('the session\'s turn and the clip\'s add up to the right way up', { rotation: 90, edit: { turn: 90 } }, sized(320, 240));
  await edited('half of the picture, from the middle', { edit: { crop: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 } } }, sized(160, 120));
  await edited('a third from the right edge, with even sides', { edit: { crop: { x: 0.6667, y: 0, w: 0.3333, h: 1 } } }, sized(106, 240));
  await edited('a crop is of the turned picture', { edit: { turn: 90, crop: { x: 0, y: 0, w: 1, h: 0.5 } } }, sized(240, 160));
  await edited('slow motion at half speed takes twice as long',
               { edit: { speed: 0.5 } }, (i) => i.width === 320 && i.seconds > 3.7 && i.seconds < 4.3);
  await edited('a quarter speed takes four times as long',
               { edit: { speed: 0.25 } }, (i) => i.seconds > 7.5 && i.seconds < 8.5);
  await edited('twice as fast takes half as long',
               { edit: { speed: 2 } }, (i) => i.seconds > 0.8 && i.seconds < 1.3);
  await edited('muted has the picture and no sound', { edit: { mute: true } }, (i) => i.h264 && !i.aac && i.width === 320);
  await edited('unmuted keeps its sound', { edit: { mirror: true } }, (i) => i.h264 && i.aac);
  await edited('everything at once',
               { rotation: 90, edit: { turn: 90, mirror: true, crop: { x: 0.1, y: 0.1, w: 0.6, h: 0.5 }, speed: 0.5, mute: true } },
               (i) => i.width === 192 && i.height === 120 && i.seconds > 3.7 && i.seconds < 4.3 && !i.aac);
  await edited('a quick cut with an edit is encoded, so the edit is there', { quick: true, edit: { turn: 90 } }, (i) => i.h264 && i.width === 240 && i.height === 320);

  r = await ex.exportClip(job({ name: 'Past the end', start: 50, end: 60 }));
  ok('a clip beyond the end of the video is refused and leaves nothing',
     !r.ok && !fs.existsSync(path.join(dir, 'Clips', 'Real session', 'Past the end.mp4')) &&
     !fs.existsSync(path.join(dir, 'Clips', 'Real session', 'Past the end.mp4.part')), JSON.stringify(r));

  r = await ex.exportClip(job({ src: path.join(dir, 'not a video.txt') }));
  eq('a missing source is reported', r.error && r.error.code, 'source');
  fs.writeFileSync(path.join(dir, 'garbage.mp4'), 'this is not a video');
  r = await ex.exportClip(job({ src: path.join(dir, 'garbage.mp4'), name: 'Garbage' }));
  ok('a file that is not a video is reported, with a sentence', !r.ok && /^[A-Z].+\.$/.test(r.error.message), JSON.stringify(r));
}

async function main(){
  names();
  commandLines();
  edits();
  readingOutput();
  await offline();
  await cancelling();
  await real();
  console.log(failures ? '\n' + failures + ' failed' : '\nall passed');
  try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch (e) {}
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
