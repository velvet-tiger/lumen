import { Component, Suspense } from 'react'
import type { ErrorInfo, ReactNode } from 'react'

import { reportFailure } from './reportFailure.ts'

type ComponentBoundaryProps = {
  /** What it holds, for the console, such as `screen "rota"`. */
  readonly what: string
  /** Shown while a component made with `lazy` loads. */
  readonly loading: ReactNode
  readonly failed: ReactNode
  /** A new value tries a failed component again. */
  readonly retryOn: string | number
  readonly children: ReactNode
}

type ComponentBoundaryState = { readonly failed: boolean }

/**
 * Keeps a screen or panel of the instance's own from taking the page down with
 * it (ADR-0034). A class, because React has no other way to catch an error
 * thrown while rendering.
 */
export class ComponentBoundary extends Component<ComponentBoundaryProps, ComponentBoundaryState> {
  override readonly state: ComponentBoundaryState = { failed: false }

  static getDerivedStateFromError(): ComponentBoundaryState {
    return { failed: true }
  }

  override componentDidCatch(error: unknown, { componentStack }: ErrorInfo): void {
    reportFailure(`The ${this.props.what} failed.`, error, componentStack)
  }

  override componentDidUpdate(previousProps: ComponentBoundaryProps, previousState: ComponentBoundaryState): void {
    // Not when this same update is what failed, or it would try for ever.
    if (this.state.failed && previousState.failed && previousProps.retryOn !== this.props.retryOn) {
      // oxlint-disable-next-line react/no-did-update-set-state -- it runs once for each new `retryOn`, and only while failed.
      this.setState({ failed: false })
    }
  }

  override render(): ReactNode {
    return this.state.failed ? this.props.failed : <Suspense fallback={this.props.loading}>{this.props.children}</Suspense>
  }
}
