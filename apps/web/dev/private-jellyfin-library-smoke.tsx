import { createRoot } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { JellyfinLibraryPreview } from "../src/components/jellyfin-library-preview"

const profileId = new URLSearchParams(window.location.search).get("profileId")
const rootElement = document.getElementById("private-jellyfin-library-smoke")

if (!rootElement || !profileId) {
  throw new Error("The private Jellyfin Library smoke needs a disposable profile ID.")
}

const client = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      refetchOnWindowFocus: false,
    },
  },
})

declare global {
  interface Window {
    startPrivateJellyfinLibrarySmoke?: () => void
  }
}

let libraryRoot: ReturnType<typeof createRoot> | undefined
let renderSequence = 0

window.startPrivateJellyfinLibrarySmoke = (selectedProfileId = profileId) => {
  if (!libraryRoot) libraryRoot = createRoot(rootElement)
  renderSequence += 1
  libraryRoot.render(
    <QueryClientProvider client={client}>
      <main data-smoke-profile={selectedProfileId} data-smoke-render={renderSequence} className="min-h-screen bg-zinc-950 p-4 text-white sm:p-8">
        <h1 className="mb-4 text-lg font-semibold">Private Jellyfin Library smoke</h1>
        <JellyfinLibraryPreview
          key={selectedProfileId + ":" + renderSequence}
          profileId={selectedProfileId}
          privatePlaybackEnabled
        />
      </main>
    </QueryClientProvider>,
  )
}
