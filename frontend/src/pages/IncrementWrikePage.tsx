import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react'
import { useOutletContext } from 'react-router-dom'
import { api } from '../api/client'
import type { IncrementDetail, WrikeTask } from '../api/types'
import { formatIsoDate, workingDaysBetween } from '../lib/dates'

// Colonne della tabella: ordine, larghezze e colonne nascoste si possono
// cambiare (come nel Backlog) e restano salvati in questo browser.
type ColumnDef = {
  key: string
  label: string
  menuLabel?: string
  title?: string
  width: number
  align?: 'left' | 'right' | 'center'
  wrap?: boolean
}
const COLUMNS: ColumnDef[] = [
  { key: 'name', label: 'Nome', width: 420, wrap: true },
  { key: 'status', label: 'Stato', width: 150 },
  { key: 'assignees', label: 'Assegnatari', width: 200, wrap: true },
  { key: 'start', label: 'Inizio', width: 100 },
  { key: 'due', label: 'Fine', width: 100 },
  { key: 'duration', label: 'Durata (gg)', width: 90, align: 'right' },
  { key: 'effort', label: 'Effort (h)', width: 90, align: 'right' },
  { key: 'spent', label: 'Time Spent (h)', title: 'Ore registrate su Wrike', width: 110, align: 'right' },
  { key: 'link', label: '', menuLabel: 'Link Wrike (↗)', width: 40, align: 'center' },
]
const DEFAULT_ORDER = COLUMNS.map((c) => c.key)
const COLUMN_ORDER_KEY = 'wrike-tree-column-order-v1'
const COLUMN_WIDTHS_KEY = 'wrike-tree-column-widths-v1'
const HIDDEN_COLUMNS_KEY = 'wrike-tree-hidden-columns-v1'
const MIN_COLUMN_WIDTH = 32

function readStored<T>(key: string, fallback: T): T {
  try {
    const stored = localStorage.getItem(key)
    return stored ? (JSON.parse(stored) as T) : fallback
  } catch {
    return fallback
  }
}

function writeStored(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // solo una comodita' per-browser
  }
}

// Id della riga di progetto, che contiene tutto l'albero.
const PROJECT_ROW = '__project__'

// Icona dei summary task (righe che contengono altre attivita'): un breve
// elenco puntato con tre pallini, come quello di Word/Wrike.
function SummaryIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" style={{ flex: 'none', marginTop: 2 }}>
      <g fill="currentColor">
        <circle cx="2.4" cy="3.2" r="1.5" />
        <circle cx="2.4" cy="8.2" r="1.5" />
        <circle cx="2.4" cy="13.2" r="1.5" />
      </g>
      <g stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
        <line x1="6" y1="3.2" x2="15" y2="3.2" />
        <line x1="6" y1="8.2" x2="15" y2="8.2" />
        <line x1="6" y1="13.2" x2="15" y2="13.2" />
      </g>
    </svg>
  )
}

