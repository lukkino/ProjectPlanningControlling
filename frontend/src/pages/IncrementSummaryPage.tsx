import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, useOutletContext } from 'react-router-dom'
import { api } from '../api/client'
import type { IncrementDetail } from '../api/types'
import { BudgetReviewsCard } from '../components/BudgetReviewsCard'
import { HoursDetailCard } from '../components/HoursDetailCard'
import { HoursCostsCard } from '../components/HoursCostsCard'
import { MaterialCostsCard } from '../components/MaterialCostsCard'
import { MaterialDetailCard } from '../components/MaterialDetailCard'
import { IncrementHistoryCard } from '../components/IncrementHistoryCard'
import { RichText } from '../components/ScopeCard'
import { SubProjectsCard } from '../components/SubProjectsCard'
import { formatIsoDate } from '../lib/dates'

// Tab "Riepilogo" del progetto: budget, consumo risorse, sotto-progetti e
// increment collegato (il contenuto storico della pagina del progetto).
export function IncrementSummaryPage() {
  const { increment } = useOutletContext<{ increment: IncrementDetail }>()
  const id = increment.id
  const [pickedProjectId, setPickedProjectId] = useState('')
  const queryClient = useQueryClient()

  const { data: allProjects } = useQuery({ queryKey: ['projects'], queryFn: api.projects.list })

  // Collega/scollega questo progetto a un increment GIA' ESISTENTE: e' solo
  // un update del campo project_id sul progetto, nessun nuovo increment
  // viene creato. Un progetto appartiene al massimo a un increment - per
  // intero: in alternativa si collegano i suoi sotto-progetti, ognuno a un
  // increment (vedi SubProjectsCard).
  const setProject = useMutation({
    mutationFn: (projectId: number | null) => api.increments.update(id, { project_id: projectId }),
    onSuccess: (_saved, projectId) => {
      queryClient.invalidateQueries({ queryKey: ['increment', id] })
      queryClient.invalidateQueries({ queryKey: ['increments'] })
      if (increment.project?.id) queryClient.invalidateQueries({ queryKey: ['project', increment.project.id] })
      if (projectId) queryClient.invalidateQueries({ queryKey: ['project', projectId] })
    },
  })

  const linkedSubProjects = increment.sub_projects.filter((s) => s.project_id !== null)

  const handleAttach = () => {
    if (!pickedProjectId) return
    setProject.mutate(Number(pickedProjectId))
    setPickedProjectId('')
  }

  return (
    <>
        <div className="card">
          <h3 style={{ marginTop: 0 }}>Totale progetto</h3>
          <div className="stat-chips">
            <div className="stat-chip green">
              <span className="value">{increment.budget_hours_total.toFixed(0)}</span>
              <span className="label">Budget ore</span>
            </div>
            <div className="stat-chip orange">
              <span className="value">{increment.logged_hours_total.toFixed(0)}</span>
              <span className="label">Ore usate</span>
            </div>
            <div className="stat-chip violet">
              <span className="value">{(increment.percent_budget_used * 100).toFixed(0)}%</span>
              <span className="label">% ore usate su budget</span>
            </div>
            {increment.project && (
              <div className="stat-chip green">
                <span className="value">{(increment.percent_complete * 100).toFixed(0)}%</span>
                <span className="label">Completamento backlog</span>
                <span className="muted" style={{ fontSize: 11 }}>
                  {increment.backlog_done} / {increment.backlog_in_scope} PBI · {increment.project.code}
                </span>
              </div>
            )}
            <div className="stat-chip blue">
              <span className="value">{increment.budget_material_total.toLocaleString('it-IT')} €</span>
              <span className="label">Budget materiali</span>
            </div>
            <div className="stat-chip violet">
              <span className="value">{(increment.percent_material_used * 100).toFixed(0)}%</span>
              <span className="label">% materiali usati</span>
              <span className="muted" style={{ fontSize: 11 }}>
                {increment.actual_material_total.toLocaleString('it-IT')} € / {increment.budget_material_total.toLocaleString('it-IT')} €
              </span>
            </div>
          </div>
          <p className="muted" style={{ margin: 0, fontSize: 12 }}>
            Budget e ore usate sono proprio di questo progetto (dettaglio per voce nel Consumo risorse progetto sotto): vengono
            dall'ultimo snapshot. Finché il Consumo risorse progetto non ha un budget ore, il Budget ore è il totale del Dettaglio
            budget ore progetto (ultima revisione compilata, se no le ore calcolate) e il Budget materiali il totale del Budget
            materiali progetto; le ore usate restano a 0 finché non c'è uno
            snapshot, anche se il progetto è collegato a un increment.
          </p>
        </div>

        <HoursDetailCard incrementId={increment.id} />

        <MaterialDetailCard incrementId={increment.id} />

        <BudgetReviewsCard incrementId={increment.id} frozen={!!increment.budget_frozen_at} />

        <IncrementHistoryCard
          incrementId={increment.id}
          subProjects={increment.sub_projects}
          wrikeUrl={increment.wrike_url}
        />

        <HoursCostsCard incrementId={increment.id} />

        <MaterialCostsCard incrementId={increment.id} />

        <SubProjectsCard increment={increment} />

        <div className="card">
          <h3 style={{ marginTop: 0 }}>Increment collegato</h3>
          {setProject.isError && (
            <div className="error-banner">Collegamento non riuscito: {(setProject.error as Error).message}</div>
          )}

          {!increment.project && linkedSubProjects.length > 0 && (
            <p className="muted" style={{ margin: 0 }}>
              Questo progetto è collegato tramite i suoi sotto-progetti (vedi sopra): per collegarlo per intero a un
              increment, scollega prima i sotto-progetti.
            </p>
          )}

          {!increment.project && linkedSubProjects.length === 0 && (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <select value={pickedProjectId} onChange={(e) => setPickedProjectId(e.target.value)} style={{ flex: 1 }}>
                <option value="">Collega un increment già creato...</option>
                {allProjects?.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code} · {p.name}
                  </option>
                ))}
              </select>
              <button className="btn" disabled={!pickedProjectId || setProject.isPending} onClick={handleAttach}>
                Collega
              </button>
            </div>
          )}

          {increment.project && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Increment</th>
                    <th>Scope</th>
                    <th>Inizio</th>
                    <th>Planned finish</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>
                      <Link to={`/projects/${increment.project.id}`}>{increment.project.code}</Link>
                      <div className="muted" style={{ fontSize: 11 }}>
                        {increment.project.name}
                      </div>
                    </td>
                    <td style={{ whiteSpace: 'normal', minWidth: 200 }}>
                      {increment.project.scope ? <RichText text={increment.project.scope} /> : <span className="muted">-</span>}
                    </td>
                    <td>{formatIsoDate(increment.project.start_date) ?? <span className="muted">-</span>}</td>
                    <td>{formatIsoDate(increment.project.planned_finish_date) ?? <span className="muted">-</span>}</td>
                    <td>
                      <button className="btn" disabled={setProject.isPending} onClick={() => setProject.mutate(null)}>
                        Scollega
                      </button>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          )}
        </div>
    </>
  )
}
