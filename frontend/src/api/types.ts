// Giorni non lavorativi del team (ferie, malattia, chiusure), estremi
// compresi: la pianificazione del Backlog li salta come i weekend.
export type NonWorkingDay = {
  id: number
  project_id: number
  start_date: string
  end_date: string
  description: string | null
}

export type Phase = {
  id: number
  project_id: number
  name: string
  // Originale (baseline), pianificata aggiornata (quella che vale ora) ed
  // effettiva; changes = storico dei cambi della pianificata aggiornata.
  original_date: string | null
  planned_date: string | null
  actual_date: string | null
  order: number
  notes: string | null
  changes: PhaseDateChange[]
}

export type PhaseDateChange = {
  id: number
  old_date: string | null
  new_date: string | null
  changed_at: string
}

export type IncrementBudgetLine = {
  id: number
  increment_id: number
  category_name: string
  is_hours: boolean
  order: number
}

export type IncrementSnapshotValue = {
  id: number
  budget_line_id: number
  budget_value: number
  actual_value: number
  // Ripartizione dell'Actual (voci in ore: Project Management, Develop,
  // ...): se presente, actual_value ne e' la somma, calcolata dal backend.
  entries: IncrementSnapshotValueEntry[]
  // Voci di spesa lette dalle RDA: le RDA che compongono l'Actual.
  requisitions: {
    number: string
    name: string | null
    status: string | null
    // ID progetto Dynamics (es. PTIH-PT13-004): il suffisso decide la voce.
    project_id?: string | null
    amount: number
  }[]
}

export type IncrementSnapshotValueEntry = {
  id: number
  name: string
  hours: number
  // Ore per persona rendicontate su Wrike dallo snapshot precedente (vuoto
  // se lo snapshot non e' stato letto da Wrike).
  people: { name: string; hours: number }[]
}

// Lettura delle ore da Wrike: snapshot aggiornato, oppure (struttura dei task
// non riconosciuta) il totale trovato, senza aver scritto nulla.
// Nodo dell'albero Wrike della pagina "Project" di un progetto.
export type WrikeTask = {
  wrike_id: string
  parent_wrike_id: string | null
  kind: 'folder' | 'task'
  title: string
  status: string | null
  status_group: string | null
  color: string | null
  start: string | null
  due: string | null
  duration_days: number | null
  effort_hours: number | null
  time_spent_hours: number | null
  assignees: string | null
  permalink: string | null
  position: number
  synced_at: string
}

export type WrikeTaskSyncResult = { title: string | null; folders: number; tasks: number }

export type WrikeReadResult = {
  snapshot: IncrementSnapshot | null
  unrecognized: {
    folder_title: string | null
    total_hours: number
    top_tasks: { title: string; hours: number }[]
  } | null
  total_only: boolean
}

export type IncrementSnapshot = {
  id: number
  increment_id: number
  snapshot_date: string
  note: string | null
  values: IncrementSnapshotValue[]
  // Actual ore dei sotto-progetti del progetto (cumulativo ad oggi): solo
  // quelli gia' inseriti, chi manca vale 0.
  sub_values: { sub_project_id: number; actual_hours: number }[]
}

// Calcolatore ore progetto: una tipologia di risorsa ("DEV") con quante
// risorse lavorano sul progetto e quante ore effettive al giorno ciascuna.
export type IncrementResourceType = {
  id: number
  increment_id: number
  name: string
  resource_count: number
  hours_per_day: number
  // Reparto DEV del file di budget e societa' delle risorse stimate.
  department: string | null
  company: Company
  order: number
  // Persone della tipologia (composizione del team di progetto): se ce ne
  // sono, le ore della tipologia sono la somma delle loro.
  members: TeamMember[]
}

// Una persona del team, con le ore disponibili al giorno e le ferie.
export type TeamMember = {
  id: number
  resource_type_id: number
  name: string
  hours_per_day: number
  company: Company
  // Quota del tempo dedicata al progetto (100 = tempo pieno): le ore della
  // persona e gli FTE della tipologia ne tengono conto.
  fte_percent: number
  order: number
  absences: MemberAbsence[]
}

// Societa' delle ore nel file di budget.
export type Company = 'SpA' | 'SA' | 'TPM'

export type AbsenceKind = 'Ferie' | 'Malattia' | 'Altro'

// Team del Carico team: ruoli con le persone (nome = assegnatario Jira), le
// loro ore al giorno e le assenze.
export type TeamAbsence = {
  id: number
  start_date: string
  end_date: string
  kind: AbsenceKind
  note: string | null
}

export type TeamResource = {
  id: number
  role_id: number
  name: string
  hours_per_day: number
  order: number
  absences: TeamAbsence[]
}

// Assenze del Team per nome normalizzato (vedi teamKey), nel Capacity Planner.
export type TeamAbsencesByName = Record<string, TeamAbsence[]>

export type TeamRole = {
  id: number
  name: string
  order: number
  resources: TeamResource[]
}

// Assenza di una persona: dal primo all'ultimo giorno compresi (ISO
// yyyy-mm-dd). Il tipo e' solo informativo: tutte tolgono ore.
export type MemberAbsence = {
  id: number
  member_id: number
  start_date: string
  end_date: string
  kind: AbsenceKind
  note: string | null
}

export type HoursCalculator = {
  // null = non impostata: si usa la data corrispondente del progetto.
  start_date: string | null
  end_date: string | null
  vacation_days: number
  // Fattore correttivo (%) delle ore del team: 100 = nessuna correzione.
  correction_percent: number
  resource_types: IncrementResourceType[]
  // Assenze delle persone del Team del Carico team, per nome (vedi teamKey).
  team_absences?: TeamAbsencesByName
  // Nomi delle persone del Team, proposti aggiungendo una persona.
  team_people?: string[]
}

