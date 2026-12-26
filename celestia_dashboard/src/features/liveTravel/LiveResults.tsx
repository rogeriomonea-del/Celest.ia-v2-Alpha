import { useState } from 'react'
import { ArrowRight, BadgeCheck, ExternalLink, Star } from 'lucide-react'
import type { LiveFlight, LiveHotel, LiveJob } from '../../shared/liveTravel'
import { fromISODate } from '../../utils/dates'
import { formatDuration } from '../../utils/format'

const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' })
const localTime = (iso: string) => iso.slice(8, 10) + '/' + iso.slice(5, 7) + ' · ' + iso.slice(11, 16)
const count = (n: number, word: string) => n + ' ' + word + (n === 1 ? '' : 's')

function Quote({ row }: { row: LiveFlight | LiveHotel }) {
  const hotel = row.source === 'booking'
  const party = hotel ? 0 : row.adults + row.children + row.infants
  return (
    <div className="flex flex-col gap-1 border-t border-slate-200 pt-3 sm:min-w-48 sm:items-end sm:border-l sm:border-t-0 sm:pl-5 sm:pt-0">
      <p className="text-xs font-medium text-slate-600">{hotel ? 'Total da estadia' : row.legs.length === 2 ? 'Total de ida e volta' : 'Total da ida'}</p>
      <strong className="text-xl font-bold tabular-nums text-indigo-800">{currency.format(row.total)}</strong>
      {hotel
        ? <p className="text-xs text-slate-600">{currency.format(row.nightly)} por noite em média</p>
        : party > 1 && <p className="text-xs text-slate-600">{currency.format(row.total / party)} em média por viajante</p>}
      <p className="text-xs text-slate-600">Visto em {new Date(row.fetchedAt).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}</p>
      {row.sourceUrl && <a href={row.sourceUrl} target="_blank" rel="noopener noreferrer"
        className="mt-2 inline-flex items-center gap-1.5 font-semibold text-indigo-700 hover:underline">
        {hotel ? 'Conferir no Booking.com' : 'Abrir Google Flights'}<ExternalLink size={14} aria-hidden="true" />
      </a>}
    </div>
  )
}

function FlightCard({ flight }: { flight: LiveFlight }) {
  return (
    <article className="flex flex-col justify-between gap-4 rounded-xl border border-slate-200 bg-white p-4 sm:flex-row">
      <div className="min-w-0 grow divide-y divide-slate-100">
        {flight.legs.map(({ segments, durationMinutes, stops, carryOn, checked }, index) => {
          const first = segments[0]
          const last = segments[segments.length - 1]
          return (
            <div key={index} className="py-3 first:pt-0 last:pb-0">
              <p className="text-xs font-medium text-slate-600">
                {index === 0 ? 'Ida' : 'Volta'} · {formatDuration(durationMinutes)} · {stops === 0 ? 'Direto' : count(stops, 'parada')}
              </p>
              <div className="mt-1 flex flex-wrap items-center gap-2 text-base font-bold tabular-nums">
                <span>{first.origin} {first.departLocal.slice(11, 16)}</span>
                <ArrowRight size={16} className="text-indigo-500" aria-hidden="true" />
                <span>{last.destination} {last.arriveLocal.slice(11, 16)}</span>
                {first.departLocal.slice(0, 10) !== last.arriveLocal.slice(0, 10) &&
                  <span className="text-xs font-medium text-indigo-700">Chega em {localTime(last.arriveLocal).slice(0, 5)}</span>}
              </div>
              <p className="mt-1 break-words text-sm text-slate-700">{segments.map(segment =>
                segment.airlineName + ' · ' + segment.airline + ' ' + segment.flightNumber).join(' / ')}</p>
              <details className="mt-2 text-xs text-slate-600">
                <summary className="cursor-pointer font-semibold text-indigo-700">Trechos e bagagem</summary>
                <ol className="mt-2 space-y-1">
                  {segments.map((s, i) => <li key={i}>
                    {s.airline} {s.flightNumber} · {s.origin} {localTime(s.departLocal)} → {s.destination} {localTime(s.arriveLocal)}
                  </li>)}
                </ol>
                <p className="mt-2">Bagagem do grupo · Mão {carryOn ?? 'não informada'} · Despachada {checked ?? 'não informada'}</p>
              </details>
            </div>
          )
        })}
      </div>
      <Quote row={flight} />
    </article>
  )
}

