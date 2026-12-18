import { Fragment, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { api } from '../../api/client'
import type { TimesheetPerson, TimesheetSettings, TimesheetStatus, TimesheetWeek } from '../../api/types'
import { useAuth } from '../../components/authContext'
import { formatDateTime } from '../../lib/dates'

// Tool Timesheet: i timesheet Wrike della settimana delle persone con ore
// sui Progetti dell'utente (routers/tools_timesheets.py), con approvazione
// e rifiuto. In Wrike l'approvazione vale per l'intero timesheet della
// persona, anche per le ore su altri progetti (righe in grigio).

const STATUS_LABEL: Record<TimesheetStatus | 'none', string> = {
  Pending: 'Da approvare',
  NotSubmitted: 'Non inviato',
  Approved: 'Approvato',
  Rejected: 'Respinto',
  none: 'Nessun timesheet',
}
const STATUS_COLOR: Record<TimesheetStatus | 'none', string> = {
  Pending: '#b26a00',
  NotSubmitted: '#7a7a7a',
  Approved: '#2e7d32',
  Rejected: '#c62828',
  none: '#9e9e9e',
}
const STATUS_ORDER: (TimesheetStatus | 'none')[] = ['Pending', 'NotSubmitted', 'Rejected', 'Approved', 'none']
const DAY_NAMES = ['Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab', 'Dom']
// Ore attese in una settimana (sotto o sopra: segnalate).
const WEEK_HOURS = 40

const statusOf = (p: TimesheetPerson): TimesheetStatus | 'none' => p.status ?? 'none'

function isoDay(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function mondayOf(d: Date): Date {
  const copy = new Date(d.getFullYear(), d.getMonth(), d.getDate())
  copy.setDate(copy.getDate() - ((copy.getDay() + 6) % 7))
  return copy
}

function addDays(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number)
  return isoDay(new Date(y, m - 1, d + days))
}

const shortDate = (iso: string) => {
  const [, m, d] = iso.split('-')
  return `${d}/${m}`
}

const hours = (h: number) => (h ? (Number.isInteger(h) ? String(h) : h.toFixed(2).replace(/0$/, '')) : '')

function toggled(set: Set<string>, value: string): Set<string> {
  const next = new Set(set)
  if (!next.delete(value)) next.add(value)
  return next
}

function StatusBadge({ person }: { person: TimesheetPerson }) {
  const s = statusOf(person)
  const tip = [
    person.submitted_at && `Inviato il ${formatDateTime(person.submitted_at.replace('Z', ''))}`,
    person.approved_at &&
      `${s === 'Rejected' ? 'Respinto' : 'Approvato'} il ${formatDateTime(person.approved_at.replace('Z', ''))}${person.approver ? ` da ${person.approver}` : ''}`,
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <span
      title={tip || undefined}
      style={{
        color: STATUS_COLOR[s],
        border: `1px solid ${STATUS_COLOR[s]}`,
        borderRadius: 999,
        padding: '1px 8px',
        fontSize: 12,
        whiteSpace: 'nowrap',
      }}
    >
      {STATUS_LABEL[s]}
    </span>
  )
}

export function TimesheetsPage() {
  const { can } = useAuth()
  const queryClient = useQueryClient()
  const [week, setWeek] = useState(() => isoDay(mondayOf(new Date())))
  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: ['timesheets', week],
    queryFn: () => api.tools.timesheets.week(week),
    staleTime: 60_000,
  })
  const [hiddenStatuses, setHiddenStatuses] = useState<Set<string>>(new Set())
  const [project, setProject] = useState('')
  const [search, setSearch] = useState('')
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [messages, setMessages] = useState<string[]>([])

  const change = useMutation({
    mutationFn: ({ ids, status }: { ids: string[]; status: 'Approved' | 'Rejected' | 'Pending' }) =>
      api.tools.timesheets.setStatus(week, ids, status),
    onSuccess: (results) => {
      const names = new Map((data?.people ?? []).map((p) => [p.timesheet_id, p.name]))
      const failed = results.filter((r) => !r.ok)
      const okCount = results.length - failed.length
      setMessages([
        ...(okCount ? [`Aggiornati ${okCount} timesheet su Wrike.`] : []),
        ...failed.map((r) => `${names.get(r.timesheet_id) ?? r.timesheet_id}: ${r.message}`),
      ])
      setSelected(new Set())
      queryClient.invalidateQueries({ queryKey: ['timesheets', week] })
    },
    onError: (e) => setMessages([(e as Error).message]),
  })

  const goWeek = (delta: number) => {
    setWeek((w) => addDays(w, delta * 7))
    setSelected(new Set())
    setMessages([])
  }

  const people = data?.people ?? []
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const visible = people
    .filter((p) => !hiddenStatuses.has(statusOf(p)))
    .filter((p) => !project || p.rows.some((r) => r.project === project))
    .filter((p) => words.every((w) => p.name.toLowerCase().includes(w)))
    .sort(
      (a, b) =>
        STATUS_ORDER.indexOf(statusOf(a)) - STATUS_ORDER.indexOf(statusOf(b)) || a.name.localeCompare(b.name),
    )
  const statusCounts = STATUS_ORDER.map((s) => [s, people.filter((p) => statusOf(p) === s).length] as const).filter(
    ([, n]) => n > 0,
  )
  const days = data ? DAY_NAMES.map((_, i) => addDays(data.week_start, i)) : []
  const selectable = visible.filter((p) => p.can_change && p.timesheet_id)
  const selectedIds = selectable.filter((p) => selected.has(p.timesheet_id!)).map((p) => p.timesheet_id!)
  const pendingHours = people.filter((p) => p.status === 'Pending').reduce((s, p) => s + p.my_hours, 0)
  const isEditor = can('editor')

  const confirmChange = (targets: TimesheetPerson[], status: 'Approved' | 'Rejected' | 'Pending') => {
    if (targets.length === 0) return
    const verb = status === 'Approved' ? 'Approvare' : status === 'Rejected' ? 'Respingere' : 'Riportare in attesa'
    const list = targets.map((p) => `• ${p.name}: ${hours(p.total_hours)} h (sui tuoi progetti ${hours(p.my_hours)} h)`)
    const text = `${verb} su Wrike ${targets.length === 1 ? 'il timesheet' : `${targets.length} timesheet`} della settimana ${shortDate(data!.week_start)}–${shortDate(data!.week_end)}?\n\n${list.join('\n')}\n\nL'operazione vale per tutto il timesheet della persona, anche per le ore su altri progetti.`
    if (window.confirm(text)) change.mutate({ ids: targets.map((p) => p.timesheet_id!), status })
  }

  return (
    <div>
      <div className="page-header">
        <div>
          <div className="sub">
            <Link to="/tools">Tools</Link> ›
          </div>
          <h1>🕒 Timesheet</h1>
          <div className="sub">
            Timesheet Wrike delle persone con ore sui tuoi progetti
            {data && data.projects.length > 0 && <> ({data.projects.join(', ')})</>} ·{' '}
            <button className="link-btn" aria-expanded={settingsOpen} onClick={() => setSettingsOpen((o) => !o)}>
              Modalità test {data ? (data.test_mode ? '(attiva)' : '(spenta)') : ''} {settingsOpen ? '▴' : '▾'}
            </button>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <button className="btn" onClick={() => goWeek(-1)} aria-label="Settimana precedente">
            ◀
          </button>
          <strong style={{ minWidth: 130, textAlign: 'center' }}>
            {shortDate(week)} – {shortDate(addDays(week, 6))}
          </strong>
          <button className="btn" onClick={() => goWeek(1)} aria-label="Settimana successiva">
            ▶
          </button>
          <button className="btn" onClick={() => setWeek(isoDay(mondayOf(new Date())))}>
            Questa settimana
          </button>
          <button className="btn" onClick={() => refetch()} disabled={isFetching}>
            {isFetching ? 'Lettura…' : '⟳ Rileggi da Wrike'}
          </button>
        </div>
      </div>

      {settingsOpen && data && <TestSettings data={data} />}
      {data?.test_mode && (
        <div className="card" style={{ marginBottom: 12, borderLeft: '4px solid #b26a00', padding: '8px 12px' }}>
          🧪 Modalità test attiva: puoi approvare o respingere solo i timesheet delle persone di test
          {data.test_user_ids.length === 0 ? ' (nessuna scelta: aprile da "Modalità test")' : ''}. Gli altri sono in sola lettura.
        </div>
      )}
      {error && <div className="error-banner">{(error as Error).message}</div>}
      {messages.length > 0 && (
        <div className={messages.some((m) => !m.startsWith('Aggiornati')) ? 'error-banner' : 'card'} style={{ marginBottom: 12 }}>
          {messages.map((m) => (
            <div key={m}>{m}</div>
          ))}
        </div>
      )}

      {data && (
        <div className="cve-stats">
          <div className="cve-stat">
            <span className="cve-stat-value">{people.length}</span>
            <span className="muted">persone</span>
          </div>
          <div className="cve-stat">
            <span className="cve-stat-value">{people.filter((p) => p.status === 'Pending').length}</span>
            <span className="muted">da approvare ({hours(pendingHours)} h sui tuoi progetti)</span>
          </div>
          <div className="cve-stat">
            <span className="cve-stat-value">{hours(people.reduce((s, p) => s + p.my_hours, 0)) || 0}</span>
            <span className="muted">ore sui tuoi progetti</span>
          </div>
        </div>
      )}

      <div className="card">
        <div className="cert-toolbar">
          <input
            type="search"
            placeholder="Cerca persona…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Cerca persona"
          />
          <div className="filter-group">
            <span className="filter-group-label">Stato</span>
            {statusCounts.map(([status, count]) => (
              <button
                key={status}
                type="button"
                className={`btn filter-btn${hiddenStatuses.has(status) ? '' : ' active'}`}
                aria-pressed={!hiddenStatuses.has(status)}
                onClick={() => setHiddenStatuses((s) => toggled(s, status))}
              >
                {STATUS_LABEL[status]} <span className="muted">{count}</span>
              </button>
            ))}
          </div>
          {data && data.projects.length > 1 && (
            <label className="cve-select">
              Progetto
              <select value={project} onChange={(e) => setProject(e.target.value)}>
                <option value="">tutti</option>
                {data.projects.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button className="link-btn" onClick={() => setExpanded(new Set(visible.map((p) => p.user_id)))}>
            Espandi tutti
          </button>
          <button className="link-btn" onClick={() => setExpanded(new Set())}>
            Comprimi tutti
          </button>
          {isEditor && selectedIds.length > 0 && (
            <>
              <button
                className="btn btn-primary"
                disabled={change.isPending}
                onClick={() => confirmChange(selectable.filter((p) => selected.has(p.timesheet_id!)), 'Approved')}
              >
                ✓ Approva selezionati ({selectedIds.length})
              </button>
              <button
                className="btn"
                disabled={change.isPending}
                onClick={() => confirmChange(selectable.filter((p) => selected.has(p.timesheet_id!)), 'Rejected')}
              >
                ✗ Respingi selezionati
              </button>
            </>
          )}
        </div>

        {isLoading ? (
          <p className="muted">Lettura dei timesheet da Wrike…</p>
        ) : data && visible.length === 0 ? (
          <p className="muted">Nessuna persona con ore sui tuoi progetti in questa settimana (con i filtri attivi).</p>
        ) : (
          data && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th style={{ width: 28 }}>
                      {isEditor && selectable.length > 0 && (
                        <input
                          type="checkbox"
                          aria-label="Seleziona tutti"
                          checked={selectedIds.length === selectable.length}
                          onChange={(e) =>
                            setSelected(e.target.checked ? new Set(selectable.map((p) => p.timesheet_id!)) : new Set())
                          }
                        />
                      )}
                    </th>
                    <th>Persona / attività</th>
                    <th>Stato</th>
                    {days.map((d, i) => (
                      <th key={d} style={{ textAlign: 'right', width: 52 }}>
                        {DAY_NAMES[i]}
                        <div className="muted" style={{ fontWeight: 400, fontSize: 11 }}>
                          {shortDate(d)}
                        </div>
                      </th>
                    ))}
                    <th style={{ textAlign: 'right' }} title="Ore sui tuoi progetti">
                      Tuoi progetti
                    </th>
                    <th style={{ textAlign: 'right' }} title="Ore di tutto il timesheet, anche su altri progetti">
                      Totale
                    </th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {visible.map((p) => {
                    const open = expanded.has(p.user_id)
                    const dayTotals = days.map((d) => p.rows.reduce((s, r) => s + (r.days[d] ?? 0), 0))
                    const offTarget = p.timesheet_id && Math.abs(p.total_hours - WEEK_HOURS) >= 0.01
                    const emptyWorkdays = dayTotals.slice(0, 5).filter((h) => h === 0).length
                    return (
                      <Fragment key={p.user_id}>
                        <tr style={{ background: 'var(--surface-alt, #f7f6f2)' }}>
                          <td>
                            {isEditor && p.can_change && p.timesheet_id && (
                              <input
                                type="checkbox"
                                aria-label={`Seleziona ${p.name}`}
                                checked={selected.has(p.timesheet_id)}
                                onChange={() => setSelected((s) => toggled(s, p.timesheet_id!))}
                              />
                            )}
                          </td>
                          <td>
                            <button
                              className="link-btn"
                              aria-expanded={open}
                              onClick={() => setExpanded((s) => toggled(s, p.user_id))}
                              style={{ fontWeight: 600 }}
                            >
                              {open ? '▾' : '▸'} {p.name}
                            </button>
                            {p.is_test_user && <span title="Persona di test"> 🧪</span>}
                            {emptyWorkdays > 0 && (
                              <span className="muted" style={{ fontSize: 12 }}>
                                {' '}
                                · {emptyWorkdays} {emptyWorkdays === 1 ? 'giorno feriale vuoto' : 'giorni feriali vuoti'}
                              </span>
                            )}
                          </td>
                          <td>
                            <StatusBadge person={p} />
                          </td>
                          {dayTotals.map((h, i) => (
                            <td key={days[i]} style={{ textAlign: 'right' }}>
                              {hours(h)}
                            </td>
                          ))}
                          <td style={{ textAlign: 'right', fontWeight: 600 }}>{hours(p.my_hours)}</td>
                          <td
                            style={{ textAlign: 'right', fontWeight: 600, color: offTarget ? '#b26a00' : undefined }}
                            title={offTarget ? `Diverso dalle ${WEEK_HOURS} h settimanali` : undefined}
                          >
                            {hours(p.total_hours)}
                            {offTarget ? ' ⚠' : ''}
                          </td>
                          <td style={{ whiteSpace: 'nowrap' }}>
                            {isEditor && p.can_change && p.status !== 'Approved' && (
                              <button
                                className="btn btn-primary"
                                style={{ padding: '2px 8px' }}
                                disabled={change.isPending}
                                onClick={() => confirmChange([p], 'Approved')}
                              >
                                ✓ Approva
                              </button>
                            )}{' '}
                            {isEditor && p.can_change && p.status !== 'Rejected' && (
                              <button
                                className="btn"
                                style={{ padding: '2px 8px' }}
                                disabled={change.isPending}
                                onClick={() => confirmChange([p], 'Rejected')}
                              >
                                ✗ Respingi
                              </button>
                            )}
                            {!p.timesheet_id && (
                              <span className="muted" style={{ fontSize: 12 }} title="La persona non ha ancora aperto il timesheet della settimana su Wrike">
                                nessun timesheet
                              </span>
                            )}
                          </td>
                        </tr>
                        {open &&
                          p.rows.map((r) => (
                            <tr key={r.task_id}>
                              <td />
                              <td style={{ paddingLeft: 28 }}>
                                {r.permalink ? (
                                  <a href={r.permalink} target="_blank" rel="noreferrer">
                                    {r.title}
                                  </a>
                                ) : (
                                  <span className="muted">{r.title}</span>
                                )}
                                {r.project && (
                                  <span className="muted" style={{ fontSize: 12 }}>
                                    {' '}
                                    · {r.project}
                                  </span>
                                )}
                              </td>
                              <td />
                              {days.map((d) => (
                                <td key={d} style={{ textAlign: 'right' }} className={r.project ? undefined : 'muted'}>
                                  {hours(r.days[d] ?? 0)}
                                </td>
                              ))}
                              <td style={{ textAlign: 'right' }}>{r.project ? hours(r.total) : ''}</td>
                              <td style={{ textAlign: 'right' }} className={r.project ? undefined : 'muted'}>
                                {hours(r.total)}
                              </td>
                              <td />
                            </tr>
                          ))}
                      </Fragment>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )
        )}
        <p className="muted" style={{ fontSize: 12, marginBottom: 0 }}>
          Compaiono solo le persone con ore registrate sui tuoi progetti nella settimana (più le persone di test); le
          righe a zero ore sono nascoste. Approvare o respingere agisce su Wrike sull'intero timesheet della persona,
          comprese le ore sulle attività di altri progetti (in grigio).
        </p>
      </div>
    </div>
  )
}

function TestSettings({ data }: { data: TimesheetWeek }) {
  const { can } = useAuth()
  const queryClient = useQueryClient()
  const [draft, setDraft] = useState<TimesheetSettings>({ test_mode: data.test_mode, test_user_ids: data.test_user_ids })
  const [manualId, setManualId] = useState('')
  const save = useMutation({
    mutationFn: api.tools.timesheets.updateSettings,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['timesheets'] }),
  })
  const editable = can('editor')
  const known = new Map<string, string>([[data.me_id, `${data.me_name} (tu)`], ...data.people.map((p) => [p.user_id, p.name] as const)])
  for (const id of draft.test_user_ids) if (!known.has(id)) known.set(id, id)
  const toggleUser = (id: string) =>
    setDraft((d) => ({ ...d, test_user_ids: [...toggled(new Set(d.test_user_ids), id)] }))
  const dirty =
    draft.test_mode !== data.test_mode ||
    [...draft.test_user_ids].sort().join() !== [...data.test_user_ids].sort().join()

  return (
    <div className="card" style={{ marginBottom: 12 }}>
      <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontWeight: 600 }}>
        <input
          type="checkbox"
          checked={draft.test_mode}
          disabled={!editable}
          onChange={(e) => setDraft((d) => ({ ...d, test_mode: e.target.checked }))}
        />
        Modalità test: approva e respingi solo i timesheet delle persone scelte qui
      </label>
      <div className="muted" style={{ fontSize: 12, margin: '4px 0 8px 24px' }}>
        Le persone di test compaiono sempre, anche senza ore sui tuoi progetti. Spegnendo la modalità test puoi
        approvare tutti i timesheet dell'elenco.
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginLeft: 24 }}>
        {[...known.entries()].map(([id, name]) => (
          <button
            key={id}
            type="button"
            disabled={!editable}
            className={`btn filter-btn${draft.test_user_ids.includes(id) ? ' active' : ''}`}
            aria-pressed={draft.test_user_ids.includes(id)}
            onClick={() => toggleUser(id)}
          >
            🧪 {name}
          </button>
        ))}
      </div>
      {editable && (
        <div style={{ display: 'flex', gap: 8, marginTop: 8, marginLeft: 24, alignItems: 'center' }}>
          <input
            placeholder="ID utente Wrike (es. KUAYBB2P)"
            value={manualId}
            onChange={(e) => setManualId(e.target.value.trim())}
            style={{ width: 240 }}
          />
          <button
            className="btn"
            disabled={!manualId}
            onClick={() => {
              setDraft((d) => ({ ...d, test_user_ids: [...new Set([...d.test_user_ids, manualId])] }))
              setManualId('')
            }}
          >
            Aggiungi
          </button>
          <button className="btn btn-primary" disabled={!dirty || save.isPending} onClick={() => save.mutate(draft)}>
            {save.isPending ? 'Salvataggio…' : 'Salva'}
          </button>
        </div>
      )}
      {save.isError && <div className="error-banner">{(save.error as Error).message}</div>}
    </div>
  )
}
