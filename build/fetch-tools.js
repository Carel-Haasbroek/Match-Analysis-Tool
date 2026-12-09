'use strict';
/*
 * Fetches the programs this app ships with - yt-dlp, a small JavaScript engine for it, and
 * ffmpeg - into build/tools/, and checks each one against the SHA-256 pinned in
 * build/tools.json. Nothing is used that does not match.
 *
 *   npm run tools                fetch what is missing or no longer matches the pins
 *   npm run tools -- --force     fetch everything again
 *   npm run tools -- --check     only report whether build/tools matches the pins; no network
 *
 * `npm run dist` and the release workflow run it first, so a build can never go out
 * without them. It does nothing, and touches no network, when everything is already in
 * place - a run from source that has fetched once keeps working offline.
 *
 * The downloads are the publishers' own release files, over https, hash-checked before a
 * byte of them is unpacked or run. A download that does not match is deleted, not kept.
 *
 * Kept free of dependencies on purpose: a build machine has Node and nothing else, and a
 * zip is read here with about sixty lines rather than a package.
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const zlib = require('zlib');
const { Transform } = require('stream');
const { pipeline } = require('stream/promises');
const { execFile } = require('child_process');

const SPEC_FILE = path.join(__dirname, 'tools.json');
const OUT_DIR = path.join(__dirname, 'tools');
const MANIFEST = '.fetched.json';

/* ---------- the pins ---------- */

function readSpec(file){
  return JSON.parse(fs.readFileSync(file || SPEC_FILE, 'utf8'));
}

/* Everything wrong with a spec, as sentences; empty means it is usable. Kept strict
   because a loose pin is the one thing that quietly defeats the point of pinning.
   `allowInsecure` admits a plain-http address on this machine's own loopback, for the
   test that serves files from one - and nothing else. */
