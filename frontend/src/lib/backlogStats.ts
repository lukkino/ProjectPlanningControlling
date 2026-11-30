import type { BacklogItem } from '../api/types'
import { workingDaysBetween } from './dates'

// Le due regole usate in tutta l'app (stesse di BacklogItem nel backend):
// - countsForCodefreeze: i numeri (PBI, completamento, snapshot,
//   Forecasting) contano solo il lavoro del code freeze;
// - isInPlan: le liste e il piano (Gantt, issue della Dashboard) mostrano
//   anche le attivita' di servizio. Le story senza sviluppi restano fuori
//   da entrambe.
export const countsForCodefreeze = (i: BacklogItem) => i.in_scope && i.included_in_codefreeze
export const isInPlan = (i: BacklogItem) => i.in_scope && (i.included_in_codefreeze || i.is_activity)
// Sviluppato entro il code freeze, chiusura posticipata (es. durante i system
// test): completato per il code freeze ma non ancora Done.
export const isDeveloped = (i: BacklogItem) => i.status !== 'Done' && !!i.code_complete_on

// Conteggi condivisi tra BacklogPage (riga di stat in cima), ForecastingPage
// (default di #PBI Remaining su una nuova simulazione) e SnapshotsPage
// (default di PBI totali/Done/Ore Jira su un nuovo snapshot).
export function countBacklogStats(items: BacklogItem[]) {
  // Due totali distinti perche' si usano per scopi diversi: "in scope" e'
  // l'intero perimetro del progetto, "code freeze" e' il sottoinsieme che
  // impatta davvero il team di sviluppo (in scope, ma non escluso col
  // flag "Incluso in codefreeze"). Done/Rimanenti si basano sul secondo,
  // perche' e' quello rilevante per l'avanzamento del team.
  const totalInScopeCount = items.filter((i) => i.in_scope).length
  const codefreezeItems = items.filter(countsForCodefreeze)
  const doneCount = codefreezeItems.filter((i) => i.status === 'Done').length
  const developedCount = codefreezeItems.filter(isDeveloped).length
  const remainingCount = codefreezeItems.length - doneCount - developedCount
  // Somma su TUTTI gli item (non solo in-scope), coerente con la stat "Ore
  // loggate" della Dashboard (backend/app/services/metrics.py).
  const loggedHoursTotal = items.reduce((sum, i) => sum + (i.logged_hours ?? 0), 0)
  return {
    totalInScopeCount,
    codefreezeCount: codefreezeItems.length,
    doneCount,
    developedCount,
    remainingCount,
    loggedHoursTotal,
  }
}

// Media della Durata effettiva (gg) sui PBI in scope gia' chiusi (Start eff.
// e Fine eff. valorizzate, stesso calcolo della colonna del Backlog),
// scartando il valore piu' grande e quello piu' piccolo per limitare
// l'effetto degli outlier. Le durate provvisorie degli item in corso non
// entrano. null se ci sono meno di 3 item (tolti gli estremi non resterebbe
// nulla).
export function trimmedMeanDuration(items: BacklogItem[]): { mean: number | null; count: number } {
  const durations = items
    .filter((i) => i.in_scope)
    .map((i) => workingDaysBetween(i.actual_start, i.actual_finish))
    .filter((d): d is number => d != null)
    .sort((a, b) => a - b)
  if (durations.length < 3) return { mean: null, count: durations.length }
  const kept = durations.slice(1, -1)
  return { mean: kept.reduce((sum, d) => sum + d, 0) / kept.length, count: durations.length }
}

function hasLabel(labels: string | null, label: string): boolean {
  if (!labels) return false
  return labels
    .split(';')
    .map((l) => l.trim().toLowerCase())
    .includes(label)
}

// Label di pianificazione di un item, con la stessa regola del Forecasting:
// "oos" vince su "planned"; null se non ha nessuna delle due.
export function planningLabel(item: BacklogItem): 'OOS' | 'Yes' | null {
  if (hasLabel(item.labels, 'oos')) return 'OOS'
  if (hasLabel(item.labels, 'planned')) return 'Yes'
  return null
}

// Per una nuova simulazione di Forecasting: PBI Done IN SCOPE dalla data di
// inizio sviluppi effettivo in poi, divisi per label (stesso filtro in_scope
// di countBacklogStats, cosi' i due conteggi restano coerenti). Se un item
// ha sia "oos" che "planned" vince "oos" (e' comunque lavoro non
// pianificato); un item senza nessuna delle due label non viene contato in
// nessuna delle due colonne.
export function countPlannedUnplannedDone(items: BacklogItem[], sinceDate: string | null) {
  const plannedKeys: string[] = []
  const unplannedKeys: string[] = []
  for (const item of items) {
    if (!countsForCodefreeze(item) || item.status !== 'Done' || !item.actual_finish) continue
    if (sinceDate && item.actual_finish < sinceDate) continue
    if (hasLabel(item.labels, 'oos')) unplannedKeys.push(item.jira_key)
    else if (hasLabel(item.labels, 'planned')) plannedKeys.push(item.jira_key)
  }
  return { planned: plannedKeys.length, unplanned: unplannedKeys.length, plannedKeys, unplannedKeys }
}

// Traditional Forecasting: la Fine agg. (expected_finish) piu' lontana tra i
// PBI ancora da sviluppare (in scope, inclusi nel code freeze, non Done e non
// gia' sviluppati). Mostrata nei box del Backlog e copiata nella simulazione
// del Forecasting quando la si crea. item = il PBI che la determina; missing =
// quanti PBI da sviluppare non hanno una Fine agg. (non contano).
export function traditionalForecast(items: BacklogItem[]): { date: string | null; item: BacklogItem | null; missing: number } {
  const open = items.filter((i) => countsForCodefreeze(i) && i.status !== 'Done' && !isDeveloped(i))
  let item: BacklogItem | null = null
  for (const i of open) if (i.expected_finish && (!item || i.expected_finish > item.expected_finish!)) item = i
  return { date: item?.expected_finish ?? null, item, missing: open.filter((i) => !i.expected_finish).length }
}
