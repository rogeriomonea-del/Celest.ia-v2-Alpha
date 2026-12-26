import { createHmac } from 'node:crypto'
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
  const engine = baseUrl(process.env.ENGINE_URL)
  const supabase = baseUrl(process.env.VITE_SUPABASE_URL)
  const anonKey = process.env.VITE_SUPABASE_ANON_KEY?.trim()
  const apiKey = process.env.ENGINE_API_KEY?.trim()
  const hmacKey = process.env.ENGINE_USER_HMAC_KEY?.trim()
  return engine && supabase && anonKey && apiKey && hmacKey ? { engine, supabase, anonKey, apiKey, hmacKey } : null
}

/** The browser's session is verified only by Supabase. The engine receives a pseudonym. */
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
  if (method === 'GET' && !ids.length) return json({ enabled: Boolean(cfg) }, 200, NO_STORE)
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
    const client = createClient(cfg.supabase, cfg.anonKey, {
      auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
      global: { fetch: (url, init) => fetch(url, { ...init, ...options }) },
    })
    const { data, error } = await client.auth.getUser(token)
    if (error?.status === 429) return limited()
    if (error && (!error.status || error.status >= 500)) return unavailable()
    if (error || !data.user?.id) return login()

    const owner = createHmac('sha256', cfg.hmacKey).update(data.user.id).digest('hex')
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
