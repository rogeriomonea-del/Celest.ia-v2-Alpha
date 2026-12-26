import { createHmac } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET as references } from '../api/engine/references'
import { GET } from '../api/engine/status'
import { GET as live, POST as create } from '../api/engine/live'

const remote = vi.fn<typeof fetch>()
const endpoint = 'https://example.test/api/engine/status'
const internal = 'http://celestia-motor:8000'
const sources = [{ source: 'booking', state: 'available' }]
const state = { mockMode: false, sources }
const publicState = { enabled: true, available: true, mock: false, sources }
const offline = { enabled: false, available: false, mock: false, sources: [] }
const headers = { Authorization: 'Bearer browser', 'X-Celestia-User': 'untrusted' }

beforeEach(() => {
  vi.stubGlobal('fetch', remote)
  vi.stubEnv('APP_ENV', 'production')
  vi.stubEnv('VITE_SUPABASE_URL', 'https://auth.test')
  vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon')
  vi.stubEnv('ENGINE_URL', internal)
  vi.stubEnv('ENGINE_API_KEY', 'engine-test')
  vi.stubEnv('ENGINE_USER_HMAC_KEY', 'pseudonym-test')
})
afterEach(() => { remote.mockReset(); vi.unstubAllEnvs(); vi.unstubAllGlobals() })

describe('Motor privado no VPS', () => {
  it('publishes only allowlisted fields, never credentials, configuration or logs', async () => {
    remote.mockResolvedValueOnce(Response.json({ ...state, firecrawl: true, apiKey: 'private', agentLog: ['log'] }))
    const response = await GET(new Request(endpoint))
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual(publicState)
    expect(remote).toHaveBeenCalledTimes(1)
    expect(remote).toHaveBeenCalledWith(internal + '/api/status', expect.objectContaining({
      redirect: 'error', headers: { Authorization: 'Bearer engine-test' },
    }))
  })

  it('resolves a private quota only from the verified Supabase user', async () => {
    const quota = { used: 1, limit: 6, resetsAt: '2030-01-03T00:00:00-03:00' }
    remote.mockResolvedValueOnce(Response.json(state))
      .mockResolvedValueOnce(Response.json({ id: 'user' }))
      .mockResolvedValueOnce(Response.json({ ...quota, owner: 'private' }))
    const response = await GET(new Request(endpoint, { headers }))
    expect(await response.json()).toEqual({ ...publicState, quota })
    const [url, options] = remote.mock.calls[2]
    expect(url).toBe(internal + '/api/quota')
    expect(options?.headers).toEqual({
      Authorization: 'Bearer engine-test',
      'X-Celestia-User': createHmac('sha256', 'pseudonym-test').update('user').digest('hex'),
    })
  })

  it('rejects a tampered address, public engines or shared secrets in production', async () => {
    for (const address of [internal + '/redirect', internal + '@other.test', 'http://celestia-motor:80',
      'http://localhost:8000', 'https://engine.test', 'http://celestia-motor.test:8000']) {
      vi.stubEnv('ENGINE_URL', address)
      expect(await (await GET(new Request(endpoint))).json()).toEqual(offline)
    }
    vi.stubEnv('ENGINE_URL', internal)
    vi.stubEnv('ENGINE_USER_HMAC_KEY', 'engine-test')
    expect(await (await GET(new Request(endpoint))).json()).toEqual(offline)
    expect(remote).not.toHaveBeenCalled()
  })

  it('handles unavailable, malformed and test-only engines without disabling the site', async () => {
    remote.mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ mockMode: false }))
      .mockResolvedValueOnce(Response.json({ ...state, mockMode: true }))
    for (let i = 0; i < 4; i++) expect(await (await GET(new Request(endpoint))).json()).toEqual(offline)
    remote.mockResolvedValueOnce(Response.json({ ...state, mockMode: true }))
    expect(await (await live(new Request(endpoint))).json()).toEqual({ enabled: false })
    vi.stubEnv('APP_ENV', 'test')
    remote.mockResolvedValueOnce(Response.json({ ...state, mockMode: true }))
    expect(await (await GET(new Request(endpoint))).json()).toEqual({ ...publicState, mock: true })
  })

  it('enables only the panels with usable sources on the VPS', async () => {
    remote.mockImplementation(async () => Response.json(state))
    expect(await (await live(new Request(endpoint))).json()).toEqual({ enabled: true })
    expect(await (await references(new Request(endpoint))).json()).toEqual({ enabled: false })
    remote.mockResolvedValueOnce(Response.json({ mockMode: false, sources: [{ source: 'google_flights', state: 'paused' }] }))
    expect(await (await live(new Request(endpoint))).json()).toEqual({ enabled: false })
  })

  it('prevents creating queries against a mock engine in production even after login', async () => {
    remote.mockResolvedValueOnce(Response.json({ id: 'user' }))
      .mockResolvedValueOnce(Response.json({ ...state, mockMode: true }))
    const body = { kind: 'hotels', place: 'Orlando', country: 'US', checkIn: '2030-02-01', checkOut: '2030-02-02', adults: 1, rooms: 1 }
    const response = await create(new Request(endpoint, { method: 'POST', headers, body: JSON.stringify(body) }))
    expect(response.status).toBe(503)
    expect(remote).toHaveBeenCalledTimes(2)
  })
})
