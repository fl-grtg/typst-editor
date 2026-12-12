const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { test } = require('node:test')
const vm = require('node:vm')

function comparison(fetch) {
  const ctx = vm.createContext({ fetch, AbortController })
  vm.runInContext(readFileSync('web/js/features/pdf-compare.js', 'utf8'), ctx)
  return ctx.comparisonRequest
}

test('a superseded compile holds the queue until headers, skipping obsolete selections', async () => {
  const calls = []
  let finish
  const request = comparison((url, { signal }) => {
    calls.push(url)
    if (url === 'old') return new Promise(resolve => { finish = () => resolve(new Response('old')) })
    assert.equal(signal.aborted, false)
    return new Response('pdf')
  })
  const old = {}, skipped = {}
  const first = request('old', old)
  await Promise.resolve()
  old.cancelled = true
  const second = request('skipped', skipped)
  skipped.cancelled = true
  const last = request('latest', {})
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(calls, ['old'])
  finish()
  assert.equal(await first, undefined)
  assert.equal(await second, undefined)
  assert.equal(Buffer.from(await last).toString(), 'pdf')
  assert.deepEqual(calls, ['old', 'latest'])
})

test('PDF errors show compiler details, plain messages or proxy status', async () => {
  const request = comparison(body => new Response(body, { status: 502, statusText: 'Bad Gateway' }))
  await assert.rejects(request('{"detail":{"message":"compile error: bad label"}}', {}), /compile error: bad label/)
  await assert.rejects(request('{"detail":"Version not found"}', {}), /Version not found/)
  await assert.rejects(request('<html>', {}), /Bad Gateway/)
})
