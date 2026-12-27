/**
 * A tooltip for a Unovis bar chart. It picks the group of bars nearest the
 * pointer, so the whole row or column is the target, however short its bar is.
 * Unovis's own tooltip closes when a finger is lifted; this one stays until the
 * next tap elsewhere.
 */
import { shallowRef, watch, type Ref } from 'vue'
import { useEventListener } from '@vueuse/core'
import { GroupedBar } from '@unovis/ts'

type Selectors = { barGroup: string }

export function useChartTooltip<Datum>(
  chart: Ref<HTMLElement | null>,
  /** "x" for columns, "y" for horizontal bars */
  axis: 'x' | 'y',
  data: () => unknown,
  /** The class of each bar group, which differs by chart type */
  selectors: Selectors = GroupedBar.selectors
) {
  const tip = shallowRef<{ datum: Datum; x: number; y: number; flip: boolean }>()

  function show(event: PointerEvent) {
    const root = chart.value
    if (!root) return

    const pointer = axis === 'x' ? event.clientX : event.clientY
    let nearest: { datum: Datum; distance: number } | undefined
    for (const group of root.querySelectorAll(`.${selectors.barGroup}`)) {
      const box = group.getBoundingClientRect()
      const middle = axis === 'x' ? box.left + box.width / 2 : box.top + box.height / 2
      const distance = Math.abs(pointer - middle)
      // D3 keeps each group's row on the element
      const datum = (group as Element & { __data__: Datum }).__data__
      if (!nearest || distance < nearest.distance) nearest = { datum, distance }
    }
    if (!nearest) return

    const bounds = root.getBoundingClientRect()
    const x = event.clientX - bounds.left
    tip.value = {
      datum: nearest.datum,
      x,
      y: event.clientY - bounds.top,
      // Opens to the side with more room
      flip: x > bounds.width / 2,
    }
  }

  const hide = () => (tip.value = undefined)

  function leave(event: PointerEvent) {
    if (event.pointerType === 'mouse') hide()
  }

  useEventListener('pointerdown', (event) => {
    if (!chart.value?.contains(event.target as Node)) hide()
  })
  // The chart cannot be focused, so Escape is listened for on the window
  useEventListener('keydown', (event) => {
    if (event.key === 'Escape') hide()
  })
  watch(data, hide)

  return { tip, show, leave }
}
