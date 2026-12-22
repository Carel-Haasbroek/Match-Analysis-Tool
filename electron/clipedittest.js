'use strict';
/*
 * What can be done to a clip: the edit that is stored, what the four buttons do to it, and
 * the geometry of the crop box.
 *
 *   node electron/clipedittest.js
 *
 * Nothing here needs a window or ffmpeg. The heart of it is the algebra of turning,
 * mirroring and flipping: the stored form is "turn, then mirror", and a button acts on the
 * picture as it looks. Rather than trust that arithmetic, every button press, from every
 * starting picture, is compared with the picture it ought to give - a real transform of
 * real points - and a crop is checked to stay on the same part of the picture.
 */

const E = require('../clipedit.js');

let failures = 0;
function ok(name, cond, detail){
  if (cond) console.log('  ok   ' + name);
  else { failures++; console.log('  FAIL ' + name + (detail ? '  -> ' + detail : '')); }
}
function eq(name, a, b){ ok(name, JSON.stringify(a) === JSON.stringify(b), JSON.stringify(a) + ' != ' + JSON.stringify(b)); }
const near = (a, b, e) => Math.abs(a - b) <= (e || 1e-4);

function cleaning(){
  console.log('\ncleaning up what was stored');
  eq('nothing is no edit', E.normaliseEdit(null), null);
  eq('a number is no edit', E.normaliseEdit(5), null);
  eq('a string is no edit', E.normaliseEdit('mirror'), null);
  eq('an empty object is no edit', E.normaliseEdit({}), null);
  eq('an array is no edit', E.normaliseEdit([1, 2]), null);
  eq('fields that change nothing vanish', E.normaliseEdit({ turn: 0, mirror: false, speed: 1, mute: false, crop: null }), null);
  eq('a turn is kept', E.normaliseEdit({ turn: 90 }), { turn: 90 });
  eq('360 is no turn', E.normaliseEdit({ turn: 360 }), null);
  eq('450 is 90', E.normaliseEdit({ turn: 450 }), { turn: 90 });
  eq('-90 is 270', E.normaliseEdit({ turn: -90 }), { turn: 270 });
  eq('a turn is rounded to the nearest quarter', E.normaliseEdit({ turn: 100 }), { turn: 90 });
  eq('a turn that is not a number is ignored', E.normaliseEdit({ turn: 'left' }), null);
  eq('NaN is ignored', E.normaliseEdit({ turn: NaN, speed: NaN }), null);
  eq('mirror is only ever true', E.normaliseEdit({ mirror: 'yes' }), null);
  eq('mirror true is kept', E.normaliseEdit({ mirror: true }), { mirror: true });
  eq('a flip is stored as a mirror and a half turn', E.normaliseEdit({ flip: true }), { turn: 180, mirror: true });
  eq('a mirror and a flip together are a half turn', E.normaliseEdit({ mirror: true, flip: true }), { turn: 180 });
  eq('mute is only ever true', E.normaliseEdit({ mute: 1 }), null);
  eq('mute true is kept', E.normaliseEdit({ mute: true }), { mute: true });
  eq('a speed of 1 is no edit', E.normaliseEdit({ speed: 1 }), null);
  eq('and so is one that rounds to 1', E.normaliseEdit({ speed: 1.0004 }), null);
  eq('slow motion is kept', E.normaliseEdit({ speed: 0.5 }), { speed: 0.5 });
  eq('a speed is rounded to hundredths', E.normaliseEdit({ speed: 0.333333 }), { speed: 0.33 });
  eq('too slow is the slowest', E.normaliseEdit({ speed: 0.01 }), { speed: 0.25 });
  eq('too fast is the fastest', E.normaliseEdit({ speed: 100 }), { speed: 4 });
  eq('a speed that is not a number is ignored', E.normaliseEdit({ speed: '2x' }), null);

  eq('a crop is kept', E.normaliseEdit({ crop: { x: 0.1, y: 0.2, w: 0.5, h: 0.4 } }), { crop: { x: 0.1, y: 0.2, w: 0.5, h: 0.4 } });
  eq('a crop that is the whole picture is no crop', E.normaliseEdit({ crop: { x: 0, y: 0, w: 1, h: 1 } }), null);
  eq('and so is one that is nearly all of it', E.normaliseEdit({ crop: { x: 0, y: 0, w: 0.998, h: 0.999 } }), null);
  eq('a band across the picture is a crop', E.normaliseEdit({ crop: { x: 0, y: 0.25, w: 1, h: 0.5 } }), { crop: { x: 0, y: 0.25, w: 1, h: 0.5 } });
  eq('a crop hanging off the right is pulled back inside', E.normaliseEdit({ crop: { x: 0.9, y: 0, w: 0.5, h: 0.5 } }), { crop: { x: 0.5, y: 0, w: 0.5, h: 0.5 } });
  eq('and off the top left', E.normaliseEdit({ crop: { x: -1, y: -1, w: 0.5, h: 0.5 } }), { crop: { x: 0, y: 0, w: 0.5, h: 0.5 } });
  eq('a crop is never thinner than a twentieth', E.normaliseEdit({ crop: { x: 0.2, y: 0.2, w: 0, h: -3 } }), { crop: { x: 0.2, y: 0.2, w: 0.05, h: 0.05 } });
  eq('a crop with a missing side is dropped', E.normaliseEdit({ crop: { x: 0.2, y: 0.2, w: 0.5 } }), null);
  eq('and one with text in it', E.normaliseEdit({ crop: { x: 'a', y: 0, w: 0.5, h: 0.5 } }), null);
  eq('a crop is rounded to four places', E.normaliseEdit({ crop: { x: 0.123456, y: 0.1, w: 0.5, h: 0.5 } }).crop.x, 0.1235);

  const messy = { turn: 90, mirror: true, crop: { x: 0.2, y: 0.2, w: 0.3, h: 0.3 }, speed: 0.5, mute: true, extra: 'x', flip: false };
  eq('unknown fields are left out', E.normaliseEdit(messy), { turn: 90, mirror: true, crop: { x: 0.2, y: 0.2, w: 0.3, h: 0.3 }, speed: 0.5, mute: true });
  const once = E.normaliseEdit(messy);
  eq('cleaning twice changes nothing', E.normaliseEdit(once), once);
  ok('the original is not touched', messy.extra === 'x' && messy.flip === false);
  ok('hasEdit says so', E.hasEdit({ mute: true }) && !E.hasEdit({ turn: 0 }) && !E.hasEdit(null));
}