// Dettaglio budget ore progetto: le ore per tipologia di risorsa copiate dal
// calcolatore ("Aggiorna ore progetto") e le colonne di revisione.
// Dettaglio budget ore progetto: una riga per tipologia e societa'.
export type HoursDetailRow = {
  id: number
  name: string
  department: string | null
  company: Company
  resource_count: number
  hours: number
}

export type HoursDetail = {
  rows: HoursDetailRow[]
  // Budget congelato il (null = non congelato).
  frozen_at: string | null
}

// Riga materiali: costo = costo unitario x unita' per modulo x moduli.
export type MaterialFields = {
  category: string
  section: string | null
  description: string
  unit_cost: number
  units: number
  modules: number
  amount: number
}

export type BudgetCatalog = {
  departments: { code: string; name: string }[]
  companies: Company[]
  categories: string[]
  sections: string[]
  categories_without_sections: string[]
}

export type BudgetReviewHours = {
  id: number
  department: string
  description: string
  spa: number
  sa: number
  tpm: number
}

export type BudgetReviewMaterial = MaterialFields & { id: number }

export type BudgetReview = {
  id: number
  name: string
  review_date: string | null
  note: string | null
  order: number
  hours_items: BudgetReviewHours[]
  material_items: BudgetReviewMaterial[]
}

export type ImplementedByTask = {
  key: string
  summary: string | null
  fix_version: string | null
}

// 'medium_change' solo negli increment Medium Change (vedi lib/activityPhases).
export type ActivityPhase = 'execution' | 'deployment' | 'release' | 'medium_change'

export type BacklogItem = {
  id: number
  project_id: number
  jira_key: string
  priority_order: number
  summary: string | null
  dev_effort_hours: number | null
  impacts_on: string | null
  // Assegnatario Jira (nome visualizzato); null se non assegnata.
  assignee: string | null
  issue_type: string | null
  jira_status: string | null
  labels: string | null
  parent_key: string | null
  parent_summary: string | null
  implemented_by_json: string | null
  last_synced_at: string | null
  // Quando la sync non ha piu' trovato l'item nella JQL; null = nel backlog.
  archived_at: string | null
  ready_for_refinement: boolean
  in_scope: boolean
  included_in_codefreeze: boolean
  // Attivita' di servizio: fuori dal code freeze ma visibile in tabella e
  // nel Gantt, fuori dalla cascata. Implica included_in_codefreeze=false.
  is_activity: boolean
  // Fase a cui serve l'attivita' di servizio (entro cui va fatta); null per
  // un item normale. Valorizzata se e solo se is_activity.
  activity_phase: ActivityPhase | null
  // Sviluppato entro il code freeze, chiusura posticipata: giorno di fine
  // sviluppo e fase entro cui si chiude; riaperto (segno tolto) dopo il code
  // freeze, es. per un bug dai system test.
  code_complete_on: string | null
  closure_phase: ActivityPhase | null
  reopened_after_freeze_on: string | null
  // Presentazione degli scenari collegata a mano (percorso di un file o
  // URL); se manca vale quella trovata nella cartella Scenarios.
  scenarios_link: string | null
  planned: boolean
  planned_duration_days: number | null
  dev_estimate_hours: number | null
  test_estimate_hours: number | null
  planned_hours: number | null
  planned_start: string | null
  expected_finish: string | null
  actual_start: string | null
  actual_finish: string | null
  logged_hours: number | null
  refinement_date: string | null
  ta_date: string | null
  notes: string | null
  // Gruppo scelto a mano (null = quello dello Scope, vedi lib/scopeDiff scopeGroupsByKey).
  summary_group: string | null
  progetto_id: number | null
  // Chiavi Jira dei predecessori, separate da virgola (vedi lib/scheduling.ts).
  predecessors: string | null
  // Fase dell'increment a cui e' collegata una milestone (ne prende la data).
  milestone_phase_id: number | null
  // Baseline (date originali), fissata col pulsante "Fissa baseline".
  baseline_start: string | null
  baseline_finish: string | null
  status: 'To Do' | 'In Progress' | 'Done'
}

export type SyncResult = {
  created: number
  updated: number
  removed: number
  // Backlog: item archiviati tornati perche' rientrati nella JQL.
  restored: number
  total_matched: number
  errors: string[]
  // Complaints: Case trovati in Salesforce (null = lettura non fatta).
  salesforce_matched?: number | null
  // Backlog: cosa e' cambiato con questa sync, issue per issue.
  changes?: SyncItemChange[]
}

export type SyncItemChange = {
  jira_key: string
  summary: string | null
  issue_type: string | null
  // new = nuova, updated = modificata, restored = rientrata dall'archivio,
  // removed = archiviata (non piu' nella JQL).
  kind: 'new' | 'updated' | 'restored' | 'removed'
  changes: { field: string; old: string | null; new: string | null }[]
}

// Una cartella dell'increment (es. quella dei documenti delle review): null
// se non impostata; folder_exists se c'e' davvero su file system.
export type FolderStatus = {
  folder: string | null
  folder_exists: boolean
}

// Documento PPR della cartella review proposto nel popup come documento
// precedente: info se e' del tipo giusto, altrimenti error col motivo.
export type PprCandidate = {
  filename: string
  modified: string
  info: PprInspection | null
  error: string | null
}

