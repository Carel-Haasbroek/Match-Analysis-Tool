'use strict';
/*
 * The two programs this app ships with to download and cut video: yt-dlp and ffmpeg.
 *
 * They are found in the app's own folders and nowhere else. PATH is deliberately never
 * consulted: the first ffmpeg on a coach's PATH can be anything, and this machine's was
 * built in 2013 - fine for nothing in this app, and a download that merges its audio and
 * video with it fails in ways nobody can diagnose. Whatever this app runs is what it
 * shipped, or what the user explicitly updated.
 *
 * Looked for, in order:
 *   <userData>/tools/        a yt-dlp the user updated from Preferences
 *   <resources>/tools/       the copy inside the installed or portable app
 *   <project>/build/tools/   a run from source, after `npm run tools`
 *
 * A tool is {exe, args}: args are put in front of whatever the caller passes. For the
 * real programs that is empty; it exists so a test can stand a script in for yt-dlp
 * without a compiled binary, and a .cmd file cannot be started without a shell.
 */

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const { launch } = require('./proc');

const ROOT = path.join(__dirname, '..');
const EXT = process.platform === 'win32' ? '.exe' : '';

function isFile(p){
  try { return fs.statSync(p).isFile(); } catch (e) { return false; }
}

/* "2025.10.22" or "2025.09.26.232815" -> a number that sorts, for comparing yt-dlp builds */
function versionNumber(v){
  const parts = String(v || '').trim().split('.').map((x) => parseInt(x, 10));
  if (parts.length < 3 || parts.some((x) => !isFinite(x))) return 0;
  return parts[0] * 1e8 + parts[1] * 1e6 + parts[2] * 1e4 + (parts[3] || 0) / 1e6;
}

/* "ffmpeg version 6.1.1-essentials_build-www.gyan.dev Copyright ..." -> "6.1.1-essentials_build" */
function ffmpegVersion(text){
  const m = /ffmpeg version\s+(\S+)/i.exec(String(text || ''));
  return m ? m[1] : '';
}

class Tools {
  /*
   *   userData     the app's per-user folder
   *   resources    process.resourcesPath of a packaged app, else null
   *   override     a directory to look in first, for tests - ignored in a packaged app
   *   fixed        { 'yt-dlp': {exe, args, env}, ffmpeg: {...} } - exact commands, for tests
   *   config       the contents of build/tools.json (which JS runtime yt-dlp is given)
   *   versionOf    (exe, args) => Promise<string>, replaceable by a test
   *   updateArgs   what is passed to yt-dlp to update it; ['-U'] unless a test says otherwise
   */
  constructor(opts){
    opts = opts || {};
    this.userData = opts.userData || null;
    this.resources = opts.resources || null;
    this.packaged = !!opts.packaged;
    this.override = this.packaged ? null : (opts.override || null);
    this.fixed = opts.fixed || null;
    this.config = opts.config || readConfig(this.resources);
    this.versionOf = opts.versionOf || null;
    this.updateArgs = opts.updateArgs || ['-U'];
    this._versions = new Map();
  }

  dirs(){
    const out = [];
    if (this.override) out.push(this.override);
    if (this.userData) out.push(path.join(this.userData, 'tools'));
    if (this.resources) out.push(path.join(this.resources, 'tools'));
    /* the project's own copy, for running from source - never a shipped app's */
    if (!this.packaged) out.push(path.join(ROOT, 'build', 'tools'));
    return out;
  }

  /* The folder an updated yt-dlp is kept in: the user's, not the app's, because the
     app's folder may be read-only and is replaced wholesale by a new version. */
  updatedDir(){ return this.userData ? path.join(this.userData, 'tools') : null; }

  /* {exe, args, env, dir} or null. `name` is 'yt-dlp' or 'ffmpeg'. */
  find(name){
    if (this.fixed && this.fixed[name]){
      return Object.assign({ args: [], env: {}, dir: path.dirname(this.fixed[name].exe) }, this.fixed[name]);
    }
    for (const dir of this.dirs()){
      const exe = path.join(dir, name + EXT);
      if (isFile(exe)) return { exe, args: [], env: {}, dir };
    }
    return null;
  }

  /* The copy that came with the app, ignoring any the user has updated since. */
  bundled(name){
    const skip = this.updatedDir();
    for (const dir of this.dirs()){
      if (skip && dir === skip) continue;
      const exe = path.join(dir, name + EXT);
      if (isFile(exe)) return { exe, args: [], env: {}, dir };
    }
    return null;
  }

  /* Arguments and environment that give yt-dlp a JavaScript engine, which recent YouTube
     extraction needs. Described in build/tools.json so that choosing a different engine
     is a config change, not a code change. */
  runtime(){
    const rt = (this.config && this.config.jsRuntime) || {};
    if (rt.kind === 'electron-node'){
      /* Electron is a Node: with this variable set it behaves as one, so nothing else has
         to be shipped. Not what ships today - yt-dlp wants Node 22 or newer, and the
         Electron this app is on carries 20 - but it is the cheapest route the day that
         changes, and it is how the tests give the stand-in downloader an "engine". */
      return { args: ['--js-runtimes', 'node:' + process.execPath], env: { ELECTRON_RUN_AS_NODE: '1' } };
    }
    if (rt.kind === 'bundled' && rt.file){
      const exe = this.find(path.basename(rt.file, path.extname(rt.file)));
      /* --no-js-runtimes first: yt-dlp enables Deno by default and prefers it, so without
         it a Deno that happens to be on this PC's PATH would be used instead of the
         engine this app shipped - the same stray-program problem as for ffmpeg. */
      if (exe) return { args: ['--no-js-runtimes', '--js-runtimes', (rt.name || 'quickjs') + ':' + exe.exe], env: {} };
    }
    return { args: [], env: {} };
  }

