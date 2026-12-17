import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Fragment, useState } from 'react'
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { api, saveBlob } from '../api/client'
import { CodeFreezeCheck } from '../components/CodeFreezeCheck'
import { SyncChangesModal } from '../components/SyncChangesModal'
import { EarnedValueSection } from '../components/EarnedValue'
import { MissingInfoCard } from '../components/MissingInfoCard'
import { PhasesCard } from '../components/PhasesCard'
import { ScopeCard } from '../components/ScopeCard'
import { BacklogStatChips } from '../components/BacklogStatChips'
import { SyncProgressModal } from '../components/SyncProgressModal'
import type { BacklogItem, Complaint, Phase, PhaseTemplate } from '../api/types'
import { ACTIVITY_PHASES, activityPhaseInfo, activityPhasesFor, normalizePhaseName } from '../lib/activityPhases'
import { planningLabel } from '../lib/backlogStats'
import { dateStrToEpochDays, formatDateTime, formatEpochDaysAsDate, formatIsoDate, latestSyncedAt, workingDaysBetween } from '../lib/dates'
import { SalesforceCaseLinks } from './ComplaintsPage'
import { useProjectContext } from './useProjectContext'

// Palette categorica validata del progetto (skill data-viz): blu per le ore
// usate.
const COLOR_ACTUAL_HOURS = '#2a78d6'
// Grafici previsione vs effettivo (Sizing/Durata, Ore stimate/loggate):
// previsione in grigio neutro, effettivo nel blu primario - il dato reale e'
// quello da guardare, la previsione fa da riferimento.
const COLOR_PLANNED = '#a3acb9'
const COLOR_ACTUAL = '#2f6fed'
// Data del code freeze nel grafico del completamento: rosso, la scadenza.
const COLOR_CODE_FREEZE = '#d3402f'

const pct = (v: number | null) => (v === null ? '—' : `${Math.round(v * 100)}%`)

const COMPLETION_HELP =
  'PBI Done su PBI totali del code freeze: item in scope e "Incluso in codefreeze", come nel Backlog ' +
  "e nel Forecasting. Non contano le story senza sviluppi né le attività per Release. Sempre dal backlog di oggi.\n\n" +
  'Contano come completati anche i PBI sviluppati entro il code freeze ma chiusi dopo (colonna "Sviluppato, chiusura in" ' +
  'del Backlog): restano aperti fino alla fase scelta.'

const HOURS_HELP =
  'Ore usate: le ore consuntivate (controlling), inserite nel Consumo risorse dei progetti. Con progetti collegati ' +
  "sono la somma dei loro ultimi Actual ore; senza progetti collegati sono le Ore Jira.\n\n" +
  'Da non confondere con le Ore Jira, loggate dagli sviluppatori sulle issue: sono solo una parte del lavoro.'

const SPI_HELP =
  "SPI (Schedule Performance Index): % di completamento del backlog diviso % di tempo trascorso dall'inizio al code freeze.\n\n" +
  '• SPI < 1: in ritardo, il lavoro completato è meno del tempo già passato (es. 0,8 = si va all\'80% del ritmo necessario).\n' +
  '• SPI = 1: in linea, avanzamento e tempo trascorso coincidono.\n' +
  '• SPI > 1: in anticipo, il lavoro completato è più del tempo già passato.\n' +
  '• SPI = 0: nessun PBI completato, anche se il tempo scorre.\n\n' +
  'Il valore è verde sopra 1,05 (in anticipo), arancione sotto 0,95 (in ritardo), nero in mezzo (in linea).\n' +
  "Senza data di inizio o di code freeze, o prima dell'inizio, non è calcolato (—)."

function spiTone(spi: number | null) {
  if (spi === null) return ''
  if (spi > 1.05) return 'done'
  if (spi < 0.95) return 'progress'
  return ''
}

// Replica della formula Excel:
// =IF(H17>1,05;"Ahead of Schedule";IF(H17<0,95;"Behind Schedule";"On Schedule"))
function spiStatusLabel(spi: number | null) {
  if (spi === null) return null
  if (spi > 1.05) return 'Ahead of Schedule'
  if (spi < 0.95) return 'Behind Schedule'
  return 'On Schedule'
}

const BADGE_CLASS_BY_TONE: Record<string, string> = { done: 'done', progress: 'progress', '': 'todo' }

type PlanVsActualPoint = {
  key: string
  summary: string | null
  planned: number
  actual: number
  delta: number
}

// Scostamento effettivo - previsto: positivo = oltre la previsione (rosso),
// negativo = sotto (verde).
function deltaColor(delta: number): string {
  if (delta > 0) return 'var(--danger)'
  if (delta < 0) return 'var(--success)'
  return 'var(--text-muted)'
}

const fmtNumber = (v: number) => v.toLocaleString('it-IT', { maximumFractionDigits: 1 })

type PlanVsActualLabels = { planned: string; actual: string; unit: string }

