import type { CveIssue } from '../api/types'

// Colori dei component Jira delle CVE (Core, INTS, PAS...), condivisi dalla
// torta e dal grafico delle scadenze: lo stesso component ha lo stesso colore
// ovunque. Il colore segue il component, non la sua posizione: e' assegnato
// sull'ordine dei component in tutte le CVE salvate, cosi' filtrando i
// colori non cambiano. Palette categoriale a 8 colori validata (skill
// dataviz); oltre l'ottavo component si raggruppa in "Altri".

const PALETTE = ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300', '#6250d6', '#e34948']
// Due grigi: Altri e Senza component restano distinguibili anche impilati.
const NEUTRAL = '#9aa1ab'
const NONE_COLOR = '#c9ced6'
export const NO_COMPONENT = 'Senza component'
export const OTHERS = 'Altri'

const rawComponent = (c: CveIssue) => c.components[0] ?? NO_COMPONENT

export type ComponentColors = {
  // Nomi dei gruppi nell'ordine di legenda: component colorati, Altri, Senza component.
  names: string[]
  colorOf: (name: string) => string
  // Gruppo di una CVE: il suo component, o Altri se non ha un colore suo.
  groupOf: (c: CveIssue) => string
}

export function componentColors(all: CveIssue[]): ComponentColors {
  const totals = new Map<string, number>()
  for (const c of all) {
    const name = rawComponent(c)
    if (name !== NO_COMPONENT) totals.set(name, (totals.get(name) ?? 0) + 1)
  }
  const ordered = [...totals.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([n]) => n)
  const colors = new Map(ordered.slice(0, PALETTE.length).map((name, i) => [name, PALETTE[i]]))
  return {
    names: [...colors.keys(), OTHERS, NO_COMPONENT],
    colorOf: (name) => colors.get(name) ?? (name === NO_COMPONENT ? NONE_COLOR : NEUTRAL),
    groupOf: (c) => {
      const raw = rawComponent(c)
      return raw === NO_COMPONENT || colors.has(raw) ? raw : OTHERS
    },
  }
}
