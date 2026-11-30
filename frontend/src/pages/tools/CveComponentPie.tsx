import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from 'recharts'
import type { CveIssue } from '../../api/types'
import { componentColors } from '../../lib/cveComponents'

// Torta delle CVE per component Jira (Core, INTS, PAS...): conta le CVE
// mostrate dalla tabella, quindi segue i filtri (stato, severity, ricerca...).
// Colori condivisi col grafico delle scadenze (lib/cveComponents.ts).

type Slice = { name: string; value: number; color: string }

export function CveComponentPie({ all, visible }: { all: CveIssue[]; visible: CveIssue[] }) {
  const { names, colorOf, groupOf } = componentColors(all)
  const counts = new Map<string, number>()
  for (const c of visible) {
    const name = groupOf(c)
    counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  const slices: Slice[] = names
    .filter((name) => counts.get(name))
    .map((name) => ({ name, value: counts.get(name) ?? 0, color: colorOf(name) }))
  const total = visible.length
  const percent = (value: number) =>
    total ? `${((value / total) * 100).toLocaleString('it-IT', { maximumFractionDigits: 1 })}%` : '0%'

  return (
    <div className="card cve-pie-card">
      <h3 style={{ margin: '0 0 4px' }}>CVE per component</h3>
      <p className="muted" style={{ margin: '0 0 8px', fontSize: 12 }}>
        Le {total} CVE mostrate in tabella: segue i filtri qui sotto (stato, severity, ricerca…).
      </p>
      {all.every((c) => c.components.length === 0) && (
        <div className="error-banner">
          Le CVE salvate non hanno ancora il component (lette prima che l'app lo salvasse): premi ⟳ Sincronizza da
          Jira per dividerle per component.
        </div>
      )}
      {total === 0 ? (
        <p className="muted">Nessuna CVE con i filtri attuali.</p>
      ) : (
        <div className="cve-pie">
          <div className="cve-pie-chart" role="img" aria-label="Grafico a torta delle CVE per component">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={slices}
                  dataKey="value"
                  nameKey="name"
                  innerRadius="0%"
                  outerRadius="95%"
                  stroke="var(--surface)"
                  strokeWidth={2}
                  isAnimationActive={false}
                >
                  {slices.map((s) => (
                    <Cell key={s.name} fill={s.color} />
                  ))}
                </Pie>
                <Tooltip
                  content={({ active, payload }) => {
                    const slice = active && payload?.[0] ? (payload[0].payload as Slice) : null
                    if (!slice) return null
                    return (
                      <div className="cve-pie-tooltip">
                        <span className="cve-pie-swatch" style={{ background: slice.color }} />
                        <b>{slice.name}</b>
                        <div>
                          {slice.value} CVE · {percent(slice.value)}
                        </div>
                      </div>
                    )
                  }}
                />
              </PieChart>
            </ResponsiveContainer>
          </div>
          <table className="cve-pie-legend">
            <tbody>
              {slices.map((s) => (
                <tr key={s.name}>
                  <td>
                    <span className="cve-pie-swatch" style={{ background: s.color }} />
                    {s.name}
                  </td>
                  <td className="num">{s.value}</td>
                  <td className="num muted">{percent(s.value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
