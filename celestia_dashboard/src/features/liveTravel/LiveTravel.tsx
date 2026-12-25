import { useState, type FormEvent } from 'react'
import { BedDouble, ChevronDown, ExternalLink, LoaderCircle, Plane, Search } from 'lucide-react'
import { useAuth } from '../../auth/context'
import type { SearchParams, SortKey } from '../../types'
import { liveRequestSchema, type LiveRequest } from '../../shared/liveTravel'
import { addDays, fromISODate, toISODate } from '../../utils/dates'
import { formatShortDate } from '../../utils/format'
import { searchKey, tripDescription } from '../comparison/searchOptions'
import { TripEstimate } from './TripEstimate'
import { LiveResults } from './LiveResults'
import { useLiveTravel } from './useLiveTravel'

type Kind = LiveRequest['kind']
type Stay = Extract<LiveRequest, { kind: 'hotels' }>
interface Props { query: SearchParams; searched: boolean; sort: SortKey; direct: boolean }
const field = 'mt-1 block min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 text-base font-medium text-slate-900 focus:border-indigo-500 focus:ring-indigo-500 sm:text-sm'
const countries: Record<string, string> = {
  Brasil: 'BR', Portugal: 'PT', Espanha: 'ES', França: 'FR', 'Reino Unido': 'GB',
  Itália: 'IT', Holanda: 'NL', Alemanha: 'DE', 'Estados Unidos': 'US', Argentina: 'AR',
  Chile: 'CL', Panamá: 'PA', 'Emirados Árabes': 'AE',
}

function initialStay(q: SearchParams): Stay {
  const { country, city } = q.destination
  const arrival = q.departDate ?? addDays(new Date(), 1)
  const end = q.returnDate && q.returnDate > arrival ? q.returnDate : addDays(arrival, 1)
  return {
    kind: 'hotels', place: city, country: countries[country] ?? (/^[A-Z]{2}$/.test(country) ? country : ''),
    checkIn: toISODate(arrival), checkOut: toISODate(end), adults: q.passengers.adults, rooms: 1,
  }
}

function StayFields({ stay, setStay }: { stay: Stay; setStay: (value: Stay) => void }) {
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' }).format(new Date())
  const arrival = new Date(stay.checkIn + 'T00:00:00')
  const start = Number.isFinite(+arrival) ? arrival : fromISODate(today)
  return (
    <div className="grid grid-cols-2 gap-3 text-xs font-semibold text-slate-700 md:grid-cols-4 xl:grid-cols-[2fr_1fr_1.5fr_1.5fr_1fr_1fr]">
      <label className="min-w-0">Cidade
        <input className={field} value={stay.place} placeholder="Ex. Orlando" required maxLength={100}
          onChange={e => setStay({ ...stay, place: e.target.value })} />
      </label>
      <label className="min-w-0">País (sigla)
        <input className={field} value={stay.country} required maxLength={2} pattern="[A-Z]{2}"
          list="live-country" placeholder="Ex. US" autoCapitalize="characters"
          onChange={e => setStay({ ...stay, country: e.target.value.toUpperCase() })} />
      </label>
      <datalist id="live-country">
        {Object.entries(countries).map(([label, code]) => <option key={code} value={code}>{label}</option>)}
      </datalist>
      <label className="min-w-0">Entrada
        <input className={field} type="date" min={today} value={stay.checkIn} required
          onChange={e => {
            const checkIn = e.target.value
            const selection = new Date(checkIn + 'T00:00:00')
            const checkOut = Number.isFinite(+selection) && checkIn >= stay.checkOut
              ? toISODate(addDays(selection, 1)) : stay.checkOut
            setStay({ ...stay, checkIn, checkOut })
          }} />
      </label>
      <label className="min-w-0">Saída
        <input className={field} type="date" min={toISODate(addDays(start, 1))} max={toISODate(addDays(start, 90))}
          value={stay.checkOut} required onChange={e => setStay({ ...stay, checkOut: e.target.value })} />
      </label>
      <label>Adultos
        <select className={field} value={stay.adults} onChange={e => {
          const adults = Number(e.target.value)
          setStay({ ...stay, adults, rooms: Math.min(adults, stay.rooms) })
        }}>
          {Array.from({ length: 9 }, (_, i) => <option key={i}>{i + 1}</option>)}
        </select>
      </label>
      <label>Quartos
        <select className={field} value={stay.rooms} onChange={e => setStay({ ...stay, rooms: Number(e.target.value) })}>
          {Array.from({ length: stay.adults }, (_, i) => <option key={i}>{i + 1}</option>)}
        </select>
      </label>
    </div>
  )
}

