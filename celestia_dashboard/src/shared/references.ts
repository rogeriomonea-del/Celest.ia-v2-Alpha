import { z } from 'zod'

const iata = z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/)
const route = z.object({
  origin: iata,
  destination: iata,
  depart: z.string().date(),
  cabin: z.enum(['economy', 'premium', 'business']),
})
const differentAirports = (r: z.infer<typeof route>) => r.origin !== r.destination
const dayInBrazil = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' })
export const referenceRequestSchema = route.strict().refine(differentAirports)
  .refine(r => r.depart >= dayInBrazil.format(new Date()))
export type ReferenceRequest = z.infer<typeof referenceRequestSchema>

export const referenceJobIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/)
export const referenceStatusSchema = z.enum(['queued', 'running', 'done', 'failed', 'cancelled'])
export const referenceCreatedSchema = z.object({ jobId: referenceJobIdSchema, status: referenceStatusSchema })

const source = z.enum(['skyscanner', 'google_flights', 'copa', 'latam', 'gol', 'azul'])
const domains: Record<Exclude<z.infer<typeof source>, 'google_flights'>, string[]> = {
  skyscanner: ['skyscanner.net', 'skyscanner.com.br', 'skyscanner.com'],
  copa: ['copaair.com'],
  latam: ['latamairlines.com'],
  gol: ['voegol.com.br'],
  azul: ['voeazul.com.br'],
}

// Keep the quote without a link if the engine returns a non-official address.
function officialUrl(provider: z.infer<typeof source>, value: string | null) {
  if (!value || value.length > 2048) return null
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null
    if (provider === 'google_flights') {
      return url.hostname === 'www.google.com' && url.pathname === '/travel/flights' && !url.hash ? url.href : null
    }
    const official = domains[provider].some(d => url.hostname === d || url.hostname.endsWith('.' + d))
    return official ? url.href : null
  } catch {
    return null
  }
}

const row = route.extend({
  source,
  priceBrl: z.number().finite().positive(),
  fetchedAt: z.string().datetime({ offset: true }).refine(s => Number.isFinite(Date.parse(s))),
  sourceUrl: z.string().nullable(),
}).refine(differentAirports)
  .refine(r => r.source !== 'skyscanner' || r.cabin === 'economy')
  .transform(r => ({ ...r, sourceUrl: officialUrl(r.source, r.sourceUrl) }))

export const referenceJobSchema = referenceCreatedSchema.extend({
  rows: z.array(row),
  blocked: z.array(source),
})
export type ReferenceJob = z.infer<typeof referenceJobSchema>
