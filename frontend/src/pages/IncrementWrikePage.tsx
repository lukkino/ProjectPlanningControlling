import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Fragment, useEffect, useMemo, useState } from 'react'
import { useOutletContext } from 'react-router-dom'
import { api } from '../api/client'
import type { IncrementDetail, WrikeTask } from '../api/types'
import { formatIsoDate } from '../lib/dates'

// Colori degli stati personalizzati di Wrike (nomi dell'API) in CSS.
const WRIKE_COLORS: Record<string, string> = {
  Gray: '#9aa5b1',
  Green: '#3bb273',
  Blue: '#3a86ff',
  DarkBlue: '#1d4e89',
  Turquoise: '#17a2b8',
  Red: '#e5484d',
  Orange: '#f08c00',
  Yellow: '#e0b400',
  Purple: '#8e5cd9',
  Indigo: '#5b5bd6',
  Brown: '#8d6e63',
  DarkCyan: '#0f8b8d',
  YellowGreen: '#9bbf30',
}

type Node = WrikeTask & {
  children: Node[]
  depth: number
  // Per le cartelle senza date/effort propri: inizio piu' presto, fine piu'
  // tarda ed effort totale delle attivita' contenute (come i summary di MS Project).
  rollStart: string | null
  rollDue: string | null
  rollEffort: number | null
  // Time spent: dell'attivita' piu' quello di tutto cio' che contiene.
  rollSpent: number | null
  taskCount: number
}

function buildTree(rows: WrikeTask[]): Node[] {
  const nodes = new Map<string, Node>()
  for (const row of rows) {
    nodes.set(row.wrike_id, {
      ...row,
      children: [],
      depth: 0,
      rollStart: row.start,
      rollDue: row.due,
      rollEffort: row.effort_hours,
      rollSpent: row.time_spent_hours,
      taskCount: 0,
    })
  }
  const roots: Node[] = []
  for (const node of nodes.values()) {
    const parent = node.parent_wrike_id ? nodes.get(node.parent_wrike_id) : undefined
    if (parent) parent.children.push(node)
    else roots.push(node)
  }
  const visit = (list: Node[], depth: number) => {
    list.sort((a, b) => a.position - b.position)
    for (const node of list) {
      node.depth = depth
      visit(node.children, depth + 1)
      if (node.children.length) {
        let effort = 0
        let hasEffort = false
        for (const child of node.children) {
          node.taskCount += child.kind === 'task' ? 1 + child.taskCount : child.taskCount
          if (child.rollStart && (!node.rollStart || child.rollStart < node.rollStart)) {
            if (!node.start) node.rollStart = child.rollStart
          }
          if (child.rollDue && (!node.rollDue || child.rollDue > node.rollDue)) {
            if (!node.due) node.rollDue = child.rollDue
          }
          if (child.rollEffort != null) {
            effort += child.rollEffort
            hasEffort = true
          }
        }
        if (node.effort_hours == null && hasEffort) node.rollEffort = Math.round(effort * 10) / 10
        const spent = node.children.reduce((sum, child) => sum + (child.rollSpent ?? 0), node.time_spent_hours ?? 0)
        node.rollSpent = spent > 0 || node.time_spent_hours != null ? Math.round(spent * 100) / 100 : null
      }
    }
  }
  visit(roots, 0)
  return roots
}

const formatHours = (hours: number) => hours.toLocaleString('it-IT', { maximumFractionDigits: 2 })

const allParents = (roots: Node[]): string[] => {
  const ids: string[] = []
  const walk = (list: Node[]) => {
    for (const node of list) {
      if (node.children.length) ids.push(node.wrike_id)
      walk(node.children)
    }
  }
  walk(roots)
  return ids
}

