import { useEffect, useRef, useState } from 'react'
import skyAttribution from '../../assets/powered-by-skyscanner.webp'
import { useAuth } from '../../auth/context'
import {
  referenceCreatedSchema, referenceJobSchema, type ReferenceJob,
} from '../../shared/references'
import type { SearchParams } from '../../types'
import { toISODate } from '../../utils/dates'

const endpoint = '/api/engine/references'
const sources = { google_flights: 'Google Flights via Firecrawl', skyscanner: 'Skyscanner', copa: 'Copa', gol: 'GOL', latam: 'LATAM', azul: 'Azul' }
const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' })
const unavailable = 'A consulta adicional está indisponível. Você ainda pode conferir os sites abaixo.'

class SearchIssue extends Error {}

async function read(response: Response) {
  if (response.status === 401) throw new SearchIssue('Entre novamente para consultar outras fontes.')
  if (response.status === 429) throw new SearchIssue('Há uma consulta ativa ou o limite de buscas foi atingido.')
  if (!response.ok) throw new SearchIssue(unavailable)
  return response.json() as Promise<unknown>
}

/** Each run owns its cancellation. An old response must not replace a new search. */
interface Run {
  cancelled: boolean
  id?: string
  timer?: number
  headers: { Authorization: string }
}

function jobUrl(id: string) {
  return endpoint + '?jobId=' + encodeURIComponent(id)
}

function stop(run: Run | null) {
  if (!run) return
  run.cancelled = true
  window.clearTimeout(run.timer)
  // If creation is still in flight, dispose of the job when we learn its ID.
  if (run.id) void fetch(jobUrl(run.id), {
    method: 'DELETE', headers: run.headers, keepalive: true,
  }).catch(() => undefined)
}

export function ReferencePanel({ query }: { query: SearchParams }) {
  const { isConfigured, user, session, openLogin } = useAuth()
  const [enabled, setEnabled] = useState(false)
  const [pending, setPending] = useState(false)
  const [result, setResult] = useState<ReferenceJob | null>(null)
  const [message, setMessage] = useState('')
  const current = useRef<Run | null>(null)
  const depart = query.departDate && toISODate(query.departDate)

  useEffect(() => {
    if (!isConfigured) return
    const controller = new AbortController()
    void fetch(endpoint, { signal: controller.signal, cache: 'no-store' })
      .then(async res => res.ok && (await res.json())?.enabled === true)
      .then(on => { if (!controller.signal.aborted) setEnabled(on) })
      .catch(() => undefined)
    return () => controller.abort()
  }, [isConfigured])

  useEffect(() => {
    setPending(false)
    setMessage('')
    setResult(null)
    return () => { stop(current.current); current.current = null }
  }, [user?.id])

  if (!enabled || !depart) return null

  function cancel() {
    stop(current.current)
    current.current = null
    setPending(false)
    setMessage('Consulta interrompida.')
  }

  async function search() {
    if (!user || !session?.access_token) { openLogin(); return }
    if (current.current) return
    const run: Run = { cancelled: false, headers: { Authorization: 'Bearer ' + session.access_token } }
    current.current = run
    setPending(true)
    setMessage('')
    setResult(null)
    const until = Date.now() + 105_000

    function fail(error: unknown) {
      if (run.cancelled) return
      stop(run)
      current.current = null
      setPending(false)
      setMessage(error instanceof SearchIssue ? error.message : unavailable)
    }

    async function poll(id: string) {
      if (run.cancelled) return
      try {
        if (Date.now() >= until) throw new SearchIssue('O tempo de consulta acabou. Tente novamente mais tarde.')
        const job = referenceJobSchema.parse(await read(await fetch(jobUrl(id), {
          headers: run.headers, signal: AbortSignal.timeout(12_000), cache: 'no-store',
        })))
        if (run.cancelled) return
        if (job.jobId !== id) throw new SearchIssue(unavailable)
        if (job.status === 'running' || job.status === 'queued') {
          run.timer = window.setTimeout(() => void poll(id), 2000)
          return
        }
        current.current = null
        setPending(false)
        if (job.status !== 'done') { setMessage(unavailable); return }
        const rows = job.rows.filter(row => row.origin === query.origin.code
          && row.destination === query.destination.code && row.depart === depart && row.cabin === query.cabin
          && (row.source !== 'skyscanner' || row.cabin === 'economy'))
        setResult({ ...job, rows })
        if (!rows.length) setMessage('Nenhum preço confirmado para este trecho e esta cabine.')
      } catch (error) { fail(error) }
    }

    try {
      const created = referenceCreatedSchema.parse(await read(await fetch(endpoint, {
        method: 'POST', headers: { ...run.headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ origin: query.origin.code, destination: query.destination.code, depart, cabin: query.cabin }),
        signal: AbortSignal.timeout(15_000),
      })))
      run.id = created.jobId
      if (run.cancelled) { stop(run); return }
      await poll(run.id)
    } catch (error) { fail(error) }
  }

  return (
    <section className="mt-4 rounded-xl bg-slate-50 p-4 text-sm" aria-label="Preços de referência">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h4 className="font-bold text-slate-900">Referências da ida · 1 adulto</h4>
          <p className="mt-1 text-xs text-slate-600">A consulta usa uma unidade da cota diária, mesmo se for cancelada. Estes valores ficam fora do ranking.</p>
        </div>
        <button type="button" className="rounded-lg bg-indigo-600 px-4 py-2.5 font-semibold text-white hover:bg-indigo-700"
          onClick={pending ? cancel : () => void search()}>
          {pending ? 'Cancelar consulta' : user ? 'Consultar referências' : 'Entrar para consultar'}
        </button>
      </div>
      <div aria-live="polite" className="text-slate-700">
        {(message || pending) && <p className="mt-3">{pending ? 'Consultando fontes disponíveis…' : message}</p>}
        {result?.rows.map(row => (
          <div key={row.source} className="mt-3 flex flex-wrap items-baseline gap-x-4 gap-y-1 border-t border-slate-200 pt-3">
            {row.sourceUrl
              ? <a href={row.sourceUrl} target="_blank" rel="noopener noreferrer" className="font-semibold text-indigo-700 underline">{sources[row.source]} ↗</a>
              : <span>{sources[row.source]}</span>}
            <strong>{brl.format(row.priceBrl)}</strong>
            <span className="text-xs">Consultado em {new Date(row.fetchedAt).toLocaleString('pt-BR')}
              {row.source === 'skyscanner' ? ' · Estimativa de até 4 dias atrás'
                : row.source === 'google_flights' ? ' · Amostra da primeira página' : ' · Confirme no site da companhia'}
              {Date.now() - Date.parse(row.fetchedAt) > 1_800_000 && ' · O preço pode ter mudado'}
            </span>
          </div>
        ))}
        {result?.rows.some(row => row.source === 'skyscanner') && (
          <a href="https://www.skyscanner.net/" target="_blank" rel="noopener noreferrer" className="mt-3 inline-block">
            <img src={skyAttribution} width={176} className="h-auto" alt="Powered by Skyscanner" />
          </a>
        )}
        {result && result.blocked.length > 0 && <p className="mt-2 text-xs">
          Acesso bloqueado em {result.blocked.map(source => sources[source]).join(', ')}.
        </p>}
      </div>
    </section>
  )
}
