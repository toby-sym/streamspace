import { useState, type FormEvent } from "react"
import { createRoot } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { RequestsView } from "../components/requests-view"
import "../index.css"

const parameters = new URLSearchParams(location.search)
const profileId = parameters.get("profile") ?? ""
const profileName = parameters.get("name") ?? "Fixture profile"
if (!/^[0-9a-f-]{36}$/i.test(profileId)) throw new Error("A synthetic profile fixture is required")
localStorage.setItem("conduit:server-url", location.origin)

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, staleTime: 0 } },
})

function SignIn({ onSignedIn }: { onSignedIn: () => void }) {
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [pending, setPending] = useState(false)
  const [error, setError] = useState(false)

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setPending(true)
    setError(false)
    try {
      const response = await fetch("/api/auth/sign-in/email", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password }),
      })
      if (!response.ok) throw new Error("Sign-in failed")
      onSignedIn()
    } catch {
      setError(true)
    } finally {
      setPending(false)
    }
  }

  return (
    <main className="mx-auto max-w-md p-6">
      <h1 className="text-xl font-semibold text-white">Sign in to disposable Streamspace</h1>
      <p className="mt-2 text-sm text-zinc-400">Synthetic account used only for this local browser test.</p>
      <form className="mt-5 grid gap-3" onSubmit={submit}>
        <label className="grid gap-1 text-sm text-zinc-300">
          Email
          <input aria-label="Email" type="email" autoComplete="username" required value={email} onChange={(event) => setEmail(event.target.value)} />
        </label>
        <label className="grid gap-1 text-sm text-zinc-300">
          Password
          <input aria-label="Password" type="password" autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} />
        </label>
        <button type="submit" disabled={pending}>{pending ? "Signing in…" : "Sign in"}</button>
        {error && <p role="alert">The disposable sign-in failed.</p>}
      </form>
    </main>
  )
}

function App() {
  const [signedIn, setSignedIn] = useState(false)
  return signedIn
    ? <QueryClientProvider client={queryClient}><RequestsView profileId={profileId} profileName={profileName} /></QueryClientProvider>
    : <SignIn onSignedIn={() => setSignedIn(true)} />
}

createRoot(document.getElementById("root")!).render(<App />)
