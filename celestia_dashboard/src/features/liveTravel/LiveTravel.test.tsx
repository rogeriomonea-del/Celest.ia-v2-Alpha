// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { findAirport } from '../../data/airports'
import type { LiveFlight, LiveHotel, LiveRequest } from '../../shared/liveTravel'
import type { SearchParams } from '../../types'
import { fromISODate } from '../../utils/dates'
import { LiveTravel } from './LiveTravel'
import { TripEstimate } from './TripEstimate'

const auth = vi.hoisted(() => ({
  isConfigured: true, user: { id: 'first' } as { id: string } | null,
  session: { access_token: 'test-token' }, openLogin: vi.fn(),
}))
vi.mock('../../auth/context', () => ({ useAuth: () => auth }))

const checkIn = '2032-05-12'
const checkOut = '2032-05-15'
const fetchedAt = '2032-01-01T12:00:00Z'
const query: SearchParams = {
  origin: findAirport('GRU'), destination: findAirport('MCO'), cabin: 'business',
  departDate: fromISODate(checkIn), returnDate: fromISODate(checkOut),
  passengers: { adults: 2, infants: 0, children: 0 }, tripType: 'roundtrip',
}
const props = { query, sort: 'best' as const, searched: true, direct: false }
const stay: LiveRequest = { kind: 'hotels', place: 'Orlando', country: 'US', adults: 2, rooms: 1, checkIn, checkOut }
const hotel: LiveHotel = {
  source: 'booking', name: 'Hotel do Sol', area: 'Orlando', stars: 4, rating: 9, reviews: 111,
  nightly: 500, total: 1500, currency: 'BRL', fees: 60, nights: 3, sponsored: false,
  verified: true, room: 'Standard', freeCancellation: true, cancelBefore: '2032-05-10', fetchedAt,
  sourceUrl: 'https://www.booking.com/hotel/us/sol.html',
}
const leg = {
  durationMinutes: 540, stops: 0, carryOn: null, checked: 0,
  segments: [{
    origin: 'GRU', destination: 'MCO', airline: 'LA', airlineName: 'LATAM', flightNumber: '123',
    departLocal: checkIn + 'T22:50:00', arriveLocal: '2032-05-13T06:50:00',
  }],
}
const flight: LiveFlight = {
  source: 'google_flights', sourceUrl: 'https://www.google.com/travel/flights', currency: 'BRL',
  cabin: 'business', adults: 2, children: 1, infants: 1, total: 10300, fetchedAt, legs: [
    leg,
    { ...leg, segments: [{
      ...leg.segments[0], origin: 'MCO', destination: 'GRU', flightNumber: '456',
      departLocal: checkOut + 'T09:00:00', arriveLocal: checkOut + 'T19:00:00',
    }] },
  ],
}

const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status })
const create = () => response({ jobId: 'job', status: 'queued' }, 202)
const result = (request: LiveRequest, hotels: LiveHotel[], flights: LiveFlight[] = []) =>
  response({ jobId: 'job', status: 'done', request, hotels, flights })
const button = (name: string) => screen.getByRole('button', { name })
const press = async (name: string) => fireEvent.click(await screen.findByRole('button', { name }))