function problemsWith(spec, opts){
  const out = [];
  const tools = (spec && spec.tools) || {};
  const names = Object.keys(tools);
  if (!names.length) out.push('there are no tools listed');
  const files = {};
  names.forEach((name) => {
    const t = tools[name] || {};
    const say = (m) => out.push(name + ': ' + m);
    const local = opts && opts.allowInsecure && /^http:\/\/127\.0\.0\.1[:/]/.test(t.url || '');
    if (!/^https:\/\//.test(t.url || '') && !local) say('the url must be https');
    if (!/^[0-9a-f]{64}$/.test(t.sha256 || '')) say('the sha256 must be 64 lowercase hex characters');
    if (!t.version) say('there is no version');
    const produced = t.extract ? Object.keys(t.extract) : [t.file];
    if (!t.extract && !t.file) say('it names no output file');
    produced.forEach((f) => {
      if (!f) return;
      if (f !== path.basename(f) || f === MANIFEST) say('"' + f + '" is not a plain file name');
      if (files[f]) say('"' + f + '" is also produced by ' + files[f]);
      files[f] = name;
    });
    if (t.extract && !Object.keys(t.extract).length) say('extract lists nothing');
    (t.optional || []).forEach((f) => { if (!t.extract || !(f in t.extract)) say('"' + f + '" is optional but not extracted'); });
  });
  const rt = spec && spec.jsRuntime;
  if (rt && rt.file && !files[rt.file]) out.push('jsRuntime names ' + rt.file + ', which no tool produces');
  return out;
}

/* ---------- hashing ---------- */

async function sha256File(file){
  const h = crypto.createHash('sha256');
  await pipeline(fs.createReadStream(file), h);
  return h.digest('hex');
}

/* ---------- reading a zip ---------- */
/*
 * Just enough of the format for a release archive: the central directory, stored and
 * deflated entries, a CRC check on what comes out. No zip64, no encryption - an archive
 * that needs either is refused rather than half-read.
 */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++){
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

class CrcCounter extends Transform {
  constructor(){ super(); this.crc = 0xffffffff; this.bytes = 0; }
  _transform(chunk, enc, cb){
    let c = this.crc;
    for (let i = 0; i < chunk.length; i++) c = CRC_TABLE[(c ^ chunk[i]) & 0xff] ^ (c >>> 8);
    this.crc = c;
    this.bytes += chunk.length;
    cb(null, chunk);
  }
  value(){ return (this.crc ^ 0xffffffff) >>> 0; }
}

function readZipEntries(file){
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    if (size < 22) throw new Error('not a zip file');
    const tail = Buffer.alloc(Math.min(size, 65535 + 22));
    fs.readSync(fd, tail, 0, tail.length, size - tail.length);
    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i--){
      if (tail.readUInt32LE(i) === 0x06054b50){ eocd = i; break; }
    }
    if (eocd < 0) throw new Error('not a zip file');
    const total = tail.readUInt16LE(eocd + 10);
    const cdSize = tail.readUInt32LE(eocd + 12);
    const cdOffset = tail.readUInt32LE(eocd + 16);
    if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff){
      throw new Error('zip64 archives are not supported');
    }
    if (cdOffset + cdSize > size) throw new Error('the zip is damaged: its directory is past the end of the file');
    const cd = Buffer.alloc(cdSize);
    fs.readSync(fd, cd, 0, cdSize, cdOffset);

    const entries = [];
    let p = 0;
    for (let n = 0; n < total; n++){
      if (p + 46 > cd.length || cd.readUInt32LE(p) !== 0x02014b50) throw new Error('the zip is damaged: its directory is unreadable');
      const flags = cd.readUInt16LE(p + 8);
      const nameLen = cd.readUInt16LE(p + 28), extraLen = cd.readUInt16LE(p + 30), commentLen = cd.readUInt16LE(p + 32);
      if (flags & 1) throw new Error('encrypted zips are not supported');
      entries.push({
        /* some tools write a backslash where the format says a slash */
        name: cd.toString((flags & 0x800) ? 'utf8' : 'latin1', p + 46, p + 46 + nameLen).replace(/\\/g, '/'),
        method: cd.readUInt16LE(p + 10),
        crc: cd.readUInt32LE(p + 16),
        compressed: cd.readUInt32LE(p + 20),
        size: cd.readUInt32LE(p + 24),
        offset: cd.readUInt32LE(p + 42)
      });
      p += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
  } finally {
    fs.closeSync(fd);
  }
}

/* the one file whose path is `inner` or ends in "/inner"; folders never match */
function findEntry(entries, inner){
  const want = inner.replace(/\\/g, '/').replace(/^\/+/, '');
  const hits = entries.filter((e) => !/\/$/.test(e.name) && (e.name === want || e.name.endsWith('/' + want)));
  if (hits.length > 1) throw new Error('"' + inner + '" matches more than one file in the zip');
  return hits[0] || null;
}

async function extractEntry(zipFile, entry, dest){
  const fd = fs.openSync(zipFile, 'r');
  let dataStart;
  try {
    const head = Buffer.alloc(30);
    fs.readSync(fd, head, 0, 30, entry.offset);
    if (head.readUInt32LE(0) !== 0x04034b50) throw new Error('the zip is damaged: an entry header is missing');
    dataStart = entry.offset + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
  } finally {
    fs.closeSync(fd);
  }
  if (entry.method !== 0 && entry.method !== 8) throw new Error('the zip uses a compression method this reader does not know (' + entry.method + ')');

  const part = dest + '.part';
  const counter = new CrcCounter();
  try {
    if (entry.compressed === 0){
      fs.writeFileSync(part, '');
    } else {
      const src = fs.createReadStream(zipFile, { start: dataStart, end: dataStart + entry.compressed - 1 });
      const stages = entry.method === 8 ? [src, zlib.createInflateRaw(), counter, fs.createWriteStream(part)]
                                        : [src, counter, fs.createWriteStream(part)];
      await pipeline(stages);
    }
    if (counter.bytes !== entry.size) throw new Error('"' + entry.name + '" came out ' + counter.bytes + ' bytes, not ' + entry.size);
    if (entry.size && counter.value() !== entry.crc) throw new Error('"' + entry.name + '" does not match its checksum');
    fs.renameSync(part, dest);
  } catch (e) {
    try { fs.rmSync(part, { force: true }); } catch (x) {}
    throw e;
  }
}

