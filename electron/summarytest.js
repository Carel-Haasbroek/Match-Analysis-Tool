'use strict';
/*
 * Each coach's own summary, kept separate rather than folded into one.
 *
 *   node electron/summarytest.js
 *
 * The storage side of this was already there - summary.<author>.md sits right next to
 * notes.<author>.json in the layout comment at the top of folderstore.js, and always
 * has. What was missing was a way to read every coach's copy at once instead of just
 * the one "mine, or whoever's newest" pick; this proves that read, and that the old
 * singular one still behaves exactly as it did before.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const { FolderStore } = require('./folderstore');

let failures = 0;
function ok(name, cond, detail){
  if (cond) console.log('  ok   ' + name);
  else { failures++; console.log('  FAIL ' + name + (detail ? '  -> ' + detail : '')); }
}

const KEY = 'vnotes:match.mp4_500';
const SUMMARY = 'vnotes:summary:' + KEY;
const SUMMARIES = 'vnotes:summaries:' + KEY;

function main(){
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vn-summarytest-'));

  const joe = new FolderStore(root, 'joe-7f3a');

  /* seed a session so it exists on disk before anyone else opens the same folder -
     a store's path cache is read once, at construction, so a second coach must be
     built after the folder is real or they land in one of their own */
  joe.set('vnotes:index', JSON.stringify([{ key: KEY, customName: 'Match', lastOpened: 1 }]));
  joe.set(KEY, JSON.stringify([]));

  console.log('one coach writes a summary');
  joe.set(SUMMARY, JSON.stringify({ text: 'Joe’s thoughts', updated: 100, author: 'Joe' }));

  const joeMine = JSON.parse(joe.get(SUMMARY));
  ok('the singular key gives Joe his own text back', joeMine.text === 'Joe’s thoughts', joeMine.text);
  ok('and carries his author name', joeMine.author === 'Joe', joeMine.author);

  const joeList = JSON.parse(joe.get(SUMMARIES));
  ok('the plural key lists exactly one summary so far', joeList.length === 1, joeList.length);
  ok('marked as his own', joeList[0].mine === true, JSON.stringify(joeList[0]));
  ok('with his author name', joeList[0].author === 'Joe', joeList[0].author);

  console.log('\na second coach writes their own, alongside it');
  const marius = new FolderStore(root, 'marius-2b91');
  marius.set(SUMMARY, JSON.stringify({ text: 'Marius’ notes', updated: 200, author: 'Marius' }));

  ok('Joe still wrote no file but his own', fs.existsSync(path.join(root, 'Match', 'summary.joe-7f3a.md')));
  ok('nor did Marius', fs.existsSync(path.join(root, 'Match', 'summary.marius-2b91.md')));

  const joeSees = JSON.parse(joe.get(SUMMARIES)).sort((a, b) => a.author.localeCompare(b.author));
  ok('Joe now sees both summaries', joeSees.length === 2, JSON.stringify(joeSees));
  const joeSelf = joeSees.filter((s) => s.author === 'Joe')[0];
  const joeOther = joeSees.filter((s) => s.author === 'Marius')[0];
  ok('his own is still flagged mine', joeSelf && joeSelf.mine === true, JSON.stringify(joeSelf));
  ok('Marius’ is not', joeOther && joeOther.mine === false, JSON.stringify(joeOther));
  ok('and reads Marius’ actual words', joeOther && joeOther.text === 'Marius’ notes', JSON.stringify(joeOther));

  const mariusSees = JSON.parse(marius.get(SUMMARIES));
  const mariusSelf = mariusSees.filter((s) => s.author === 'Marius')[0];
  ok('Marius sees his own flagged mine too', mariusSelf && mariusSelf.mine === true, JSON.stringify(mariusSelf));

  console.log('\nthe old singular key still picks "mine" over anyone newer');
  const joeSingular = JSON.parse(joe.get(SUMMARY));
  ok('Joe reading the singular key still gets his own, not Marius’ newer one',
     joeSingular.text === 'Joe’s thoughts', joeSingular.text);

  console.log('\na third coach who has written nothing yet');
  const anass = new FolderStore(root, 'anass-9f01');
  const anassSingular = JSON.parse(anass.get(SUMMARY));
  ok('sees whoever wrote most recently on the shared key', anassSingular.text === 'Marius’ notes', anassSingular.text);
  const anassList = JSON.parse(anass.get(SUMMARIES));
  ok('and both summaries on the plural one, mine on neither',
     anassList.length === 2 && anassList.every((s) => s.mine === false), JSON.stringify(anassList));

  console.log('\na legacy summary from before authorship existed');
  fs.writeFileSync(path.join(root, 'Match', 'summary.md'), 'from before coaches had names');
  const withLegacy = JSON.parse(anass.get(SUMMARIES));
  ok('is included too, alongside the two named ones', withLegacy.length === 3, JSON.stringify(withLegacy));
  ok('with no author name of its own', withLegacy.filter((s) => s.text.indexOf('before coaches') >= 0)[0].author === '',
     JSON.stringify(withLegacy));

  console.log('\none session split across two folders, the way a rename-mid-sync can leave it');
  const nested = path.join(root, 'Match (dup)');
  fs.mkdirSync(nested, { recursive: true });
  /* the legacy marker _keyInFolder() reads to recognise this as the same session */
  fs.writeFileSync(path.join(nested, 'session.json'), JSON.stringify({ key: KEY }));
  fs.writeFileSync(path.join(nested, 'summary.anass-9f01.md'), 'anass, in the other folder');
  fs.writeFileSync(path.join(nested, 'summary.anass-9f01.meta.json'),
    JSON.stringify({ updated: 300, author: 'Anass' }));
  const spanning = new FolderStore(root, 'anass-9f01');
  const spanningList = JSON.parse(spanning.get(SUMMARIES));
  ok('a summary that only exists in the second folder is still found',
     spanningList.some((s) => s.author === 'Anass'), JSON.stringify(spanningList));
  ok('none of the four are duplicated across the two folders', spanningList.length === 4, spanningList.length);

  fs.rmSync(root, { recursive: true, force: true });

  console.log(failures ? '\n' + failures + ' FAILURE(S)\n' : '\nsummary checks passed\n');
  process.exit(failures ? 1 : 0);
}

main();
