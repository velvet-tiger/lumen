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

/** The calendar date `days` days after `date` (`YYYY-MM-DD`), as `YYYY-MM-DD`. Pure. */
export function addDays(date: string, days: number): string {
  if (!Number.isInteger(days)) {
    throw new Error(`addDays needs a whole number of days, not ${days}`)
  }

  const moment = new Date(`${date}T00:00:00Z`)

  // A lax parse would accept text such as "6 December", so the shape is checked first.
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(date) || Number.isNaN(moment.getTime())) {
    throw new Error(`addDays needs a YYYY-MM-DD date, not ${date}`)
  }

  return calendarDate(new Date(moment.getTime() + days * 86_400_000))
}
