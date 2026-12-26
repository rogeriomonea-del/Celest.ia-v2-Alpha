/** A mesma ponte HTTP para os handlers Web em produção, no Vite e na prévia. */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { isIP } from 'node:net'
import * as live from '../api/engine/live.js'
import * as references from '../api/engine/references.js'
import * as status from '../api/engine/status.js'
import * as search from '../api/flights/search.js'
import * as offer from '../api/offers/[id].js'
import * as places from '../api/places.js'
import { errorResponse, MESSAGES } from './http.js'

const MAX_BODY = 64 * 1024
export const MAX_MS = 30_000
const RATE = { max: Number(process.env.RATE_MAX) || 20, windowMs: 60_000 } // multidestinos faz até 6 buscas de uma vez

type Handler = (request: Request) => Response | Promise<Response>
/** Lista explícita de métodos. Ler o status, acompanhar e cancelar tarefas não gastam o limite de criação. */
interface Route {
  pattern: RegExp
  methods: Record<string, Handler>
  group: 'busca' | 'lugar' | 'motor'
}
const ROUTES: Route[] = [
  { pattern: /^\/api\/flights\/search\/?$/, methods: { POST: search.POST }, group: 'busca' },
  { pattern: /^\/api\/offers\/(?<id>[^/]+)\/?$/, methods: { GET: offer.GET }, group: 'busca' },
  { pattern: /^\/api\/places\/?$/, methods: { GET: places.GET }, group: 'lugar' },
  { pattern: /^\/api\/engine\/live\/?$/, methods: { GET: live.GET, POST: live.POST, DELETE: live.DELETE }, group: 'motor' },
  { pattern: /^\/api\/engine\/references\/?$/, methods: { GET: references.GET, POST: references.POST, DELETE: references.DELETE }, group: 'motor' },
  { pattern: /^\/api\/engine\/status\/?$/, methods: { GET: status.GET }, group: 'motor' },
]

/** Endereço limpo -> arquivo de dist/. */
export const STATIC_PAGES: Record<string, string> = { '/': '/index.html', '/privacidade': '/privacidade.html' }

export async function sendWeb(req: IncomingMessage, res: ServerResponse, response: Response) {
  const body = Buffer.from(await response.arrayBuffer())
  response.headers.forEach((value, key) => res.setHeader(key, value))
  if (response.status !== 204 && response.status !== 304) res.setHeader('Content-Length', body.length)
  res.writeHead(response.status).end(req.method === 'HEAD' ? undefined : body)
}

// --- Limite por endereço. O Traefik apaga o X-Forwarded-For do cliente e grava o dele: vale o último valor. ---
const hits = new Map<string, number[]>()
/** Em rede Docker sem IPv6, todo visitante IPv6 chega com o endereço interno do Docker. O limite vira coletivo, então é maior. */
const INTERNAL = /^(::ffff:)?(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/
function clientIp(req: IncomingMessage) {
  const peer = req.socket.remoteAddress ?? ''
  const last = String(req.headers['x-forwarded-for'] ?? '').split(',').pop()?.trim()
  // O site só reconhece o proxy interno. No acesso direto prevalece o IP do socket.
  const ip = last && isIP(last) && (INTERNAL.test(peer) || peer === '::1') ? last : peer
  return ip.replace(/^::ffff:(?=\d+\.)/i, '')
}
/** Contabilize o bloco /64 inteiro, inclusive quando o endereço IPv6 usa ::. */
function block(ip: string): string {
  if (isIP(ip) !== 6) return ip
  const [left, right = ''] = ip.toLowerCase().split('::')
  const prefix = left ? left.split(':') : []
  const suffix = right ? right.split(':') : []
  const zeros = Array(Math.max(0, 8 - prefix.length - suffix.length)).fill('0')
  return [...prefix, ...zeros, ...suffix].slice(0, 4).map((n) => parseInt(n, 16).toString(16)).join(':')
}
function retryAfter(req: IncomingMessage, route: Route): number {
  if (route.group === 'motor' && req.method !== 'POST') return 0
  const group = route.group === 'lugar' ? 'lugar' : 'busca'
  const max = group === 'lugar' ? RATE.max * 6 : RATE.max
  const now = Date.now()
  const ip = clientIp(req)
  const key = `${group} ${block(ip)}`
  const recent = (hits.get(key) ?? []).filter((t) => now - t < RATE.windowMs)
  if (recent.length >= (INTERNAL.test(ip) ? max * 10 : max)) return Math.ceil((recent[0] + RATE.windowMs - now) / 1000)
  hits.set(key, [...recent, now])
  return 0
}
setInterval(() => {
  for (const [key, times] of hits) if (Date.now() - times[times.length - 1] > RATE.windowMs) hits.delete(key)
}, RATE.windowMs).unref()

// --- No lugar da CDN: guarda em memória a resposta GET que a própria rota marcou com s-maxage. ---
const MAX_CACHED = 500
const cached = new Map<string, { until: number; body: Buffer; headers: Headers }>()
async function withCache(key: string, run: () => Promise<Response>): Promise<Response> {
  const hit = cached.get(key)
  if (hit && hit.until > Date.now()) return new Response(hit.body, { headers: hit.headers })
  const response = await run()
  const seconds = Number(/\bs-maxage=(\d+)/.exec(response.headers.get('cache-control') ?? '')?.[1] ?? 0)
  if (response.status !== 200 || seconds === 0) return response
  const body = Buffer.from(await response.arrayBuffer())
  cached.delete(key) // volta para o fim da fila
  if (cached.size >= MAX_CACHED) cached.delete(cached.keys().next().value as string)
  cached.set(key, { until: Date.now() + seconds * 1000, body, headers: response.headers })
  return new Response(body, { headers: response.headers })
}

/** null = passou do limite. O resto do corpo é lido e jogado fora, para o cliente conseguir ler a resposta 413. */
function readBody(req: IncomingMessage): Promise<Buffer | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    if (Number(req.headers['content-length'] ?? 0) > MAX_BODY) size = Infinity
    if (size > MAX_BODY) resolve(null)
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY) resolve(null)
      else chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

