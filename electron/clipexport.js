'use strict';
/*
 * Cutting a clip out of a video with ffmpeg, to share with one student.
 *
 * What goes in is the source file, an in and an out point in seconds, and a name. What
 * comes out is a new .mp4 holding only that stretch - just the video, as asked: nothing
 * drawn over it. The source is never touched.
 *
 * The cut is re-encoded (H.264 and AAC, which every phone plays) so it starts exactly
 * where the in point is, rather than on the nearest keyframe a few seconds earlier. A
 * "quick cut" copies the streams instead: instant and lossless, but it may begin a
 * little early and it cannot turn the picture round.
 *
 * Everything that decides what a person ends up with - the file name, the command line,
 * the reading of progress, the wording of a failure - is a plain function near the top,
 * so it can be tested without ffmpeg.
 */

const fs = require('fs');
const path = require('path');

const { launch, freeBytesOf } = require('./proc');

const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

/* A name a person typed, made safe to be a Windows file name. "12:03" is the way a time
   is written and a colon cannot be in a file name, so it becomes "12.03". */
function safeFileName(name, fallback){
  let n = String(name == null ? '' : name)
    .replace(/(\d):(?=\d)/g, '$1.')
    .replace(/[\u0000-\u001f<>:"/\\|?*]/g, ' ')
    .replace(/\s+/g, ' ');
  const trim = (s) => s.replace(/^[.\s]+|[.\s]+$/g, '');
  n = trim(n);
  if (Array.from(n).length > 100) n = trim(Array.from(n).slice(0, 100).join(''));
  if (!n) return fallback || 'Clip';
  if (RESERVED.test(n)) n = '_' + n;
  return n;
}

/* The first of "name.mp4", "name (2).mp4", "name (3).mp4"... that is not taken: an
   existing clip is never overwritten. */
function uniquePath(dir, base, ext){
  let candidate = path.join(dir, base + ext);
  for (let i = 2; fs.existsSync(candidate) && i < 1000; i++){
    candidate = path.join(dir, base + ' (' + i + ')' + ext);
  }
  return candidate;
}

const secs = (n) => Number(n).toFixed(3);

/* The picture is turned the way the person turned it in the app. 0, 90, 180 or 270,
   clockwise, as the app stores it. */
function rotationFilter(rotation){
  switch (((Number(rotation) || 0) % 360 + 360) % 360){
    case 90: return 'transpose=1';
    case 180: return 'hflip,vflip';
    case 270: return 'transpose=2';
    default: return '';
  }
}

function normaliseRotation(rotation){
  const r = ((Number(rotation) || 0) % 360 + 360) % 360;
  return r === 90 || r === 180 || r === 270 ? r : 0;
}

/*
 * o: { src, start, end, out, rotation, quick }
 *
 * `-ss` before `-i` seeks quickly, and because the picture is re-encoded ffmpeg then
 * discards frames up to the exact point, so the cut is accurate to the frame. `-t` is
 * how long to keep, not where to stop.
 */
function buildClipArgs(o){
  const len = o.end - o.start;
  const args = ['-hide_banner', '-nostdin', '-y',
    '-ss', secs(o.start), '-i', o.src, '-t', secs(len),
    '-map', '0:v:0', '-map', '0:a:0?', '-sn', '-dn'];

  if (o.quick && !normaliseRotation(o.rotation)){
    args.push('-c', 'copy', '-avoid_negative_ts', 'make_zero');
  } else {
    /* yuv420p wants an even width and height; a source that has neither would fail */
    const chain = [rotationFilter(o.rotation), 'scale=trunc(iw/2)*2:trunc(ih/2)*2'].filter(Boolean).join(',');
    args.push('-vf', chain,
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '160k', '-ac', '2');
  }
  args.push('-movflags', '+faststart', '-progress', 'pipe:1', '-nostats', '-f', 'mp4', o.out);
  return args;
}

/* "out_time=00:00:03.500000" -> 3.5 seconds, "progress=end" -> done, anything else null */
function parseProgress(line){
  const s = String(line || '').trim();
  let m = /^out_time=(\d+):(\d+):(\d+(?:\.\d+)?)$/.exec(s);
  if (m) return { time: (+m[1]) * 3600 + (+m[2]) * 60 + parseFloat(m[3]) };
  if (/^progress=end$/.test(s)) return { done: true };
  return null;
}

function classifyError(text){
  const t = String(text || '');
  const rules = [
    ['space', /no space left|not enough space|disk full/i, 'There is not enough space on that drive.'],
    ['denied', /permission denied|access is denied/i, 'The clip could not be saved to that folder: access was denied.'],
    ['source', /no such file or directory|does not exist|could not find/i,
      'The video file could not be found. If it is on a drive or a network share, check that it is connected.'],
    ['unreadable', /invalid data found|moov atom not found|could not find codec parameters|error opening input/i,
      'That video file could not be read, so no clip was made.'],
    ['empty', /output file is empty|nothing was encoded|zero.length/i,
      'There is nothing in the video at that point, so no clip was made.'],
    ['tool', /unrecognized option|unknown encoder|encoder.*not found|option .* not found/i,
      'The video tool that came with the app cannot make this clip. Reinstalling the app should fix it.']
  ];
  for (const r of rules) if (r[1].test(t)) return { code: r[0], message: r[2] };
  const last = t.trim().split(/\r?\n/).filter(Boolean).pop() || '';
  const clean = last.replace(/^\[[^\]]*\]\s*/, '').replace(/[.\s]+$/, '').slice(0, 160);
  return { code: 'failed', message: clean ? 'The clip could not be made: ' + clean + '.' : 'The clip could not be made.' };
}

/*
 * One export at a time. A second would only fight the first for the processor, and
 * "Export all" is a loop of them in the window.
 *
 *   tools       a Tools (electron/tools.js)
 *   onProgress  called with { id, phase, percent }
 *   freeBytes   (dir) => bytes, replaceable by a test
 */
function createExporter(opts){
  const tools = opts.tools;
  const onProgress = opts.onProgress || (() => {});
  const freeBytes = opts.freeBytes || freeBytesOf;
  let active = null;

  const fail = (code, message) => ({ ok: false, error: { code, message } });

  /*
   * o: { id, src, start, end, name, sessionName, dir, rotation, quick, duration, srcBytes }
   *   dir  the folder clips go under; the clip itself is <dir>/Clips/<session>/<name>.mp4
   */
  async function exportClip(o){
    o = o || {};
    if (active) return fail('busy', 'A clip is already being made.');

    const start = Number(o.start), end = Number(o.end);
    if (!isFinite(start) || !isFinite(end) || start < 0 || end <= start){
      return fail('range', 'The clip needs an end that comes after its start.');
    }
    if (end - start > 8 * 3600) return fail('range', 'That clip is longer than eight hours.');

    if (typeof o.src !== 'string' || !path.isAbsolute(o.src)) return fail('source', 'The video file could not be found.');
    let st;
    try { st = fs.statSync(o.src); } catch (e) { st = null; }
    if (!st || !st.isFile()) return fail('source', 'The video file could not be found. If it is on a drive or a network share, check that it is connected.');

    const ff = tools.find('ffmpeg');
    if (!ff) return fail('tools', 'The video tool that cuts clips is not installed.');
    if (typeof o.dir !== 'string' || !path.isAbsolute(o.dir)) return fail('folder', 'Choose a folder to save clips into.');

    const outDir = path.join(o.dir, 'Clips', safeFileName(o.sessionName, 'Session'));
    try { fs.mkdirSync(outDir, { recursive: true }); }
    catch (e) { return fail('folder', 'That folder cannot be created: ' + outDir); }

    /* a re-encode is about the size of the part of the source it covers, give or take;
       with no better idea, leave room for a minute of footage */
    const len = end - start;
    const guess = (o.duration > 0 && o.srcBytes > 0) ? o.srcBytes * (len / o.duration) : 60 * 1048576;
    const free = freeBytes(outDir);
    if (free !== null && free < guess * 1.5 + 50 * 1048576) return fail('space', 'There is not enough space on that drive.');

    const final = uniquePath(outDir, safeFileName(o.name, 'Clip'), '.mp4');
    const part = final + '.part';
    const args = buildClipArgs({ src: o.src, start, end, out: part, rotation: o.rotation, quick: !!o.quick });

    let lastSent = 0;
    const send = (percent, force) => {
      const now = Date.now();
      if (!force && now - lastSent < 150) return;
      lastSent = now;
      onProgress({ id: o.id, phase: 'exporting', percent });
    };

    const r = await launch({ exe: ff.exe, args: ff.args, env: ff.env }, args, {
      cwd: outDir,
      onStart(h){ active = h; send(0, true); },
      onLine(line){
        const p = parseProgress(line);
        if (p && typeof p.time === 'number') send(Math.max(0, Math.min(99, p.time / len * 100)));
      }
    });
    active = null;

    const discard = () => { try { fs.unlinkSync(part); } catch (e) {} };
    if (r.cancelled){ discard(); return fail('cancelled', 'Cancelled.'); }
    if (r.code !== 0){ discard(); return { ok: false, error: classifyError(r.stderr) }; }

    let size = 0;
    try { size = fs.statSync(part).size; } catch (e) {}
    if (!size){ discard(); return fail('empty', 'There is nothing in the video at that point, so no clip was made.'); }

    /* the name was free when this started; make sure it still is */
    let target = final;
    if (fs.existsSync(target)) target = uniquePath(outDir, safeFileName(o.name, 'Clip'), '.mp4');
    try { fs.renameSync(part, target); }
    catch (e){ discard(); return fail('denied', 'The clip could not be saved to that folder.'); }

    send(100, true);
    onProgress({ id: o.id, phase: 'done', percent: 100 });
    return { ok: true, path: target, bytes: size };
  }

  function cancel(){ if (active) active.cancel(); }

  return { exportClip, cancel, isBusy: () => !!active, shutdown: cancel };
}

module.exports = {
  safeFileName, uniquePath, rotationFilter, normaliseRotation, buildClipArgs,
  parseProgress, classifyError, createExporter
};
