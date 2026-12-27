const day = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'Asia/Dhaka' })

/** The day until which an invitation can be answered */
export const lastDay = ({ expiresAt }: { expiresAt: string }) => day.format(new Date(expiresAt))

/** What became of an invitation, in a word */
export const STATUS = {
  open: 'Waiting',
  expired: 'Too old',
  accepted: 'Accepted',
  declined: 'Declined',
  cancelled: 'Cancelled',
}