// Presentazioni degli scenari delle Story nella cartella Scenarios
// dell'increment: files va da chiave Jira a nome del file pptx.
export type ScenariosStatus = {
  folder: string | null
  folder_exists: boolean
  files: Record<string, string>
}

// Avanzamento della sync Backlog in corso (vedi SyncProgress nel backend).
export type SyncProgress = {
  phase:
    | 'idle'
    | 'search'
    | 'changelog'
    | 'details'
    | 'saving'
    | 'salesforce'
    | 'tickets'
    | 'requisitions'
    | 'enhancements'
    | 'lines'
    | 'link'
  done: number
  total: number
}

export type Snapshot = {
  id: number
  project_id: number
  snapshot_date: string
  actual_hours: number | null
  logged_hours: number | null
  pbi_total: number | null
  pbi_done: number | null
  note: string | null
}

// Esito delle JQL dei PBI Done (keys null = JQL non impostata).
export type DoneJqlResult = { keys: string[] | null; jql: string | null; source: 'increment' | 'default' | null }
export type DoneJqlDefaults = { planned_done_jql: string | null; unplanned_done_jql: string | null }
export type DoneCounts = { planned: DoneJqlResult; unplanned: DoneJqlResult }

export type ForecastSimulation = {
  id: number
  project_id: number
  note: string | null
  simulation_date: string | null
  pbi_remaining: number | null
  pbi_done: number | null
  planned_pbi_done: number | null
  unplanned_pbi_done: number | null
  planned_pbi_keys: string | null
  unplanned_pbi_keys: string | null
  traditional_forecasting: string | null
  code_freeze_deadline: string | null
  completion_likelihood: number | null
  completion_date_85pct: string | null
  pbi_completed_by_deadline_85pct: number | null
  completion_date_85pct_with_holidays: string | null
  // JSON dei parametri Monte Carlo usati per le previsioni (vedi
  // lib/forecastParams): null per le righe inserite a mano.
  mc_params: string | null
}

export type Project = {
  id: number
  code: string
  name: string
  // PBI in scope del backlog per stato (popup del Gantt della Dashboard).
  backlog_counts?: { total: number; done: number; in_progress: number; to_do: number } | null
  status: string
  scope: string | null
  scope_narrative: string | null
  start_date: string | null
  code_freeze_date: string | null
  planned_finish_date: string | null
  // Fasi che danno Project start, Code freeze e Planned finish (le date qui
  // sopra ne sono la copia); null = nessuna, data vuota.
  start_phase_id: number | null
  code_freeze_phase_id: number | null
  finish_phase_id: number | null
  // Spostando una fase propone di spostare le successive che finirebbero
  // prima (e avvisa se la fase andrebbe prima della precedente).
  keep_phase_order: boolean
  // Full Review o Medium Change: decide le fasi delle attivita' per Release
  // e della chiusura dei PBI sviluppati (si cambia da Modifica increment).
  review_type: PhaseTemplate
  // JQL dei Planned/Unplanned PBI Done del Forecasting ({inizio_sviluppi} =
  // Inizio sviluppi effettivo); null = criterio delle label.
  planned_done_jql: string | null
  unplanned_done_jql: string | null
  dev_start_date: string | null
  jira_jql: string | null
  change_order_url: string | null
  change_order_label: string | null
  // Impatto Software del CO gia' dichiarato (Involved); null = non si sa.
  co_software_involved: boolean | null
  co_status: string | null
  co_status_checked_at: string | null
  // Percorsi delle cartelle (create a mano su file system) per gli scenari
  // delle Story e per i documenti delle review.
  scenarios_folder: string | null
  review_documents_folder: string | null
  is_current: boolean
  // Data di rilascio: valorizzata = increment "Rilasciato".
  release_date: string | null
  // Posizione nel Gantt della Dashboard generale in ordinamento Manuale
  // (null = mai riordinato a mano).
  gantt_order: number | null
  // Fissato nella sidebar (📌 dalla pagina elenco).
  sidebar_pinned: boolean
  // Scope congelato (sola lettura: si congela con api.projects.freezeScope).
  scope_frozen_at: string | null
  scope_frozen_by: string | null
  created_at: string
  updated_at: string
}

// Registro dello Scope congelato: freeze, modifiche dopo il freeze (con lo
// Scope prima e dopo) e scongelamento.
export type ScopeRevision = {
  id: number
  kind: 'freeze' | 'change' | 'unfreeze'
  previous_html: string | null
  html: string | null
  note: string | null
  user_name: string | null
  created_at: string
}

export type ScopeHistory = {
  frozen_at: string | null
  frozen_by: string | null
  baseline: string | null
  // Dalla piu' recente.
  revisions: ScopeRevision[]
}

// Sotto-progetto di un progetto, con un suo budget ore: si collega a un
// increment per conto suo, per i progetti che non vanno per intero su un
// solo increment (es. una maintenance divisa tra piu' increment).
export type SubProject = {
  id: number
  increment_id: number
  // Codice del progetto di cui fa parte (es. "PTIH-MA26").
  increment_code: string
  name: string
  budget_hours: number
  // Ore usate: l'Actual nell'ultimo snapshot dello Storico del progetto.
  actual_hours: number
  // Increment (Project) su cui rendiconta le ore, se collegato.
  project_id: number | null
  order: number
}

