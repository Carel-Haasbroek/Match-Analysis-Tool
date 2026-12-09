'use strict';
/*
 * Stands in for yt-dlp in tests, so nothing here ever touches the network.
 *
 *   node fake-ytdlp.js <the arguments a real run would get>
 *
 * It reads its arguments the way the real program would and behaves according to the
 * video id at the end, so a test picks a behaviour by choosing the link:
 *
 *   dQw4w9WgXcQ   a normal video: probe works, download writes a small file
 *   LiveStream1   a stream that is live right now
 *   UpcomingVid   a stream that has not started
 *   PrivateVid1   fails the way a private video does
 *   BotCheckVid   fails the way a YouTube that has grown suspicious does (an update may fix it)
 *   NoSpaceHere   fails the way a full drive does
 *   SlowDownloa   downloads for a minute, with a child of its own, for cancelling
 *
 * Every run appends its argv to the file named in FAKE_YTDLP_LOG, one JSON line each.
 * FAKE_YTDLP_PAYLOAD names a file to deliver as the download, so a window test gets
 * something it can actually play.
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const args = process.argv.slice(2);

if (process.env.FAKE_YTDLP_LOG){
  fs.appendFileSync(process.env.FAKE_YTDLP_LOG, JSON.stringify({
    argv: args, cwd: process.cwd(), runAsNode: process.env.ELECTRON_RUN_AS_NODE || ''
  }) + '\n');
}


const dash = args.lastIndexOf('--');
const url = dash >= 0 ? args[dash + 1] : '';
const m = /v=([A-Za-z0-9_-]{11})$/.exec(url || '');
const id = m ? m[1] : '';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const finish = (code) => process.stdout.write('', () => process.exit(code || 0));

async function main(){
  if (id === 'PrivateVid1'){ console.error('ERROR: [youtube] ' + id + ': Private video. Sign in if you\'ve been granted access'); process.exit(1); }
  if (id === 'BotCheckVid'){ console.error('ERROR: [youtube] ' + id + ': Sign in to confirm you’re not a bot. Use --cookies-from-browser or --cookies for the authentication.'); process.exit(1); }
  if (id === 'NoSpaceHere' && args.indexOf('-J') < 0){ console.error('ERROR: unable to write data: [Errno 28] No space left on device'); process.exit(1); }

  if (args.indexOf('-J') >= 0){
    const status = id === 'LiveStream1' ? 'is_live' : id === 'UpcomingVid' ? 'is_upcoming' : 'was_live';
    console.log(JSON.stringify({
      id, title: 'Sub Kings : 25 Dec / Final', channel: 'Sub Kings', duration: 3725,
      thumbnail: 'https://i.ytimg.com/vi/' + id + '/hq.jpg', live_status: status,
      formats: [
        { height: 1080, vcodec: 'avc1.640028', acodec: 'none', filesize_approx: 900000000 },
        { height: 720, vcodec: 'avc1.64001f', acodec: 'none', filesize_approx: 400000000 },
        { height: 480, vcodec: 'avc1.4d401e', acodec: 'none', filesize_approx: 200000000 },
        { vcodec: 'none', acodec: 'mp4a.40.2', filesize_approx: 60000000 }
      ]
    }));
    finish(0); return;
  }

  const out = path.join(process.cwd(), 'Sub Kings - 25 Dec Final [' + id + '].mp4');

  if (id === 'SlowDownloa'){
    /* a child of its own, whose pid is written down so a test can check it died too */
    const kid = spawn(process.execPath, ['-e', 'setInterval(function(){}, 1000)'], { stdio: 'ignore' });
    if (process.env.FAKE_YTDLP_KID) fs.writeFileSync(process.env.FAKE_YTDLP_KID, String(kid.pid));
    console.log('[download] Destination: x.f137.mp4');
    for (let i = 0; i < 600; i++){
      console.log('[vn] ' + (i * 1000) + ' 600000 NA 1000.0 ' + (600 - i));
      await wait(100);
    }
    finish(0); return;
  }

  console.log('[download] Destination: x.f137.mp4');
  for (let i = 0; i <= 4; i++){
    console.log('[vn] ' + (i * 250) + ' 1000 NA 5000.5 ' + (4 - i));
    await wait(60);
  }
  console.log('[download] Destination: x.f140.m4a');
  console.log('[vn] 100 NA 400 NA NA');
  await wait(60);
  console.log('[vn] 400 NA 400 8000 0');
  console.log('[Merger] Merging formats into "' + out + '"');
  /* a playable file when a test supplies one, otherwise a few meaningless bytes */
  if (process.env.FAKE_YTDLP_PAYLOAD) fs.copyFileSync(process.env.FAKE_YTDLP_PAYLOAD, out);
  else fs.writeFileSync(out, Buffer.alloc(2048, 7));
  console.log('vn-file:' + out);
  finish(0);
}

if (args[0] === '--version') process.stdout.write('2099.01.01' + String.fromCharCode(10), () => process.exit(0));
else main();
