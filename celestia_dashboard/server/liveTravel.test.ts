import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET, POST, DELETE } from '../api/engine/live'
import { liveJobSchema, liveRequestSchema } from '../src/shared/liveTravel'

const url = 'https://site.test/api/engine/live'
const headers = { Authorization: 'Bearer user-session' }
const stay = { kind: 'hotels', place: 'Orlando', country: 'US', checkIn: '2030-02-10', checkOut: '2030-02-17', adults: 2, rooms: 1 }
const trip = {
  kind: 'flights', origin: 'GRU', destination: 'MCO', depart: '2030-02-10', returnDate: null,
  adults: 2, children: 1, infants: 1, direct: true, cabin: 'business', sort: 'best',
}
const hotel = {
  source: 'booking', currency: 'BRL', name: 'Hotel', total: 700, nights: 7, nightly: 100, fees: 50,
  cancelBefore: null, room: null, area: 'Orlando', stars: null, rating: 8.7, reviews: 50,
  freeCancellation: false, verified: false, sponsored: false, fetchedAt: '2029-12-15T12:00:00Z',
  sourceUrl: 'https://www.booking.com/hotel/us/example.html?checkin=2030-02-10',
}
const result = { jobId: 'abc', status: 'done', request: stay, hotels: [hotel], flights: [] }
const remote = vi.fn<typeof fetch>()
const login = () => remote.mockResolvedValueOnce(Response.json({ id: 'travel-user' }))
const submit = (data: unknown) => POST(new Request(url, { headers, method: 'POST', body: JSON.stringify(data) }))

beforeEach(() => {
  vi.stubGlobal('fetch', remote)
  vi.stubEnv('VITE_SUPABASE_URL', 'https://auth.test')
  vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon')
  vi.stubEnv('ENGINE_URL', 'https://engine.test')
  vi.stubEnv('ENGINE_API_KEY', 'engine-test')
  vi.stubEnv('ENGINE_USER_HMAC_KEY', 'hmac-test')
})
afterEach(() => { remote.mockReset(); vi.unstubAllEnvs(); vi.unstubAllGlobals() })

describe('Travel bridge', () => {
  it('forwards only validated queries and requires authentication', async () => {
    expect((await GET(new Request(url + '?jobId=abc'))).status).toBe(401)
    for (const body of [
      { ...trip, children: 8 }, { ...trip, infants: 3 }, { ...trip, direct: 1 },
      { ...trip, returnDate: '2030-01-01' }, { ...stay, place: 'https://test.com' },
      { ...stay, rooms: 3 }, { ...stay, checkOut: '2030-05-31' }, { ...stay, apiKey: 'x' },
    ]) expect((await submit(body)).status).toBe(400)
    expect(remote).not.toHaveBeenCalled()
    for (const body of [stay, trip]) {
      login()
      remote.mockResolvedValueOnce(Response.json({ jobId: 'abc', status: 'queued' }, { status: 202 }))
      const res = await submit(body)
      expect(res.status).toBe(202)
      const [target, req] = remote.mock.calls.at(-1)!
      expect(target).toBe('https://engine.test/api/jobs/live')
      expect(JSON.parse(String(req?.body))).toEqual(body)
      expect(JSON.stringify(req)).not.toContain('user-session')
    }
  })

  it('keeps user-specific results private, strips unexpected fields and cancels', async () => {
    login()
    remote.mockResolvedValueOnce(Response.json({ ...result, debug: 'sensitive', hotels: [{ ...hotel, token: 'x' }] }))
    const res = await GET(new Request(url + '?jobId=abc', { headers }))
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.json()).toEqual(result)
    login()
    remote.mockResolvedValueOnce(new Response(null, { status: 204 }))
    expect((await DELETE(new Request(url + '?jobId=abc', { headers, method: 'DELETE' }))).status).toBe(204)
    expect(remote.mock.calls.at(-1)?.[0]).toBe('https://engine.test/api/jobs/live/abc')
  })

  it('prevents mixing stay durations, sources, currencies and redirects', () => {
    expect(liveRequestSchema.safeParse({ ...stay, place: 'São Paulo' }).success).toBe(true)
    for (const changed of [{ nights: 2, nightly: 350 }, { currency: 'USD' }, { fees: 720 }, { source: 'other' }]) {
      expect(liveJobSchema.safeParse({ ...result, hotels: [{ ...hotel, ...changed }] }).success).toBe(false)
    }
    expect(liveJobSchema.safeParse({ ...result, request: trip }).success).toBe(false)
    for (const bad of ['https://www.booking.com.malicious.test/', 'https://evil@www.booking.com/hotel/us/a.html', 'javascript:bad']) {
      const parsed = liveJobSchema.parse({ ...result, hotels: [{ ...hotel, sourceUrl: bad }] })
      expect(parsed.hotels[0].sourceUrl).toBeNull()
    }
  })
})