export type Increment = {
  id: number
  code: string
  notes: string | null
  start_date: string | null
  end_date: string | null
  estimated_budget_hours: number
  estimated_budget_material: number
  // Increment (Project) a cui il progetto e' collegato per intero; null
  // anche quando e' collegato tramite i sotto-progetti.
  project_id: number | null
  // Budget congelato il (null = non ancora congelato).
  budget_frozen_at: string | null
  budget_corrected_at: string | null
  // Fissato nella sidebar (📌 dalla pagina elenco).
  sidebar_pinned: boolean
  // Link della cartella/progetto Wrike da cui gli snapshot leggono le ore.
  wrike_url: string | null
  created_at: string
  updated_at: string
  sub_projects: SubProject[]
}

export type ProjectDetail = Project & {
  phases: Phase[]
  // Progetti (budget/rendicontazione) collegati a questo rilascio: un
  // rilascio puo' averne piu' di uno (vedi Increment.project_id).
  progetti: Increment[]
  // Sotto-progetti collegati a questo rilascio, di progetti non collegati
  // per intero.
  sub_projects: SubProject[]
}

export type IncrementDetail = Increment & {
  // Il rilascio (Project) a cui questo progetto rendiconta le ore, se
  // assegnato: un progetto appartiene al massimo a un Project.
  project: Project | null
  backlog_total: number
  backlog_in_scope: number
  backlog_done: number
  percent_complete: number
  budget_hours_total: number
  budget_material_total: number
  logged_hours_total: number
  actual_material_total: number
  dev_logged_hours_total: number
  percent_budget_used: number
  percent_material_used: number
  budget_lines: IncrementBudgetLine[]
  snapshots: IncrementSnapshot[]
}

export type DocumentRevisionMeta = {
  next_version: number
  last_revision_text: string
}

// Popup della Regression Analysis: versioni di TIH-DI e TIH-UN per la
// colonna E e Story figlie di una User Need nuova dell'increment.
export type RegressionAnalysisMeta = DocumentRevisionMeta & {
  di_version: number | null
  un_version: number | null
  new_user_needs: string[]
  stories_with_new_user_needs: string[]
  user_needs_error: string | null
  rr_last_version: number | null
  bug_count: number
}

export type ImpactVersions = { di_version: number | null; un_version: number | null; rr_version: number | null }

export type ReleaseComponent = {
  id: number
  pn: string | null
  component: string | null
  fix_version: string | null
  abbreviation: string | null
  artifactory_url: string | null
  detail: string | null
  note: string | null
}

export type ComponentCatalogItem = {
  name: string
  pn_family: string | null
  next_pn: string | null
}

// Target Software del Change Order (un PN) con le righe Data Collection.
export type ChangeOrderTarget = {
  pn: string
  family: string | null
  change_reason: string
  rows: { bom_level: number; old_code: string | null; new_code: string; code_description: string | null }[]
  warnings: string[]
}

// Avanzamento dell'automazione del CO nella finestra di Chrome.
export type ChangeOrderStatus = {
  running: boolean
  project_id?: number
  action?: 'open-software' | 'fill-target'
  pn?: string | null
  phase?: string
  message?: string
  waiting_user?: boolean
  rows_total?: number
  rows_done?: number
  error?: string
  events?: { at: string; text: string }[]
  updated_at?: string
}

export type IncrementComponent = {
  id: number
  name: string
  pn: string | null
  fix_version: string | null
  abbreviation: string | null
  artifactory_url: string | null
  detail: string | null
  note: string | null
  pn_used_by: string[]
}

// Release Notice (Documents > Release to Market).
export type ReleaseNoticeComponent = { pn: string; name: string; code: string }

export type ReleaseNoticeMeta = {
  subject: string
  components: ReleaseNoticeComponent[]
  change_order_label: string | null
  change_order_url: string | null
  has_scope_narrative: boolean
  warnings: string[]
  template: ReleaseNoticeTemplateInfo
}

// Valori di esempio per i campi vuoti (backend routers/suggestions.py).
export type Suggestions = {
  source: string | null
  team_sw_base_jql: string | null
  team_embedded_base_jql: string | null
  complaints_base_jql: string | null
  // Con "{code}" al posto del codice dell'increment.
  increment_jql_template: string | null
}

export type ReleaseNoticeTemplateInfo = {
  // true = template caricato dall'utente, false = quello predefinito.
  custom: boolean
  updated_at: string | null
  unknown_placeholders: string[]
  placeholders: { token: string; description: string }[]
}

export type ReleaseNoticeRequest = {
  components: ReleaseNoticeComponent[]
  pn_links: Record<string, string>
  change_order_label: string | null
  change_order_url: string | null
  compatibility_matrix_url: string | null
  note: string | null
}

export type ReleaseNoticeHtml = { subject: string; html: string; text: string }

export type Release = {
  id: number
  ptih_code: string | null
  increment_code: string | null
  objective: string | null
  start_date: string | null
  expected_release_date: string | null
  actual_release_date: string | null
  change_order: string | null
  process: string | null
  components: ReleaseComponent[]
  // Increment dell'app: le date vengono da li' (sola lettura in Releases).
  project_id: number | null
  // Scopo discorsivo dell'increment (HTML): se c'e' fa da Scopo, sola lettura.
  scope_narrative: string | null
}

export type IncrementRequirement = {
  key: string
  summary: string
  status: string
  components: string[]
  labels: string[]
  reason: string
}

// Story o User Need con la fix version dell'increment: quelle che vanno nel
// documento e quelle lasciate fuori.
export type IncrementRequirements = {
  included: IncrementRequirement[]
  left_out: IncrementRequirement[]
}

export type RequirementCheckItem = {
  key: string
  summary: string
  status: string
  category: string
  expanded_by: string[]
  current_increment: boolean
}

