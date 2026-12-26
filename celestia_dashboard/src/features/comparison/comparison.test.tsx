// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { findAirport } from '../../data/airports'
import { makeFlight } from '../../test/flights'
import type { SearchParams } from '../../types'
import { fromISODate, toISODate } from '../../utils/dates'
import { moveTrip, rememberFare, searchKey, skyLinks, tripDescription } from './searchOptions'
import { SearchAlternatives } from './SearchAlternatives'
import { ReferencePanel } from './ReferencePanel'

const auth = vi.hoisted(() => ({
  isConfigured: true, user: { id: 'user' } as { id: string } | null,
  session: { access_token: 'local-test-token' }, openLogin: vi.fn(),
}))
vi.mock('../../auth/context', () => ({ useAuth: () => auth }))

const q: SearchParams = {
  origin: findAirport('GRU'), destination: findAirport('LIS'), cabin: 'economy',
  tripType: 'roundtrip', departDate: fromISODate('2032-02-28'), returnDate: fromISODate('2032-03-06'),
  passengers: { adults: 1, children: 0, infants: 0 },
}
const anchor = fromISODate('2031-12-31')
const checked = '2031-12-31T14:10:00Z'
const offer = makeFlight({ price: 750, totalPrice: 1500, expiresAt: '2031-12-31T16:00:00Z' })
const row = { origin: 'GRU', destination: 'LIS', depart: '2032-02-28', cabin: 'economy',
  source: 'skyscanner', sourceUrl: 'https://www.skyscanner.com.br/', fetchedAt: checked, priceBrl: 1250 }
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status })

beforeEach(() => {
  vi.stubEnv('VITE_SKYSCANNER_MEDIA_PARTNER_ID', '')
  auth.user = { id: 'user' }
  auth.isConfigured = true
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('Comparação sem consultas automáticas', () => {
  it('preserva duração em ano bissexto e omite a volta em só ida', () => {
    const next = moveTrip(q, 1)
    expect(toISODate(next.departDate!)).toBe('2032-02-29')
    expect(toISODate(next.returnDate!)).toBe('2032-03-07')
    expect(moveTrip({ ...q, tripType: 'oneway' }, 1).returnDate).toBeNull()
    expect(tripDescription(q)).toContain('GRU → LIS')
  })

  it('abre páginas públicas sem um identificador emprestado e restringe calendário', () => {
    const links = skyLinks(q, 'cheapest', true, anchor)!
    const url = new URL(links.day)
    expect(url.pathname).toBe('/transport/flights/gru/lis/320228/320306/')
    expect(url.searchParams.has('mediaPartnerId')).toBe(false)
    expect(url.searchParams.get('preferdirects')).toBe('true')
    expect(new URL(links.month!).searchParams.get('oym')).toBe('3202')
    const premium = skyLinks({ ...q, cabin: 'premium' }, 'best', false, anchor)!
    expect(premium.month).toBeNull()
    expect(premium.day).toContain('cabinclass=premiumeconomy')
    expect(skyLinks(q, 'best', false, fromISODate('2033-01-01'))).toBeNull()
  })

  it('envia datas, ordenação, cabine e adultos apenas se a configuração for válida', () => {
    vi.stubEnv('VITE_SKYSCANNER_MEDIA_PARTNER_ID', '12345')
    const config = { ...q, passengers: { ...q.passengers, adults: 2 }, cabin: 'business' as const }
    const links = skyLinks(config, 'fastest', false, anchor)!
    expect(links.month).toBeNull()
    const url = new URL(links.day)
    expect(url.host).toBe('skyscanner.net')
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      origin: 'GRU', destination: 'LIS', cabinclass: 'business', adultsv2: '2',
      mediaPartnerId: '12345', sortby: 'fastest', outboundDate: '2032-02-28', inboundDate: '2032-03-06',
    })
    const one = skyLinks({ ...q, tripType: 'oneway', returnDate: null }, 'best', false, anchor)!
    expect(one.day).not.toContain('inboundDate')
    expect(one.month).toContain('rtn=0')
    expect(one.month).not.toContain('iym=')
    expect(skyLinks({ ...q, passengers: { ...q.passengers, children: 1 } }, 'best', false, anchor)).toBeNull()
  })

  it('usa o total, nunca preço por pessoa, e não mistura teste, moedas ou datas vencidas', () => {
    const first = rememberFare([], q, [offer], true, checked)
    expect(first[0].total).toBe(1500)
    expect(first[0].expiresAt).toBe(Date.parse(checked) + 30 * 60_000)
    expect(first[0].key).not.toBe(searchKey({ ...q, cabin: 'business' }))
    expect(rememberFare(first, q, [offer], false, checked)).toEqual([])
    expect(rememberFare(first, q, [offer, { ...offer, currency: 'EUR' }], true, checked)).toEqual([])
    expect(rememberFare(first, q, [offer], true, offer.expiresAt)).toEqual([])
  })

  it('mantém outras datas sob demanda, sem presumir a idade nem a assinatura Prime', () => {
    auth.isConfigured = false
    const onSearch = vi.fn()
    render(<SearchAlternatives query={q} sort="best" direct={false} history={[]} onSearch={onSearch} />)
    fireEvent.click(screen.getByRole('button', { name: /Comparar datas/ }))
    expect(onSearch).not.toHaveBeenCalled()
    expect(screen.getByRole('link', { name: /Abrir eDreams/ })).toHaveAttribute('href', 'https://www.edreams.com/flights/')
    expect(screen.getByText(/Prime exige assinatura/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /29\/02/ }))
    expect(onSearch).toHaveBeenCalledWith(moveTrip(q, 1))
  })
})

