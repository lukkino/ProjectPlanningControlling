import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { api } from '../../api/client'
import type { BugIssue } from '../../api/types'
import { SyncProgressModal } from '../../components/SyncProgressModal'
import { useAuth } from '../../components/authContext'
import { formatDateTime, formatIsoDate } from '../../lib/dates'

// Tool Bug: i bug Jira della JQL del tool (di default tutti quelli di
// PTBSYS), salvati dal backend (routers/tools_bugs.py). Le CVE della
// pipeline delle vulnerabilita' sono nascoste di default. Solo lettura.

const JIRA_BROWSE = 'https://inpeco.atlassian.net/browse/'
const PAGE_SIZE = 200

const SEVERITY_RANK: Record<string, number> = { Blocker: 5, Critical: 4, Major: 3, High: 3, Medium: 2, Minor: 1, Low: 1, Trivial: 0 }

function statusClass(b: BugIssue): string {
  if (b.status_category === 'done') return 'done'
  if (b.status_category === 'indeterminate') return 'progress'
  return 'todo'
}

const searchable = (b: BugIssue) =>
  [b.jira_key, b.summary, b.assignee, b.reporter, b.discovered_in, ...b.fix_versions, ...b.components, ...b.labels]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()

// Architecture dalle label Jira (confronto senza maiuscole/minuscole), in
// quest'ordine.
const ARCHITECTURES = ['Legacy', 'NA5', 'NA6', 'NA7']

function architectures(b: BugIssue): string[] {
  const labels = new Set(b.labels.map((l) => l.toLowerCase()))
  return ARCHITECTURES.filter((a) => labels.has(a.toLowerCase()))
}

// Chiavi del filtro Architecture: le architecture del bug o "-" se nessuna.
const archKeys = (b: BugIssue) => {
  const found = architectures(b)
  return found.length ? found : ['-']
}

// Ordine dei pulsanti: quello di ARCHITECTURES, "nessuna" in fondo.
const archOrder = (a: string) => (a === '-' ? ARCHITECTURES.length : ARCHITECTURES.indexOf(a))

type SortKey = 'key' | 'created' | 'updated' | 'severity' | 'status' | 'component' | 'architecture' | 'assignee'
type Sort = { key: SortKey; desc: boolean }

const keyNumber = (key: string) => Number(key.split('-').pop()) || 0

function compare(a: BugIssue, b: BugIssue, key: SortKey): number {
  switch (key) {
    case 'key':
      return keyNumber(a.jira_key) - keyNumber(b.jira_key)
    case 'created':
      return (a.created ?? '').localeCompare(b.created ?? '') || keyNumber(a.jira_key) - keyNumber(b.jira_key)
    case 'updated':
      return (a.updated ?? '').localeCompare(b.updated ?? '')
    case 'severity':
      return (SEVERITY_RANK[a.severity ?? ''] ?? 0) - (SEVERITY_RANK[b.severity ?? ''] ?? 0)
    case 'status':
      return (a.status ?? '').localeCompare(b.status ?? '')
    case 'component':
      return (a.components[0] ?? '').localeCompare(b.components[0] ?? '')
    case 'architecture': {
      // Senza architecture in fondo (ordine crescente).
      const ia = ARCHITECTURES.indexOf(architectures(a)[0] ?? '')
      const ib = ARCHITECTURES.indexOf(architectures(b)[0] ?? '')
      return (ia < 0 ? ARCHITECTURES.length : ia) - (ib < 0 ? ARCHITECTURES.length : ib)
    }
    case 'assignee':
      return (a.assignee ?? '').localeCompare(b.assignee ?? '')
  }
}

const countBy = (items: BugIssue[], value: (b: BugIssue) => string) => {
  const counts = new Map<string, number>()
  for (const b of items) counts.set(value(b), (counts.get(value(b)) ?? 0) + 1)
  return [...counts.entries()].sort((a, b) => b[1] - a[1])
}

function toggled(set: Set<string>, value: string): Set<string> {
  const next = new Set(set)
  if (!next.delete(value)) next.add(value)
  return next
}

