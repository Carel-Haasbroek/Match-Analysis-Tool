'use strict';
/*
 * The shared record set: small lists with ids (a session's clips, later a match's
 * videos and cuts), kept one file per coach and merged on read.
 *
 *   node electron/recordstest.js
 *
 * Headless, like synctest.js: two FolderStore instances with different authors over one
 * folder are what two laptops pointed at the same Drive folder look like to this code.
 * What is being proved is the rule everything else leans on - nobody's file is ever
 * written by anybody else, an edit beats the thing it edits, a deletion hides a record
 * without destroying it, and merely opening and saving never claims anyone's work.
 */

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { FolderStore, mergeRecords } = require('./folderstore');

let failures = 0;
function ok(name, cond, detail){
  if (cond) console.log('  ok   ' + name);
  else { failures++; console.log('  FAIL ' + name + (detail ? '  -> ' + detail : '')); }
}
function eq(name, a, b){ ok(name, a === b, JSON.stringify(a) + ' != ' + JSON.stringify(b)); }

const KEY = 'vnotes:stream.mp4_900';
const CLIPS = 'vnotes:clips:' + KEY;
const SESSION = 'Stream day';

const clipsOf = (store) => {
  const raw = store.get(CLIPS);
  return raw ? JSON.parse(raw).clips : null;
};
const names = (list) => (list || []).map((c) => c.name).join('|');
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
/* the files in the session folder; its drawings/ directory is not one of them */
const filesIn = (root) => {
  try {
    return fs.readdirSync(path.join(root, SESSION), { withFileTypes: true })
      .filter((e) => e.isFile()).map((e) => e.name).sort();
  } catch (e) { return []; }
};
const fileOf = (root, name) => path.join(root, SESSION, name);

function pureMerge(){
  console.log('\nthe merge rule on its own');
  const sort = (a, b) => a.start - b.start;

  let out = mergeRecords([[{ id: 'a', name: 'old', start: 1, updated: 10, by: 'x' }],
                          [{ id: 'a', name: 'new', start: 1, updated: 20, by: 'y' }]], [], sort);
  eq('the newer edit of one id wins', out[0].name, 'new');

  out = mergeRecords([[{ id: 'a', name: 'p', start: 1, updated: 10, by: 'joe-1' }],
                      [{ id: 'a', name: 'q', start: 1, updated: 10, by: 'joe-2' }]], [], sort);
  eq('an exact tie goes the same way whichever file is read first',
     out[0].name, mergeRecords([[{ id: 'a', name: 'q', start: 1, updated: 10, by: 'joe-2' }],
                                [{ id: 'a', name: 'p', start: 1, updated: 10, by: 'joe-1' }]], [], sort)[0].name);

  out = mergeRecords([[{ id: 'a', start: 1, updated: 10 }, { id: 'b', start: 2, updated: 10 }]],
                     [[{ id: 'a', at: 15 }]], sort);
  eq('a deletion after the last edit hides the record', names(out.map((c) => ({ name: c.id }))), 'b');

  out = mergeRecords([[{ id: 'a', start: 1, updated: 30 }]], [[{ id: 'a', at: 15 }]], sort);
  eq('an edit after the deletion brings it back', out.length, 1);

  out = mergeRecords([[{ id: 'b', start: 9, updated: 1 }, { id: 'a', start: 2, updated: 1 }]], [], sort);
  eq('and the family decides the order', out.map((c) => c.id).join(''), 'ab');

  out = mergeRecords([null, [null, { nope: 1 }, { id: 'ok', start: 1, updated: 1 }]], [undefined], sort);
  eq('junk in a file is skipped, not fatal', out.length, 1);
}

