import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as C from '../src/common/protocol/session.js'

const snapshot = {
  v: 1,
  now: 1000,
  unit: 'kg',
  restSec: 90,
  ready: {
    today: {
      routineIds: ['r1'],
      name: 'Lower',
      entries: [{ id: 'squat', name: 'Squat', sets: [{ w: 100, r: 5, done: false, sid: 's1' }] }],
    },
    others: [],
  },
  active: {
    id: 'w1',
    name: 'Lower',
    unit: 'kg',
    cur: 0,
    restSec: 90,
    start: 1000,
    entries: [
      {
        id: 'squat',
        name: 'Squat',
        mode: 'reps',
        unit: 'kg',
        step: 2.5,
        sets: [
          { sid: 's1', w: 100, r: 5, done: false },
          { sid: 's2', w: 100, r: 5, done: true, warmup: true },
        ],
      },
      { id: 'bench', name: 'Bench', mode: 'reps', unit: 'kg', sets: [{ sid: 's3', w: 60, r: 8, done: false }] },
    ],
  },
  settings: { restHaptics: true, lang: 'zh-CN' },
  streak: { weeks: 3, thisWeekDone: false },
}

test('parses a real snapshot and rejects a broken one', () => {
  const snap = C.parseSnapshot(JSON.stringify(snapshot))
  assert.equal(snap.now, 1000)
  assert.equal(snap.active.id, 'w1')
  assert.equal(snap.active.entries[0].sets[0].sid, 's1')
  assert.equal(snap.ready.today.name, 'Lower')
  assert.equal(snap.streak.weeks, 3)
  assert.equal(C.parseSnapshot('{nope'), null)
  assert.equal(C.parseSnapshot('[]'), null)
})

test('a tick survives an older snapshot and sends the set id', () => {
  let s = C.applySnapshot(C.emptyState(), C.parseSnapshot(snapshot), 1000)
  const [next, ev] = C.tick(s, {
    ei: 0,
    si: 0,
    w: 102.5,
    r: 6,
    at: 2000,
    id: 'e1',
  })
  s = next
  assert.equal(s.workout.entries[0].sets[0].done, true)
  assert.equal(ev.sid, 's1')
  assert.equal(ev.seq, undefined)

  const older = JSON.parse(JSON.stringify(snapshot))
  older.active.entries[0].sets[0].at = 1500
  s = C.applySnapshot(s, C.parseSnapshot(older), 2100)
  assert.equal(s.workout.entries[0].sets[0].done, true)
  assert.equal(s.workout.entries[0].sets[0].w, 102.5)

  const confirmed = JSON.parse(JSON.stringify(snapshot))
  confirmed.active.entries[0].sets[0].done = true
  confirmed.active.entries[0].sets[0].at = 2000
  confirmed.active.entries[0].sets[0].w = 102.5
  confirmed.active.entries[0].sets[0].r = 6
  s = C.applySnapshot(s, C.parseSnapshot(confirmed), 2200)
  assert.equal(Object.keys(s.pending).length, 0)
  assert.equal(s.workout.entries[0].sets[0].r, 6)
})

test('the same exercise twice uses set ids instead of positions', () => {
  const twice = {
    ...snapshot,
    active: {
      ...snapshot.active,
      entries: [
        { id: 'squat', name: 'Squat A', mode: 'reps', sets: [{ sid: 'a1', w: 100, r: 5, done: false }] },
        { id: 'squat', name: 'Squat B', mode: 'reps', sets: [{ sid: 'b1', w: 80, r: 8, done: false }] },
      ],
    },
  }
  let s = C.applySnapshot(C.emptyState(), C.parseSnapshot(twice), 1)
  const [next, ev] = C.tick(s, { ei: 1, si: 0, w: 82.5, r: 8, at: 2, id: 'e1' })
  s = next
  assert.equal(ev.sid, 'b1')
  assert.equal(s.workout.entries[0].sets[0].done, false)
  assert.equal(s.workout.entries[1].sets[0].done, true)
})

