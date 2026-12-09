'use strict';
/*
 * The script that fetches the bundled tools, tested without the network.
 *
 *   node electron/fetchtoolstest.js
 *
 * What is checked is the part that decides whether a release can ship something it
 * should not: a download that does not match its pin must be refused and leave nothing
 * behind, an update that fails must not take away a tool that worked, and a zip must be
 * read correctly rather than nearly so. The files are served from this machine.
 *
 * Nothing here downloads anything real, and the real pins are only checked for shape.
 */

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { execFileSync } = require('child_process');

const F = require('../build/fetch-tools');

let failures = 0;
function ok(name, cond, detail){
  if (cond) console.log('  ok   ' + name);
  else { failures++; console.log('  FAIL ' + name + (detail ? '  -> ' + detail : '')); }
}
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'vn-fetchtest-'));
let n = 0;
const fresh = () => { const d = path.join(TMP, 'd' + (++n)); fs.mkdirSync(d); return d; };

/* ---------- a zip, written independently of the reader ---------- */

const TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++){ let c = i; for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1); t[i] = c >>> 0; }
  return t;
})();
function crc32(buf){
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
/* entries: [{ name, data, method }] - a name ending in "/" is a folder */
function makeZip(entries, opts){
  opts = opts || {};
  const parts = [], central = [];
  let offset = 0;
  for (const e of entries){
    const name = Buffer.from(e.name, 'utf8');
    const dir = /\/$/.test(e.name);
    const data = dir ? Buffer.alloc(0) : e.data;
    const method = dir || e.method === 0 ? 0 : 8;
    const packed = method === 8 && data.length ? zlib.deflateRawSync(data) : data;
    const crc = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(method, 8); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    parts.push(local, name, packed);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(0x800, 8);
    cd.writeUInt16LE(method, 10); cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(packed.length, 20); cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(name.length, 28); cd.writeUInt32LE(offset, 42);
    central.push(cd, name);
    offset += 30 + name.length + packed.length;
  }
  const cdBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(opts.zip64 ? 0xffff : entries.length, 8);
  eocd.writeUInt16LE(opts.zip64 ? 0xffff : entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12); eocd.writeUInt32LE(offset, 16);
  return Buffer.concat(parts.concat([cdBuf, eocd]));
}

const BIG = Buffer.alloc(300 * 1024);
for (let i = 0; i < BIG.length; i++) BIG[i] = (i * 31 + (i >> 7)) & 0xff;          /* compressible, not trivial */
const TEXT = Buffer.from('GNU GENERAL PUBLIC LICENSE, or so this claims\n');
const ZIP = makeZip([
  { name: 'ffmpeg-9.1-essentials_build/', data: Buffer.alloc(0) },
  { name: 'ffmpeg-9.1-essentials_build/bin/', data: Buffer.alloc(0) },
  { name: 'ffmpeg-9.1-essentials_build/bin/ffmpeg.exe', data: BIG },
  { name: 'ffmpeg-9.1-essentials_build/bin/ffprobe.exe', data: Buffer.from('not wanted') },
  { name: 'ffmpeg-9.1-essentials_build/LICENSE', data: TEXT, method: 0 },
  { name: 'ffmpeg-9.1-essentials_build/EMPTY', data: Buffer.alloc(0) }
]);

async function main(){
  /* ---------- the real pins ---------- */
  console.log('the pins');
  const real = F.readSpec();
  const bad = F.problemsWith(real);
  ok('build/tools.json is usable', bad.length === 0, bad.join('; '));
  ok('it pins yt-dlp, a JavaScript engine and ffmpeg', ['yt-dlp', 'quickjs', 'ffmpeg'].every((k) => real.tools[k]));
  ok('every pin is https', Object.values(real.tools).every((t) => /^https:\/\//.test(t.url)));
  ok('every pin carries a 64-character hash', Object.values(real.tools).every((t) => /^[0-9a-f]{64}$/.test(t.sha256)));
  ok('the engine yt-dlp is given is one of the files fetched', !!real.jsRuntime && Object.values(real.tools).some((t) => t.file === real.jsRuntime.file));
  ok('ffmpeg is unpacked from its zip, with its licence kept beside it',
     real.tools.ffmpeg.extract && real.tools.ffmpeg.extract['ffmpeg.exe'] && real.tools.ffmpeg.extract['FFMPEG-LICENSE.txt']);

  const spoil = (fn) => { const s = JSON.parse(JSON.stringify(real)); fn(s); return F.problemsWith(s); };
  ok('an http address is refused', spoil((s) => { s.tools['yt-dlp'].url = 'http://example.com/yt-dlp.exe'; }).length > 0);
  ok('a short hash is refused', spoil((s) => { s.tools.quickjs.sha256 = 'abc'; }).length > 0);
  ok('an upper-case hash is refused', spoil((s) => { s.tools.quickjs.sha256 = s.tools.quickjs.sha256.toUpperCase(); }).length > 0);
  ok('a missing version is refused', spoil((s) => { delete s.tools.ffmpeg.version; }).length > 0);
  ok('two tools producing one file is refused', spoil((s) => { s.tools.quickjs.file = 'yt-dlp.exe'; }).length > 0);
  ok('an output name with a path in it is refused', spoil((s) => { s.tools.quickjs.file = '../qjs.exe'; }).length > 0);
  ok('an engine that no tool produces is refused', spoil((s) => { s.jsRuntime.file = 'nothing.exe'; }).length > 0);
  ok('an optional file that is not extracted is refused', spoil((s) => { s.tools.ffmpeg.optional = ['nope.txt']; }).length > 0);
  ok('an empty tool list is refused', F.problemsWith({ tools: {} }).length > 0);
  ok('plain http is refused even on loopback unless the test asks', F.problemsWith({ tools: { t: { url: 'http://127.0.0.1:1/x', sha256: 'a'.repeat(64), version: '1', file: 'x.exe' } } }).length > 0);
  ok('and allowed on loopback when it does', F.problemsWith({ tools: { t: { url: 'http://127.0.0.1:1/x', sha256: 'a'.repeat(64), version: '1', file: 'x.exe' } } }, { allowInsecure: true }).length === 0);
  ok('but never for another host', F.problemsWith({ tools: { t: { url: 'http://example.com/x', sha256: 'a'.repeat(64), version: '1', file: 'x.exe' } } }, { allowInsecure: true }).length > 0);

  /* ---------- hashing ---------- */
  console.log('\nhashing');
  {
    const d = fresh(), f = path.join(d, 'x');
    fs.writeFileSync(f, BIG);
    ok('a file is hashed the way sha256 is', (await F.sha256File(f)) === sha(BIG));
    fs.writeFileSync(f, '');
    ok('an empty file too', (await F.sha256File(f)) === sha(Buffer.alloc(0)));
  }

  /* ---------- zip ---------- */
  console.log('\nreading a zip');
  {
    const d = fresh(), z = path.join(d, 'a.zip');
    fs.writeFileSync(z, ZIP);
    const entries = F.readZipEntries(z);
    ok('every entry is listed', entries.length === 6, entries.map((e) => e.name).join(', '));
    const ff = F.findEntry(entries, 'bin/ffmpeg.exe');
    ok('a file is found by the end of its path', ff && /ffmpeg\.exe$/.test(ff.name));
    ok('and a different file with a similar name is not mistaken for it', F.findEntry(entries, 'bin/ffprobe.exe').name.endsWith('ffprobe.exe'));
    ok('something that is not there is not found', F.findEntry(entries, 'bin/ffplay.exe') === null);
    ok('a folder never matches', F.findEntry(entries, 'bin') === null && F.findEntry(entries, 'bin/') === null);

    const out = path.join(d, 'ffmpeg.exe');
    await F.extractEntry(z, ff, out);
    ok('a deflated file comes out byte for byte', Buffer.compare(fs.readFileSync(out), BIG) === 0);
    const lic = path.join(d, 'LICENSE');
    await F.extractEntry(z, F.findEntry(entries, 'LICENSE'), lic);
    ok('a stored file too', Buffer.compare(fs.readFileSync(lic), TEXT) === 0);
    const empty = path.join(d, 'EMPTY');
    await F.extractEntry(z, F.findEntry(entries, 'EMPTY'), empty);
    ok('and an empty one', fs.existsSync(empty) && fs.statSync(empty).size === 0);
    ok('no temporary file is left', fs.readdirSync(d).every((f) => !/\.part$/.test(f)), fs.readdirSync(d).join(', '));

    /* the same name twice is ambiguous, which is an error rather than a guess */
    const twice = makeZip([{ name: 'a/x.exe', data: Buffer.from('1') }, { name: 'b/x.exe', data: Buffer.from('2') }]);
    fs.writeFileSync(path.join(d, 'twice.zip'), twice);
    let said = '';
    try { F.findEntry(F.readZipEntries(path.join(d, 'twice.zip')), 'x.exe'); } catch (e) { said = e.message; }
    ok('two files that both match are an error', /more than one/.test(said), said);

    /* damage: flip a byte inside the compressed data */
    const hurt = Buffer.from(ZIP);
    const at = hurt.indexOf(Buffer.from('ffmpeg.exe')) + 'ffmpeg.exe'.length + 50;
    hurt[at] ^= 0xff;
    const hz = path.join(d, 'hurt.zip');
    fs.writeFileSync(hz, hurt);
    let hurtSaid = '';
    try {
      const he = F.findEntry(F.readZipEntries(hz), 'bin/ffmpeg.exe');
      await F.extractEntry(hz, he, path.join(d, 'hurt.exe'));
    } catch (e) { hurtSaid = e.message; }
    ok('a damaged entry is refused, whichever way it shows', hurtSaid !== '', 'no error');
    ok('and nothing is left of it', !fs.existsSync(path.join(d, 'hurt.exe')) && !fs.existsSync(path.join(d, 'hurt.exe.part')));

    const notZip = path.join(d, 'nope.zip');
    fs.writeFileSync(notZip, 'this is a text file, not an archive. '.repeat(10));
    let e1 = ''; try { F.readZipEntries(notZip); } catch (e) { e1 = e.message; }
    ok('a file that is not a zip is refused', /not a zip/.test(e1), e1);
    const tiny = path.join(d, 'tiny.zip');
    fs.writeFileSync(tiny, 'PK');
    let e2 = ''; try { F.readZipEntries(tiny); } catch (e) { e2 = e.message; }
    ok('and so is a stub of one', /not a zip/.test(e2), e2);
    const z64 = path.join(d, 'z64.zip');
    fs.writeFileSync(z64, makeZip([{ name: 'a', data: Buffer.from('x') }], { zip64: true }));
    let e3 = ''; try { F.readZipEntries(z64); } catch (e) { e3 = e.message; }
    ok('a zip64 archive is said to be unsupported rather than half-read', /zip64/.test(e3), e3);

    /* an archive made by a different program entirely, where there is one to ask */
    if (process.platform === 'win32'){
      try {
        const src = path.join(d, 'src', 'pkg', 'bin');
        fs.mkdirSync(src, { recursive: true });
        fs.writeFileSync(path.join(src, 'tool.exe'), BIG);
        fs.writeFileSync(path.join(d, 'src', 'pkg', 'LICENSE'), TEXT);
        const ps = path.join(d, 'made-by-powershell.zip');
        execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
          'Compress-Archive -Path "' + path.join(d, 'src', 'pkg') + '" -DestinationPath "' + ps + '"'], { stdio: 'ignore', timeout: 60000 });
        const pe = F.readZipEntries(ps);
        const t = F.findEntry(pe, 'bin/tool.exe');
        ok('an archive PowerShell made lists its files, even where it writes backslashes', !!t, pe.map((e) => e.name).join(', '));
        await F.extractEntry(ps, t, path.join(d, 'tool.out'));
        ok('and one of them comes out byte for byte', Buffer.compare(fs.readFileSync(path.join(d, 'tool.out')), BIG) === 0);
      } catch (e) {
        console.log('  skip PowerShell could not make a zip here (' + String(e.message).split('\n')[0] + ')');
      }
    }
  }

  /* ---------- downloading and fetching, from this machine ---------- */
  console.log('\nfetching');
  const YT = Buffer.from('MZ pretend yt-dlp ' + 'x'.repeat(5000));
  const QJS = Buffer.from('MZ pretend qjs ' + 'y'.repeat(900));
  const hits = [];
  let servedYt = YT;
  const server = http.createServer((req, res) => {
    hits.push(req.url);
    if (req.url === '/yt-dlp.exe'){ res.writeHead(200, { 'content-length': servedYt.length }); res.end(servedYt); }
    else if (req.url === '/qjs.exe'){ res.writeHead(200, { 'content-length': QJS.length }); res.end(QJS); }
    else if (req.url === '/ffmpeg.zip'){ res.writeHead(200, { 'content-length': ZIP.length }); res.end(ZIP); }
    else if (req.url === '/moved'){ res.writeHead(302, { location: '/yt-dlp.exe' }); res.end(); }
    else if (req.url === '/loop'){ res.writeHead(302, { location: '/loop' }); res.end(); }
    else if (req.url === '/cut-short'){ res.writeHead(200, { 'content-length': 5000 }); res.write('only a little'); setTimeout(() => res.destroy(), 20); }
    else { res.writeHead(404); res.end('no'); }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const opts = (dir, extra) => Object.assign({ dir, allowInsecure: true }, extra || {});

  const spec = () => ({
    tools: {
      'yt-dlp': { version: '1.0', url: base + '/yt-dlp.exe', sha256: sha(YT), file: 'yt-dlp.exe' },
      quickjs: { version: '2.0', url: base + '/qjs.exe', sha256: sha(QJS), file: 'qjs.exe' },
      ffmpeg: { version: '3.0', url: base + '/ffmpeg.zip', sha256: sha(ZIP),
                extract: { 'ffmpeg.exe': 'bin/ffmpeg.exe', 'FFMPEG-LICENSE.txt': 'LICENSE' }, optional: ['FFMPEG-LICENSE.txt'] }
    },
    jsRuntime: { kind: 'bundled', name: 'quickjs', file: 'qjs.exe' }
  });

  try {
    {
      const d = fresh();
      let said = '';
      try { await F.download('http://127.0.0.1:1/x', path.join(d, 'x')); } catch (e) { said = e.message; }
      ok('a plain-http download is refused', /not https/.test(said), said);
      said = '';
      try { await F.download('file:///c:/windows/notepad.exe', path.join(d, 'x'), { allowInsecure: true }); } catch (e) { said = e.message; }
      ok('and so is any other kind of address', /not https/.test(said), said);
      said = '';
      try { await F.download(base + '/missing', path.join(d, 'x'), { allowInsecure: true }); } catch (e) { said = e.message; }
      ok('a 404 is an error that says so', /404/.test(said), said);
      said = '';
      try { await F.download(base + '/loop', path.join(d, 'x'), { allowInsecure: true }); } catch (e) { said = e.message; }
      ok('a redirect loop ends', /redirect/.test(said), said);
      said = '';
      try { await F.download(base + '/cut-short', path.join(d, 'x'), { allowInsecure: true }); } catch (e) { said = e.message; }
      ok('a download that stops early is an error', said !== '', 'no error');
      ok('and leaves nothing behind', fs.readdirSync(d).length === 0, fs.readdirSync(d).join(', '));
      await F.download(base + '/moved', path.join(d, 'got'), { allowInsecure: true });
      ok('a redirect is followed', Buffer.compare(fs.readFileSync(path.join(d, 'got')), YT) === 0);
    }

    /* a first run: everything fetched, hashes checked, the zip unpacked */
    const d = fresh();
    const logs = [];
    let r = await F.fetchAll(spec(), opts(d, { log: (m) => logs.push(m) }));
    ok('a first run fetches all three', r.fetched.join(',') === 'yt-dlp,quickjs,ffmpeg' && r.kept.length === 0, JSON.stringify(r));
    ok('yt-dlp is in place, byte for byte', Buffer.compare(fs.readFileSync(path.join(d, 'yt-dlp.exe')), YT) === 0);
    ok('the engine is in place under its own name', Buffer.compare(fs.readFileSync(path.join(d, 'qjs.exe')), QJS) === 0);
    ok('ffmpeg was unpacked from its zip', Buffer.compare(fs.readFileSync(path.join(d, 'ffmpeg.exe')), BIG) === 0);
    ok('with its licence beside it', Buffer.compare(fs.readFileSync(path.join(d, 'FFMPEG-LICENSE.txt')), TEXT) === 0);
    ok('and the files nobody asked for were not', !fs.existsSync(path.join(d, 'ffprobe.exe')));
    ok('the zip itself was not kept', fs.readdirSync(d).every((f) => !/\.(zip|download|part|new)$/.test(f)), fs.readdirSync(d).join(', '));
    const manifest = F.readManifest(d);
    ok('what was fetched is recorded against its pin', manifest['yt-dlp'] && manifest['yt-dlp'].sha256 === sha(YT) && manifest.ffmpeg.version === '3.0');

    /* a second run: nothing to do, and no request made */
    hits.length = 0;
    r = await F.fetchAll(spec(), opts(d));
    ok('a second run fetches nothing', r.fetched.length === 0 && r.kept.length === 3, JSON.stringify(r));
    ok('and does not touch the network', hits.length === 0, hits.join(', '));

    /* a file that has gone missing is fetched again, and only that one */
    fs.rmSync(path.join(d, 'qjs.exe'));
    hits.length = 0;
    r = await F.fetchAll(spec(), opts(d));
    ok('a missing file is fetched again, and only that tool', r.fetched.join(',') === 'quickjs' && hits.join(',') === '/qjs.exe', JSON.stringify(r) + ' ' + hits.join(','));
    ok('an empty file counts as missing', (() => { fs.writeFileSync(path.join(d, 'yt-dlp.exe'), ''); return !F.isCurrent('yt-dlp', spec().tools['yt-dlp'], d, F.readManifest(d)); })());
    r = await F.fetchAll(spec(), opts(d));
    ok('and is replaced', r.fetched.join(',') === 'yt-dlp' && Buffer.compare(fs.readFileSync(path.join(d, 'yt-dlp.exe')), YT) === 0);

    /* --force goes round again */
    hits.length = 0;
    r = await F.fetchAll(spec(), opts(d, { force: true }));
    ok('force fetches everything again', r.fetched.length === 3 && hits.length === 3, JSON.stringify(r) + ' ' + hits.join(','));

    /* a changed pin: the new version replaces the old */
    {
      const NEW = Buffer.from('MZ a newer yt-dlp ' + 'z'.repeat(777));
      const s = spec();
      servedYt = NEW;
      s.tools['yt-dlp'].version = '1.1'; s.tools['yt-dlp'].sha256 = sha(NEW);
      r = await F.fetchAll(s, opts(d));
      ok('a new pin fetches just that tool', r.fetched.join(',') === 'yt-dlp', JSON.stringify(r));
      ok('and the new file replaces the old', Buffer.compare(fs.readFileSync(path.join(d, 'yt-dlp.exe')), NEW) === 0);
      servedYt = YT;
    }

    /* a download that does not match its pin: refused, deleted, and what worked is kept */
    {
      const before = fs.readFileSync(path.join(d, 'yt-dlp.exe'));
      const s = spec();                                           /* pins the OLD bytes again ... */
      s.tools['yt-dlp'].version = '9.9';
      servedYt = Buffer.from('MZ something else entirely');       /* ... while the server serves something else */
      let said = '';
      try { await F.fetchAll(s, opts(d)); } catch (e) { said = e.message; }
      ok('a download that does not match its pin is refused', /does not match the pinned hash/.test(said), said);
      ok('and the message shows both hashes, so the cause can be found', said.indexOf(s.tools['yt-dlp'].sha256) >= 0 && said.indexOf(sha(servedYt)) >= 0);
      ok('the tool that was in place is still in place, untouched', Buffer.compare(fs.readFileSync(path.join(d, 'yt-dlp.exe')), before) === 0);
      ok('nothing half-fetched is left', fs.readdirSync(d).every((f) => !/\.(download|part|new)$/.test(f)), fs.readdirSync(d).join(', '));
      ok('and it is still due to be fetched, not recorded as done', !F.isCurrent('yt-dlp', s.tools['yt-dlp'], d, F.readManifest(d)));
      servedYt = YT;
    }

    /* an update that is unreachable does not cost a working tool */
    {
      const before = fs.readFileSync(path.join(d, 'ffmpeg.exe'));
      const s = spec();
      s.tools.ffmpeg.version = '3.1';
      s.tools.ffmpeg.url = base + '/missing.zip';
      let said = '';
      try { await F.fetchAll(s, opts(d)); } catch (e) { said = e.message; }
      ok('an update that cannot be fetched is an error', /404/.test(said), said);
      ok('and the ffmpeg that was there still is', Buffer.compare(fs.readFileSync(path.join(d, 'ffmpeg.exe')), before) === 0);
    }

    /* a zip without the file the pin says is in it */
    {
      const d2 = fresh();
      const s = spec();
      s.tools.ffmpeg.extract = { 'ffmpeg.exe': 'bin/nothing-here.exe' };
      s.tools.ffmpeg.optional = [];
      let said = '';
      try { await F.fetchAll(s, opts(d2)); } catch (e) { said = e.message; }
      ok('a zip that lacks the file is an error that names it', /nothing-here\.exe/.test(said), said);
      ok('and no ffmpeg is left half made', !fs.existsSync(path.join(d2, 'ffmpeg.exe')) && fs.readdirSync(d2).every((f) => !/\.(zip|download|part|new)$/.test(f)), fs.readdirSync(d2).join(', '));
    }

    /* an optional file the zip lacks is skipped, and an old copy of it does not linger */
    {
      const d3 = fresh();
      fs.writeFileSync(path.join(d3, 'FFMPEG-LICENSE.txt'), 'left from an older version');
      const lacking = makeZip([{ name: 'p/bin/ffmpeg.exe', data: BIG }]);
      const s = spec();
      s.tools.ffmpeg.sha256 = sha(lacking);
      const server2 = http.createServer((req, res) => { res.writeHead(200, { 'content-length': lacking.length }); res.end(lacking); });
      await new Promise((rr) => server2.listen(0, '127.0.0.1', rr));
      s.tools.ffmpeg.url = 'http://127.0.0.1:' + server2.address().port + '/z.zip';
      await F.fetchAll(s, opts(d3));
      server2.close();
      ok('an optional file the zip lacks is skipped', fs.existsSync(path.join(d3, 'ffmpeg.exe')) && !fs.existsSync(path.join(d3, 'FFMPEG-LICENSE.txt')));
    }

    /* a spec that is not usable stops before anything is fetched */
    {
      const d4 = fresh();
      const s = spec();
      s.tools.quickjs.sha256 = 'nope';
      hits.length = 0;
      let said = '';
      try { await F.fetchAll(s, opts(d4)); } catch (e) { said = e.message; }
      ok('an unusable spec stops before fetching anything', /not usable/.test(said) && hits.length === 0, said + ' ' + hits.join(','));
    }
  } finally {
    server.close();
  }

  /* ---------- reading ffmpeg's own description of itself ---------- */
  console.log('\nlooking at what was fetched');
  const gyan = 'ffmpeg version 9.1-essentials_build-www.gyan.dev Copyright (c) 2000-2026 the FFmpeg developers\n' +
               '  configuration: --enable-gpl --enable-version3 --enable-libx264 --enable-libx265 --enable-libmp3lame\n';
  const d1 = F.describeFfmpeg(gyan);
  ok('a GPL build with x264 is recognised as one', d1.gpl && d1.x264 && d1.version === '9.1-essentials_build-www.gyan.dev', JSON.stringify(d1));
  const lgpl = F.describeFfmpeg('ffmpeg version 7.0\n  configuration: --disable-gpl --enable-libopenh264\n');
  ok('a build without x264 is not', !lgpl.x264 && !lgpl.gpl, JSON.stringify(lgpl));
  ok('nothing at all is described as nothing', F.describeFfmpeg('').version === '' && !F.describeFfmpeg('').x264);
  ok('x264 is not mistaken for a different library with a similar name', !F.describeFfmpeg('configuration: --enable-libx264rgb').x264);
}

main().then(() => {
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) {}
  console.log(failures ? '\n' + failures + ' FAILURE(S)\n' : '\nall passed');
  process.exit(failures ? 1 : 0);
}, (e) => {
  console.log('  FAIL the test itself threw: ' + (e && e.stack || e));
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (x) {}
  process.exit(1);
});
