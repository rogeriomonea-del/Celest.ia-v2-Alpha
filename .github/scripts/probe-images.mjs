// Executado dentro do site, sem instalar ferramentas de teste nas imagens.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const site = 'http://127.0.0.1:3000'
const engine = 'http://celestia-motor:8000'
const headers = {
  Authorization: 'Bearer ' + process.env.ENGINE_API_KEY,
  'X-Celestia-User': 'a'.repeat(64),
  'Content-Type': 'application/json',
}

async function request(url, expected = 200, init = {}) {
  const response = await fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(6000) })
  assert.equal(response.status, expected, url + ' respondeu ' + response.status + ', esperado ' + expected)
  return response
}

async function checkSite() {
  const home = await (await request(site + '/')).text()
  assert.match(home, /id="root"/, 'Página inicial sem aplicação')
  const privacy = await (await request(site + '/privacidade')).text()
  assert.match(privacy, /<title>[^<]*privacidade/i, 'Página de privacidade incorreta')

  // Confere os arquivos que o navegador realmente solicita durante uma troca de versão.
  const assets = [...home.matchAll(/(?:src|href)="(\/assets\/[\w.-]+)"/g)].map(match => match[1])
  assert.ok(assets.some(name => name.endsWith('.js')), 'Nenhum JS na página inicial')
  for (const path of assets) {
    const volume = readFileSync(path)
    const served = await (await request(site + path)).arrayBuffer()
    assert.ok(volume.length && volume.equals(Buffer.from(served)), 'Volume divergente em ' + path)
  }

  const status = await (await request(site + '/api/engine/status')).json()
  assert.ok(status.enabled === true && status.available === true, 'Site não encontrou o motor pelo nome')
  await request(engine + '/api/status', 401)
  const authorized = await (await request(engine + '/api/status', 200, { headers })).json()
  assert.equal(authorized.mockMode, true, 'Motor fora do modo de teste')
}

async function checkQuota(afterRestart) {
  const quota = await (await request(engine + '/api/quota', 200, { headers })).json()
  assert.equal(quota.limit, 1, 'Cota de teste precisa ter limite 1')
  assert.equal(quota.used, afterRestart ? 1 : 0, 'Consumo de cota inesperado')
  if (!afterRestart) {
    // Evita que o reinício coincida com a renovação legítima da cota à meia-noite.
    const untilReset = Date.parse(quota.resetsAt) - Date.now()
    if (untilReset >= 0 && untilReset < 75_000) {
      await new Promise(resolve => setTimeout(resolve, untilReset + 1000))
    }
  }
  const depart = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10)
  await request(engine + '/api/jobs/references', afterRestart ? 429 : 202, {
    method: 'POST', headers,
    body: JSON.stringify({ origin: 'GRU', destination: 'MCO', cabin: 'economy', depart }),
  })
}

try {
  const phase = process.argv[2]
  assert.ok(phase === 'before' || phase === 'after', 'Fase de teste inválida')
  if (phase === 'before') await checkSite()
  await checkQuota(phase === 'after')
} catch (error) {
  console.error('::error::' + error.message.replaceAll('%', '%25').replace(/[\r\n]+/g, ' '))
  process.exitCode = 1
}
