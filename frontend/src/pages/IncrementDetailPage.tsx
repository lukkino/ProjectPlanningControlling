import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { NavLink, Outlet, useNavigate, useParams } from 'react-router-dom'
import { api, saveBlob } from '../api/client'
import type { IncrementDetail } from '../api/types'
import { IncrementFormModal } from '../components/IncrementFormModal'
import { formatIsoDate } from '../lib/dates'

export function IncrementDetailPage() {
  const { incrementId } = useParams()
  const id = Number(incrementId)
  const [showEdit, setShowEdit] = useState(false)
  const queryClient = useQueryClient()
  const navigate = useNavigate()

  const { data: increment, isLoading } = useQuery({
    queryKey: ['increment', id],
    queryFn: () => api.increments.get(id),
    enabled: !Number.isNaN(id),
  })

  // Congelamento del budget iniziale (poi solo review) ed export del file
  // di budget dal template aziendale.
  const [budgetError, setBudgetError] = useState<string | null>(null)
  const refreshFrozen = () => {
    setBudgetError(null)
    for (const key of ['increment', 'hours-detail', 'material-budget', 'budget-reviews']) {
      queryClient.invalidateQueries({ queryKey: [key, id] })
    }
  }
  const freeze = useMutation({
    mutationFn: (on: boolean) => (on ? api.budget.freeze(id) : api.budget.unfreeze(id)),
    onSuccess: refreshFrozen,
    onError: (e: Error) => setBudgetError(e.message),
  })
  const exportBudget = useMutation({
    mutationFn: () => api.budget.exportFile(id),
    onSuccess: ({ blob, filename }) => {
      setBudgetError(null)
      saveBlob(blob, filename)
    },
    onError: (e: Error) => setBudgetError(e.message),
  })

  const remove = useMutation({
    mutationFn: () => api.increments.remove(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['increments'] })
      navigate('/increments')
    },
  })

  if (isLoading || !increment) return <p className="muted">Caricamento...</p>

  const handleDelete = () => {
    if (
      confirm(`Eliminare il progetto "${increment.code}"? L'increment collegato non viene cancellato, resta solo scollegato.`)
    ) {
      remove.mutate()
    }
  }

  return (
    <div>
      <div className="page-header">
        <div>
          <div className="muted" style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.04em', fontWeight: 600 }}>
            Progetto
          </div>
          <h1>{increment.code}</h1>
          <div className="sub">
            {formatIsoDate(increment.start_date) ?? 'inizio n.d.'} → {formatIsoDate(increment.end_date) ?? 'fine n.d.'}
            {increment.notes && ` · ${increment.notes}`}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
          {increment.budget_frozen_at ? (
            <button
              className="btn"
              disabled={freeze.isPending}
              title="Il budget iniziale torna modificabile (Aggiorna ore/materiali progetto)"
              onClick={() =>
                confirm('Annullare il congelamento? Il budget iniziale torna modificabile; le review restano.') &&
                freeze.mutate(false)
              }
            >
              🔒 Budget congelato il {formatIsoDate(increment.budget_frozen_at.slice(0, 10))}
              {increment.budget_corrected_at &&
                ` · corretto il ${formatIsoDate(increment.budget_corrected_at.slice(0, 10))}`}
            </button>
          ) : (
            <button
              className="btn"
              disabled={freeze.isPending}
              title="Il budget iniziale diventa definitivo: da qui cambia solo con le review di budget"
              onClick={() =>
                confirm(
                  'Congelare il budget? Dettaglio budget ore e Dettaglio materiali diventano il budget iniziale definitivo: da qui cambiano solo con le review di budget.',
                ) && freeze.mutate(true)
              }
            >
              Congela budget
            </button>
          )}
          <button
            className="btn btn-primary"
            disabled={exportBudget.isPending}
            title="Scarica il file di budget del progetto (template aziendale)"
            onClick={() => exportBudget.mutate()}
          >
            {exportBudget.isPending ? 'Esportazione…' : '⬇ Esporta budget'}
          </button>
          <button className="btn" onClick={() => setShowEdit(true)}>
            Modifica
          </button>
          <button className="btn btn-danger" onClick={handleDelete}>
            Elimina
          </button>
        </div>
      </div>

      {budgetError && <div className="error-banner">{budgetError}</div>}

      <div className="tabs">
        <NavLink to={`/increments/${id}`} end className={({ isActive }) => (isActive ? 'active' : '')}>
          Riepilogo
        </NavLink>
        <NavLink to={`/increments/${id}/project`} className={({ isActive }) => (isActive ? 'active' : '')}>
          Project
        </NavLink>
      </div>

      <Outlet context={{ increment } satisfies { increment: IncrementDetail }} />

      {showEdit && <IncrementFormModal increment={increment} onClose={() => setShowEdit(false)} />}
    </div>
  )
}
