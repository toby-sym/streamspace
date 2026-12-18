import { useEffect, useState } from "react"
import { Button } from "./ui/button"

export function LibraryMutationFeedback({
  pending,
  succeeded,
  action,
  error,
  onRetry,
}: {
  pending: boolean
  succeeded: boolean
  action: "add" | "remove"
  error: unknown
  onRetry: () => void
}) {
  const [showSuccess, setShowSuccess] = useState(false)

  useEffect(() => {
    if (!succeeded) {
      setShowSuccess(false)
      return
    }
    setShowSuccess(true)
    const timer = window.setTimeout(() => setShowSuccess(false), 2_500)
    return () => window.clearTimeout(timer)
  }, [succeeded, action])

  if (pending) {
    return (
      <p
        role="status"
        aria-live="polite"
        className="absolute right-0 top-full z-40 mt-2 w-64 max-w-[calc(100vw-2rem)] rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-200 shadow-xl shadow-black/40"
      >
        {action === "remove" ? "Removing from library…" : "Adding to library…"}
      </p>
    )
  }

  if (error) {
    return (
      <div
        role="alert"
        className="absolute right-0 top-full z-40 mt-2 flex w-64 max-w-[calc(100vw-2rem)] items-center justify-between gap-3 rounded-lg border border-red-900/80 bg-zinc-950 px-3 py-2 text-xs text-red-200 shadow-xl shadow-black/40"
      >
        <span>Couldn&apos;t update the library.</span>
        <Button type="button" size="sm" variant="secondary" onClick={onRetry}>
          Try again
        </Button>
      </div>
    )
  }

  if (showSuccess) {
    return (
      <p
        role="status"
        aria-live="polite"
        className="absolute right-0 top-full z-40 mt-2 w-max max-w-[calc(100vw-2rem)] rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-200 shadow-xl shadow-black/40"
      >
        {action === "remove" ? "Removed from library" : "Added to library"}
      </p>
    )
  }

  return null
}
