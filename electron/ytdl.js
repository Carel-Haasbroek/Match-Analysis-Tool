'use strict';
/*
 * Downloading a YouTube video with yt-dlp.
 *
 * Everything that touches a string from the window lives at the top of this file as
 * plain functions, because that is the part worth testing without a network: the window
 * hands over text, and the only thing allowed through is an 11-character video id, which
 * this file turns back into a URL itself. The text is never put on a command line, there
 * is never a shell, and the URL follows a `--` so nothing in it can be read as an option.
 *
 * Finished videos only. A stream that is still live, or has not started, is refused with
 * a plain sentence rather than recorded.
 */

const { spawn, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const ID_RE = /^[A-Za-z0-9_-]{11}$/;

/* A link, or a bare id, to the id inside it. Null for anything else. This mirrors the
   renderer's parseYouTube, and is the one that counts: the renderer's copy is for
   showing the person an error early, this one is the gate. */
function parseVideoId(input){
  if (typeof input !== 'string') return null;
  const str = input.trim();
  if (ID_RE.test(str)) return str;
  let url;
  try { url = new URL(/^[a-z]+:\/\//i.test(str) ? str : 'https://' + str); }
  catch (e) { return null; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;

  const host = url.hostname.replace(/^www\./, '').replace(/^m\./, '');
  let id = null;
  if (host === 'youtu.be'){
    id = url.pathname.slice(1).split('/')[0];
  } else if (host === 'youtube.com' || host === 'youtube-nocookie.com'){
    if (url.pathname === '/watch'){
      id = url.searchParams.get('v');
    } else {
      const m = /^\/(?:embed|shorts|live|v)\/([^/?#]+)/.exec(url.pathname);
      if (m) id = m[1];
    }
  }
  return id && ID_RE.test(id) ? id : null;
}

function videoUrl(id){
  if (!ID_RE.test(String(id))) throw new Error('not a video id');
  return 'https://www.youtube.com/watch?v=' + id;
}

const HEIGHTS = [1080, 720, 480];

/* Best picture up to `height`, preferring H.264 + AAC so the file plays everywhere and
   merges into an mp4 without being re-encoded; falling back to whatever is best. */
function formatFor(height){
  const h = HEIGHTS.indexOf(height) >= 0 ? height : 1080;
  return 'bv*[height<=' + h + '][vcodec^=avc1]+ba[acodec^=mp4a]' +
         '/bv*[height<=' + h + ']+ba/b[height<=' + h + ']/b';
}

/* Options that make a run depend on nothing but its own arguments: no config file in
   the user's profile, no plugin folder, one video and never a playlist. */
const BASE = ['--ignore-config', '--no-plugin-dirs', '--no-playlist'];

function buildProbeArgs(id, runtimeArgs){
  return BASE.concat(['--skip-download', '-J'], runtimeArgs || [], ['--', videoUrl(id)]);
}

/* The folder is the working directory, not part of the output template: a folder named
   "50%" would otherwise be read by yt-dlp as template syntax. */
function buildDownloadArgs(o){
  const args = BASE.concat([
    '--newline', '--progress',
    '--progress-template',
    'download:[vn] %(progress.downloaded_bytes)s %(progress.total_bytes)s ' +
      '%(progress.total_bytes_estimate)s %(progress.speed)s %(progress.eta)s',
    '--print', 'after_move:vn-file:%(filepath)s',
    '--windows-filenames', '--trim-filenames', '150',
    '-f', formatFor(o.height),
    '--merge-output-format', 'mp4/mkv',
    '-o', '%(title).100B [%(id)s].%(ext)s'
  ]);
  if (o.ffmpegDir) args.push('--ffmpeg-location', o.ffmpegDir);
  return args.concat(o.runtimeArgs || [], ['--', videoUrl(o.id)]);
}

function num(s){
  const n = parseFloat(s);
  return isFinite(n) ? n : null;
}

/* "[vn] 1048576 52428800 NA 2097152.5 25"  ->  numbers, or null for any other line */
function parseProgress(line){
  const m = /^\[vn\]\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)/.exec(String(line || '').trim());
  if (!m) return null;
  const downloaded = num(m[1]);
  const total = num(m[2]) || num(m[3]);
  return {
    downloaded: downloaded,
    total: total,
    percent: (downloaded !== null && total) ? Math.max(0, Math.min(100, downloaded / total * 100)) : null,
    speed: num(m[4]),
    eta: num(m[5])
  };
}

/* What yt-dlp said, in words a coach can act on. */
function classifyError(text){
  const t = String(text || '');
  /* Order matters: "Sign in to confirm your age" and "Sign in to confirm you're not a
     bot" both start the same way, so the more specific sentence is tried first. */
  const rules = [
    ['age', /age.restricted|confirm your age|inappropriate for some users/i,
      'That video is age-restricted, and downloading it needs a signed-in account, which this app does not use.'],
    ['bot', /not a bot/i,
      'YouTube is asking this app to prove it is not a robot, which it cannot do. Try again later, or use Update downloader in Preferences.'],
    ['private', /private video/i, 'That video is private.'],
    ['members', /members.only|join this channel/i, 'That video is for channel members only.'],
    ['region', /not made this video available in your country|blocked it in your country|not available in your country/i,
      'That video is not available in your region.'],
    ['upcoming', /premieres in|will begin in|live event will begin|is upcoming/i,
      'That stream has not started yet. Try again once it has finished.'],
    ['live', /is live|live stream recording is not|currently live/i,
      'That stream is live right now. Download it once it has ended.'],
    ['unavailable', /video unavailable|this video is not available|has been removed|no longer available|does not exist/i,
      'That video is not available any more.'],
    ['space', /no space left|ENOSPC|disk is full|not enough space/i, 'There is not enough space on that drive.'],
    ['ffmpeg', /ffmpeg.*(not found|not installed)|ffprobe.*not found|Postprocessing.*error/i,
      'The video tool that joins picture and sound did not run. Reinstalling the app should fix it.'],
    ['network', /getaddrinfo|temporary failure in name|timed out|connection (reset|refused|aborted)|network is unreachable|Unable to connect|URLError|SSL/i,
      'Could not reach YouTube. Check the internet connection and try again.'],
    ['extractor', /HTTP Error 403|requested format is not available|n challenge|signature solving|nsig|js runtime|unable to extract/i,
      'YouTube changed something this version of the downloader does not understand yet. Use Update downloader in Preferences.']
  ];
  for (const r of rules) if (r[1].test(t)) return { code: r[0], message: r[2] };
  const last = (t.trim().split(/\r?\n/).filter(Boolean).pop() || '').replace(/^ERROR:\s*/i, '').trim().slice(0, 200);
  return { code: 'failed', message: last ? 'The download failed: ' + last.replace(/[.\s]+$/, '') + '.' : 'The download failed.' };
}

/* The few facts of `yt-dlp -J` the app uses, with the size a download is likely to take
   at each quality so the drive can be checked before anything is written. */
function summarize(json){
  const formats = Array.isArray(json && json.formats) ? json.formats : [];
  const video = formats.filter((f) => f && f.vcodec && f.vcodec !== 'none' && f.height);
  const audio = formats.filter((f) => f && f.acodec && f.acodec !== 'none' && (!f.vcodec || f.vcodec === 'none'));
  const size = (f) => (f && (f.filesize || f.filesize_approx)) || 0;
  const bestAudio = audio.reduce((a, f) => (size(f) > size(a) ? f : a), null);

  const heights = Array.from(new Set(video.map((f) => f.height))).sort((a, b) => b - a);
  const bytes = {};
  for (const h of HEIGHTS){
    const pick = video.filter((f) => f.height <= h).reduce((a, f) => (size(f) > size(a) ? f : a), null);
    bytes[h] = size(pick) + size(bestAudio);
  }
  return {
    id: json && json.id,
    title: (json && json.title) || '',
    channel: (json && (json.channel || json.uploader)) || '',
    duration: (json && json.duration) || 0,
    thumbnail: (json && json.thumbnail) || '',
    liveStatus: (json && json.live_status) || (json && json.is_live ? 'is_live' : 'not_live'),
    heights,
    bytes
  };
}

/* Stop a program and everything it started. yt-dlp starts ffmpeg, and on Windows
   killing the parent leaves the child running. */
function killTree(child){
  if (!child || !child.pid) return;
  if (process.platform === 'win32'){
    try { execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {}); }
    catch (e) {}
    return;
  }
  try { process.kill(-child.pid, 'SIGKILL'); }
  catch (e) { try { child.kill('SIGKILL'); } catch (e2) {} }
}

function freeBytesOf(dir){
  try { const s = fs.statfsSync(dir); return s.bavail * s.bsize; }
  catch (e) { return null; }
}

/*
 * The runner. One download at a time: a second would only fight the first for the
 * connection, and a queue is more than this needs.
 *
 *   tools        a Tools (electron/tools.js)
 *   onProgress   called with { phase, stream, percent, downloaded, total, speed, eta }
 *   freeBytes    (dir) => bytes, replaceable by a test
 */
function createDownloader(opts){
  const tools = opts.tools;
  const onProgress = opts.onProgress || (() => {});
  const freeBytes = opts.freeBytes || freeBytesOf;
  let active = null;

  function command(){
    const c = tools.ytdlpCommand();
    if (!c) return null;
    const ff = tools.find('ffmpeg');
    return Object.assign({ ffmpegDir: ff ? ff.dir : null }, c);
  }

  /* Start the program and collect what it says. onLine sees stdout line by line. */
  function launch(cmd, args, o){
    return new Promise((resolve) => {
      let child;
      try {
        child = spawn(cmd.exe, cmd.args.concat(args), {
          cwd: o.cwd || undefined,
          env: Object.assign({}, process.env, cmd.env),
          windowsHide: true,
          shell: false,
          detached: process.platform !== 'win32',
          stdio: ['ignore', 'pipe', 'pipe']
        });
      } catch (e){
        resolve({ code: -1, stdout: '', stderr: String(e && e.message || e), child: null });
        return;
      }
      let out = '', err = '', carry = '';
      const handle = { child, cancelled: false, cancel(){ this.cancelled = true; killTree(child); } };
      if (o.onStart) o.onStart(handle);

      child.stdout.on('data', (b) => {
        const s = b.toString('utf8');
        if (o.keepStdout) out += s;
        if (o.onLine){
          carry += s;
          const lines = carry.split(/\r?\n/);
          carry = lines.pop();
          lines.forEach((l) => o.onLine(l));
        }
      });
      child.stderr.on('data', (b) => { err = (err + b.toString('utf8')).slice(-8000); });
      child.on('error', (e) => { err += String(e && e.message || e); });
      child.on('close', (code) => {
        if (o.onLine && carry) o.onLine(carry);
        resolve({ code: code === null ? -1 : code, stdout: out, stderr: err, cancelled: handle.cancelled });
      });
      if (o.timeoutMs){
        const t = setTimeout(() => { handle.timedOut = true; handle.cancel(); }, o.timeoutMs);
        child.on('close', () => clearTimeout(t));
      }
    });
  }

  async function probe(input){
    const id = parseVideoId(input);
    if (!id) return { ok: false, error: { code: 'link', message: 'That does not look like a YouTube link.' } };
    const cmd = command();
    if (!cmd) return { ok: false, error: { code: 'tools', message: 'The video downloader is not installed.' } };

    const r = await launch(cmd, buildProbeArgs(id, cmd.runtimeArgs), { keepStdout: true, timeoutMs: 90000 });
    if (r.code !== 0) return { ok: false, error: classifyError(r.stderr) };
    let json;
    try { json = JSON.parse(r.stdout); }
    catch (e) { return { ok: false, error: { code: 'failed', message: 'Could not read what YouTube returned.' } }; }

    const info = summarize(json);
    info.id = info.id || id;
    if (info.liveStatus === 'is_live' || info.liveStatus === 'is_upcoming'){
      return { ok: false, info, error: classifyError(info.liveStatus === 'is_live' ? 'is live' : 'is upcoming') };
    }
    if (info.liveStatus === 'post_live'){
      return { ok: false, info, error: { code: 'processing',
        message: 'That stream has just ended and YouTube is still processing the recording. Try again in a little while.' } };
    }
    return { ok: true, info };
  }

  /*
   * Download into `dir`. Resolves { ok:true, path } or { ok:false, error:{code,message} }.
   * `expectedBytes`, when known from probe(), lets it refuse early on a full drive.
   */
  async function start(input, o){
    o = o || {};
    const id = parseVideoId(input);
    if (!id) return { ok: false, error: { code: 'link', message: 'That does not look like a YouTube link.' } };
    if (active) return { ok: false, error: { code: 'busy', message: 'A download is already running.' } };
    const cmd = command();
    if (!cmd) return { ok: false, error: { code: 'tools', message: 'The video downloader is not installed.' } };
    if (!cmd.ffmpegDir) return { ok: false, error: { code: 'tools', message: 'The video tool that joins picture and sound is not installed.' } };

    const dir = o.dir;
    if (!dir || !path.isAbsolute(dir)) return { ok: false, error: { code: 'folder', message: 'Choose a folder to save into.' } };
    try { fs.mkdirSync(dir, { recursive: true }); }
    catch (e) { return { ok: false, error: { code: 'folder', message: 'That folder cannot be created: ' + dir } }; }

    if (o.expectedBytes){
      const free = freeBytes(dir);
      if (free !== null && free < o.expectedBytes * 1.15 + 50 * 1048576){
        return { ok: false, error: { code: 'space', message: 'There is not enough space on that drive.' } };
      }
    }

    const args = buildDownloadArgs({ id, height: o.height, ffmpegDir: cmd.ffmpegDir, runtimeArgs: cmd.runtimeArgs });
    let finalPath = null, stream = 0, phase = 'starting', lastSent = 0;
    const seen = fs.existsSync(dir) ? new Set(fs.readdirSync(dir)) : new Set();

    function send(p, force){
      const now = Date.now();
      if (!force && now - lastSent < 200) return;
      lastSent = now;
      onProgress(Object.assign({ id, phase, stream }, p || {}));
    }

    const done = new Promise((resolve) => {
      launch(cmd, args, {
        cwd: dir,
        onStart(h){ active = h; send({}, true); },
        onLine(line){
          const p = parseProgress(line);
          if (p){ phase = 'downloading'; send(p); return; }
          if (line.indexOf('vn-file:') === 0){ finalPath = line.slice('vn-file:'.length).trim(); return; }
          if (/^\[download\]\s+Destination:/i.test(line)){ stream++; phase = 'downloading'; send({ percent: 0 }, true); return; }
          if (/^\[Merger\]|^\[VideoRemuxer\]|^\[ExtractAudio\]/i.test(line)){ phase = 'merging'; send({}, true); }
        }
      }).then(resolve);
    });

    const r = await done;
    const was = active;
    active = null;

    if (was && was.cancelled) return { ok: false, error: { code: 'cancelled', message: 'Cancelled.' } };
    if (r.code !== 0) return { ok: false, error: classifyError(r.stderr || r.stdout) };

    /* yt-dlp reports where the finished file is. If it did not, the one it made is the
       newest file in the folder carrying this video's id. */
    if (!finalPath || !fs.existsSync(finalPath)){
      finalPath = null;
      let best = 0;
      for (const n of fs.readdirSync(dir)){
        if (n.indexOf('[' + id + ']') < 0 || /\.(part|ytdl|tmp)$/i.test(n)) continue;
        const full = path.join(dir, n);
        let st;
        try { st = fs.statSync(full); } catch (e) { continue; }
        if (!st.isFile()) continue;
        if (!seen.has(n) || st.mtimeMs > best){ best = st.mtimeMs; finalPath = full; }
      }
    }
    if (!finalPath) return { ok: false, error: { code: 'failed', message: 'The download finished but the file could not be found.' } };

    phase = 'done';
    send({ percent: 100 }, true);
    return { ok: true, path: finalPath };
  }

  function cancel(){ if (active) active.cancel(); }

  return { probe, start, cancel, isBusy: () => !!active, shutdown: cancel };
}

module.exports = {
  parseVideoId, videoUrl, formatFor, buildProbeArgs, buildDownloadArgs, parseProgress,
  classifyError, summarize, killTree, createDownloader, HEIGHTS
};