// Tab "Project" del progetto: attivita' della cartella Wrike collegata,
// annidate come in Wrike/MS Project, con ▸/▾ per aprire e chiudere.
export function IncrementWrikePage() {
  const { increment } = useOutletContext<{ increment: IncrementDetail }>()
  const id = increment.id
  const queryClient = useQueryClient()
  const [url, setUrl] = useState(increment.wrike_url ?? '')
  const [hideCompleted, setHideCompleted] = useState(false)
  const [syncInfo, setSyncInfo] = useState<string | null>(null)

  useEffect(() => setUrl(increment.wrike_url ?? ''), [increment.wrike_url])

  // Righe chiuse, ricordate per progetto in questo browser.
  const storageKey = `wrike-collapsed-${id}`
  const [collapsed, setCollapsed] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(storageKey) ?? '[]') as string[])
    } catch {
      return new Set()
    }
  })
  const saveCollapsed = (next: Set<string>) => {
    setCollapsed(next)
    try {
      localStorage.setItem(storageKey, JSON.stringify([...next]))
    } catch {
      // solo una comodita' per-browser
    }
  }
  const toggle = (wrikeId: string) => {
    const next = new Set(collapsed)
    if (next.has(wrikeId)) next.delete(wrikeId)
    else next.add(wrikeId)
    saveCollapsed(next)
  }

  const { data: rows, isLoading } = useQuery({
    queryKey: ['wrike-tasks', id],
    queryFn: () => api.increments.wrikeTasks(id),
  })

  const saveUrl = useMutation({
    mutationFn: (value: string) => api.increments.update(id, { wrike_url: value }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['increment', id] })
    },
  })

  const sync = useMutation({
    mutationFn: () => api.increments.syncWrikeTasks(id),
    onSuccess: (result) => {
      setSyncInfo(`${result.title ?? 'Cartella Wrike'}: ${result.folders} cartelle, ${result.tasks} attività`)
      queryClient.invalidateQueries({ queryKey: ['wrike-tasks', id] })
    },
  })

  const roots = useMemo(() => buildTree(rows ?? []), [rows])
  const parents = useMemo(() => allParents(roots), [roots])
  const lastSync = rows?.[0]?.synced_at ?? null
  const urlChanged = url.trim() !== (increment.wrike_url ?? '')

  const visibleRows: Node[] = []
  const walk = (list: Node[]) => {
    for (const node of list) {
      if (hideCompleted && node.kind === 'task' && node.status_group === 'Completed' && !node.children.length) continue
      visibleRows.push(node)
      if (!collapsed.has(node.wrike_id)) walk(node.children)
    }
  }
  walk(roots)

  const error = saveUrl.error ?? sync.error

  return (
    <div className="card">
      <h3 style={{ marginTop: 0 }}>Project · attività da Wrike</h3>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <input
          type="url"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="Link della cartella/progetto Wrike (es. https://app-eu.wrike.com/…#/folder/4561663327/…)"
          style={{ flex: 1, minWidth: 320 }}
          aria-label="Link Wrike"
        />
        <button className="btn" disabled={!urlChanged || saveUrl.isPending} onClick={() => saveUrl.mutate(url)}>
          {saveUrl.isPending ? 'Salvataggio…' : 'Salva link'}
        </button>
        <button
          className="btn btn-primary"
          disabled={!increment.wrike_url || urlChanged || sync.isPending}
          title={urlChanged ? 'Salva prima il link' : 'Rilegge cartelle e attività da Wrike'}
          onClick={() => sync.mutate()}
        >
          {sync.isPending ? 'Sincronizzazione…' : '🔄 Sincronizza'}
        </button>
      </div>
      <p className="muted" style={{ margin: '6px 0 0', fontSize: 12 }}>
        {lastSync
          ? `Ultima sincronizzazione: ${new Date(lastSync).toLocaleString('it-IT')}`
          : 'Mai sincronizzato: incolla il link della cartella Wrike del progetto, salvalo e premi Sincronizza.'}
        {syncInfo && ` · ${syncInfo}`}
      </p>
      {error && <div className="error-banner">{(error as Error).message}</div>}

      {isLoading && <p className="muted">Caricamento...</p>}

      {roots.length > 0 && (
        <>
          <div style={{ display: 'flex', gap: 12, alignItems: 'center', margin: '12px 0 8px' }}>
            <button className="link-btn" onClick={() => saveCollapsed(new Set())}>
              ▾ Espandi tutto
            </button>
            <button className="link-btn" onClick={() => saveCollapsed(new Set(parents))}>
              ▸ Comprimi tutto
            </button>
            <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13 }}>
              <input type="checkbox" checked={hideCompleted} onChange={(e) => setHideCompleted(e.target.checked)} />
              Nascondi attività completate
            </label>
          </div>
          <div className="table-wrap">
            <table className="wrike-tree">
              <thead>
                <tr>
                  <th style={{ minWidth: 380 }}>Nome</th>
                  <th>Stato</th>
                  <th>Assegnatari</th>
                  <th>Inizio</th>
                  <th>Fine</th>
                  <th style={{ textAlign: 'right' }}>Durata (gg)</th>
                  <th style={{ textAlign: 'right' }}>Effort (h)</th>
                  <th style={{ textAlign: 'right' }} title="Ore registrate su Wrike">
                    Time Spent (h)
                  </th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {visibleRows.map((node) => {
                  const hasChildren = node.children.length > 0
                  const open = !collapsed.has(node.wrike_id)
                  const done = node.status_group === 'Completed' || node.status_group === 'Cancelled'
                  const summary = node.kind === 'folder' || hasChildren
                  return (
                    <Fragment key={node.wrike_id}>
                      <tr style={{ fontWeight: summary ? 600 : undefined, opacity: done && !summary ? 0.65 : undefined }}>
                        <td style={{ whiteSpace: 'normal' }}>
                          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 4, paddingLeft: node.depth * 20 }}>
                            {hasChildren ? (
                              <button
                                type="button"
                                className="link-btn"
                                onClick={() => toggle(node.wrike_id)}
                                aria-expanded={open}
                                aria-label={open ? 'Chiudi' : 'Apri'}
                                style={{ width: 18, flex: 'none', textDecoration: 'none' }}
                              >
                                {open ? '▾' : '▸'}
                              </button>
                            ) : (
                              <span style={{ width: 18, flex: 'none' }} />
                            )}
                            <span>
                              {node.kind === 'folder' ? '📁 ' : ''}
                              {node.title}
                              {hasChildren && !open && (
                                <span className="muted" style={{ fontWeight: 400 }}>
                                  {' '}
                                  · {node.taskCount} attività
                                </span>
                              )}
                            </span>
                          </div>
                        </td>
                        <td>
                          {node.status ? (
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 400 }}>
                              <span
                                style={{
                                  width: 9,
                                  height: 9,
                                  borderRadius: '50%',
                                  background: WRIKE_COLORS[node.color ?? ''] ?? '#9aa5b1',
                                }}
                              />
                              {node.status}
                            </span>
                          ) : (
                            <span className="muted">-</span>
                          )}
                        </td>
                        <td style={{ whiteSpace: 'normal', fontWeight: 400, minWidth: 160 }}>
                          {node.assignees ?? <span className="muted">-</span>}
                        </td>
                        <td>{formatIsoDate(node.rollStart) ?? <span className="muted">-</span>}</td>
                        <td>{formatIsoDate(node.rollDue) ?? <span className="muted">-</span>}</td>
                        <td style={{ textAlign: 'right' }}>{node.duration_days ?? <span className="muted">-</span>}</td>
                        <td style={{ textAlign: 'right' }}>{node.rollEffort ?? <span className="muted">-</span>}</td>
                        <td
                          style={{
                            textAlign: 'right',
                            color:
                              node.rollSpent != null && node.rollEffort != null && node.rollSpent > node.rollEffort
                                ? 'var(--danger, #e5484d)'
                                : undefined,
                          }}
                          title={
                            node.rollSpent != null && node.rollEffort != null && node.rollSpent > node.rollEffort
                              ? 'Time spent oltre l\'effort pianificato'
                              : undefined
                          }
                        >
                          {node.rollSpent != null ? formatHours(node.rollSpent) : <span className="muted">-</span>}
                        </td>
                        <td>
                          {node.permalink && (
                            <a href={node.permalink} target="_blank" rel="noreferrer" title="Apri in Wrike">
                              ↗
                            </a>
                          )}
                        </td>
                      </tr>
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>
          <p className="muted" style={{ fontSize: 12, marginBottom: 0 }}>
            Le cartelle senza date o effort propri mostrano inizio più presto, fine più tarda ed effort totale delle attività
            contenute; il Time Spent delle cartelle e delle attività madri è la somma delle ore registrate su tutto ciò che
            contiene (in rosso se supera l&apos;effort). Le attività di una stessa cartella sono ordinate per data di inizio (l&apos;API di Wrike non dà
            l&apos;ordine manuale).
          </p>
        </>
      )}
      {!isLoading && roots.length === 0 && lastSync && <p className="muted">Nessuna attività nella cartella Wrike.</p>}
    </div>
  )
}
