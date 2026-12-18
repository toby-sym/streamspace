import { Button } from "./ui/button"
import { Card } from "./ui/card"
import { catalogFailureMessage } from "../lib/addon-diagnostics"

export function HomeCatalogFailure({
  count,
  firstError,
  retrying,
  onRetry,
  onManageAddons,
}: {
  count: number
  firstError: string
  retrying: boolean
  onRetry: () => void
  onManageAddons: () => void
}) {
  return (
    <Card
      role="status"
      className="flex flex-wrap items-center justify-between gap-3 border-red-900/70 bg-red-950/30 p-3 text-sm text-red-200"
    >
      <span>
        {count} catalog request{count === 1 ? "" : "s"} couldn&apos;t load.
      </span>
      <div className="flex flex-wrap items-center gap-3">
        <details className="text-xs text-red-100/80">
          <summary className="cursor-pointer rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-300">
            Show first error
          </summary>
          <p className="mt-2 max-w-xl break-words">{catalogFailureMessage(firstError)}</p>
        </details>
        <Button
          size="sm"
          variant="secondary"
          aria-disabled={retrying}
          className={retrying ? "cursor-wait opacity-70" : undefined}
          onClick={() => {
            if (!retrying) onRetry()
          }}
        >
          {retrying ? "Retrying…" : "Retry catalogs"}
        </Button>
        <Button size="sm" variant="secondary" onClick={onManageAddons}>
          Manage add-ons
        </Button>
      </div>
    </Card>
  )
}