test('a workout started here is not cleared before the phone confirms it', () => {
  const ready = C.parseSnapshot(snapshot).ready.today
  let [s, startEvent] = C.start(C.emptyState(), ready, { wid: 'watch-w1', at: 100, id: 'start-1' })
  assert.equal(startEvent.type, 'start')
  s = C.applySnapshot(s, C.parseSnapshot({ v: 1, unit: 'kg', active: null, ready: null }), 200)
  assert.equal(s.workout.id, 'watch-w1')
  const confirmed = JSON.parse(JSON.stringify(snapshot))
  confirmed.active.id = 'watch-w1'
  confirmed.active.entries[0].sets[0].done = true
  confirmed.active.entries[0].sets[0].at = 300
  s = C.applySnapshot(s, C.parseSnapshot(confirmed), 300)
  assert.equal(s.startedHere, null)
})

test('a workout finished here cannot come back from a stale snapshot', () => {
  let s = C.applySnapshot(C.emptyState(), C.parseSnapshot(snapshot), 1000)
  const [finished, ev] = C.finish(s, { at: 3000, id: 'finish-1' })
  assert.equal(finished.workout, null)
  assert.equal(ev.type, 'finish')
  s = C.applySnapshot(finished, C.parseSnapshot(snapshot), 3100)
  assert.equal(s.workout, null)
})

test('per-side ticks mark one side, then complete the row', () => {
  const sideSnapshot = JSON.parse(JSON.stringify(snapshot))
  sideSnapshot.active.entries[0].sets = [{
    sid: 's1',
    w: 20,
    r: 8,
    done: false,
    sides: {
      L: { w: 20, r: 8, done: false },
      R: { w: 20, r: 8, done: false },
    },
  }]
  let s = C.applySnapshot(C.emptyState(), C.parseSnapshot(sideSnapshot), 1)
  let r = C.tick(s, { ei: 0, si: 0, side: 'L', w: 20, r: 8, at: 2, id: 'e1' })
  s = r[0]
  assert.equal(s.workout.entries[0].sets[0].done, false)
  assert.equal(s.workout.entries[0].sets[0].sides.L.done, true)
  r = C.tick(s, { ei: 0, si: 0, side: 'R', w: 20, r: 8, at: 3, id: 'e2' })
  s = r[0]
  assert.equal(s.workout.entries[0].sets[0].done, true)
  assert.equal(s.workout.entries[0].sets[0].r, 16)
})

test('next walks working sets, exercises and then the finish', () => {
  let s = C.applySnapshot(C.emptyState(), C.parseSnapshot(snapshot), 1)
  assert.deepEqual(C.next(s, 0, 0), [0, true])
  s = C.tick(s, { ei: 0, si: 0, w: 100, r: 5, at: 2, id: 'e1' })[0]
  assert.deepEqual(C.next(s, 0, 0), [1, true])
  s = C.tick(s, { ei: 1, si: 0, w: 60, r: 8, at: 3, id: 'e2' })[0]
  assert.deepEqual(C.next(s, 1, 0), [2, true])
})

test('summary counts work sets and volume', () => {
  let s = C.applySnapshot(C.emptyState(), C.parseSnapshot(snapshot), 1)
  s = C.tick(s, { ei: 0, si: 0, w: 100, r: 5, at: 2, id: 'e1' })[0]
  s = C.tick(s, { ei: 1, si: 0, w: 60, r: 8, at: 3, id: 'e2' })[0]
  assert.deepEqual(C.summary(s.workout, 61000), {
    name: 'Lower',
    unit: 'kg',
    duration: 60,
    sets: 2,
    volume: 980,
  })
})

test('weight steps stay on the exercise grid', () => {
  assert.equal(C.stepWeight(100, 2.5, 1), 102.5)
  assert.equal(C.stepWeight(101, 2.5, 1), 102.5)
  assert.equal(C.stepWeight(1, 2.5, -1), 0)
})

test('the outbox refuses to drop an older set when full', () => {
  let box = []
  for (let i = 0; i < C.OUTBOX_MAX; i++) box = C.enqueue(box, { id: 'e' + i })
  const full = C.enqueue(box, { id: 'new' })
  assert.equal(full, box)
  assert.equal(C.settle(box, ['e0', 'e1']).length, C.OUTBOX_MAX - 2)
})

test('formatting stays compact on a watch', () => {
  assert.equal(C.fmt(62.5), '62.5')
  assert.equal(C.fmt(60), '60')
  assert.equal(C.clock(3125), '52:05')
  assert.equal(C.clock(4000), '1:06:40')
})
