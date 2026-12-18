import { Component, type ReactNode } from "react"

interface LazyPageBoundaryProps {
  pageName: string
  onReload: () => void
  children: ReactNode
}

interface LazyPageBoundaryState {
  failed: boolean
}

/** Keeps the signed-in shell available if a deferred page chunk cannot load. */
export class LazyPageBoundary extends Component<
  LazyPageBoundaryProps,
  LazyPageBoundaryState
> {
  state: LazyPageBoundaryState = { failed: false }

  static getDerivedStateFromError(): LazyPageBoundaryState {
    return { failed: true }
  }

  render() {
    if (this.state.failed) {
      return (
        <section
          role="alert"
          aria-labelledby="lazy-page-load-error"
          className="mx-auto flex min-h-[min(65vh,40rem)] max-w-lg flex-col items-center justify-center px-6 text-center"
        >
          <h2 id="lazy-page-load-error" className="font-display text-xl font-semibold text-white">
            {this.props.pageName} couldn’t be loaded
          </h2>
          <p className="mt-2 text-sm text-zinc-400">
            The page didn’t finish loading. Reload Streamspace to try again.
          </p>
          <button
            type="button"
            className="mt-5 rounded-lg bg-amber-400 px-4 py-2 text-sm font-semibold text-zinc-950 transition hover:bg-amber-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-200 focus-visible:ring-offset-2 focus-visible:ring-offset-zinc-950 motion-reduce:transition-none"
            onClick={this.props.onReload}
          >
            Reload Streamspace
          </button>
        </section>
      )
    }

    return this.props.children
  }
}
