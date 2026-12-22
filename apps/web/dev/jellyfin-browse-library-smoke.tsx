import { createRoot, type Root } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { JellyfinLibraryPreview } from "../src/components/jellyfin-library-preview"

const rootElement = document.getElementById("jellyfin-browse-library-smoke")
if (!rootElement) throw new Error("Jellyfin browse smoke root is missing.")

const client = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      refetchOnWindowFocus: false,
    },
  },
})
let root: Root | undefined

declare global {
  interface Window {
    showJellyfinBrowseProfile?: (profileId: string) => void
  }
}

window.showJellyfinBrowseProfile = (profileId) => {
  root ??= createRoot(rootElement)
  root.render(
    <QueryClientProvider client={client}>
      <main className="min-h-screen bg-zinc-950 p-4 text-white sm:p-8">
        <h1 className="mb-4 text-lg font-semibold">Streamspace Library</h1>
        <JellyfinLibraryPreview profileId={profileId} />
      </main>
    </QueryClientProvider>,
  )
}
