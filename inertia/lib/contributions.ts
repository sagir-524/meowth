/** Who paid what in a month, as the reports service gives it. Figures are only shown, never added up here. */
import { usePage } from '@inertiajs/vue3'
import { formerLabel } from '~/lib/entries'

export type Contribution = {
  /** "former" is someone who has left the household */
  person: { id: number; name: string; former: boolean }
  household: number
  personal: number
  total: number
  spentOnThem: number
}

export type Contributions = {
  month: string
  members: Contribution[]
  totals: Omit<Contribution, 'person'>
}

/** "You" for the signed-in person, otherwise their name */
export function useMemberName() {
  const page = usePage()

  return (person: { id: number; name: string; former: boolean }) =>
    person.id === page.props.user?.id ? 'You' : formerLabel(person.name, person.former)
}