export function LiveTravel(props: Props) {
  const { user } = useAuth()
  return <TravelPanel key={[user?.id, searchKey(props.query), props.searched].join('|')} {...props} />
}

function TravelPanel({ query, searched, sort, direct }: Props) {
  const [kind, setKind] = useState<Kind | null>(null)
  const [stay, setStay] = useState(() => initialStay(query))
  const [order, setOrder] = useState(sort)
  const [nonstop, setNonstop] = useState(direct)
  const [adultsOnly, setAdultsOnly] = useState(false)
  const { pending, message, search, jobs, cancel, enabled, login } = useLiveTravel(kind !== null)
  const hotel = kind === 'hotels'
  const hasChildren = query.passengers.children + query.passengers.infants > 0
  const unsupported = hotel && hasChildren && !adultsOnly
  const trip = liveRequestSchema.safeParse({
    kind: 'flights', origin: query.origin.code, destination: query.destination.code,
    depart: query.departDate && toISODate(query.departDate),
    returnDate: query.tripType === 'roundtrip' && query.returnDate ? toISODate(query.returnDate) : null,
    ...query.passengers, cabin: query.cabin, direct: nonstop, sort: order,
  })
  const lodging = liveRequestSchema.safeParse(stay)
  const parsed = hotel ? lodging : trip
  const combine = trip.success && lodging.success
    && JSON.stringify(trip.data) === JSON.stringify(jobs.flights?.request)
    && JSON.stringify(lodging.data) === JSON.stringify(jobs.hotels?.request)
  const job = kind && jobs[kind]
  const matches = parsed.success && job && JSON.stringify(parsed.data) === JSON.stringify(job.request)

  function toggle(next: Kind) {
    cancel(false)
    if (next === 'flights' && kind !== next && !jobs.flights) {
      setOrder(sort)
      setNonstop(direct)
    }
    setKind(current => current === next ? null : next)
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    if (kind && parsed.success && !unsupported) void search(parsed.data)
  }

  const buttons = [
    { key: 'hotels', name: 'Hotéis', icon: BedDouble },
    { key: 'flights', name: 'Voos', icon: Plane },
  ] as const
  return (
    <section className="mb-5 rounded-2xl border border-indigo-100 bg-white text-sm shadow-sm" aria-label="Consultas ao vivo">
      <div className="flex flex-wrap items-center justify-between gap-3 p-4">
        <div>
          <h3 className="font-bold text-slate-900">{searched ? 'Compare preços ao vivo' : 'Encontre sua hospedagem'}</h3>
          <p className="mt-0.5 text-xs text-slate-600">{searched ? 'Google Flights e Booking.com' : 'Booking.com'} via Firecrawl</p>
        </div>
        <div className="flex grow gap-2 sm:grow-0">
          {buttons.map(({ key, name, icon: Icon }) => (searched || key === 'hotels') && (
            <button type="button" key={key} aria-expanded={kind === key} aria-controls="live-search" disabled={pending}
              className={'inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl px-4 font-semibold transition-colors ' +
                (kind === key ? 'bg-indigo-600 text-white' : 'bg-indigo-50 text-indigo-800 hover:bg-indigo-100')}
              onClick={() => toggle(key)}>
              <Icon size={17} aria-hidden="true" />{name}
              <ChevronDown className={kind === key ? 'rotate-180' : ''} size={15} aria-hidden="true" />
            </button>
          ))}
        </div>
      </div>
      <div id="live-search" hidden={!kind}>
        {kind && <div className="border-t border-indigo-100 p-4 sm:p-5">
          <form onSubmit={submit}>
            <fieldset disabled={pending} className="min-w-0 space-y-3">
              {hotel ? <>
                <StayFields stay={stay} setStay={setStay} />
                <p className="text-xs leading-5 text-slate-600">
                  {parsed.success && <strong className="mr-2 text-slate-800">{formatShortDate(fromISODate(stay.checkIn))} – {formatShortDate(fromISODate(stay.checkOut))}</strong>}
                  De 1 a 90 noites, apenas para adultos. Confira a chegada em voos noturnos.
                </p>
                {hasChildren && <label className="inline-flex items-center gap-2">
                  <input type="checkbox" checked={adultsOnly} onChange={e => setAdultsOnly(e.target.checked)} />
                  Consultar hospedagem apenas para os adultos, sem crianças e bebês
                </label>}
              </> : <>
                <p className="font-semibold text-slate-800">{tripDescription(query)}</p>
                <div className="flex flex-wrap items-center gap-4">
                  <label className="text-xs font-semibold text-slate-700">Ordenar voos
                    <select className={field} value={order} onChange={e => setOrder(e.target.value as SortKey)}>
                      <option value="best">Recomendados</option>
                      <option value="cheapest">Menor preço</option>
                      <option value="fastest">Menor duração</option>
                    </select>
                  </label>
                  <label className="inline-flex min-h-11 items-center gap-2 font-medium text-slate-700">
                    <input className="h-4 w-4 accent-indigo-600" type="checkbox" checked={nonstop}
                      onChange={e => setNonstop(e.target.checked)} />Só voos diretos
                  </label>
                </div>
                <p className="text-xs text-slate-600">Amostra da primeira página do Google Flights.
                  {query.returnDate && ' A busca escolhe uma única ida pela ordenação selecionada e compara as voltas pelo total da viagem.'}</p>
              </>}
            </fieldset>
            {!parsed.success && <p role="alert" className="mt-2 text-sm text-amber-800">
              {hotel ? 'Confira a cidade, o país e o período da hospedagem.' : 'Revise as datas, os aeroportos e os passageiros. São permitidos até 9 viajantes e 1 bebê no colo por adulto.'}
            </p>}
            <div className="mt-4 flex flex-wrap items-center gap-3">
              {enabled ? <>
                {pending
                  ? <button type="button" onClick={() => cancel()} className="rounded-xl border border-slate-300 px-4 py-3 font-semibold text-slate-700">Cancelar consulta</button>
                  : <button type="submit" disabled={!parsed.success || unsupported}
                    className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-indigo-600 px-5 font-semibold text-white hover:bg-indigo-700 disabled:bg-slate-300 disabled:text-slate-700">
                    <Search size={16} aria-hidden="true" />
                    {login ? 'Entrar para consultar' : hotel ? 'Consultar hotéis' : 'Consultar voos'}
                  </button>}
                <span className="text-xs text-slate-600">Cada consulta usa 1 unidade da cota diária, mesmo se cancelada.</span>
              </> : <span className="text-slate-600">{enabled === null ? 'Conferindo conexão…' : hotel
                ? 'A consulta ao vivo está indisponível. Pesquise nos sites abaixo.'
                : 'A consulta ao vivo está indisponível. Acesse o Skyscanner e a eDreams em “Comparar datas e consultar outros sites”.'}</span>}
            </div>
          </form>
          <div role="status" aria-live="polite" className="text-slate-700">
            {pending && <p className="mt-4 flex items-center gap-2">
              <LoaderCircle className="animate-spin text-indigo-600" size={18} aria-hidden="true" />
              {hotel ? 'Consultando tarifas e disponibilidade…' : 'Consultando itinerários e preços…'}
            </p>}
            {message && <p className="mt-4">{message}</p>}
          </div>
          {combine && jobs.flights && jobs.hotels &&
            <TripEstimate air={jobs.flights} stay={jobs.hotels} city={query.destination.city} country={initialStay(query).country} />}
          {job && matches && !unsupported && <LiveResults job={job} />}
          {hotel && <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-slate-200 pt-3 text-xs text-slate-600">
            <span>Pesquisar hotéis em outro site</span>
            {[
              ['Skyscanner', 'https://www.skyscanner.com.br/hotels'],
              ['eDreams', 'https://www.edreams.com/hotels/'],
              ['Booking.com', 'https://www.booking.com/'],
            ].map(([name, url]) => <a key={url} href={url} target="_blank" rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-semibold text-indigo-700 hover:underline">
              {name}<ExternalLink size={13} aria-hidden="true" />
            </a>)}
          </div>}
        </div>}
      </div>
    </section>
  )
}