describe('Referências autenticadas', () => {
  it('não consulta o motor quando a ponte não foi configurada', async () => {
    const fetcher = vi.fn().mockResolvedValue(response({ enabled: false }))
    vi.stubGlobal('fetch', fetcher)
    render(<ReferencePanel query={q} />)
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1))
    expect(screen.queryByText('Consultar referências')).not.toBeInTheDocument()
  })

  it('pede login antes de gastar cota', async () => {
    auth.user = null
    const fetcher = vi.fn().mockResolvedValue(response({ enabled: true }))
    vi.stubGlobal('fetch', fetcher)
    render(<ReferencePanel query={q} />)
    fireEvent.click(await screen.findByText('Entrar para consultar'))
    expect(auth.openLogin).toHaveBeenCalledOnce()
    expect(fetcher).toHaveBeenCalledOnce()
  })

  it('confere a rota e mostra os bloqueios, sem enviar volta nem dados de milhas', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(response({ enabled: true }))
      .mockResolvedValueOnce(response({ jobId: 'abc', status: 'queued' }, 202))
      .mockResolvedValueOnce(response({ jobId: 'abc', status: 'done', blocked: ['copa'],
        rows: [row, { ...row, destination: 'MAD', priceBrl: 75 }] }))
    vi.stubGlobal('fetch', fetcher)
    render(<ReferencePanel query={q} />)
    fireEvent.click(await screen.findByText('Consultar referências'))
    expect(await screen.findByText(/1\.250,00/)).toBeInTheDocument()
    expect(screen.getByAltText('Powered by Skyscanner').closest('a')).toHaveAttribute('href', 'https://www.skyscanner.net/')
    expect(screen.queryByText(/75,00/)).toBeNull()
    expect(screen.getByText(/Acesso bloqueado em Copa/)).toBeInTheDocument()
    expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({
      origin: 'GRU', destination: 'LIS', depart: '2032-02-28', cabin: 'economy',
    })
  })

  it('cancela mesmo se o identificador só chegar depois do clique', async () => {
    let created!: (value: Response) => void
    const delayed = new Promise<Response>(resolve => { created = resolve })
    const fetcher = vi.fn().mockResolvedValueOnce(response({ enabled: true })).mockReturnValueOnce(delayed)
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', fetcher)
    render(<ReferencePanel query={q} />)
    fireEvent.click(await screen.findByText('Consultar referências'))
    fireEvent.click(screen.getByText('Cancelar consulta'))
    created(response({ jobId: 'example', status: 'queued' }, 202))
    await waitFor(() => expect(fetcher).toHaveBeenCalledWith('/api/engine/references?jobId=example',
      expect.objectContaining({ method: 'DELETE' })))
    expect(screen.getByText('Consulta interrompida.')).toBeInTheDocument()
  })

  it('explica a cota sem expor respostas internas', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(response({ enabled: true }))
      .mockResolvedValueOnce(response({ error: 'provider-internal-detail' }, 429)))
    render(<ReferencePanel query={q} />)
    fireEvent.click(await screen.findByText('Consultar referências'))
    expect(await screen.findByText(/limite de buscas/)).toBeInTheDocument()
    expect(screen.queryByText(/provider-internal-detail/)).toBeNull()
  })
})
