import type { Flight, SearchParams, SortKey } from '../../types'
import { addDays, startOfDay, toISODate } from '../../utils/dates'

const cabins = { economy: 'Econômica', premium: 'Premium Economy', business: 'Executiva' }
const skyCabins = { economy: 'economy', premium: 'premiumeconomy', business: 'business' }

export function dateLabel(date: Date): string {
  return date.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })
}

/** Use calendar arithmetic at the origin. DST can make a day 23 or 25 hours. */
export function moveTrip(query: SearchParams, offset: number): SearchParams {
  return {
    ...query,
    departDate: query.departDate && addDays(query.departDate, offset),
    returnDate: query.tripType === 'roundtrip' && query.returnDate ? addDays(query.returnDate, offset) : null,
  }
}

export function searchKey(q: SearchParams): string {
  const { adults, children, infants } = q.passengers
  return [
    q.origin.code, q.destination.code, q.cabin, q.tripType, adults, children, infants,
    q.departDate && toISODate(q.departDate), q.returnDate && toISODate(q.returnDate),
  ].join('|')
}

export function tripDescription(q: SearchParams): string {
  const { adults, children, infants } = q.passengers
  const group = [
    adults === 1 ? '1 adulto' : adults + ' adultos',
    children && (children === 1 ? '1 criança' : children + ' crianças'),
    infants && (infants === 1 ? '1 bebê no colo' : infants + ' bebês no colo'),
  ].filter(Boolean).join(', ')
  const when = [q.departDate?.toLocaleDateString('pt-BR'), q.returnDate?.toLocaleDateString('pt-BR')]
    .filter(Boolean).join(' a ')
  return [q.origin.code + ' → ' + q.destination.code, when, cabins[q.cabin], group].join(' · ')
}

export function skyLinks(q: SearchParams, sort: SortKey, direct: boolean, now = new Date()) {
  const { adults, children, infants } = q.passengers
  const { departDate, returnDate } = q
  const back = q.tripType === 'roundtrip' ? returnDate : null
  if (!departDate || !Number.isFinite(+departDate) || departDate < startOfDay(now)
      || (q.tripType === 'roundtrip' && (!back || !Number.isFinite(+back) || back < departDate))
      || ![q.origin.code, q.destination.code].every(code => /^[A-Z]{3}$/.test(code))
      || q.origin.code === q.destination.code || !Number.isInteger(adults) || adults < 1 || adults > 9
      || children !== 0 || infants !== 0) return null

  // Only flight search fields leave the site when the traveller follows a link.
  const common = {
    origin: q.origin.code, destination: q.destination.code,
    market: 'BR', locale: 'pt-BR', currency: 'BRL', adultsv2: String(adults),
    preferDirects: String(direct),
  }
  const partnerId = import.meta.env.VITE_SKYSCANNER_MEDIA_PARTNER_ID?.trim()
  if (!partnerId || !/^\d+$/.test(partnerId)) {
    // Public landing pages. Never borrow the affiliate ID from another app.
    const pair = q.origin.code.toLowerCase() + '/' + q.destination.code.toLowerCase() + '/'
    const base = 'https://www.skyscanner.com.br/transport/flights/' + pair
    const dateCode = (date: Date) => toISODate(date).replace(/-/g, '').slice(2)
    const dates = dateCode(departDate) + '/' + (back ? dateCode(back) + '/' : '')
    const filters = new URLSearchParams({
      adultsv2: String(adults), cabinclass: skyCabins[q.cabin], rtn: back ? '1' : '0',
      preferdirects: String(direct), outboundaltsenabled: 'false', inboundaltsenabled: 'false',
      currency: 'BRL',
    })
    if (sort !== 'best') filters.set('sortby', sort)
    const calendar = new URLSearchParams(filters)
    calendar.delete('sortby')
    calendar.set('oym', dateCode(departDate).slice(0, 4))
    calendar.set('selectedoday', dateCode(departDate).slice(4))
    if (back) {
      calendar.set('iym', dateCode(back).slice(0, 4))
      calendar.set('selectediday', dateCode(back).slice(4))
    }
    return {
      day: base + dates + '?' + filters,
      month: adults === 1 && q.cabin === 'economy' ? base + '?' + calendar : null,
    }
  }
  const base = 'https://skyscanner.net/g/referrals/v1/flights/'
  const day = new URLSearchParams({
    ...common, mediaPartnerId: partnerId, cabinclass: skyCabins[q.cabin], outboundDate: toISODate(departDate),
    outboundaltsenabled: 'false', inboundaltsenabled: 'false',
  })
  if (back) day.set('inboundDate', toISODate(back))
  if (sort !== 'best') day.set('sortby', sort)
  const month = new URLSearchParams({
    ...common, mediaPartnerId: partnerId, oym: toISODate(departDate).slice(0, 7), rtn: back ? '1' : '0',
    selectedoday: String(departDate.getDate()),
  })
  if (back) {
    month.set('iym', toISODate(back).slice(0, 7))
    month.set('selectediday', String(back.getDate()))
  }
  return {
    day: base + 'day-view/?' + day,
    month: adults === 1 && q.cabin === 'economy' ? base + 'calendar-month-view/?' + month : null,
  }
}

export interface CheckedFare {
  key: string
  total: number
  currency: string
  checkedAt: number
  expiresAt: number
}

/** Only retain a summary of a real response. Never order unlike currencies. */
export function rememberFare(
  previous: CheckedFare[], query: SearchParams, offers: Flight[], live: boolean, searchedAt: string,
): CheckedFare[] {
  const key = searchKey(query)
  const checkedAt = Date.parse(searchedAt)
  const next = previous.filter(row => row.key !== key)
  if (!live || !Number.isFinite(checkedAt)) return next
  const valid = offers.filter(o =>
    Number.isFinite(o.totalPrice) && o.totalPrice > 0 && /^[A-Z]{3}$/.test(o.currency)
    && Date.parse(o.expiresAt) > checkedAt)
  if (!valid.length || new Set(valid.map(o => o.currency)).size !== 1) return next
  const best = valid.reduce((a, b) => a.totalPrice <= b.totalPrice ? a : b)
  return [...next.slice(-20), {
    key, total: best.totalPrice, currency: best.currency, checkedAt,
    expiresAt: Math.min(Date.parse(best.expiresAt), checkedAt + 30 * 60_000),
  }]
}
