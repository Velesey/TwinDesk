// TwinDesk — Copyright (C) 2026 inukaasith. GPL-3.0, see LICENSE.
// The Mac's side of the helper's native lane (native/tdfast, shared/inputlane.js): the helper's tap numbers
// the clicks, keys, wheel and gestures itself, and a number the driven computer never gets holds every later
// move and click there. Two Macs with real Server, Pairing, LinkManager, Hub, LayoutSync and Kvm (fake
// helpers): A drives B. The numbers are the test's, and the moves reach B's lane as A's helper would send them.
// Run with: node mac/mesh/test/kvm-lane.test.js  (NODE_PATH as in CI; electron is not needed here)
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const P = require('../../../shared/protocol.js');
const store = require('../store.js');
const { Kvm } = require('../kvm.js');
const LayoutSync = require('../layout-sync.js');
const { runTests } = require('../../../windows/mesh/test/lib/run.js');
const { node: baseNode, close, waitFor, pair } = require('./lib/mesh.js');

store.init(fs.mkdtempSync(path.join(os.tmpdir(), 'twindesk-kvm-lane-')));

const T = P.T;

class RecHelper extends EventEmitter {
  constructor() {
    super();
    this.running = true;
    this.error = '';
    this.sent = [];
  }

  send(name, args) {
    this.sent.push({ name, args });
  }

  request(name, args) {
    this.sent.push({ name, args });
    return Promise.resolve({});
  }

  stop() {}
}

async function mac(name) {
  const n = await baseNode(name);
  n.settings = {
    kvm: {
      pcSide: 'right', mouse: true, keyboard: true, driveOther: true, beDriven: true, linked: true, linkedBy: {},
      resistancePx: 120, speed: 1, reverseScroll: false, gestures: true, hotkeySwitch: false,
    },
    keys: { swapCtrlCmd: true, hotkey: 'AltRight' },
    phone: {},
    layout: null,
  };
  n.ls = new LayoutSync({
    bus: n.hub.bus,
    mesh: n.mesh,
    selfId: n.id,
    storage: { get: () => n.settings.layout, set: (l) => { n.settings.layout = l; } },
    knownIds: () => n.hub.peers().map((p) => p.id),
    onChange: () => { if (n.kvm) n.kvm.layoutChanged(); },
  });
  n.helper = new RecHelper();
  const fileSend = Object.assign(new EventEmitter(), { dragOn: false, peerDrag: false, anyPeerDrag: false, peerDragOf: () => false, planDrag: () => null, startDrag: () => null, cancelDrag() {} });
  const drop = { dragIn: { dragging: false, armDrag() {}, onDriven() {}, cancel() {}, release() {} }, cancelDrag() {}, release() {}, armDrag() {} };
  n.kvm = new Kvm({
    hub: n.hub,
    layoutSync: n.ls,
    helper: n.helper,
    getSettings: () => n.settings,
    clipboard: { sendIfChanged: () => true },
    input: { releaseAll() {} },
    drop,
    fileSend,
  });
  return n;
}

// What B's helper was told to inject: how far the pointer went right, and the clicks and keys in order.
function injected(n) {
  const evs = n.helper.sent.filter((x) => x.name === 'inject').map((x) => x.args.ev);
  return {
    dx: evs.filter((e) => e.t === T.K_MOVE).reduce((s, e) => s + e.dx, 0),
    rest: evs.filter((e) => e.t !== T.K_MOVE).map((e) => (e.code ? `${e.t}:${e.code}` : `${e.t}:${e.b}`)),
  };
}

// A drives B, on a lane the helper has.
async function nativeDrive() {
  const A = await mac('A');
  const B = await mac('B');
  await pair(A, B);
  const up = (a, b) => { const s = a.hub.sessions.get(b.id); return !!s && s.connected; };
  await waitFor(() => up(A, B) && up(B, A), 'A and B linked');
  assert.strictEqual(A.ls.place(A.id, 0, 0), true);
  assert.strictEqual(A.ls.place(B.id, 1, 0), true);
  await waitFor(() => B.kvm.edges.left === A.id && A.kvm.edges.right === B.id, 'A and B side by side');
  let es = 0;
  let mn = 0;
  const x = {
    A,
    B,
    lane: null,
    ev: (ev, route) => A.helper.emit('event', 'ev', { ev: { ...ev, es: ++es, route, mn, mc: [mn, 0] } }),
    move: (route) => { mn++; B.hub.sessions.get(A.id).il.emit('move', { route, mn, es, cx: mn, cy: 0 }); },
    across: async () => {
      mn = 0;
      A.helper.emit('event', 'edge', { side: 'right', offset: 0.5 });
      await waitFor(() => A.kvm.mode === 'driving' && B.kvm.mode === 'driven' && B.kvm.peerRoute === A.kvm.route, 'A drives B');
    },
    end: () => { if (x.lane) x.lane.native = false; close(A, B); },
  };
  await x.across();
  x.lane = A.hub.sessions.get(B.id).lane();
  assert.ok(x.lane, 'A has a lane to B');
  await waitFor(() => x.lane.up, 'the lane is up');
  x.lane.native = true;
  return x;
}

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('an event numbered while the way home was on the wire: its number still goes, the next crossing moves', async () => {
  const x = await nativeDrive();
  const { A, B } = x;
  try {
    const first = A.kvm.route;
    x.ev({ t: T.K_DOWN, b: 0 }, first);
    x.ev({ t: T.K_UP, b: 0 }, first);
    x.move(first);
    await waitFor(() => injected(B).rest.length === 2 && injected(B).dx > 0, 'B gets the click and the move');
    B.helper.emit('event', 'return', { side: 'left', offset: 0.5 });
    await waitFor(() => A.kvm.mode === 'home' && B.kvm.mode === 'home', 'the pointer went back to A');
    x.ev({ t: T.K_WHEEL, dx: 0, dy: 1, mode: 'line' }, first); // the end of a scroll
    await x.across();
    const before = injected(B).dx;
    x.move(A.kvm.route);
    await waitFor(() => injected(B).dx > before, 'the pointer moves on B on the next crossing');
    x.ev({ t: T.K_DOWN, b: 0 }, A.kvm.route);
    await waitFor(() => injected(B).rest.filter((e) => e === 'k.md:0').length === 2, 'B gets the next click');
    assert.ok(!injected(B).rest.some((e) => e.startsWith(T.K_WHEEL)), 'the late scroll itself goes nowhere');
  } finally {
    x.end();
  }
});

test('a jump shortcut: not typed on B, but the numbers of its keys go', async () => {
  const x = await nativeDrive();
  const { A, B } = x;
  try {
    A.settings.kvm.jumps = { self: 'Control+Alt+1' };
    const first = A.kvm.route;
    for (const code of ['ControlLeft', 'AltLeft', 'Digit1']) x.ev({ t: T.K_KEY_DOWN, code }, first);
    await waitFor(() => A.kvm.mode === 'home' && B.kvm.mode === 'home', 'the shortcut took the pointer home');
    await x.across();
    const before = injected(B).dx;
    x.move(A.kvm.route);
    await waitFor(() => injected(B).dx > before, 'the pointer moves on B on the next crossing');
    assert.ok(!injected(B).rest.includes('k.kd:Digit1'), 'the shortcut is not typed on B');
  } finally {
    x.end();
  }
});

runTests(tests);