function keys(){
  console.log('\nsaying whether two edits are the same');
  eq('no edit has an empty key', E.editKey(null), '');
  eq('so does one that changes nothing', E.editKey({ speed: 1 }), '');
  ok('the same edit gives the same key', E.editKey({ turn: 90, mirror: true }) === E.editKey({ mirror: true, turn: 90 }));
  ok('a different edit gives a different key', E.editKey({ turn: 90 }) !== E.editKey({ turn: 180 }));
  ok('every field is part of it',
     new Set([{ turn: 90 }, { mirror: true }, { crop: { x: 0.1, y: 0.1, w: 0.5, h: 0.5 } }, { crop: { x: 0.2, y: 0.1, w: 0.5, h: 0.5 } },
              { speed: 0.5 }, { speed: 2 }, { mute: true }].map(E.editKey)).size === 7);
  ok('a flip and a mirror with a half turn are one edit', E.editKey({ flip: true }) === E.editKey({ mirror: true, turn: 180 }));
}

/* the picture, as a transform of a point in 0..1: turn clockwise, then mirror */
const rot = (p, t) => t === 90 ? [1 - p[1], p[0]] : t === 180 ? [1 - p[0], 1 - p[1]] : t === 270 ? [p[1], 1 - p[0]] : p;
const mir = (p) => [1 - p[0], p[1]];
const flp = (p) => [p[0], 1 - p[1]];
const shown = (e, p) => { const q = rot(p, (e && e.turn) || 0); return e && e.mirror ? mir(q) : q; };
const screen = {
  right: (p) => rot(p, 90), left: (p) => rot(p, 270), mirror: mir, flip: flp
};
const samples = [[0, 0], [1, 0], [0, 1], [1, 1], [0.2, 0.7], [0.9, 0.35]];

