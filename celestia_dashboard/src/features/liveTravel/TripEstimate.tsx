import { useState } from 'react'
import type { LiveFlight, LiveHotel, LiveJob } from '../../shared/liveTravel'

interface Props {
  air: LiveJob
  stay: LiveJob
  city: string
  country: string
}

const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' })
const input = 'mt-1 block w-full min-w-0 truncate rounded-lg border border-indigo-200 bg-white p-2.5 text-sm font-normal text-slate-900'

/** The return price is already a complete fare. Never extrapolate a stay or an extra passenger. */
export function TripEstimate({ air, stay, city, country }: Props) {
  const f = air.request
  const s = stay.request
  if (f.kind !== 'flights' || s.kind !== 'hotels' || !f.returnDate || f.returnDate !== s.checkOut
    || f.children || f.infants || f.adults !== s.adults || s.country !== country
    || s.place.localeCompare(city, 'pt-BR', { sensitivity: 'base' }) !== 0 || !stay.hotels.length) return null
  const matching = air.flights.filter(row => row.legs[0].segments.slice(-1)[0]?.arriveLocal.slice(0, 10) === s.checkIn)
  if (!matching.length) return null
  return <Estimate key={air.jobId + '/' + stay.jobId} flights={matching.sort((a, b) => a.total - b.total)}
    hotels={[...stay.hotels].sort((a, b) => a.total - b.total)} />
}

function Estimate({ flights, hotels }: { flights: LiveFlight[]; hotels: LiveHotel[] }) {
  const [flight, chooseFlight] = useState(0)
  const [hotel, chooseHotel] = useState(0)
  const selected = hotels[hotel]
  const fare = flights[flight].total
  const total = (Math.round(fare * 100) + Math.round(selected.total * 100)) / 100
  return (
    <section className="mt-4 rounded-xl bg-indigo-50 p-4 text-indigo-950" aria-label="Estimativa da viagem">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-bold">Voo + hotel</h4>
        <output aria-live="polite" className="text-lg font-bold tabular-nums">{currency.format(total)}</output>
      </div>
      <div className="mt-3 grid gap-3 md:grid-cols-2">
        <label className="min-w-0 text-xs font-semibold">Ida e volta
          <select aria-label="Voo da estimativa" className={input} value={flight} onChange={e => chooseFlight(Number(e.target.value))}>
            {flights.map((flight, i) => {
              const back = flight.legs[1].segments[0]
              return <option key={i} value={i}>Volta {back.airline} {back.flightNumber} às {back.departLocal.slice(11, 16)} · {currency.format(flight.total)}</option>
            })}
          </select>
        </label>
        <label className="min-w-0 text-xs font-semibold">Hotel para {selected.nights} {selected.nights === 1 ? 'noite' : 'noites'}
          <select aria-label="Hotel da estimativa" className={input} value={hotel} onChange={e => chooseHotel(Number(e.target.value))}>
            {hotels.map((h, i) => <option key={i} value={i}>{h.name} · {currency.format(h.total)}</option>)}
          </select>
        </label>
      </div>
      <p className="mt-3 text-sm">{selected.name} · {currency.format(fare)} de voo + {currency.format(selected.total)} de hospedagem.</p>
      <p className="mt-1 text-xs leading-5 text-slate-700">
        Estimativa para compras separadas. {selected.verified ? 'Disponibilidade do hotel consultada.' : 'Preço da lista, com disponibilidade a confirmar.'}
        {' '}Confira os preços finais antes de reservar.
      </p>
    </section>
  )
}
