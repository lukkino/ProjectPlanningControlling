import type {
  AppSettings,
  ChangelogEntry,
  ShippingAddress,
  ShippingContact,
  AppSettingsUpdate,
  BacklogItem,
  BugsOpenedMetrics,
  DoneByIncrementMetrics,
  WipMetrics,
  Complaint,
  ComplaintMismatches,
  DoneCounts,
  DoneJqlDefaults,
  PurchaseRequisition,
  TeamAbsence,
  TeamResource,
  TeamRole,
  RequisitionSettings,
  RequisitionLinesPreview,
  RequisitionLinesWriteResult,
  RequisitionSyncResult,
  ComplaintsSettings,
  CycleTimeMetrics,
  DashboardMetrics,
  CertificationSyncResult,
  BugIssue,
  TimesheetSettings,
  TimesheetStatusResult,
  TimesheetWeek,
  CveIssue,
  CveSettings,
  CveSyncResult,
  CertificationTicket,
  CommercialCodingSettings,
  Enhancement,
  EnhancementsSettings,
  EnhancementsSyncResult,
  CommercialCodingSyncResult,
  CommercialCodingTicket,
  EarnedValue,
  Workload,
  DashboardSnapshotDetail,
  DashboardSnapshotSummary,
  DocumentRevisionMeta,
  ImpactVersions,
  RegressionAnalysisMeta,
  FolderStatus,
  ForecastSimulation,
  HoursCalculator,
  HoursDetail,
  HoursDetailRow,
  Increment,
  IncrementBudgetLine,
  IncrementDetail,
  AbsenceKind,
  IncrementResourceType,
  MemberAbsence,
  TeamMember,
  IncrementSnapshot,
  IncrementSnapshotValue,
  NonWorkingDay,
  OverviewMetrics,
  OverviewPeriod,
  PhaseTemplate,
  Phase,
  PprDeliverable,
  PprCandidate,
  PprDocumentMeta,
  PprFileRole,
  PprInspection,
  PprReviewDeliverable,
  ReleaseNoticeHtml,
  ReleaseNoticeMeta,
  ReleaseNoticeRequest,
  ReleaseNoticeTemplateInfo,
  Suggestions,
  MaterialCost,
  MaterialBudget,
  MaterialFields,
  BudgetCatalog,
  BudgetReview,
  BudgetReviewHours,
  ChangeOrderDetails,
  Project,
  ProjectDetail,
  ScopeHistory,
  ScenariosStatus,
  SubProject,
  SyncProgress,
  SyncResult,
  Team,
  TestConnectionResult,
  RequirementsCheck,
  IncrementRequirements,
  Release,
  ReleaseComponent,
  ComponentCatalogItem,
  IncrementComponent,
  ChangeOrderTarget,
  ChangeOrderStatus,
  WrikeReadResult,
  WrikeTask,
  WrikeTaskSyncResult,
} from './types'

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(`/api${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  })
  if (!response.ok) {
    let detail = response.statusText
    try {
      const body = await response.json()
      detail = body.detail ?? detail
    } catch {
      // ignore, keep statusText
    }
    throw new Error(detail)
  }
  if (response.status === 204) return undefined as T
  return response.json() as Promise<T>
}

const del = (path: string) => request<void>(path, { method: 'DELETE' })
const post = <T,>(path: string, body?: unknown) =>
  request<T>(path, { method: 'POST', body: body !== undefined ? JSON.stringify(body) : undefined })
const put = <T,>(path: string, body: unknown) =>
  request<T>(path, { method: 'PUT', body: JSON.stringify(body) })

// Invia un documento .xlsx cosi' com'e' (corpo binario) e riceve lo stesso
// file con le righe dell'increment aggiunte: gli ID aggiunti e quante righe
// sono state saltate arrivano negli header "<prefisso>-Added/-Skipped", in
// "<prefisso>-Duplicates" quelle lasciate fuori perche' il documento ha gia'
// lo stesso contenuto sotto un altro ID ("NUOVO=ESISTENTE, ..."), in
// "<prefisso>-Version" la nuova versione del documento (null se la Cover non
// e' stata aggiornata), in "<prefisso>-Excluded" le eventuali voci
// dell'increment lasciate fuori, ognuna con il motivo tra parentesi, in
// "<prefisso>-Removed" le righe obsolete scritte come "Removed" nella nuova
// revisione (le righe restano nel foglio, vanno tolte a mano) e in
// "<prefisso>-Still-Present" le obsolete gia' dichiarate in una revisione
// precedente ma ancora nel foglio.
export type WorkbookExportResult = {
  blob: Blob
  filename: string
  added: string[]
  skipped: number
  duplicates: { key: string; existing: string }[]
  version: number | null
  excluded: string[]
  removed: string[]
  stillPresent: string[]
}

export type WorkbookDocument = 'design-input' | 'user-needs'

async function addRowsToWorkbook(
  path: string,
  file: File,
  headerPrefix: string,
  updateDraft: boolean,
): Promise<WorkbookExportResult> {
  const qs = new URLSearchParams({ filename: file.name, update_draft: String(updateDraft) })
  const response = await fetch(`/api${path}?${qs}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: file,
  })
  if (!response.ok) {
    let detail = response.statusText
    try {
      const body = await response.json()
      detail = body.detail ?? detail
    } catch {
      // ignore, keep statusText
    }
    throw new Error(detail)
  }
  const match = (response.headers.get('Content-Disposition') ?? '').match(/filename="?([^"]+)"?/)
  const list = (name: string) => (response.headers.get(`${headerPrefix}-${name}`) ?? '').split(', ').filter(Boolean)
  return {
    blob: await response.blob(),
    filename: match ? match[1] : file.name,
    added: list('Added'),
    skipped: Number(response.headers.get(`${headerPrefix}-Skipped`) ?? 0),
    duplicates: list('Duplicates').map((pair) => {
      const [key, existing] = pair.split('=')
      return { key, existing }
    }),
    version: Number(response.headers.get(`${headerPrefix}-Version`)) || null,
    excluded: list('Excluded'),
    removed: list('Removed'),
    stillPresent: list('Still-Present'),
  }
}

