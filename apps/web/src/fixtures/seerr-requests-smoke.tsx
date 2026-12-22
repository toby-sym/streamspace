import { createRoot } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { RequestsView } from "../components/requests-view"
import "../index.css"

const parameters = new URLSearchParams(location.search)
const profileId = parameters.get("profile") ?? ""
const profileName = parameters.get("name") ?? "Fixture profile"
if (!/^[0-9a-f-]{36}$/i.test(profileId)) throw new Error("A synthetic profile fixture is required")

// This test-only cookie is accepted only by the disposable Fastify auth stub.
// The Seerr cookie and user ID remain in the server-side persisted store.
document.cookie = "streamspace-session=disposable-streamspace-login; Path=/; SameSite=Lax"
localStorage.setItem("conduit:server-url", location.origin)

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, staleTime: 0 } },
})
createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={queryClient}>
    <RequestsView profileId={profileId} profileName={profileName} />
  </QueryClientProvider>,
)
