'use strict';
/*
 * Downloading from YouTube, without YouTube.
 *
 *   node electron/ytdltest.js
 *
 * Headless and offline. The program that does the downloading is replaced by
 * fixtures/fake-ytdlp.js, which behaves the way yt-dlp does for a handful of video ids,
 * so what is being proved is everything this app does around it: what it will accept
 * from the window, what it puts on a command line, how it reads progress, what it says
 * when something goes wrong, and that Cancel really stops the whole tree of processes.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const { Tools, versionNumber, ffmpegVersion } = require('./tools');
const yt = require('./ytdl');

let failures = 0;
function ok(name, cond, detail){
  if (cond) console.log('  ok   ' + name);
  else { failures++; console.log('  FAIL ' + name + (detail ? '  -> ' + detail : '')); }
}
function eq(name, a, b){ ok(name, a === b, JSON.stringify(a) + ' != ' + JSON.stringify(b)); }
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const FAKE = path.join(__dirname, 'fixtures', 'fake-ytdlp.js');
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'vn-ytdltest-'));
const LOG = path.join(SANDBOX, 'calls.log');
process.env.FAKE_YTDLP_LOG = LOG;

const calls = () => (fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : []);

function toolsWith(config){
  return new Tools({
    config: config || {},
    fixed: {
      'yt-dlp': { exe: process.execPath, args: [FAKE] },
      ffmpeg: { exe: process.execPath, args: [] }
    }
  });
}

function parsing(){
  console.log('\nwhat the window is allowed to hand over');
  const id = 'dQw4w9WgXcQ';
  const good = [
    ['https://www.youtube.com/watch?v=' + id, 'a watch link'],
    ['https://youtu.be/' + id + '?t=90', 'a short link with a time'],
    ['https://m.youtube.com/watch?v=' + id + '&list=PLabc', 'a phone link inside a playlist'],
    ['https://www.youtube.com/shorts/' + id, 'a short'],
    ['https://www.youtube.com/live/' + id, 'a live link'],
    ['https://www.youtube.com/embed/' + id, 'an embed'],
    ['youtube.com/watch?v=' + id, 'one with no scheme'],
    ['  ' + id + '  ', 'a bare id with spaces around it']
  ];
  good.forEach((g) => eq('reads ' + g[1], yt.parseVideoId(g[0]), id));

  const bad = [
    ['', 'nothing'],
    ['https://example.com/watch?v=' + id, 'another site'],
    ['https://youtube.com.evil.example/watch?v=' + id, 'a lookalike host'],
    ['https://www.youtube.com/watch?v=short', 'an id that is too short'],
    ['https://www.youtube.com/watch?v=' + id + 'x', 'an id that is too long'],
    ['javascript:alert(1)', 'a script'],
    ['file:///C:/Windows/win.ini', 'a file'],
    [id + '; calc', 'an id with a command stuck on'],
    ['https://www.youtube.com/watch?v=--exec=calc', 'an option dressed as an id'],
    ['https://www.youtube.com/playlist?list=PLabc', 'a playlist with no video'],
    [null, 'null'],
    [{ id: id }, 'an object']
  ];
  bad.forEach((b) => eq('refuses ' + b[1], yt.parseVideoId(b[0]), null));

  let threw = false;
  try { yt.videoUrl('--exec=calc'); } catch (e) { threw = true; }
  ok('and will not build a URL out of anything that is not an id', threw);
}

function commandLines(){
  console.log('\nwhat goes on the command line');
  const id = 'dQw4w9WgXcQ';
  const args = yt.buildDownloadArgs({ id, height: 1080, ffmpegDir: 'C:\\app\\tools', runtimeArgs: ['--js-runtimes', 'node:C:\\app\\x.exe'] });
  eq('the URL comes last', args[args.length - 1], 'https://www.youtube.com/watch?v=' + id);
  eq('straight after a double dash, so it can never be read as an option', args[args.length - 2], '--');
  ok('every argument is a string', args.every((a) => typeof a === 'string'));
  ['--no-playlist', '--ignore-config', '--no-plugin-dirs'].forEach((f) => ok('it asks for ' + f, args.indexOf(f) >= 0));
  eq('the tools folder is passed explicitly', args[args.indexOf('--ffmpeg-location') + 1], 'C:\\app\\tools');
  ok('the JS engine arguments are in, before the double dash',
     args.indexOf('--js-runtimes') > 0 && args.indexOf('--js-runtimes') < args.indexOf('--'));
  ok('the file name is a template with no folder in it', !/[\\/]/.test(args[args.indexOf('-o') + 1]), args[args.indexOf('-o') + 1]);
  ok('1080 is the ceiling asked for', /height<=1080/.test(args[args.indexOf('-f') + 1]));
  ok('720 means 720', /height<=720/.test(yt.buildDownloadArgs({ id, height: 720 })[yt.buildDownloadArgs({ id, height: 720 }).indexOf('-f') + 1]));
  ok('a height that is not on offer becomes 1080',
     /height<=1080/.test(yt.formatFor(99999)) && !/99999/.test(yt.formatFor(99999)));
  ok('H.264 with AAC is preferred', /vcodec\^=avc1/.test(yt.formatFor(1080)) && /acodec\^=mp4a/.test(yt.formatFor(1080)));

  const probe = yt.buildProbeArgs(id, []);
  ok('a probe reads and does not download', probe.indexOf('--skip-download') >= 0 && probe.indexOf('-J') >= 0);
  eq('and ends the same way', probe.slice(-2).join(' '), '-- https://www.youtube.com/watch?v=' + id);
}

function readingOutput(){
  console.log('\nreading what yt-dlp says');
  let p = yt.parseProgress('[vn] 1048576 52428800 NA 2097152.5 25');
  ok('progress with a known total', p && Math.round(p.percent) === 2 && p.speed === 2097152.5 && p.eta === 25, JSON.stringify(p));
  p = yt.parseProgress('[vn] 500 NA 1000 NA NA');
  ok('and with only an estimate', p && Math.round(p.percent) === 50 && p.speed === null && p.eta === null, JSON.stringify(p));
  p = yt.parseProgress('[vn] 0 NA NA NA NA');
  ok('and with nothing known yet', p && p.percent === null, JSON.stringify(p));
  eq('another kind of line is not progress', yt.parseProgress('[download] Destination: x.mp4'), null);
  eq('nor is nothing', yt.parseProgress(''), null);

  const cases = [
    ['ERROR: [youtube] abc: Private video. Sign in if you\'ve been granted access', 'private'],
    ['ERROR: Sign in to confirm you\'re not a bot', 'bot'],
    ['ERROR: [youtube] abc: Video unavailable', 'unavailable'],
    ['ERROR: This video is available to this channel\'s members on level: x. Join this channel to get access', 'members'],
    ['ERROR: Sign in to confirm your age. This video may be inappropriate for some users.', 'age'],
    ['ERROR: The uploader has not made this video available in your country', 'region'],
    ['ERROR: This live event will begin in 3 hours.', 'upcoming'],
    ['ERROR: unable to write data: [Errno 28] No space left on device', 'space'],
    ['ERROR: unable to download video data: HTTP Error 403: Forbidden', 'extractor'],
    ['ERROR: <urlopen error [Errno 11001] getaddrinfo failed>', 'network'],
    ['ERROR: something nobody has seen before', 'failed']
  ];
  cases.forEach((c) => eq('"' + c[0].slice(7, 50) + '..." is ' + c[1], yt.classifyError(c[0]).code, c[1]));
  ok('every message is a sentence for a person',
     cases.every((c) => /^[A-Z].+[.]$/.test(yt.classifyError(c[0]).message)), 'a message is not a sentence');

  const info = yt.summarize({ id: 'x', title: 'T', channel: 'C', duration: 60, live_status: 'was_live', formats: [
    { height: 1080, vcodec: 'avc1', acodec: 'none', filesize_approx: 900 },
    { height: 720, vcodec: 'avc1', acodec: 'none', filesize_approx: 400 },
    { vcodec: 'none', acodec: 'mp4a', filesize_approx: 50 }
  ] });
  eq('heights on offer, best first', info.heights.join(','), '1080,720');
  eq('the size to expect at 1080 includes the sound', info.bytes[1080], 950);
  eq('and at 720', info.bytes[720], 450);

  ok('yt-dlp builds compare by date', versionNumber('2025.10.22') > versionNumber('2025.09.26.232815'));
  eq('a version that is not a date is nothing', versionNumber('latest'), 0);
  eq('ffmpeg\'s banner gives its version', ffmpegVersion('ffmpeg version 6.1.1-essentials_build-www.gyan.dev Copyright (c)'), '6.1.1-essentials_build-www.gyan.dev');
}

async function tools(){
  console.log('\nwhere the programs come from');
  const t = new Tools({ userData: path.join(SANDBOX, 'ud'), resources: path.join(SANDBOX, 'res'), packaged: true, config: {} });
  const found = t.find('yt-dlp');
  ok('PATH is never searched',
     !found || t.dirs().some((d) => found.exe.toLowerCase().startsWith(d.toLowerCase())),
     found && found.exe);
  ok('the folders it does look in are its own', t.dirs().every((d) => d.toLowerCase().indexOf('scripts') < 0));

  const ud = path.join(SANDBOX, 'ud2');
  fs.mkdirSync(path.join(ud, 'tools'), { recursive: true });
  const exe = path.join(ud, 'tools', process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
  fs.writeFileSync(exe, 'x');
  eq('an updated copy in the user\'s folder is found', new Tools({ userData: ud, packaged: true, config: {} }).find('yt-dlp').exe, exe);

  const withEnv = new Tools({ userData: ud, override: SANDBOX, packaged: true, config: {} });
  ok('a test override is ignored in a packaged app', withEnv.dirs().indexOf(SANDBOX) < 0);
  ok('and honoured otherwise', new Tools({ userData: ud, override: SANDBOX, packaged: false, config: {} }).dirs()[0] === SANDBOX);

  const rt = toolsWith({ jsRuntime: { kind: 'electron-node' } }).runtime();
  ok('Electron can be the JS engine', rt.args[0] === '--js-runtimes' && rt.args[1] === 'node:' + process.execPath && rt.env.ELECTRON_RUN_AS_NODE === '1');
  eq('and with nothing configured there are no extra arguments', toolsWith({}).runtime().args.length, 0);

  /* the engine that ships: a small program found with the others, named by full path, and
     the only one yt-dlp may use */
  const engineDir = path.join(SANDBOX, 'ud-engine');
  fs.mkdirSync(path.join(engineDir, 'tools'), { recursive: true });
  const qjs = path.join(engineDir, 'tools', process.platform === 'win32' ? 'qjs.exe' : 'qjs');
  const bundledCfg = { jsRuntime: { kind: 'bundled', name: 'quickjs', file: 'qjs.exe' } };
  const noEngine = new Tools({ userData: engineDir, packaged: true, config: bundledCfg }).runtime();
  eq('with the engine missing, yt-dlp is given nothing to go on', noEngine.args.length, 0);
  fs.writeFileSync(qjs, 'x');
  const withEngine = new Tools({ userData: engineDir, packaged: true, config: bundledCfg }).runtime();
  eq('with it there, yt-dlp is told to use it by its full path',
     withEngine.args.join(' '), '--no-js-runtimes --js-runtimes quickjs:' + qjs);
  ok('and to use no other, so a Deno on this PC\'s PATH is never chosen',
     withEngine.args[0] === '--no-js-runtimes' && withEngine.args.indexOf('--js-runtimes') === 1);
  eq('nothing is added to its environment', Object.keys(withEngine.env).length, 0);
  eq('the fake reports a version', await toolsWith({}).version('yt-dlp'), '2099.01.01');

  console.log('\nkeeping the downloader up to date');
  const exeName = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
  const ud3 = path.join(SANDBOX, 'ud3'), res3 = path.join(SANDBOX, 'res3');
  fs.mkdirSync(path.join(ud3, 'tools'), { recursive: true });
  fs.mkdirSync(path.join(res3, 'tools'), { recursive: true });
  const mine3 = path.join(ud3, 'tools', exeName), shipped3 = path.join(res3, 'tools', exeName);
  fs.writeFileSync(mine3, 'mine');
  fs.writeFileSync(shipped3, 'shipped');
  const versions = {};
  versions[mine3] = '2026.01.01';
  versions[shipped3] = '2026.06.01';
  const t3 = new Tools({ userData: ud3, resources: res3, packaged: true, config: {}, versionOf: (exe) => Promise.resolve(versions[exe] || '') });
  eq('the copy that shipped is found apart from the updated one', t3.bundled('yt-dlp').exe, shipped3);
  eq('while an updated copy is the one that is used', t3.find('yt-dlp').exe, mine3);
  let rec = await t3.reconcile();
  ok('an updated copy that is older than the shipped one is dropped', rec.removed && !fs.existsSync(mine3), JSON.stringify(rec));
  eq('and the shipped one is used again', t3.find('yt-dlp').exe, shipped3);

  fs.writeFileSync(mine3, 'mine');
  versions[mine3] = '2026.09.09';
  rec = await t3.reconcile();
  ok('one that is newer stays', !rec.removed && fs.existsSync(mine3), JSON.stringify(rec));
  fs.writeFileSync(mine3, 'mine');
  versions[mine3] = '';
  rec = await t3.reconcile();
  ok('one that will not report a version is left alone rather than guessed at', !rec.removed && fs.existsSync(mine3));

  /* Update, with node standing in for yt-dlp: the copy is made, run, and reported on. */
  const updater = path.join(SANDBOX, 'updater.js');
  fs.writeFileSync(updater, "console.log('Updated yt-dlp to stable@2099.02.02');");
  const ud5 = path.join(SANDBOX, 'ud5'), res5 = path.join(SANDBOX, 'res5');
  fs.mkdirSync(path.join(res5, 'tools'), { recursive: true });
  fs.copyFileSync(process.execPath, path.join(res5, 'tools', exeName));
  const t5 = new Tools({ userData: ud5, resources: res5, packaged: true, config: {}, updateArgs: [updater],
                         versionOf: () => Promise.resolve('2099.02.02') });
  const up = await t5.updateYtdlp();
  ok('Update runs the downloader and passes on what it said', up.ok && /Updated yt-dlp/.test(up.message), JSON.stringify(up));
  ok('the updated copy is kept in the user\'s folder, not the app\'s',
     fs.existsSync(path.join(ud5, 'tools', exeName)) && up.status && up.status.ytdlp.updated === true);
  ok('and the shipped one is untouched', fs.statSync(path.join(res5, 'tools', exeName)).size === fs.statSync(process.execPath).size);

  const t6 = new Tools({ userData: path.join(SANDBOX, 'ud6'), resources: res5, packaged: true, config: {}, updateArgs: ['-e', 'process.exit(3)'], versionOf: () => Promise.resolve('1') });
  const bad = await t6.updateYtdlp();
  ok('a failed update says so, and the original keeps working', !bad.ok && /did not work/.test(bad.message), JSON.stringify(bad));
  const t7 = new Tools({ userData: path.join(SANDBOX, 'ud7'), resources: path.join(SANDBOX, 'nowhere'), packaged: true, config: {} });
  ok('with nothing installed it says that instead', (await t7.updateYtdlp()).ok === false);
}