const checkWorkbook = (projectId: number, document: string, file: File) =>
  request<RequirementsCheck>(`/projects/${projectId}/documents/${document}/check`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: file,
  })

// Scarica un file binario (es. un documento .xlsx generato dal backend),
// leggendo il nome file dall'header Content-Disposition invece di doverlo
// ricostruire lato client.
async function downloadFile(
  path: string,
  params?: Record<string, string>,
  init?: RequestInit,
): Promise<{ blob: Blob; filename: string }> {
  const qs = params ? `?${new URLSearchParams(params).toString()}` : ''
  const response = await fetch(`/api${path}${qs}`, init)
  if (!response.ok) {
    let detail = response.statusText
    try {
      const body = await response.json()
      detail = body.detail ?? detail
    } catch {
      // ignore, keep statusText
    }
    throw new Error(detail)
  }
  const disposition = response.headers.get('Content-Disposition') ?? ''
  const match = disposition.match(/filename="?([^"]+)"?/)
  const filename = match ? match[1] : 'download.xlsx'
  const blob = await response.blob()
  return { blob, filename }
}

// Esito del salvataggio nella cartella review: "exists" se c'e' gia' un file
// con quel nome (non sovrascritto), con il primo nome libero da proporre.
export type ReviewSaveResult = { status: 'saved'; filename: string } | { status: 'exists'; suggested: string }

