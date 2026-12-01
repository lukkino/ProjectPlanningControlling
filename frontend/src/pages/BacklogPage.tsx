import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
} from 'react'
import { api } from '../api/client'
import { CodeFreezeCheck } from '../components/CodeFreezeCheck'
import { SyncChangesModal } from '../components/SyncChangesModal'
import { isMilestone } from '../lib/milestone'
import type { ActivityPhase, BacklogItem, NonWorkingDay } from '../api/types'
import { activityPhasesFor } from '../lib/activityPhases'
import { ArchivedItemsModal } from '../components/ArchivedItemsModal'
import { BacklogGanttChart, type GanttBarChange } from '../components/BacklogGanttChart'
import { DateOrNaInput } from '../components/DateOrNaInput'
import { NonWorkingDaysModal, type NewNonWorkingDay } from '../components/NonWorkingDaysModal'
import { ScenarioLinkModal } from '../components/ScenarioLinkModal'
import { StatusBadge } from '../components/StatusBadge'
import { SyncProgressModal } from '../components/SyncProgressModal'
import { countsForCodefreeze, isDeveloped, traditionalForecast } from '../lib/backlogStats'
import { BacklogStatChips } from '../components/BacklogStatChips'
import { formatDateTime, formatIsoDate, latestSyncedAt, workingDaysBetween } from '../lib/dates'
import {
  addWorkingDays,
  countWorkingDays,
  daysOffSet,
  indexByKey,
  isWorkingDayIso,
  nextWorkingDay,
  parsePredecessors,
  resolvePredecessors,
  scheduleFromPredecessors,
  earliestStart,
  toIsoLocal,
  workingDaysShift,
  wouldCreateCycle,
  type BacklogPatch,
  type DaysOff,
} from '../lib/scheduling'
import { useProjectContext } from './useProjectContext'
import { DateInput } from '../components/DateInput'
import { scopeFlagsByKey, scopeGroupsByKey } from '../lib/scopeDiff'
import { groupedOrder } from '../lib/backlogGroups'

// Ordinamento esplicito (facoltativo) per stato, dall'alto verso il basso:
// Done, In Progress, To Do. Alternativo al drag&drop manuale (che si basa
// sull'ordine di priorita'), non lo sostituisce: quando attivo il
// trascinamento delle righe viene disabilitato, perche' l'ordine visibile
// non corrisponde piu' a priority_order.
const STATUS_SORT_RANK: Record<string, number> = { Done: 0, 'In Progress': 1, 'To Do': 2 }

// Bug di vulnerabilita' (es. "[CVE-2026-9256] The remote Red Hat host is
// missing..."): in scope, ma di norma non impattano il code freeze, quindi
// nascosti di default dal filtro "Nascondi bug CVE".
const CVE_PATTERN = /\bCVE\b/i
const isCveBug = (i: BacklogItem) => i.issue_type?.toLowerCase() === 'bug' && CVE_PATTERN.test(i.summary ?? '')

// Complaint: Bug presente nell'area Complaints o col numero del case in testa
// al summary ("[69019] Missing ..."), come nella presentazione di Kick-off.
const COMPLAINT_PREFIX_PATTERN = /^\s*\[\d{4,6}\]/
const isComplaintBug = (i: BacklogItem, complaintKeys: Set<string>) =>
  i.issue_type?.toLowerCase() === 'bug' && (complaintKeys.has(i.jira_key) || COMPLAINT_PREFIX_PATTERN.test(i.summary ?? ''))

// v2: "Durata effettiva" spostata accanto a "Sizing (gg)". Un ordine gia'
// salvato con la v1 viene migrato riposizionando solo quella colonna, cosi'
// il resto dell'ordine personalizzato si conserva.
const COLUMN_ORDER_STORAGE_KEY = 'backlog-column-order-v2'
const LEGACY_COLUMN_ORDER_STORAGE_KEY = 'backlog-column-order-v1'

function migrateLegacyColumnOrder(order: string[]): string[] {
  const rest = order.filter((k) => k !== 'duration')
  const i = rest.indexOf('planned_duration_days')
  return i < 0 ? order : [...rest.slice(0, i + 1), 'duration', ...rest.slice(i + 1)]
}
const COLUMN_WIDTHS_STORAGE_KEY = 'backlog-column-widths-v1'
// Colonne nascoste dal menu "Colonne": come ordine e larghezze, e' una
// preferenza per-browser valida per tutti gli increment.
const HIDDEN_COLUMNS_STORAGE_KEY = 'backlog-hidden-columns-v1'
// Pannello dei filtri aperto o chiuso: ricordato per browser.
const FILTERS_OPEN_STORAGE_KEY = 'backlog-filters-open-v2'
// Colonne della baseline: per un breve periodo erano nascoste di default; chi
// le ha avute nascoste cosi' (non per scelta) le ritrova visibili una volta.
const BASELINE_COLUMN_KEYS = ['baseline_start', 'baseline_finish', 'baseline_shift']
// Stessa chiave del Gantt: il raggruppamento e' uno solo per le due viste.
const GROUPS_STORAGE_KEY = 'gantt-groups-on-v1'
const LEGACY_DEFAULT_HIDDEN_STORAGE_KEY = 'backlog-default-hidden-columns-v1'
// Sempre visibile: senza la chiave Jira non si capisce a quale item si
// riferisce la riga.
const ALWAYS_VISIBLE_COLUMN_KEYS = new Set(['jira_key'])
const MIN_COLUMN_WIDTH = 32

// Larghezza in pixel di default per colonna con table-layout:fixed, cosi' la
// tabella (~22 colonne) parte compatta invece di allargarsi al contenuto.
// L'utente puo' poi trascinare il bordo destro di ogni intestazione per
// regolarla: il valore scelto sovrascrive questo default e resta salvato.
const DEFAULT_COLUMN_WIDTH: Record<string, number> = {
  jira_key: 90,
  summary: 220,
  parent: 110,
  summary_group: 160,
  issue_type: 70,
  in_scope: 60,
  included_in_codefreeze: 80,
  closure_phase: 130,
  is_activity: 120,
  status: 70,
  refinement_date: 130,
  ta_date: 130,
  planned_duration_days: 70,
  dev_estimate_hours: 65,
  test_estimate_hours: 65,
  planned_hours: 70,
  predecessors: 120,
  planned_start: 90,
  expected_finish: 90,
  baseline_start: 90,
  baseline_finish: 90,
  baseline_shift: 75,
  actual_start: 90,
  actual_finish: 90,
  duration: 70,
  logged_hours: 75,
  dev_effort_hours: 90,
  progetto_id: 130,
  notes: 160,
  scenarios: 170,
  impacts_on: 160,
  assignee: 140,
}
const HANDLE_COLUMN_WIDTH = 30
const SELECT_COLUMN_WIDTH = 30
// Numero di riga (1..N): posizione nell'elenco visibile, non un dato
// dell'item - spostando o filtrando gli item la numerazione resta 1..N.
const ROW_NUMBER_COLUMN_WIDTH = 36
const DELETE_COLUMN_WIDTH = 36

// Colonne "congelate" a sinistra durante lo scroll orizzontale, cosi' si
// riconosce sempre a quale item si riferisce il resto della riga.
const STICKY_COLUMN_KEYS = new Set(['jira_key', 'summary'])

type Column = {
  key: string
  label: string
  className?: string
  style?: CSSProperties
  render: (item: BacklogItem) => ReactNode
}

// Valori del campo Jira "Impacts On" di un item (salvati uniti da virgola).
function impactsOf(item: BacklogItem): string[] {
  return item.impacts_on ? item.impacts_on.split(',').map((v) => v.trim()).filter(Boolean) : []
}

