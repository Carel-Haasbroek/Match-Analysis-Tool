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
   *   fixed        { 'yt-dlp': {exe, args}, ffmpeg: {...} } - exact commands, for tests
   *   config       the contents of build/tools.json (which JS runtime yt-dlp is given)
   */
  constructor(opts){
    opts = opts || {};
    this.userData = opts.userData || null;
    this.resources = opts.resources || null;
    this.packaged = !!opts.packaged;
    this.override = this.packaged ? null : (opts.override || null);
    this.fixed = opts.fixed || null;
    this.config = opts.config || readConfig(this.resources);
    this._versions = new Map();
  }

  dirs(){
    const out = [];
    if (this.override) out.push(this.override);
    if (this.userData) out.push(path.join(this.userData, 'tools'));
    if (this.resources) out.push(path.join(this.resources, 'tools'));
    out.push(path.join(ROOT, 'build', 'tools'));
    return out;
  }

  /* {exe, args, dir} or null. `name` is 'yt-dlp' or 'ffmpeg'. */
  find(name){
    if (this.fixed && this.fixed[name]) return Object.assign({ args: [], dir: path.dirname(this.fixed[name].exe) }, this.fixed[name]);
    for (const dir of this.dirs()){
      const exe = path.join(dir, name + EXT);
      if (isFile(exe)) return { exe, args: [], dir };
    }
    return null;
  }

  /* Arguments and environment that give yt-dlp a JavaScript engine, which recent YouTube
     extraction needs. Described in build/tools.json so that choosing a different engine
     is a config change, not a code change. */
  runtime(){
    const rt = (this.config && this.config.jsRuntime) || {};
    if (rt.kind === 'electron-node'){
      /* Electron is a Node: with this variable set it behaves as one. yt-dlp starts it
         as the "node" runtime, so nothing else has to be shipped. */
      return { args: ['--js-runtimes', 'node:' + process.execPath], env: { ELECTRON_RUN_AS_NODE: '1' } };
    }
    if (rt.kind === 'bundled' && rt.file){
      const exe = this.find(path.basename(rt.file, path.extname(rt.file)));
      if (exe) return { args: ['--js-runtimes', (rt.name || 'quickjs') + ':' + exe.exe], env: {} };
    }
    return { args: [], env: {} };
  }

  /* What a run of yt-dlp needs added to its command line and environment. */
  ytdlpCommand(){
    const t = this.find('yt-dlp');
    if (!t) return null;
    const rt = this.runtime();
    return { exe: t.exe, args: t.args.slice(), runtimeArgs: rt.args, env: rt.env, dir: t.dir };
  }

  /* Run a tool with --version and report what it prints. Cached: the answer cannot
     change under a running app except through the Update button, which clears it. */
  version(name){
    if (this._versions.has(name)) return this._versions.get(name);
    const t = this.find(name);
    const p = new Promise((resolve) => {
      if (!t){ resolve(''); return; }
      const arg = name === 'ffmpeg' ? ['-version'] : ['--version'];
      execFile(t.exe, t.args.concat(arg), { timeout: 15000, windowsHide: true,
        env: Object.assign({}, process.env, this.runtime().env) }, (err, stdout) => {
        if (err){ resolve(''); return; }
        resolve(name === 'ffmpeg' ? ffmpegVersion(stdout) : String(stdout).trim().split(/\r?\n/)[0]);
      });
    });
    this._versions.set(name, p);
    return p;
  }

  forgetVersions(){ this._versions.clear(); }

  /* Everything the Preferences panel and the download modal want to know. */
  async status(){
    const y = this.find('yt-dlp'), f = this.find('ffmpeg');
    const [yv, fv] = await Promise.all([this.version('yt-dlp'), this.version('ffmpeg')]);
    return {
      ytdlp: y ? { path: y.exe, version: yv, updated: !!(this.userData && y.dir === path.join(this.userData, 'tools')) } : null,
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
