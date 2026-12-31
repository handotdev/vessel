import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { test } from 'node:test'
import { webResponse } from '../packages/blessjs/src/responses.mjs'

// Separate the response flags from close. Node can set destroyed or
// writableEnded while a Web stream read or a drain callback is queued.
function fixture(backpressure = false) {
  const out = Object.assign(new EventEmitter(), {
    setHeader() {},
    hasHeader() { return false },
    writes: 0,
    write() {
      this.headersSent = true
      this.writes++
      this.emit('write')
      return !backpressure
    },
    end() { this.writableEnded = true }
  })
  const state = { cancelled: 0, status: null }
  const body = new ReadableStream({
    start(c) { state.producer = c },
    cancel() { state.cancelled++ }
  })
  const reply = webResponse({ method:'GET', headers:{} }, out, new Response(body), status => {
    state.status = status
  })
  return { out, state, body, reply }
}

for (const flag of ['destroyed', 'writableEnded']) {
  test('cancel a pending API stream if a read resolves after ' + flag + ' but before close', async () => {
    const { out, state, body, reply } = fixture()
    out[flag] = true
    state.producer.enqueue(new Uint8Array(0))
    await reply
    out.emit('close')
    assert.equal(state.cancelled, 1)
    assert.equal(state.status, null)
    assert.equal(out.writes, 0)
    assert.equal(body.locked, false)
    assert.equal(out.listenerCount('close'), 0)
  })
}

test('cancel a blocked API stream when drain wins the race with close', async () => {
  const { out, state, body, reply } = fixture(true)
  const written = once(out, 'write')
  state.producer.enqueue(Uint8Array.of(1))
  await written
  out.destroyed = true
  out.emit('drain')
  await reply
  out.emit('close')
  assert.equal(state.cancelled, 1)
  assert.equal(state.status, 200)
  assert.equal(out.writes, 1)
  assert.equal(body.locked, false)
  assert.equal(out.listenerCount('drain'), 0)
  assert.equal(out.listenerCount('close'), 0)
})

test('close wakes a blocked API stream, while successful completion leaves its producer alone', async () => {
  for (const closed of [true, false]) {
    const { out, state, body, reply } = fixture(true)
    const written = once(out, 'write')
    state.producer.enqueue(Uint8Array.of(1))
    await written
    if (closed) {
      out.destroyed = true
      out.emit('close')
    } else {
      state.producer.close()
      out.emit('drain')
    }
    await reply
    assert.equal(state.cancelled, Number(closed))
    assert.equal(Boolean(out.writableEnded), !closed)
    assert.equal(body.locked, false)
    assert.equal(out.listenerCount('drain'), 0)
    assert.equal(out.listenerCount('close'), 0)
  }
})
