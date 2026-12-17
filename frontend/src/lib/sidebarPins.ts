import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useSyncExternalStore } from 'react'
import { api } from '../api/client'

// Elementi da mostrare nella sidebar: quelli fissati (📌 dalle pagine
// elenco Progetti e Increment), altrimenti i piu' recenti modificati. Quello
// aperto in questo momento resta sempre visibile.
export const SIDEBAR_RECENT_COUNT = 5

export function sidebarItems<T extends { id: number; code: string; sidebar_pinned: boolean; updated_at: string }>(
  items: T[] | undefined,
  activeId: number | null,
): { shown: T[]; pinnedMode: boolean } {
  if (!items) return { shown: [], pinnedMode: false }
  const pinned = items.filter((i) => i.sidebar_pinned).sort((a, b) => a.code.localeCompare(b.code))
  const pinnedMode = pinned.length > 0
  const shown = pinnedMode
    ? pinned
    : [...items].sort((a, b) => b.updated_at.localeCompare(a.updated_at)).slice(0, SIDEBAR_RECENT_COUNT)
  const active = activeId === null ? undefined : items.find((i) => i.id === activeId)
  if (active && !shown.includes(active)) shown.push(active)
  return { shown, pinnedMode }
}

// Fissa/sgancia nella sidebar, con aggiornamento immediato della lista.
export function usePinMutation(kind: 'projects' | 'increments') {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ id, pinned }: { id: number; pinned: boolean }) =>
      kind === 'projects' ? api.projects.setPinned(id, pinned) : api.increments.setPinned(id, pinned),
    onMutate: ({ id, pinned }) => {
      queryClient.setQueryData<{ id: number; sidebar_pinned: boolean }[]>([kind], (old) =>
        old?.map((i) => (i.id === id ? { ...i, sidebar_pinned: pinned } : i)),
      )
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: [kind] }),
  })
}

// Ordine degli Increment nella sidebar, scelto nella pagina elenco
// Increment e ricordato in questo browser: "recent" = fissati per codice o
// modificati piu' di recente in alto (default), "code" = per codice
// increment, dal piu' basso in alto.
export type SidebarIncrementOrder = 'recent' | 'code'
const ORDER_STORAGE_KEY = 'sidebar-increment-order'
const ORDER_EVENT = 'sidebar-increment-order-change'

function readOrder(): SidebarIncrementOrder {
  try {
    return localStorage.getItem(ORDER_STORAGE_KEY) === 'code' ? 'code' : 'recent'
  } catch {
    return 'recent'
  }
}

function subscribeOrder(callback: () => void) {
  window.addEventListener(ORDER_EVENT, callback)
  window.addEventListener('storage', callback)
  return () => {
    window.removeEventListener(ORDER_EVENT, callback)
    window.removeEventListener('storage', callback)
  }
}

export function useSidebarIncrementOrder(): [SidebarIncrementOrder, (order: SidebarIncrementOrder) => void] {
  const order = useSyncExternalStore(subscribeOrder, readOrder)
  const setOrder = (next: SidebarIncrementOrder) => {
    try {
      localStorage.setItem(ORDER_STORAGE_KEY, next)
    } catch {
      // solo una comodita' per-browser
    }
    window.dispatchEvent(new Event(ORDER_EVENT))
  }
  return [order, setOrder]
}

// Increment rilasciati nascosti dalla sidebar (opzione della pagina elenco
// Increment, ricordata in questo browser): restano nell'elenco generale e
// in sidebar solo se aperti.
const HIDE_RELEASED_STORAGE_KEY = 'sidebar-hide-released'

function readHideReleased(): boolean {
  try {
    return localStorage.getItem(HIDE_RELEASED_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

export function useSidebarHideReleased(): [boolean, (hide: boolean) => void] {
  const hide = useSyncExternalStore(subscribeOrder, readHideReleased)
  const setHide = (next: boolean) => {
    try {
      localStorage.setItem(HIDE_RELEASED_STORAGE_KEY, next ? '1' : '0')
    } catch {
      // solo una comodita' per-browser
    }
    window.dispatchEvent(new Event(ORDER_EVENT))
  }
  return [hide, setHide]
}
