/**
 * Review dates are calendar dates, `YYYY-MM-DD`, in UTC. Lumen has no time
 * zone setting yet, and a review date a day early or late does no harm.
 */

/** The UTC calendar date of `moment`, as `YYYY-MM-DD`. */
export function calendarDate(moment: Date): string {
  return moment.toISOString().slice(0, 10)
}

/**
 * The date `months` calendar months after `moment`, as `YYYY-MM-DD`. A day
 * the later month does not have becomes its last day: 31 January plus one
 * month is 28 or 29 February. Pure.
 */
export function addMonths(moment: Date, months: number): string {
  if (!Number.isInteger(months) || months < 0) {
    throw new Error(`addMonths needs a whole number of months, not ${months}`)
  }

  const year = moment.getUTCFullYear()
  const month = moment.getUTCMonth() + months
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
  const day = Math.min(moment.getUTCDate(), lastDay)

  return calendarDate(new Date(Date.UTC(year, month, day)))
}