/* ---------- downloading ---------- */

/*
 * https only, and a redirect to anything but https is refused: the files are hash-checked
 * anyway, but there is no reason to talk to a server in the clear. `allowInsecure` exists
 * for the test that serves a file from 127.0.0.1.
 */
function download(url, dest, opts){
  opts = opts || {};
  const hops = opts.hops === undefined ? 6 : opts.hops;
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch (e) { reject(new Error('"' + url + '" is not a web address')); return; }
    const secure = u.protocol === 'https:';
    if (!secure && !(opts.allowInsecure && u.protocol === 'http:')){ reject(new Error('refusing to fetch ' + url + ': it is not https')); return; }

    const get = secure ? https.get : http.get;
    const req = get(u, { headers: { 'User-Agent': 'video-notes-build', Accept: '*/*' } }, (res) => {
      const code = res.statusCode;
      if ([301, 302, 303, 307, 308].indexOf(code) >= 0 && res.headers.location){
        res.resume();
        if (hops <= 0){ reject(new Error('too many redirects from ' + url)); return; }
        let next;
        try { next = new URL(res.headers.location, u).toString(); } catch (e) { reject(new Error('a bad redirect from ' + url)); return; }
        download(next, dest, Object.assign({}, opts, { hops: hops - 1 })).then(resolve, reject);
        return;
      }
      if (code !== 200){ res.resume(); reject(new Error('HTTP ' + code + ' from ' + url)); return; }

      const total = parseInt(res.headers['content-length'], 10) || 0;
      let got = 0, lastShown = 0;
      const part = dest + '.part';
      const out = fs.createWriteStream(part);
      res.on('data', (c) => {
        got += c.length;
        if (opts.onProgress && Date.now() - lastShown > 400){ lastShown = Date.now(); opts.onProgress(got, total); }
      });
      res.on('error', (e) => { out.destroy(); try { fs.rmSync(part, { force: true }); } catch (x) {} reject(e); });
      out.on('error', (e) => { res.destroy(); try { fs.rmSync(part, { force: true }); } catch (x) {} reject(e); });
      out.on('finish', () => {
        if (total && got !== total){ try { fs.rmSync(part, { force: true }); } catch (x) {} reject(new Error('the download stopped early (' + got + ' of ' + total + ' bytes)')); return; }
        try { fs.renameSync(part, dest); } catch (e) { reject(e); return; }
        resolve({ bytes: got });
      });
      res.pipe(out);
    });
    req.on('error', reject);
    req.setTimeout(60000, () => req.destroy(new Error('no answer from ' + u.host + ' for 60 seconds')));
  });
}

/* ---------- what is already in place ---------- */

function readManifest(dir){
  try { return JSON.parse(fs.readFileSync(path.join(dir, MANIFEST), 'utf8')); } catch (e) { return {}; }
}
function writeManifest(dir, m){
  fs.writeFileSync(path.join(dir, MANIFEST), JSON.stringify(m, null, 2) + '\n');
}

function outputsOf(tool){
  return tool.extract ? Object.keys(tool.extract) : [tool.file];
}

/* Fine as it stands: it was fetched under this very pin, and what it produced is still
   there. A changed hash, version or url - or a missing file - means fetching again. */
function isCurrent(name, tool, dir, manifest){
  const m = manifest && manifest[name];
  if (!m || m.sha256 !== tool.sha256 || m.url !== tool.url || m.version !== tool.version) return false;
  return outputsOf(tool).every((f) => {
    if ((tool.optional || []).indexOf(f) >= 0) return true;
    try { return fs.statSync(path.join(dir, f)).size > 0; } catch (e) { return false; }
  });
}