let fetcher: ReturnType<typeof vi.fn>
beforeEach(() => {
  auth.user = { id: 'first' }
  auth.isConfigured = true
  fetcher = vi.fn().mockResolvedValueOnce(response({ enabled: true }))
  vi.stubGlobal('fetch', fetcher)
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

describe('Hospedagem e voos ao vivo', () => {
  it('permite procurar hotéis sem consulta de voos e exige login antes de consumir cota', async () => {
    auth.user = null
    render(<LiveTravel {...props} searched={false} />)
    expect(fetcher).not.toHaveBeenCalled()
    fireEvent.click(button('Hotéis'))
    expect(screen.getByLabelText('Cidade')).toHaveValue('Orlando')
    expect(screen.getByLabelText('País (sigla)')).toHaveValue('US')
    expect(screen.getByLabelText('Entrada')).toHaveValue(checkIn)
    await press('Entrar para consultar')
    expect(auth.openLogin).toHaveBeenCalledOnce()
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('envia apenas a hospedagem editada, separa a tarifa verificada e filtra sem gastar mais cota', async () => {
    const request = { ...stay, rooms: 2, place: 'Miami' }
    const list = { ...hotel, name: 'Hotel da Lua', verified: false, sponsored: true, freeCancellation: false,
      cancelBefore: null, nightly: 300, total: 900, rating: 7, sourceUrl: 'https://www.booking.com.invalid/hotel/us/lua.html' }
    fetcher.mockResolvedValueOnce(create()).mockResolvedValueOnce(result(request, [hotel, list]))
    render(<LiveTravel {...props} />)
    fireEvent.click(button('Hotéis'))
    fireEvent.change(screen.getByLabelText('Cidade'), { target: { value: 'Miami' } })
    fireEvent.change(screen.getByLabelText('Quartos'), { target: { value: '2' } })
    await press('Consultar hotéis')
    const cards = await screen.findAllByRole('article')
    expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual(request)
    expect(fetcher.mock.calls[1][1].headers.Authorization).toBe('Bearer test-token')
    expect(within(cards[0]).getByText('Patrocinado')).toBeInTheDocument()
    expect(within(cards[0]).queryByRole('link')).toBeNull()
    expect(within(cards[0]).getByText(/Preço da lista/)).toBeInTheDocument()
    expect(within(cards[1]).getByText('Disponibilidade consultada')).toBeInTheDocument()
    expect(within(cards[1]).getByRole('link')).toHaveAttribute('href', hotel.sourceUrl)
    expect(screen.getByText(/1\.500,00/)).toBeInTheDocument()
    expect(within(cards[1]).getByText(/60,00 em cobranças/)).toBeInTheDocument()
    expect(screen.getByText(/antes de 10\/05\/2032/)).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Ordenar hotéis'), { target: { value: 'rating' } })
    expect(screen.getAllByRole('article')[0]).toHaveTextContent('Hotel do Sol')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Cancelamento grátis' }))
    expect(screen.getAllByRole('article')).toHaveLength(1)
    fireEvent.change(screen.getByLabelText('Cidade'), { target: { value: 'Tampa' } })
    expect(screen.queryByRole('article')).toBeNull()
    expect(fetcher).toHaveBeenCalledTimes(3)
  })

  it('aplica datas, cabine, viajantes e filtros, exibindo o total de ida e volta e a média do grupo', async () => {
    const passengers = { adults: 2, children: 1, infants: 1 }
    const request: LiveRequest = { kind: 'flights', cabin: 'business', direct: true, sort: 'fastest',
      origin: 'GRU', destination: 'MCO', depart: checkIn, returnDate: checkOut, ...passengers }
    fetcher.mockResolvedValueOnce(create()).mockResolvedValueOnce(result(request, [], [flight]))
    render(<LiveTravel {...props} query={{ ...query, passengers }} />)
    fireEvent.click(button('Hotéis'))
    expect(await screen.findByRole('button', { name: 'Consultar hotéis' })).toBeDisabled()
    fireEvent.click(screen.getByRole('checkbox', { name: /apenas para os adultos/ }))
    expect(button('Consultar hotéis')).toBeEnabled()
    fireEvent.click(button('Voos'))
    fireEvent.click(screen.getByLabelText('Só voos diretos'))
    fireEvent.change(screen.getByLabelText('Ordenar voos'), { target: { value: 'fastest' } })
    await press('Consultar voos')
    expect(await screen.findByText('Total de ida e volta')).toBeInTheDocument()
    expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual(request)
    expect(screen.getByText(/10\.300,00/)).toBeInTheDocument()
    expect(screen.getByText(/2\.575,00 em média/)).toBeInTheDocument()
    expect(screen.getByText('Chega em 13/05')).toBeInTheDocument()
    expect(screen.getByText('MCO 09:00')).toBeInTheDocument()
    fireEvent.click(screen.getAllByText('Trechos e bagagem')[0])
    expect(screen.getAllByText(/Mão não informada · Despachada 0/)[0]).toBeVisible()
    expect(screen.getByRole('link', { name: /Abrir Google Flights/ })).toHaveAttribute('href', flight.sourceUrl)
  })

  it('descarta a consulta de outro destino sem exibir valores incorretos', async () => {
    fetcher.mockResolvedValueOnce(create()).mockResolvedValueOnce(result({ ...stay, place: 'Recife' }, [hotel]))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
    render(<LiveTravel {...props} />)
    fireEvent.click(button('Hotéis'))
    await press('Consultar hotéis')
    expect(await screen.findByText(/Não foi possível concluir/)).toBeInTheDocument()
    expect(screen.queryByText(hotel.name)).toBeNull()
  })

  it('cancela uma criação tardia após sair da conta sem apresentar o resultado', async () => {
    let resolve!: (response: Response) => void
    fetcher.mockReturnValueOnce(new Promise<Response>(done => { resolve = done }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
    const { rerender } = render(<LiveTravel {...props} />)
    fireEvent.click(button('Hotéis'))
    await press('Consultar hotéis')
    expect(button('Cancelar consulta')).toBeEnabled()
    auth.user = null
    rerender(<LiveTravel {...props} />)
    resolve(create())
    await waitFor(() => expect(fetcher).toHaveBeenCalledWith('/api/engine/live?jobId=job',
      expect.objectContaining({ method: 'DELETE', headers: { Authorization: 'Bearer test-token' } })))
    expect(screen.queryByText(hotel.name)).toBeNull()
  })

  it('não expõe erros brutos e oferece links externos sem enviar dados de sessão', async () => {
    fetcher.mockResolvedValueOnce(response({ error: 'secret server details' }, 429))
    render(<LiveTravel {...props} />)
    fireEvent.click(button('Hotéis'))
    await press('Consultar hotéis')
    expect(await screen.findByText(/cota diária foi atingida/)).toBeInTheDocument()
    expect(screen.queryByText(/secret server/)).toBeNull()
    expect(screen.getByRole('link', { name: 'eDreams' })).toHaveAttribute('href', 'https://www.edreams.com/hotels/')
    expect(screen.getByRole('link', { name: 'Skyscanner' })).toHaveAttribute('href', 'https://www.skyscanner.com.br/hotels')
  })

  it('recalcula a saída para só ida e bloqueia período inválido ou edição de uma data incompleta', async () => {
    render(<LiveTravel {...props} query={{ ...query, tripType: 'oneway', returnDate: null }} />)
    fireEvent.click(button('Hotéis'))
    expect(await screen.findByRole('button', { name: 'Consultar hotéis' })).toBeEnabled()
    expect(screen.getByLabelText('Saída')).toHaveValue('2032-05-13')
    fireEvent.change(screen.getByLabelText('Entrada'), { target: { value: '' } })
    expect(button('Consultar hotéis')).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Entrada'), { target: { value: '2032-05-31' } })
    expect(screen.getByLabelText('Saída')).toHaveValue('2032-06-01')
    fireEvent.change(screen.getByLabelText('Saída'), { target: { value: '2032-09-01' } })
    expect(button('Consultar hotéis')).toBeDisabled()
    expect(fetcher).toHaveBeenCalledOnce()
  })

  it('oculta a consulta paga sem configuração e mantém as opções externas', () => {
    auth.isConfigured = false
    render(<LiveTravel {...props} />)
    fireEvent.click(button('Hotéis'))
    expect(screen.getByText(/consulta ao vivo está indisponível/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Consultar hotéis' })).toBeNull()
    expect(screen.getByRole('link', { name: 'Booking.com' })).toHaveAttribute('href', 'https://www.booking.com/')
    expect(fetcher).not.toHaveBeenCalled()
  })
})


describe('TripEstimate', () => {
  const air = {
    jobId: 'air', status: 'done', flights: [{ ...flight, children: 0, infants: 0 }], hotels: [],
    request: {
      kind: 'flights', origin: 'GRU', destination: 'MCO', cabin: 'business', depart: checkIn, returnDate: checkOut,
      adults: 2, children: 0, infants: 0, direct: false, sort: 'best',
    },
  } as const
  const lodging = {
    jobId: 'stay', status: 'done' as const, hotels: [{ ...hotel, nights: 2, nightly: 750 },
      { ...hotel, nights: 2, nightly: 800, total: 1600, verified: false }], flights: [],
    request: { ...stay, checkIn: '2032-05-13' },
  }
  const options = { air: { ...air, flights: [...air.flights], hotels: [] }, stay: lodging, city: 'Orlando', country: 'US' }

  it('soma uma única vez o voo de ida e volta e o total da estadia', () => {
    render(<TripEstimate {...options} />)
    expect(screen.getByRole('status')).toHaveTextContent('11.800,00')
    fireEvent.change(screen.getByLabelText('Hotel da estimativa'), { target: { value: '1' } })
    expect(screen.getByRole('status')).toHaveTextContent('11.900,00')
    expect(screen.getByText(/disponibilidade a confirmar/)).toBeInTheDocument()
  })

  it('não combina outro destino, número de hóspedes ou data de chegada', () => {
    for (const change of [{ place: 'Lisboa' }, { country: 'PT' }, { adults: 3 }, { checkIn }, { checkOut: '2032-05-16' }]) {
      const { container } = render(<TripEstimate {...options}
        stay={{ ...lodging, request: { ...lodging.request, ...change } }} />)
      expect(container).toBeEmptyDOMElement()
    }
  })
})