function HotelCard({ hotel }: { hotel: LiveHotel }) {
  return (
    <article className="flex flex-col justify-between gap-4 rounded-xl border border-slate-200 bg-white p-4 sm:flex-row">
      <div className="min-w-0 space-y-1.5 break-words">
        <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
          {hotel.verified
            ? <span className="inline-flex items-center gap-1 text-emerald-800"><BadgeCheck size={15} aria-hidden="true" />Disponibilidade consultada</span>
            : <span className="text-slate-600">Preço da lista · confirme a disponibilidade</span>}
          {hotel.sponsored && <span className="rounded bg-amber-50 px-2 py-1 text-amber-900">Patrocinado</span>}
        </div>
        <h4 className="text-base font-bold text-slate-900">{hotel.name}</h4>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-slate-600">
          {hotel.area && <span>{hotel.area}</span>}
          {hotel.stars !== null && <span className="inline-flex items-center gap-1">
            <Star size={14} className="fill-amber-400 text-amber-500" aria-hidden="true" />{count(hotel.stars, 'estrela')}
          </span>}
          {hotel.rating !== null && <span className="font-semibold text-indigo-800">
            {hotel.rating.toLocaleString('pt-BR')}/10
            {hotel.reviews !== null && ' · ' + hotel.reviews.toLocaleString('pt-BR') + (hotel.reviews === 1 ? ' avaliação' : ' avaliações')}
          </span>}
        </p>
        {hotel.room && <p className="text-sm text-slate-700">{hotel.room}</p>}
        <p className="text-xs text-slate-700">{hotel.freeCancellation === null ? 'Política de cancelamento não informada' :
          hotel.freeCancellation ? 'Cancelamento grátis' + (hotel.cancelBefore ? ' antes de ' + fromISODate(hotel.cancelBefore).toLocaleDateString('pt-BR') : '')
            : 'Sem cancelamento grátis'}</p>
        {hotel.fees !== null && hotel.fees > 0 && <p className="text-xs text-slate-600">{currency.format(hotel.fees)} em cobranças à parte já incluídas no total.</p>}
      </div>
      <Quote row={hotel} />
    </article>
  )
}

export function LiveResults({ job }: { job: LiveJob }) {
  const [free, setFree] = useState(false)
  const [sort, setSort] = useState('price')
  const { request, hotels, flights } = job
  if (!(request.kind === 'hotels' ? hotels : flights).length) return (
    <p role="status" className="mt-4 text-slate-700">
      {request.kind === 'hotels' ? 'Nenhuma hospedagem com preço para estas datas e este grupo.' : 'Nenhum voo com tarifa confirmada para estes critérios.'}
    </p>
  )
  const visible = hotels.filter(h => !free || h.freeCancellation === true)
    .sort((a, b) => sort === 'price' ? a.total - b.total : (b.rating ?? 0) - (a.rating ?? 0) || a.total - b.total)
  return (
    <section className="mt-5 space-y-3 rounded-xl bg-slate-50 p-2 sm:p-4" aria-label="Resultados ao vivo">
      <div className="flex flex-wrap items-center justify-between gap-3 p-1">
        <div>
          <h4 role="status" className="font-bold text-slate-900">
            {request.kind === 'hotels' ? visible.length + ' de ' + hotels.length + ' no Booking.com' : count(flights.length, 'itinerário') + ' no Google Flights'}
          </h4>
          <p className="mt-1 text-xs text-slate-600">
            {request.kind === 'hotels'
              ? count(request.adults, 'adulto') + ' · ' + count(request.rooms, 'quarto') + ' · ' + count(hotels[0].nights, 'noite') + ' · Média por noite para todos os quartos'
              : count(request.adults + request.children + request.infants, 'viajante') + ' · Horários locais de cada aeroporto'}
          </p>
        </div>
        {request.kind === 'hotels' && <div className="flex flex-wrap items-center gap-3">
          <label className="inline-flex items-center gap-2">
            <input className="h-4 w-4 accent-indigo-600" type="checkbox" checked={free} onChange={e => setFree(e.target.checked)} />
            Cancelamento grátis
          </label>
          <select className="min-h-10 rounded-lg border border-slate-300 bg-white px-2" aria-label="Ordenar hotéis"
            value={sort} onChange={e => setSort(e.target.value)}>
            <option value="price">Menor total</option>
            <option value="rating">Maior nota</option>
          </select>
        </div>}
      </div>
      {request.kind === 'hotels' ? visible.length > 0
        ? visible.map((hotel, i) => <HotelCard key={i} hotel={hotel} />)
        : <p role="status" className="text-slate-700">Nenhum hotel com cancelamento grátis nesta amostra.</p>
        : flights.map((flight, i) => <FlightCard key={i} flight={flight} />)}
      <p className="px-1 text-xs leading-5 text-slate-600">
        {request.kind === 'hotels'
          ? 'O total inclui os encargos informados. Confira o valor final e as condições de cancelamento no hotel.'
          : 'Bagagens adicionais podem ter custo.'}
        {request.kind === 'flights' && request.infants + request.children > 0 && ' A média divide o total pelo grupo. As tarifas individuais de crianças e bebês podem ser diferentes.'}
        {' '}Preços e disponibilidade podem mudar. Nenhuma reserva foi feita.
      </p>
    </section>
  )
}