async function saveToReviewFolder(
  projectId: number,
  blob: Blob,
  filename: string,
  overwrite: boolean,
): Promise<ReviewSaveResult> {
  const qs = new URLSearchParams({ filename, overwrite: String(overwrite) })
  const response = await fetch(`/api/projects/${projectId}/review-folder/files?${qs}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: blob,
  })
  if (response.status === 409) {
    const body = await response.json()
    return { status: 'exists', suggested: body.detail.suggested }
  }
  if (!response.ok) {
    let detail = response.statusText
    try {
      const body = await response.json()
      detail = body.detail ?? detail
    } catch {
      // ignore, keep statusText
    }
    throw new Error(detail)
  }
  const body = (await response.json()) as { filename: string }
  return { status: 'saved', filename: body.filename }
}

// Presentazione mensile "Project Review TTP": il file aggiornato, dove e'
// stato salvato e cosa e' cambiato (slide aggiornate e aggiunte).
export type TtpReviewResult = {
  blob: Blob
  filename: string
  saved: string
  updated: string[]
  added: string[]
  skipped: string[]
  source: string
}

async function exportTtpReview(): Promise<TtpReviewResult> {
  const response = await fetch('/api/dashboard/ttp-review', { method: 'POST' })
  if (!response.ok) {
    let detail = response.statusText
    try {
      const body = await response.json()
      detail = body.detail ?? detail
    } catch {
      // ignore, keep statusText
    }
    throw new Error(detail)
  }
  const disposition = response.headers.get('Content-Disposition') ?? ''
  const match = disposition.match(/filename="?([^"]+)"?/)
  const summary = Object.fromEntries(
    (response.headers.get('X-TTP-Summary') ?? '').split(';').map((part) => {
      const [key, value = ''] = part.split('=')
      return [key, value]
    }),
  )
  const list = (value: string | undefined) => (value ? value.split(',').filter(Boolean) : [])
  return {
    blob: await response.blob(),
    filename: match ? match[1] : 'Project Review TTP.pptx',
    saved: response.headers.get('X-TTP-Saved') ?? '',
    updated: list(summary.updated),
    added: list(summary.added),
    skipped: list(summary.skipped),
    source: summary.source ?? '',
  }
}

export function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

export const api = {
  suggestions: {
    get: () => request<Suggestions>('/suggestions'),
  },
  projects: {
    list: () => request<Project[]>('/projects'),
    get: (id: number) => request<ProjectDetail>(`/projects/${id}`),
    // phase_template: fasi iniziali (Full Review o Medium Change).
    create: (data: Partial<Project> & { phase_template?: PhaseTemplate }) => post<ProjectDetail>('/projects', data),
    // scope_change_note: motivo della modifica dello Scope congelato.
    update: (id: number, data: Partial<Project> & { scope_change_note?: string | null }) =>
      put<ProjectDetail>(`/projects/${id}`, data),
    // Cambia il tipo di increment (anche in corsa); adjustPhases sistema
    // anche le fasi (Execution/Deployment/Release to Market <-> Medium Change).
    changeReviewType: (id: number, reviewType: PhaseTemplate, adjustPhases: boolean) =>
      put<ProjectDetail>(`/projects/${id}/review-type`, { review_type: reviewType, adjust_phases: adjustPhases }),
    remove: (id: number) => del(`/projects/${id}`),
    scopeHistory: (id: number) => request<ScopeHistory>(`/projects/${id}/scope/history`),
    freezeScope: (id: number, note: string | null) => post<ScopeHistory>(`/projects/${id}/scope/freeze`, { note }),
    unfreezeScope: (id: number) => post<ScopeHistory>(`/projects/${id}/scope/unfreeze`),
    // Apre sulla macchina del backend una finestra del browser sul Change
    // Order, gia' sul popup delle attivita' Software.
    openChangeOrderSoftware: (id: number) => post<void>(`/projects/${id}/change-order/open-software`),
    // Reparti (Departments Targets) e revisori (Row Review) del CO, letti
    // insieme allo Status da refreshChangeOrderStatus.
    changeOrderDetails: (id: number) => request<ChangeOrderDetails>(`/projects/${id}/change-order/details`),
    refreshChangeOrderStatus: (id: number) =>
      post<{ co_status: string | null; co_status_checked_at: string | null }>(`/projects/${id}/change-order/refresh-status`),
    // Target Software del CO ricavati da Components & PN, e compilazione di
    // uno di essi nel browser (i Save li preme l'utente).
    changeOrderTargets: (id: number) => request<ChangeOrderTarget[]>(`/projects/${id}/change-order/targets`),
    changeOrderStatus: () => request<ChangeOrderStatus>(`/change-order/status`),
    fillChangeOrderTarget: (id: number, pn: string) =>
      post<void>(`/projects/${id}/change-order/fill-target?${new URLSearchParams({ pn })}`),
    setGanttOrder: (projectIds: number[]) => put<void>('/projects/gantt-order', { project_ids: projectIds }),
    setPinned: (id: number, pinned: boolean) => put<void>(`/projects/${id}/pinned`, { pinned }),
  },
  ttpReview: {
    settings: () => request<{ path: string | null }>('/dashboard/ttp-review/settings'),
    // Finestra "Apri file" di Windows (sul PC del backend) per scegliere il file.
    browse: () => post<{ path: string | null }>('/dashboard/ttp-review/browse'),
    export: exportTtpReview,
  },
  increments: {
    list: () => request<Increment[]>('/increments'),
    get: (id: number) => request<IncrementDetail>(`/increments/${id}`),
    create: (data: Partial<Increment>) => post<Increment>('/increments', data),
    update: (id: number, data: Partial<Increment>) => put<Increment>(`/increments/${id}`, data),
    remove: (id: number) => del(`/increments/${id}`),
    setPinned: (id: number, pinned: boolean) => put<void>(`/increments/${id}/pinned`, { pinned }),
    wrikeTasks: (id: number) => request<WrikeTask[]>(`/increments/${id}/wrike-tasks`),
    syncWrikeTasks: (id: number) => post<WrikeTaskSyncResult>(`/increments/${id}/wrike-tasks/sync`, {}),
  },
  subProjects: {
    create: (incrementId: number, data: Pick<SubProject, 'name' | 'budget_hours' | 'order'>) =>
      post<SubProject>(`/increments/${incrementId}/sub-projects`, data),
    update: (id: number, data: Partial<Pick<SubProject, 'name' | 'budget_hours' | 'project_id'>>) =>
      put<SubProject>(`/increments/sub-projects/${id}`, data),
    remove: (id: number) => del(`/increments/sub-projects/${id}`),
  },
  phases: {
    list: (projectId: number) => request<Phase[]>(`/projects/${projectId}/phases`),
    create: (projectId: number, data: Partial<Phase>) => post<Phase>(`/projects/${projectId}/phases`, data),
    update: (id: number, data: Partial<Phase>) => put<Phase>(`/projects/phases/${id}`, data),
    remove: (id: number) => del(`/projects/phases/${id}`),
  },
  nonWorkingDays: {
    list: (projectId: number) => request<NonWorkingDay[]>(`/projects/${projectId}/non-working-days`),
    create: (projectId: number, data: Pick<NonWorkingDay, 'start_date' | 'end_date' | 'description'>) =>
      post<NonWorkingDay>(`/projects/${projectId}/non-working-days`, data),
    remove: (id: number) => del(`/projects/non-working-days/${id}`),
  },
  incrementBudgetLines: {
    list: (incrementId: number) => request<IncrementBudgetLine[]>(`/increments/${incrementId}/budget-lines`),
    create: (incrementId: number, data: Partial<IncrementBudgetLine>) =>
      post<IncrementBudgetLine>(`/increments/${incrementId}/budget-lines`, data),
    update: (id: number, data: Partial<IncrementBudgetLine>) =>
      put<IncrementBudgetLine>(`/increments/budget-lines/${id}`, data),
    remove: (id: number) => del(`/increments/budget-lines/${id}`),
  },
  incrementSnapshots: {
    list: (incrementId: number) => request<IncrementSnapshot[]>(`/increments/${incrementId}/snapshots`),
    create: (incrementId: number, data: { snapshot_date: string; note?: string | null }) =>
      post<IncrementSnapshot>(`/increments/${incrementId}/snapshots`, data),
    update: (id: number, data: Partial<IncrementSnapshot>) =>
      put<IncrementSnapshot>(`/increments/snapshots/${id}`, data),
    remove: (id: number) => del(`/increments/snapshots/${id}`),
    // Actual ore dello snapshot letto da Wrike (ripartizione e ore per persona).
    // totalOnly: salva il solo totale (struttura dei task non riconosciuta).
    readWrike: (snapshotId: number, totalOnly = false) =>
      post<WrikeReadResult>(`/increments/snapshots/${snapshotId}/wrike?total_only=${totalOnly}`),
    // Actual delle voci di spesa dalle RDA del progetto (tool RDA).
    readRequisitions: (snapshotId: number, onlyIfAny = false) =>
      post<IncrementSnapshot>(`/increments/snapshots/${snapshotId}/requisitions?only_if_any=${onlyIfAny}`),
    setSubProjectHours: (snapshotId: number, subProjectId: number, actualHours: number) =>
      put<{ sub_project_id: number; actual_hours: number }>(
        `/increments/snapshots/${snapshotId}/sub-projects/${subProjectId}`,
        { actual_hours: actualHours },
      ),
  },
  incrementSnapshotValues: {
    update: (id: number, data: Partial<IncrementSnapshotValue>) =>
      put<IncrementSnapshotValue>(`/increments/snapshot-values/${id}`, data),
    // Ripartizione dell'Actual ore (Project Management, Develop, ...): ogni
    // chiamata restituisce il valore con l'Actual ricalcolato.
    split: (valueId: number) => post<IncrementSnapshotValue>(`/increments/snapshot-values/${valueId}/split`),
    removeSplit: (valueId: number) =>
      request<IncrementSnapshotValue>(`/increments/snapshot-values/${valueId}/split`, { method: 'DELETE' }),
    setEntryHours: (entryId: number, hours: number) =>
      put<IncrementSnapshotValue>(`/increments/snapshot-value-entries/${entryId}`, { hours }),
  },
  hoursCalculator: {
    get: (incrementId: number) => request<HoursCalculator>(`/increments/${incrementId}/hours-calculator`),
    update: (incrementId: number, data: Partial<Omit<HoursCalculator, 'resource_types'>>) =>
      put<HoursCalculator>(`/increments/${incrementId}/hours-calculator`, data),
    addResourceType: (incrementId: number, data: Partial<IncrementResourceType>) =>
      post<IncrementResourceType>(`/increments/${incrementId}/resource-types`, data),
    updateResourceType: (id: number, data: Partial<IncrementResourceType>) =>
      put<IncrementResourceType>(`/increments/resource-types/${id}`, data),
    removeResourceType: (id: number) => del(`/increments/resource-types/${id}`),
    // Persone del team di una tipologia e le loro ferie.
    addMember: (resourceTypeId: number, data: { name: string; hours_per_day?: number; fte_percent?: number }) =>
      post<TeamMember>(`/increments/resource-types/${resourceTypeId}/members`, data),
    updateMember: (
      id: number,
      data: Partial<Pick<TeamMember, 'name' | 'hours_per_day' | 'company' | 'fte_percent' | 'order'>>,
    ) =>
      put<TeamMember>(`/increments/members/${id}`, data),
    removeMember: (id: number) => del(`/increments/members/${id}`),
    addAbsence: (
      memberId: number,
      data: { start_date: string; end_date: string; kind: AbsenceKind; note?: string | null },
    ) =>
      post<MemberAbsence>(`/increments/members/${memberId}/absences`, data),
    removeAbsence: (id: number) => del(`/increments/absences/${id}`),
  },
  // Budget di progetto: catalogo del file di budget, congelamento, export.
  budget: {
    catalog: () => request<BudgetCatalog>('/increments/budget-catalog'),
    freeze: (incrementId: number) => post<{ frozen_at: string | null }>(`/increments/${incrementId}/budget/freeze`, {}),
    unfreeze: (incrementId: number) =>
      request<{ frozen_at: string | null }>(`/increments/${incrementId}/budget/freeze`, { method: 'DELETE' }),
    exportFile: (incrementId: number) => downloadFile(`/increments/${incrementId}/budget/export`),
    reviews: (incrementId: number) => request<BudgetReview[]>(`/increments/${incrementId}/budget-reviews`),
    createReview: (incrementId: number, data: Partial<Pick<BudgetReview, 'name' | 'review_date' | 'note'>>) =>
      post<BudgetReview>(`/increments/${incrementId}/budget-reviews`, data),
    updateReview: (id: number, data: Partial<Pick<BudgetReview, 'name' | 'review_date' | 'note'>>) =>
      put<BudgetReview>(`/increments/budget-reviews/${id}`, data),
    removeReview: (id: number) => del(`/increments/budget-reviews/${id}`),
    addReviewHours: (reviewId: number, data: Partial<Omit<BudgetReviewHours, 'id'>>) =>
      post<BudgetReview>(`/increments/budget-reviews/${reviewId}/hours`, data),
    updateReviewHours: (id: number, data: Partial<Omit<BudgetReviewHours, 'id'>>) =>
      put<BudgetReview>(`/increments/budget-review-hours/${id}`, data),
    removeReviewHours: (id: number) => request<BudgetReview>(`/increments/budget-review-hours/${id}`, { method: 'DELETE' }),
    addReviewMaterial: (reviewId: number, data: Partial<Omit<MaterialFields, 'amount'>>) =>
      post<BudgetReview>(`/increments/budget-reviews/${reviewId}/materials`, data),
    updateReviewMaterial: (id: number, data: Partial<Omit<MaterialFields, 'amount'>>) =>
      put<BudgetReview>(`/increments/budget-review-materials/${id}`, data),
    removeReviewMaterial: (id: number) =>
      request<BudgetReview>(`/increments/budget-review-materials/${id}`, { method: 'DELETE' }),
  },
  // Budget ore del progetto (bozza): righe per reparto e attivita' con le
  // ore per societa'; valgono con "Aggiorna ore progetto" (publish).
  hoursCosts: {
    list: (incrementId: number) => request<BudgetReviewHours[]>(`/increments/${incrementId}/hours-costs`),
    create: (incrementId: number, data: Partial<Omit<BudgetReviewHours, 'id'>>) =>
      post<BudgetReviewHours>(`/increments/${incrementId}/hours-costs`, data),
    update: (id: number, data: Partial<Omit<BudgetReviewHours, 'id'>>) =>
      put<BudgetReviewHours>(`/increments/hours-costs/${id}`, data),
    remove: (id: number) => del(`/increments/hours-costs/${id}`),
    // Dal Capacity Planner: sostituisce tutte le righe.
    replace: (incrementId: number, rows: Omit<BudgetReviewHours, 'id'>[]) =>
      put<BudgetReviewHours[]>(`/increments/${incrementId}/hours-costs`, rows),
    // "Aggiorna ore progetto": le righe diventano il Dettaglio budget ore.
    publish: (incrementId: number, correction = false) =>
      put<HoursDetail>(`/increments/${incrementId}/hours-detail/publish${correction ? '?correction=true' : ''}`, {}),
  },
  materialCosts: {
    list: (incrementId: number) => request<MaterialCost[]>(`/increments/${incrementId}/material-costs`),
    create: (incrementId: number, data: Partial<Omit<MaterialFields, 'amount'>>) =>
      post<MaterialCost>(`/increments/${incrementId}/material-costs`, data),
    update: (id: number, data: Partial<Omit<MaterialFields, 'amount'>>) =>
      put<MaterialCost>(`/increments/material-costs/${id}`, data),
    remove: (id: number) => del(`/increments/material-costs/${id}`),
    budget: (incrementId: number) => request<MaterialBudget>(`/increments/${incrementId}/material-budget`),
    // "Aggiorna materiali progetto": congela le voci di adesso.
    // correction: correzione del budget iniziale gia' congelato.
    publish: (incrementId: number, correction = false) =>
      put<MaterialBudget>(`/increments/${incrementId}/material-budget${correction ? '?correction=true' : ''}`, {}),
  },
  hoursDetail: {
    get: (incrementId: number) => request<HoursDetail>(`/increments/${incrementId}/hours-detail`),
    // "Aggiorna ore progetto": una riga per tipologia e societa' del calcolatore.
    setRows: (
      incrementId: number,
      rows: Pick<HoursDetailRow, 'name' | 'department' | 'company' | 'resource_count' | 'hours'>[],
      correction = false,
    ) => put<HoursDetail>(`/increments/${incrementId}/hours-detail/rows${correction ? '?correction=true' : ''}`, rows),
    // Ore (es. arrotondate) o reparto di una riga corretti a mano.
    updateRow: (rowId: number, data: Partial<Pick<HoursDetailRow, 'hours' | 'department'>>, correction = false) =>
      put<HoursDetail>(`/increments/hours-detail/rows/${rowId}${correction ? '?correction=true' : ''}`, data),
  },
  backlog: {
    list: (projectId: number) => request<BacklogItem[]>(`/projects/${projectId}/backlog`),
    create: (projectId: number, data: Partial<BacklogItem>) =>
      post<BacklogItem>(`/projects/${projectId}/backlog`, data),
    update: (id: number, data: Partial<BacklogItem>) => put<BacklogItem>(`/backlog/${id}`, data),
    bulkUpdate: (projectId: number, data: (Partial<BacklogItem> & { id: number })[]) =>
      put<BacklogItem[]>(`/projects/${projectId}/backlog/bulk`, data),
    setBaseline: (projectId: number) =>
      post<{ baselined: number; without_dates: number }>(`/projects/${projectId}/backlog/baseline`),
    remove: (id: number) => del(`/backlog/${id}`),
    archived: (projectId: number) => request<BacklogItem[]>(`/projects/${projectId}/backlog/archived`),
    restore: (id: number) => post<BacklogItem>(`/backlog/${id}/restore`),
    sync: (projectId: number) => post<SyncResult>(`/projects/${projectId}/backlog/sync`),
    syncProgress: (projectId: number) => request<SyncProgress>(`/projects/${projectId}/backlog/sync/progress`),
  },
  scenarios: {
    status: (projectId: number) => request<ScenariosStatus>(`/projects/${projectId}/scenarios`),
    create: (itemId: number) => post<{ filename: string }>(`/backlog/${itemId}/scenarios`),
    // Apre il pptx in PowerPoint sulla macchina del backend (quella
    // dell'utente): un link file:// verrebbe bloccato dal browser.
    open: (itemId: number) => post<void>(`/backlog/${itemId}/scenarios/open`),
    // Finestra "Apri file" di Windows aperta dal backend: path null se
    // chiusa senza scegliere.
    browse: (projectId: number) => post<{ path: string | null }>(`/projects/${projectId}/scenarios/browse`),
  },
  complaints: {
    list: () => request<Complaint[]>('/complaints'),
    update: (id: number, data: Partial<Pick<Complaint, 'salesforce_status' | 'architecture' | 'customer_site'>>) =>
      put<Complaint>(`/complaints/${id}`, data),
    sync: () => post<SyncResult>('/complaints/sync'),
    syncProgress: () => request<SyncProgress>('/complaints/sync/progress'),
    // Tutti i complaint in un file Excel, con le intestazioni filtrabili.
    exportExcel: () => downloadFile('/complaints/export'),
    mismatches: () => request<ComplaintMismatches>('/complaints/mismatches'),
    getSettings: () => request<ComplaintsSettings>('/complaints/settings'),
    updateSettings: (data: ComplaintsSettings) => put<ComplaintsSettings>('/complaints/settings', data),
  },
  // Team del Carico team (ruoli, persone, assenze).
  team: {
    list: () => request<TeamRole[]>('/team'),
    createDefaultRoles: () => post<TeamRole[]>('/team/roles/defaults'),
    createRole: (name: string) => post<TeamRole>('/team/roles', { name }),
    updateRole: (id: number, data: { name?: string; order?: number }) => put<TeamRole>(`/team/roles/${id}`, data),
    removeRole: (id: number) => del(`/team/roles/${id}`),
    addResource: (roleId: number, data: { name: string; hours_per_day?: number }) =>
      post<TeamResource>(`/team/roles/${roleId}/resources`, data),
    updateResource: (id: number, data: { name?: string; hours_per_day?: number; role_id?: number }) =>
      put<TeamResource>(`/team/resources/${id}`, data),
    removeResource: (id: number) => del(`/team/resources/${id}`),
    addAbsence: (resourceId: number, data: { start_date: string; end_date: string; kind: AbsenceKind }) =>
      post<TeamAbsence>(`/team/resources/${resourceId}/absences`, data),
    removeAbsence: (id: number) => del(`/team/absences/${id}`),
  },
  dashboard: {
    get: (projectId: number) => request<DashboardMetrics>(`/projects/${projectId}/dashboard`),
    earnedValue: (projectId: number) => request<EarnedValue>(`/projects/${projectId}/earned-value`),
    workload: (weeks: number) => request<Workload>(`/workload?weeks=${weeks}`),
    // Presentazione .pptx della Dashboard increment; closedDays e' il periodo
    // selezionato nella card delle issue chiuse.
    presentation: (projectId: number, closedDays: number) =>
      downloadFile(`/projects/${projectId}/dashboard/presentation`, { days: String(closedDays) }),
    // since/until: periodo esplicito (date ISO) invece degli ultimi 12 mesi.
    overview: (team: Team, period: OverviewPeriod = 'current', since?: string, until?: string) =>
      request<OverviewMetrics>(
        `/dashboard/overview?team=${team}&period=${period}${since && until ? `&since=${since}&until=${until}` : ''}`,
      ),
    // since: estrae anche prima degli ultimi 12 mesi (finestra storica scelta).
    cycleTime: (team: Team, since?: string | null) =>
      request<CycleTimeMetrics>(`/dashboard/cycle-time?team=${team}${since ? `&since=${since}` : ''}`),
    cycleTimeProgress: (team: Team) => request<SyncProgress>(`/dashboard/cycle-time/progress?team=${team}`),
    // Ultima estrazione Cycle Time salvata dal backend (null se mai fatta).
    cycleTimeCached: (team: Team) => request<CycleTimeMetrics | null>(`/dashboard/cycle-time/cached?team=${team}`),
    // Storico da un file pre-elaborato (CSV) invece che da Jira.
    importCycleTime: (team: Team, filename: string, content: string) =>
      post<CycleTimeMetrics>(`/dashboard/cycle-time/import?team=${team}`, { filename, content }),
    // since/until: periodo scelto nella Dashboard (default ultimi 365 giorni).
    bugsOpened: (team: Team, since?: string, until?: string) =>
      request<BugsOpenedMetrics>(
        `/dashboard/bugs-opened?team=${team}${since ? `&since=${since}` : ''}${until ? `&until=${until}` : ''}`,
      ),
    wip: (team: Team) => request<WipMetrics>(`/dashboard/wip?team=${team}`),
    doneByIncrement: (team: Team) => request<DoneByIncrementMetrics>(`/dashboard/done-by-increment?team=${team}`),
  },
  dashboardSnapshots: {
    list: () => request<DashboardSnapshotSummary[]>('/dashboard/snapshots'),
    get: (id: number) => request<DashboardSnapshotDetail>(`/dashboard/snapshots/${id}`),
    create: (note: string | null) => post<DashboardSnapshotSummary>('/dashboard/snapshots', { note }),
    update: (id: number, note: string | null) => put<DashboardSnapshotSummary>(`/dashboard/snapshots/${id}`, { note }),
    remove: (id: number) => del(`/dashboard/snapshots/${id}`),
  },
  forecasting: {
    list: (projectId: number) => request<ForecastSimulation[]>(`/projects/${projectId}/forecasting`),
    create: (projectId: number, data: Partial<ForecastSimulation>) =>
      post<ForecastSimulation>(`/projects/${projectId}/forecasting`, data),
    update: (id: number, data: Partial<ForecastSimulation>) => put<ForecastSimulation>(`/forecasting/${id}`, data),
    remove: (id: number) => del(`/forecasting/${id}`),
    // Planned/Unplanned PBI Done dalle JQL dell'increment.
    doneCounts: (projectId: number) => request<DoneCounts>(`/projects/${projectId}/forecasting/done-counts`),
    // JQL predefinite dei PBI Done, per tutti gli increment dell'utente.
    doneJqlDefaults: () => request<DoneJqlDefaults>('/forecasting/defaults/done-jql'),
    updateDoneJqlDefaults: (data: DoneJqlDefaults) => put<DoneJqlDefaults>('/forecasting/defaults/done-jql', data),
  },
  documents: {
    // Presentazione di Kick-off (.pptx) dal template ufficiale.
    kickoffPresentation: (projectId: number) =>
      downloadFile(`/projects/${projectId}/documents/kickoff-presentation`),
    // Design Input (TIH-DI) e User Needs (TIH-UN): vedi addRowsToWorkbook.
    designInput: (projectId: number, file: File, updateDraft: boolean) =>
      addRowsToWorkbook(`/projects/${projectId}/documents/design-input`, file, 'X-Stories', updateDraft),
    userNeeds: (projectId: number, file: File, updateDraft: boolean) =>
      addRowsToWorkbook(`/projects/${projectId}/documents/user-needs`, file, 'X-User-Needs', updateDraft),
    // Popup di esportazione: stesso formato dei documenti PPR, vedi PprFilePicker.
    workbookInspect: (projectId: number, document: WorkbookDocument, fileB64: string) =>
      post<PprInspection>(`/projects/${projectId}/documents/${document}/inspect`, { file_b64: fileB64 }),
    workbookCandidates: (projectId: number, document: WorkbookDocument) =>
      request<PprCandidate[]>(`/projects/${projectId}/documents/${document}/candidates`),
    // Confronta il documento (Design Input o User Needs) con Jira: il file non
    // viene modificato.
    scopeNarrative: (projectId: number) => request<{ html: string }>(`/projects/${projectId}/documents/scope-narrative`),
    incrementRequirements: (projectId: number, document: WorkbookDocument) =>
      request<IncrementRequirements>(`/projects/${projectId}/documents/${document}/requirements`),
    designInputCheck: (projectId: number, file: File) => checkWorkbook(projectId, 'design-input', file),
    userNeedsCheck: (projectId: number, file: File) => checkWorkbook(projectId, 'user-needs', file),
    regressionAnalysisMeta: (projectId: number) =>
      request<RegressionAnalysisMeta>(`/projects/${projectId}/documents/regression-analysis/meta`),
    regressionAnalysis: (projectId: number, version: number, revisionText: string, impact?: ImpactVersions) =>
      downloadFile(`/projects/${projectId}/documents/regression-analysis`, {
        version: String(version),
        revision_text: revisionText,
        ...(impact?.di_version != null ? { di_version: String(impact.di_version) } : {}),
        ...(impact?.un_version != null ? { un_version: String(impact.un_version) } : {}),
        ...(impact?.rr_version != null ? { rr_version: String(impact.rr_version) } : {}),
      }),
    // Release Notice: .docx dal template e corpo della mail (HTML) per Outlook.
    releaseNoticeMeta: (projectId: number) =>
      request<ReleaseNoticeMeta>(`/projects/${projectId}/documents/release-notice/meta`),
    releaseNotice: (projectId: number, data: ReleaseNoticeRequest) =>
      downloadFile(`/projects/${projectId}/documents/release-notice`, undefined, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      }),
    releaseNoticeHtml: (projectId: number, data: ReleaseNoticeRequest) =>
      post<ReleaseNoticeHtml>(`/projects/${projectId}/documents/release-notice/html`, data),
    // Template Word della Release Notice (unico per tutta l'app).
    releaseNoticeTemplate: () => downloadFile('/documents/release-notice/template'),
    uploadReleaseNoticeTemplate: (file: File) =>
      request<ReleaseNoticeTemplateInfo>('/documents/release-notice/template', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: file,
      }),
    resetReleaseNoticeTemplate: () =>
      request<ReleaseNoticeTemplateInfo>('/documents/release-notice/template', { method: 'DELETE' }),
    releaseReportMeta: (projectId: number) =>
      request<DocumentRevisionMeta>(`/projects/${projectId}/documents/release-report/meta`),
    releaseReport: (projectId: number, version: number, revisionText: string) =>
      downloadFile(`/projects/${projectId}/documents/release-report`, {
        version: String(version),
        revision_text: revisionText,
      }),
    pprMeta: (projectId: number, docType: string) =>
      request<PprDocumentMeta>(`/projects/${projectId}/documents/ppr/${docType}/meta`),
    // Documenti PPR precedenti in base64 (vedi PprDownloadButton): niente
    // viene salvato sul server.
    pprInspect: (projectId: number, docType: string, role: PprFileRole, fileB64: string) =>
      post<PprInspection>(`/projects/${projectId}/documents/ppr/${docType}/inspect`, { role, file_b64: fileB64 }),
    ppr: (
      projectId: number,
      docType: string,
      data: {
        version: number
        revision_text: string
        deliverables: PprDeliverable[] | null
        previous_b64: string | null
        previous_phase_b64: string | null
        // In alternativa al base64: un file della cartella review.
        previous_filename: string | null
        previous_phase_filename: string | null
      },
    ) =>
      downloadFile(`/projects/${projectId}/documents/ppr/${docType}`, undefined, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      }),
    // Documenti della cartella review che possono fare da ultima versione
    // (previous) o da fase precedente (previous_phase), gia' controllati.
    pprCandidates: (projectId: number, docType: string, role: PprFileRole) =>
      request<PprCandidate[]>(`/projects/${projectId}/documents/ppr/${docType}/candidates?role=${role}`),
    // Documenti attesi alla review, dal template (uguali per tutti gli increment).
    pprReviewDeliverables: (docType: string) => request<PprReviewDeliverable[]>(`/documents/ppr/${docType}/deliverables`),
    // Elenco dei documenti attesi alla review con gli owner (.txt), non per il Planning.
    pprDeliverablesTxt: (projectId: number, docType: string) =>
      downloadFile(`/projects/${projectId}/documents/ppr/${docType}/deliverables-txt`),
  },
  // Cartella dei documenti delle review dell'increment: i documenti generati
  // si salvano li' (vedi useReviewDelivery) invece di essere scaricati.
  reviewFolder: {
    status: (projectId: number) => request<FolderStatus>(`/projects/${projectId}/review-folder`),
    save: saveToReviewFolder,
    read: async (projectId: number, filename: string) => {
      const { blob } = await downloadFile(`/projects/${projectId}/review-folder/files`, { filename })
      return new File([blob], filename)
    },
    // Apre la cartella in Esplora risorse, o un suo file, sulla macchina del backend.
    open: (projectId: number, filename?: string) =>
      post<void>(`/projects/${projectId}/review-folder/open${filename ? `?${new URLSearchParams({ filename })}` : ''}`),
  },
  app: {
    changelog: () => request<ChangelogEntry[]>('/app/changelog'),
  },
  // Tools: utility indipendenti dai progetti.
  tools: {
    requisitions: {
      list: () => request<PurchaseRequisition[]>('/tools/purchase-requisitions'),
      sync: () => post<RequisitionSyncResult>('/tools/purchase-requisitions/sync'),
      getSettings: () => request<RequisitionSettings>('/tools/purchase-requisitions/settings'),
      updateSettings: (data: RequisitionSettings) =>
        put<RequisitionSettings>('/tools/purchase-requisitions/settings', data),
      syncProgress: () => request<SyncProgress>('/tools/purchase-requisitions/sync/progress'),
      // Modello Excel delle righe da caricare su una RDA in bozza.
      linesTemplate: () => downloadFile('/tools/purchase-requisitions/lines-template'),
      previewLines: (id: number, file: File) =>
        request<RequisitionLinesPreview>(`/tools/purchase-requisitions/${id}/lines/preview`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: file,
        }),
      writeLines: (id: number, lines: RequisitionLinesPreview['lines']) =>
        post<RequisitionLinesWriteResult>(`/tools/purchase-requisitions/${id}/lines`, { lines }),
      // Link alla RDA in Dynamics (la prima volta lo chiede a Dynamics: ~30 s).
      link: (id: number) => post<{ url: string }>(`/tools/purchase-requisitions/${id}/link`),
    },
    certifications: {
      list: () => request<CertificationTicket[]>('/tools/certification-tickets'),
      sync: () => post<CertificationSyncResult>('/tools/certification-tickets/sync'),
      syncProgress: () => request<SyncProgress>('/tools/certification-tickets/sync/progress'),
    },
    cve: {
      list: () => request<CveIssue[]>('/tools/cve'),
      getSettings: () => request<CveSettings>('/tools/cve/settings'),
      updateSettings: (data: CveSettings) => put<CveSettings>('/tools/cve/settings', data),
      sync: () => post<CveSyncResult>('/tools/cve/sync'),
      syncProgress: () => request<SyncProgress>('/tools/cve/sync/progress'),
    },
    bugs: {
      list: () => request<BugIssue[]>('/tools/bugs'),
      getSettings: () => request<CveSettings>('/tools/bugs/settings'),
      updateSettings: (data: CveSettings) => put<CveSettings>('/tools/bugs/settings', data),
      sync: () => post<CveSyncResult>('/tools/bugs/sync'),
      syncProgress: () => request<SyncProgress>('/tools/bugs/sync/progress'),
    },
    timesheets: {
      week: (week: string) => request<TimesheetWeek>(`/tools/timesheets?week=${week}`),
      getSettings: () => request<TimesheetSettings>('/tools/timesheets/settings'),
      updateSettings: (data: TimesheetSettings) => put<TimesheetSettings>('/tools/timesheets/settings', data),
      setStatus: (week: string, timesheetIds: string[], status: 'Approved' | 'Rejected' | 'Pending') =>
        post<TimesheetStatusResult[]>(`/tools/timesheets/status?week=${week}`, { timesheet_ids: timesheetIds, status }),
    },
    commercialCoding: {
      list: () => request<CommercialCodingTicket[]>('/tools/commercial-coding'),
      sync: () => post<CommercialCodingSyncResult>('/tools/commercial-coding/sync'),
      getSettings: () => request<CommercialCodingSettings>('/tools/commercial-coding/settings'),
      updateSettings: (data: CommercialCodingSettings) =>
        put<CommercialCodingSettings>('/tools/commercial-coding/settings', data),
      syncProgress: () => request<SyncProgress>('/tools/commercial-coding/sync/progress'),
    },
    enhancements: {
      list: () => request<Enhancement[]>('/tools/enhancements'),
      sync: () => post<EnhancementsSyncResult>('/tools/enhancements/sync'),
      setIncrement: (id: number, incrementId: number | null) =>
        put<Enhancement>(`/tools/enhancements/${id}`, { increment_id: incrementId }),
      // Link o chiave Jira; '' = toglie.
      setJiraKey: (id: number, value: string) =>
        put<Enhancement>(`/tools/enhancements/${id}`, { manual_jira_key: value }),
      getSettings: () => request<EnhancementsSettings>('/tools/enhancements/settings'),
      updateSettings: (data: EnhancementsSettings) => put<EnhancementsSettings>('/tools/enhancements/settings', data),
      syncProgress: () => request<SyncProgress>('/tools/enhancements/sync/progress'),
    },
    shipping: {
      addresses: () => request<ShippingAddress[]>('/tools/shipping/addresses'),
      createAddress: (data: Omit<ShippingAddress, 'id'>) => post<ShippingAddress>('/tools/shipping/addresses', data),
      updateAddress: (id: number, data: Omit<ShippingAddress, 'id'>) =>
        put<ShippingAddress>(`/tools/shipping/addresses/${id}`, data),
      removeAddress: (id: number) => del(`/tools/shipping/addresses/${id}`),
      contacts: () => request<ShippingContact[]>('/tools/shipping/contacts'),
      createContact: (data: Omit<ShippingContact, 'id'>) => post<ShippingContact>('/tools/shipping/contacts', data),
      updateContact: (id: number, data: Omit<ShippingContact, 'id'>) =>
        put<ShippingContact>(`/tools/shipping/contacts/${id}`, data),
      removeContact: (id: number) => del(`/tools/shipping/contacts/${id}`),
      exportFile: (blocks: { text: string; style: string }[][]) =>
        downloadFile('/tools/shipping/export', undefined, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ blocks }),
        }),
    },
  },
  releases: {
    list: () => request<Release[]>('/releases'),
    update: (id: number, data: Partial<Omit<Release, 'id' | 'components'>>) => put<Release>(`/releases/${id}`, data),
    remove: (id: number) => del(`/releases/${id}`),
    reorder: (releaseIds: number[]) => post<void>('/releases/reorder', { release_ids: releaseIds }),
    createComponent: (releaseId: number) => post<ReleaseComponent>(`/releases/${releaseId}/components`, {}),
    updateComponent: (id: number, data: Partial<Omit<ReleaseComponent, 'id'>>) =>
      put<ReleaseComponent>(`/releases/components/${id}`, data),
    removeComponent: (id: number) => del(`/releases/components/${id}`),
    exportExcel: () => downloadFile('/releases/export'),
  },
  incrementComponents: {
    catalog: (projectId?: number) =>
      request<ComponentCatalogItem[]>(`/component-catalog${projectId != null ? `?project_id=${projectId}` : ''}`),
    createCatalogEntry: (data: { name: string; pn_family: string | null }) =>
      post<ComponentCatalogItem>('/component-catalog', data),
    list: (projectId: number) => request<IncrementComponent[]>(`/projects/${projectId}/components`),
    create: (projectId: number, name: string) => post<IncrementComponent>(`/projects/${projectId}/components`, { name }),
    update: (id: number, data: Partial<Omit<IncrementComponent, 'id' | 'pn_used_by'>>) =>
      put<IncrementComponent>(`/increment-components/${id}`, data),
    remove: (id: number) => del(`/increment-components/${id}`),
    release: (projectId: number) => request<Release | null>(`/projects/${projectId}/release`),
    syncRelease: (projectId: number) => post<Release>(`/projects/${projectId}/release/sync`),
  },
  settings: {
    get: () => request<AppSettings>('/settings'),
    update: (data: AppSettingsUpdate) => put<AppSettings>('/settings', data),
    test: (data: AppSettingsUpdate) => post<TestConnectionResult>('/settings/test', data),
  },
}
