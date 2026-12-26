/**
 * Servidor do site: entrega dist/ e monta api/** (assinatura Web). Só usa node:*.
 *
 * Referência testada em 25/12/2026 com a codex/base, dentro da imagem de site.Dockerfile e atrás de um Traefik real.
 * Copie para celestia_dashboard/server/standalone.ts, acrescente as rotas novas em ROUTES e separe
 * o roteador (ROUTES e api()) em módulo próprio, para o plugin do Vite usar o mesmo código.
 *
 *   npx esbuild server/standalone.ts --bundle --platform=node --format=esm --target=node22 --outfile=dist-server/server.mjs
 *   node dist-server/server.mjs
 *
 * PORT, HOST, DIST_DIR, ASSETS_DIR, QUIET_MS e RATE_MAX são opcionais. Vazia vale como ausente, daí o || e não o ??.
 * A compressão fica com o proxy (Coolify > Advanced > Gzip compression).
 */
import { createHash } from 'node:crypto'
import { cpSync, existsSync, readdirSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { extname, join, relative, sep } from 'node:path'
import * as search from '../api/flights/search.js'
import * as offer from '../api/offers/[id].js'
import * as places from '../api/places.js'
import { errorResponse, MESSAGES } from './http.js'

const PORT = Number(process.env.PORT || 3000)
const HOST = process.env.HOST || '0.0.0.0'
const DIST = process.env.DIST_DIR || join(import.meta.dirname, '..', 'dist')
/** Volume com os arquivos de versões anteriores (nomes com hash). Na troca de contêiner, o HTML de um pede o JS ao outro. */
const OLD_ASSETS = process.env.ASSETS_DIR
const MAX_BODY = 64 * 1024
const MAX_MS = 30_000
/** Depois do SIGTERM o Traefik ainda manda pedidos para cá até o contêiner ficar "unhealthy" ou morrer. */
const QUIET_MS = Number(process.env.QUIET_MS) || 15_000 // > intervalo x tentativas do healthcheck + 2 s do Traefik
const DRAIN_MS = QUIET_MS + MAX_MS // o prazo de parada do contêiner tem de ser maior que isto
const RATE = { max: Number(process.env.RATE_MAX) || 20, windowMs: 60_000 } // multidestinos faz até 6 buscas de uma vez

type Handler = (request: Request) => Response | Promise<Response>
/** Cada grupo tem contador próprio: digitar um aeroporto não gasta o limite de buscas. */
interface Route { pattern: RegExp; module: Record<string, unknown>; group: string; max: number }
const ROUTES: Route[] = [
  { pattern: /^\/api\/flights\/search\/?$/, module: search, group: 'busca', max: RATE.max },
  { pattern: /^\/api\/offers\/(?<id>[^/]+)\/?$/, module: offer, group: 'busca', max: RATE.max },
  { pattern: /^\/api\/places\/?$/, module: places, group: 'lugar', max: RATE.max * 6 },
]
const METHODS = new Set(['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH', 'DELETE'])
/** Endereço limpo -> arquivo de dist/. */
const REWRITES: Record<string, string> = { '/': '/index.html', '/privacidade': '/privacidade.html' }
/** Só o Supabase deste projeto entra na CSP, e um simulador local também passa. A imagem traz o endereço usado no build. */
const SUPABASE = process.env.VITE_SUPABASE_URL ? new URL(process.env.VITE_SUPABASE_URL).origin : ''
const SECURITY: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  // Sem includeSubDomains nem preload: o domínio pode ter outros endereços, e desfazer leva até 2 anos.
  'Strict-Transport-Security': 'max-age=63072000',
  // As fontes são locais (fase 1), então nenhum domínio do Google entra aqui.
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: https:; " +
    `connect-src 'self' ${SUPABASE} ${SUPABASE.replace(/^http/, 'ws')}; ` +
    "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'",
}

// --- Arquivos: tudo em memória, então nenhum caminho vindo do cliente chega ao disco. ---
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8', '.png': 'image/png', '.ico': 'image/x-icon', '.webp': 'image/webp', '.woff2': 'font/woff2',
}
interface Asset { type: string; cache: string; etag: string; raw: Buffer }
const assets = new Map<string, Asset>()
function load(path: string, file: string): Asset {
  const raw = readFileSync(file)
  const asset = {
    raw,
    type: TYPES[extname(file)] ?? 'application/octet-stream',
    cache: path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'public, max-age=0, must-revalidate',
    etag: `"${createHash('sha256').update(raw).digest('base64url').slice(0, 22)}"`,
  }
  assets.set(path, asset)
  return asset
}
for (const entry of readdirSync(DIST, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile()) continue
  const file = join(entry.parentPath, entry.name)
  load('/' + relative(DIST, file).split(sep).join('/'), file)
}
if (OLD_ASSETS) cpSync(join(DIST, 'assets'), OLD_ASSETS, { recursive: true }) // sem permissão no volume: falha na subida
/** Só um nome simples, sem barra nem ponto no começo, chega ao disco. */
function find(path: string): Asset | undefined {
  const name = /^\/assets\/(\w[\w.-]*)$/.exec(path)?.[1]
  const file = OLD_ASSETS && name ? join(OLD_ASSETS, name) : null
  return assets.get(path) ?? (file && existsSync(file) ? load(path, file) : undefined)
}
const alias = (from: string, to: string) => {
  const asset = assets.get(to)
  if (!asset) throw new Error(`dist/ sem ${to}`) // falha na subida, não no primeiro acesso
  assets.set(from, asset)
}
for (const [from, to] of Object.entries(REWRITES)) alias(from, to)

