import { createHmac } from 'node:crypto'
import { z } from 'zod'
import { createClient } from '@supabase/supabase-js'
import { errorResponse, json, methodNotAllowed, NO_STORE } from './http.js'
import {
  referenceCreatedSchema, referenceJobIdSchema, referenceJobSchema, referenceRequestSchema,
} from '../src/shared/references.js'
import { liveJobSchema, liveRequestSchema } from '../src/shared/liveTravel.js'

const login = () => errorResponse('login_required', 'Entre novamente para consultar os preços.', 401)
const invalid = () => errorResponse('invalid_request', 'Revise os dados da consulta.', 400)
const unavailable = () => errorResponse('engine_unavailable', 'Consulta indisponível no momento.', 503)
const limited = () => errorResponse('quota_exceeded', 'Limite de consultas atingido. Tente novamente mais tarde.', 429)

function baseUrl(raw?: string) {
  if (!raw) return null
  try {
    const url = new URL(raw)
    const local = process.env.NODE_ENV === 'development' && url.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    if ((!local && url.protocol !== 'https:') || url.username || url.password || url.search || url.hash) return null
    return url.origin + url.pathname.replace(/\/+$/, '')
  } catch {
    return null
  }
}

function config() {
  // Único destino HTTP permitido na rede privada do Coolify. Nenhum endereço vem do pedido.
  const raw = process.env.ENGINE_URL?.trim()
  const internal = 'http://celestia-motor:8000'
  const engine = raw === internal || raw === internal + '/' ? internal :
    process.env.APP_ENV === 'production' ? null : baseUrl(raw)
  const supabase = baseUrl(process.env.VITE_SUPABASE_URL)
  const anonKey = process.env.VITE_SUPABASE_ANON_KEY?.trim()
  const apiKey = process.env.ENGINE_API_KEY?.trim()
  const hmacKey = process.env.ENGINE_USER_HMAC_KEY?.trim()
  return engine && supabase && anonKey && apiKey && hmacKey && apiKey !== hmacKey ? { engine, supabase, anonKey, apiKey, hmacKey } : null
}

/** The browser's session is verified only by Supabase. The engine receives a pseudonym. */
type Config = NonNullable<ReturnType<typeof config>>
type Options = { signal: AbortSignal; redirect: 'error'; cache: 'no-store' }

async function sessionOwner(cfg: Config, token: string, options: Options) {
  const client = createClient(cfg.supabase, cfg.anonKey, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    global: { fetch: (url, init) => fetch(url, { ...init, ...options }) },
  })
  const { data, error } = await client.auth.getUser(token)
  if (error?.status === 429) return limited()
  if (error && (!error.status || error.status >= 500)) return unavailable()
  if (error || !data.user?.id) return login()

  return createHmac('sha256', cfg.hmacKey).update(data.user.id).digest('hex')
}

const statusSchema = z.object({
  mockMode: z.boolean(),
  sources: z.array(z.object({
    source: z.enum(['google_flights', 'booking', 'skyscanner', 'copa', 'latam', 'gol', 'azul']),
    state: z.enum(['available', 'paused', 'unavailable']),
  })),
})
const quotaSchema = z.object({
  used: z.number().int().nonnegative(), limit: z.number().int().nonnegative(),
  resetsAt: z.string().datetime({ offset: true }),
})

async function readStatus(cfg: Config, options: Options) {
  const response = await fetch(cfg.engine + '/api/status', {
    ...options, headers: { Authorization: 'Bearer ' + cfg.apiKey },
  })
  if (!response.ok) return null
  const parsed = statusSchema.safeParse(await response.json())
  return parsed.success ? parsed.data : null
}