  /* What a run of yt-dlp needs added to its command line and environment. */
  ytdlpCommand(){
    const t = this.find('yt-dlp');
    if (!t) return null;
    const rt = this.runtime();
    return { exe: t.exe, args: t.args.slice(), runtimeArgs: rt.args, env: Object.assign({}, t.env, rt.env), dir: t.dir };
  }

  /* Run a tool with --version and report what it prints. Cached: the answer cannot
     change under a running app except through the Update button, which clears it. */
  version(name){
    if (this._versions.has(name)) return this._versions.get(name);
    const t = this.find(name);
    const p = t ? this._probe(name, t) : Promise.resolve('');
    this._versions.set(name, p);
    return p;
  }

  _probe(name, t){
    const arg = name === 'ffmpeg' ? ['-version'] : ['--version'];
    if (this.versionOf) return Promise.resolve(this.versionOf(t.exe, t.args.concat(arg)));
    return new Promise((resolve) => {
      execFile(t.exe, t.args.concat(arg), { timeout: 15000, windowsHide: true,
        env: Object.assign({}, process.env, t.env, this.runtime().env) }, (err, stdout) => {
        if (err){ resolve(''); return; }
        resolve(name === 'ffmpeg' ? ffmpegVersion(stdout) : String(stdout).trim().split(/\r?\n/)[0]);
      });
    });
  }

  forgetVersions(){ this._versions.clear(); }

  /*
   * A yt-dlp the user updated is kept for good, so a new version of this app that comes
   * with a newer one would be overruled by it for ever. Called once at startup: if the
   * copy that shipped is newer than the updated one, the updated one is removed and the
   * shipped one is used again.
   */
  async reconcile(){
    const dir = this.updatedDir();
    if (!dir) return { removed: false };
    const mine = path.join(dir, 'yt-dlp' + EXT);
    const shipped = this.bundled('yt-dlp');
    if (!isFile(mine) || !shipped) return { removed: false };

    const [a, b] = await Promise.all([this._probe('yt-dlp', { exe: mine, args: [], env: {} }), this._probe('yt-dlp', shipped)]);
    if (!a || !b) return { removed: false };
    if (versionNumber(b) < versionNumber(a)) return { removed: false };
    try { fs.unlinkSync(mine); } catch (e) { return { removed: false }; }
    this.forgetVersions();
    return { removed: true, was: a, now: b };
  }

  /*
   * Update yt-dlp from the Preferences button. Never automatic: the app only reaches out
   * when the person asks. The shipped copy is copied into the user's folder and that copy
   * updates itself in place, which is how yt-dlp's own Windows build is meant to be updated.
   * Resolves { ok, message, status }.
   */
  async updateYtdlp(){
    /* A stand-in for yt-dlp (a test) is not something to update, and an update reaches
       the network - which no test may do, least of all by finding the real one. */
    if (this.fixed && this.fixed['yt-dlp']){
      return { ok: false, message: 'The downloader cannot be updated in this mode.', status: await this.status() };
    }
    const shipped = this.bundled('yt-dlp');
    const dir = this.updatedDir();
    if (!shipped || !dir) return { ok: false, message: 'The video downloader is not installed.' };
    const mine = path.join(dir, 'yt-dlp' + EXT);
    try {
      fs.mkdirSync(dir, { recursive: true });
      if (!isFile(mine)) fs.copyFileSync(shipped.exe, mine);
    } catch (e) {
      return { ok: false, message: 'The updated downloader could not be saved: ' + (e && e.message || e) };
    }

    const r = await launch({ exe: mine, args: [], env: this.runtime().env }, this.updateArgs, { cwd: dir, keepStdout: true, timeoutMs: 180000 });
    this.forgetVersions();
    const text = (r.stdout + '\n' + r.stderr).trim().split(/\r?\n/).filter(Boolean).pop() || '';
    if (r.timedOut) return { ok: false, message: 'The update took too long. Check the internet connection and try again.', status: await this.status() };
    if (r.code !== 0) return { ok: false, message: 'The update did not work: ' + text.replace(/^ERROR:\s*/i, '').slice(0, 200), status: await this.status() };
    return { ok: true, message: text.slice(0, 200) || 'Up to date.', status: await this.status() };
  }

  /* Everything the Preferences panel and the download modal want to know. */
  async status(){
    const y = this.find('yt-dlp'), f = this.find('ffmpeg');
    const [yv, fv] = await Promise.all([this.version('yt-dlp'), this.version('ffmpeg')]);
    return {
      ytdlp: y ? { path: y.exe, version: yv, updated: !!(this.updatedDir() && y.dir === this.updatedDir()) } : null,
      ffmpeg: f ? { path: f.exe, version: fv } : null,
      ready: !!(y && f && yv && fv)
    };
  }
}

/* build/ is not part of the packaged app, so a build copies tools.json beside the
   programs it describes. Either one will do. */
function readConfig(resources){
  const spots = [];
  if (resources) spots.push(path.join(resources, 'tools', 'tools.json'));
  spots.push(path.join(ROOT, 'build', 'tools.json'));
  for (const f of spots){
    try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) {}
  }
  return {};
}

module.exports = { Tools, versionNumber, ffmpegVersion };
