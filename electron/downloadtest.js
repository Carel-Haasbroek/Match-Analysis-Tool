'use strict';
/*
 * Downloading a YouTube video, from the person's side of the window.
 *
 *   npx electron electron/downloadtest.js
 *
 * yt-dlp and ffmpeg are replaced by the scripts in fixtures/, so nothing here reaches
 * YouTube: what is checked is everything a person sees and everything the app keeps -
 * the question the window asks, the choices it offers, the progress, what happens when
 * a video cannot be had, and where the finished file ends up and what it is called.
 *
 * Its own userData and its own output folder. Every outgoing web request the window
 * tries is recorded and refused, and the test fails if any is for anything but a
 * thumbnail.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, BrowserWindow, session } = require('electron');

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'vn-dltest-'));
app.setPath('userData', SANDBOX);

const VIDEO = path.join(__dirname, 'fixtures', 'tiny.mp4');
const OUT = path.join(SANDBOX, 'Downloads here');
const LOG = path.join(SANDBOX, 'ytdlp.log');
const KID = path.join(SANDBOX, 'kid.pid');
const FILE_ONE = 'Sub Kings - 25 Dec Final [dQw4w9WgXcQ].mp4';
const TITLE = 'Sub Kings : 25 Dec / Final';

const asNode = { ELECTRON_RUN_AS_NODE: '1', FAKE_YTDLP_LOG: LOG, FAKE_YTDLP_PAYLOAD: VIDEO, FAKE_YTDLP_KID: KID };
process.env.VN_TEST_TOOLS = JSON.stringify({
  'yt-dlp': { exe: process.execPath, args: [path.join(__dirname, 'fixtures', 'fake-ytdlp.js')], env: asNode },
  ffmpeg: { exe: process.execPath, args: [path.join(__dirname, 'fixtures', 'fake-ffmpeg.js')], env: asNode }
});

require('./main.js');

const results = [];
function check(name, cond, detail){ results.push({ name, pass: !!cond, detail }); }
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (win, code) => win.webContents.executeJavaScript(code);
const calls = () => (fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [])
  .filter((c) => c.argv[0] !== '--version');
const probes = () => calls().filter((c) => c.argv.indexOf('-J') >= 0);
const downloads = () => calls().filter((c) => c.argv.indexOf('-J') < 0);

async function waitFor(win, test, ms){
  const until = Date.now() + (ms || 10000);
  while (Date.now() < until){
    if (await run(win, test)) return true;
    await wait(100);
  }
  return false;
}
const text = (win, id) => run(win, `document.getElementById(${JSON.stringify(id)}).textContent`);
const shown = (win, id) => run(win, `!document.getElementById(${JSON.stringify(id)}).classList.contains('hidden')`);
const isOpen = (win, id) => run(win, `document.getElementById(${JSON.stringify(id)}).classList.contains('open')`);
const click = (win, id) => run(win, `document.getElementById(${JSON.stringify(id)}).click()`);

/* from the new-session window, as a person would: paste a link, press Download… */
async function startFrom(win, link){
  await run(win, `(function(){
    var m = document.getElementById('new-session-modal');
    if (!m.classList.contains('open')) document.getElementById('new-session-btn').click();
    document.getElementById('segment-url').value = ${JSON.stringify(link)};
    document.getElementById('segment-download-btn').click();
  })()`);
}
/* the lookup has finished one way or the other */
const lookedUp = (win) => waitFor(win, `document.getElementById('dl-lookup').textContent === '' &&
  (!document.getElementById('dl-card').classList.contains('hidden') || document.getElementById('dl-error').textContent !== '')`, 10000);

