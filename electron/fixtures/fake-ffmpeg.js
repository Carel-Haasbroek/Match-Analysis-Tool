'use strict';
/*
 * Stands in for ffmpeg in tests, so the exporter can be exercised with no real encoder.
 *
 *   node fake-ffmpeg.js <the arguments a real run would get>
 *
 * It does what the exporter relies on: reports a version, takes the last argument as
 * the file to write, prints progress the way `-progress pipe:1` does and then writes a
 * small file there. FAKE_FFMPEG_MODE picks a behaviour:
 *
 *   ok      (default) writes the file
 *   fail    exits with an error that looks like an unreadable source
 *   nospace exits the way a full drive does
 *   empty   exits cleanly having written nothing
 *   slow    keeps going for a minute, with a child of its own, so Cancel can be tried
 *
 * Every run appends its argv to FAKE_FFMPEG_LOG, one JSON line each.
 */

const fs = require('fs');
const { spawn } = require('child_process');

const args = process.argv.slice(2);
const finish = (code) => process.stdout.write('', () => process.exit(code || 0));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

if (process.env.FAKE_FFMPEG_LOG){
  fs.appendFileSync(process.env.FAKE_FFMPEG_LOG, JSON.stringify({ argv: args }) + '\n');
}

async function main(){
  if (args[0] === '-version'){
    process.stdout.write('ffmpeg version 7.1-fake Copyright (c) the tests\n', () => process.exit(0));
    return;
  }

  const out = args[args.length - 1];
  const mode = process.env.FAKE_FFMPEG_MODE || 'ok';
  const t = args.indexOf('-t');
  const len = t >= 0 ? parseFloat(args[t + 1]) : 4;

  if (mode === 'fail'){ console.error('x.mp4: Invalid data found when processing input'); process.exit(1); }
  if (mode === 'nospace'){ console.error('av_interleaved_write_frame(): No space left on device'); process.exit(1); }
  if (mode === 'empty'){ finish(0); return; }

  if (mode === 'slow'){
    const kid = spawn(process.execPath, ['-e', 'setInterval(function(){}, 1000)'], { stdio: 'ignore' });
    if (process.env.FAKE_FFMPEG_KID) fs.writeFileSync(process.env.FAKE_FFMPEG_KID, String(kid.pid));
    fs.writeFileSync(out, Buffer.alloc(16, 1));
    for (let i = 0; i < 600; i++){
      console.log('out_time=00:00:00.' + String(i % 1000).padStart(6, '0'));
      console.log('progress=continue');
      await wait(100);
    }
    finish(0);
    return;
  }

  for (let i = 1; i <= 4; i++){
    const s = (len * i / 4).toFixed(6);
    console.log('out_time=00:00:' + (parseFloat(s) < 10 ? '0' : '') + s);
    console.log('progress=continue');
    await wait(50);
  }
  fs.writeFileSync(out, Buffer.alloc(4096, 9));
  console.log('progress=end');
  finish(0);
}

main();
