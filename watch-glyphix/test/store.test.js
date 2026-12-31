import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as C from '../src/common/protocol/session.js'
import { createStore, exchange } from '../src/common/protocol/store.js'
import { KEYS } from '../src/common/protocol/storage.js'

function memoryStorage () {
  const values = new Map()
  return {
    get: key => values.get(key),
    set: (key, value) => values.set(key, value),
    delete: key => values.delete(key),
    values,
  }
}

const snapshot = {
  v: 1,
  now: 1000,
  unit: 'kg',
  ready: null,
  active: {
    id: 'w1',
    name: 'Push',
    entries: [{ id: 'bench', name: 'Bench', mode: 'reps', sets: [{ sid: 's1', w: 60, r: 8 }] }],
  },
}

test('state, sequence, clock and outbox survive a relaunch', () => {
  const storage = memoryStorage()
  let store = createStore(storage)
  const state = C.applySnapshot(store.state, C.parseSnapshot(snapshot), 1000)
  const [next, ev] = C.tick(state, { ei: 0, si: 0, w: 62.5, r: 8, at: 2000, id: store.nextEventId(2000) })
  store.noteClock(2000, 1800)
  assert.equal(store.commit(next, ev), true)
  assert.equal(store.outbox[0].seq, 1)
  assert.equal(store.outbox[0].off, 200)

  store = createStore(storage)
  assert.equal(store.state.workout.entries[0].sets[0].done, true)
  assert.equal(store.outbox[0].id, ev.id)
  assert.equal(store.meta.eventSeq, 1)
  assert.equal(store.off, 200)
})

test('accepted ids leave the outbox, unknown ids do not change it', () => {
  const storage = memoryStorage()
  const store = createStore(storage)
  store.commit(store.state, { id: 'e1', type: 'finish', wid: 'w1', at: 1 })
  store.settle(['unknown'])
  assert.deepEqual(store.outbox.map(e => e.id), ['e1'])
  store.settle(['e1'])
  assert.deepEqual(createStore(storage).outbox, [])
})

test('pairing normalizes the server and never keeps an empty token', () => {
  const storage = memoryStorage()
  const store = createStore(storage)
  assert.equal(store.setPair({ server: 'gym.example.com/', token: 'ogw_x', id: 'a', name: 'Watch' }), true)
  assert.equal(store.pair.server, 'https://gym.example.com')
  assert.equal(store.setPair({ server: 'gym.example.com', token: '' }), false)
  store.setPair(null)
  assert.equal(createStore(storage).pair, null)
})

test('a full outbox blocks new events rather than dropping old ones', () => {
  const storage = memoryStorage()
  const store = createStore(storage)
  for (let i = 0; i < C.OUTBOX_MAX; i++) {
    store.commit(store.state, { id: 'e' + i, type: 'setDone', wid: 'w1', at: i })
  }
  const before = store.outbox.slice()
  assert.equal(store.full(), true)
  assert.equal(store.commit(store.state, { id: 'new', type: 'setDone', wid: 'w1', at: 999 }), false)
  assert.deepEqual(store.outbox, before)
})

test('malformed JSON and old-firmware undefined become a clean state', () => {
  const storage = memoryStorage()
  storage.set(KEYS.state, '{broken')
  storage.set(KEYS.outbox, 'undefined')
  storage.set(KEYS.meta, '{broken')
  const store = createStore(storage)
  assert.deepEqual(store.state, C.emptyState())
  assert.deepEqual(store.outbox, [])
  assert.equal(typeof store.meta.installationId, 'string')
})

test('a failed outbox write does not pretend the set was queued', () => {
  const storage = memoryStorage()
  const store = createStore(storage)
  const next = C.applySnapshot(store.state, C.parseSnapshot(snapshot), 1000)
  const [done] = C.tick(next, { ei: 0, si: 0, w: 60, r: 8, at: 2, id: 'e1' })
  storage.set = (key, value) => {
    if (key === KEYS.outbox) throw new Error('full')
    return storage.values.set(key, value)
  }
  assert.equal(store.commit(done, { id: 'e1', type: 'finish', wid: 'w1', at: 1 }), false)
  assert.equal(store.outbox.length, 0)
  assert.equal(store.state.workout, null)
  assert.equal(createStore(storage).state.workout, null)
})

test('one exchange applies a paired snapshot immediately', async () => {
  const store = createStore(memoryStorage())
  store.setPair({ server: 'https://gym.example.com', token: 'ogw_test' })
  store.commit(store.state, { id: 'e1', type: 'watchStatus', health: 'off', at: 1 })
  const result = await exchange(store, async options => {
    assert.equal(options.method, 'POST')
    assert.deepEqual(JSON.parse(options.data).events.map(e => e.id), ['e1'])
    return { code: 200, data: { accepted: ['e1'], json: JSON.stringify(snapshot), at: 10 } }
  })
  assert.equal(result.ok, true)
  assert.equal(store.state.workout.id, 'w1')
  assert.deepEqual(store.outbox, [])
})