function PlanVsActualTooltip({
  active,
  payload,
  labels,
}: {
  active?: boolean
  payload?: { payload: PlanVsActualPoint }[]
  labels: PlanVsActualLabels
}) {
  if (!active || !payload || !payload.length) return null
  const p = payload[0].payload
  return (
    <div
      style={{
        background: 'var(--surface)',
        border: '1px solid var(--border)',
        borderRadius: 6,
        padding: '6px 10px',
        fontSize: 12,
        boxShadow: '0 2px 8px rgba(0,0,0,0.12)',
        maxWidth: 320,
      }}
    >
      <div style={{ fontWeight: 600 }}>{p.key}</div>
      {p.summary && <div className="muted" style={{ marginBottom: 4, whiteSpace: 'normal' }}>{p.summary}</div>}
      <div>
        {labels.planned}: {fmtNumber(p.planned)} {labels.unit}
      </div>
      <div>
        {labels.actual}: {fmtNumber(p.actual)} {labels.unit}
      </div>
      <div style={{ fontWeight: 600, color: deltaColor(p.delta) }}>
        Scostamento: {p.delta > 0 ? '+' : ''}
        {fmtNumber(p.delta)} {labels.unit}
      </div>
    </div>
  )
}

// Grafico previsione vs effettivo per PBI (nell'ordine del Backlog): in un
// solo grafico, per ogni PBI, la barra della previsione (grigia), quella del
// dato effettivo (blu) e lo scostamento effettivo - previsto (rosso sopra lo
// zero se oltre la previsione, verde sotto se entro). Usato per Sizing vs
// Durata e Ore stimate vs Ore loggate.
function PlanVsActualCard({
  title,
  description,
  emptyMessage,
  labels,
  points,
}: {
  title: string
  description: string
  emptyMessage: string
  labels: PlanVsActualLabels
  points: PlanVsActualPoint[]
}) {
  const over = points.filter((p) => p.delta > 0).length
  const totalPlanned = points.reduce((sum, p) => sum + p.planned, 0)
  const totalActual = points.reduce((sum, p) => sum + p.actual, 0)
  const totalDeltaPct = totalPlanned > 0 ? Math.round(((totalActual - totalPlanned) / totalPlanned) * 100) : null
  // Con molti PBI le etichette dei codici si inclinano per non sovrapporsi.
  const rotateLabels = points.length > 12

  return (
    <div className="card">
      <h3>{title}</h3>
      <p className="muted" style={{ marginTop: 0 }}>
        {description}
      </p>
      {points.length === 0 ? (
        <p className="muted">{emptyMessage}</p>
      ) : (
        <>
          <p style={{ fontSize: 13, marginTop: 0 }}>
            <strong>{points.length}</strong> PBI: <strong style={{ color: 'var(--danger)' }}>{over}</strong> oltre la
            previsione, <strong style={{ color: 'var(--success)' }}>{points.length - over}</strong> entro. Totale{' '}
            <strong>
              {fmtNumber(totalActual)} {labels.unit}
            </strong>{' '}
            effettivi su{' '}
            <strong>
              {fmtNumber(totalPlanned)} {labels.unit}
            </strong>{' '}
            previsti
            {totalDeltaPct !== null && (
              <>
                {' '}
                (<strong style={{ color: deltaColor(totalDeltaPct) }}>
                  {totalDeltaPct > 0 ? '+' : ''}
                  {totalDeltaPct}%
                </strong>
                )
              </>
            )}
            .
          </p>
          <div style={{ height: 320 }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={points} margin={{ top: 8, right: 16, left: 8, bottom: 8 }} barGap={2}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} />
                <XAxis
                  dataKey="key"
                  tick={{ fontSize: 11 }}
                  interval={0}
                  angle={rotateLabels ? -45 : 0}
                  textAnchor={rotateLabels ? 'end' : 'middle'}
                  height={rotateLabels ? 70 : 30}
                />
                <YAxis
                  tick={{ fontSize: 12 }}
                  label={{ value: labels.unit, angle: -90, position: 'insideLeft', style: { fontSize: 12, fill: 'var(--text-muted)' } }}
                />
                <Tooltip content={<PlanVsActualTooltip labels={labels} />} cursor={{ fill: 'var(--bg)' }} />
                <Legend
                  wrapperStyle={{ fontSize: 12 }}
                  // Voci scritte a mano (content): lo Scostamento ha due
                  // colori, uno per segno, che la legenda automatica - una
                  // voce per serie - non puo' mostrare. Recharts 3 non
                  // accetta piu' la prop "payload" per farlo.
                  content={() => (
                    <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: '4px 14px' }}>
                      {[
                        { value: labels.planned, color: COLOR_PLANNED },
                        { value: labels.actual, color: COLOR_ACTUAL },
                        { value: 'Scostamento oltre la previsione', color: 'var(--danger)' },
                        { value: 'Scostamento entro la previsione', color: 'var(--success)' },
                      ].map((entry) => (
                        <span key={entry.value} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                          <span style={{ width: 10, height: 10, background: entry.color, flexShrink: 0 }} />
                          {entry.value}
                        </span>
                      ))}
                    </div>
                  )}
                />
                <ReferenceLine y={0} stroke="var(--text-muted)" />
                <Bar dataKey="planned" name={labels.planned} fill={COLOR_PLANNED} radius={[3, 3, 0, 0]} maxBarSize={22} />
                <Bar dataKey="actual" name={labels.actual} fill={COLOR_ACTUAL} radius={[3, 3, 0, 0]} maxBarSize={22} />
                <Bar dataKey="delta" name="Scostamento" radius={[3, 3, 3, 3]} maxBarSize={22}>
                  {points.map((p) => (
                    <Cell key={p.key} fill={deltaColor(p.delta)} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </>
      )}
    </div>
  )
}

// PBI in scope nell'ordine del Backlog, con i due valori (previsto,
// effettivo) estratti da getValues; esclusi quelli a cui ne manca uno.
function planVsActualPoints(
  items: BacklogItem[] | undefined,
  getValues: (i: BacklogItem) => [number | null | undefined, number | null | undefined],
): PlanVsActualPoint[] {
  return [...(items ?? [])]
    .filter((i) => i.in_scope)
    .sort((a, b) => a.priority_order - b.priority_order)
    .flatMap((i) => {
      const [planned, actual] = getValues(i)
      if (planned == null || actual == null) return []
      return [{ key: i.jira_key, summary: i.summary, planned, actual, delta: actual - planned }]
    })
}

// Periodi selezionabili nella card delle issue (sezione delle chiuse): finestre mobili
// all'indietro da oggi, non settimana/mese di calendario.
const RECENTLY_CLOSED_PERIODS = [
  { days: 7, label: 'Ultima settimana', title: "nell'ultima settimana" },
  { days: 14, label: 'Ultime 2 settimane', title: 'nelle ultime 2 settimane' },
  { days: 30, label: 'Ultimo mese', title: "nell'ultimo mese" },
]

// Issue in scope chiuse negli ultimi `days` giorni (oggi compreso), dalla
// piu' recente: Done con Actual finish (dal sync Jira) da `days` giorni fa in
// poi. Tutte quelle in scope, anche se non incluse nel code freeze: e' il
// resoconto di cosa si e' chiuso, non solo del lavoro del piano. Le date sono stringhe ISO yyyy-mm-dd, confrontabili direttamente.
function recentlyClosedItems(items: BacklogItem[] | undefined, days: number): BacklogItem[] {
  const cutoff = new Date()
  cutoff.setDate(cutoff.getDate() - days)
  const pad = (n: number) => String(n).padStart(2, '0')
  const cutoffStr = `${cutoff.getFullYear()}-${pad(cutoff.getMonth() + 1)}-${pad(cutoff.getDate())}`
  return (items ?? [])
    .filter((i) => i.in_scope && i.status === 'Done' && i.actual_finish != null && i.actual_finish >= cutoffStr)
    .sort((a, b) => (b.actual_finish ?? '').localeCompare(a.actual_finish ?? '') || a.priority_order - b.priority_order)
}

type RecentlyClosedPeriod = (typeof RECENTLY_CLOSED_PERIODS)[number]

function RecentlyClosedCard({
  items,
  phases,
  reviewType,
  period,
  setPeriod,
}: {
  items: BacklogItem[] | undefined
  phases: Phase[] | undefined
  reviewType: PhaseTemplate
  period: RecentlyClosedPeriod
  setPeriod: (period: RecentlyClosedPeriod) => void
}) {
  const closed = recentlyClosedItems(items, period.days)
  // Sotto le chiuse, come nella presentazione, nell'ordine del Backlog (tutte
  // in scope, Rejected escluse): quelle in lavorazione ora, poi quelle ancora
  // da iniziare divise per la fase entro cui vanno fatte - "Incluso in
  // codefreeze" = code freeze, attivita' di servizio = la loro fase, tutto il
  // resto = Release to Market (l'ultima). Ogni sezione mostra la data
  // aggiornata della fase (tabella Fasi increment).
  const byBacklogOrder = (a: BacklogItem, b: BacklogItem) => a.priority_order - b.priority_order
  const open = (items ?? []).filter((i) => i.in_scope && i.jira_status !== 'Rejected').sort(byBacklogOrder)
  const inProgress = open.filter((i) => i.status === 'In Progress')
  const toDo = open.filter((i) => i.status === 'To Do')
  const phaseDate = (name: string) =>
    formatIsoDate((phases ?? []).find((p) => normalizePhaseName(p.name) === name)?.planned_date ?? null)
  const toDoSections = [
    {
      key: 'code-freeze',
      title: 'Da fare entro code freeze',
      date: phaseDate('code freeze'),
      help: 'PBI ancora da iniziare con "Incluso in codefreeze".',
      items: toDo.filter((i) => i.included_in_codefreeze),
    },
    ...activityPhasesFor(reviewType).map((phase, index, list) => ({
      key: phase.value,
      title: `Da fare entro ${phase.label}`,
      date: phaseDate(phase.phaseName),
      help:
        index === list.length - 1
          ? `${phase.label} activities e tutti gli altri PBI in scope ancora da iniziare, non inclusi nel code freeze.`
          : `${phase.label} activities ancora da iniziare.`,
      items: toDo.filter((i) => {
        const activity = activityPhaseInfo(i)
        if (activity) return activity.value === phase.value
        return index === list.length - 1 && !i.included_in_codefreeze
      }),
    })),
  ]
  return (
    <div className="card">
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 8,
          marginBottom: 12,
        }}
      >
        <h3 style={{ marginBottom: 0 }}>
          Issue chiuse {period.title}
          {closed.length > 0 && ` (${closed.length})`}
        </h3>
        <div className="filter-group">
          {RECENTLY_CLOSED_PERIODS.map((p) => (
            <button
              key={p.days}
              className={`btn filter-btn${p.days === period.days ? ' active' : ''}`}
              aria-pressed={p.days === period.days}
              onClick={() => setPeriod(p)}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>
      <IssueTable
        items={closed}
        lastHeader="Chiusa il"
        lastValue={(item) => formatIsoDate(item.actual_finish)}
        duration={(item) => workingDaysBetween(item.actual_start, item.actual_finish)}
        emptyMessage={`Nessuna issue in scope chiusa negli ultimi ${period.days} giorni.`}
      />
      <h4 style={{ margin: '20px 0 12px' }}>In progress ({inProgress.length})</h4>
      <IssueTable
        items={inProgress}
        lastHeader="Iniziata il"
        lastValue={(item) => formatIsoDate(item.actual_start)}
        duration={(item) => workingDaysBetween(item.actual_start, todayIso())}
        provisional
        emptyMessage="Nessuna issue in scope in progress."
      />
      {toDoSections.map((section) => (
        <Fragment key={section.key}>
          <h4 style={{ margin: '20px 0 4px' }}>
            {section.title}
            {section.date && <span className="muted" style={{ fontWeight: 400 }}> · {section.date}</span>} ({section.items.length})
          </h4>
          <p className="muted" style={{ margin: '0 0 12px', fontSize: 13 }}>
            {section.help}
          </p>
          <IssueTable
            items={section.items}
            lastHeader="Stato Jira"
            lastValue={(item) => item.jira_status ?? 'To Do'}
            emptyMessage="Niente ancora da iniziare."
          />
        </Fragment>
      ))}
    </div>
  )
}

// Complaint nell'increment: i Bug del backlog (in scope, non archiviati) che
// sono anche nell'area Complaints, cioe' nati da un case Salesforce (il
// backlog non ha il campo Jira "source type": si incrocia per chiave). Stato
// Jira: il piu' recente tra la sync del backlog e quella dei Complaints.
function ComplaintsCard({ items, complaints }: { items: BacklogItem[] | undefined; complaints: Complaint[] | undefined }) {
  const byKey = new Map((complaints ?? []).map((c) => [c.jira_key, c]))
  const rows = (items ?? [])
    .filter((i) => i.in_scope && !i.archived_at && byKey.has(i.jira_key))
    .sort((a, b) => a.priority_order - b.priority_order)
    .map((item) => {
      const complaint = byKey.get(item.jira_key) as Complaint
      const complaintNewer = (complaint.last_synced_at ?? '') > (item.last_synced_at ?? '')
      return { item, complaint, jiraStatus: (complaintNewer ? complaint.jira_status : item.jira_status) ?? item.jira_status }
    })
  return (
    <div className="card">
      <h3>Complaints in this Increment ({rows.length})</h3>
      <p className="muted" style={{ margin: '0 0 12px', fontSize: 13 }}>
        Bug in scope nel backlog nati da un case Salesforce (presenti nell'area Complaints: aggiorna da lì se ne manca qualcuno).
      </p>
      {rows.length === 0 ? (
        <p className="muted" style={{ margin: 0 }}>
          Nessun complaint nel backlog dell'increment.
        </p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th style={{ width: 120 }}>ID Jira</th>
                <th style={{ width: 150 }}>ID Salesforce</th>
                <th>Summary</th>
                <th style={{ width: 150 }}>Assignee</th>
                <th style={{ width: 110 }}>Incluso in code freeze</th>
                <th style={{ width: 150 }}>Stato Jira</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ item, complaint, jiraStatus }) => (
                <tr key={item.id}>
                  <td>
                    <a href={`https://inpeco.atlassian.net/browse/${item.jira_key}`} target="_blank" rel="noreferrer">
                      {item.jira_key}
                    </a>
                  </td>
                  <td>
                    <SalesforceCaseLinks complaint={complaint} />
                  </td>
                  <td style={{ whiteSpace: 'normal' }}>{item.summary ?? complaint.summary ?? <span className="muted">-</span>}</td>
                  <td>{item.assignee ?? <span className="muted">-</span>}</td>
                  <td>{item.included_in_codefreeze ? 'Yes' : 'No'}</td>
                  <td>{jiraStatus ?? <span className="muted">-</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

const todayIso = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// Tabella di issue della card qui sopra: le tre sezioni (chiuse, in progress,
// da fare) cambiano solo nell'ultima colonna. Larghezze fisse sulle colonne
// strette, cosi' le tre tabelle restano allineate tra loro. duration: giorni
// lavorativi da inizio lavorazione a chiusura (o a oggi, provisional, per
// quelle ancora in corso), in una colonna in fondo.
function IssueTable({
  items,
  lastHeader,
  lastValue,
  emptyMessage,
  duration,
  provisional = false,
}: {
  items: BacklogItem[]
  lastHeader: string
  lastValue: (item: BacklogItem) => string | null
  emptyMessage: string
  duration?: (item: BacklogItem) => number | null
  provisional?: boolean
}) {
  if (items.length === 0) {
    return (
      <p className="muted" style={{ margin: 0 }}>
        {emptyMessage}
      </p>
    )
  }
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th style={{ width: 120 }}>ID</th>
            <th style={{ width: 120 }}>Tipo</th>
            <th>Summary</th>
            <th style={{ width: 150 }}>Assignee</th>
            <th style={{ width: 90 }} title='Label Jira "planned" (Yes) o "oos" (OOS, vince su planned), come nel Forecasting'>
              Planned
            </th>
            <th style={{ width: 110 }}>Incluso in code freeze</th>
            <th style={{ width: 150 }}>{lastHeader}</th>
            {duration && (
              <th
                style={{ width: 110 }}
                title={
                  provisional
                    ? 'Giorni lavorativi da inizio lavorazione a oggi: provvisoria, cresce finché la issue è aperta'
                    : 'Giorni lavorativi da inizio lavorazione a chiusura'
                }
              >
                Durata (gg lav.)
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={item.id}>
              <td>
                <a href={`https://inpeco.atlassian.net/browse/${item.jira_key}`} target="_blank" rel="noreferrer">
                  {item.jira_key}
                </a>
              </td>
              <td>{item.issue_type ?? <span className="muted">-</span>}</td>
              <td style={{ whiteSpace: 'normal' }}>{item.summary ?? <span className="muted">-</span>}</td>
              <td>{item.assignee ?? <span className="muted">-</span>}</td>
              <td>{planningLabel(item) ?? <span className="muted">-</span>}</td>
              <td>{item.included_in_codefreeze ? 'Yes' : 'No'}</td>
              <td>{lastValue(item) ?? <span className="muted">-</span>}</td>
              {duration && (
                <td>
                  {(() => {
                    const days = duration(item)
                    if (days === null) return <span className="muted">-</span>
                    return provisional ? (
                      <span className="muted" style={{ fontStyle: 'italic' }} title="Provvisoria: la issue è ancora in corso">
                        {days} finora
                      </span>
                    ) : (
                      days
                    )
                  })()}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function DashboardPage() {
  const { project } = useProjectContext()
  const queryClient = useQueryClient()

  const updateStatus = useMutation({
    mutationFn: (status: string) => api.projects.update(project.id, { status }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['project', project.id] }),
  })

  // Periodo della card delle issue chiuse: tenuto qui (non nella card)
  // perche' la presentazione generata usa lo stesso periodo.
  const [closedPeriod, setClosedPeriod] = useState(RECENTLY_CLOSED_PERIODS[0])

  // Stessa sync Jira del Backlog: aggiorna backlog e metriche della dashboard.
  // Popup con cio' che e' cambiato, aperto alla fine di ogni sync.
  const [syncChangesOpen, setSyncChangesOpen] = useState(false)
  const sync = useMutation({
    mutationFn: () => api.backlog.sync(project.id),
    onSuccess: () => {
      setSyncChangesOpen(true)
      queryClient.invalidateQueries({ queryKey: ['backlog', project.id] })
      queryClient.invalidateQueries({ queryKey: ['backlog-archived', project.id] })
      queryClient.invalidateQueries({ queryKey: ['dashboard', project.id] })
    },
  })

  const presentation = useMutation({
    mutationFn: () => api.dashboard.presentation(project.id, closedPeriod.days),
    onSuccess: ({ blob, filename }) => saveBlob(blob, filename),
  })

  // Stessa query cache di PhasesCard (query key condivisa): lo stato del
  // progetto e' scelto tra le fasi definite, non un elenco fisso - fasi
  // diverse per processi diversi danno stati diversi.
  const { data: phases } = useQuery({
    queryKey: ['phases', project.id],
    queryFn: () => api.phases.list(project.id),
  })
  const phaseNames = (phases ?? []).map((p) => p.name)
  const statusOptions = phaseNames

  const { data: metrics } = useQuery({
    queryKey: ['dashboard', project.id],
    queryFn: () => api.dashboard.get(project.id),
  })

  // Stessa query (e cache) della tab Backlog.
  // Stessa query dell'area Complaints: per la tabella dei complaint nell'increment.
  const { data: complaints } = useQuery({ queryKey: ['complaints'], queryFn: api.complaints.list })
  const { data: backlogItems } = useQuery({
    queryKey: ['backlog', project.id],
    queryFn: () => api.backlog.list(project.id),
  })

  const startEpoch = dateStrToEpochDays(project.start_date)
  const freezeEpoch = dateStrToEpochDays(project.code_freeze_date)
  // Con inizio e code freeze noti si puo' tracciare l'obiettivo: la data del
  // code freeze e la linea ideale, dallo 0% all'inizio al 100% al code freeze.
  const hasPlan = startEpoch !== null && freezeEpoch !== null && freezeEpoch > startEpoch

  // % completamento nel tempo dalle Fine effettive dei PBI del code freeze
  // (backend, metrics.completion_history), su un asse di date vere (giorni)
  // per poterla confrontare con la linea ideale: in ogni punto, dove
  // dovremmo essere per arrivare al 100% al code freeze.
  const completionByEpoch = new Map<number, number | null>()
  for (const p of metrics?.completion_history ?? []) {
    const epoch = dateStrToEpochDays(p.date)
    if (epoch === null) continue
    completionByEpoch.set(epoch, Math.round(p.percent * 1000) / 10)
  }
  const chartData = Array.from(new Set([...completionByEpoch.keys(), ...(hasPlan ? [startEpoch, freezeEpoch] : [])]))
    .sort((a, b) => a - b)
    .map((epoch) => ({
      x: epoch,
      completamento: completionByEpoch.get(epoch) ?? null,
      ideale: hasPlan
        ? Math.round(Math.min(Math.max((epoch - startEpoch) / (freezeEpoch - startEpoch), 0), 1) * 1000) / 10
        : null,
    }))

  // Ore usate nel tempo dagli Storici dei progetti collegati (backend,
  // metrics.hours_history), con inizio e code freeze sull'asse.
  const hoursByEpoch = new Map<number, number>()
  for (const p of metrics?.hours_history ?? []) {
    const epoch = dateStrToEpochDays(p.date)
    if (epoch !== null) hoursByEpoch.set(epoch, p.hours)
  }
  const hoursChartData =
    hoursByEpoch.size === 0
      ? []
      : Array.from(new Set([...hoursByEpoch.keys(), ...(hasPlan ? [startEpoch, freezeEpoch] : [])]))
          .sort((a, b) => a - b)
          .map((epoch) => ({ x: epoch, actualHours: hoursByEpoch.get(epoch) ?? null }))

  return (
    <div>
      <div className="card">
        <div className="page-header" style={{ marginBottom: 0 }}>
          <div>
            <h3 style={{ margin: 0 }}>Stato increment</h3>
            <span className="muted" style={{ fontSize: 13 }}>
              Ultima sync Jira:{' '}
              {backlogItems ? (formatDateTime(latestSyncedAt(backlogItems)) ?? 'mai sincronizzato') : '…'}
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <select
              value={project.status}
              onChange={(e) => updateStatus.mutate(e.target.value)}
              disabled={updateStatus.isPending}
            >
              {statusOptions.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
            <button
              className="btn"
              title={project.jira_jql ? `Sincronizza il backlog da Jira (JQL: ${project.jira_jql})` : 'Nessuna JQL configurata nella scheda increment'}
              disabled={!project.jira_jql || sync.isPending}
              onClick={() => sync.mutate()}
            >
              {sync.isPending ? 'Sincronizzazione...' : '⟳ Sincronizza da Jira'}
            </button>
            <button
              className="btn btn-primary"
              title="Scarica una presentazione PowerPoint coi dati di questa dashboard"
              disabled={presentation.isPending}
              onClick={() => presentation.mutate()}
            >
              {presentation.isPending ? 'Generazione…' : '⬇ Genera presentazione (.pptx)'}
            </button>
          </div>
        </div>
        {sync.isPending && (
          <SyncProgressModal
            queryKey={['backlog-sync-progress', project.id]}
            fetchProgress={() => api.backlog.syncProgress(project.id)}
          />
        )}
        {sync.isError && (
          <div className="error-banner" style={{ marginTop: 10, marginBottom: 0 }}>
            Sync Jira non riuscita: {(sync.error as Error).message}
          </div>
        )}
        {sync.isSuccess && syncChangesOpen && (
          <SyncChangesModal result={sync.data} onClose={() => setSyncChangesOpen(false)} />
        )}
        {sync.isSuccess && (
          <div
            className="error-banner"
            style={{ marginTop: 10, marginBottom: 0, background: '#e9f7ee', color: '#1a9c5c', borderColor: '#b8e3c8' }}
          >
            Sync completata: {sync.data.created} nuove issue, {sync.data.updated} aggiornate
            {sync.data.restored > 0 && ` (${sync.data.restored} ripristinate dall'archivio)`}
            {sync.data.removed > 0 && `, ${sync.data.removed} archiviate (non più nella JQL, dati conservati)`} (totale
            trovate: {sync.data.total_matched}).
          </div>
        )}
        {sync.isSuccess && <CodeFreezeCheck projectId={project.id} items={backlogItems} />}
        {presentation.isError && (
          <div className="error-banner" style={{ marginTop: 10, marginBottom: 0 }}>
            Generazione della presentazione non riuscita: {(presentation.error as Error).message}
          </div>
        )}
      </div>

      <MissingInfoCard project={project} phases={phases} backlogItems={backlogItems} />

      {/* Staccati dal box "Da completare" sopra. */}
      <BacklogStatChips items={backlogItems} style={{ marginTop: 24 }} />

      {/* Completamento backlog, ore, SPI e status: subito sotto i numeri dei PBI, prima della Scope. */}
      <div className="card">
        <div className="grid-4">
          <div className="stat">
            <span className="value">{metrics ? pct(metrics.percent_complete) : '—'}</span>
            <span className="label" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              Completamento backlog ({metrics?.backlog_done ?? 0}/{metrics?.backlog_in_scope ?? 0})
              <span className="info-icon" title={COMPLETION_HELP} aria-label={COMPLETION_HELP}>
                i
              </span>
            </span>
            {metrics && metrics.backlog_developed.length > 0 && (
              <span
                className="muted"
                style={{ fontSize: 11 }}
                title={metrics.backlog_developed.map((d) => `${d.jira_key} ${d.summary ?? ''}`).join('\n')}
              >
                di cui {metrics.backlog_developed.length} sviluppati, chiusura in{' '}
                {[
                  ...new Set(
                    metrics.backlog_developed.map(
                      (d) => ACTIVITY_PHASES.find((p) => p.value === d.closure_phase)?.label ?? 'Execution',
                    ),
                  ),
                ].join(', ')}
              </span>
            )}
            {metrics && metrics.reopened_after_freeze.length > 0 && (
              <span
                style={{ fontSize: 11, color: 'var(--danger)' }}
                title={metrics.reopened_after_freeze
                  .map((d) => `${d.jira_key} riaperto il ${formatIsoDate(d.reopened_after_freeze_on)}`)
                  .join('\n')}
              >
                ⚠ {metrics.reopened_after_freeze.length} riaperti dopo il code freeze
              </span>
            )}
          </div>
          <div className="stat">
            <span className="value">{metrics?.logged_hours_total ?? 0} h</span>
            <span className="label" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              Ore usate
              <span className="info-icon" title={HOURS_HELP} aria-label={HOURS_HELP}>
                i
              </span>
            </span>
            {metrics?.percent_budget_used != null && (
              <span
                style={{ fontSize: 13 }}
                title={`Budget ore: somma dei budget dei progetti e sotto-progetti collegati (${[
                  ...project.progetti.map((p) => p.code),
                  ...project.sub_projects.map((s) => `${s.increment_code} › ${s.name}`),
                ].join(', ')})`}
              >
                <strong style={metrics.percent_budget_used > 1 ? { color: 'var(--danger)' } : undefined}>
                  {pct(metrics.percent_budget_used)}
                </strong>{' '}
                del budget di {metrics.budget_hours_total.toLocaleString('it-IT')} h
              </span>
            )}
            {metrics?.logged_hours_source === 'progetti' && (
              <span className="muted" style={{ fontSize: 11 }}>
                somma dei progetti collegati
              </span>
            )}
          </div>
          <div className="stat">
            <span className={`value ${metrics ? spiTone(metrics.spi) : ''}`}>
              {metrics?.spi != null ? metrics.spi.toFixed(2) : '—'}
            </span>
            <span className="label" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              SPI (avanzamento / tempo trascorso)
              <span className="info-icon" title={SPI_HELP} aria-label={SPI_HELP}>
                i
              </span>
            </span>
          </div>
          <div className="stat">
            {metrics && spiStatusLabel(metrics.spi) ? (
              <span className={`badge ${BADGE_CLASS_BY_TONE[spiTone(metrics.spi)]}`} style={{ width: 'fit-content' }}>
                {spiStatusLabel(metrics.spi)}
              </span>
            ) : (
              <span className="value">—</span>
            )}
            <span className="label">Status</span>
          </div>
        </div>
      </div>

      <ScopeCard
        projectId={project.id}
        title={`${project.code} – ${project.name}`}
        scope={project.scope}
        narrative={project.scope_narrative}
        frozenAt={project.scope_frozen_at}
        frozenBy={project.scope_frozen_by}
      />

      <PhasesCard projectId={project.id} currentStatus={project.status} />

      <EarnedValueSection projectId={project.id} />

      <RecentlyClosedCard
        items={backlogItems}
        phases={phases}
        reviewType={project.review_type}
        period={closedPeriod}
        setPeriod={setClosedPeriod}
      />

      <ComplaintsCard items={backlogItems} complaints={complaints} />

      <div className="card">
        <h3>Ore usate nel tempo</h3>
        {hoursChartData.length === 0 ? (
          <p className="muted">
            Nessun progetto collegato con ore nel Consumo risorse: le ore usate nel tempo vengono dagli Storici dei
            progetti collegati.
          </p>
        ) : (
          <div style={{ height: 260 }}>
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={hoursChartData} margin={{ top: 8, right: 16, left: 8, bottom: 8 }}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis
                  dataKey="x"
                  type="number"
                  domain={['dataMin', 'dataMax']}
                  tickFormatter={formatEpochDaysAsDate}
                  tick={{ fontSize: 12 }}
                />
                {/* Fino al budget ore dei progetti collegati (o oltre, se le ore lo superano). */}
                <YAxis
                  tick={{ fontSize: 12 }}
                  domain={[0, (dataMax: number) => Math.ceil(Math.max(dataMax, metrics?.budget_hours_total ?? 0) * 1.05)]}
                  label={{ value: 'Ore', angle: -90, position: 'insideLeft', style: { fontSize: 12, fill: '#898781' } }}
                />
                <Tooltip labelFormatter={(v) => formatEpochDaysAsDate(Number(v))} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                {!!metrics?.budget_hours_total && (
                  <ReferenceLine
                    y={metrics.budget_hours_total}
                    stroke={COLOR_CODE_FREEZE}
                    strokeDasharray="6 4"
                    label={{
                      value: `Budget ${metrics.budget_hours_total.toLocaleString('it-IT')} h`,
                      position: 'insideTopLeft',
                      fill: COLOR_CODE_FREEZE,
                      fontSize: 12,
                    }}
                  />
                )}
                <Line
                  type="monotone"
                  dataKey="actualHours"
                  name="Ore usate (h)"
                  stroke={COLOR_ACTUAL_HOURS}
                  strokeWidth={2}
                  dot={{ r: 4 }}
                  connectNulls
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>

      <div className="card">
        <h3>Andamento % completamento nel tempo</h3>
        {completionByEpoch.size === 0 ? (
          <p className="muted">
            Nessun PBI del code freeze, o l'increment non è ancora iniziato.
          </p>
        ) : (
          <>
            {!hasPlan && (
              <p className="muted" style={{ marginTop: 0 }}>
                Imposta la data di inizio increment e la data di code freeze (scheda increment) per vedere il code
                freeze e la linea ideale.
              </p>
            )}
            <div style={{ height: 260 }}>
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={chartData} margin={{ top: 20, right: 24, left: 8, bottom: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis
                    dataKey="x"
                    type="number"
                    domain={['dataMin', 'dataMax']}
                    tickFormatter={formatEpochDaysAsDate}
                    tick={{ fontSize: 12 }}
                  />
                  <YAxis unit="%" domain={[0, 100]} tick={{ fontSize: 12 }} />
                  <Tooltip labelFormatter={(v) => formatEpochDaysAsDate(Number(v))} formatter={(v) => `${v}%`} />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  {hasPlan && (
                    <ReferenceLine
                      x={freezeEpoch}
                      stroke={COLOR_CODE_FREEZE}
                      strokeDasharray="4 4"
                      label={{
                        value: `Code freeze ${formatEpochDaysAsDate(freezeEpoch)}`,
                        position: 'insideBottomRight',
                        fill: COLOR_CODE_FREEZE,
                        fontSize: 12,
                      }}
                    />
                  )}
                  {hasPlan && (
                    <Line
                      type="linear"
                      dataKey="ideale"
                      name="Ideale"
                      stroke={COLOR_PLANNED}
                      strokeWidth={2}
                      strokeDasharray="6 4"
                      dot={false}
                    />
                  )}
                  <Line
                    type="linear"
                    dataKey="completamento"
                    name="Completamento"
                    stroke={COLOR_ACTUAL}
                    strokeWidth={2}
                    dot={{ r: 4 }}
                    connectNulls
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </>
        )}
      </div>

      <PlanVsActualCard
        title="Sizing vs Durata"
        description="Per ogni PBI in scope: Sizing (previsione) e Durata effettiva in giorni lavorativi, da Actual start ad Actual finish come nella colonna Durata (gg) del Backlog, con lo scostamento Durata - Sizing."
        emptyMessage="Nessun PBI con sia il Sizing (gg) sia la Durata (gg): servono il Sizing compilato nel Backlog e le date effettive di inizio/fine dal sync Jira."
        labels={{ planned: 'Sizing', actual: 'Durata', unit: 'gg' }}
        points={planVsActualPoints(backlogItems, (i) => [i.planned_duration_days, workingDaysBetween(i.actual_start, i.actual_finish)])}
      />
      <PlanVsActualCard
        title="Ore stimate vs Ore Jira"
        description="Per ogni PBI in scope: Ore stimate (Developer Effort da Jira, solo Story) e Ore Jira (loggate sull'issue), con lo scostamento Ore Jira - Ore stimate."
        emptyMessage="Nessun PBI con sia le Ore stimate sia le Ore Jira."
        labels={{ planned: 'Ore stimate', actual: 'Ore Jira', unit: 'h' }}
        points={planVsActualPoints(backlogItems, (i) => [i.dev_effort_hours, i.logged_hours])}
      />
    </div>
  )
}
