// A local watch mailbox for simulator checks. It implements only the two routes the watch calls
// and evolves its demo snapshot as sets arrive.
import http from 'node:http'

const port = Number(process.env.FAKE_RELAY_PORT) || 18080
const token = 'ogw_demo'
const started = Date.now() - 10 * 60 * 1000

const snapshot = {
  v: 1,
  now: Date.now(),
  unit: 'kg',
  restSec: 30,
  ready: {
    today: {
      routineIds: ['demo-push'],
      name: 'Push day',
      entries: [
        { id: 'bench', name: 'Bench press', mode: 'reps', unit: 'kg', step: 2.5, sets: [{ sid: 'r1', w: 60, r: 8 }] },
      ],
    },
    others: [
      {
        routineIds: ['demo-lower'],
        name: 'Lower body',
        entries: [
          { id: 'squat', name: 'Squat', mode: 'reps', unit: 'kg', step: 2.5, sets: [{ sid: 'r2', w: 100, r: 5 }] },
        ],
      },
    ],
  },
  active: {
    id: 'w-demo',
    name: 'Push day',
    unit: 'kg',
    cur: 0,
    restSec: 30,
    start: started,
    entries: [
      {
        id: 'bench',
        name: 'Bench press',
        mode: 'reps',
        unit: 'kg',
        step: 2.5,
        sets: [
          { sid: 's1', w: 60, r: 8, done: false },
          { sid: 's2', w: 60, r: 8, done: false },
        ],
      },
      {
        id: 'fly',
        name: 'Cable fly',
        mode: 'reps',
        unit: 'kg',
        step: 2.5,
        sets: [{ sid: 's3', w: 20, r: 10, done: false }],
      },
    ],
  },
  settings: { restHaptics: true, lang: 'en-US' },
  streak: { weeks: 4, thisWeekDone: true },
}

function send (res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(value))
}

async function body (req) {
  let text = ''
  for await (const chunk of req) text += chunk
  if (!text) return {}
  try { return JSON.parse(text) } catch { return {} }
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'POST' && req.url === '/api/watch/redeem') {
    const input = await body(req)
    if (String(input.code || '').replace(/[^A-Za-z0-9]/g, '') !== 'AAAABBBBCCCC') {
      return send(res, 400, { error: 'invalid or expired code' })
    }
    return send(res, 200, { token, id: 'demo-link', name: 'Demo lifter' })
  }

  if (req.method === 'POST' && req.url === '/api/watch/box') {
    if (req.headers.authorization !== 'Bearer ' + token) {
      return send(res, 401, { error: 'not paired' })
    }
    const input = await body(req)
    const accepted = []
    for (const ev of Array.isArray(input.events) ? input.events : []) {
      if (!ev || typeof ev.id !== 'string') continue
      accepted.push(ev.id)
      if (ev.type === 'setDone') {
        const entry = snapshot.active && snapshot.active.entries.find(e => e.id === ev.exId)
        const row = entry && entry.sets.find(s => ev.sid ? s.sid === ev.sid : false)
        if (row) {
          row.done = true
          row.at = Number(ev.at) || Date.now()
          if (ev.w != null) row.w = ev.w
          if (ev.r != null) row.r = ev.r
        }
        snapshot.now = Date.now()
      }
      if (ev.type === 'finish' || ev.type === 'discard') snapshot.active = null
      console.log(ev.type, ev.id)
    }
    snapshot.now = Date.now()
    return send(res, 200, { accepted, json: JSON.stringify(snapshot), at: Date.now() })
  }

  send(res, 404, { error: 'not found' })
})

server.listen(port, '0.0.0.0', () => {
  console.log('Fake openGym relay on http://0.0.0.0:' + port)
  console.log('Pairing code: AAAA-BBBB-CCCC')
})