export function BacklogPage() {
  const { project } = useProjectContext()
  const queryClient = useQueryClient()
  const [onlyInScope, setOnlyInScope] = useState(true)
  // Perimetro mostrato, per categoria: un item compare se appartiene ad
  // almeno una categoria spuntata (un'attivita' per Release puo' essere anche
  // "Incluso in codefreeze"). Le milestone si vedono sempre.
  const [showCodefreeze, setShowCodefreeze] = useState(true)
  const [showActivities, setShowActivities] = useState(true)
  const [showOutsideCodefreeze, setShowOutsideCodefreeze] = useState(false)
  const [hideDone, setHideDone] = useState(true)
  const [hideCve, setHideCve] = useState(true)
  const [onlyComplaints, setOnlyComplaints] = useState(false)
  // Ricerca testuale (tabella e Gantt): chiave Jira, summary o Parent; piu'
  // termini separati da virgola valgono in OR (es. "5761, 4059").
  const [search, setSearch] = useState('')
  // Risultati della ricerca nascosti dagli altri filtri: mostrati comunque su
  // richiesta, finche' non cambia la ricerca.
  const [showHiddenMatches, setShowHiddenMatches] = useState(false)
  // Filtro "Impacts on": nessun valore selezionato = nessun filtro; con piu'
  // valori, l'item deve averne almeno uno ('any') o tutti ('all').
  const [impactFilter, setImpactFilter] = useState<Set<string>>(new Set())
  const [impactMatch, setImpactMatch] = useState<'any' | 'all'>('any')
  const [sortByStatus, setSortByStatus] = useState(false)
  const [view, setView] = useState<'table' | 'gantt'>('table')
  // Gantt: di default tutti gli item; il filtro sulla finestra di forecast
  // si attiva a mano.
  const [ganttOnlyForecast, setGanttOnlyForecast] = useState(false)
  const [hiddenTypes, setHiddenTypes] = useState<Set<string>>(new Set())
  // Pulsante "Filtri": nasconde le spunte dei filtri (la ricerca e il menu
  // Colonne restano sempre visibili). Di default chiuso.
  const [filtersOpen, setFiltersOpen] = useState<boolean>(() => {
    try {
      return localStorage.getItem(FILTERS_OPEN_STORAGE_KEY) === '1'
    } catch {
      return false
    }
  })
  useEffect(() => {
    try {
      localStorage.setItem(FILTERS_OPEN_STORAGE_KEY, filtersOpen ? '1' : '0')
    } catch {
      // ignora: e' solo una comodita' per-browser
    }
  }, [filtersOpen])
  const [newKey, setNewKey] = useState('')
  const [draggedId, setDraggedId] = useState<number | null>(null)
  const [draggedCol, setDraggedCol] = useState<string | null>(null)
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set())
  const [bulkMenuOpen, setBulkMenuOpen] = useState(false)
  const [bulkSizing, setBulkSizing] = useState('')
  const [nonWorkingOpen, setNonWorkingOpen] = useState(false)
  const [scenarioLinkItem, setScenarioLinkItem] = useState<BacklogItem | null>(null)

  // Barra di scroll orizzontale "specchio" sopra la tabella (vedi CSS
  // .table-scroll-mirror): tiene la stessa scrollLeft di .table-wrap, cosi'
  // si puo' scorrere a destra/sinistra da li' senza dover raggiungere la
  // barra vera in fondo, non sempre visibile con una tabella alta.
  const tableWrapRef = useRef<HTMLDivElement>(null)
  const topScrollRef = useRef<HTMLDivElement>(null)
  // Evita il loop infinito: sincronizzare scrollLeft da A a B scatena anche
  // l'evento onScroll di B, che altrimenti tenterebbe di risincronizzare A.
  const syncingScrollRef = useRef(false)

  // Intestazione della tabella sempre in vista scorrendo la pagina. Lo sticky
  // CSS da solo non basta: per l'overflow-x di .table-wrap si aggancia a
  // quel contenitore (che in verticale non scorre mai), non alla pagina.
  // Quindi il "top" delle intestazioni (--thead-top, vedi CSS) e' quanto la
  // tabella e' gia' uscita dal bordo superiore della finestra - o da sotto la
  // .bulk-bar, sticky anche lei in cima; il browser lo limita da se' alla fine
  // della tabella.
  useEffect(() => {
    const update = () => {
      const wrap = tableWrapRef.current
      if (!wrap) return
      const bulkBar = document.querySelector('.bulk-bar')
      const stickTop = bulkBar ? Math.max(0, bulkBar.getBoundingClientRect().bottom) : 0
      const offset = Math.max(0, stickTop - wrap.getBoundingClientRect().top)
      wrap.style.setProperty('--thead-top', `${offset}px`)
    }
    update()
    window.addEventListener('scroll', update, { passive: true })
    window.addEventListener('resize', update)
    return () => {
      window.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
    }
  }, [view, selectedIds.size])
  const syncScroll = (source: RefObject<HTMLDivElement | null>, target: RefObject<HTMLDivElement | null>) => {
    if (syncingScrollRef.current) {
      syncingScrollRef.current = false
      return
    }
    if (!source.current || !target.current) return
    syncingScrollRef.current = true
    target.current.scrollLeft = source.current.scrollLeft
  }

  const { data: items } = useQuery({
    queryKey: ['backlog', project.id],
    queryFn: () => api.backlog.list(project.id),
  })

  // Stessa query cache di ForecastingPage: serve solo a capire quali PBI
  // rientrano nell'ultima previsione, per evidenziarli in tabella.
  const { data: complaints } = useQuery({ queryKey: ['complaints'], queryFn: api.complaints.list })

  const { data: simulations } = useQuery({
    queryKey: ['forecasting', project.id],
    queryFn: () => api.forecasting.list(project.id),
  })

  // Stessa query cache di PhasesCard: il Gantt mostra una linea per ogni
  // fase dell'increment (es. Release to Market), alla data effettiva se c'e'
  // gia', altrimenti a quella pianificata.
  const { data: phases } = useQuery({
    queryKey: ['phases', project.id],
    queryFn: () => api.phases.list(project.id),
  })
  // Fasi con una milestone collegata: nel Gantt un rombo nel calendario al
  // posto della linea tratteggiata (la milestone sta gia' sulla sua data).
  // La fase con la milestone sta dove sta la milestone: data aggiornata finche'
  // non e' chiusa, poi effettiva (il backend la tiene allineata, vedi
  // models.align_milestone).
  // Baseline di una milestone collegata a una fase: la data originale della
  // fase, come nelle Fasi increment della Dashboard (null se non collegata o
  // se la fase non ce l'ha: vale la baseline della milestone).
  const phaseBaselineOf = (item: BacklogItem): string | null =>
    isMilestone(item) && item.milestone_phase_id
      ? (phases?.find((p) => p.id === item.milestone_phase_id)?.original_date ?? null)
      : null

  const ganttPhases = (phases ?? []).map((p) => {
    const milestone = (items ?? []).find((i) => i.milestone_phase_id === p.id && isMilestone(i))
    return {
      name: p.name,
      date: milestone ? (milestone.planned_start ?? p.planned_date) : (p.actual_date ?? p.planned_date),
      milestone: !!milestone,
      milestoneDone: milestone?.status === 'Done',
    }
  })

  // Giorni non lavorativi del team (ferie, malattia, chiusure): tutti i
  // calcoli delle date pianificate qui sotto li saltano come i weekend.
  const { data: nonWorkingDays } = useQuery({
    queryKey: ['non-working-days', project.id],
    queryFn: () => api.nonWorkingDays.list(project.id),
  })
  const offDays = daysOffSet(nonWorkingDays ?? [])

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['backlog', project.id] })
    queryClient.invalidateQueries({ queryKey: ['backlog-archived', project.id] })
    queryClient.invalidateQueries({ queryKey: ['dashboard', project.id] })
  }
  const { data: archivedItems } = useQuery({
    queryKey: ['backlog-archived', project.id],
    queryFn: () => api.backlog.archived(project.id),
  })
  const [archivedOpen, setArchivedOpen] = useState(false)

  // Presentazioni degli scenari gia' presenti nella cartella Scenarios
  // dell'increment, per chiave Jira (solo Story).
  const { data: scenarios } = useQuery({
    queryKey: ['scenarios', project.id],
    queryFn: () => api.scenarios.status(project.id),
  })
  const createScenarios = useMutation({
    mutationFn: (itemId: number) => api.scenarios.create(itemId),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['scenarios', project.id] }),
  })
  const openScenarios = useMutation({ mutationFn: (itemId: number) => api.scenarios.open(itemId) })
  const scenariosDisabledReason = !scenarios?.folder
    ? 'Cartella Scenarios non impostata: impostala da Modifica increment'
    : !scenarios.folder_exists
      ? `La cartella Scenarios non esiste: ${scenarios.folder}`
      : null

  const update = useMutation({
    mutationFn: ({ id, data }: { id: number; data: Partial<BacklogItem> }) => api.backlog.update(id, data),
    onSuccess: invalidate,
  })
  const remove = useMutation({
    mutationFn: (id: number) => api.backlog.remove(id),
    onSuccess: invalidate,
  })
  const create = useMutation({
    mutationFn: () =>
      api.backlog.create(project.id, { jira_key: newKey.trim(), priority_order: (items?.length ?? 0) + 1 }),
    onSuccess: () => {
      setNewKey('')
      invalidate()
    },
  })
  // Popup con cio' che e' cambiato, aperto alla fine di ogni sync.
  const [syncChangesOpen, setSyncChangesOpen] = useState(false)
  const sync = useMutation({
    mutationFn: () => api.backlog.sync(project.id),
    onSuccess: () => {
      invalidate()
      setSyncChangesOpen(true)
    },
  })
  // Azioni in blocco sugli item selezionati: una sola chiamata, tutto o
  // niente lato backend (vedi routers/backlog.py::bulk_update_backlog_items).
  const bulkUpdate = useMutation({
    mutationFn: async (updates: (Partial<BacklogItem> & { id: number })[]) => {
      if (updates.length > 0) await api.backlog.bulkUpdate(project.id, updates)
    },
    onSuccess: invalidate,
  })

  // Pianificazione a cascata: partendo dall'item con priorita' piu' alta
  // (che deve gia' avere Start pian./Fine pian. impostati, es. col calcolo
  // automatico da Sizing visto sopra), ogni item successivo riparte dal
  // primo giorno lavorativo dopo la Fine pian. di quello precedente, e la
  // propria Fine pian. si calcola dal suo Sizing (gg). Si ferma al primo
  // item senza Sizing: da li' in poi non c'e' piu' una Fine pian. su cui
  // basare l'item successivo (quell'item resta comunque con un warning in
  // colonna, vedi render di 'expected_finish'). Gli item non "In Scope" sono
  // esclusi del tutto dalla catena (non contano ne' come ancora ne' come
  // anelli): non fanno parte del piano.
  // Fanno eccezione gli item con predecessori: le loro date dipendono dai
  // predecessori (vedi scheduleFromPredecessors), non dalla posizione in
  // lista, quindi la cascata li salta. Saltate anche le attivita' di
  // servizio: non sono lavoro del team di sviluppo, le loro date si
  // impostano a mano o coi predecessori.
  const itemsByKey = indexByKey(items ?? [])
  const cascadeChain = () =>
    [...(items ?? [])]
      .filter((i) => i.in_scope && !i.is_activity && !isMilestone(i) && resolvePredecessors(i, itemsByKey).length === 0)
      .sort((a, b) => a.priority_order - b.priority_order)

  // Ripianifica in cascata gli item che seguono chain[fromIndex], la cui
  // Fine pian. e' prevFinish: le nuove date finiscono in patches.
  const cascadeAfter = (
    chain: BacklogItem[],
    fromIndex: number,
    prevFinish: string,
    patches: Map<number, Partial<BacklogItem>>,
  ) => {
    for (const item of chain.slice(fromIndex + 1)) {
      const planned_start = nextWorkingDay(prevFinish, offDays)
      if (!item.planned_duration_days) {
        patches.set(item.id, { planned_start })
        break
      }
      const expected_finish = addWorkingDays(planned_start, item.planned_duration_days, offDays)!
      patches.set(item.id, { planned_start, expected_finish })
      prevFinish = expected_finish
    }
  }

  // Salva le modifiche richieste insieme a quelle che ne derivano lungo i
  // predecessori, in una sola chiamata (tutto o niente).
  const saveWithDependencies = async (patches: Map<number, Partial<BacklogItem>>) => {
    const updates = scheduleFromPredecessors(items ?? [], patches, offDays)
    if (updates.length > 0) await api.backlog.bulkUpdate(project.id, updates)
  }
  const saveSchedule = useMutation({ mutationFn: saveWithDependencies, onSuccess: invalidate })

  // Dopo aver aggiunto o tolto un periodo non lavorativo: gli item non Done
  // con Start pian. e Sizing la cui pianificazione tocca il periodo
  // ricalcolano la Fine pian. (e lo Start pian., se ora cade in un giorno non
  // lavorativo), poi la propagazione ai successori lungo i predecessori. Gli
  // item che seguono solo per posizione in lista non si spostano (spesso il
  // lavoro e' in parallelo): per riallinearli c'e' "Pianificazione a
  // cascata". Restituisce quanti item sono stati ripianificati.
  const replanForDaysOff = async (range: Pick<NonWorkingDay, 'start_date' | 'end_date'>, off: DaysOff) => {
    const patches = new Map<number, Partial<BacklogItem>>()
    for (const item of items ?? []) {
      if (item.status === 'Done' || !item.planned_start || !item.planned_duration_days) continue
      const finish = item.expected_finish ?? item.planned_start
      if (item.planned_start > range.end_date || finish < range.start_date) continue
      const planned_start = isWorkingDayIso(item.planned_start, off)
        ? item.planned_start
        : nextWorkingDay(item.planned_start, off)
      const expected_finish = addWorkingDays(planned_start, item.planned_duration_days, off)
      if (planned_start !== item.planned_start || expected_finish !== item.expected_finish) {
        patches.set(item.id, { planned_start, expected_finish })
      }
    }
    const updates = scheduleFromPredecessors(items ?? [], patches, off)
    if (updates.length > 0) await api.backlog.bulkUpdate(project.id, updates)
    return updates.length
  }
  const afterDaysOffChange = (replanned: number) => {
    queryClient.invalidateQueries({ queryKey: ['non-working-days', project.id] })
    if (replanned > 0) invalidate()
    return replanned
  }
  const addNonWorkingDay = async (day: NewNonWorkingDay) => {
    await api.nonWorkingDays.create(project.id, day)
    return afterDaysOffChange(await replanForDaysOff(day, daysOffSet([...(nonWorkingDays ?? []), day])))
  }
  const removeNonWorkingDay = async (day: NonWorkingDay) => {
    await api.nonWorkingDays.remove(day.id)
    const rest = (nonWorkingDays ?? []).filter((d) => d.id !== day.id)
    return afterDaysOffChange(await replanForDaysOff(day, daysOffSet(rest)))
  }

  const cascadeSchedule = useMutation({
    mutationFn: async () => {
      const chain = cascadeChain()
      const anchor = chain[0]
      if (!anchor || !anchor.planned_start || !anchor.expected_finish) {
        throw new Error(
          `Imposta prima Start agg. e Fine agg. per l'item in cima alla lista${anchor ? ` (${anchor.jira_key})` : ''}.`,
        )
      }
      const patches = new Map<number, Partial<BacklogItem>>()
      cascadeAfter(chain, 0, anchor.expected_finish, patches)
      await saveWithDependencies(patches)
    },
    onSuccess: invalidate,
  })

  // Cambio a mano dello Start pian. di un item: la sua Fine pian. si ricalcola
  // dal Sizing (gg) e, se l'item e' in scope, gli item sotto di lui si
  // ripianificano in cascata con le stesse regole di cascadeSchedule (quelli
  // sopra non si toccano). Senza Sizing la Fine pian. non cambia, quindi non
  // c'e' nulla da propagare in cascata.
  const reschedule = useMutation({
    mutationFn: async ({ item, planned_start }: { item: BacklogItem; planned_start: string | null }) => {
      const expected_finish = addWorkingDays(planned_start, item.planned_duration_days, offDays)
      const patches = new Map<number, Partial<BacklogItem>>([
        [item.id, expected_finish ? { planned_start, expected_finish } : { planned_start }],
      ])
      if (expected_finish) {
        const chain = cascadeChain()
        const index = chain.findIndex((i) => i.id === item.id)
        if (index !== -1) cascadeAfter(chain, index, expected_finish, patches)
      }
      await saveWithDependencies(patches)
    },
    onSuccess: invalidate,
  })

  // Barre del Pianificato modificate col mouse nel Gantt:
  // - spostare la barra e' come cambiare lo Start pian.: la Fine pian. si
  //   ricalcola dal Sizing (senza Sizing si sposta di quanto lo Start);
  // - bordo destro: come cambiare la Fine pian.;
  // - bordo sinistro: nuovo Start con la fine ferma.
  // Coi bordi la durata cambia, quindi il Sizing (gg) diventa quella nuova
  // in giorni lavorativi. In tutti i casi poi i successori lungo i
  // predecessori (scheduleFromPredecessors). Niente cascata sulla posizione
  // in lista: riscriverebbe le date messe a mano sugli item sotto, anche
  // Done e nascosti dai filtri. Per riallinearli c'e' "Pianificazione a
  // cascata".
  const planGanttChange = (item: BacklogItem, change: GanttBarChange): BacklogPatch[] => {
    const patches = new Map<number, Partial<BacklogItem>>()
    if (change.mode === 'move') {
      const expected_finish =
        addWorkingDays(change.planned_start, item.planned_duration_days, offDays) ?? change.expected_finish
      patches.set(item.id, { planned_start: change.planned_start, expected_finish })
    } else {
      patches.set(item.id, {
        planned_start: change.planned_start,
        expected_finish: change.expected_finish,
        planned_duration_days: Math.max(1, countWorkingDays(change.planned_start, change.expected_finish, offDays)),
      })
    }
    return scheduleFromPredecessors(items ?? [], patches, offDays)
  }
  // Salvataggio in blocco, con le date nuove subito in cache: al rilascio le
  // barre restano dove le ha lasciate il trascinamento invece di tornare
  // indietro finche' non arriva la risposta. Con piu' spostamenti ravvicinati
  // i salvataggi vanno uno alla volta (scope), una rilettura gia' partita
  // viene annullata perche' riporterebbe le date vecchie, e si rilegge solo
  // dopo l'ultimo salvataggio.
  const ganttMutationKey = ['gantt-bars', project.id]
  const applyGanttChange = useMutation({
    mutationKey: ganttMutationKey,
    scope: { id: `gantt-bars-${project.id}` },
    mutationFn: (updates: BacklogPatch[]) => api.backlog.bulkUpdate(project.id, updates),
    onMutate: async (updates) => {
      await queryClient.cancelQueries({ queryKey: ['backlog', project.id] })
      const byId = new Map(updates.map((u) => [u.id, u]))
      queryClient.setQueryData<BacklogItem[]>(['backlog', project.id], (old) =>
        old?.map((i) => (byId.has(i.id) ? { ...i, ...byId.get(i.id) } : i)),
      )
    },
    onSettled: () => {
      if (queryClient.isMutating({ mutationKey: ganttMutationKey }) === 1) invalidate()
    },
  })
  // Voci segnate nello Scope della Dashboard (★ Mandatorio / Tentative), per
  // chiave Jira: il Gantt le mostra accanto alla chiave. Un PBI non citato
  // prende il segno del padre citato (come nella verifica scope/backlog).
  const scopeFlags = useMemo(() => scopeFlagsByKey(project.scope), [project.scope])
  const scopeFlagOf = (item: BacklogItem) =>
    scopeFlags.get(item.jira_key.toUpperCase()) ??
    (item.parent_key ? scopeFlags.get(item.parent_key.toUpperCase()) : undefined) ??
    null
  // Gruppi (argomenti) per i task di summary del Gantt: quello scelto a mano
  // nella colonna Gruppo, altrimenti quello dello Scope della Dashboard (la
  // voce padre che cita il PBI, o il suo padre Jira).
  const scopeGroups = useMemo(() => scopeGroupsByKey(project.scope), [project.scope])
  const scopeGroupOf = (item: BacklogItem) =>
    scopeGroups.get(item.jira_key.toUpperCase()) ??
    (item.parent_key ? scopeGroups.get(item.parent_key.toUpperCase()) : undefined) ??
    null
  const groupOf = (item: BacklogItem) =>
    item.summary_group
      ? { name: item.summary_group, manual: true }
      : scopeGroupOf(item)
        ? { name: scopeGroupOf(item)!, manual: false }
        : null
  const groupKey = (item: BacklogItem) => groupOf(item)?.name ?? null
  // Raggruppamento per argomento acceso/spento: vale per tabella e Gantt
  // (stessa scelta, stesso ordine), ricordato per browser.
  const [groupsOn, setGroupsOnState] = useState<boolean>(() => {
    try {
      return localStorage.getItem(GROUPS_STORAGE_KEY) !== 'false'
    } catch {
      return true
    }
  })
  const setGroupsOn = (value: boolean) => {
    setGroupsOnState(value)
    try {
      localStorage.setItem(GROUPS_STORAGE_KEY, JSON.stringify(value))
    } catch {
      // senza storage la scelta vale solo per questa visita
    }
  }
  const grouping = groupsOn && (items ?? []).some((i) => groupOf(i))
  const groupNames = [
    ...new Set([...scopeGroups.values(), ...(items ?? []).map((i) => i.summary_group).filter((g): g is string => !!g)]),
  ].sort((a, b) => a.localeCompare(b))
  // Milestone non collegata a una fase e chiusa: nel Gantt sta sulla data
  // effettiva (chiusura su Jira); prima su quella pianificata. Quelle
  // collegate hanno gia' la data giusta dal backend.
  const milestoneOnGantt = (item: BacklogItem): BacklogItem =>
    isMilestone(item) && !item.milestone_phase_id && item.status === 'Done' && item.actual_finish
      ? { ...item, planned_start: item.actual_finish, expected_finish: item.actual_finish }
      : item

  // Baseline: le date pianificate di adesso diventano quelle originali.
  const hasBaseline = (items ?? []).some((i) => i.baseline_start)
  const setBaseline = useMutation({
    mutationFn: () => api.backlog.setBaseline(project.id),
    onSuccess: invalidate,
  })
  const confirmBaseline = () => {
    const planned = (items ?? []).filter((i) => i.planned_start && i.expected_finish).length
    const message = hasBaseline
      ? `Rifare la baseline? Le date originali attuali verranno sostituite con le date aggiornate di adesso (${planned} item).`
      : `Fissare la baseline con le date aggiornate di adesso (${planned} item)? Da qui in poi, spostando le barre, le date originali restano ferme.`
    if (window.confirm(message)) setBaseline.mutate()
  }

  // Primo Start possibile per i predecessori (limite minimo nel Gantt e in tabella).
  const minStartOf = (item: BacklogItem) => earliestStart(item, itemsByKey, offDays)

  // Predecessori scritti a mano: chiavi Jira separate da virgola; basta
  // anche il solo numero ("1234") se identifica un unico item del backlog.
  // Vengono rifiutati item sconosciuti, l'item stesso e i cicli.
  const [predecessorError, setPredecessorError] = useState<string | null>(null)
  const savePredecessors = (item: BacklogItem, text: string): boolean => {
    const keys: string[] = []
    for (const token of parsePredecessors(text)) {
      const matches = itemsByKey.has(token)
        ? [itemsByKey.get(token)!]
        : /^\d+$/.test(token)
          ? (items ?? []).filter((i) => i.jira_key.toUpperCase().endsWith(`-${token}`))
          : []
      if (matches.length !== 1) {
        setPredecessorError(
          matches.length === 0
            ? `Predecessore "${token}" non trovato nel backlog di questo increment.`
            : `"${token}" corrisponde a più item (${matches.map((m) => m.jira_key).join(', ')}): scrivi la chiave completa.`,
        )
        return false
      }
      if (matches[0].id === item.id) {
        setPredecessorError(`${item.jira_key} non può essere predecessore di se stesso.`)
        return false
      }
      if (!keys.includes(matches[0].jira_key)) keys.push(matches[0].jira_key)
    }
    if (wouldCreateCycle(items ?? [], item.jira_key, keys)) {
      setPredecessorError(
        `Dipendenza circolare: ${item.jira_key} è già, direttamente o indirettamente, predecessore di uno degli item indicati.`,
      )
      return false
    }
    setPredecessorError(null)
    const predecessors = keys.join(', ') || null
    if (predecessors !== (item.predecessors || null)) saveSchedule.mutate(new Map([[item.id, { predecessors }]]))
    return true
  }

  // Collegamenti creati o tolti dal Gantt: stessa strada della colonna
  // Predecessori (controlli e ripianificazione dei successori).
  const addPredecessor = (predecessor: BacklogItem, successor: BacklogItem) =>
    savePredecessors(successor, [...parsePredecessors(successor.predecessors), predecessor.jira_key].join(', '))
  const removePredecessor = (predecessor: BacklogItem, successor: BacklogItem) =>
    savePredecessors(
      successor,
      parsePredecessors(successor.predecessors)
        .filter((key) => key !== predecessor.jira_key.toUpperCase())
        .join(', '),
    )
  const linkError = (predecessor: BacklogItem, successor: BacklogItem): string | null => {
    if (parsePredecessors(successor.predecessors).includes(predecessor.jira_key.toUpperCase())) {
      return `${predecessor.jira_key} è già predecessore di ${successor.jira_key}`
    }
    if (wouldCreateCycle(items ?? [], successor.jira_key, [predecessor.jira_key])) {
      return `Dipendenza circolare: ${successor.jira_key} viene già prima di ${predecessor.jira_key}`
    }
    return null
  }

  const num = (v: string) => (v === '' ? null : Number(v))

  // Progetti a cui si possono attribuire le ore di un item: quelli collegati
  // per intero e quelli di cui e' collegato un sotto-progetto (una volta
  // sola, anche con piu' sotto-progetti dello stesso progetto).
  const linkedProgetti = [
    ...project.progetti.map((p) => ({ id: p.id, code: p.code })),
    ...project.sub_projects.map((s) => ({ id: s.increment_id, code: s.increment_code })),
  ].filter((p, index, all) => all.findIndex((other) => other.id === p.id) === index)

  const columns: Column[] = [
    {
      key: 'jira_key',
      label: 'Jira Key',
      render: (item) => (
        <>
          {isMilestone(item) && (
            <span
              className={item.status === 'Done' ? 'milestone-mark milestone-mark--done' : 'milestone-mark'}
              title={
                item.milestone_phase_id
                  ? `Milestone, data della fase "${phases?.find((p) => p.id === item.milestone_phase_id)?.name ?? '?'}"`
                  : 'Milestone (label Milestone su Jira): collegala a una fase nelle Fasi increment della Dashboard'
              }
            >
              ◆
            </span>
          )}
          {project.jira_jql ? (
            <a href={`https://inpeco.atlassian.net/browse/${item.jira_key}`} target="_blank" rel="noreferrer">
              {item.jira_key}
            </a>
          ) : (
            item.jira_key
          )}
          {scopeFlagOf(item) === 'mandatory' && (
            <span className="gantt-scope-flag gantt-scope-mandatory" title="Mandatorio nello Scope (Dashboard)">
              ★
            </span>
          )}
          {scopeFlagOf(item) === 'tentative' && (
            <span className="gantt-scope-flag gantt-scope-tentative" title="Tentative nello Scope (Dashboard)">
              ?
            </span>
          )}
        </>
      ),
    },
    {
      key: 'summary',
      label: 'Summary',
      style: { whiteSpace: 'normal' },
      render: (item) => item.summary ?? <span className="muted">—</span>,
    },
    {
      key: 'parent',
      label: 'Parent',
      render: (item) =>
        item.parent_key ? (
          project.jira_jql ? (
            <a
              href={`https://inpeco.atlassian.net/browse/${item.parent_key}`}
              target="_blank"
              rel="noreferrer"
              title={item.parent_summary ?? undefined}
            >
              {item.parent_key}
            </a>
          ) : (
            <span title={item.parent_summary ?? undefined}>{item.parent_key}</span>
          )
        ) : (
          <span className="muted">—</span>
        ),
    },
    {
      key: 'summary_group',
      label: 'Gruppo',
      className: 'editable-cell',
      // Argomento del PBI, per i task di summary del Gantt: vuoto = quello
      // dello Scope della Dashboard (mostrato in grigio come suggerimento).
      render: (item) => (
        <input
          key={item.summary_group ?? ''}
          list="backlog-group-names"
          defaultValue={item.summary_group ?? ''}
          placeholder={scopeGroupOf(item) ?? ''}
          title={
            item.summary_group
              ? `Gruppo scelto a mano${scopeGroupOf(item) ? ` (nello Scope: ${scopeGroupOf(item)})` : ''}: svuota per tornare a quello dello Scope`
              : scopeGroupOf(item)
                ? `Gruppo dallo Scope della Dashboard: ${scopeGroupOf(item)}. Scrivi un altro nome per cambiarlo`
                : 'Nessun gruppo: scrivi un nome (nuovo o esistente) per raggrupparlo nel Gantt'
          }
          onBlur={(e) => {
            const value = e.target.value.trim() || null
            if (value !== item.summary_group) update.mutate({ id: item.id, data: { summary_group: value } })
          }}
        />
      ),
    },
    { key: 'issue_type', label: 'Tipo', render: (item) => item.issue_type ?? '—' },
    {
      key: 'in_scope',
      label: 'In Scope',
      render: (item) => (
        <input
          type="checkbox"
          checked={item.in_scope}
          onChange={(e) => update.mutate({ id: item.id, data: { in_scope: e.target.checked } })}
        />
      ),
    },
    {
      key: 'included_in_codefreeze',
      label: 'Incluso in codefreeze',
      render: (item) => (
        <input
          type="checkbox"
          checked={item.included_in_codefreeze}
          onChange={(e) => update.mutate({ id: item.id, data: { included_in_codefreeze: e.target.checked } })}
        />
      ),
    },
    {
      // Fuori dal code freeze ma visibile in tabella e nel Gantt, e fuori
      // dalla cascata (es. validazione col cliente, preparazione documenti).
      // Il backend toglie il codefreeze quando si segna.
      key: 'is_activity',
      label: 'Attività per Release',
      className: 'editable-cell',
      render: (item) => (
        <select
          value={item.is_activity ? (item.activity_phase ?? 'execution') : ''}
          title="Attività per Release, per la fase entro cui va fatta: fuori dal code freeze, ma resta visibile in tabella e nel Gantt (a strisce, col colore della fase) e fuori dalla pianificazione a cascata"
          onChange={(e) =>
            update.mutate({ id: item.id, data: { activity_phase: (e.target.value || null) as ActivityPhase | null } })
          }
        >
          <option value="">—</option>
          {activityPhasesFor(project.review_type).map((p) => (
            <option key={p.value} value={p.value}>
              {p.label}
            </option>
          ))}
        </select>
      ),
    },
    {
      // PBI del code freeze sviluppato entro il code freeze ma chiuso dopo
      // (es. durante i system test prima dell'Execution Review): conta come
      // completato per il code freeze e resta aperto fino alla fase scelta.
      // Togliere il segno dopo il code freeze (es. un bug dai system test) lo
      // registra come modifica al codice dopo il code freeze.
      key: 'closure_phase',
      label: 'Sviluppato, chiusura in',
      className: 'editable-cell',
      render: (item) => {
        const reopened = item.reopened_after_freeze_on && (
          <span
            style={{ fontSize: 10, color: 'var(--danger)' }}
            title="Segno di sviluppato tolto dopo il code freeze: modifica al codice dopo il code freeze (es. bug dai system test)"
          >
            ⚠ riaperto il {formatIsoDate(item.reopened_after_freeze_on)}
          </span>
        )
        if (!countsForCodefreeze(item)) return <span className="muted">—</span>
        if (item.status === 'Done')
          return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              {item.code_complete_on ? (
                <span className="muted">sviluppato il {formatIsoDate(item.code_complete_on)}</span>
              ) : (
                <span className="muted">—</span>
              )}
              {reopened}
            </div>
          )
        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <select
              value={item.closure_phase ?? ''}
              title="Sviluppato entro il code freeze ma chiuso dopo (es. durante i system test): conta come completato per il code freeze e resta aperto fino alla fase scelta"
              onChange={(e) => {
                const value = (e.target.value || null) as ActivityPhase | null
                if (
                  !value &&
                  item.code_complete_on &&
                  !confirm(
                    `Togliere il segno di sviluppato da ${item.jira_key}? Dopo il code freeze viene registrato come modifica al codice dopo il code freeze (es. bug dai system test).`,
                  )
                )
                  return
                update.mutate({ id: item.id, data: { closure_phase: value } })
              }}
            >
              <option value="">—</option>
              {activityPhasesFor(project.review_type).map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </select>
            {item.code_complete_on && (
              <DateInput
                value={item.code_complete_on}
                title="Giorno in cui lo sviluppo è finito"
                onChange={(value) => value && update.mutate({ id: item.id, data: { code_complete_on: value } })}
              />
            )}
            {reopened}
          </div>
        )
      },
    },
    { key: 'status', label: 'Stato', render: (item) => <StatusBadge status={item.status} jiraStatus={item.jira_status} /> },
    {
      key: 'refinement_date',
      label: 'Data refinement',
      className: 'editable-cell',
      render: (item) => (
        <DateOrNaInput
          value={item.refinement_date}
          onChange={(value) => update.mutate({ id: item.id, data: { refinement_date: value } })}
        />
      ),
    },
    {
      key: 'ta_date',
      label: 'Data TA',
      className: 'editable-cell',
      render: (item) => (
        <DateOrNaInput
          value={item.ta_date}
          onChange={(value) => update.mutate({ id: item.id, data: { ta_date: value } })}
        />
      ),
    },
    {
      key: 'planned_duration_days',
      label: 'Sizing (gg)',
      className: 'editable-cell',
      // Cambiando il sizing con uno Start pian. gia' presente, ricalcola
      // anche la Fine pian. (stessa formula usata sulla colonna Start pian.),
      // cosi' le due date restano coerenti con il nuovo sizing.
      render: (item) => (
        <input
          key={item.planned_duration_days ?? ''}
          type="number"
          defaultValue={item.planned_duration_days ?? ''}
          onBlur={(e) => {
            const planned_duration_days = num(e.target.value)
            const expected_finish = addWorkingDays(item.planned_start, planned_duration_days, offDays)
            saveSchedule.mutate(
              new Map([[item.id, expected_finish ? { planned_duration_days, expected_finish } : { planned_duration_days }]]),
            )
          }}
        />
      ),
    },
    {
      key: 'duration',
      label: 'Durata effettiva (gg)',
      className: 'text-right',
      // Da Start eff. a Fine eff.; se l'item e' iniziato ma non ancora chiuso,
      // durata provvisoria fino a oggi, in corsivo con ⏳ per distinguerla da
      // quella definitiva. In rosso in entrambi i casi se supera il Sizing (gg).
      render: (item) => {
        const final = workingDaysBetween(item.actual_start, item.actual_finish)
        const partial =
          final == null && !item.actual_finish ? workingDaysBetween(item.actual_start, toIsoLocal(new Date())) : null
        const days = final ?? partial
        if (days == null) return <span className="muted">—</span>
        const over = item.planned_duration_days != null && days > item.planned_duration_days
        const overText = over ? `, oltre il Sizing di ${item.planned_duration_days} gg` : ''
        if (final != null) {
          return over ? (
            <span
              title={`${final} gg lavorativi${overText}`}
              style={{ cursor: 'help', color: 'var(--danger)', fontWeight: 600 }}
            >
              {final}
            </span>
          ) : (
            final
          )
        }
        return (
          <span
            title={`In corso: ${partial} gg lavorativi da Start eff. a oggi${overText} (valore provvisorio)`}
            style={{
              fontStyle: 'italic',
              cursor: 'help',
              color: over ? 'var(--danger)' : 'var(--text-muted)',
              fontWeight: over ? 600 : undefined,
            }}
          >
            ⏳ {partial}
          </span>
        )
      },
    },
    // Dev (h) / Test (h) / Planned (h) tolte per ora dalla vista - i campi
    // restano sul modello dati, basta ri-aggiungere le colonne qui sotto per
    // rimetterle.
    {
      key: 'predecessors',
      label: 'Predecessori',
      className: 'editable-cell',
      // Item che devono finire prima che questo possa iniziare (legame
      // fine-inizio, come in Project/Wrike): lo Start pian. diventa il giorno
      // lavorativo dopo la loro Fine pian. Un valore non valido viene
      // rifiutato e il campo torna a quello salvato.
      render: (item) => {
        const unknown = parsePredecessors(item.predecessors).filter((k) => !itemsByKey.has(k))
        return (
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <input
              key={item.predecessors ?? ''}
              defaultValue={item.predecessors ?? ''}
              placeholder="es. 1234"
              title="Chiavi Jira degli item che devono finire prima di questo, separate da virgola (basta anche il solo numero)"
              onBlur={(e) => {
                if (!savePredecessors(item, e.target.value)) e.target.value = item.predecessors ?? ''
              }}
            />
            {unknown.length > 0 && (
              <span title={`Non più nel backlog, ignorati: ${unknown.join(', ')}`} style={{ cursor: 'help' }}>
                ⚠️
              </span>
            )}
          </div>
        )
      },
    },
    {
      key: 'planned_start',
      label: 'Start agg.',
      className: 'editable-cell',
      // La Fine pian. si ricalcola da Start pian. + Sizing (gg), in giorni
      // lavorativi (vedi addWorkingDays) - se il sizing non e' ancora
      // impostato, la Fine pian. resta invariata - e gli item sotto si
      // ripianificano in cascata (vedi reschedule). Solo se la data e'
      // davvero cambiata: uscire dal campo senza toccarlo non deve
      // riscrivere le date degli item successivi. key sul valore come per
      // Fine pian.: il campo va rimontato quando la cascata lo cambia.
      // Con predecessori che hanno una Fine pian. la data non puo' essere
      // prima del giorno lavorativo dopo la piu' tarda (scheduleFromPredecessors
      // la riporta li'), dopo si'.
      render: (item) => {
        const driving = resolvePredecessors(item, itemsByKey).filter((p) => p.expected_finish)
        const min = minStartOf(item)
        return (
          <DateInput
            value={item.planned_start}
            min={min ?? undefined}
            title={
              min
                ? `Non prima del ${formatIsoDate(min)}: il giorno lavorativo dopo la Fine agg. dei predecessori (${driving.map((p) => p.jira_key).join(', ')})`
                : undefined
            }
            onChange={(planned_start) => reschedule.mutate({ item, planned_start })}
          />
        )
      },
    },
    {
      key: 'expected_finish',
      label: 'Fine agg.',
      className: 'editable-cell',
      // key sul valore: campo non controllato, serve a rimontarlo quando il
      // valore cambia da fuori (calcolo automatico da Start pian./Sizing),
      // altrimenti l'input non rifletterebbe il nuovo valore in cache.
      render: (item) => (
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <DateInput
            value={item.expected_finish}
            onChange={(expected_finish) => saveSchedule.mutate(new Map([[item.id, { expected_finish }]]))}
          />
          {item.planned_start && !item.planned_duration_days && (
            <span
              title="Sizing (gg) mancante: la Fine agg. non può essere calcolata automaticamente (da Start agg. o dalla pianificazione a cascata) — inseriscila a mano o compila il Sizing."
              style={{ cursor: 'help' }}
            >
              ⚠️
            </span>
          )}
        </div>
      ),
    },
    {
      // Baseline: date fissate col pulsante "Fissa baseline", non modificabili
      // qui. Lo scostamento e' quello della Fine pian. in giorni lavorativi.
      key: 'baseline_start',
      label: 'Start orig.',
      render: (item) =>
        formatIsoDate(phaseBaselineOf(item) ?? item.baseline_start) ?? <span className="muted">—</span>,
    },
    {
      key: 'baseline_finish',
      label: 'Fine orig.',
      render: (item) => {
        const phaseDay = phaseBaselineOf(item)
        if (phaseDay) return <span title="Data originale della fase collegata">{formatIsoDate(phaseDay)}</span>
        return formatIsoDate(item.baseline_finish) ?? <span className="muted">—</span>
      },
    },
    {
      key: 'baseline_shift',
      label: 'Scost.',
      render: (item) => {
        const shift = workingDaysShift(phaseBaselineOf(item) ?? item.baseline_finish, item.expected_finish, offDays)
        if (shift === null) return <span className="muted">—</span>
        return (
          <span
            title="Fine agg. rispetto alla baseline, in giorni lavorativi"
            style={{ color: shift > 0 ? '#b91c1c' : shift < 0 ? '#15803d' : undefined, fontWeight: shift ? 600 : undefined }}
          >
            {shift > 0 ? `+${shift}` : shift} gg
          </span>
        )
      },
    },
    {
      key: 'actual_start',
      label: 'Start eff.',
      className: 'editable-cell',
      // Date effettive e Ore loggate: su queste Jira e' la fonte di verita',
      // la sync le sovrascrive anche se modificate a mano. key sul valore
      // (come Fine pian.): il campo non controllato va rimontato, altrimenti
      // dopo la sync continuerebbe a mostrare il valore digitato.
      render: (item) => (
        <DateInput
          value={item.actual_start}
          onChange={(actual_start) => update.mutate({ id: item.id, data: { actual_start } })}
        />
      ),
    },
    {
      key: 'actual_finish',
      label: 'Fine eff.',
      className: 'editable-cell',
      render: (item) => (
        <DateInput
          value={item.actual_finish}
          onChange={(actual_finish) => update.mutate({ id: item.id, data: { actual_finish } })}
        />
      ),
    },
    {
      key: 'logged_hours',
      label: 'Ore Jira',
      className: 'editable-cell',
      render: (item) => (
        <input
          key={item.logged_hours ?? ''}
          type="number"
          defaultValue={item.logged_hours ?? ''}
          onBlur={(e) => update.mutate({ id: item.id, data: { logged_hours: num(e.target.value) } })}
        />
      ),
    },
    {
      key: 'dev_effort_hours',
      label: 'Ore stimate',
      className: 'text-right',
      // Sincronizzato da Jira: "Developer Effort" + "System Test Effort":
      // non editabile qui, verrebbe comunque sovrascritto al prossimo sync.
      render: (item) => item.dev_effort_hours ?? <span className="muted">—</span>,
    },
    {
      key: 'progetto_id',
      label: 'Progetto',
      className: 'editable-cell',
      // Progetto su cui rendicontare le ore di questo item: solo tra quelli
      // collegati a questo increment, per intero (project.progetti) o
      // tramite un sotto-progetto, scelto a mano - mai toccato dal sync.
      render: (item) => (
        <select
          value={item.progetto_id ?? ''}
          onChange={(e) =>
            update.mutate({ id: item.id, data: { progetto_id: e.target.value ? Number(e.target.value) : null } })
          }
        >
          <option value="">—</option>
          {linkedProgetti.map((p) => (
            <option key={p.id} value={p.id}>
              {p.code}
            </option>
          ))}
        </select>
      ),
    },
    {
      key: 'notes',
      label: 'Note',
      className: 'editable-cell',
      render: (item) => (
        <input
          defaultValue={item.notes ?? ''}
          onBlur={(e) => update.mutate({ id: item.id, data: { notes: e.target.value || null } })}
        />
      ),
    },
    {
      key: 'scenarios',
      label: 'Scenarios',
      // Solo per le Story: link alla presentazione degli scenari, quella
      // collegata a mano o altrimenti il pptx trovato nella cartella
      // Scenarios dell'increment; se non c'e', i pulsanti per crearla dal
      // template o collegarne una gia' fatta.
      render: (item) => {
        if (item.issue_type !== 'Story') return null
        if (item.scenarios_link) {
          const isUrl = /^https?:\/\//i.test(item.scenarios_link)
          return (
            <span style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
              <a
                href={isUrl ? item.scenarios_link : '#'}
                target={isUrl ? '_blank' : undefined}
                rel="noreferrer"
                title={item.scenarios_link}
                style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                onClick={(e) => {
                  if (isUrl) return
                  e.preventDefault()
                  openScenarios.mutate(item.id)
                }}
              >
                {isUrl ? 'Link scenari' : item.scenarios_link.split(/[\\/]/).pop()}
              </a>
              <button
                className="btn"
                title="Scollega la presentazione (il file non viene cancellato)"
                onClick={() => update.mutate({ id: item.id, data: { scenarios_link: null } })}
              >
                ✕
              </button>
            </span>
          )
        }
        const filename = scenarios?.files[item.jira_key]
        if (filename) {
          return (
            <a
              href="#"
              title={`Apri ${filename}`}
              onClick={(e) => {
                e.preventDefault()
                openScenarios.mutate(item.id)
              }}
            >
              {filename}
            </a>
          )
        }
        return (
          <span style={{ display: 'flex', gap: 4 }}>
            <button
              className="btn"
              disabled={!!scenariosDisabledReason || createScenarios.isPending}
              title={scenariosDisabledReason ?? 'Crea la presentazione degli scenari dal template, nella cartella Scenarios'}
              onClick={() => createScenarios.mutate(item.id)}
            >
              {createScenarios.isPending && createScenarios.variables === item.id ? 'Creazione...' : 'Crea'}
            </button>
            <button
              className="btn"
              title="Collega una presentazione degli scenari gia' fatta (file o URL)"
              onClick={() => setScenarioLinkItem(item)}
            >
              Aggiungi
            </button>
          </span>
        )
      },
    },
    {
      key: 'impacts_on',
      label: 'Impacts on',
      // Sincronizzato da Jira (campo "Impacts On"): non editabile qui.
      render: (item) => item.impacts_on ?? <span className="muted">—</span>,
    },
    {
      key: 'assignee',
      label: 'Assignee',
      // Sincronizzato da Jira: non editabile qui.
      render: (item) => item.assignee ?? <span className="muted">—</span>,
    },
  ]
  const defaultColumnOrder = columns.map((c) => c.key)

  const [columnOrder, setColumnOrder] = useState<string[]>(() => {
    try {
      const stored = localStorage.getItem(COLUMN_ORDER_STORAGE_KEY)
      const legacy = stored ? null : localStorage.getItem(LEGACY_COLUMN_ORDER_STORAGE_KEY)
      if (stored || legacy) {
        const parsed = stored
          ? (JSON.parse(stored) as string[])
          : migrateLegacyColumnOrder(JSON.parse(legacy as string) as string[])
        const known = parsed.filter((k) => defaultColumnOrder.includes(k))
        // Una colonna aggiunta dopo il salvataggio va subito dopo quella che
        // la precede nell'ordine di default, non in fondo alla tabella.
        for (const key of defaultColumnOrder.filter((k) => !known.includes(k))) {
          const at = known.indexOf(defaultColumnOrder[defaultColumnOrder.indexOf(key) - 1])
          known.splice(at < 0 ? known.length : at + 1, 0, key)
        }
        return known
      }
    } catch {
      // localStorage non disponibile o dato corrotto: usa l'ordine di default
    }
    return defaultColumnOrder
  })

  useEffect(() => {
    try {
      localStorage.setItem(COLUMN_ORDER_STORAGE_KEY, JSON.stringify(columnOrder))
    } catch {
      // ignora: e' solo una comodita' per-browser, non deve bloccare l'uso
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [columnOrder])

  const allOrderedColumns = columnOrder.map((key) => columns.find((c) => c.key === key)).filter((c): c is Column => !!c)

  const [columnMenuOpen, setColumnMenuOpen] = useState(false)
  const [hiddenColumns, setHiddenColumns] = useState<Set<string>>(() => {
    try {
      const stored = localStorage.getItem(HIDDEN_COLUMNS_STORAGE_KEY)
      const hidden = new Set(
        stored
          ? (JSON.parse(stored) as string[]).filter(
              (k) => defaultColumnOrder.includes(k) && !ALWAYS_VISIBLE_COLUMN_KEYS.has(k),
            )
          : [],
      )
      if (localStorage.getItem(LEGACY_DEFAULT_HIDDEN_STORAGE_KEY)) {
        for (const key of BASELINE_COLUMN_KEYS) hidden.delete(key)
        localStorage.removeItem(LEGACY_DEFAULT_HIDDEN_STORAGE_KEY)
      }
      return hidden
    } catch {
      // localStorage non disponibile o dato corrotto: mostra tutte le colonne
    }
    return new Set()
  })

  useEffect(() => {
    try {
      localStorage.setItem(HIDDEN_COLUMNS_STORAGE_KEY, JSON.stringify([...hiddenColumns]))
    } catch {
      // ignora: e' solo una comodita' per-browser, non deve bloccare l'uso
    }
  }, [hiddenColumns])

  const toggleColumn = (key: string) => {
    setHiddenColumns((prev) => {
      const next = new Set(prev)
      if (!next.delete(key)) next.add(key)
      return next
    })
  }

  // Solo le colonne visibili: tutto cio' che segue (larghezze, colonne
  // congelate, intestazioni, celle) lavora su questo elenco.
  const orderedColumns = allOrderedColumns.filter((c) => !hiddenColumns.has(c.key))

  const [columnWidths, setColumnWidths] = useState<Record<string, number>>(() => {
    try {
      const stored = localStorage.getItem(COLUMN_WIDTHS_STORAGE_KEY)
      if (stored) return { ...DEFAULT_COLUMN_WIDTH, ...(JSON.parse(stored) as Record<string, number>) }
    } catch {
      // localStorage non disponibile o dato corrotto: usa i default
    }
    return DEFAULT_COLUMN_WIDTH
  })

  useEffect(() => {
    try {
      localStorage.setItem(COLUMN_WIDTHS_STORAGE_KEY, JSON.stringify(columnWidths))
    } catch {
      // ignora: e' solo una comodita' per-browser, non deve bloccare l'uso
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [columnWidths])

  // "left" di ogni colonna congelata = larghezza di selezione e maniglia +
  // somma delle colonne congelate che la precedono nell'ordine attuale (che puo'
  // cambiare per drag&drop delle intestazioni o resize).
  const stickyLeftByKey: Record<string, number> = {}
  let stickyCursor = ROW_NUMBER_COLUMN_WIDTH + SELECT_COLUMN_WIDTH + HANDLE_COLUMN_WIDTH
  for (const col of orderedColumns) {
    if (!STICKY_COLUMN_KEYS.has(col.key)) continue
    stickyLeftByKey[col.key] = stickyCursor
    stickyCursor += columnWidths[col.key] ?? DEFAULT_COLUMN_WIDTH[col.key] ?? 80
  }

  // Larghezza totale della tabella (colgroup), per dimensionare lo spacer
  // dentro la barra di scroll "specchio" sopra la tabella.
  const tableScrollWidth =
    ROW_NUMBER_COLUMN_WIDTH +
    SELECT_COLUMN_WIDTH +
    HANDLE_COLUMN_WIDTH +
    orderedColumns.reduce((sum, col) => sum + (columnWidths[col.key] ?? DEFAULT_COLUMN_WIDTH[col.key] ?? 80), 0) +
    DELETE_COLUMN_WIDTH

  const handleResizeStart = (e: ReactMouseEvent, key: string) => {
    e.preventDefault()
    e.stopPropagation()
    const startX = e.clientX
    const startWidth = columnWidths[key] ?? DEFAULT_COLUMN_WIDTH[key] ?? 80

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
    if (draggedCol === null || draggedCol === targetKey) {
      setDraggedCol(null)
      return
    }
    setColumnOrder((prev) => {
      const list = [...prev]
      const fromIndex = list.indexOf(draggedCol)
      const toIndex = list.indexOf(targetKey)
      if (fromIndex === -1 || toIndex === -1) return prev
      const [moved] = list.splice(fromIndex, 1)
      list.splice(toIndex, 0, moved)
      return list
    })
    setDraggedCol(null)
  }

  // Ultima sync Jira di QUESTO progetto (vedi latestSyncedAt).
  const lastSyncedAt = latestSyncedAt(items ?? [])

  // PBI che rientrano nell'ultima previsione di Forecasting: i primi N item
  // non-Done (In Progress/To Do), in scope e inclusi nel codefreeze,
  // nell'ordine attuale della tabella, dove N = "85% #PBI Completed by
  // Release Deadline Forecasting" dell'ultima simulazione che ha quel valore:
  // una simulazione appena creata e non ancora compilata non deve far
  // sparire evidenziazione e linea di taglio, vale la precedente.
  const latestSimulation =
    [...(simulations ?? [])].reverse().find((s) => s.pbi_completed_by_deadline_85pct != null) ?? null
  const forecastTarget = latestSimulation?.pbi_completed_by_deadline_85pct ?? null
  const forecastCandidates = (items ?? []).filter((i) => countsForCodefreeze(i) && i.status !== 'Done' && !isDeveloped(i))
  const forecastHighlightIds = new Set(
    forecastTarget != null ? forecastCandidates.slice(0, forecastTarget).map((i) => i.id) : [],
  )
  const forecastCutoffId =
    forecastTarget != null && forecastCandidates.length > 0
      ? forecastCandidates[Math.min(forecastTarget, forecastCandidates.length) - 1]?.id
      : undefined
  // L'etichetta mostra la deadline della simulazione che ha deciso la
  // posizione della linea (puo' essere uno scenario diverso dal code freeze
  // dell'increment): posizione ed etichetta restano coerenti, e se le due
  // date differiscono lo si dice.
  // Date di Code Freeze previste, linee verticali nel Gantt: Traditional
  // Forecasting dal backlog di adesso (come il box in alto) e Monte Carlo
  // all'85% dell'ultima simulazione che lo ha.
  const traditional = traditionalForecast(items ?? [])
  const latestMonteCarlo = [...(simulations ?? [])].reverse().find((s) => s.completion_date_85pct) ?? null
  const ganttForecastDates = [
    {
      name: 'Code Freeze (Traditional Forecasting)',
      date: traditional.date,
      color: '#2a78d6',
      title: traditional.item
        ? `Code Freeze previsto dal Traditional Forecasting: fine pianificata del PBI da fare che finisce per ultimo (${traditional.item.jira_key})`
        : undefined,
    },
    {
      name: 'Code Freeze (Monte Carlo 85%)',
      date: latestMonteCarlo?.completion_date_85pct ?? null,
      color: '#c26a00',
      title: latestMonteCarlo
        ? `Code Freeze previsto dal Monte Carlo (85%) nella simulazione del ${formatIsoDate(latestMonteCarlo.simulation_date) ?? '?'}`
        : undefined,
    },
  ]
  const forecastDeadline = latestSimulation?.code_freeze_deadline ?? project.code_freeze_date
  const forecastCutoffLabel =
    `Forecasting - Code Freeze ${formatIsoDate(forecastDeadline) ?? '(data non impostata)'}` +
    (latestSimulation && forecastDeadline !== project.code_freeze_date
      ? ` (deadline della simulazione del ${formatIsoDate(latestSimulation.simulation_date) ?? '?'}; code freeze dell'increment: ${formatIsoDate(project.code_freeze_date) ?? 'non impostato'})`
      : '')

  const availableTypes = Array.from(
    new Set((items ?? []).map((i) => i.issue_type).filter((t): t is string => !!t)),
  ).sort()
  const typeCounts = (items ?? []).reduce<Record<string, number>>((acc, i) => {
    if (i.issue_type) acc[i.issue_type] = (acc[i.issue_type] ?? 0) + 1
    return acc
  }, {})
  const toggleType = (type: string) => {
    setHiddenTypes((prev) => {
      const next = new Set(prev)
      if (next.has(type)) next.delete(type)
      else next.add(type)
      return next
    })
  }

  const cveCount = (items ?? []).filter(isCveBug).length
  const complaintKeys = new Set((complaints ?? []).map((c) => c.jira_key))
  const complaintCount = (items ?? []).filter((i) => isComplaintBug(i, complaintKeys)).length

  const impactCounts = (items ?? []).reduce<Record<string, number>>((acc, i) => {
    for (const impact of impactsOf(i)) acc[impact] = (acc[impact] ?? 0) + 1
    return acc
  }, {})
  const availableImpacts = Object.keys(impactCounts).sort()
  const toggleImpact = (impact: string) => {
    setImpactFilter((prev) => {
      const next = new Set(prev)
      if (next.has(impact)) next.delete(impact)
      else next.add(impact)
      return next
    })
  }
  const matchesImpactFilter = (item: BacklogItem) => {
    if (impactFilter.size === 0) return true
    const impacts = impactsOf(item)
    const selected = Array.from(impactFilter)
    return impactMatch === 'all' ? selected.every((v) => impacts.includes(v)) : selected.some((v) => impacts.includes(v))
  }

  const searchTerms = search
    .split(',')
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean)
  const matchesSearch = (item: BacklogItem) =>
    searchTerms.length === 0 ||
    searchTerms.some((term) =>
      [item.jira_key, item.summary, item.parent_key, item.parent_summary].some((v) => v?.toLowerCase().includes(term)),
    )

  // I filtri (esclusa la ricerca) che nascondono un item, per dire perche'.
  const hiddenBy = (i: BacklogItem): string[] => {
    const reasons: string[] = []
    if (onlyInScope && !i.in_scope) reasons.push('fuori scope')
    if (!isMilestone(i)) {
      const shown =
        (showCodefreeze && i.included_in_codefreeze) ||
        (showActivities && i.is_activity) ||
        (showOutsideCodefreeze && !i.included_in_codefreeze && !i.is_activity)
      if (!shown)
        reasons.push(
          i.is_activity ? 'attività per Release' : i.included_in_codefreeze ? 'in code freeze' : 'fuori dal code freeze',
        )
    }
    if (hideDone && i.status === 'Done') reasons.push('Done')
    if (hideCve && isCveBug(i)) reasons.push('bug CVE')
    if (onlyComplaints && !isComplaintBug(i, complaintKeys)) reasons.push('non è un complaint')
    if (i.issue_type && hiddenTypes.has(i.issue_type)) reasons.push(`tipo ${i.issue_type} nascosto`)
    if (!matchesImpactFilter(i)) reasons.push('filtro Impacts on')
    return reasons
  }
  // Filtri diversi dal default: mostrati sul pulsante "Filtri", cosi' anche
  // a pannello chiuso si vede se qualcosa sta nascondendo righe.
  const changedFilters = [
    !onlyInScope,
    !showCodefreeze,
    !showActivities,
    showOutsideCodefreeze,
    !hideDone,
    !hideCve,
    onlyComplaints,
    sortByStatus,
    hiddenTypes.size > 0,
    impactFilter.size > 0,
    view === 'gantt' && ganttOnlyForecast && forecastTarget != null,
  ].filter(Boolean).length
  const searching = searchTerms.length > 0
  const hiddenMatches = searching
    ? (items ?? []).filter(matchesSearch).flatMap((i) => {
        const reasons = hiddenBy(i)
        return reasons.length > 0 ? [{ item: i, reasons }] : []
      })
    : []
  const hiddenMatchIds = new Set(hiddenMatches.map((m) => m.item.id))
  // Se la ricerca trova solo item nascosti dai filtri (es. una chiave Jira di
  // un item Done) li mostra subito: altrimenti a richiesta.
  const onlyHiddenMatches =
    hiddenMatches.length > 0 && (items ?? []).filter(matchesSearch).length === hiddenMatches.length
  const showHidden = showHiddenMatches || onlyHiddenMatches
  // Item non piu' nella JQL: non sono nel backlog, ma la ricerca li segnala.
  const archivedMatches = searching ? (archivedItems ?? []).filter(matchesSearch) : []

  const visibleItems = (items ?? []).filter(
    (i) => matchesSearch(i) && (!hiddenMatchIds.has(i.id) ? hiddenBy(i).length === 0 : showHidden),
  )

  // Ordinamento per stato su richiesta esplicita: sort stabile, a parita' di
  // stato l'ordine di priorita' esistente resta invariato.
  // Con i gruppi accesi i PBI di ogni gruppo stanno insieme, nello stesso
  // ordine del Gantt (vedi lib/backlogGroups).
  const sortedItems = sortByStatus
    ? [...visibleItems].sort((a, b) => (STATUS_SORT_RANK[a.status] ?? 99) - (STATUS_SORT_RANK[b.status] ?? 99))
    : visibleItems
  const displayItems = grouping ? groupedOrder(sortedItems, groupKey) : sortedItems
  // Riga di intestazione del gruppo in tabella, prima del suo primo PBI.
  const groupHeadById = new Map<number, { name: string; manual: boolean; count: number; done: number }>()
  if (grouping) {
    const firstIdByName = new Map<string, number>()
    for (const item of displayItems) {
      const g = groupOf(item)
      if (!g) continue
      if (!firstIdByName.has(g.name)) firstIdByName.set(g.name, item.id)
      const firstId = firstIdByName.get(g.name)!
      const head = groupHeadById.get(firstId) ?? { name: g.name, manual: false, count: 0, done: 0 }
      head.manual ||= g.manual
      head.count += 1
      if (item.status === 'Done') head.done += 1
      groupHeadById.set(firstId, head)
    }
  }

  // Sposta un item al posto di un altro: lo usano la tabella e il Gantt, che
  // mostrano lo stesso elenco nello stesso ordine (priority_order).
  const moveItem = (itemId: number, targetId: number) => {
    // Coi gruppi l'ordine a schermo non segue da solo la priorita': si
    // riscrive la priorita' di tutto il backlog nell'ordine raggruppato con
    // la riga spostata, cosi' tabella, Gantt e Forecasting restano allineati.
    if (grouping && !sortByStatus) {
      const full = groupedOrder(items ?? [], groupKey)
      const fromIndex = full.findIndex((i) => i.id === itemId)
      const toIndex = full.findIndex((i) => i.id === targetId)
      if (fromIndex === -1 || toIndex === -1) return
      const [moved] = full.splice(fromIndex, 1)
      full.splice(toIndex, 0, moved)
      bulkUpdate.mutate(reorderUpdates(full))
      return
    }
    // displayItems (non visibleItems): con "Ordina per stato" attivo si
    // trascina comunque sull'elenco visibile a schermo, cosi' su/giu'
    // funziona anche li' - il nuovo priority_order si calcola tra i vicini
    // di QUELLA posizione, qualunque sia l'ordinamento in vista in quel
    // momento.
    const list = [...displayItems]
    const fromIndex = list.findIndex((i) => i.id === itemId)
    const toIndex = list.findIndex((i) => i.id === targetId)
    if (fromIndex === -1 || toIndex === -1) return

    const [moved] = list.splice(fromIndex, 1)
    list.splice(toIndex, 0, moved)
    const newIndex = list.indexOf(moved)
    const prev = list[newIndex - 1]
    const next = list[newIndex + 1]

    let newOrder: number
    if (prev && next) newOrder = (prev.priority_order + next.priority_order) / 2
    else if (prev) newOrder = prev.priority_order + 1
    else if (next) newOrder = next.priority_order - 1
    else newOrder = 1

    update.mutate({ id: moved.id, data: { priority_order: newOrder } })
  }
  const handleDrop = (targetId: number) => {
    if (draggedId !== null && draggedId !== targetId) moveItem(draggedId, targetId)
    setDraggedId(null)
  }

  // Selezione per le azioni in blocco: contano solo gli item selezionati E
  // visibili con i filtri attivi, nell'ordine di priorita' del backlog (non
  // in quello di un eventuale "Ordina per stato").
  const visibleIds = new Set(displayItems.map((i) => i.id))
  const selectedItems = (items ?? []).filter((i) => selectedIds.has(i.id) && visibleIds.has(i.id))
  const allVisibleSelected = displayItems.length > 0 && selectedItems.length === displayItems.length

  const toggleSelected = (id: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (!next.delete(id)) next.add(id)
      return next
    })
  }

  // priority_order da salvare perche' il backlog risulti nell'ordine dato
  // (tutti gli item, non solo quelli visibili): si riusano i valori gia'
  // presenti, cosi' cambia solo chi si sposta davvero. Con valori duplicati
  // l'ordine attuale non e' univoco, quindi si rinumera tutto da 1.
  const reorderUpdates = (ordered: BacklogItem[]) => {
    const slots = (items ?? []).map((i) => i.priority_order)
    const unique = slots.every((v, i) => i === 0 || v > slots[i - 1])
    return ordered
      .map((item, i) => ({ item, priority_order: unique ? slots[i] : i + 1 }))
      .filter(({ item, priority_order }) => item.priority_order !== priority_order)
      .map(({ item, priority_order }) => ({ id: item.id, priority_order }))
  }

  // Gruppo del Gantt trascinato su un altro: i suoi PBI (tutti, anche quelli
  // nascosti dai filtri) si spostano in blocco subito dopo l'ultimo PBI del
  // gruppo di destinazione se scende, subito prima del primo se sale. Gli
  // altri item restano nel loro ordine.
  const moveGroup = (movedIds: number[], targetIds: number[]) => {
    const all = items ?? []
    // Dal Gantt arrivano i PBI visibili: si estende a tutti quelli del gruppo.
    const sameGroup = (ids: number[]) => {
      const name = groupOf(all.find((i) => i.id === ids[0])!)?.name
      return new Set(name ? all.filter((i) => groupOf(i)?.name === name).map((i) => i.id) : ids)
    }
    const moved = sameGroup(movedIds)
    const target = sameGroup(targetIds)
    // Si parte dall'ordine raggruppato: i gruppi sono blocchi contigui.
    const ordered = groupedOrder(all, groupKey)
    const firstMoved = ordered.findIndex((i) => moved.has(i.id))
    const firstTarget = ordered.findIndex((i) => target.has(i.id))
    if (firstMoved < 0 || firstTarget < 0) return
    const rest = ordered.filter((i) => !moved.has(i.id))
    const block = ordered.filter((i) => moved.has(i.id))
    const at =
      firstMoved < firstTarget
        ? rest.reduce((last, i, index) => (target.has(i.id) ? index : last), -1) + 1
        : rest.findIndex((i) => target.has(i.id))
    bulkUpdate.mutate(reorderUpdates([...rest.slice(0, at), ...block, ...rest.slice(at)]))
  }

  const runBulk = (updates: BacklogPatch[]) => {
    setBulkMenuOpen(false)
    bulkUpdate.mutate(updates)
  }

  const moveSelectedToTop = () => {
    const moved = new Set(selectedItems.map((i) => i.id))
    runBulk(reorderUpdates([...selectedItems, ...(items ?? []).filter((i) => !moved.has(i.id))]))
  }

  // Nella finestra di forecast entrano solo item in scope, inclusi nel
  // codefreeze e non Done (vedi forecastCandidates): gli altri selezionati
  // restano dove sono. La finestra ha forecastTarget posti: i selezionati
  // occupano gli ultimi, subito sopra la linea di taglio, e gli item che li
  // occupavano scendono sotto. Gli item che non sono candidati non cambiano
  // posizione.
  const forecastCandidateIds = new Set(forecastCandidates.map((i) => i.id))
  const forecastMovable = selectedItems.filter((i) => forecastCandidateIds.has(i.id))
  const moveSelectedIntoForecast = () => {
    if (!forecastTarget) return
    const moved = new Set(forecastMovable.map((i) => i.id))
    const rest = forecastCandidates.filter((i) => !moved.has(i.id))
    const keep = Math.max(0, forecastTarget - forecastMovable.length)
    const candidates = [...rest.slice(0, keep), ...forecastMovable, ...rest.slice(keep)]
    let next = 0
    runBulk(reorderUpdates((items ?? []).map((i) => (forecastCandidateIds.has(i.id) ? candidates[next++] : i))))
  }

  // Stesso Sizing (gg) per tutti i selezionati; come sulla singola cella, chi
  // ha gia' uno Start pian. si vede ricalcolare anche la Fine pian.
  const bulkSizingValue = Number(bulkSizing)
  const applyBulkSizing = () => {
    runBulk(
      scheduleFromPredecessors(
        items ?? [],
        new Map(
          selectedItems.map((item) => {
            const expected_finish = addWorkingDays(item.planned_start, bulkSizingValue, offDays)
            return [
              item.id,
              expected_finish
                ? { planned_duration_days: bulkSizingValue, expected_finish }
                : { planned_duration_days: bulkSizingValue },
            ]
          }),
        ),
        offDays,
      ),
    )
    setBulkSizing('')
  }

  return (
    <div className="card">
      <div className="page-header" style={{ marginBottom: 12 }}>
        <div>
          <h3 style={{ margin: 0 }}>Backlog</h3>
          <span className="sub">
            {project.jira_jql ? (
              <span className="muted">JQL: {project.jira_jql}</span>
            ) : (
              <span className="muted">Nessuna JQL configurata — modificala nella scheda increment per abilitare la sync.</span>
            )}
            {' · '}
            <span className="muted">
              Ultima sync: {lastSyncedAt ? formatDateTime(lastSyncedAt) : 'mai sincronizzato'}
            </span>
            {(archivedItems?.length ?? 0) > 0 && (
              <>
                {' · '}
                <button
                  className="link-btn"
                  title="Item non più nella JQL: i loro dati sono conservati"
                  onClick={() => setArchivedOpen(true)}
                >
                  {archivedItems?.length} archiviati
                </button>
              </>
            )}
          </span>
        </div>
        {/* Su schermi stretti (portatile) i pulsanti vanno a capo invece di
            comprimersi: il selettore Tabella/Gantt ha overflow hidden e
            tagliava il pulsante Gantt. */}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end', minWidth: 0 }}>
          <div style={{ display: 'flex', flexShrink: 0, border: '1px solid var(--border)', borderRadius: 'var(--radius)', overflow: 'hidden' }}>
            <button
              className="btn"
              style={{ border: 'none', borderRadius: 0, ...(view === 'table' ? { background: 'var(--primary)', color: 'white' } : undefined) }}
              onClick={() => setView('table')}
            >
              📋 Tabella
            </button>
            <button
              className="btn"
              style={{ border: 'none', borderRadius: 0, ...(view === 'gantt' ? { background: 'var(--primary)', color: 'white' } : undefined) }}
              onClick={() => setView('gantt')}
            >
              📊 Gantt
            </button>
          </div>
          <button
            className="btn"
            title="Ricalcola Start agg./Fine agg. di tutti gli item successivi al primo, in cascata dal suo Sizing (gg)"
            onClick={() => cascadeSchedule.mutate()}
            disabled={cascadeSchedule.isPending}
          >
            {cascadeSchedule.isPending ? 'Calcolo...' : '📐 Pianificazione a cascata'}
          </button>
          <button
            className="btn"
            title={
              hasBaseline
                ? 'Rifà la baseline: le date aggiornate di adesso diventano quelle originali (sostituisce la baseline attuale)'
                : 'Fotografa le date aggiornate di adesso come date originali, per confrontarle poi con quelle aggiornate'
            }
            onClick={confirmBaseline}
            disabled={setBaseline.isPending}
          >
            {setBaseline.isPending ? 'Salvataggio…' : hasBaseline ? '📌 Rifai baseline' : '📌 Fissa baseline'}
          </button>
          <button
            className="btn"
            title="Ferie, malattia, chiusure: giorni che la pianificazione salta come i weekend"
            onClick={() => setNonWorkingOpen(true)}
          >
            🏖️ Giorni non lavorativi{nonWorkingDays && nonWorkingDays.length > 0 && ` (${nonWorkingDays.length})`}
          </button>
          <button className="btn btn-primary" onClick={() => sync.mutate()} disabled={!project.jira_jql || sync.isPending}>
            {sync.isPending ? 'Sincronizzazione...' : '⟳ Sincronizza da Jira'}
          </button>
        </div>
      </div>

      {cascadeSchedule.isError && <div className="error-banner">{(cascadeSchedule.error as Error).message}</div>}
      {setBaseline.isError && <div className="error-banner">{(setBaseline.error as Error).message}</div>}
      {setBaseline.isSuccess && (
        <div className="error-banner" style={{ background: '#e9f7ee', color: '#1a9c5c', borderColor: '#b8e3c8' }}>
          Baseline fissata per {setBaseline.data.baselined} item
          {setBaseline.data.without_dates > 0 &&
            ` (${setBaseline.data.without_dates} in scope e non Done senza date: prenderanno la baseline la prima volta che li pianifichi)`}
          . In tabella sono le colonne Start orig., Fine orig. e Scost.; nel Gantt la vedi con "Mostra baseline".
        </div>
      )}
      {reschedule.isError && (
        <div className="error-banner">Ripianificazione non riuscita: {(reschedule.error as Error).message}</div>
      )}
      {saveSchedule.isError && (
        <div className="error-banner">Salvataggio non riuscito: {(saveSchedule.error as Error).message}</div>
      )}
      {predecessorError && <div className="error-banner">{predecessorError}</div>}

      <BacklogStatChips items={items} />

      {forecastTarget != null && (
        <p className="muted" style={{ fontSize: 12, marginTop: -8, marginBottom: 12 }}>
          Righe evidenziate in verde: i primi {forecastTarget} PBI non ancora Done che, secondo l'ultima simulazione
          di Forecasting ({formatIsoDate(latestSimulation?.simulation_date) ?? '—'}), dovrebbero rientrare entro il
          Code Freeze — la linea
          segna il taglio.
        </p>
      )}

      {archivedOpen && (
        <ArchivedItemsModal
          projectId={project.id}
          items={archivedItems ?? []}
          onClose={() => setArchivedOpen(false)}
        />
      )}
      {scenarioLinkItem && (
        <ScenarioLinkModal
          projectId={project.id}
          jiraKey={scenarioLinkItem.jira_key}
          onSave={(link) => {
            update.mutate({ id: scenarioLinkItem.id, data: { scenarios_link: link } })
            setScenarioLinkItem(null)
          }}
          onClose={() => setScenarioLinkItem(null)}
        />
      )}

      {nonWorkingOpen && (
        <NonWorkingDaysModal
          days={nonWorkingDays ?? []}
          onAdd={addNonWorkingDay}
          onRemove={removeNonWorkingDay}
          onClose={() => setNonWorkingOpen(false)}
        />
      )}

      {sync.isPending && (
        <SyncProgressModal
          queryKey={['backlog-sync-progress', project.id]}
          fetchProgress={() => api.backlog.syncProgress(project.id)}
        />
      )}
      {sync.isError && <div className="error-banner">{(sync.error as Error).message}</div>}
      {sync.isSuccess && (
        <div className="error-banner" style={{ background: '#e9f7ee', color: '#1a9c5c', borderColor: '#b8e3c8' }}>
          Sync completata: {sync.data.created} nuove issue, {sync.data.updated} aggiornate
          {sync.data.restored > 0 && ` (${sync.data.restored} ripristinate dall'archivio)`}
          {sync.data.removed > 0 && `, ${sync.data.removed} archiviate (non più nella JQL, dati conservati)`} (totale
          trovate:{' '}
          {sync.data.total_matched}).
        </div>
      )}
      {sync.isSuccess && <CodeFreezeCheck projectId={project.id} items={items} />}
      {sync.isSuccess && syncChangesOpen && (
        <SyncChangesModal result={sync.data} onClose={() => setSyncChangesOpen(false)} />
      )}

      <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 16, marginBottom: 10, fontSize: 13 }}>
        <span className="backlog-search">
          <input
            type="search"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value)
              setShowHiddenMatches(false)
            }}
            placeholder="🔍 Cerca id Jira o testo (es. 5761, 4059)"
            title="Cerca nella chiave Jira, nel summary e nel Parent; più termini separati da virgola. Vale insieme agli altri filtri."
          />
          {searching && (
            <span className="muted">
              {visibleItems.length === 1 ? '1 trovato' : `${visibleItems.length} trovati`}
            </span>
          )}
        </span>

        <button
          className="btn"
          aria-expanded={filtersOpen}
          title={filtersOpen ? 'Nascondi i filtri' : 'Mostra i filtri'}
          onClick={() => setFiltersOpen((open) => !open)}
          style={changedFilters > 0 && !filtersOpen ? { borderColor: 'var(--primary)', color: 'var(--primary)' } : undefined}
        >
          Filtri
          {changedFilters > 0 && ` (${changedFilters === 1 ? '1 modificato' : `${changedFilters} modificati`})`}{' '}
          {filtersOpen ? '▴' : '▾'}
        </button>

        {filtersOpen && (
        <>
        <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <input type="checkbox" checked={onlyInScope} onChange={(e) => setOnlyInScope(e.target.checked)} />
          Mostra solo item "In Scope"
        </label>

        <label
          style={{ display: 'flex', alignItems: 'center', gap: 6 }}
          title={'Item con "Incluso in codefreeze" (anche se attività per Release)'}
        >
          <input type="checkbox" checked={showCodefreeze} onChange={(e) => setShowCodefreeze(e.target.checked)} />
          Mostra item "Incluso in codefreeze"
        </label>

        <label
          style={{ display: 'flex', alignItems: 'center', gap: 6 }}
          title={'Attività per Release (anche se "Incluso in codefreeze")'}
        >
          <input type="checkbox" checked={showActivities} onChange={(e) => setShowActivities(e.target.checked)} />
          Mostra attività per Release
        </label>

        <label
          style={{ display: 'flex', alignItems: 'center', gap: 6 }}
          title={'Item né "Incluso in codefreeze" né attività per Release (es. story senza sviluppi)'}
        >
          <input
            type="checkbox"
            checked={showOutsideCodefreeze}
            onChange={(e) => setShowOutsideCodefreeze(e.target.checked)}
          />
          Mostra altri item fuori dal code freeze
        </label>

        <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <input type="checkbox" checked={hideDone} onChange={(e) => setHideDone(e.target.checked)} />
          Nascondi item "Done"
        </label>

        <label
          style={{ display: 'flex', alignItems: 'center', gap: 6 }}
          title="Bug con CVE nel summary: in scope, ma di norma non impattano il code freeze"
        >
          <input type="checkbox" checked={hideCve} onChange={(e) => setHideCve(e.target.checked)} />
          Nascondi bug CVE ({cveCount})
        </label>

        <label
          style={{ display: 'flex', alignItems: 'center', gap: 6 }}
          title="Bug presenti nell'area Complaints o col numero del case in testa al summary"
        >
          <input type="checkbox" checked={onlyComplaints} onChange={(e) => setOnlyComplaints(e.target.checked)} />
          Mostra solo Complaints ({complaintCount})
        </label>

        <label
          style={{ display: 'flex', alignItems: 'center', gap: 6 }}
          title="Puoi ancora trascinare le righe per spostarle su e giu' in questo elenco"
        >
          <input type="checkbox" checked={sortByStatus} onChange={(e) => setSortByStatus(e.target.checked)} />
          Ordina per stato (Done, In Progress, To Do)
        </label>

        <label
          style={{ display: 'flex', alignItems: 'center', gap: 6 }}
          title="PBI raggruppati per argomento (colonna Gruppo, altrimenti lo Scope della Dashboard), come nel Gantt: stesso ordine nelle due viste. I PBI senza gruppo restano al loro posto"
        >
          <input type="checkbox" checked={groupsOn} onChange={(e) => setGroupsOn(e.target.checked)} />
          Raggruppa per gruppo (come nel Gantt)
        </label>

        {availableTypes.length > 0 && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <span className="muted">Tipo:</span>
            {availableTypes.map((type) => (
              <label key={type} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <input type="checkbox" checked={!hiddenTypes.has(type)} onChange={() => toggleType(type)} />
                {type} ({typeCounts[type]})
              </label>
            ))}
          </div>
        )}

        {availableImpacts.length > 0 && (
          <div
            style={{ display: 'flex', alignItems: 'center', gap: 12 }}
            title="Mostra solo gli item con questi valori nel campo Jira Impacts On; nessuno selezionato = tutti gli item"
          >
            <span className="muted">Impacts on:</span>
            {availableImpacts.map((impact) => (
              <label key={impact} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <input type="checkbox" checked={impactFilter.has(impact)} onChange={() => toggleImpact(impact)} />
                {impact} ({impactCounts[impact]})
              </label>
            ))}
            {impactFilter.size > 1 && (
              <select value={impactMatch} onChange={(e) => setImpactMatch(e.target.value as 'any' | 'all')}>
                <option value="any">almeno uno</option>
                <option value="all">tutti insieme</option>
              </select>
            )}
            {impactFilter.size > 0 && (
              <button className="btn" onClick={() => setImpactFilter(new Set())}>
                Azzera
              </button>
            )}
          </div>
        )}

        {view === 'gantt' && (
          <label
            style={{ display: 'flex', alignItems: 'center', gap: 6 }}
            title={
              forecastTarget != null
                ? `I primi ${forecastTarget} PBI non ancora Done, in scope e inclusi nel codefreeze: gli stessi evidenziati in verde in tabella`
                : 'Nessuna finestra di forecast: serve una simulazione di Forecasting. Il Gantt mostra tutti gli item.'
            }
          >
            <input
              type="checkbox"
              checked={ganttOnlyForecast && forecastTarget != null}
              disabled={forecastTarget == null}
              onChange={(e) => setGanttOnlyForecast(e.target.checked)}
            />
            Mostra solo item nella finestra di forecast
          </label>
        )}
        </>
        )}

        {view === 'table' && (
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
                        disabled={ALWAYS_VISIBLE_COLUMN_KEYS.has(col.key)}
                        onChange={() => toggleColumn(col.key)}
                      />
                      {col.label}
                    </label>
                  ))}
                  <button className="link-btn" disabled={hiddenColumns.size === 0} onClick={() => setHiddenColumns(new Set())}>
                    Mostra tutte
                  </button>
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {hiddenMatches.length > 0 && (
        <div className="search-hidden">
          <span>
            {showHidden
              ? hiddenMatches.length === 1
                ? 'Mostro 1 risultato che i filtri nasconderebbero: '
                : `Mostro ${hiddenMatches.length} risultati che i filtri nasconderebbero: `
              : hiddenMatches.length === 1
                ? '1 risultato è nascosto dai filtri: '
                : `${hiddenMatches.length} risultati sono nascosti dai filtri: `}
            {hiddenMatches.slice(0, 8).map((m, index) => (
              <span key={m.item.id}>
                {index > 0 && ', '}
                <strong>{m.item.jira_key}</strong> ({m.reasons.join(', ')})
              </span>
            ))}
            {hiddenMatches.length > 8 && ` e altri ${hiddenMatches.length - 8}`}.
          </span>
          {!onlyHiddenMatches && (
            <button type="button" className="btn" onClick={() => setShowHiddenMatches((v) => !v)}>
              {showHiddenMatches ? 'Nascondili' : 'Mostrali comunque'}
            </button>
          )}
        </div>
      )}
      {archivedMatches.length > 0 && (
        <div className="search-hidden">
          <span>
            {archivedMatches.length === 1 ? '1 risultato è tra gli archiviati' : `${archivedMatches.length} risultati sono tra gli archiviati`}{' '}
            (non più nella JQL):{' '}
            {archivedMatches.slice(0, 8).map((i, index) => (
              <span key={i.id}>
                {index > 0 && ', '}
                <strong>{i.jira_key}</strong>
              </span>
            ))}
            {archivedMatches.length > 8 && ` e altri ${archivedMatches.length - 8}`}.
          </span>
          <button type="button" className="btn" onClick={() => setArchivedOpen(true)}>
            Apri archiviati
          </button>
        </div>
      )}

      {/* Nomi proposti nella colonna Gruppo: quelli dello Scope e quelli gia' scritti a mano. */}
      <datalist id="backlog-group-names">
        {groupNames.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>

      {view === 'gantt' && (
        <BacklogGanttChart
          items={
            (ganttOnlyForecast && forecastTarget != null
              ? displayItems.filter((i) => forecastHighlightIds.has(i.id))
              : displayItems
            ).map(milestoneOnGantt)
          }
          jiraBrowseUrl={project.jira_jql ? 'https://inpeco.atlassian.net/browse/' : null}
          forecastCutoffId={forecastCutoffId}
          forecastCutoffLabel={forecastCutoffLabel}
          codeFreezeDate={project.code_freeze_date}
          phases={ganttPhases}
          forecastDates={ganttForecastDates}
          nonWorkingDays={nonWorkingDays}
          exportName={`Gantt_${project.code}`}
          planBarChange={planGanttChange}
          onBarChange={(updates) => applyGanttChange.mutate(updates)}
          minStart={minStartOf}
          onAddPredecessor={addPredecessor}
          onRemovePredecessor={removePredecessor}
          linkError={linkError}
          milestonePhase={(item) =>
            item.milestone_phase_id ? (phases?.find((p) => p.id === item.milestone_phase_id)?.name ?? null) : null
          }
          milestoneBaseline={phaseBaselineOf}
          onRowMove={moveItem}
          scopeFlag={scopeFlagOf}
          groupOf={groupOf}
          onGroupMove={moveGroup}
          groupsOn={groupsOn}
          onGroupsOnChange={setGroupsOn}
        />
      )}
      {view === 'gantt' && applyGanttChange.isError && (
        <div className="error-banner">
          Modifica del Gantt non salvata, le date sono tornate come prima: {(applyGanttChange.error as Error).message}
        </div>
      )}

      {view === 'table' && (
      <>
      {createScenarios.isError && (
        <div className="error-banner">Creazione scenari non riuscita: {(createScenarios.error as Error).message}</div>
      )}
      {openScenarios.isError && (
        <div className="error-banner">Apertura scenari non riuscita: {(openScenarios.error as Error).message}</div>
      )}
      {bulkUpdate.isError && (
        <div className="error-banner">
          Azione in blocco non riuscita, nessun item modificato: {(bulkUpdate.error as Error).message}
        </div>
      )}
      {selectedItems.length > 0 && (
        <div className="bulk-bar">
          <strong>
            {selectedItems.length} {selectedItems.length === 1 ? 'item selezionato' : 'item selezionati'}
          </strong>
          <div className="column-menu">
            <button
              className="btn btn-primary"
              aria-expanded={bulkMenuOpen}
              disabled={bulkUpdate.isPending}
              onClick={() => setBulkMenuOpen((open) => !open)}
            >
              {bulkUpdate.isPending ? 'Salvataggio...' : 'Azioni ▾'}
            </button>
            {bulkMenuOpen && (
              <>
                <div className="column-menu-backdrop" onClick={() => setBulkMenuOpen(false)} />
                <div className="column-menu-panel">
                  <span className="bulk-menu-label">Sposta</span>
                  <button className="btn" onClick={moveSelectedToTop}>
                    ⤒ Metti in cima alla lista
                  </button>
                  <button
                    className="btn"
                    disabled={!forecastTarget || forecastMovable.length === 0}
                    title={
                      !forecastTarget
                        ? 'Nessuna finestra di forecast: serve una simulazione di Forecasting'
                        : forecastMovable.length < selectedItems.length
                          ? `Solo ${forecastMovable.length} dei ${selectedItems.length} selezionati possono entrare nella finestra: gli altri sono Done, non in scope o non inclusi nel codefreeze`
                          : 'Sposta i selezionati negli ultimi posti della finestra, subito sopra la linea di taglio'
                    }
                    onClick={moveSelectedIntoForecast}
                  >
                    ⤓ Metti dentro la finestra di forecast
                  </button>
                  <span className="bulk-menu-label">Modifica</span>
                  <div className="bulk-menu-row">
                    <span>Sizing (gg)</span>
                    <input type="number" min={0} value={bulkSizing} onChange={(e) => setBulkSizing(e.target.value)} />
                    <button className="btn" disabled={!(bulkSizingValue > 0)} onClick={applyBulkSizing}>
                      Applica
                    </button>
                  </div>
                  <div className="bulk-menu-row">
                    <span>In Scope</span>
                    <button className="btn" onClick={() => runBulk(selectedItems.map((i) => ({ id: i.id, in_scope: true })))}>
                      Sì
                    </button>
                    <button className="btn" onClick={() => runBulk(selectedItems.map((i) => ({ id: i.id, in_scope: false })))}>
                      No
                    </button>
                  </div>
                  <div className="bulk-menu-row">
                    <span>Incluso in codefreeze</span>
                    <button
                      className="btn"
                      onClick={() => runBulk(selectedItems.map((i) => ({ id: i.id, included_in_codefreeze: true })))}
                    >
                      Sì
                    </button>
                    <button
                      className="btn"
                      onClick={() => runBulk(selectedItems.map((i) => ({ id: i.id, included_in_codefreeze: false })))}
                    >
                      No
                    </button>
                  </div>
                  <div className="bulk-menu-row">
                    <span>Attività per Release</span>
                    {activityPhasesFor(project.review_type).map((p) => (
                      <button
                        key={p.value}
                        className="btn"
                        onClick={() => runBulk(selectedItems.map((i) => ({ id: i.id, activity_phase: p.value })))}
                      >
                        {p.label}
                      </button>
                    ))}
                    <button className="btn" onClick={() => runBulk(selectedItems.map((i) => ({ id: i.id, activity_phase: null })))}>
                      No
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
          <button className="btn" onClick={() => setSelectedIds(new Set())}>
            Deseleziona
          </button>
        </div>
      )}
      <div
        className="table-scroll-mirror"
        ref={topScrollRef}
        onScroll={() => syncScroll(topScrollRef, tableWrapRef)}
      >
        <div style={{ width: tableScrollWidth }} />
      </div>
      {/* Niente .table-wrap--scroll: la tabella si mostra per intero e in
          verticale scorre la pagina, non un riquadro interno. */}
      <div
        className="table-wrap"
        ref={tableWrapRef}
        onScroll={() => syncScroll(tableWrapRef, topScrollRef)}
      >
        <table className="backlog-table backlog-table--fixed">
          <colgroup>
            <col style={{ width: ROW_NUMBER_COLUMN_WIDTH }} />
            <col style={{ width: SELECT_COLUMN_WIDTH }} />
            <col style={{ width: HANDLE_COLUMN_WIDTH }} />
            {orderedColumns.map((col) => (
              <col key={col.key} style={{ width: columnWidths[col.key] ?? DEFAULT_COLUMN_WIDTH[col.key] ?? 80 }} />
            ))}
            <col style={{ width: DELETE_COLUMN_WIDTH }} />
          </colgroup>
          <thead>
            <tr>
              <th
                className="sticky-col-header"
                style={{ left: 0, textAlign: 'right' }}
                title="Numero di riga nell'elenco visibile: non è legato all'item"
              >
                #
              </th>
              <th className="sticky-col-header" style={{ left: ROW_NUMBER_COLUMN_WIDTH, textAlign: 'center' }}>
                <input
                  type="checkbox"
                  title="Seleziona tutti gli item visibili"
                  checked={allVisibleSelected}
                  ref={(el) => {
                    if (el) el.indeterminate = selectedItems.length > 0 && !allVisibleSelected
                  }}
                  onChange={() => setSelectedIds(allVisibleSelected ? new Set() : new Set(visibleIds))}
                />
              </th>
              <th className="sticky-col-header" style={{ left: ROW_NUMBER_COLUMN_WIDTH + SELECT_COLUMN_WIDTH }} />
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
                  className={STICKY_COLUMN_KEYS.has(col.key) ? 'draggable-col sticky-col-header' : 'draggable-col'}
                  style={{
                    ...(draggedCol === col.key ? { opacity: 0.4 } : undefined),
                    ...(stickyLeftByKey[col.key] !== undefined ? { left: stickyLeftByKey[col.key] } : undefined),
                  }}
                  title="Trascina per riordinare la colonna"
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
              <th />
            </tr>
          </thead>
          <tbody>
            {displayItems.map((item, rowIndex) => (
              <Fragment key={item.id}>
              {groupHeadById.has(item.id) && (
                <tr
                  className="backlog-group-row"
                  title={`${groupHeadById.get(item.id)!.name}: ${groupHeadById.get(item.id)!.count} PBI, ${groupHeadById.get(item.id)!.done} Done · ${groupHeadById.get(item.id)!.manual ? 'gruppo scelto nel Backlog' : 'gruppo dallo Scope'}`}
                >
                  <td colSpan={orderedColumns.length + 4}>
                    <div className="backlog-group-head">
                      {groupHeadById.get(item.id)!.name}{' '}
                      <span className="muted">
                        · {groupHeadById.get(item.id)!.done}/{groupHeadById.get(item.id)!.count} Done
                      </span>
                    </div>
                    <div className="backlog-group-bar" />
                  </td>
                </tr>
              )}
              <tr
                className={forecastHighlightIds.has(item.id) ? 'forecast-highlight' : undefined}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => handleDrop(item.id)}
                style={draggedId === item.id ? { opacity: 0.4 } : undefined}
              >
                <td className="sticky-col muted text-right" style={{ left: 0 }}>
                  {rowIndex + 1}
                </td>
                <td className="sticky-col" style={{ left: ROW_NUMBER_COLUMN_WIDTH, textAlign: 'center' }}>
                  <input
                    type="checkbox"
                    title="Seleziona per le azioni in blocco"
                    checked={selectedIds.has(item.id)}
                    onChange={() => toggleSelected(item.id)}
                  />
                </td>
                <td
                  draggable
                  onDragStart={(e) => {
                    setDraggedId(item.id)
                    e.dataTransfer.setData('text/plain', String(item.id))
                    e.dataTransfer.effectAllowed = 'move'
                  }}
                  onDragEnd={() => setDraggedId(null)}
                  className="drag-handle sticky-col"
                  style={{ left: ROW_NUMBER_COLUMN_WIDTH + SELECT_COLUMN_WIDTH }}
                  title="Trascina per riordinare"
                >
                  ⠿
                </td>
                {orderedColumns.map((col) => (
                  <td
                    key={col.key}
                    className={STICKY_COLUMN_KEYS.has(col.key) ? `${col.className ?? ''} sticky-col`.trim() : col.className}
                    style={
                      stickyLeftByKey[col.key] !== undefined
                        ? { ...col.style, left: stickyLeftByKey[col.key] }
                        : col.style
                    }
                  >
                    {col.render(item)}
                  </td>
                ))}
                <td>
                  <button className="btn btn-danger" onClick={() => remove.mutate(item.id)}>
                    ✕
                  </button>
                </td>
              </tr>
              {item.id === forecastCutoffId && (
                <tr className="forecast-cutoff-label-row">
                  <td colSpan={orderedColumns.length + 4}>{forecastCutoffLabel}</td>
                </tr>
              )}
              </Fragment>
            ))}
            {displayItems.length === 0 && (
              <tr>
                <td colSpan={orderedColumns.length + 4} className="muted">
                  Nessun item nel backlog. Sincronizza da Jira o aggiungine uno manualmente.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      </>
      )}

      <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
        <input
          placeholder="Chiave Jira (es. PTBSYS-1234)"
          value={newKey}
          onChange={(e) => setNewKey(e.target.value)}
          style={{ width: 220 }}
        />
        <button className="btn" disabled={!newKey.trim() || create.isPending} onClick={() => create.mutate()}>
          + Aggiungi manualmente
        </button>
      </div>
    </div>
  )
}
