'use strict';
/*
 * Everything the app loads has to be in the package.
 *
 *   node electron/packtest.js
 *
 * `build.files` in package.json is an allow-list that REPLACES electron-builder's
 * default, and the builder does not follow requires to work out what else is needed.
 * Vaults shipped without electron/vaults.js or electron/vaultstore.js being added to
 * it, so the packaged 1.0.5 and 1.0.6 both died at startup on require('./vaults')
 * while every check stayed green: running from source ignores the list entirely, and
 * only a real build ever consults it.
 *
 * So this walks out from the entry point the way the app does and asks, of each file
 * it arrives at, whether a build would actually include it. The walk is static rather
 * than a real require, because requiring main.js needs Electron - and because a static
 * walk sees preload.js, which is named in a string rather than required.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

let failures = 0;
function ok(name, cond, detail){
  if (cond) console.log('  ok   ' + name);
  else { failures++; console.log('  FAIL ' + name + (detail ? '  -> ' + detail : '')); }
}

const rel = (abs) => path.relative(ROOT, abs).split(path.sep).join('/');

/*
 * The three ways this app names a file it needs:
 *
 *   require('./folderstore')            an ordinary module
 *   path.join(__dirname, 'preload.js')  a path Electron loads, not a require
 *   <script src="app.js">               the renderer, fetched over the local server
 *
 * Anything reached by any of them is a file the package cannot do without.
 */
const REQUIRE = /require\(\s*'(\.[^']*)'\s*\)/g;
const DIRNAME = /__dirname\s*,\s*'([^']+\.js)'/g;
const HTML_REF = /(?:src|href)\s*=\s*"([^"]+)"/g;

function matches(file, re){
  const text = fs.readFileSync(file, 'utf8');
  const out = [];
  let m;
  re.lastIndex = 0;
  while ((m = re.exec(text))) out.push(m[1]);
  return out;
}

/* './vaults' -> electron/vaults.js. Returns null when nothing is there to load. */
function resolve(fromFile, spec){
  const base = path.resolve(path.dirname(fromFile), spec);
  for (const cand of [base, base + '.js', path.join(base, 'index.js')]){
    try { if (fs.statSync(cand).isFile()) return cand; } catch (e) {}
  }
  return null;
}

