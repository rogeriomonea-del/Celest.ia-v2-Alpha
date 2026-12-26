import { once } from 'node:events'
import { createServer } from 'node:http'
import { describe, expect, it, vi } from 'vitest'
import { placeSuggestions } from './duffel.js'
import { routeRequest } from './router.js'

vi.mock('./duffel.js', async (original) => ({
  ...(await original<typeof import('./duffel.js')>()),
  placeSuggestions: vi.fn(),
}))

describe('cache do roteador', () => {
  it('reutiliza só sugestões públicas da mesma consulta, sem gravar respostas autenticadas', async () => {
    const suggestions = vi.mocked(placeSuggestions).mockResolvedValue([])
    const server = createServer((req, res) => {
      void routeRequest(req, res, () => { res.writeHead(404).end() })
    })
    server.listen(0, '127.0.0.1')
    try {
      await once(server, 'listening')
      const address = server.address()
      if (!address || typeof address === 'string') throw Error('Endereço de teste ausente')
      const places = async (q: string, signedIn = false) => {
        const res = await fetch(`http://127.0.0.1:${address.port}/api/places?q=${q}`, {
          headers: signedIn ? { Authorization: 'Bearer test' } : {},
        })
        expect(res.status).toBe(200)
        if (signedIn) expect(res.headers.get('cache-control')).toBe('no-store')
        expect(await res.json()).toEqual({ places: [] })
      }
      await places('GRU')
      await places('GRU')
      expect(suggestions).toHaveBeenCalledTimes(1)
      await places('GRU', true)
      await places('MCO', true)
      await places('MCO')
      await places('MCO')
      expect(suggestions.mock.calls).toEqual([['GRU'], ['GRU'], ['MCO'], ['MCO']])
    } finally {
      server.close()
      server.closeAllConnections()
    }
  })
})