function main(){
  pureMerge();

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vn-recordstest-'));
  const joe = new FolderStore(root, 'joe-7f3a');
  joe.set('vnotes:index', JSON.stringify([
    { key: KEY, kind: 'file', label: 'stream.mp4', customName: SESSION }
  ]));

  console.log('\none coach');
  joe.set(KEY, JSON.stringify([
    { id: 'n1', time: 5, text: 'first note', author: 'Joe',
      comments: [{ id: 'c1', author: 'Joe', text: 'first note', at: 1 }] }
  ]));
  joe.set('vnotes:summary:' + KEY, JSON.stringify({ text: 'a summary Joe wrote', updated: 5, author: 'Joe' }));

  const before = {};
  filesIn(root).forEach((f) => { before[f] = sha(fileOf(root, f)); });

  eq('a session that has no clips reads as nothing at all', joe.get(CLIPS), null);

  joe.set(CLIPS, JSON.stringify({ clips: [
    { id: 'k1', name: 'Amy', start: 120, end: 150 },
    { id: 'k2', name: 'Ben', start: 30, end: 60 }
  ] }));
  ok('clips go in a file of the coach\'s own', filesIn(root).indexOf('clips.joe-7f3a.json') >= 0, filesIn(root).join(', '));
  eq('and come back in start order', names(clipsOf(joe)), 'Ben|Amy');
  ok('every record is stamped with who and when',
     clipsOf(joe).every((c) => c.by === 'joe-7f3a' && c.updated > 0), JSON.stringify(clipsOf(joe)));

  /* nothing that was there before has been touched */
  let untouched = true;
  for (const f of Object.keys(before)) if (sha(fileOf(root, f)) !== before[f]) untouched = false;
  ok('writing clips leaves the notes and the summary byte for byte as they were', untouched);

  /* saving the same thing again is a no-op on disk */
  const clipFile = fileOf(root, 'clips.joe-7f3a.json');
  const hash = sha(clipFile);
  joe.set(CLIPS, JSON.stringify({ clips: clipsOf(joe) }));
  eq('saving what is already there does not rewrite the file', sha(clipFile), hash);

  /* an empty save on a brand-new session creates nothing */
  const fresh = 'vnotes:clips:vnotes:other.mp4_1';
  joe.set(fresh, JSON.stringify({ clips: [] }));
  ok('an empty save does not conjure a folder', !fs.existsSync(path.join(root, 'other.mp4_1')) &&
     filesIn(root).length === Object.keys(before).length + 1, filesIn(root).join(', '));

  /* bad input is refused, not stored */
  eq('a non-object is refused', joe.set(CLIPS, JSON.stringify([1, 2])), false);
  eq('unparseable text is refused', joe.set(CLIPS, '{nope'), false);
  eq('and neither changed anything', sha(clipFile), hash);

  console.log('\ntwo coaches, one vault');
  const amy = new FolderStore(root, 'amy-2b91');
  eq('the second coach sees the first coach\'s clips with nothing imported',
     names(clipsOf(amy)), 'Ben|Amy');

  /* she renames one and adds one of her own, and sends only those two */
  const renamed = clipsOf(amy).filter((c) => c.id === 'k2')[0];
  renamed.name = 'Benjamin';
  amy.set(CLIPS, JSON.stringify({ clips: [renamed, { id: 'k3', name: 'Cat', start: 200, end: 230 }] }));

  ok('she gets a file of her own', filesIn(root).indexOf('clips.amy-2b91.json') >= 0);
  eq('and the first coach\'s file is exactly as it was', sha(clipFile), hash);
  const amyFile = JSON.parse(fs.readFileSync(fileOf(root, 'clips.amy-2b91.json'), 'utf8'));
  eq('her file holds only what she changed or made',
     amyFile.records.clips.map((c) => c.id).sort().join(','), 'k2,k3');

  eq('the first coach sees her rename and her new clip',
     names(clipsOf(joe)), 'Benjamin|Amy|Cat');
  eq('and the clip she did not touch is still the first coach\'s',
     clipsOf(joe).filter((c) => c.id === 'k1')[0].by, 'joe-7f3a');

  console.log('\ndeleting');
  /* Joe deletes Amy's new clip and his own first one, by saying which */
  joe.set(CLIPS, JSON.stringify({ removed: { clips: ['k3', 'k1'] } }));
  eq('a deletion reaches the other coach', names(clipsOf(amy)), 'Benjamin');
  const amyAfter = JSON.parse(fs.readFileSync(fileOf(root, 'clips.amy-2b91.json'), 'utf8'));
  ok('but her record of it is still on her disk, only hidden',
     amyAfter.records.clips.some((c) => c.id === 'k3'));
  ok('and so is his own', JSON.parse(fs.readFileSync(clipFile, 'utf8')).records.clips.some((c) => c.id === 'k1'));

  /* the same id edited later comes back */
  amy.set(CLIPS, JSON.stringify({ clips: [{ id: 'k3', name: 'Cat (again)', start: 200, end: 230 }] }));
  eq('an edit after the deletion restores it for everybody',
     names(clipsOf(joe)), 'Benjamin|Cat (again)');

  console.log('\na window that has been open a while');
  /* Joe's window reads the list now, and keeps it */
  const stale = clipsOf(joe);
  eq('he is looking at the list as it is', names(stale), 'Benjamin|Cat (again)');

  /* meanwhile Amy adds one and deletes another */
  amy.set(CLIPS, JSON.stringify({
    clips: [{ id: 'k4', name: 'Dan', start: 300, end: 330 }],
    removed: { clips: ['k3'] }
  }));
  eq('she has made her changes', names(clipsOf(amy)), 'Benjamin|Dan');

  /* then Joe renames something in his stale window, and sends only that */
  const oneEdit = stale.filter((c) => c.id === 'k2')[0];
  oneEdit.name = 'Ben J';
  joe.set(CLIPS, JSON.stringify({ clips: [oneEdit] }));
  eq('his rename lands', clipsOf(joe).filter((c) => c.id === 'k2')[0].name, 'Ben J');
  ok('the clip she added meanwhile is still there', clipsOf(joe).some((c) => c.id === 'k4'), names(clipsOf(joe)));
  ok('and the one she deleted has not come back', !clipsOf(joe).some((c) => c.id === 'k3'), names(clipsOf(joe)));

  /* removing something that is already gone changes nothing on disk */
  const joeFileHash = sha(clipFile);
  joe.set(CLIPS, JSON.stringify({ removed: { clips: ['k3', 'nope'] } }));
  eq('removing what is not there does not touch the file', sha(clipFile), joeFileHash);

  /* an id both removed and sent comes out as sent */
  joe.set(CLIPS, JSON.stringify({ clips: [{ id: 'k5', name: 'Eve', start: 1, end: 2 }], removed: { clips: ['k5'] } }));
  ok('sending and removing one id in one save leaves it there', clipsOf(joe).some((c) => c.id === 'k5'));
  joe.set(CLIPS, JSON.stringify({ removed: { clips: ['k5'] } }));
  ok('and removing it afterwards takes it away', !clipsOf(joe).some((c) => c.id === 'k5'));

  console.log('\nthe folder and the key');
  ok('keys() lists the clips so a backup can find them',
     joe.keys().indexOf(CLIPS) >= 0, joe.keys().join(', '));

  /* a session folder holding only clips is still a session, not a plain folder */
  const onlyClips = 'vnotes:lonely.mp4_5';
  const solo = new FolderStore(root, 'amy-2b91');
  solo.set('vnotes:index', JSON.stringify([{ key: onlyClips, kind: 'file', label: 'lonely.mp4', customName: 'Lonely' }]));
  solo.set('vnotes:clips:' + onlyClips, JSON.stringify({ clips: [{ id: 'z', name: 'Z', start: 1, end: 2 }] }));
  const reader = new FolderStore(root, 'joe-7f3a');
  ok('a folder with only a clips file is not listed as a plain folder',
     reader.folders().indexOf('Lonely') < 0, reader.folders().join(', '));
  ok('and another install finds its clips through a fresh scan',
     reader.get('vnotes:clips:' + onlyClips) !== null);
  eq('removeFolder will not take it either', reader.removeFolder('Lonely'), false);

  console.log('\ndeleting a session');
  /* both coaches have notes and clips on KEY. Joe deletes the session from his side. */
  amy.set(KEY, JSON.stringify([
    { id: 'n1', time: 5, text: 'first note', author: 'Joe',
      comments: [{ id: 'c1', author: 'Joe', text: 'first note', at: 1 },
                 { id: 'c9', author: 'Amy', text: 'agreed', at: 2 }] }
  ]));
  joe.delete(KEY);
  ok('his clips file is gone', !fs.existsSync(clipFile));
  ok('hers is not', fs.existsSync(fileOf(root, 'clips.amy-2b91.json')));
  ok('and neither is the folder', fs.existsSync(path.join(root, SESSION)));
  ok('her clips still read', clipsOf(amy) !== null && clipsOf(amy).length >= 1, JSON.stringify(clipsOf(amy)));

  /* she is the last one: once her notes go, her clips are the only thing left, which is
     still somebody's work, so nothing is swept away behind her */
  const lastRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vn-recordstest-last-'));
  const a = new FolderStore(lastRoot, 'a-1'), b = new FolderStore(lastRoot, 'b-2');
  a.set('vnotes:index', JSON.stringify([{ key: KEY, kind: 'file', label: 's.mp4', customName: SESSION }]));
  a.set(KEY, JSON.stringify([{ id: 'x', time: 1, text: 'x', comments: [] }]));
  b.set(CLIPS, JSON.stringify({ clips: [{ id: 'q', name: 'Q', start: 1, end: 2 }] }));
  a.delete(KEY);
  ok('another coach\'s clips keep the folder alive after the notes are deleted',
     fs.existsSync(path.join(lastRoot, SESSION, 'clips.b-2.json')),
     fs.existsSync(path.join(lastRoot, SESSION)) ? fs.readdirSync(path.join(lastRoot, SESSION)).join(', ') : 'folder removed');

  /* every note and summary written at the start still reads exactly as written */
  const notes = JSON.parse(amy.get(KEY));
  eq('the notes are all still there', notes.length, 1);
  eq('with every comment', notes[0].comments.length, 2);

  console.log(failures ? '\n' + failures + ' failed' : '\nall passed');
  process.exit(failures ? 1 : 0);
}

main();