function buttons(){
  console.log('\nwhat the four buttons do');
  const starts = [];
  [0, 90, 180, 270].forEach((t) => [false, true].forEach((m) => starts.push(E.normaliseEdit({ turn: t, mirror: m }))));

  ['right', 'left', 'mirror', 'flip'].forEach((a) => {
    let allGood = true, bad = '';
    starts.forEach((s) => {
      const after = E.act(s, a);
      samples.forEach((p) => {
        const want = screen[a](shown(s, p)), got = shown(after, p);
        if (!near(want[0], got[0]) || !near(want[1], got[1])){ allGood = false; bad = JSON.stringify({ s, a, p, want, got }); }
      });
    });
    ok('"' + a + '" does to the picture on the screen what it says, from every starting picture', allGood, bad);
  });

  eq('turn right from nothing', E.act(null, 'right'), { turn: 90 });
  eq('turn left from nothing', E.act(null, 'left'), { turn: 270 });
  eq('mirror from nothing', E.act(null, 'mirror'), { mirror: true });
  eq('flip from nothing is a mirror and a half turn', E.act(null, 'flip'), { turn: 180, mirror: true });
  eq('an unknown button changes nothing', E.act({ turn: 90 }, 'sideways'), { turn: 90 });

  let e = null;
  for (let i = 0; i < 4; i++) e = E.act(e, 'right');
  eq('four turns right are no turn', e, null);
  e = E.act(E.act(null, 'mirror'), 'mirror');
  eq('mirror twice is as filmed', e, null);
  e = E.act(E.act(null, 'flip'), 'flip');
  eq('flip twice is as filmed', e, null);
  e = E.act(E.act({ mirror: true, turn: 90 }, 'right'), 'left');
  eq('right then left, even mirrored, is where it started', e, { turn: 90, mirror: true });
  e = E.act(E.act(null, 'mirror'), 'flip');
  eq('a mirror and a flip are a half turn', e, { turn: 180 });
  e = E.act({ turn: 90, mirror: true, speed: 0.5, mute: true }, 'mirror');
  eq('the buttons leave speed and sound alone', e, { turn: 90, speed: 0.5, mute: true });

  /* a crop stays on the same part of the picture */
  const box = { x: 0.1, y: 0.2, w: 0.3, h: 0.5 };
  const corners = (b) => [[b.x, b.y], [b.x + b.w, b.y], [b.x, b.y + b.h], [b.x + b.w, b.y + b.h]];
  const boundsOf = (pts) => ({
    x: Math.min.apply(null, pts.map((q) => q[0])), y: Math.min.apply(null, pts.map((q) => q[1])),
    w: Math.max.apply(null, pts.map((q) => q[0])) - Math.min.apply(null, pts.map((q) => q[0])),
    h: Math.max.apply(null, pts.map((q) => q[1])) - Math.min.apply(null, pts.map((q) => q[1]))
  });
  let follows = true, why = '';
  starts.forEach((s) => ['right', 'left', 'mirror', 'flip'].forEach((a) => {
    const start = E.normaliseEdit({ turn: s && s.turn, mirror: s && s.mirror, crop: box }) || { crop: box };
    const after = E.act(start, a);
    const want = boundsOf(corners(start.crop).map((p) => screen[a](p)));
    const got = after.crop;
    if (!near(want.x, got.x) || !near(want.y, got.y) || !near(want.w, got.w) || !near(want.h, got.h)){
      follows = false; why = JSON.stringify({ s, a, want, got });
    }
  }));
  ok('a crop moves with the picture under every button', follows, why);

  const turned = E.act({ crop: { x: 0, y: 0, w: 1, h: 0.5 } }, 'right');
  eq('the top half, turned right, is the right half', turned.crop, { x: 0.5, y: 0, w: 0.5, h: 1 });
  eq('and turned left, the left half', E.act({ crop: { x: 0, y: 0, w: 1, h: 0.5 } }, 'left').crop, { x: 0, y: 0, w: 0.5, h: 1 });
  eq('the left half, mirrored, is the right half', E.act({ crop: { x: 0, y: 0, w: 0.5, h: 1 } }, 'mirror').crop, { x: 0.5, y: 0, w: 0.5, h: 1 });
  eq('the top half, flipped, is the bottom half', E.act({ crop: { x: 0, y: 0, w: 1, h: 0.5 } }, 'flip').crop, { x: 0, y: 0.5, w: 1, h: 0.5 });

  eq('a crop can be set', E.withCrop(null, { x: 0.1, y: 0.1, w: 0.5, h: 0.5 }), { crop: { x: 0.1, y: 0.1, w: 0.5, h: 0.5 } });
  eq('and removed', E.withCrop({ crop: { x: 0.1, y: 0.1, w: 0.5, h: 0.5 }, mute: true }, null), { mute: true });
  eq('speed can be set', E.withSpeed({ mirror: true }, 0.25), { mirror: true, speed: 0.25 });
  eq('and put back', E.withSpeed({ speed: 0.25 }, 1), null);
  eq('sound can be turned off', E.withMute({ speed: 2 }, true), { speed: 2, mute: true });
  eq('and on', E.withMute({ mute: true }, false), null);
}

