import { clsx } from 'clsx'
import type { ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'

/**
 * Joins class names and lets a later Tailwind class override an earlier one
 * of the same kind, so a caller's `className` beats a component's default.
 */
export function cn(...inputs: readonly ClassValue[]): string {
  return twMerge(clsx(inputs))
}