// Confronto tra un foglio di requisiti di un documento ("User Needs" o
// "Design Input - Stories") e le issue corrispondenti su Jira.
export type RequirementsCheck = {
  jira_project: string
  document_count: number
  jira_valid_count: number
  jira_obsolete_count: number
  missing: RequirementCheckItem[]
  obsolete_in_document: RequirementCheckItem[]
  not_done_in_document: RequirementCheckItem[]
  wrong_category_in_document: RequirementCheckItem[]
  unknown_in_document: string[]
  repeated_in_document: string[]
}

export type PprDeliverable = {
  row: number
  name: string
  included: boolean
  filename: string
  notes: string
}

export type PprDocumentMeta = DocumentRevisionMeta & {
  deliverables: PprDeliverable[]
}

// Documento PPR caricato nel popup: "previous" = ultima versione dello
// stesso documento, "previous_phase" = ultimo documento della fase precedente.
export type PprFileRole = 'previous' | 'previous_phase'

// Documento atteso a una review (Deliverable Check del template MOD-PPR).
// Voce del Budget materiali di un progetto.
// Voce del Budget materiali (bozza) di un progetto.
export type MaterialCost = MaterialFields & { id: number }

// Dettaglio materiali progetto: le voci copiate con "Aggiorna materiali progetto".
export interface MaterialBudget {
  rows: MaterialFields[]
  published_at: string | null
  frozen_at: string | null
}

export interface PprReviewDeliverable {
  name: string
  requirement: string | null
  owner: string | null
}

export type PprInspection = {
  title: string
  last_version: number | null
  // Solo Design Input e User Needs.
  last_author?: string | null
  last_description: string | null
  // Solo per l'ultimo Planning: i Deliverable Check gia' compilati.
  deliverables: PprDeliverable[] | null
  // Documento col vecchio template: se ne usano solo versione e history.
  old_template: boolean
}

export type DashboardMetrics = {
  backlog_total: number
  backlog_in_scope: number
  backlog_done: number
  percent_complete: number
  logged_hours_total: number
  dev_logged_hours_total: number
  // Somma dei budget ore dei progetti collegati (0 se non ce ne sono) e
  // quota gia' consumata dalle ore usate (null senza budget).
  budget_hours_total: number
  percent_budget_used: number | null
  percent_time_elapsed: number | null
  spi: number | null
  // 'progetti': somma delle ore usate dei progetti e sotto-progetti collegati;
  // 'backlog': ore Jira (nessun progetto collegato).
  logged_hours_source: 'backlog' | 'progetti'
  phases: Phase[]
  // Completamento nel tempo dalle Fine effettive dei PBI del code freeze.
  completion_history: { date: string; done: number; total: number; percent: number }[]
  // Ore usate nel tempo dagli Storici dei progetti collegati.
  hours_history: { date: string; hours: number }[]
  // PBI del code freeze sviluppati ma non ancora chiusi, e riaperti dopo il
  // code freeze.
  backlog_developed: DevelopedItem[]
  reopened_after_freeze: DevelopedItem[]
}

export interface DevelopedItem {
  jira_key: string
  summary: string | null
  status: string
  closure_phase: ActivityPhase | null
  code_complete_on: string | null
  reopened_after_freeze_on: string | null
}

// Team a cui sono assegnati i PBI: JQL base diversa (issuetype/label) per
// ciascuno, configurata in Configurazione - vedi AppSettings.team_*_base_jql.
export type Team = 'sw' | 'embedded'

export type PbiDoneCount = {
  issue_type: string
  count: number
}

// Finestra del grafico Metriche: ultimi 365 giorni o i 365 precedenti.
export type OverviewPeriod = 'current' | 'previous'

// Fasi iniziali di un nuovo increment: tutte le review o solo il code
// freeze e la review di Medium Change (che vale come rilascio).
export type PhaseTemplate = 'full_review' | 'medium_change'

export type OverviewMetrics = {
  done_last_12_months: PbiDoneCount[]
  done_last_12_months_total: number
  story_enhancement_count: number
  bug_complaint_count: number
  bug_cve_count: number
  error: string | null
}

export type CycleTimePoint = {
  key: string
  issue_type: string
  finish_date: string
  cycle_time_days: number
  is_cve: boolean
}

export type BugsOpenedMonth = {
  month: string
  complaint: number
  non_complaint: number
  cve: number
}

export type BugStatusCount = {
  status: string
  count: number
}

export type BugsOpenedMetrics = {
  months: BugsOpenedMonth[]
  by_status: BugStatusCount[]
  error: string | null
}

// PBI in lavorazione adesso, con la data di inizio (grafico Flusso).
export type WipMetrics = {
  in_progress: { key: string; issue_type: string; start_date: string; is_cve: boolean }[]
  error: string | null
}

// PBI chiusi di un increment (fix version Jira), per tipo.
export type DoneByIncrement = {
  version: string
  released: boolean
  release_date: string | null
  // Increment dell'app con quel codice, se c'e'.
  project_id: number | null
  project_name: string | null
  story: number
  // Bug non Complaint e non CVE.
  bug: number
  bug_complaint: number
  bug_cve: number
  activity: number
}

export type DoneByIncrementMetrics = {
  increments: DoneByIncrement[]
  error: string | null
}