function sizes(){
  console.log('\nhow far, and how big');
  eq('the session\'s turn and the clip\'s add up', E.totalTurn(90, { turn: 90 }), 180);
  eq('all the way round is none', E.totalTurn(270, { turn: 90 }), 0);
  eq('no edit is just the session\'s', E.totalTurn(90, null), 90);
  eq('and a session that is not turned, the clip\'s', E.totalTurn(0, { turn: 270 }), 270);
  eq('rubbish is none', E.totalTurn('x', null), 0);
  eq('a picture that is not turned keeps its sides', E.orientedSize(1920, 1080, 0), { w: 1920, h: 1080 });
  eq('a half turn does too', E.orientedSize(1920, 1080, 180), { w: 1920, h: 1080 });
  eq('a quarter turn swaps them', E.orientedSize(1920, 1080, 90), { w: 1080, h: 1920 });
  eq('and so does the other quarter', E.orientedSize(1920, 1080, 270), { w: 1080, h: 1920 });

  console.log('\nsaying it in words');
  eq('nothing to say', E.summaryOf(null), []);
  eq('a quarter turn right', E.summaryOf({ turn: 90 }), ['Turned right']);
  eq('a quarter turn left', E.summaryOf({ turn: 270 }), ['Turned left']);
  eq('a half turn', E.summaryOf({ turn: 180 }), ['Turned 180°']);
  eq('a mirror', E.summaryOf({ mirror: true }), ['Mirrored']);
  eq('a mirror with a half turn is what the person called a flip', E.summaryOf({ mirror: true, turn: 180 }), ['Flipped']);
  eq('a mirror with a quarter turn', E.summaryOf({ mirror: true, turn: 90 }), ['Mirrored, turned right']);
  eq('and the other quarter', E.summaryOf({ mirror: true, turn: 270 }), ['Mirrored, turned left']);
  eq('a crop', E.summaryOf({ crop: { x: 0.1, y: 0.1, w: 0.5, h: 0.5 } }), ['Cropped']);
  eq('slow motion', E.summaryOf({ speed: 0.5 }), ['0.5× speed']);
  eq('a whole number of times as fast', E.summaryOf({ speed: 2 }), ['2× speed']);
  eq('a quarter speed', E.summaryOf({ speed: 0.25 }), ['0.25× speed']);
  eq('no sound', E.summaryOf({ mute: true }), ['No sound']);
  eq('several, in a fixed order', E.summaryOf({ mute: true, speed: 0.5, crop: { x: 0.1, y: 0.1, w: 0.5, h: 0.5 }, mirror: true }),
     ['Mirrored', 'Cropped', '0.5× speed', 'No sound']);
  ok('the speeds on offer are all in range and include as filmed', E.SPEEDS.includes(1) && E.SPEEDS.every((s) => s >= 0.25 && s <= 4));
}