async function running(){
  console.log('\nprobing and downloading, against the stand-in');
  fs.writeFileSync(LOG, '');                 /* the version checks above are not part of this */
  const events = [];
  const dl = yt.createDownloader({ tools: toolsWith({ jsRuntime: { kind: 'electron-node' } }), onProgress: (p) => events.push(p) });

  let r = await dl.probe('not a link');
  eq('a probe of rubbish is refused before anything starts', r.error && r.error.code, 'link');
  eq('and started nothing', calls().length, 0);

  r = await dl.probe('https://youtu.be/dQw4w9WgXcQ');
  ok('a normal video probes', r.ok && r.info.title === 'Sub Kings : 25 Dec / Final' && r.info.duration === 3725, JSON.stringify(r));
  eq('with its qualities', r.info.heights.join(','), '1080,720,480');
  ok('the probe said "no playlist", never loaded a config and ended with a double dash',
     (() => { const a = calls()[0].argv; return a.indexOf('--no-playlist') >= 0 && a.indexOf('--ignore-config') >= 0 && a[a.length - 2] === '--'; })());
  eq('and was given the JS engine it needs', calls()[0].runAsNode, '1');

  r = await dl.probe('https://youtu.be/LiveStream1');
  eq('a stream that is live right now is refused', r.error && r.error.code, 'live');
  r = await dl.probe('https://youtu.be/UpcomingVid');
  eq('one that has not started is too', r.error && r.error.code, 'upcoming');
  r = await dl.probe('https://youtu.be/PrivateVid1');
  eq('a private video says so', r.error && r.error.code, 'private');

  /* ---------- a real run ---------- */
  const dir = path.join(SANDBOX, 'Videos', '50% of the game');          /* a % in a folder name, on purpose */
  events.length = 0;
  const before = calls().length;
  r = await dl.start('https://youtu.be/dQw4w9WgXcQ', { dir, height: 720 });
  ok('a download finishes', r.ok, JSON.stringify(r));
  eq('into the folder asked for, which is made if it is missing', path.dirname(r.path), dir);
  eq('named for the video and its id', path.basename(r.path), 'Sub Kings - 25 Dec Final [dQw4w9WgXcQ].mp4');
  ok('and the file is there', fs.existsSync(r.path) && fs.statSync(r.path).size === 2048);

  const call = calls()[before];
  eq('the program ran in that folder, so a % in its name means nothing to it', call.cwd, dir);
  ok('the folder is not on the command line at all', call.argv.every((a) => a.indexOf(dir) < 0));
  ok('720 was asked for', call.argv.some((a) => /height<=720/.test(a)));

  ok('progress arrived', events.length >= 3, events.length + ' events');
  ok('it was told it is downloading, and then that it is done',
     events.some((e) => e.phase === 'downloading') && events[events.length - 1].phase === 'done');
  ok('a second stream (the sound) was noticed', events.some((e) => e.stream === 2));
  ok('and a merge', events.some((e) => e.phase === 'merging'));
  ok('percentages never leave 0 to 100',
     events.every((e) => e.percent === undefined || e.percent === null || (e.percent >= 0 && e.percent <= 100)));
  eq('the same video again is the same file', (await dl.start('https://youtu.be/dQw4w9WgXcQ', { dir })).path, r.path);

  /* ---------- failures ---------- */
  r = await dl.start('https://youtu.be/NoSpaceHere', { dir });
  eq('a full drive is reported as one', r.error && r.error.code, 'space');
  r = await dl.start('https://youtu.be/PrivateVid1', { dir });
  eq('a private video is reported as one', r.error && r.error.code, 'private');
  r = await dl.start('rubbish', { dir });
  eq('a bad link is refused', r.error && r.error.code, 'link');
  r = await dl.start('https://youtu.be/dQw4w9WgXcQ', { dir: 'relative\\path' });
  eq('a folder that is not absolute is refused', r.error && r.error.code, 'folder');

  const n = calls().length;
  const small = yt.createDownloader({ tools: toolsWith({}), freeBytes: () => 1000 });
  r = await small.start('https://youtu.be/dQw4w9WgXcQ', { dir, expectedBytes: 900000000 });
  eq('a drive that is too small is refused before anything is written', r.error && r.error.code, 'space');
  eq('and the downloader was never started', calls().length, n);

  const bare = yt.createDownloader({ tools: new Tools({ packaged: true, userData: path.join(SANDBOX, 'nothing'), resources: path.join(SANDBOX, 'nothing'), config: {} }) });
  const none = await bare.probe('https://youtu.be/dQw4w9WgXcQ');
  ok('with no downloader installed it says so, unless this machine has built one',
     none.ok || (none.error && none.error.code === 'tools'));
}