export type CycleTimeMetrics = {
  points: CycleTimePoint[]
  p50: number | null
  p85: number | null
  p95: number | null
  error: string | null
  // Quando i dati sono stati estratti da Jira (UTC, senza fuso: vedi
  // parseBackendDateTime).
  fetched_at: string | null
  // null = da Jira; altrimenti il nome del file pre-elaborato caricato.
  source?: string | null
  // Da che data i dati sono completi (inizio estrazione / prima chiusura).
  data_from?: string | null
  // Solo da file CSV: issue iniziate e non chiuse (WIP del grafico Flusso).
  in_progress?: { key: string; issue_type: string; start_date: string; is_cve: boolean }[]
}

export type AppSettings = {
  jira_base_url: string | null
  jira_email: string | null
  jira_api_token_set: boolean
  jira_api_token_preview: string | null
  // Jira non la espone via API: inserita a mano, solo per l'avviso in UI.
  jira_api_token_expires_at: string | null
  // JQL base (project/issuetype/label, senza status/finestra temporale ne'
  // AND finale, aggiunti dal backend) per i grafici della Dashboard
  // generale (Metriche, Cycle Time, Throughput), una per team.
  team_sw_base_jql: string | null
  team_embedded_base_jql: string | null
}

export type AppSettingsUpdate = {
  jira_base_url?: string | null
  jira_email?: string | null
  // Vuoto/omesso = lascia invariato il token esistente lato backend.
  jira_api_token?: string
  jira_api_token_expires_at?: string | null
  team_sw_base_jql?: string | null
  team_embedded_base_jql?: string | null
}

export type TestConnectionResult = {
  ok: boolean
  message: string
}

// Snapshot della Dashboard generale: i dati dei grafici Jira di entrambi i
// team congelati in un giorno preciso (vedi models.DashboardSnapshot).
export type DashboardSnapshotTeamData = {
  overview_current: OverviewMetrics
  overview_previous: OverviewMetrics
  cycle_time: CycleTimeMetrics
  bugs_opened: BugsOpenedMetrics
  // Assente negli snapshot creati prima del grafico.
  done_by_increment?: DoneByIncrementMetrics | null
  // Assente negli snapshot creati prima del grafico Flusso.
  wip?: WipMetrics | null
}

export type DashboardSnapshotSummary = {
  id: number
  snapshot_date: string
  created_at: string
  note: string | null
  has_errors: boolean
}

export type DashboardSnapshotDetail = DashboardSnapshotSummary & {
  teams: Partial<Record<Team, DashboardSnapshotTeamData>>
}

export type SalesforceStatus = 'Aperto' | 'Chiuso'

// Un complaint: Bug Jira nato da un case Salesforce (vedi models.Complaint).
// Sezione Disallineamenti dei Complaints (Jira <-> Salesforce).
export type MismatchComplaint = {
  jira_key: string
  summary: string | null
  jira_status: string | null
  jira_created: string | null
  salesforce_case_number: string | null
  legacy_ax: boolean
}

export type MismatchLink = {
  complaint: MismatchComplaint
  sf_record_id: string
  sf_case_number: string | null
  sf_status: string | null
  sf_jira_key: string | null
  sf_closed: boolean
}

export type MismatchCaseReason = 'no_jira_key' | 'other_project' | 'not_a_complaint' | 'linked_elsewhere'

export type MismatchCase = {
  record_id: string
  case_number: string | null
  status: string | null
  is_closed: boolean | null
  account: string | null
  created: string | null
  jira_key: string | null
  reason: MismatchCaseReason
}

export type ComplaintMismatches = {
  synced_at: string | null
  scope: string
  scope_cases: number
  complaints_without_case: MismatchComplaint[]
  cases_without_complaint: MismatchCase[]
  wrong_jira_link: MismatchLink[]
  status_mismatch: MismatchLink[]
}

export type Complaint = {
  id: number
  jira_key: string
  summary: string | null
  jira_status: string | null
  // Campo Jira "Fix versions": piu' d'una separate da ", "; null se non
  // valorizzato.
  fix_versions: string | null
  // Campo Jira "Severity" (High/Medium/Low); null se non valorizzato.
  severity: string | null
  // Campo Jira "Rejection Reason" (perche' il bug e' stato rifiutato).
  rejection_reason: string | null
  jira_created: string | null
  // Data di chiusura su Jira (stato Done, Rejected...); null se ancora aperto.
  jira_resolved: string | null
  labels: string | null
  // Label di architettura (Legacy/NA5/NA6/NA7); piu' d'una separate da ", ".
  architecture: string | null
  // true = impostata a mano, la sync non la ricalcola dalle label Jira.
  architecture_manual: boolean
  salesforce_case_number: string | null
  salesforce_case_id: string | null
  // Aperto/Chiuso: segue il Case Salesforce se trovato (IsClosed), se no
  // gestito a mano.
  salesforce_status: SalesforceStatus
  customer_site: string | null
  // true = corretto a mano, la sync non lo ricalcola dalle label Jira.
  customer_site_manual: boolean
  // Activity Jira con i dettagli del TSB che risolve il bug (link "relates
  // to" con TSB nel summary).
  tsb_activities: { key: string; summary: string; status: string | null }[]
  last_synced_at: string | null
  // Dal Case Salesforce (letti dopo la sync Jira); null se il Case non e'
  // stato trovato.
  sf_record_id: string | null
  sf_status: string | null
  sf_account: string | null
  sf_inpeco_priority: string | null
  sf_customer_impact: string | null
  sf_safety: string | null
  sf_severity: string | null
  sf_synced_at: string | null
}

export type ComplaintsSettings = {
  base_jql: string
}

// Tool RDA: link (personale) all'elenco delle RDA in Dynamics 365.
export type RequisitionSettings = { list_url: string; default_url?: string }
export type RequisitionSyncResult = CertificationSyncResult & { account: string | null }

