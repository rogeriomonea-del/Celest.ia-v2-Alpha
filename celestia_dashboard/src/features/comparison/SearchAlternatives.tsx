import { ReferencePanel } from './ReferencePanel'
import { useEffect, useState } from 'react'
import { CalendarDays, Check, ChevronDown, Copy, ExternalLink, Search } from 'lucide-react'
import type { SearchParams, SortKey } from '../../types'
import { startOfDay } from '../../utils/dates'
import { dateLabel, moveTrip, searchKey, skyLinks, tripDescription, type CheckedFare } from './searchOptions'

interface Props {
  query: SearchParams
  sort: SortKey
  direct: boolean
  history: CheckedFare[]
  onSearch: (params: SearchParams) => void
}

const action = 'inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg border border-indigo-200 bg-white px-3 py-2 text-sm font-semibold text-indigo-700 hover:bg-indigo-50'
const time = (stamp: number) => new Date(stamp).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
const price = (fare: CheckedFare) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: fare.currency }).format(fare.total)

function Outbound({ href, label }: { href: string; label: string }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={action}>
      {label}<ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
      <span className="sr-only"> (nova aba)</span>
    </a>
  )
}

function Providers({ query, sort, direct }: Pick<Props, 'query' | 'sort' | 'direct'>) {
  const [copied, setCopied] = useState<'idle' | 'ok' | 'failed'>('idle')
  const links = skyLinks(query, sort, direct)
  const summary = tripDescription(query)
  async function copyTrip() {
    try {
      await navigator.clipboard.writeText(summary)
      setCopied('ok')
    } catch {
      setCopied('failed')
    }
  }
  return (
    <div className="mt-4 grid gap-4 border-t border-slate-200 pt-4 text-sm md:grid-cols-2">
      <div>
        <h4 className="font-bold text-slate-900">Skyscanner</h4>
        <p className="my-2 text-slate-600">
          {links
            ? 'Confira a cabine e as datas no site. Passageiros de 12 a 17 anos precisam de ajuste de idade.'
            : 'Preencha a busca no site para indicar a idade dos passageiros e conferir as datas.'}
        </p>
        <div className="flex flex-wrap gap-2">
          <Outbound href={links?.day ?? 'https://www.skyscanner.com.br/'} label={links ? 'Ver estas datas' : 'Abrir Skyscanner'} />
          {links?.month && <Outbound href={links.month} label="Ver o mês" />}
        </div>
        {links?.month && <p className="mt-2 text-xs text-slate-500">O calendário mostra estimativas para um adulto em econômica.</p>}
      </div>
      <div>
        <h4 className="font-bold text-slate-900">eDreams</h4>
        <p className="my-2 text-slate-600">
          Preencha a busca no site. Confira a moeda, os aeroportos e o total do grupo. O preço Prime exige assinatura.
        </p>
        <div className="flex flex-wrap gap-2">
          <Outbound href="https://www.edreams.com/flights/" label="Abrir eDreams" />
          <button type="button" className={action} onClick={() => void copyTrip()}>
            {copied === 'ok' ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
            {copied === 'ok' ? 'Dados copiados' : 'Copiar dados da viagem'}
          </button>
        </div>
        {copied === 'failed' && <p className="mt-2 text-xs text-slate-600" role="alert">Selecione e copie o resumo da viagem acima.</p>}
      </div>
    </div>
  )
}

export function SearchAlternatives({ query, sort, direct, history, onSearch }: Props) {
  const [open, setOpen] = useState(false)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!open) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 15_000)
    return () => window.clearInterval(timer)
  }, [open, history])
  if (!query.departDate) return null
  const today = startOfDay(new Date(now))
  const choices = [-3, -2, -1, 0, 1, 2, 3].map(offset => {
    const trip = moveTrip(query, offset)
    const key = searchKey(trip)
    return { trip, key, offset, fare: history.find(r => r.key === key && r.checkedAt <= now && r.expiresAt > now) }
  })
  const seen = choices.filter(choice => choice.trip.departDate! >= today).flatMap(choice => choice.fare ? [choice.fare] : [])
  const comparable = seen.length > 1 && seen.every(row => row.currency === seen[0].currency)
  const lowest = comparable ? Math.min(...seen.map(row => row.total)) : null
  return (
    <div className="mb-5 rounded-2xl border border-indigo-100 bg-white shadow-sm">
      <button
        type="button" aria-expanded={open} aria-controls="trip-alternatives"
        onClick={() => { setOpen(!open); setNow(Date.now()) }}
        className="flex w-full items-center gap-3 rounded-2xl px-4 py-3 text-left text-sm font-semibold text-indigo-800 hover:bg-indigo-50"
      >
        <CalendarDays className="h-5 w-5 shrink-0" aria-hidden="true" />
        Comparar datas e consultar outros sites
        <ChevronDown className={'ml-auto h-4 w-4 shrink-0 transition-transform ' + (open ? 'rotate-180' : '')} aria-hidden="true" />
      </button>
      <div id="trip-alternatives" hidden={!open} className="px-4 pb-4">
        {open && (
          <>
            <p className="select-text text-sm font-semibold text-slate-800">{tripDescription(query)}</p>
            <p className="mt-1 text-xs leading-5 text-slate-600">
              Cada clique faz uma busca no Celest.ia{query.returnDate ? ' e mantém a duração da viagem' : ''}.
              {' '}Os valores são os menores totais do grupo nas datas consultadas, antes dos filtros.
            </p>
            <div className="mt-3 grid grid-cols-3 gap-2 lg:grid-cols-7">
              {choices.map(({ trip, key, offset, fare }) => {
                const depart = trip.departDate!
                const past = depart < today
                const label = dateLabel(depart) + (trip.returnDate ? ' – ' + dateLabel(trip.returnDate) : '')
                const best = !past && fare && fare.total === lowest
                return (
                  <button type="button" key={key} disabled={past} aria-current={offset === 0 ? 'date' : undefined}
                    onClick={() => onSearch(trip)}
                    className={'flex min-h-20 flex-col items-center justify-center gap-1 rounded-xl border px-1 py-2 text-xs hover:border-indigo-500 disabled:opacity-50 lg:min-h-24 ' +
                      (offset === 0 ? 'col-span-3 border-indigo-500 bg-indigo-50 lg:col-span-1' : 'border-slate-200 bg-white')}>
                    <span className="text-[11px] font-semibold text-slate-700 sm:text-xs">
                      {offset === 0 && <span className="lg:hidden">Busca atual · </span>}{label}
                    </span>
                    {past ? 'Data passada' : fare ? (
                      <>
                        <span className={'max-w-full break-words text-xs font-bold sm:text-sm ' + (best ? 'text-emerald-700' : 'text-indigo-800')}>{price(fare)}</span>
                        <span className="text-slate-600">{best ? 'Menor · ' : 'Visto às '}{time(fare.checkedAt)}</span>
                      </>
                    ) : <span className="inline-flex items-center gap-1 font-semibold text-indigo-700"><Search size={12} aria-hidden="true" />Consultar</span>}
                  </button>
                )
              })}
            </div>
            <ReferencePanel key={"references-" + searchKey(query)} query={query} />
            <Providers key={searchKey(query)} query={query} sort={sort} direct={direct} />
          </>
        )}
      </div>
    </div>
  )
}
