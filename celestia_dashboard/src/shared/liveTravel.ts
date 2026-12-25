import { z } from 'zod'
import { referenceCreatedSchema } from './references.js'

const brDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' })
const date = z.string().date()
const iata = z.string().regex(/^[A-Z]{3}$/)
const count = z.number().int().min(1).max(9)
const minors = z.number().int().min(0).max(8)
const cabin = z.enum(['economy', 'premium', 'business'])
const party = { adults: count, children: minors, infants: minors }
const nights = (start: string, end: string) => (Date.parse(end) - Date.parse(start)) / 86_400_000

export const liveRequestSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('flights'), origin: iata, destination: iata,
    depart: date, returnDate: date.nullable(), cabin, ...party,
    direct: z.boolean(), sort: z.enum(['best', 'cheapest', 'fastest']),
  }).strict(),
  z.object({
    kind: z.literal('hotels'),
    place: z.string().trim().min(2).max(100).regex(/^[\p{L}\p{M}0-9 .,'’()\-]+$/u).regex(/\p{L}/u),
    country: z.string().regex(/^[A-Z]{2}$/),
    checkIn: date, checkOut: date, adults: count, rooms: count,
  }).strict(),
]).refine(r => {
  const today = brDay.format(new Date())
  if (r.kind === 'flights') {
    return r.depart >= today && (!r.returnDate || r.returnDate >= r.depart)
      && r.origin !== r.destination && r.adults + r.children + r.infants <= 9 && r.infants <= r.adults
  }
  const duration = nights(r.checkIn, r.checkOut)
  return r.checkIn >= today && duration >= 1 && duration <= 90 && r.rooms <= r.adults
})
export type LiveRequest = z.infer<typeof liveRequestSchema>

// A source can supply a deep link, never a general redirect or a third-party checkout.
function sourceLink(kind: 'flights' | 'hotels') {
  return z.string().nullable().transform(value => {
    if (!value || value.length > 8192) return null
    try {
      const u = new URL(value)
      if (u.protocol !== 'https:' || u.username || u.password || u.port || u.hash) return null
      const ok = kind === 'flights'
        ? u.hostname === 'www.google.com' && /^\/travel\/flights\/?$/.test(u.pathname)
        : u.hostname === 'www.booking.com' && /^\/hotel\/[a-z]{2}\/[\w.-]+\.html$/.test(u.pathname)
      return ok ? u.href : null
    } catch { return null }
  })
}

const short = z.string().max(180)
const money = z.number().positive().max(1e12)
const price = { currency: z.literal('BRL'), total: money, fetchedAt: z.string().datetime({ offset: true }) }
const localTime = z.string().regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?$/).refine(s => Number.isFinite(Date.parse(s + 'Z')))
const segment = z.object({
  origin: iata, destination: iata, departLocal: localTime, arriveLocal: localTime,
  airline: short, airlineName: short, flightNumber: short,
})
const baggage = z.number().int().nonnegative().nullable()
const leg = z.object({
  durationMinutes: z.number().int().positive(), stops: z.number().int().nonnegative(),
  carryOn: baggage, checked: baggage, segments: z.array(segment).min(1).max(4),
}).refine(l => l.stops === l.segments.length - 1 && l.segments.every((s, i) =>
  s.origin !== s.destination && (i === 0 || l.segments[i - 1].destination === s.origin)))
const flight = z.object({
  source: z.literal('google_flights'), sourceUrl: sourceLink('flights'),
  ...price, ...party, cabin, legs: z.array(leg).min(1).max(2),
})
const hotel = z.object({
  source: z.literal('booking'), sourceUrl: sourceLink('hotels'), ...price, name: short.min(1), area: short,
  stars: z.number().positive().max(5).nullable(), rating: z.number().positive().max(10).nullable(),
  reviews: z.number().int().nonnegative().nullable(), nightly: money, nights: z.number().int().min(1).max(90),
  fees: z.number().finite().nonnegative().nullable(), freeCancellation: z.boolean().nullable(),
  cancelBefore: date.nullable(), room: short.nullable(), verified: z.boolean(), sponsored: z.boolean(),
}).refine(h => (h.fees ?? 0) <= h.total && (!h.cancelBefore || h.freeCancellation && h.verified)
  && Math.abs(h.nightly - h.total / h.nights) < 0.011)
export type LiveFlight = z.infer<typeof flight>
export type LiveHotel = z.infer<typeof hotel>

export const liveJobSchema = referenceCreatedSchema.extend({
  request: liveRequestSchema, flights: z.array(flight).max(12), hotels: z.array(hotel).max(10),
}).refine(({ request: q, flights, hotels }) => {
  if (q.kind === 'hotels') {
    return !flights.length && hotels.every(h => h.nights === nights(q.checkIn, q.checkOut))
  }
  return !hotels.length && flights.every(f => f.adults === q.adults && f.children === q.children
    && f.infants === q.infants && f.cabin === q.cabin && f.legs.length === (q.returnDate ? 2 : 1)
    && f.legs.every((l, i) => (!q.direct || !l.stops)
      && l.segments[0].origin === (i ? q.destination : q.origin)
      && l.segments[l.segments.length - 1].destination === (i ? q.origin : q.destination)
      && l.segments[0].departLocal.slice(0, 10) === (i ? q.returnDate : q.depart)))
})
export type LiveJob = z.infer<typeof liveJobSchema>