/* ---------- fetching ---------- */

/*
 * All or nothing: whatever is already in place is left alone until the replacement has
 * been downloaded, hash-checked and (for a zip) unpacked beside it. A failed update must
 * not cost anyone a working tool.
 */
async function fetchTool(name, tool, dir, opts){
  const log = opts.log || (() => {});
  const stash = path.join(dir, name + '.download');
  const staged = [];                                   /* [{ made, final }] */
  const cleanUp = () => {
    [stash, stash + '.part'].forEach((f) => { try { fs.rmSync(f, { force: true }); } catch (x) {} });
    staged.forEach((s) => { [s.made, s.made + '.part'].forEach((f) => { try { fs.rmSync(f, { force: true }); } catch (x) {} }); });
  };
  try {
    log('  ' + name + ' ' + tool.version + ': downloading ' + tool.url);
    let lastPct = -1;
    await download(tool.url, stash, {
      allowInsecure: opts.allowInsecure,
      onProgress: (got, total) => {
        const pct = total ? Math.floor((got / total) * 100) : -1;
        if (pct !== lastPct && pct % 10 === 0){ lastPct = pct; log('    ' + (total ? pct + '%  ' : '') + Math.round(got / 1e6) + ' MB'); }
      }
    });
    const actual = await sha256File(stash);
    if (actual !== tool.sha256){
      throw new Error(name + ': the download does not match the pinned hash.\n      pinned  ' + tool.sha256 + '\n      got     ' + actual +
                      '\n    It has been deleted. If the publisher re-released this file, check their own checksum list and update build/tools.json.');
    }

    if (tool.extract){
      const entries = readZipEntries(stash);
      for (const out of Object.keys(tool.extract)){
        const entry = findEntry(entries, tool.extract[out]);
        if (!entry){
          if ((tool.optional || []).indexOf(out) >= 0){ log('    (no ' + tool.extract[out] + ' in the zip; skipped ' + out + ')'); continue; }
          throw new Error(name + ': "' + tool.extract[out] + '" is not in the zip');
        }
        const made = path.join(dir, out + '.new');
        staged.push({ made, final: path.join(dir, out) });
        await extractEntry(stash, entry, made);
        log('    unpacked ' + out + ' (' + Math.round(entry.size / 1e6) + ' MB)');
      }
    } else {
      staged.push({ made: stash, final: path.join(dir, tool.file) });
    }

    /* everything is in hand: swap it in. An optional file this version lacks must not
       outlive the version that had it. */
    outputsOf(tool).forEach((f) => { try { fs.rmSync(path.join(dir, f), { force: true }); } catch (e) {} });
    staged.forEach((s) => fs.renameSync(s.made, s.final));
    try { fs.rmSync(stash, { force: true }); } catch (x) {}
  } catch (e) {
    cleanUp();
    throw e;
  }
}

/* Fetch whatever is missing or stale. Resolves { fetched: [names], kept: [names] }. */
async function fetchAll(spec, opts){
  opts = opts || {};
  const dir = opts.dir || OUT_DIR;
  const log = opts.log || (() => {});
  const bad = problemsWith(spec, { allowInsecure: opts.allowInsecure });
  if (bad.length) throw new Error('build/tools.json is not usable:\n  ' + bad.join('\n  '));

  fs.mkdirSync(dir, { recursive: true });
  const manifest = readManifest(dir);
  const fetched = [], kept = [];
  for (const name of Object.keys(spec.tools)){
    const tool = spec.tools[name];
    if (!opts.force && isCurrent(name, tool, dir, manifest)){ kept.push(name); log('  ' + name + ' ' + tool.version + ': already in place'); continue; }

    await fetchTool(name, tool, dir, opts);
    manifest[name] = { version: tool.version, url: tool.url, sha256: tool.sha256, fetched: new Date().toISOString() };
    writeManifest(dir, manifest);
    fetched.push(name);
  }
  return { fetched, kept };
}

