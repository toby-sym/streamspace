import { Check, Plus } from "lucide-react"
import type { CatalogItem, MetaItem } from "../lib/core"
import { useLibraryToggle } from "../lib/library"
import { Button } from "./ui/button"
import { cn } from "../lib/utils"
import { LibraryMutationFeedback } from "./library-mutation-feedback"

export function LibraryToggle({
  profileId,
  item,
  compact = false,
}: {
  profileId: string
  item: CatalogItem | MetaItem
  compact?: boolean
}) {
  const library = useLibraryToggle(profileId, item)

  if (!library.supported) return null

  return (
    <div className="relative">
      <Button
        type="button"
        size={compact ? "icon" : "default"}
        variant="secondary"
        className={cn(library.saved && "text-amber-300")}
        disabled={library.loading}
        aria-label={library.saved ? `Remove ${item.name} from library` : `Add ${item.name} to library`}
        aria-pressed={library.saved}
        onClick={(event) => {
          event.stopPropagation()
          library.toggle()
        }}
      >
        {library.saved ? <Check size={16} /> : <Plus size={16} />}
        {!compact && (library.saved ? "Remove from library" : "Add to library")}
      </Button>
      <LibraryMutationFeedback
        pending={library.pending}
        succeeded={library.succeeded}
        action={library.action}
        error={library.error}
        onRetry={library.toggle}
      />
    </div>
  )
}