// Tool RDA: una richiesta di acquisto preparata dall'utente in Dynamics 365.
export type RequisitionLine = {
  line: number | null
  status: string | null
  product: string | null
  description: string | null
  item_number: string | null
  category: string | null
  quantity: number | null
  unit: string | null
  price: number | null
  amount: number | null
  currency: string | null
  vendor_account: string | null
  vendor_name: string | null
  project_id: string | null
  requested_date: string | null
}

export type PurchaseRequisition = {
  id: number
  number: string
  name: string | null
  // Draft, InReview, Approved, Rejected, Cancelled, Closed.
  status: string | null
  project_id: string | null
  legal_entity: string | null
  purpose: string | null
  justification_code: string | null
  justification: string | null
  date: string | null
  requested_date: string | null
  on_hold: boolean
  on_hold_explanation: string | null
  lines: RequisitionLine[]
  // Flusso di approvazione: approvatori (Pending = in carico, Completed =
  // approvato), chi ha in carico la RDA e l'ultima azione (data/ora locale
  // e utente; letta solo per le RDA col flusso in corso).
  approvers: { name: string; status: string | null }[]
  in_charge: string[]
  last_action_at: string | null
  last_action_by: string | null
  synced_at: string | null
  // Link alla RDA in Dynamics (chiesto a Dynamics la prima volta).
  dynamics_url: string | null
}

// Riga dell'Excel "Righe RDA" letta e controllata dal backend.
export type RequisitionExcelLine = {
  row: number
  category: string | null
  product: string | null
  quantity: number | null
  unit: string | null
  price: number | null
  currency: string
  vendor: string | null
  requested_date: string | null
  errors: string[]
}

export type RequisitionLinesPreview = {
  lines: RequisitionExcelLine[]
  valid: number
  total: number
  vendor_names: Record<string, string>
}

export type RequisitionLinesWriteResult = {
  results: { row: number; ok: boolean; line: number | null; error: string | null }[]
  requisition: PurchaseRequisition
}

// Tool Ticket certificazioni: un ticket del portale Product Certification.
export type CertificationTicket = {
  id: number
  ticket_id: number
  display_id: string | null
  subject: string | null
  status: string | null
  created_at: string | null
  assigned_to: string | null
  stage: string | null
  // Campi della richiesta e del ticket, come nel portale: {etichetta: valore}.
  item: Record<string, string | null>
  ticket: Record<string, string | null>
  replies: number
  synced_at: string | null
  url: string
}

export type CertificationSyncResult = { created: number; updated: number; removed: number; total: number }

// Tool CVE: un bug Jira di sicurezza letto dalla JQL del tool.
export type CveIssue = {
  id: number
  jira_key: string
  summary: string | null
  cve_ids: string[]
  package: string | null
  status: string | null
  status_category: string | null
  priority: string | null
  severity: string | null
  cvss_base: number | null
  cvss_inpeco: number | null
  discovered_in: string | null
  fix_versions: string[]
  labels: string[]
  components: string[]
  assignee: string | null
  rejection_reason: string | null
  created: string | null
  updated: string | null
  resolved: string | null
  // Ultimo passaggio a Confirmed in Jira (UTC): base delle scadenze.
  confirmed_at: string | null
  synced_at: string | null
}

export type CveSettings = { jql: string; is_default?: boolean }

export type CveSyncResult = { created: number; updated: number; removed: number; total: number }

// Tool Bug: un bug Jira letto dalla JQL del tool (is_cve: dalla pipeline
// delle vulnerabilita', nascosto di default).
export type BugIssue = {
  id: number
  jira_key: string
  summary: string | null
  status: string | null
  status_category: string | null
  severity: string | null
  discovered_in: string | null
  fix_versions: string[]
  labels: string[]
  components: string[]
  assignee: string | null
  reporter: string | null
  is_cve: boolean
  created: string | null
  updated: string | null
  resolved: string | null
  synced_at: string | null
}

// Tool Commercial Coding: un ticket della lista SharePoint "Tickets" (sito Development).
export type CommercialCodingTicket = {
  id: number
  item_id: number
  description: string | null
  vendor: string | null
  vendor_code: string | null
  family: string | null
  status: string | null
  final_coding: string | null
  change_reason: string | null
  certification_ticket: string | null
  department: string | null
  agent: string | null
  author: string | null
  has_attachments: boolean
  // Dati tecnici dell'articolo (temperature, umidita'...): {etichetta: valore}.
  details: Record<string, string | null>
  created_at: string | null
  modified_at: string | null
  synced_at: string | null
  url: string
  certification_url: string | null
}

// Tool Enhancements: un Enhancement (Opportunity) di una list view Salesforce.
export type EnhancementJiraMatch = {
  key: string
  // Increment (UI) nel cui backlog c'e' la issue; null = non nel backlog.
  increment_id: number | null
  increment_code: string | null
  summary: string | null
  jira_status: string | null
  fix_versions: string[]
  // La issue esiste su Jira (ultima sync); null = non ancora verificata.
  found: boolean | null
}