/* ---------- looking at what was fetched ---------- */

/* what the build's configuration line says, which is how a GPL build with x264 shows itself */
function describeFfmpeg(text){
  const t = String(text || '');
  return {
    version: (/ffmpeg version\s+(\S+)/i.exec(t) || [])[1] || '',
    gpl: /--enable-gpl\b/.test(t),
    x264: /--enable-libx264\b/.test(t)
  };
}

function run(exe, args){
  return new Promise((resolve) => {
    execFile(exe, args, { timeout: 20000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ ok: !err, out: String(stdout || '') + String(stderr || '') });
    });
  });
}

/* Runs each fetched program once, and confirms it is the thing it should be. Only on the
   platform they were built for. Resolves a list of problems; empty means all well. */
async function inspect(spec, dir){
  const problems = [];
  if (process.platform !== 'win32') return problems;
  for (const name of Object.keys(spec.tools)){
    const tool = spec.tools[name];
    const exe = path.join(dir, tool.extract ? Object.keys(tool.extract)[0] : tool.file);
    if (name === 'yt-dlp'){
      const r = await run(exe, ['--version']);
      if (!r.ok || r.out.trim() !== tool.version) problems.push('yt-dlp reports "' + r.out.trim().slice(0, 40) + '", not ' + tool.version);
    } else if (name === 'ffmpeg'){
      const r = await run(exe, ['-version']);
      const d = describeFfmpeg(r.out);
      if (!r.ok || !d.version) problems.push('ffmpeg does not run');
      else {
        if (!d.x264) problems.push('this ffmpeg has no libx264, so it cannot make clips that play everywhere');
        if (!d.gpl) problems.push('this ffmpeg is not the GPL build the notices describe');
      }
    } else if (name === 'quickjs'){
      /* yt-dlp finds out which engine it has by running --help and reading the first line */
      const r = await run(exe, ['--help']);
      if (!/^QuickJS(-ng)?\s+version\s+\S+/m.test(r.out)) problems.push('qjs.exe does not introduce itself the way yt-dlp expects: "' + r.out.split(/\r?\n/)[0].slice(0, 60) + '"');
    }
  }
  return problems;
}

/* ---------- the command ---------- */

async function main(argv){
  const force = argv.indexOf('--force') >= 0;
  const checkOnly = argv.indexOf('--check') >= 0;
  const spec = readSpec();

  const bad = problemsWith(spec);
  if (bad.length){ console.error('build/tools.json is not usable:\n  ' + bad.join('\n  ')); return 1; }

  if (checkOnly){
    const manifest = readManifest(OUT_DIR);
    const stale = Object.keys(spec.tools).filter((n) => !isCurrent(n, spec.tools[n], OUT_DIR, manifest));
    if (stale.length){ console.error('build/tools is not in step with build/tools.json: ' + stale.join(', ') + '\nRun: npm run tools'); return 1; }
    console.log('build/tools matches build/tools.json');
    return 0;
  }

  console.log('Video tools -> ' + path.relative(process.cwd(), OUT_DIR));
  const r = await fetchAll(spec, { force, log: (m) => console.log(m) });

  const problems = await inspect(spec, OUT_DIR);
  if (problems.length){
    console.error('\nThe fetched tools are not what was expected:\n  ' + problems.join('\n  '));
    return 1;
  }
  console.log(r.fetched.length ? '\nFetched ' + r.fetched.join(', ') + '.' : '\nNothing to fetch.');
  return 0;
}

if (require.main === module){
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => {
    console.error('\n' + (e && e.message || e));
    process.exitCode = 1;
  });
}

module.exports = {
  readSpec, problemsWith, sha256File, readZipEntries, findEntry, extractEntry,
  download, isCurrent, fetchAll, describeFfmpeg, readManifest, MANIFEST
};
