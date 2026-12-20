import { useState, type FormEvent } from "react"
import { useQuery } from "@tanstack/react-query"
import { AlertCircle, LoaderCircle, Search } from "lucide-react"
import { ApiError, api, type SeerrRequestPreview } from "../lib/api"
import { Button } from "./ui/button"
import { Input } from "./ui/input"
import { PageHeader, pageClassName } from "./ui/page"

function statusLabel(value: string): string {
  return value.replaceAll("-", " ").replace(/\b\w/g, (letter) => letter.toUpperCase())
}

export function RequestsView({ profileId, profileName }: { profileId: string; profileName: string }) {
  const [input, setInput] = useState("")
  const [submittedQuery, setSubmittedQuery] = useState("")
  const search = useQuery({
    queryKey: ["seerr-search", profileId, submittedQuery],
    enabled: submittedQuery.length > 0,
    queryFn: () =>
      api<SeerrRequestPreview>(
        `/v1/profiles/${encodeURIComponent(profileId)}/seerr/search?q=${encodeURIComponent(submittedQuery)}`,
      ),
    retry: false,
  })

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const query = input.trim().slice(0, 100)
    setSubmittedQuery(query)
  }

  const unavailable = !(search.error instanceof ApiError && search.error.status === 404)

  return (
    <main className={pageClassName}>
      <PageHeader
        title="Requests"
        description={`Search titles and view request status for ${profileName}. This preview does not submit requests.`}
      />

      <form className="mb-6 flex w-full max-w-2xl flex-col gap-2 sm:flex-row" onSubmit={submit}>
        <label className="sr-only" htmlFor="seerr-title-search">Search request titles</label>
        <Input
          id="seerr-title-search"
          value={input}
          maxLength={100}
          placeholder="Search titles"
          onChange={(event) => setInput(event.target.value)}
        />
        <Button type="submit" disabled={!input.trim() || search.isFetching}>
          <Search size={16} />
          Search
        </Button>
      </form>

      <section aria-live="polite" aria-busy={search.isFetching}>
        {!submittedQuery && (
          <p className="text-sm text-zinc-400">Search Seerr to see availability and this profile’s request status.</p>
        )}
        {search.isFetching && (
          <p role="status" className="flex items-center gap-2 py-6 text-sm text-zinc-400">
            <LoaderCircle size={17} className="animate-spin text-amber-400" /> Searching requests…
          </p>
        )}
        {search.isError && (
          <div role="alert" className="max-w-2xl rounded-2xl border border-amber-400/20 bg-amber-400/5 p-5">
            <h2 className="flex items-center gap-2 font-medium text-amber-100">
              <AlertCircle size={18} /> {unavailable ? "Requests are temporarily unavailable" : "Requests are not configured"}
            </h2>
            <p className="mt-2 text-sm text-zinc-400">
              {unavailable
                ? "The request service could not be reached. Try again shortly."
                : "This server has not connected Requests for this profile. Ask the server owner to configure it."}
            </p>
            {unavailable && (
              <Button type="button" variant="secondary" className="mt-4" onClick={() => void search.refetch()}>
                Retry search
              </Button>
            )}
          </div>
        )}
        {search.data?.state === "profile-unlinked" && (
          <div className="max-w-2xl rounded-2xl border border-zinc-800 bg-zinc-900/50 p-5">
            <h2 className="font-medium text-white">This profile isn’t linked</h2>
            <p className="mt-2 text-sm text-zinc-400">The server owner needs to link {profileName} to a Requests account.</p>
          </div>
        )}
        {search.data?.state === "ready" && search.data.items.length === 0 && (
          <div className="rounded-2xl border border-zinc-800 bg-zinc-900/40 p-6 text-sm text-zinc-400">
            No matching titles for “{submittedQuery}”. Try another search.
          </div>
        )}
        {search.data?.state === "ready" && search.data.items.length > 0 && (
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {search.data.items.map((item) => (
              <li key={`${item.type}:${item.id}`} className="min-w-0 rounded-2xl border border-zinc-800 bg-zinc-900/50 p-4">
                <h2 className="break-words font-medium text-white">{item.title}</h2>
                <p className="mt-1 text-xs capitalize text-zinc-500">{item.type}</p>
                {item.overview && <p className="mt-3 line-clamp-3 text-sm text-zinc-400">{item.overview}</p>}
                <dl className="mt-4 grid grid-cols-2 gap-3 border-t border-zinc-800 pt-3 text-xs">
                  <div>
                    <dt className="text-zinc-500">Availability</dt>
                    <dd className="mt-1 text-zinc-200">{statusLabel(item.availability)}</dd>
                  </div>
                  <div>
                    <dt className="text-zinc-500">Request status</dt>
                    <dd className="mt-1 text-zinc-200">{statusLabel(item.requestStatus)}</dd>
                  </div>
                </dl>
              </li>
            ))}
          </ul>
        )}
        {search.data?.state === "ready" && search.data.hasMore && (
          <p className="mt-4 text-xs text-zinc-500">Showing the first 20 matches.</p>
        )}
      </section>
    </main>
  )
}
