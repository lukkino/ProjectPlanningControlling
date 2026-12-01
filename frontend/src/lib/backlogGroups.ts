// Ordine dei PBI raggruppati per argomento, lo stesso in tabella e nel Gantt:
// ogni gruppo entra tutto insieme al posto del suo primo PBI, con i suoi PBI
// nel loro ordine; i PBI senza gruppo restano slegati al loro posto.
// Applicato a un elenco gia' raggruppato lo lascia com'e'.
export function groupedOrder<T>(list: T[], groupKey: (item: T) => string | null): T[] {
  const members = new Map<string, T[]>()
  for (const item of list) {
    const key = groupKey(item)
    if (key !== null) members.set(key, [...(members.get(key) ?? []), item])
  }
  const placed = new Set<string>()
  const result: T[] = []
  for (const item of list) {
    const key = groupKey(item)
    if (key === null) result.push(item)
    else if (!placed.has(key)) {
      placed.add(key)
      result.push(...members.get(key)!)
    }
  }
  return result
}