function theBox(){
  console.log('\nthe crop box');
  const W = 1920, H = 1080;
  let b = E.boxForRatio(9 / 16, W, H);
  ok('a portrait box in a landscape picture is as tall as the picture', near(b.h, 1) && near(b.w, 0.3164, 1e-3), JSON.stringify(b));
  ok('with the shape asked for', near(E.pixelRatio(b, W, H), 9 / 16, 1e-3), String(E.pixelRatio(b, W, H)));
  ok('and in the middle', near(b.x, (1 - b.w) / 2, 1e-3));
  b = E.boxForRatio(1, W, H);
  ok('a square is as tall as the picture and not as wide', near(b.h, 1) && near(b.w, 0.5625, 1e-3) && near(E.pixelRatio(b, W, H), 1, 1e-3), JSON.stringify(b));
  b = E.boxForRatio(16 / 9, W, H);
  ok('the shape the picture already has would be all of it, so it is drawn smaller', near(b.w, 0.85) && near(b.h, 0.85), JSON.stringify(b));
  b = E.boxForRatio(4 / 3, 1080, 1920);
  ok('a wide box in a tall picture is as wide as the picture', near(b.w, 1) && near(E.pixelRatio(b, 1080, 1920), 4 / 3, 1e-3), JSON.stringify(b));
  b = E.boxForRatio(9 / 16, W, H, 0.05, 0.5);
  ok('a box asked for near the edge stays inside it', b.x >= 0 && near(b.x, 0), JSON.stringify(b));
  b = E.boxForRatio(9 / 16, W, H, 0.99, 0.5);
  ok('either edge', near(b.x + b.w, 1), JSON.stringify(b));

  console.log('\nmoving it');
  const box = { x: 0.2, y: 0.2, w: 0.4, h: 0.4 };
  eq('a move', E.moveBox(box, 0.1, 0.2), { x: 0.3, y: 0.4, w: 0.4, h: 0.4 });
  eq('cannot leave through the right and bottom', E.moveBox(box, 5, 5), { x: 0.6, y: 0.6, w: 0.4, h: 0.4 });
  eq('or the left and top', E.moveBox(box, -5, -5), { x: 0, y: 0, w: 0.4, h: 0.4 });

  console.log('\nresizing it, free');
  eq('the right edge', E.resizeBox(box, 'e', 0.9, 0.5, null, W, H), { x: 0.2, y: 0.2, w: 0.7, h: 0.4 });
  eq('the left edge', E.resizeBox(box, 'w', 0.05, 0.5, null, W, H), { x: 0.05, y: 0.2, w: 0.55, h: 0.4 });
  eq('the top edge', E.resizeBox(box, 'n', 0.5, 0.1, null, W, H), { x: 0.2, y: 0.1, w: 0.4, h: 0.5 });
  eq('the bottom edge', E.resizeBox(box, 's', 0.5, 0.95, null, W, H), { x: 0.2, y: 0.2, w: 0.4, h: 0.75 });
  eq('a corner moves two sides', E.resizeBox(box, 'se', 0.8, 0.9, null, W, H), { x: 0.2, y: 0.2, w: 0.6, h: 0.7 });
  eq('the top left corner', E.resizeBox(box, 'nw', 0.1, 0.1, null, W, H), { x: 0.1, y: 0.1, w: 0.5, h: 0.5 });
  eq('the top right corner', E.resizeBox(box, 'ne', 0.9, 0.1, null, W, H), { x: 0.2, y: 0.1, w: 0.7, h: 0.5 });
  eq('the bottom left corner', E.resizeBox(box, 'sw', 0.1, 0.9, null, W, H), { x: 0.1, y: 0.2, w: 0.5, h: 0.7 });
  eq('dragged past the picture it stops at the picture', E.resizeBox(box, 'se', 3, 3, null, W, H), { x: 0.2, y: 0.2, w: 0.8, h: 0.8 });
  eq('dragged past its own far side it stops a little short of it', E.resizeBox(box, 'e', 0.1, 0.5, null, W, H), { x: 0.2, y: 0.2, w: 0.05, h: 0.4 });
  eq('and the same from the other side', E.resizeBox(box, 'w', 0.9, 0.5, null, W, H), { x: 0.55, y: 0.2, w: 0.05, h: 0.4 });

  console.log('\nresizing it, holding its shape');
  const sq = { x: 0.2, y: 0.2, w: 0.3, h: 0.3 * W / H };
  let r = E.resizeBox(sq, 'se', 0.6, 0.5, 1, W, H);
  ok('a square stays square when a corner is dragged', near(E.pixelRatio(r, W, H), 1, 1e-3), JSON.stringify(r));
  ok('and the opposite corner stays where it was', near(r.x, 0.2) && near(r.y, 0.2), JSON.stringify(r));
  ok('and reaches the pointer on the side that was dragged furthest', near(r.x + r.w, 0.6), JSON.stringify(r));
  r = E.resizeBox(sq, 'se', 0.8, 0.5, 1, W, H);
  ok('dragged further than the picture allows it stops at the picture, still square',
     near(r.y + r.h, 1) && r.x + r.w < 0.8 && near(E.pixelRatio(r, W, H), 1, 1e-3), JSON.stringify(r));
  r = E.resizeBox(sq, 'nw', 0.1, 0.1, 1, W, H);
  ok('from the top left, with the bottom right fixed', near(r.x + r.w, sq.x + sq.w) && near(r.y + r.h, sq.y + sq.h) && near(E.pixelRatio(r, W, H), 1, 1e-3), JSON.stringify(r));
  r = E.resizeBox(sq, 'se', 9, 9, 1, W, H);
  ok('it never leaves the picture', r.x + r.w <= 1.0001 && r.y + r.h <= 1.0001 && near(E.pixelRatio(r, W, H), 1, 1e-3), JSON.stringify(r));
  r = E.resizeBox({ x: 0.3, y: 0, w: 0.3164, h: 1 }, 'sw', 0, 1, 9 / 16, W, H);
  ok('a portrait box in a landscape picture holds its shape', near(E.pixelRatio(r, W, H), 9 / 16, 2e-3), String(E.pixelRatio(r, W, H)));
  r = E.resizeBox(sq, 'se', 0.2, 0.2, 1, W, H);
  ok('and cannot be dragged to nothing', r.w >= E.MIN_SIDE - 1e-9, JSON.stringify(r));
  r = E.resizeBox(sq, 'e', 0.9, 0.3, 1, W, H);
  eq('an edge is free even when the shape is held', r.w, 0.7);

  console.log('\nwhat is under the pointer');
  const hb = { x: 0.2, y: 0.2, w: 0.4, h: 0.4 }, t = 0.02;
  eq('the top left corner', E.hitTest(hb, 0.2, 0.2, t, t, false), 'nw');
  eq('the top right', E.hitTest(hb, 0.6, 0.2, t, t, false), 'ne');
  eq('the bottom left', E.hitTest(hb, 0.2, 0.6, t, t, false), 'sw');
  eq('the bottom right', E.hitTest(hb, 0.6, 0.6, t, t, false), 'se');
  eq('near a corner counts', E.hitTest(hb, 0.215, 0.185, t, t, false), 'nw');
  eq('the top edge', E.hitTest(hb, 0.4, 0.2, t, t, false), 'n');
  eq('the bottom edge', E.hitTest(hb, 0.4, 0.6, t, t, false), 's');
  eq('the left edge', E.hitTest(hb, 0.2, 0.4, t, t, false), 'w');
  eq('the right edge', E.hitTest(hb, 0.6, 0.4, t, t, false), 'e');
  eq('the inside moves it', E.hitTest(hb, 0.4, 0.4, t, t, false), 'move');
  eq('outside is nothing', E.hitTest(hb, 0.9, 0.9, t, t, false), null);
  eq('with the shape held, an edge is not a handle', E.hitTest(hb, 0.4, 0.2, t, t, true), null);
  eq('but a corner still is', E.hitTest(hb, 0.2, 0.2, t, t, true), 'nw');
  eq('and the inside still moves it', E.hitTest(hb, 0.4, 0.4, t, t, true), 'move');

  console.log('\nwhole pixels');
  eq('half the picture in the middle', E.cropPixels({ x: 0.25, y: 0.25, w: 0.5, h: 0.5 }, 1920, 1080), { x: 480, y: 270, w: 960, h: 540 });
  const odd = E.cropPixels({ x: 0.333, y: 0.333, w: 0.5, h: 0.5 }, 1001, 563);
  ok('sides and corner are even, and inside the picture on an odd-sized one',
     odd.w % 2 === 0 && odd.h % 2 === 0 && odd.x % 2 === 0 && odd.y % 2 === 0 && odd.x + odd.w <= 1001 && odd.y + odd.h <= 563, JSON.stringify(odd));
  const edge = E.cropPixels({ x: 0.5, y: 0.5, w: 0.5, h: 0.5 }, 1001, 563);
  ok('a crop to the far corner of an odd picture still fits', edge.x + edge.w <= 1001 && edge.y + edge.h <= 563, JSON.stringify(edge));
  ok('and is never less than two pixels', E.cropPixels({ x: 0, y: 0, w: 0.05, h: 0.05 }, 20, 20).w >= 2);
}

cleaning();
keys();
buttons();
sizes();
theBox();
console.log(failures ? '\n' + failures + ' failed' : '\nall passed');
process.exit(failures ? 1 : 0);