export type Enhancement = {
  id: number
  sf_id: string
  request_id: string | null
  name: string | null
  stage: string | null
  priority: string | null
  enhancement_type: string | null
  source: string | null
  product_line: string | null
  target_release: string | null
  expected_due_date: string | null
  release_date: string | null
  short_description: string | null
  accounts: string | null
  cases: string | null
  is_closed: boolean
  sf_owner: string | null
  created_by: string | null
  // Valore del campo Salesforce con l'ID Jira (quando esistera').
  jira_key: string | null
  jira: EnhancementJiraMatch[]
  // Origine delle chiavi Jira: campo Salesforce o nome dell'enhancement.
  jira_source: 'salesforce' | 'manual' | 'name' | null
  // ID Jira inserito a mano (vince sul nome, perde sul campo Salesforce).
  manual_jira_key: string | null
  // Increment: dalla fix version Jira (vince) o, se manca, scelto a mano.
  increment_id: number | null
  increment_code: string | null
  increment_source: 'manual' | 'jira' | null
  // Increment dalla fix version Jira.
  jira_increment_id: number | null
  jira_increment_code: string | null
  created_at: string | null
  modified_at: string | null
  synced_at: string | null
  url: string
}

export type EnhancementsSettings = { list_url: string; default_url?: string; jira_field?: string | null }

export type EnhancementsSyncResult = {
  created: number
  updated: number
  removed: number
  total: number
  view: string | null
  jira_field: string | null
  jira_read: number
  jira_error: string | null
}

export type CommercialCodingSettings = { list_url: string; default_url?: string }

export type CommercialCodingSyncResult = {
  created: number
  updated: number
  removed: number
  total: number
  account: string | null
}

// Tool Modulo Spedizioni: rubriche.
export type ShippingAddress = {
  id: number
  label: string
  company: string
  address: string
  contact: string
  email: string
  phone: string
}

export type ShippingContact = {
  id: number
  name: string
  company: string
  email: string
  phone: string
}

// Storia delle modifiche dell'app (commit git).
export type ChangelogEntry = {
  hash: string
  short_hash: string
  // Versione dell'app introdotta dal commit (tag git), se c'e'.
  version: string | null
  date: string
  author: string
  subject: string
  body: string[]
  files_changed: number
  insertions: number
  deletions: number
}

// Earned Value dell'increment (backend/app/services/earned_value.py): ore.
export interface EarnedValueItem {
  id: number
  jira_key: string
  summary: string | null
  issue_type: string | null
  status: string
  assignee: string | null
  budget: number | null
  budget_source: 'stima' | 'sizing' | null
  completion: number | null
  pv: number
  ev: number
  sv: number
  plan_start: string | null
  plan_finish: string | null
  plan_source: 'baseline' | 'aggiornata' | 'effettiva' | null
}

export interface EarnedValuePoint {
  day: string
  pv: number
  ev: number | null
}

export interface WorkloadItem {
  project_id: number
  project_name: string
  project_code: string
  jira_key: string
  summary: string | null
  status: string
  start: string | null
  finish: string | null
  remaining_hours: number | null
  budget_source: string | null
  overdue: boolean
  weeks: number[]
  beyond_hours: number
}

export interface WorkloadAssignee {
  name: string
  weeks: number[]
  capacity_days: number[]
  // Dal Team (null se la persona non c'e'): ruolo, ore al giorno, ore
  // disponibili per settimana e giorni di assenza per settimana.
  role: string | null
  hours_per_day: number | null
  capacity_hours: number[] | null
  absence_days: number[]
  beyond_hours: number
  remaining_hours: number
  overdue_hours: number
  overdue_items: number
  undated_items: number
  unbudgeted_items: number
  items: WorkloadItem[]
}

export interface Workload {
  today: string
  week_starts: string[]
  projects: { id: number; name: string; code: string; has_jql: boolean; last_synced_at: string | null }[]
  assignees: WorkloadAssignee[]
}

export interface EarnedValue {
  today: string
  has_baseline: boolean
  bac: number
  pv: number
  ev: number
  sv: number
  spi: number | null
  plan_start: string | null
  plan_finish: string | null
  earned_schedule: string | null
  schedule_delay_days: number | null
  forecast_finish: string | null
  items_without_budget: number
  items_without_plan: number
  items: EarnedValueItem[]
  curve: EarnedValuePoint[]
}

// Valutazioni del Change Order lette dal portale insieme allo Status
// (GET /projects/{id}/change-order/details).
export type CoTargetRow = {
  row_number: string | null
  department: string | null
  change_reason: string | null
  row_status: string | null
  assigned_to: string[]
  owner: string | null
  reviewer: string | null
  approver: string | null
  modified: string | null
}

export type CoReviewRow = {
  department: string | null
  assigned_to: string | null
  status: string | null
  modified: string | null
  order: string | null
}

export type ChangeOrderDetails = {
  co_status: string | null
  checked_at: string | null
  targets: CoTargetRow[]
  reviews: CoReviewRow[]
}

// Tool Timesheet (routers/tools_timesheets.py).
export type TimesheetStatus = 'NotSubmitted' | 'Pending' | 'Approved' | 'Rejected'

export interface TimesheetRow {
  task_id: string
  title: string
  project: string | null
  permalink: string | null
  days: Record<string, number>
  total: number
}

export interface TimesheetPerson {
  user_id: string
  name: string
  timesheet_id: string | null
  status: TimesheetStatus | null
  submitted_at: string | null
  approved_at: string | null
  approver: string | null
  my_hours: number
  total_hours: number
  rows: TimesheetRow[]
  can_change: boolean
  is_test_user: boolean
}

export interface TimesheetWeek {
  week_start: string
  week_end: string
  me_id: string
  me_name: string
  projects: string[]
  people: TimesheetPerson[]
  test_mode: boolean
  test_user_ids: string[]
}

export interface TimesheetSettings {
  test_mode: boolean
  test_user_ids: string[]
}

export interface TimesheetStatusResult {
  timesheet_id: string
  ok: boolean
  status: string | null
  message: string | null
}
