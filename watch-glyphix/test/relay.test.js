import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  boxUrl,
  cleanCode,
  cleanServer,
  clockOffset,
  noteClockSample,
  redeemUrl,
  redeemWatch,
  syncWatch,
} from '../src/common/protocol/relay.js'

test('server addresses become a safe base URL', () => {
  assert.equal(cleanServer(' gym.example.com/ '), 'https://gym.example.com')
  assert.equal(cleanServer('https://gym.example.com/openGym/'), 'https://gym.example.com/openGym')
  assert.equal(cleanServer('not a url'), '')
  assert.equal(redeemUrl('https://gym.example.com'), 'https://gym.example.com/api/watch/redeem')
  assert.equal(boxUrl('https://gym.example.com'), 'https://gym.example.com/api/watch/box')
  assert.equal(cleanCode(' abcd-efgh-ijkl '), 'ABCD-EFGH-IJKL')
})

test('pairing sends the code and stores only the returned watch token', async () => {
  const http = async options => {
    assert.equal(options.url, 'https://gym.example.com/api/watch/redeem')
    assert.deepEqual(options.header, { 'Content-Type': 'application/json' })
    assert.deepEqual(JSON.parse(options.data), { code: 'AAAA-BBBB-CCCC', name: 'Glyphix watch' })
    return { code: 200, data: JSON.stringify({ token: 'ogw_secret', id: 'link1', name: 'Reuben' }) }
  }
  assert.deepEqual(await redeemWatch({
    http,
    server: 'gym.example.com',
    code: 'AAAA-BBBB-CCCC',
  }), {
    ok: true,
    pair: { server: 'https://gym.example.com', token: 'ogw_secret', id: 'link1', name: 'Reuben' },
  })
})

test('pairing failures are distinguishable', async () => {
  assert.equal((await redeemWatch({ http: async () => ({ code: 400 }), server: 'x', code: 'AAAA-BBBB-CCCC' })).kind, 'refused')
  assert.equal((await redeemWatch({ http: async () => { throw new Error('timeout') }, server: 'x', code: 'AAAA-BBBB-CCCC' })).kind, 'away')
  assert.equal((await redeemWatch({ http: async () => ({}), server: '', code: '' })).kind, 'server')
})

test('one box request sends events and returns snapshot plus accepted ids', async () => {
  const pair = { server: 'https://gym.example.com', token: 'ogw_secret' }
  const http = async options => {
    assert.equal(options.url, 'https://gym.example.com/api/watch/box')
    assert.equal(options.header.Authorization, 'Bearer ogw_secret')
    assert.deepEqual(JSON.parse(options.data).events.map(e => e.id), ['e1'])
    return {
      code: 200,
      data: { accepted: ['e1', 7], json: '{"v":1}', at: 10 },
    }
  }
  assert.deepEqual(await syncWatch({ http, pair, events: [{ id: 'e1', type: 'setDone' }] }), {
    ok: true,
    accepted: ['e1'],
    json: '{"v":1}',
    at: 10,
  })
})

test('401 means re-pair, while a lost response means retry', async () => {
  const pair = { server: 'https://gym.example.com', token: 'ogw_old' }
  assert.equal((await syncWatch({ http: async () => ({ code: 401 }), pair, events: [] })).kind, 'unpaired')
  assert.equal((await syncWatch({ http: async () => { throw new Error('timeout') }, pair, events: [] })).kind, 'away')
  assert.equal((await syncWatch({ http: async () => ({ code: 502 }), pair, events: [] })).kind, 'away')
})

test('clock offset uses the smallest recent sample', () => {
  let samples = []
  samples = noteClockSample(samples, 10000, 9000)
  samples = noteClockSample(samples, 21000, 20000)
  samples = noteClockSample(samples, 32000, 31050)
  assert.equal(clockOffset(samples), 950)
  samples = noteClockSample(samples, 40000, 33000)
  assert.equal(clockOffset(samples), 950)
  samples = noteClockSample(samples, 500000, 500000)
  assert.equal(clockOffset(samples), 0)
  samples = noteClockSample(samples, 50000, 50000 + 13 * 3600 * 1000)
  assert.equal(samples.length, 1)
})
