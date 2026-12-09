'use strict';
/*
 * Running the bundled tools. Shared by the downloader and the clip exporter, because
 * both do the same awkward things: start a program with no shell, read its output as it
 * arrives, and - on Cancel or on quit - stop the program and everything it started.
 */

const { spawn, execFile } = require('child_process');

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

/*
 * Start `cmd` ({exe, args, env}) with `args` added after its own, and resolve when it
 * has closed:  { code, stdout, stderr, cancelled, timedOut }.
 *
 *   cwd          where it runs
 *   onStart      called with a handle { child, cancel() } as soon as it is going
 *   onLine       called with each line of stdout as it arrives
 *   keepStdout   also collect stdout into the result (off by default: a download prints
 *                a progress line every few hundred milliseconds)
 *   timeoutMs    kill it after this long
 *
 * A program that cannot be started resolves with code -1 and the reason in stderr.
 * Nothing here ever rejects.
 */
function launch(cmd, args, o){
  o = o || {};
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd.exe, (cmd.args || []).concat(args), {
        cwd: o.cwd || undefined,
        env: Object.assign({}, process.env, cmd.env || {}),
        windowsHide: true,
        shell: false,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe']
      });
    } catch (e){
      resolve({ code: -1, stdout: '', stderr: String(e && e.message || e), cancelled: false, timedOut: false });
      return;
    }

    let out = '', err = '', carry = '';
    const handle = {
      child, cancelled: false, timedOut: false,
      cancel(){ this.cancelled = true; killTree(child); }
    };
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

    let timer = null;
    if (o.timeoutMs){
      timer = setTimeout(() => { handle.timedOut = true; handle.cancelled = true; killTree(child); }, o.timeoutMs);
    }
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      if (o.onLine && carry) o.onLine(carry);
      resolve({
        code: code === null ? -1 : code,
        stdout: out, stderr: err,
        cancelled: handle.cancelled && !handle.timedOut,
        timedOut: handle.timedOut
      });
    });
  });
}

/* free space on the drive that holds `dir`, in bytes, or null when it cannot be told */
function freeBytesOf(dir){
  try {
    const s = require('fs').statfsSync(dir);
    return s.bavail * s.bsize;
  } catch (e) { return null; }
}

module.exports = { killTree, launch, freeBytesOf };
