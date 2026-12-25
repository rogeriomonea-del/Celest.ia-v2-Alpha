import { useEffect, useRef, useState } from 'react'
import { useAuth } from '../../auth/context'
import { referenceCreatedSchema } from '../../shared/references'
import { liveJobSchema, type LiveJob, type LiveRequest } from '../../shared/liveTravel'

const endpoint = '/api/engine/live'
const jobUrl = (id: string) => endpoint + '?jobId=' + encodeURIComponent(id)
const unavailable = 'Não foi possível concluir esta consulta. Tente novamente mais tarde.'
class QueryError extends Error {}

async function read(response: Response) {
  if (response.status === 401) throw new QueryError('Entre novamente na sua conta para consultar preços.')
  if (response.status === 429) throw new QueryError('Há uma consulta em andamento ou a cota diária foi atingida.')
  if (response.status === 400) throw new QueryError('Revise os dados da viagem e tente novamente.')
  if (!response.ok) throw new QueryError(unavailable)
  return response.json() as Promise<unknown>
}

interface Run {
  id?: string
  headers: { Authorization: string }
  timer?: number
  cancelled: boolean
}

function stop(run: Run | null) {
  if (!run) return
  run.cancelled = true
  window.clearTimeout(run.timer)
  if (run.id) void fetch(jobUrl(run.id), {
    method: 'DELETE', headers: run.headers, keepalive: true,
  }).catch(() => undefined)
}

/** Keep the last result for each tab. The parent is keyed by user and itinerary. */
export function useLiveTravel(open: boolean) {
  const { isConfigured, user, session, openLogin } = useAuth()
  const [enabled, setEnabled] = useState<boolean | null>(isConfigured ? null : false)
  const [pending, setPending] = useState(false)
  const [message, setMessage] = useState('')
  const [jobs, setJobs] = useState<Partial<Record<LiveRequest['kind'], LiveJob>>>({})
  const current = useRef<Run | null>(null)

  useEffect(() => {
    if (!isConfigured || !open) return
    let active = true
    void fetch(endpoint, { signal: AbortSignal.timeout(10_000), cache: 'no-store' })
      .then(async res => res.ok && (await res.json())?.enabled === true)
      .then(ok => { if (active) setEnabled(ok) })
      .catch(() => { if (active) setEnabled(false) })
    return () => { active = false }
  }, [isConfigured, open])

  useEffect(() => () => { stop(current.current); current.current = null }, [])

  function cancel(notify = true) {
    stop(current.current)
    current.current = null
    setPending(false)
    setMessage(notify ? 'Consulta interrompida.' : '')
  }

  async function search(request: LiveRequest) {
    if (!enabled || current.current) return
    if (!user || !session?.access_token) { openLogin(); return }
    const run: Run = { cancelled: false, headers: { Authorization: 'Bearer ' + session.access_token } }
    current.current = run
    setJobs(last => ({ ...last, [request.kind]: undefined }))
    setMessage('')
    setPending(true)
    const deadline = Date.now() + 125_000
    function fail(error: unknown) {
      if (run.cancelled) return
      cancel(false)
      setMessage(error instanceof QueryError ? error.message : unavailable)
    }
    async function poll(id: string) {
      if (run.cancelled) return
      try {
        if (Date.now() >= deadline) throw new QueryError('A consulta expirou. Tente novamente mais tarde.')
        const job = liveJobSchema.parse(await read(await fetch(jobUrl(id), {
          headers: run.headers, signal: AbortSignal.timeout(15_000), cache: 'no-store',
        })))
        if (run.cancelled) return
        // Both request objects have passed through the same schema, including key order.
        if (job.jobId !== id || JSON.stringify(job.request) !== JSON.stringify(request)) throw new QueryError(unavailable)
        if (job.status === 'queued' || job.status === 'running') {
          run.timer = window.setTimeout(() => void poll(id), 2_000)
          return
        }
        current.current = null
        setPending(false)
        if (job.status !== 'done') { setMessage(unavailable); return }
        setJobs(last => ({ ...last, [request.kind]: job }))
      } catch (error) { fail(error) }
    }
    try {
      const created = referenceCreatedSchema.parse(await read(await fetch(endpoint, {
        method: 'POST', headers: { ...run.headers, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(15_000), body: JSON.stringify(request),
      })))
      run.id = created.jobId
      // A user can close the panel before creation returns the server's cancellation ID.
      if (run.cancelled) { stop(run); return }
      await poll(run.id)
    } catch (error) { fail(error) }
  }

  return { enabled, login: !user || !session?.access_token, search, pending, cancel, message, jobs }
}