export function BugsPage() {
  const { can } = useAuth()
  const queryClient = useQueryClient()
  const { data: bugs, isLoading, error } = useQuery({ queryKey: ['bug-issues'], queryFn: api.tools.bugs.list })
  const sync = useMutation({
    mutationFn: api.tools.bugs.sync,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['bug-issues'] }),
  })
  const [jqlOpen, setJqlOpen] = useState(false)
  const [search, setSearch] = useState('')
  // CVE della pipeline delle vulnerabilita' nascoste di default: hanno il
  // loro tool e coprirebbero i bug veri.
  const [hideCve, setHideCve] = useState(true)
  const [hiddenStatuses, setHiddenStatuses] = useState<Set<string>>(new Set())
  const [hiddenSeverities, setHiddenSeverities] = useState<Set<string>>(new Set())
  const [hiddenArchitectures, setHiddenArchitectures] = useState<Set<string>>(new Set())
  const [component, setComponent] = useState('')
  const [fixVersion, setFixVersion] = useState('')
  const [sort, setSort] = useState<Sort>({ key: 'created', desc: true })
  const [shown, setShown] = useState(PAGE_SIZE)

  const all = bugs ?? []
  const cveCount = all.filter((b) => b.is_cve).length
  // Conteggi dei filtri calcolati sui bug dopo il filtro CVE: con le CVE
  // nascoste gli stati non mostrano numeri che poi non si vedono.
  const base = hideCve ? all.filter((b) => !b.is_cve) : all
  const words = search.trim().toLowerCase().split(/[\s,]+/).filter(Boolean)
  const visible = base
    .filter(
      (b) =>
        !hiddenStatuses.has(b.status ?? '-') &&
        !hiddenSeverities.has(b.severity ?? '-') &&
        archKeys(b).some((a) => !hiddenArchitectures.has(a)) &&
        (!component || (component === '-' ? b.components.length === 0 : b.components.includes(component))) &&
        (!fixVersion || (fixVersion === '-' ? b.fix_versions.length === 0 : b.fix_versions.includes(fixVersion))) &&
        words.every((w) => searchable(b).includes(w)),
    )
    .sort((a, b) => (sort.desc ? -1 : 1) * compare(a, b, sort.key))
  const lastSync = all.reduce<string | null>(
    (latest, b) => (b.synced_at && (!latest || b.synced_at > latest) ? b.synced_at : latest),
    null,
  )
  const statusCounts = countBy(base, (b) => b.status ?? '-')
  const severityCounts = countBy(base, (b) => b.severity ?? '-').sort(
    (a, b) => (SEVERITY_RANK[b[0]] ?? 0) - (SEVERITY_RANK[a[0]] ?? 0),
  )
  // Un bug con piu' architecture conta in ognuna; "-" = nessuna.
  const architectureCounts = countBy(
    base.flatMap((b) => archKeys(b).map((a) => ({ ...b, labels: [a] }))),
    (b) => b.labels[0],
  ).sort((a, b) => archOrder(a[0]) - archOrder(b[0]))
  const componentOptions = countBy(
    base.flatMap((b) => (b.components.length ? b.components : ['-']).map((c) => ({ ...b, components: [c] }))),
    (b) => b.components[0],
  ).sort((a, b) => a[0].localeCompare(b[0]))
  const fixVersionOptions = countBy(
    base.flatMap((b) => (b.fix_versions.length ? b.fix_versions : ['-']).map((v) => ({ ...b, fix_versions: [v] }))),
    (b) => b.fix_versions[0],
  ).sort((a, b) => b[0].localeCompare(a[0]))
  const open = visible.filter((b) => b.status_category !== 'done')
  const inProgress = visible.filter((b) => b.status_category === 'indeterminate').length
  const unassignedOpen = open.filter((b) => !b.assignee).length
  const filtered =
    hiddenStatuses.size > 0 ||
    hiddenSeverities.size > 0 ||
    hiddenArchitectures.size > 0 ||
    !!component || !!fixVersion || words.length > 0

  const sortBy = (key: SortKey) =>
    setSort((s) => (s.key === key ? { key, desc: !s.desc } : { key, desc: true }))
  const header = (key: SortKey, label: string) => (
    <th
      className="sortable"
      onClick={() => sortBy(key)}
      aria-sort={sort.key === key ? (sort.desc ? 'descending' : 'ascending') : undefined}
    >
      {label}
      {sort.key === key && (sort.desc ? ' ▾' : ' ▴')}
    </th>
  )
  const resetFilters = () => {
    setSearch('')
    setHiddenStatuses(new Set())
    setHiddenSeverities(new Set())
    setHiddenArchitectures(new Set())
    setComponent('')
    setFixVersion('')
  }

  return (
    <div>
      <div className="page-header">
        <div>
          <div className="sub">
            <Link to="/tools">Tools</Link> ›
          </div>
          <h1>🐞 Bug</h1>
          <div className="sub">
            Bug da Jira · Ultima sync: {lastSync ? formatDateTime(lastSync) : 'mai'} ·{' '}
            <button className="link-btn" aria-expanded={jqlOpen} onClick={() => setJqlOpen((o) => !o)}>
              JQL {jqlOpen ? '▴' : '▾'}
            </button>
          </div>
        </div>
        {can('editor') && (
          <button className="btn btn-primary" onClick={() => sync.mutate()} disabled={sync.isPending}>
            {sync.isPending ? 'Sincronizzazione...' : '⟳ Sincronizza da Jira'}
          </button>
        )}
      </div>

      {jqlOpen && <JqlSettings />}

      {sync.isPending && (
        <SyncProgressModal title="Bug da Jira" queryKey={['bug-sync-progress']} fetchProgress={api.tools.bugs.syncProgress} />
      )}
      {sync.isError && <div className="error-banner">{(sync.error as Error).message}</div>}
      {sync.isSuccess && (
        <p className="muted" style={{ marginTop: 0 }}>
          Lette {sync.data.total} issue: {sync.data.created} nuove, {sync.data.updated} aggiornate
          {sync.data.removed > 0 && `, ${sync.data.removed} rimosse (non più nella JQL)`}.
        </p>
      )}
      {error && <div className="error-banner">{(error as Error).message}</div>}

      {all.length > 0 && (
        <div className="cve-stats">
          <div className="cve-stat">
            <span className="cve-stat-value">{visible.length}</span>
            <span className="muted">{filtered || hideCve ? `di ${all.length} bug` : 'bug'}</span>
          </div>
          <div className="cve-stat">
            <span className="cve-stat-value">{open.length}</span>
            <span className="muted">non chiusi</span>
          </div>
          <div className="cve-stat">
            <span className="cve-stat-value">{inProgress}</span>
            <span className="muted">in corso</span>
          </div>
          <div className="cve-stat" title="Non chiusi senza assignee">
            <span className="cve-stat-value">{unassignedOpen}</span>
            <span className="muted">non assegnati</span>
          </div>
        </div>
      )}

      <div className="card">
        <div className="cert-toolbar">
          <input
            type="search"
            placeholder="Cerca chiave Jira, testo, assignee, component…"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value)
              setShown(PAGE_SIZE)
            }}
            aria-label="Cerca nei bug"
          />
          <label
            className="cve-select cve-urgency-toggle"
            title="Bug aperti dalla pipeline delle vulnerabilità (reporter jira.security-pipeline o CVE nel summary): li trovi nel tool CVE"
          >
            <input type="checkbox" checked={hideCve} onChange={(e) => setHideCve(e.target.checked)} />
            🛡️ Nascondi CVE <span className="muted">{cveCount}</span>
          </label>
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
                {status} <span className="muted">{count}</span>
              </button>
            ))}
          </div>
          <div className="filter-group">
            <span className="filter-group-label">Severity</span>
            {severityCounts.map(([severity, count]) => (
              <button
                key={severity}
                type="button"
                className={`btn filter-btn${hiddenSeverities.has(severity) ? '' : ' active'}`}
                aria-pressed={!hiddenSeverities.has(severity)}
                onClick={() => setHiddenSeverities((s) => toggled(s, severity))}
              >
                {severity} <span className="muted">{count}</span>
              </button>
            ))}
          </div>
          <div className="filter-group">
            <span className="filter-group-label">Architecture</span>
            {architectureCounts.map(([arch, count]) => (
              <button
                key={arch}
                type="button"
                className={`btn filter-btn${hiddenArchitectures.has(arch) ? '' : ' active'}`}
                aria-pressed={!hiddenArchitectures.has(arch)}
                onClick={() => setHiddenArchitectures((s) => toggled(s, arch))}
                title={arch === '-' ? 'Bug senza label Legacy, NA5, NA6 o NA7' : undefined}
              >
                {arch === '-' ? 'nessuna' : arch} <span className="muted">{count}</span>
              </button>
            ))}
          </div>
          <label className="cve-select">
            Component
            <select value={component} onChange={(e) => setComponent(e.target.value)}>
              <option value="">tutti</option>
              {componentOptions.map(([v, n]) => (
                <option key={v} value={v}>
                  {v === '-' ? 'senza component' : v} ({n})
                </option>
              ))}
            </select>
          </label>
          <label className="cve-select">
            Fix version
            <select value={fixVersion} onChange={(e) => setFixVersion(e.target.value)}>
              <option value="">tutte</option>
              {fixVersionOptions.map(([v, n]) => (
                <option key={v} value={v}>
                  {v === '-' ? 'senza fix version' : v} ({n})
                </option>
              ))}
            </select>
          </label>
          {filtered && (
            <button className="link-btn" onClick={resetFilters}>
              Azzera filtri
            </button>
          )}
        </div>

        {isLoading ? (
          <p className="muted">Caricamento…</p>
        ) : all.length === 0 ? (
          <p className="muted">
            Nessun bug salvato: premi <b>⟳ Sincronizza da Jira</b> per leggerli con la JQL del tool (la vedi e la
            modifichi da <b>JQL ▾</b> qui sopra).
          </p>
        ) : (
          <>
            <div className="table-wrap">
              <table className="cert-table cve-table">
                <thead>
                  <tr>
                    {header('key', 'Jira')}
                    <th>Summary</th>
                    {header('status', 'Stato')}
                    {header('severity', 'Severity')}
                    {header('component', 'Component')}
                    {header('architecture', 'Architecture')}
                    <th>Discovered in</th>
                    <th>Fix version</th>
                    {header('assignee', 'Assignee')}
                    {header('created', 'Creato')}
                    {header('updated', 'Aggiornato')}
                    <th>Chiuso</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.slice(0, shown).map((b) => (
                    <tr key={b.id}>
                      <td className="nowrap">
                        <a href={`${JIRA_BROWSE}${b.jira_key}`} target="_blank" rel="noreferrer">
                          {b.jira_key}
                        </a>
                        {b.is_cve && (
                          <span className="muted" title="Bug della pipeline delle vulnerabilità">
                            {' '}
                            🛡️
                          </span>
                        )}
                      </td>
                      <td>
                        <span className="cert-clamp cve-summary" title={b.summary ?? ''}>
                          {b.summary || '-'}
                        </span>
                      </td>
                      <td className="nowrap">
                        {b.status && <span className={`badge ${statusClass(b)}`}>{b.status}</span>}
                      </td>
                      <td className="nowrap">{b.severity ?? <span className="muted">-</span>}</td>
                      <td>
                        {b.components.length ? (
                          b.components.map((name) => <div key={name}>{name}</div>)
                        ) : (
                          <span className="muted">-</span>
                        )}
                      </td>
                      <td className="nowrap">
                        {architectures(b).length ? (
                          architectures(b).map((a) => <div key={a}>{a}</div>)
                        ) : (
                          <span className="muted">-</span>
                        )}
                      </td>
                      <td className="nowrap">{b.discovered_in ?? <span className="muted">-</span>}</td>
                      <td>
                        {b.fix_versions.length ? (
                          b.fix_versions.map((v) => <div key={v}>{v}</div>)
                        ) : (
                          <span className="muted">-</span>
                        )}
                      </td>
                      <td className="nowrap">{b.assignee ?? <span className="muted">-</span>}</td>
                      <td className="nowrap">{formatIsoDate(b.created) ?? '-'}</td>
                      <td className="nowrap">{b.updated ? formatIsoDate(b.updated.slice(0, 10)) : '-'}</td>
                      <td className="nowrap">{formatIsoDate(b.resolved) ?? <span className="muted">-</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {visible.length > shown && (
              <p style={{ textAlign: 'center' }}>
                <span className="muted">
                  Mostrati {shown} di {visible.length}.{' '}
                </span>
                <button className="btn" onClick={() => setShown((n) => n + PAGE_SIZE)}>
                  Mostra altri {Math.min(PAGE_SIZE, visible.length - shown)}
                </button>{' '}
                <button className="link-btn" onClick={() => setShown(visible.length)}>
                  mostra tutti
                </button>
              </p>
            )}
          </>
        )}
      </div>
    </div>
  )
}

function JqlSettings() {
  const { can } = useAuth()
  const queryClient = useQueryClient()
  const { data: settings } = useQuery({ queryKey: ['bug-settings'], queryFn: api.tools.bugs.getSettings })
  const [draft, setDraft] = useState<string | null>(null)
  const save = useMutation({
    mutationFn: (jql: string) => api.tools.bugs.updateSettings({ jql }),
    onSuccess: (saved) => {
      queryClient.setQueryData(['bug-settings'], saved)
      setDraft(null)
    },
  })
  if (!settings) return null
  const value = draft ?? settings.jql
  const dirty = draft !== null && draft.trim() !== settings.jql

  return (
    <div className="card form-row" style={{ marginBottom: 12 }}>
      <label>JQL dei bug (le issue Jira da leggere)</label>
      <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
        <textarea
          rows={2}
          style={{ flex: 1 }}
          value={value}
          readOnly={!can('editor')}
          onChange={(e) => setDraft(e.target.value)}
        />
        {can('editor') && (
          <button className="btn" disabled={!dirty || save.isPending} onClick={() => save.mutate(value)}>
            {save.isPending ? 'Salvataggio...' : 'Salva JQL'}
          </button>
        )}
      </div>
      <span className="muted" style={{ fontSize: 12 }}>
        {dirty
          ? 'JQL modificata e non ancora salvata: la sincronizzazione usa quella salvata.'
          : settings.is_default
            ? 'JQL predefinita. Svuotala e salva per tornare a questa dopo una modifica.'
            : 'JQL personalizzata: svuotala e salva per tornare a quella predefinita.'}{' '}
        Dopo il salvataggio premi ⟳ Sincronizza da Jira: le issue non più nella JQL vengono tolte dall'elenco.
      </span>
      {save.isError && <div className="error-banner">{(save.error as Error).message}</div>}
    </div>
  )
}
