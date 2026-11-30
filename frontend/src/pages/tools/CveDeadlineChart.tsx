import { useState } from 'react'
import { Bar, BarChart, CartesianGrid, LabelList, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import type { CveIssue } from '../../api/types'
import { componentColors } from '../../lib/cveComponents'
import { CONFIRMED_STATUS, CVE_TIERS, cveDueDate, cveTier, today } from '../../lib/cveDeadlines'

// Scadenze delle CVE Confirmed (regole in lib/cveDeadlines.ts): quante ne
// vanno risolte in ogni mese, piu' una barra per quelle gia' scadute. Segue
// i filtri della tabella come la torta dei component.
// Le colonne sono frazionate per component (stessi colori della torta) o per
// fascia di CVSS (rampa ordinale di un solo tono, piu' scuro = piu' urgente,
// validata con lo script della skill dataviz). La scelta e' ricordata per browser.

const TIER_COLORS = { critical: '#9f2a1e', high: '#e8826a' }
const OVERDUE = 'Scadute'
const SPLIT_STORAGE_KEY = 'cve-deadline-split-v1'

type Split = 'component' | 'tier'
type Item = { tier: 'critical' | 'high'; component: string; due: Date }
// Una barra: conteggi per serie (component o fascia) e per fascia (tooltip).
type Bucket = { label: string; title: string; total: number; critical: number; high: number; counts: Record<string, number> }
type Series = { key: string; label: string; color: string }

const monthKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
const monthLabel = (d: Date) =>
  d.toLocaleDateString('it-IT', { month: 'short', year: '2-digit' }).replace('.', '')

function readSplit(): Split {
  try {
    return localStorage.getItem(SPLIT_STORAGE_KEY) === 'tier' ? 'tier' : 'component'
  } catch {
    return 'component'
  }
}

function bucketOf(label: string, title: string, items: Item[], split: Split): Bucket {
  const counts: Record<string, number> = {}
  for (const x of items) {
    const key = split === 'tier' ? x.tier : x.component
    counts[key] = (counts[key] ?? 0) + 1
  }
  return {
    label,
    title,
    total: items.length,
    critical: items.filter((x) => x.tier === 'critical').length,
    high: items.filter((x) => x.tier === 'high').length,
    counts,
  }
}

export function CveDeadlineChart({ all, visible }: { all: CveIssue[]; visible: CveIssue[] }) {
  const [split, setSplitState] = useState<Split>(readSplit)
  const setSplit = (value: Split) => {
    setSplitState(value)
    try {
      localStorage.setItem(SPLIT_STORAGE_KEY, value)
    } catch {
      // senza storage la scelta vale solo per questa visita
    }
  }

  const { names, colorOf, groupOf } = componentColors(all)
  const now = today()
  const in30 = new Date(now)
  in30.setDate(in30.getDate() + 30)

  const confirmed = visible.filter((c) => c.status === CONFIRMED_STATUS)
  const toPlan = confirmed.filter((c) => cveTier(c) === 'plan').length
  const withDue = confirmed
    .map((c) => ({ tier: cveTier(c) as Item['tier'], component: groupOf(c), due: cveDueDate(c) }))
    .filter((x): x is Item => x.due != null)
  const missingDate = confirmed.filter((c) => cveTier(c) !== 'plan' && !c.confirmed_at).length
  const overdue = withDue.filter((x) => x.due < now)
  const next30 = withDue.filter((x) => x.due >= now && x.due <= in30).length

  // Un mese per barra, dal mese corrente all'ultima scadenza (anche i mesi
  // vuoti, cosi' l'asse e' un calendario), con le scadute davanti.
  const buckets: Bucket[] = []
  if (overdue.length) {
    buckets.push(bucketOf(OVERDUE, `Scadute (prima del ${now.toLocaleDateString('it-IT')})`, overdue, split))
  }
  const future = withDue.filter((x) => x.due >= now)
  if (future.length) {
    const last = future.reduce((max, x) => (x.due > max ? x.due : max), future[0].due)
    const byMonth = new Map<string, Item[]>()
    for (const x of future) {
      const key = monthKey(x.due)
      byMonth.set(key, [...(byMonth.get(key) ?? []), x])
    }
    for (let d = new Date(now.getFullYear(), now.getMonth(), 1); d <= last; d.setMonth(d.getMonth() + 1)) {
      const title = d.toLocaleDateString('it-IT', { month: 'long', year: 'numeric' })
      buckets.push(bucketOf(monthLabel(d), title, byMonth.get(monthKey(d)) ?? [], split))
    }
  }

  // Serie impilate dal basso: solo quelle presenti, nell'ordine di legenda.
  const present = new Set(withDue.map((x) => (split === 'tier' ? x.tier : x.component)))
  const series: Series[] =
    split === 'tier'
      ? (['critical', 'high'] as const).map((t) => ({ key: t, label: CVE_TIERS[t].label, color: TIER_COLORS[t] }))
      : names.map((n) => ({ key: n, label: n, color: colorOf(n) }))
  const shown = series.filter((s) => present.has(s.key))
  const data = buckets.map((b) => ({ ...b, ...Object.fromEntries(shown.map((s) => [`s:${s.key}`, b.counts[s.key] ?? 0])) }))

  return (
    <div className="card cve-chart-card">
      <div className="cve-deadline-head">
        <h3 style={{ margin: 0 }}>Scadenze di risoluzione</h3>
        <div className="cve-split-toggle" role="group" aria-label="Fraziona le colonne per">
          {(
            [
              ['component', 'Per component'],
              ['tier', 'Per CVSS'],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              className={split === value ? 'active' : undefined}
              aria-pressed={split === value}
              onClick={() => setSplit(value)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <p className="muted" style={{ margin: '0 0 8px', fontSize: 12 }}>
        CVE Confirmed mostrate in tabella, per mese di scadenza dalla data di conferma: CVSS Inpeco ≥ 9 entro 4
        settimane, ≥ 7 e &lt; 9 entro 24 settimane, le altre da pianificare.
      </p>
      <div className="cve-deadline-kpis">
        <span className={overdue.length ? 'cve-kpi-alert' : undefined}>
          {overdue.length ? '⚠ ' : ''}
          <b>{overdue.length}</b> scadute
        </span>
        <span>
          <b>{next30}</b> entro 30 giorni
        </span>
        <span>
          <b>{withDue.length - overdue.length}</b> da risolvere con scadenza
        </span>
        <span>
          <b>{toPlan}</b> da pianificare
        </span>
      </div>
      {missingDate > 0 && (
        <div className="error-banner">
          {missingDate} CVE Confirmed senza data di conferma (lette prima che l'app la salvasse): premi ⟳ Sincronizza da
          Jira per calcolarne la scadenza.
        </div>
      )}
      {buckets.length === 0 ? (
        <p className="muted">Nessuna CVE Confirmed con scadenza con i filtri attuali.</p>
      ) : (
        <>
          <div className="cve-deadline-chart" role="img" aria-label="CVE da risolvere per mese di scadenza">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data} margin={{ top: 20, right: 8, bottom: 0, left: 0 }} barCategoryGap="20%">
                <CartesianGrid vertical={false} stroke="var(--border)" />
                <XAxis
                  dataKey="label"
                  tickLine={false}
                  axisLine={{ stroke: 'var(--border)' }}
                  tick={{ fontSize: 12, fill: 'var(--text-muted)' }}
                  interval={0}
                />
                <YAxis
                  allowDecimals={false}
                  tickLine={false}
                  axisLine={false}
                  width={36}
                  tick={{ fontSize: 12, fill: 'var(--text-muted)' }}
                />
                <Tooltip
                  cursor={{ fill: 'var(--bg)' }}
                  content={({ active, payload }) => {
                    const b = active && payload?.[0] ? (payload[0].payload as Bucket) : null
                    if (!b) return null
                    return (
                      <div className="cve-pie-tooltip">
                        <b>{b.title}</b>
                        <div>{b.total} CVE da risolvere</div>
                        {/* Dall'alto in basso come la pila. */}
                        {[...shown].reverse().map((s) =>
                          b.counts[s.key] ? (
                            <div key={s.key}>
                              <span className="cve-pie-swatch" style={{ background: s.color }} />
                              {s.label}: {b.counts[s.key]}
                            </div>
                          ) : null,
                        )}
                        {split === 'component' && b.total > 0 && (
                          <div className="muted" style={{ marginTop: 4, fontSize: 12 }}>
                            CVSS ≥ 9: {b.critical} · CVSS ≥ 7 e &lt; 9: {b.high}
                          </div>
                        )}
                      </div>
                    )
                  }}
                />
                {shown.map((s, i) => (
                  <Bar
                    key={s.key}
                    dataKey={`s:${s.key}`}
                    name={s.label}
                    stackId="due"
                    fill={s.color}
                    stroke="var(--surface)"
                    strokeWidth={1}
                    radius={i === shown.length - 1 ? [4, 4, 0, 0] : undefined}
                    isAnimationActive={false}
                  >
                    {i === shown.length - 1 && (
                      <LabelList
                        dataKey="total"
                        position="top"
                        style={{ fontSize: 12, fill: 'var(--text)' }}
                        formatter={(value) => (Number(value) > 0 ? String(value) : '')}
                      />
                    )}
                  </Bar>
                ))}
              </BarChart>
            </ResponsiveContainer>
          </div>
          <div className="cve-deadline-legend">
            {shown.map((s) => (
              <span key={s.key}>
                <span className="cve-pie-swatch" style={{ background: s.color }} />
                {s.label}
              </span>
            ))}
          </div>
        </>
      )}
    </div>
  )
}
