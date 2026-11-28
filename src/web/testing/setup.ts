import '@testing-library/jest-dom/vitest'

import { cleanup } from '@testing-library/react'
import { afterEach } from 'vitest'

// Testing Library only cleans up by itself when test globals are on. They are
// off here, so unmount after each test to keep tests independent.
afterEach(() => {
  cleanup()
})