/* Every file reachable from the entry point, and anything that could not be found. */
function reachable(entry){
  const seen = new Set();
  const missing = [];
  const queue = [path.resolve(ROOT, entry)];

  while (queue.length){
    const file = queue.shift();
    if (seen.has(file)) continue;
    seen.add(file);

    const isHtml = /\.html$/i.test(file);
    const specs = isHtml
      ? matches(file, HTML_REF).filter((s) => !/^(?:[a-z]+:|\/\/|#)/i.test(s))
      : matches(file, REQUIRE).concat(matches(file, DIRNAME).map((n) => './' + n));

    for (const spec of specs){
      const found = resolve(file, spec);
      if (found) queue.push(found);
      else missing.push(rel(file) + ' -> ' + spec);
    }
  }
  return { files: seen, missing };
}

/*
 * An entry may be a plain path or a glob; both appear in the wild.
 *
 * Scanned character by character rather than through a chain of replaces, because
 * that needs a placeholder to hold ** apart from * while the second replace runs,
 * and a placeholder is one stray character away from putting a control byte into
 * the source - which git then treats as binary, and no diff ever shows again.
 */
function toRegExp(pattern){
  let body = '';
  for (let i = 0; i < pattern.length; i++){
    const c = pattern.charAt(i);
    if (c === '*'){
      if (pattern.charAt(i + 1) === '*'){ body += '.*'; i++; }   /* across separators */
      else body += '[^/]*';                                      /* within one segment */
    } else if (c === '?'){
      body += '[^/]';
    } else {
      body += /[.+^${}()|[\]\\]/.test(c) ? '\\' + c : c;
    }
  }
  return new RegExp('^' + body + '$');
}

function main(){
  const list = Array.isArray(pkg.build && pkg.build.files) ? pkg.build.files : [];
  ok('package.json declares a file list', list.length > 0);

  /* A negation would invert the question this test asks, so say so rather than
     quietly reporting a file as included when the build would drop it. */
  const negated = list.filter((p) => typeof p === 'string' && p.startsWith('!'));
  ok('no negated patterns to reason about', negated.length === 0, negated.join(', '));

  const globs = list.filter((p) => typeof p === 'string' && !p.startsWith('!'))
    .map(toRegExp);
  const included = (r) => globs.some((g) => g.test(r));

  /* main.js is the process; app.html is the window. Neither reaches the other - the
     window is loaded over the local server by URL - so both are walked. */
  const entries = [pkg.main || 'electron/main.js', 'app.html'];
  const needed = new Set();
  const unresolved = [];

  for (const entry of entries){
    const found = reachable(entry);
    for (const f of found.files) needed.add(rel(f));
    for (const m of found.missing) unresolved.push(m);
  }

  ok('every require and asset reference resolves to a real file',
     unresolved.length === 0, unresolved.join(', '));

  const absent = Array.from(needed).filter((r) => !included(r)).sort();
  ok('every file the app loads is in build.files', absent.length === 0,
     absent.join(', ') + '  (add to "files" in package.json)');

  /* The other direction: an entry naming a file that has since been deleted or moved
     packs nothing and says nothing, so it would sit there looking correct. */
  const stale = list.filter((p) => typeof p === 'string' && !p.startsWith('!') &&
    !/[*?]/.test(p) && !fs.existsSync(path.join(ROOT, p)));
  ok('no entry points at a file that is not there', stale.length === 0, stale.join(', '));

  /* This file is source, and source that git has decided is binary stops showing up in
     a diff - which is how a control byte survives review. Checked here for every file
     the walk reached, since the same hazard applies to all of them. */
  const binary = Array.from(needed).filter((r) => {
    const buf = fs.readFileSync(path.join(ROOT, r));
    return buf.includes(0);
  });
  ok('no source file carries a control byte', binary.length === 0, binary.join(', '));

  console.log('  ' + needed.size + ' files reachable, ' + list.length + ' listed');

  checkServed();
  checkBundledTools();

  console.log(failures ? '\n' + failures + ' FAILURE(S)\n' : '\npackage checks passed\n');
  process.exit(failures ? 1 : 0);
}

/*
 * The window is loaded over the local server, and that server hands out an explicit list of
 * files and 404s for the rest. A page that asks for a file that is not on the list loses it
 * without a sound in the packaged app, where nobody is watching a console: the window
 * starts, and whatever that file did is simply not there. So the page's own references are
 * held against the list.
 */
function checkServed(){
  console.log('\nwhat the local server hands out');
  const text = fs.readFileSync(path.join(ROOT, 'electron', 'server.js'), 'utf8');
  const m = /const SERVE = new Set\(\[([^\]]*)\]\)/.exec(text);
  const served = new Set(m ? (m[1].match(/'([^']+)'/g) || []).map((s) => s.slice(1, -1)) : []);
  ok('the server has a list of the files it serves', served.size > 0);

  const refs = matches(path.join(ROOT, 'app.html'), HTML_REF)
    .filter((s) => !/^(?:[a-z]+:|\/\/|#)/i.test(s));
  const unserved = refs.filter((r) => !served.has(r));
  ok('it serves every file the page asks for', unserved.length === 0,
     unserved.join(', ') + '  (add to SERVE in electron/server.js)');
  const gone = Array.from(served).filter((f) => !fs.existsSync(path.join(ROOT, f)));
  ok('and nothing on the list is missing', gone.length === 0, gone.join(', '));
  ok('and every file on the list is in the package',
     Array.from(served).every((f) => (pkg.build.files || []).some((p) => toRegExp(p).test(f))));
}

/*
 * The programs that travel with the app - yt-dlp, its JavaScript engine and ffmpeg.
 *
 * They are not required by any file, so the walk above cannot see them, and an installer
 * built without them looks exactly like one built with them until somebody tries to
 * download a video. So this reads the same declarations a build does and asks whether
 * each program that build/tools.json names would actually be copied into the package,
 * and whether everything that has to ship beside it - the licences - does too.
 *
 * Whether the files are *there* is not asked: they are fetched at build time, and a
 * checkout that has never run `npm run tools` has none. The release workflow checks the
 * built app for them instead.
 */
function checkBundledTools(){
  console.log('\nthe programs that travel with the app');
  const { readSpec, problemsWith } = require('../build/fetch-tools');
  let spec;
  try { spec = readSpec(); } catch (e) { ok('build/tools.json can be read', false, e.message); return; }
  const bad = problemsWith(spec);
  ok('build/tools.json is usable', bad.length === 0, bad.join('; '));
  if (bad.length) return;

  const produced = [];
  Object.keys(spec.tools).forEach((name) => {
    const t = spec.tools[name];
    (t.extract ? Object.keys(t.extract) : [t.file]).forEach((f) => produced.push(f));
  });

  const extra = Array.isArray(pkg.build && pkg.build.extraResources) ? pkg.build.extraResources : [];
  ok('package.json declares extraResources', extra.length > 0);

  /* what each entry would copy out of build/tools, by file name */
  const fromTools = extra.filter((e) => e && String(e.from).replace(/\\/g, '/').replace(/\/$/, '') === 'build/tools');
  const goesTo = fromTools.map((e) => String(e.to).replace(/\\/g, '/'));
  ok('the tools are copied into resources/tools, where the app looks', fromTools.length === 1 && goesTo[0] === 'tools', goesTo.join(', '));
  const filter = fromTools.length ? [].concat(fromTools[0].filter || []).map(toRegExp) : [];
  const dropped = produced.filter((f) => !filter.some((g) => g.test(f)));
  ok('every program and licence that is fetched is in that copy', dropped.length === 0, dropped.join(', ') + '  (add to the filter)');
  const stray = fromTools.length ? [].concat(fromTools[0].filter || []).filter((p) => !/[*?]/.test(p) && produced.indexOf(p) < 0) : [];
  ok('and the copy names nothing that is not fetched', stray.length === 0, stray.join(', '));

  const single = (from, to) => extra.some((e) => e && String(e.from).replace(/\\/g, '/') === from && String(e.to).replace(/\\/g, '/') === to);
  ok('tools.json is copied beside them, so a packaged app knows which engine to use', single('build/tools.json', 'tools/tools.json'));
  ok('and so is THIRD-PARTY-NOTICES.md', single('THIRD-PARTY-NOTICES.md', 'tools/THIRD-PARTY-NOTICES.md'));

  /* ffmpeg and yt-dlp are GPL, which obliges whoever hands them on to hand the licence on too */
  ok('the GPL licence text for ffmpeg is among what is fetched and shipped', produced.indexOf('FFMPEG-LICENSE.txt') >= 0);
  let notices = '';
  try { notices = fs.readFileSync(path.join(ROOT, 'THIRD-PARTY-NOTICES.md'), 'utf8'); } catch (e) {}
  ok('THIRD-PARTY-NOTICES.md exists', notices.length > 0);
  const unnamed = Object.keys(spec.tools).concat(['GPL']).filter((k) => {
    const word = k === 'quickjs' ? 'QuickJS' : k === 'ffmpeg' ? 'FFmpeg' : k;
    return notices.toLowerCase().indexOf(word.toLowerCase()) < 0;
  });
  ok('it names every program that ships, and the GPL', unnamed.length === 0, unnamed.join(', '));
  ok('and where the source of the GPL ones is', /ffmpeg\.org\/releases\//.test(notices) && /github\.com\/yt-dlp\/yt-dlp/.test(notices));

  /* the build runs the fetch first, and a clean checkout can run it by name */
  const scripts = pkg.scripts || {};
  ok('npm run dist fetches the tools before it builds', /fetch-tools\.js\s*&&\s*electron-builder/.test(scripts.dist || ''), scripts.dist);
  ok('npm run tools fetches them by hand', /fetch-tools\.js/.test(scripts.tools || ''), scripts.tools);
  ok('and the tools it fetches are tested offline by npm test', /fetchtoolstest\.js/.test(scripts.test || ''));

  /* they are large and not ours: never committed */
  let ignored = '';
  try { ignored = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8'); } catch (e) {}
  ok('build/tools is git-ignored', /^build\/tools\/?\s*$/m.test(ignored));

  /* and the release does the same, then looks inside what it built */
  let flow = '';
  try { flow = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'release.yml'), 'utf8'); } catch (e) {}
  const at = (s) => flow.indexOf(s);
  ok('the release workflow fetches the tools before it builds', at('fetch-tools.js') > 0 && at('fetch-tools.js') < at('electron-builder --publish never'));
  ok('and checks the built app for every one of them', produced.filter((f) => !/\.txt$/.test(f)).every((f) => flow.indexOf(f) > 0) && at('resources/tools') > 0);
}

main();