function sendAsset(req: IncomingMessage, res: ServerResponse, asset: Asset) {
  res.setHeader('Content-Type', asset.type).setHeader('Cache-Control', asset.cache).setHeader('ETag', asset.etag)
  if (String(req.headers['if-none-match'] ?? '').split(',').some((t) => t.trim().replace(/^W\//, '') === asset.etag)) {
    res.writeHead(304).end()
    return
  }
  res.writeHead(200, { 'Content-Length': asset.raw.length }).end(req.method === 'HEAD' ? undefined : asset.raw)
}

async function sendWeb(req: IncomingMessage, res: ServerResponse, response: Response) {
  const body = Buffer.from(await response.arrayBuffer())
  response.headers.forEach((value, key) => res.setHeader(key, value))
  res.writeHead(response.status, { 'Content-Length': body.length }).end(req.method === 'HEAD' ? undefined : body)
}

// --- Limite por endereço. O Traefik apaga o X-Forwarded-For do cliente e grava o dele: vale o último valor. ---
const hits = new Map<string, number[]>()
/** Em rede Docker sem IPv6, todo visitante IPv6 chega com o endereço interno do Docker. O limite vira coletivo, então é maior. */
const INTERNAL = /^(::ffff:)?(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/
const clientIp = (req: IncomingMessage) =>
  String(req.headers['x-forwarded-for'] ?? '').split(',').pop()?.trim() || req.socket.remoteAddress || 'desconhecido'
/** Uma casa com IPv6 recebe um bloco /64 inteiro: conta o bloco, senão trocar de endereço zera a conta. */
const block = (ip: string) => (/^[\da-f:]*:[\da-f:]*$/i.test(ip) ? ip.split('::')[0].split(':').slice(0, 4).join(':') : ip)
function retryAfter(req: IncomingMessage, { group, max }: Route): number {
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
  const handler = METHODS.has(method) ? (route.module[method] as Handler | undefined) : undefined
  if (!handler) return errorResponse('method_not_allowed', MESSAGES.methodNotAllowed, 405)
  const wait = retryAfter(req, route)
  if (wait) return errorResponse('provider_error', 'Muitas buscas seguidas. Aguarde um minuto.', 429, { 'Retry-After': String(wait) })
  const body = await readBody(req)
  if (!body) return errorResponse('invalid_request', 'Requisição grande demais.', 413)

  const url = new URL('http://interno' + path + query) // base fixa: o Host do cliente não participa
  for (const [key, value] of Object.entries(params ?? {})) url.searchParams.set(key, decodeURIComponent(value))
  const headers = new Headers()
  for (const [key, value] of Object.entries(req.headers)) for (const v of [value ?? []].flat()) headers.append(key, v)
  const gone = new AbortController()
  // É o 'close' da RESPOSTA. O do pedido dispara quando o corpo termina de chegar e cancelaria a busca de milhas.
  res.once('close', () => { if (!res.writableFinished) gone.abort() })
  const request = new Request(url, { method, headers, signal: gone.signal, body: method === 'GET' || method === 'HEAD' ? undefined : body })
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<Response>((resolve) => {
    timer = setTimeout(() => resolve(errorResponse('provider_error', MESSAGES.providerError, 504)), MAX_MS)
  })
  try {
    const run = async () => Promise.race([handler(request), late])
    // Resposta a quem se identificou é da pessoa: nunca entra no cache.
    return await (method === 'GET' && !req.headers.authorization ? withCache(path + query, run) : run())
  } finally {
    clearTimeout(timer)
  }
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  for (const [key, value] of Object.entries(SECURITY)) res.setHeader(key, value)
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
  if (path === '/healthz') return sendWeb(req, res, Response.json({ ok: !draining }, { status: draining ? 503 : 200, headers: { 'Cache-Control': 'no-store' } }))
  if (/^\/api(\/|$)/.test(path)) return sendWeb(req, res, await api(req, res, path, query))
  const asset = find(decoded)
  if (!asset) return sendWeb(req, res, new Response('Página não encontrada.\n', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } }))
  if (req.method !== 'GET' && req.method !== 'HEAD') return sendWeb(req, res, new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } }))
  sendAsset(req, res, asset)
}

let draining = false // recebeu SIGTERM: /healthz responde 503, o resto continua normal
let quiet = false // o proxy já não manda nada: sai assim que terminar o que está em andamento
let inFlight = 0
const server = createServer((req, res) => {
  inFlight++
  if (quiet) res.setHeader('Connection', 'close')
  res.once('close', () => { inFlight--; if (quiet && inFlight === 0) stop() })
  handle(req, res).catch((err: unknown) => {
    console.error('[servidor]', err instanceof Error ? err.name : typeof err)
    if (res.headersSent) res.destroy()
    else void sendWeb(req, res, errorResponse('internal', MESSAGES.internal, 500))
  })
})
server.requestTimeout = 30_000 // tempo para o pedido inteiro chegar
server.keepAliveTimeout = 120_000 // maior que os 90 s que o Traefik guarda a conexão ociosa
/** Chamada só sem pedido em andamento. Sem fechar todas, uma conexão muda prende a saída até o prazo e o código vira 1. */
const stop = () => { server.close(() => process.exit(0)); server.closeAllConnections() }
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    draining = true
    console.log(`[servidor] ${signal}: ${inFlight} em andamento`)
    setTimeout(() => { quiet = true; if (inFlight === 0) stop() }, signal === 'SIGINT' ? 0 : QUIET_MS)
    setTimeout(() => { console.error('[servidor] prazo esgotado'); process.exit(1) }, DRAIN_MS).unref()
  })
}
server.listen(PORT, HOST, () => console.log(`[servidor] http://${HOST}:${PORT}`))