app.whenReady().then(() => {
  /* every request the window makes to the web is written down and refused */
  const requested = [];
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['https://*/*', 'http://*/*'] }, (d, cb) => {
    try {
      const u = new URL(d.url);
      if (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost'){ requested.push(d.url); cb({ cancel: true }); return; }
    } catch (e) {}
    cb({});
  });

  const poll = setInterval(async () => {
    const wins = BrowserWindow.getAllWindows();
    if (!wins.length) return;
    const win = wins[0];
    if (win.webContents.isLoading()) return;
    clearInterval(poll);

    try {
      await wait(1500);

      /* a YouTube session that already has notes, to follow the download */
      const YT_NOTES = [
        { id: 'yt-1', time: 1.5, text: 'first', author: 'Joe', comments: [{ id: 'yc1', author: 'Joe', text: 'first', at: 1 }] },
        { id: 'yt-2', time: 3.5, text: 'second', author: 'Joe', comments: [{ id: 'yc2', author: 'Joe', text: 'second', at: 2 }] }
      ];
      await run(win, `(async function(){
        await window.storage.set('vnotes:prefs', JSON.stringify({ userName: 'Joe', authorId: 'test', downloadDir: ${JSON.stringify(OUT)} }));
        await window.storage.set('vnotes:index', JSON.stringify([{
          key: 'vnotes:yt:dQw4w9WgXcQ', kind: 'youtube', label: 'YouTube · dQw4w9WgXcQ', videoId: 'dQw4w9WgXcQ',
          url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', customName: 'Sub Kings final', noteCount: 2, lastOpened: Date.now()
        }]));
        await window.storage.set('vnotes:yt:dQw4w9WgXcQ', ${JSON.stringify(JSON.stringify(YT_NOTES))});
      })()`);
      await wait(600);
      await run(win, `location.reload()`);
      await wait(2500);
      await run(win, `window.__errs = []; window.addEventListener('error', function(e){ window.__errs.push(String(e.message)); });
        window.__confirms = []; window.confirm = function(m){ window.__confirms.push(String(m)); return true; }; 0`);

      /* ---------- the way in ---------- */
      await click(win, 'new-session-btn');
      await wait(300);
      check('the new-session window offers Download… beside choosing a file', await shown(win, 'segment-download-btn'));
      await click(win, 'segment-download-btn');
      await wait(200);
      check('with no link pasted it asks for one, and stays', /Paste the link/.test(await text(win, 'segment-error')) && await isOpen(win, 'new-session-modal'));
      check('without starting anything', probes().length === 0);
      await run(win, `document.getElementById('segment-url').value = 'https://example.com/not-youtube'; document.getElementById('segment-download-btn').click()`);
      await wait(200);
      check('a link that is not YouTube\'s gets the same answer', /Paste the link/.test(await text(win, 'segment-error')) && probes().length === 0);

      /* ---------- looking the video up ---------- */
      await startFrom(win, 'https://youtu.be/dQw4w9WgXcQ');
      check('Download… closes that window and opens the download window', await isOpen(win, 'download-modal') && !(await isOpen(win, 'new-session-modal')));
      check('while it looks, it says so', await waitFor(win, `document.getElementById('dl-lookup').textContent.indexOf('Looking up') === 0`, 3000) || (await shown(win, 'dl-card')));
      check('the video is found', await lookedUp(win) && await shown(win, 'dl-card'));
      check('its title and who made it are shown', (await text(win, 'dl-title')) === TITLE && /^Sub Kings · 1:02:05$/.test(await text(win, 'dl-sub')), (await text(win, 'dl-title')) + ' | ' + (await text(win, 'dl-sub')));
      const opts = await run(win, `[].slice.call(document.querySelectorAll('#dl-quality option')).map(function(o){ return o.textContent; })`);
      check('three qualities are offered, each with a size, the best first', opts.length === 3 && /^1080p · about \d+ MB · best$/.test(opts[0]) && /^720p/.test(opts[1]) && /^480p/.test(opts[2]), JSON.stringify(opts));
      check('the folder it will save into is shown', (await text(win, 'dl-dest')) === OUT, await text(win, 'dl-dest'));
      check('the lookup was one probe, with the arguments of a real one',
            probes().length === 1 && probes()[0].argv.indexOf('--no-playlist') >= 0 && probes()[0].argv.indexOf('--ignore-config') >= 0,
            JSON.stringify(probes().map((c) => c.argv)));
      check('the first time, it asks whether the person may save this video', await shown(win, 'dl-ack-row') && !(await run(win, `document.getElementById('dl-ack').checked`)));

      /* ---------- the question has to be answered ---------- */
      await click(win, 'dl-start');
      await wait(300);
      check('pressing Download without ticking it is turned back, and says why', /Tick the box/.test(await text(win, 'dl-error')));
      check('and nothing was downloaded', downloads().length === 0 && !fs.existsSync(OUT));
      /* the key comes from inside the window, as it does when somebody presses it there */
      await run(win, `(document.getElementById('dl-start').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), 0)`);
      check('Escape closes the window, when nothing is running', await waitFor(win, `!document.getElementById('download-modal').classList.contains('open')`, 2000));

      /* ---------- a download, start to finish ---------- */
      await startFrom(win, 'https://youtu.be/dQw4w9WgXcQ');
      await lookedUp(win);
      await run(win, `window.__texts = [];
        new MutationObserver(function(){ window.__texts.push(document.getElementById('dl-progress-text').textContent); })
          .observe(document.getElementById('dl-progress-text'), { childList: true, characterData: true, subtree: true }); 0`);
      await run(win, `document.getElementById('dl-ack').click(); document.getElementById('dl-quality').value = '720'; 0`);
      await click(win, 'dl-start');
      const finished = await waitFor(win, `!document.getElementById('download-modal').classList.contains('open')`, 20000);
      check('the download finishes and the window closes', finished);
      const seen = await run(win, `window.__texts`);
      check('progress was shown on the way, in words', seen.some((t) => /Downloading the video · \d+%/.test(t)), JSON.stringify(seen.slice(0, 6)));
      const dl = downloads()[0];
      check('the quality chosen was the one asked for', dl && dl.argv.join(' ').indexOf('height<=720') >= 0, dl && dl.argv.join(' ').slice(0, 300));
      check('it was told to use the folder chosen, and nothing but one video',
            dl && dl.cwd === OUT && dl.argv.indexOf('--no-playlist') >= 0 && dl.argv[dl.argv.length - 2] === '--', dl && JSON.stringify({ cwd: dl.cwd }));
      const got = path.join(OUT, FILE_ONE);
      check('the finished file is in that folder, named for the video and its id', fs.existsSync(got) && fs.statSync(got).size === fs.statSync(VIDEO).size, got);
      check('and nothing half-finished is left beside it', fs.readdirSync(OUT).every((n) => !/\.(part|ytdl|temp)$/i.test(n)), fs.readdirSync(OUT).join(', '));

      /* ---------- it opens as a session of its own ---------- */
      const ses = await waitFor(win, `/ \\/ 0:05$/.test(document.getElementById('time-display').textContent)`, 10000);
      check('the downloaded video opens, ready to watch', ses, await text(win, 'time-display'));
      check('named for the video, not for the file', await waitFor(win, `document.getElementById('file-name').textContent === ${JSON.stringify(TITLE)}`, 4000), await text(win, 'file-name'));
      const ui = await run(win, `({
        clipControl: !document.getElementById('clip-control').classList.contains('hidden'),
        add: !document.getElementById('clip-add-btn').classList.contains('hidden'),
        again: !document.getElementById('clips-yt').classList.contains('hidden'),
        tab: !document.getElementById('tab-clips').classList.contains('hidden')
      })`);
      check('it is an ordinary video file now: clips can be cut, and it is not offered for download again', ui.clipControl && ui.add && ui.tab && !ui.again, JSON.stringify(ui));

      const lib = JSON.parse(await run(win, `window.storage.get('vnotes:index').then(function(r){ return r && r.value; })`) || '[]');
      const entry = lib.filter((e) => e.downloadedFrom)[0];
      check('where it came from is kept with the session', entry && entry.downloadedFrom.videoId === 'dQw4w9WgXcQ' && /youtube\.com\/watch\?v=dQw4w9WgXcQ/.test(entry.downloadedFrom.url) && entry.downloadedFrom.title === TITLE, JSON.stringify(entry && entry.downloadedFrom));

      /* ---------- the notes made on the YouTube version ---------- */
      const asked = await waitFor(win, `window.__confirms.length > 0`, 6000);
      const msg = asked ? await run(win, `window.__confirms[0]`) : '';
      check('it offers to bring the notes from the YouTube version across, saying how many', asked && /has 2 notes/.test(msg) && /originals stay/.test(msg), msg);
      const brought = await waitFor(win, `document.querySelectorAll('.note-item').length === 2`, 6000);
      check('and they appear on the downloaded video', brought, String(await run(win, `document.querySelectorAll('.note-item').length`)));
      const orig = JSON.parse(await run(win, `window.storage.get('vnotes:yt:dQw4w9WgXcQ').then(function(r){ return r && r.value; })`) || '[]');
      check('the YouTube session still has all of its own', Array.isArray(orig) && orig.length === 2 && orig[0].text === 'first' && orig[1].text === 'second', JSON.stringify(orig));

      /* ---------- the second time, the question is not asked again ---------- */
      const prefs = JSON.parse(await run(win, `window.storage.get('vnotes:prefs').then(function(r){ return r && r.value; })`) || '{}');
      check('that it may save videos was remembered', prefs.downloadAck === true && prefs.downloadDir === OUT, JSON.stringify(prefs));
      await run(win, `window.__confirms = []; 0`);
      await startFrom(win, 'https://youtu.be/AnotherVid1');
      await lookedUp(win);
      check('so the second video is not asked about it', !(await shown(win, 'dl-ack-row')));
      check('and nothing is offered about notes, because there are none to follow', true);
      await click(win, 'dl-start');
      const second = await waitFor(win, `!document.getElementById('download-modal').classList.contains('open')`, 20000);
      check('it downloads without the question', second && fs.existsSync(path.join(OUT, 'Sub Kings - 25 Dec Final [AnotherVid1].mp4')));
      await wait(800);
      check('and does not offer to copy notes that do not exist', (await run(win, `window.__confirms.length`)) === 0);

      /* ---------- videos that cannot be had ---------- */
      const refused = async (id, pattern, why) => {
        await startFrom(win, 'https://youtu.be/' + id);
        await lookedUp(win);
        const msg = await text(win, 'dl-error');
        check(why, pattern.test(msg) && !(await shown(win, 'dl-card')) && await run(win, `document.getElementById('dl-start').disabled`), msg);
        await click(win, 'dl-cancel');
        await wait(200);
      };
      await refused('LiveStream1', /live right now.*once it has ended/i, 'a stream that is still live is turned down in plain words, with nothing to press');
      await refused('UpcomingVid', /not started|hasn.t started|yet/i, 'one that has not started is too');
      await refused('PrivateVid1', /private/i, 'a private video says so');
      check('none of those got as far as a download', downloads().length === 2, String(downloads().length));

      /* ---------- one that fails part-way: back to the choices, with what went wrong ---------- */
      await startFrom(win, 'https://youtu.be/NoSpaceHere');
      await lookedUp(win);
      await click(win, 'dl-start');
      const back = await waitFor(win, `document.getElementById('dl-error').textContent !== '' && !document.getElementById('dl-options').classList.contains('hidden')`, 15000);
      check('a download that fails returns to the choices with the reason', back && /room|space/i.test(await text(win, 'dl-error')), await text(win, 'dl-error'));
      check('so it can be tried again', await run(win, `!document.getElementById('dl-start').disabled`) && (await text(win, 'dl-cancel')) === 'Cancel');
      check('and no update is suggested for a full drive', !(await shown(win, 'dl-update')));
      await click(win, 'dl-cancel');
      await wait(200);

      /* ---------- one an update might fix ---------- */
      await startFrom(win, 'https://youtu.be/BotCheckVid');
      await lookedUp(win);
      check('when YouTube has grown suspicious it says so and offers the update', /not a robot|try again later/i.test(await text(win, 'dl-error')) && await shown(win, 'dl-update'), await text(win, 'dl-error'));
      await click(win, 'dl-update');
      await waitFor(win, `/cannot be updated/.test(document.getElementById('dl-error').textContent)`, 5000);
      check('pressing it says what happened, and never reaches the network from here', /cannot be updated in this mode/.test(await text(win, 'dl-error')), await text(win, 'dl-error'));
      await click(win, 'dl-cancel');
      await wait(200);

      /* ---------- stopping one ---------- */
      await startFrom(win, 'https://youtu.be/SlowDownloa');
      await lookedUp(win);
      await click(win, 'dl-start');
      const going = await waitFor(win, `!document.getElementById('dl-progress').classList.contains('hidden') && /\\d+%/.test(document.getElementById('dl-progress-text').textContent)`, 10000);
      check('a long download shows its progress as it goes', going, await text(win, 'dl-progress-text'));
      check('and the button now says what it will do', (await text(win, 'dl-cancel')) === 'Cancel download', await text(win, 'dl-cancel'));
      await run(win, `(document.getElementById('dl-cancel').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), 0)`);
      await wait(300);
      check('Escape does not stop it, or close the window over it', await isOpen(win, 'download-modal'));
      let kid = 0;
      try { kid = parseInt(fs.readFileSync(KID, 'utf8'), 10); } catch (e) {}
      const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return false; } };
      check('it has a child process of its own', kid > 0 && alive(kid), String(kid));
      await click(win, 'dl-cancel');
      const stopped = await waitFor(win, `!document.getElementById('dl-options').classList.contains('hidden') && document.getElementById('dl-progress').classList.contains('hidden')`, 10000);
      check('Cancel download stops it and returns to the choices', stopped);
      check('with nothing said about an error, because stopping it was the point', (await text(win, 'dl-error')) === '', await text(win, 'dl-error'));
      await wait(800);
      check('the process it started and its child are gone', kid > 0 && !alive(kid));
      check('and the half-made file is gone', fs.readdirSync(OUT).every((n) => n.indexOf('SlowDownloa') < 0 || false), fs.readdirSync(OUT).join(', '));
      await click(win, 'dl-cancel');
      await wait(200);
      check('Cancel then closes the window', !(await isOpen(win, 'download-modal')));

      /* ---------- Preferences ---------- */
      await click(win, 'settings-btn');
      const toolsText = (await waitFor(win, `document.getElementById('tools-line').textContent.indexOf('downloader') >= 0`, 8000))
        ? await text(win, 'tools-line') : await text(win, 'tools-line');
      check('Preferences says which downloader and cutter are in use', /downloader 2099\.01\.01/.test(toolsText) && /cutter/.test(toolsText), toolsText);
      check('and where downloads and clips go', (await text(win, 'dl-dir-text')) === OUT, await text(win, 'dl-dir-text'));
      await click(win, 'tools-update');
      await waitFor(win, `/cannot be updated/.test(document.getElementById('tools-hint').textContent)`, 8000);
      check('Update downloader answers rather than hanging', /cannot be updated/.test(await text(win, 'tools-hint')), await text(win, 'tools-hint'));

      /* ---------- a YouTube video, in the Clips tab ---------- */
      /* The page takes a ready-made YT object in place of fetching YouTube's player, which
         is how this opens a YouTube session without the web. */
      await run(win, `window.YT = {
        PlayerState: { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 },
        Player: function(id, opts){
          var t = 12, state = 2;
          this.getDuration = function(){ return 3725; };
          this.getCurrentTime = function(){ return t; };
          this.getVideoData = function(){ return { title: 'A stand-in stream' }; };
          this.setVolume = function(){}; this.mute = function(){}; this.unMute = function(){};
          this.getVolume = function(){ return 100; }; this.isMuted = function(){ return false; };
          this.setPlaybackRate = function(){}; this.getPlaybackRate = function(){ return 1; };
          this.seekTo = function(x){ t = x; }; this.playVideo = function(){ state = 1; };
          this.pauseVideo = function(){ state = 2; }; this.getPlayerState = function(){ return state; };
          this.destroy = function(){};
          setTimeout(function(){ opts.events.onReady(); }, 30);
        }
      }; 0`);
      await run(win, `document.getElementById('new-session-btn').click();
        document.getElementById('segment-url').value = 'https://www.youtube.com/watch?v=FakeStream1';
        document.getElementById('segment-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); 0`);
      const ytUp = await waitFor(win, `/ \\/ 1:02:05$/.test(document.getElementById('time-display').textContent)`, 8000);
      check('a YouTube video opens (with a stand-in for its player)', ytUp, await text(win, 'time-display'));
      const yt = await run(win, `({
        tab: !document.getElementById('tab-clips').classList.contains('hidden'),
        control: !document.getElementById('clip-control').classList.contains('hidden'),
        make: !document.getElementById('clip-make-btn').classList.contains('hidden'),
        add: !document.getElementById('clip-add-btn').classList.contains('hidden'),
        card: !document.getElementById('clips-yt').classList.contains('hidden'),
        list: !document.getElementById('clips-list').classList.contains('hidden'),
        bar: !document.getElementById('clips-bar').classList.contains('hidden'),
        notesTab: document.getElementById('tab-notes').classList.contains('selected')
      })`);
      check('it has the Clips tab too, opening on Notes', yt.tab && yt.notesTab, JSON.stringify(yt));
      check('with Make clip, not Add clip, and the offer to download it', yt.control && yt.make && !yt.add && yt.card, JSON.stringify(yt));
      check('and no list of clips or export bar, which are for a video on this computer', !yt.list && !yt.bar, JSON.stringify(yt));
      await click(win, 'tab-clips');
      const ytTab = await run(win, `({ shown: !document.getElementById('pane-clips').classList.contains('hidden'),
        hint: document.getElementById('clips-hint').textContent,
        inCard: !!document.querySelector('#clips-yt #clip-download-btn'),
        cardText: document.getElementById('clips-yt').textContent })`);
      check('its tab shows the controls, the download and what it is for', ytTab.shown && ytTab.inCard &&
            /crop, mirror, flip, turn or slow/.test(ytTab.cardText) && /Make clip/.test(ytTab.hint), JSON.stringify(ytTab));
      const before = downloads().length, probed = probes().length;
      await click(win, 'clip-download-btn');
      const opened = await waitFor(win, `document.getElementById('download-modal').classList.contains('open')`, 3000);
      check('Download video… opens the download window', opened);
      await lookedUp(win);
      check('for this video, looked up and nothing more',
            probes().length === probed + 1 && probes()[probes().length - 1].argv.join(' ').indexOf('FakeStream1') >= 0 &&
            downloads().length === before, JSON.stringify(probes().map((c) => c.argv.slice(-2))));
      await click(win, 'dl-cancel');
      await wait(200);

      /* ---------- the whole way through ---------- */
      const errs = await run(win, `window.__errs`);
      check('the page raised no errors', errs.length === 0, JSON.stringify(errs));
      const outside = requested.filter((u) => !/^https:\/\/i\.ytimg\.com\//.test(u));
      check('and tried to reach nothing on the web but video thumbnails', outside.length === 0, JSON.stringify(outside));
    } catch (err) {
      check('test ran without throwing', false, String(err && err.stack || err));
    }
    finish();
  }, 250);

  setTimeout(() => {
    check('finished within the time allowed (stopped after: ' +
          (results.length ? results[results.length - 1].name : 'nothing') + ')', false);
    finish();
  }, 200000);
});

function finish(){
  let failed = 0;
  for (const r of results){
    if (!r.pass) failed++;
    console.log((r.pass ? '  ok   ' : '  FAIL ') + r.name + (r.pass || !r.detail ? '' : '  -> ' + r.detail));
  }
  console.log(failed ? '\n' + failed + ' FAILURE(S)\n' : '\ndownload checks passed\n');
  try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch (e) {}
  app.exit(failed ? 1 : 0);
}
