'use strict';
/*
 * Sorts the build output into one folder per artifact, so the installer and the
 * portable exe are never mistaken for one another:
 *
 *   dist/
 *     installer/   Video Notes Setup <version>.exe, its blockmap, latest.yml
 *     portable/    VideoNotes-<version>-portable.exe
 *     win-unpacked/, builder-debug.yml     build intermediates, left where they are
 *
 * Run by `npm run dist` after electron-builder finishes. Doing it afterwards rather
 * than through a builder hook means latest.yml already exists by the time we look.
 *
 * Deliberately conservative: it moves only files it recognises by name, never
 * touches a directory, and leaves anything it does not recognise alone. A portable
 * build keeps its notes in a `Notes` folder beside the exe, so an unknown folder
 * here may well be someone's work.
 */

const fs = require('fs');
const path = require('path');

const DIST = path.join(__dirname, '..', 'dist');

/* file name -> the folder it belongs in */
const RULES = [
  { dir: 'installer', test: (n) => /setup.*\.exe$/i.test(n) },
  { dir: 'installer', test: (n) => /setup.*\.exe\.blockmap$/i.test(n) },
  { dir: 'installer', test: (n) => /^latest.*\.yml$/i.test(n) },
  { dir: 'portable',  test: (n) => /portable\.exe$/i.test(n) }
];

function main(){
  if (!fs.existsSync(DIST)){
    console.log('no dist folder - nothing to sort');
    return;
  }

  const moved = [];
  for (const entry of fs.readdirSync(DIST, { withFileTypes: true })){
    if (!entry.isFile()) continue;              /* never touch a folder */
    const rule = RULES.find((r) => r.test(entry.name));
    if (!rule) continue;

    const target = path.join(DIST, rule.dir);
    fs.mkdirSync(target, { recursive: true });
    const to = path.join(target, entry.name);
    /* rename cannot cross a device here, but an existing file would stop it */
    if (fs.existsSync(to)) fs.rmSync(to);
    fs.renameSync(path.join(DIST, entry.name), to);
    moved.push(rule.dir + '/' + entry.name);
  }

  reportTools();

  if (!moved.length){
    console.log('dist: nothing to sort (already sorted?)');
    return;
  }
  console.log('dist:');
  for (const m of moved) console.log('  ' + m);
  console.log('\nTo share these, tag a version - the release workflow builds and');
  console.log('publishes them. See "Releasing" in README.md.');
}

/* An app built without the video tools looks identical until somebody tries to download
   or cut a clip, so say plainly what this build carries. The release workflow fails on
   the same thing; here it is only said, since a build without them can be on purpose. */
function reportTools(){
  const dir = path.join(DIST, 'win-unpacked', 'resources', 'tools');
  if (!fs.existsSync(path.join(DIST, 'win-unpacked'))) return;
  /* a leftover from an earlier build would also be there, so it counts only if it is the
     same file as the one this build was given in build/tools */
  const given = path.join(__dirname, 'tools');
  const size = (p) => { try { return fs.statSync(p).size; } catch (e) { return -1; } };
  const missing = ['yt-dlp.exe', 'qjs.exe', 'ffmpeg.exe'].filter((f) =>
    size(path.join(dir, f)) < 0 || size(path.join(dir, f)) !== size(path.join(given, f)));
  if (!missing.length){ console.log('video tools: bundled (yt-dlp, QuickJS, ffmpeg)'); return; }
  console.log('');
  console.log('!! This build has NO ' + missing.join(', ') + ': downloading and cutting clips will');
  console.log('!! say the tools are not installed. Run `npm run tools`, then build again.');
  console.log('');
}

main();