export async function engineStatus(request: Request): Promise<Response> {
  const cfg = config()
  const offline = () => json({ enabled: false, available: false, mock: false, sources: [] }, 200, NO_STORE)
  if (!cfg) return offline()
  const options = {
    signal: AbortSignal.any([request.signal, AbortSignal.timeout(5000)]),
    redirect: 'error', cache: 'no-store',
  } as const
  try {
    const state = await readStatus(cfg, options)
    if (!state || (state.mockMode && process.env.APP_ENV === 'production')) return offline()
    const result = { enabled: true, available: true, mock: state.mockMode, sources: state.sources }
    if (!request.headers.has('authorization')) return json(result, 200, NO_STORE)
    const token = /^Bearer (\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1]
    if (!token) return login()
    const owner = await sessionOwner(cfg, token, options)
    if (owner instanceof Response) return owner
    const response = await fetch(cfg.engine + '/api/quota', {
      ...options, headers: { Authorization: 'Bearer ' + cfg.apiKey, 'X-Celestia-User': owner },
    })
    if (!response.ok) return unavailable()
    const quota = quotaSchema.safeParse(await response.json())
    if (!quota.success) return unavailable()
    return json({ ...result, quota: quota.data }, 200, NO_STORE)
  } catch {
    return offline()
  }
}

export function engineJobs(kind: 'references' | 'live') {
  const requestSchema = kind === 'live' ? liveRequestSchema : referenceRequestSchema
  const jobSchema = kind === 'live' ? liveJobSchema : referenceJobSchema
  return (request: Request) => handleJob(request, kind, requestSchema, jobSchema)
}

async function handleJob(
  request: Request, kind: 'references' | 'live',
  requestSchema: typeof liveRequestSchema | typeof referenceRequestSchema,
  jobSchema: typeof liveJobSchema | typeof referenceJobSchema,
): Promise<Response> {
  const cfg = config()
  const { method } = request
  const ids = new URL(request.url).searchParams.getAll('jobId')
  if (method === 'GET' && !ids.length) {
    if (cfg && process.env.APP_ENV === 'production') {
      const status = await readStatus(cfg, {
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(5000)]), redirect: 'error', cache: 'no-store',
      }).catch(() => null)
      const enabled = status?.mockMode === false && status.sources.some(({ source, state }) =>
        state === 'available' && (kind === 'live' ? source === 'google_flights' || source === 'booking' : source !== 'booking'))
      return json({ enabled }, 200, NO_STORE)
    }
    return json({ enabled: Boolean(cfg) }, 200, NO_STORE)
  }
  if (!cfg) return unavailable()

  const token = /^Bearer (\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1]
  if (!token) return login()
  const creating = method === 'POST'
  const id = ids[0]
  if (creating ? ids.length > 0 : ids.length !== 1 || !referenceJobIdSchema.safeParse(id).success) return invalid()
  let body: string | undefined
  if (creating) {
    const parsed = requestSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) return invalid()
    body = JSON.stringify(parsed.data)
  }

  try {
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(10_000)])
    const options = { signal, redirect: 'error', cache: 'no-store' } as const
    const owner = await sessionOwner(cfg, token, options)
    if (owner instanceof Response) return owner
    if (creating && process.env.APP_ENV === 'production') {
      const state = await readStatus(cfg, options)
      if (!state || state.mockMode) return unavailable()
    }
    const path = cfg.engine + '/api/jobs/' + kind + (creating ? '' : '/' + id)
    const response = await fetch(path, {
      ...options, method, body,
      headers: {
        Authorization: 'Bearer ' + cfg.apiKey,
        'X-Celestia-User': owner,
        ...(creating ? { 'Content-Type': 'application/json' } : {}),
      },
    })
    if (response.status === 429) return limited()
    if (response.status === 400 || response.status === 422) return invalid()
    if (!creating && response.status === 404) return errorResponse('not_found', 'Consulta não encontrada.', 404)
    if (method === 'DELETE') return response.status === 204 ? new Response(null, { status: 204, headers: NO_STORE }) : unavailable()
    if (response.status !== (creating ? 202 : 200)) return unavailable()
    const schema = creating ? referenceCreatedSchema : jobSchema
    const result = schema.safeParse(await response.json())
    if (!result.success || (!creating && result.data.jobId !== id)) return unavailable()
    return json(result.data, response.status, NO_STORE)
  } catch {
    // Auth and engine errors may contain request headers or provider details.
    return unavailable()
  }
}

export const notAllowed = methodNotAllowed(['GET', 'POST', 'DELETE'])
