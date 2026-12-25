import { createHmac } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET, POST, DELETE, PUT } from '../api/engine/references.js'

const remote = vi.fn<typeof fetch>()
const endpoint = 'https://celestia.test/api/engine/references'
const engine = 'https://engine.test/api/jobs/references'
const jobId = 'ab-C_123'
const auth = { Authorization: 'Bearer browser-token', 'X-Celestia-User': 'spoofed', Cookie: 'private' }
const trip = { origin: 'GRU', destination: 'MCO', depart: '2099-02-28', cabin: 'business' }
const row = { ...trip, source: 'copa', priceBrl: 123.45, fetchedAt: '2026-02-01T13:00:00-03:00', sourceUrl: 'https://shopping.copaair.com/' }
const job = { jobId, status: 'done', rows: [row], blocked: ['gol'] }

function create(body: unknown = trip) {
  return POST(new Request(endpoint, { method: 'POST', headers: auth, body: JSON.stringify(body) }))
}
function poll(query = '?jobId=' + jobId) {
  return GET(new Request(endpoint + query, { headers: auth }))
}

// Exercise the real Supabase SDK, mocking only the network.
function signedIn() {
  remote.mockResolvedValueOnce(Response.json({ id: 'verified-user' }))
}

beforeEach(() => {
  vi.stubGlobal('fetch', remote)
  vi.stubEnv('VITE_SUPABASE_URL', 'https://auth.test')
  vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon')
  vi.stubEnv('ENGINE_URL', 'https://engine.test/')
  vi.stubEnv('ENGINE_API_KEY', 'engine-secret')
  vi.stubEnv('ENGINE_USER_HMAC_KEY', 'hmac-secret')
})
afterEach(() => {
  remote.mockReset()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('/api/engine/references', () => {
  it('exposes only a local configuration flag and fails closed', async () => {
    const flag = () => GET(new Request(endpoint)).then(r => r.json())
    expect(await flag()).toEqual({ enabled: true })
    for (const url of ['http://engine.test', 'https://user@engine.test', 'http://localhost:9000', 'invalid']) {
      vi.stubEnv('ENGINE_URL', url)
      expect(await flag()).toEqual({ enabled: false })
    }
    vi.stubEnv('NODE_ENV', 'development')
    vi.stubEnv('ENGINE_URL', 'http://localhost:9000')
    expect(await flag()).toEqual({ enabled: true })
    vi.stubEnv('ENGINE_USER_HMAC_KEY', '')
    expect(await flag()).toEqual({ enabled: false })
    expect((await create()).status).toBe(503)
    expect(remote).not.toHaveBeenCalled()
  })

  it('requires a valid Supabase session for private operations', async () => {
    expect((await GET(new Request(endpoint + '?jobId=x'))).status).toBe(401)
    expect(remote).not.toHaveBeenCalled()
    remote.mockResolvedValueOnce(Response.json({ message: 'sensitive failure' }, { status: 401 }))
    const response = await create()
    expect(response.status).toBe(401)
    expect(await response.json()).toMatchObject({ error: { code: 'login_required' } })
    expect(remote).toHaveBeenCalledTimes(1)
  })

  it('rejects invalid trips and ambiguous or unsafe identifiers before making requests', async () => {
    for (const diff of [{ destination: 'GRU' }, { origin: 'SP' }, { depart: '2099-02-29' }, { depart: '2000-01-01' },
      { cabin: 'first' }, { userId: 'other-user' }]) expect((await create({ ...trip, ...diff })).status).toBe(400)
    for (const id of ['', '../admin', 'a&jobId=b', 'a%2Ffoo']) expect((await poll('?jobId=' + id)).status).toBe(400)
    expect((await DELETE(new Request(endpoint, { method: 'DELETE', headers: auth }))).status).toBe(400)
    expect(PUT(new Request(endpoint)).status).toBe(405)
    expect(remote).not.toHaveBeenCalled()
  })

  it('sends the browser token only to Auth, and a keyed user digest only to the engine', async () => {
    signedIn()
    remote.mockResolvedValueOnce(Response.json({ jobId, status: 'queued', debug: 'private' }, { status: 202 }))
    const response = await create({ ...trip, origin: 'gru' })
    expect(response.status).toBe(202)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({ jobId, status: 'queued' })
    const [[url, check], [target, submit]] = remote.mock.calls
    expect(url).toBe('https://auth.test/auth/v1/user')
    expect(new Headers(check?.headers).get('authorization')).toBe(auth.Authorization)
    for (const options of [check, submit]) expect(options).toMatchObject({ redirect: 'error', signal: expect.any(AbortSignal) })
    expect(target).toBe(engine)
    expect(submit?.body).toBe(JSON.stringify(trip))
    expect(submit?.headers).toEqual({
      'Content-Type': 'application/json', Authorization: 'Bearer engine-secret',
      'X-Celestia-User': createHmac('sha256', 'hmac-secret').update('verified-user').digest('hex'),
    })
  })

  it('polls the requested job, discards extra fields and supports cancellation', async () => {
    signedIn()
    remote.mockResolvedValueOnce(Response.json({ ...job, rows: [{ ...row, private: 'discard' }], token: 'discard' }))
    expect(await (await poll()).json()).toEqual(job)
    signedIn()
    remote.mockResolvedValueOnce(new Response(null, { status: 204 }))
    const response = await DELETE(new Request(endpoint + '?jobId=' + jobId, { method: 'DELETE', headers: auth }))
    expect(response.status).toBe(204)
    expect(response.headers.get('cache-control')).toBe('no-store')
    for (const [i, method] of [[1, 'GET'], [3, 'DELETE']] as const) {
      expect(remote.mock.calls[i][0]).toBe(engine + '/' + jobId)
      expect(remote.mock.calls[i][1]?.method).toBe(method)
    }
  })

  it('removes unsafe links, including links to a different source', async () => {
    for (const sourceUrl of ['javascript:alert(1)', 'http://copaair.com', 'https://copaair.com.evil.test',
      'https://ev il.test', 'https://user@copaair.com', 'https://latamairlines.com', 'https://copaair.com:444']) {
      signedIn()
      remote.mockResolvedValueOnce(Response.json({ ...job, rows: [{ ...row, sourceUrl }] }))
      expect(await (await poll()).json()).toEqual({ ...job, rows: [{ ...row, sourceUrl: null }] })
    }
  })

  it('accepts Google Flights only at its dedicated host and path, with optional query parameters', async () => {
    const base = 'https://www.google.com/travel/flights'
    const valid = [base, base + '?q=GRU%20MCO&hl=pt-BR&curr=BRL']
    const invalid = [
      'https://google.com/travel/flights', 'https://maps.google.com/travel/flights',
      'https://sub.www.google.com/travel/flights', 'https://www.google.com.evil.test/travel/flights',
      'https://www.google.com/url?q=example', 'http://www.google.com/travel/flights',
      base + '/search', base + '#fragment', base + '/../../other',
    ]
    for (const sourceUrl of [...valid, ...invalid]) {
      signedIn()
      const entry = { ...row, source: 'google_flights', sourceUrl }
      remote.mockResolvedValueOnce(Response.json({ ...job, rows: [entry] }))
      expect(await (await poll()).json()).toEqual({
        ...job, rows: [{ ...entry, sourceUrl: valid.includes(sourceUrl) ? sourceUrl : null }],
      })
    }
  })

  it('rejects mismatched jobs, invalid timestamps, inconsistent cabins and invalid prices', async () => {
    for (const diff of [{ jobId: 'different' }, { rows: [{ ...row, fetchedAt: '2026-01-01T00:00:00' }] },
      { rows: [{ ...row, source: 'skyscanner' }] }, { rows: [{ ...row, priceBrl: -1 }] }]) {
      signedIn()
      remote.mockResolvedValueOnce(Response.json({ ...job, ...diff }))
      expect((await poll()).status).toBe(503)
    }
  })

  it.each([[429, 429], [404, 404], [422, 400], [401, 503], [503, 503], [302, 503]])(
    'maps engine HTTP %s to %s without echoing internal details', async (status, mapped) => {
      signedIn()
      remote.mockResolvedValueOnce(new Response('private stack trace', { status }))
      const response = await poll()
      expect(response.status).toBe(mapped)
      expect(response.headers.get('cache-control')).toBe('no-store')
      expect(await response.text()).not.toContain('private')
    },
  )

  it('handles timeouts without passing details to the browser', async () => {
    signedIn()
    remote.mockRejectedValueOnce(new Error('timeout with sensitive token'))
    const response = await poll()
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ error: { code: 'engine_unavailable' } })
  })
})