// Icona delle attivita' semplici: un foglietto con l'angolo piegato.
function TaskIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" style={{ flex: 'none', marginTop: 2 }}>
      <path
        d="M3.5 1.5h6l3.5 3.5v9.5h-9.5z M9.5 1.5v3.5h3.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
        opacity="0.75"
      />
    </svg>
  )
}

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

  // Riga di progetto in cima che contiene tutto: inizio piu' presto, fine
  // piu' tarda, durata in giorni lavorativi, effort e time spent totali.
  const roots = useMemo(() => {
    const tree = buildTree(rows ?? [])
    if (!tree.length) return tree
    const project: Node = {
      wrike_id: PROJECT_ROW,
      parent_wrike_id: null,
      kind: 'folder',
      title: increment.code,
      status: null,
      status_group: null,
      color: null,
      start: null,
      due: null,
      duration_days: null,
      effort_hours: null,
      time_spent_hours: null,
      assignees: null,
      permalink: increment.wrike_url,
      position: 0,
      synced_at: tree[0].synced_at,
      children: tree,
      depth: 0,
      rollStart: null,
      rollDue: null,
      rollEffort: null,
      rollSpent: null,
      taskCount: 0,
    }
    let effort = 0
    let hasEffort = false
    let spent = 0
    let hasSpent = false
    const shift = (list: Node[]) => {
      for (const node of list) {
        node.depth += 1
        shift(node.children)
      }
    }
    shift(tree)
    for (const node of tree) {
      project.taskCount += node.kind === 'task' ? 1 + node.taskCount : node.taskCount
      if (node.rollStart && (!project.rollStart || node.rollStart < project.rollStart)) project.rollStart = node.rollStart
      if (node.rollDue && (!project.rollDue || node.rollDue > project.rollDue)) project.rollDue = node.rollDue
      if (node.rollEffort != null) {
        effort += node.rollEffort
        hasEffort = true
      }
      if (node.rollSpent != null) {
        spent += node.rollSpent
        hasSpent = true
      }
    }
    project.rollEffort = hasEffort ? Math.round(effort * 10) / 10 : null
    project.rollSpent = hasSpent ? Math.round(spent * 100) / 100 : null
    project.duration_days = workingDaysBetween(project.rollStart, project.rollDue)
    return [project]
  }, [rows, increment.code, increment.wrike_url])
  const parents = useMemo(() => allParents(roots).filter((p) => p !== PROJECT_ROW), [roots])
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

  // --- Colonne: ordine, visibilita' e larghezze (come nel Backlog) ---
  const [columnMenuOpen, setColumnMenuOpen] = useState(false)
  const [draggedCol, setDraggedCol] = useState<string | null>(null)
  const [columnOrder, setColumnOrder] = useState<string[]>(() => {
    const stored = readStored<string[]>(COLUMN_ORDER_KEY, DEFAULT_ORDER).filter((k) => DEFAULT_ORDER.includes(k))
    // Colonne aggiunte dopo il salvataggio: in fondo.
    return [...stored, ...DEFAULT_ORDER.filter((k) => !stored.includes(k))]
  })
  const [hiddenColumns, setHiddenColumns] = useState<Set<string>>(
    () => new Set(readStored<string[]>(HIDDEN_COLUMNS_KEY, []).filter((k) => k !== 'name')),
  )
  const [columnWidths, setColumnWidths] = useState<Record<string, number>>(() =>
    readStored<Record<string, number>>(COLUMN_WIDTHS_KEY, {}),
  )
  useEffect(() => writeStored(COLUMN_ORDER_KEY, columnOrder), [columnOrder])
  useEffect(() => writeStored(HIDDEN_COLUMNS_KEY, [...hiddenColumns]), [hiddenColumns])
  useEffect(() => writeStored(COLUMN_WIDTHS_KEY, columnWidths), [columnWidths])

  const allOrderedColumns = columnOrder
    .map((key) => COLUMNS.find((c) => c.key === key))
    .filter((c): c is ColumnDef => !!c)
  const orderedColumns = allOrderedColumns.filter((c) => !hiddenColumns.has(c.key))
  const toggleColumn = (key: string) => {
    setHiddenColumns((prev) => {
      const next = new Set(prev)
      if (!next.delete(key)) next.add(key)
      return next
    })
  }

  // La tabella occupa tutta la larghezza disponibile: lo spazio che avanza
  // oltre la somma delle colonne va alla colonna Nome.
  const wrapRef = useRef<HTMLDivElement>(null)
  const [wrapWidth, setWrapWidth] = useState(0)
  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const observer = new ResizeObserver(() => setWrapWidth(el.clientWidth))
    observer.observe(el)
    setWrapWidth(el.clientWidth)
    return () => observer.disconnect()
  }, [roots.length > 0])
  const baseWidth = (key: string) => columnWidths[key] ?? COLUMNS.find((c) => c.key === key)?.width ?? 80
  const fixedWidth = orderedColumns.reduce((sum, col) => sum + (col.key === 'name' ? 0 : baseWidth(col.key)), 0)
  const displayWidth = (key: string) =>
    key === 'name' ? Math.max(baseWidth('name'), wrapWidth - fixedWidth - 2) : baseWidth(key)
  const tableWidth = orderedColumns.reduce((sum, col) => sum + displayWidth(col.key), 0)

  const handleResizeStart = (e: ReactMouseEvent, key: string) => {
    e.preventDefault()
    e.stopPropagation()
    const startX = e.clientX
    const startWidth = displayWidth(key)
    const onMouseMove = (moveEvent: MouseEvent) => {
      const nextWidth = Math.max(MIN_COLUMN_WIDTH, Math.round(startWidth + (moveEvent.clientX - startX)))
      setColumnWidths((prev) => ({ ...prev, [key]: nextWidth }))
    }
    const onMouseUp = () => {
      document.removeEventListener('mousemove', onMouseMove)
      document.removeEventListener('mouseup', onMouseUp)
    }
    document.addEventListener('mousemove', onMouseMove)
    document.addEventListener('mouseup', onMouseUp)
  }

  const handleColumnDrop = (targetKey: string) => {
    if (draggedCol === null || draggedCol === targetKey) return
    setColumnOrder((prev) => {
      const next = prev.filter((k) => k !== draggedCol)
      next.splice(next.indexOf(targetKey), 0, draggedCol)
      return next
    })
    setDraggedCol(null)
  }

  const muted = <span className="muted">-</span>
  const renderCell = (key: string, node: Node): ReactNode => {
    const hasChildren = node.children.length > 0
    const open = !collapsed.has(node.wrike_id)
    const summary = node.kind === 'folder' || hasChildren
    const overEffort = node.rollSpent != null && node.rollEffort != null && node.rollSpent > node.rollEffort
    switch (key) {
      case 'name':
        return (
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
            {summary ? <SummaryIcon /> : <TaskIcon />}
            <span style={{ marginLeft: 2 }}>
              {node.title}
              {hasChildren && !open && (
                <span className="muted" style={{ fontWeight: 400 }}>
                  {' '}
                  · {node.taskCount} attività
                </span>
              )}
            </span>
          </div>
        )
      case 'status':
        return node.status ? (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 400 }}>
            <span
              style={{
                width: 9,
                height: 9,
                flex: 'none',
                borderRadius: '50%',
                background: WRIKE_COLORS[node.color ?? ''] ?? '#9aa5b1',
              }}
            />
            {node.status}
          </span>
        ) : (
          muted
        )
      case 'assignees':
        return node.assignees ? <span style={{ fontWeight: 400 }}>{node.assignees}</span> : muted
      case 'start':
        return formatIsoDate(node.rollStart) ?? muted
      case 'due':
        return formatIsoDate(node.rollDue) ?? muted
      case 'duration':
        return node.duration_days ?? muted
      case 'effort':
        return node.rollEffort ?? muted
      case 'spent':
        return node.rollSpent != null ? (
          <span
            style={{ color: overEffort ? 'var(--danger, #e5484d)' : undefined }}
            title={overEffort ? "Time spent oltre l'effort pianificato" : undefined}
          >
            {formatHours(node.rollSpent)}
          </span>
        ) : (
          muted
        )
      case 'link':
        return node.permalink ? (
          <a href={node.permalink} target="_blank" rel="noreferrer" title="Apri in Wrike">
            ↗
          </a>
        ) : null
      default:
        return null
    }
  }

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
            <div className="column-menu">
              <button
                className="btn"
                aria-expanded={columnMenuOpen}
                title="Scegli quali colonne mostrare in tabella"
                onClick={() => setColumnMenuOpen((open) => !open)}
              >
                Colonne{hiddenColumns.size > 0 && ` (${hiddenColumns.size} nascoste)`} ▾
              </button>
              {columnMenuOpen && (
                <>
                  <div className="column-menu-backdrop" onClick={() => setColumnMenuOpen(false)} />
                  <div className="column-menu-panel">
                    {allOrderedColumns.map((col) => (
                      <label key={col.key}>
                        <input
                          type="checkbox"
                          checked={!hiddenColumns.has(col.key)}
                          disabled={col.key === 'name'}
                          onChange={() => toggleColumn(col.key)}
                        />
                        {col.menuLabel ?? col.label}
                      </label>
                    ))}
                    <button className="link-btn" disabled={hiddenColumns.size === 0} onClick={() => setHiddenColumns(new Set())}>
                      Mostra tutte
                    </button>
                    <button
                      className="link-btn"
                      onClick={() => {
                        setColumnOrder(DEFAULT_ORDER)
                        setColumnWidths({})
                      }}
                    >
                      Ripristina ordine e larghezze
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
          <div className="table-wrap" ref={wrapRef}>
            <table className="backlog-table--fixed wrike-tree" style={{ width: tableWidth }}>
              <colgroup>
                {orderedColumns.map((col) => (
                  <col key={col.key} style={{ width: displayWidth(col.key) }} />
                ))}
              </colgroup>
              <thead>
                <tr>
                  {orderedColumns.map((col) => (
                    <th
                      key={col.key}
                      draggable
                      onDragStart={(e) => {
                        setDraggedCol(col.key)
                        e.dataTransfer.setData('text/plain', col.key)
                        e.dataTransfer.effectAllowed = 'move'
                      }}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={() => handleColumnDrop(col.key)}
                      onDragEnd={() => setDraggedCol(null)}
                      className="draggable-col"
                      style={{
                        textAlign: col.align,
                        ...(draggedCol === col.key ? { opacity: 0.4 } : undefined),
                      }}
                      title={col.title ?? 'Trascina per riordinare la colonna'}
                    >
                      {col.label}
                      <span
                        className="col-resize-handle"
                        draggable={false}
                        onMouseDown={(e) => handleResizeStart(e, col.key)}
                        onClick={(e) => e.stopPropagation()}
                        title="Trascina per ridimensionare la colonna"
                      />
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {visibleRows.map((node) => {
                  const hasChildren = node.children.length > 0
                  const done = node.status_group === 'Completed' || node.status_group === 'Cancelled'
                  const summary = node.kind === 'folder' || hasChildren
                  const isProject = node.wrike_id === PROJECT_ROW
                  return (
                    <tr
                      key={node.wrike_id}
                      style={{
                        fontWeight: isProject ? 700 : summary ? 600 : undefined,
                        opacity: done && !summary ? 0.65 : undefined,
                        background: isProject ? 'var(--surface-2, rgba(127, 127, 127, 0.1))' : undefined,
                      }}
                    >
                      {orderedColumns.map((col) => (
                        <td key={col.key} style={{ textAlign: col.align, whiteSpace: col.wrap ? 'normal' : 'nowrap' }}>
                          {renderCell(col.key, node)}
                        </td>
                      ))}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <p className="muted" style={{ fontSize: 12, marginBottom: 0 }}>
            La prima riga è il progetto intero: inizio più presto, fine più tarda, durata in giorni lavorativi (lun-ven),
            effort e time spent totali. Le cartelle senza date o effort propri mostrano inizio più presto, fine più tarda ed effort totale delle attività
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
