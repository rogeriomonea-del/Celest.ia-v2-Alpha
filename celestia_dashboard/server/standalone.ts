/** Servidor Node do site no Coolify. A compressão fica a cargo do proxy. */
import { createHash } from 'node:crypto'
import { cpSync, lstatSync, readdirSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { extname, join, relative, sep } from 'node:path'
import { errorResponse, MESSAGES } from './http.js'
import { MAX_MS, routeRequest, sendWeb, STATIC_PAGES } from './router.js'

const PORT = Number(process.env.PORT || 3000)
const HOST = process.env.HOST || '0.0.0.0'
const DIST = process.env.DIST_DIR || join(import.meta.dirname, '..', 'dist')
/** Volume com os arquivos de versões anteriores (nomes com hash). Na troca de contêiner, o HTML de um pede o JS ao outro. */
const OLD_ASSETS = process.env.ASSETS_DIR
/** Depois do SIGTERM o Traefik ainda manda pedidos para cá até o contêiner ficar "unhealthy" ou morrer. */
const QUIET_MS = Number(process.env.QUIET_MS) || 15_000 // > intervalo x tentativas do healthcheck + 2 s do Traefik
const DRAIN_MS = QUIET_MS + MAX_MS // o prazo de parada do contêiner tem de ser maior que isto
/** Só o Supabase deste projeto entra na CSP, e um simulador local também passa. A imagem traz o endereço usado no build. */
const SUPABASE = process.env.VITE_SUPABASE_URL ? new URL(process.env.VITE_SUPABASE_URL).origin : ''
const SECURITY: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  // Sem includeSubDomains nem preload: o domínio pode ter outros endereços, e desfazer leva até 2 anos.
  'Strict-Transport-Security': 'max-age=63072000',
  // As fontes são locais.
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
  return assets.get(path) ?? (file && lstatSync(file, { throwIfNoEntry: false })?.isFile() ? load(path, file) : undefined)
}
const alias = (from: string, to: string) => {
  const asset = assets.get(to)
  if (!asset) throw new Error(`dist/ sem ${to}`) // falha na subida, não no primeiro acesso
  assets.set(from, asset)
}
for (const [from, to] of Object.entries(STATIC_PAGES)) alias(from, to)

function sendAsset(req: IncomingMessage, res: ServerResponse, asset: Asset) {
  res.setHeader('Content-Type', asset.type).setHeader('Cache-Control', asset.cache).setHeader('ETag', asset.etag)
  if (String(req.headers['if-none-match'] ?? '').split(',').some((t) => t.trim().replace(/^W\//, '') === asset.etag)) {
    res.writeHead(304).end()
    return
  }
  res.writeHead(200, { 'Content-Length': asset.raw.length }).end(req.method === 'HEAD' ? undefined : asset.raw)
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  for (const [key, value] of Object.entries(SECURITY)) res.setHeader(key, value)
  await routeRequest(req, res, async (path) => {
    if (path === '/healthz') {
      return sendWeb(req, res, Response.json({ ok: !draining }, { status: draining ? 503 : 200, headers: { 'Cache-Control': 'no-store' } }))
    }
    const asset = find(path)
    if (!asset) return sendWeb(req, res, errorResponse('not_found', 'Página não encontrada.', 404))
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return sendWeb(req, res, errorResponse('method_not_allowed', MESSAGES.methodNotAllowed, 405, { Allow: 'GET, HEAD' }))
    }
    sendAsset(req, res, asset)
  })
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
server.requestTimeout = MAX_MS // tempo para o pedido inteiro chegar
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
server.listen(PORT, HOST, () => {
  const address = server.address()
  console.log(`[servidor] http://${HOST}:${typeof address === 'object' && address ? address.port : PORT}`)
})