async function api(req: IncomingMessage, res: ServerResponse, path: string, query: string): Promise<Response> {
  let params: Record<string, string> | undefined
  const route = ROUTES.find((r) => {
    const match = r.pattern.exec(path)
    if (match) params = match.groups
    return match
  })
  if (!route) return errorResponse('not_found', 'Rota não encontrada.', 404)
  const method = req.method ?? 'GET'
  if (!Object.prototype.hasOwnProperty.call(route.methods, method)) {
    return errorResponse('method_not_allowed', MESSAGES.methodNotAllowed, 405, { Allow: Object.keys(route.methods).join(', ') })
  }
  const handler = route.methods[method]
  const wait = retryAfter(req, route)
  if (wait) return errorResponse('provider_error', 'Muitas buscas seguidas. Aguarde um minuto.', 429, { 'Retry-After': String(wait) })
  const url = new URL('http://interno' + path + query) // base fixa: o Host do cliente não participa
  for (const [key, value] of Object.entries(params ?? {})) url.searchParams.set(key, decodeURIComponent(value))
  const headers = new Headers()
  for (const [key, value] of Object.entries(req.headers)) for (const v of [value ?? []].flat()) headers.append(key, v)
  const gone = new AbortController()
  // É o 'close' da RESPOSTA. O do pedido dispara quando o corpo termina de chegar e cancelaria a busca de milhas.
  res.once('close', () => { if (!res.writableFinished) gone.abort() })
  const run = async () => {
    const body = await readBody(req)
    if (!body) return errorResponse('invalid_request', 'Requisição grande demais.', 413)
    gone.signal.throwIfAborted()
    const request = new Request(url, { method, headers, signal: gone.signal, body: method === 'GET' ? undefined : body })
    const dispatch = async () => handler(request)
    // Resposta a quem se identificou é da pessoa: nunca entra no cache.
    if (req.headers.authorization !== undefined) {
      const response = await dispatch()
      response.headers.set('Cache-Control', 'no-store')
      return response
    }
    return method === 'GET' ? withCache(path + query, dispatch) : dispatch()
  }
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<Response>((resolve) => {
    timer = setTimeout(() => {
      resolve(errorResponse('provider_error', MESSAGES.providerError, 504))
      gone.abort()
    }, MAX_MS)
  })
  try {
    return await Promise.race([run(), late])
  } finally {
    clearTimeout(timer)
  }
}

export async function routeRequest(
  req: IncomingMessage, res: ServerResponse,
  servePage: (path: string, query: string) => void | Promise<void>,
) {
  const raw = req.url ?? '/'
  const cut = raw.search(/[?#]/)
  const path = cut === -1 ? raw : raw.slice(0, cut)
  const query = cut === -1 ? '' : raw.slice(cut).replace(/#.*$/, '')
  let decoded: string
  try {
    decoded = decodeURIComponent(path)
  } catch {
    return sendWeb(req, res, errorResponse('invalid_request', 'Endereço inválido.', 400))
  }
  if (/^\/api(\/|$)/.test(path)) return sendWeb(req, res, await api(req, res, path, query))
  return servePage(decoded, query)
}