async function cancelling(){
  console.log('\ncancelling');
  const kidFile = path.join(SANDBOX, 'kid.pid');
  process.env.FAKE_YTDLP_KID = kidFile;
  const events = [];
  const dl = yt.createDownloader({ tools: toolsWith({}), onProgress: (p) => events.push(p) });
  const dir = path.join(SANDBOX, 'slow');

  const running = dl.start('https://youtu.be/SlowDownloa', { dir });
  for (let i = 0; i < 60 && !(events.length && fs.existsSync(kidFile)); i++) await wait(100);
  ok('a long download is under way', events.length > 0 && fs.existsSync(kidFile));
  eq('the downloader says it is busy', dl.isBusy(), true);

  const second = await dl.start('https://youtu.be/dQw4w9WgXcQ', { dir });
  eq('a second one is turned away, not queued behind it', second.error && second.error.code, 'busy');

  const kid = parseInt(fs.readFileSync(kidFile, 'utf8'), 10);
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
  ok('it has a child process of its own', alive(kid));

  dl.cancel();
  const res = await running;
  eq('cancelling ends the run as cancelled', res.error && res.error.code, 'cancelled');
  eq('and the downloader is free again', dl.isBusy(), false);
  let gone = false;
  for (let i = 0; i < 40 && !gone; i++){ gone = !alive(kid); if (!gone) await wait(100); }
  ok('and the process it had started is gone too, not left running', gone);

  const again = await dl.start('https://youtu.be/dQw4w9WgXcQ', { dir });
  ok('so the next download can go ahead', again.ok, JSON.stringify(again));
}

async function main(){
  parsing();
  commandLines();
  readingOutput();
  await tools();
  await running();
  await cancelling();
  console.log(failures ? '\n' + failures + ' failed' : '\nall passed');
  try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch (e) {}
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
