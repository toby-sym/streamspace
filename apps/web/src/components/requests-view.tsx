import { useState, type FormEvent } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { AlertCircle, LoaderCircle, Search } from "lucide-react"
import { ApiError, api, type SeerrMockRequestResult, type SeerrRequestPreview } from "../lib/api"
import { Button } from "./ui/button"
import { Input } from "./ui/input"
import { PageHeader, pageClassName } from "./ui/page"

function statusLabel(value: string): string {
  return value.replaceAll("-", " ").replace(/\b\w/g, (letter) => letter.toUpperCase())
}

export function RequestsView({ profileId, profileName }: { profileId: string; profileName: string }) {
  const [input, setInput] = useState("")
  const [submittedQuery, setSubmittedQuery] = useState("")
  const [selectedSeasons, setSelectedSeasons] = useState<Record<number, number[]>>({})
  const queryClient = useQueryClient()
  const queryKey = ["seerr-search", profileId, submittedQuery]
  const search = useQuery({
    queryKey,
    enabled: submittedQuery.length > 0,
    queryFn: () =>
      api<SeerrRequestPreview>(
        `/v1/profiles/${encodeURIComponent(profileId)}/seerr/search?q=${encodeURIComponent(submittedQuery)}`,
      ),
    retry: false,
  })
  const request = useMutation({
    mutationFn: (body: { mediaId: number; mediaType: "movie" | "tv"; seasons?: number[] }) =>
      api<SeerrMockRequestResult>(
        `/v1/profiles/${encodeURIComponent(profileId)}/seerr/requests`,
        { method: "POST", body: JSON.stringify(body) },
      ),
    retry: false,
    onSuccess: (result) => {
      queryClient.setQueryData<SeerrRequestPreview>(queryKey, (previous) => {
        if (!previous || previous.state !== "ready") return previous
        return {
          ...previous,
          items: previous.items.map((item) => item.id === result.mediaId &&
            (item.type === "movie" ? "movie" : "tv") === result.mediaType
            ? { ...item, availability: result.availability, requestStatus: result.requestStatus }
            : item),
        }
      })
    },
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
        title="Add to Library"
        description={search.data?.state === "ready" && search.data.submissionMode === "mock"
          ? `Search titles and simulate profile requests for ${profileName}. This local mock does not contact Seerr.`
          : `Search Seerr titles and view request status for ${profileName}. Live request submission is disabled.`}
      />

      <form className="mb-6 flex w-full max-w-2xl flex-col gap-2 sm:flex-row" onSubmit={submit}>
        <label className="sr-only" htmlFor="seerr-title-search">Search movies and seasons to add to the library</label>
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
          <p className="text-sm text-zinc-400">Search Seerr for movies and seasons, then check this profile’s request and availability status. Live submissions are disabled.</p>
        )}
        {search.isFetching && (
          <p role="status" className="flex items-center gap-2 py-6 text-sm text-zinc-400">
            <LoaderCircle size={17} className="animate-spin text-amber-400" /> Searching requests…
          </p>
        )}
        {search.isError && (
          <div role="alert" className="max-w-2xl rounded-2xl border border-amber-400/20 bg-amber-400/5 p-5">
            <h2 className="flex items-center gap-2 font-medium text-amber-100">
              <AlertCircle size={18} /> {unavailable ? "Add to Library is temporarily unavailable" : "Add to Library is not configured"}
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
                {search.data?.state === "ready" && search.data.submissionMode === "mock" && item.requestStatus === "not-requested" && (
                  <div className="mt-4 border-t border-zinc-800 pt-4">
                    {item.type === "series" ? (
                      <fieldset>
                        <legend className="mb-2 text-xs font-medium text-zinc-300">Choose seasons to request</legend>
                        {item.seasons?.filter((season) => Number.isSafeInteger(season) && season > 0).map((season) => {
                          const checked = (selectedSeasons[item.id] ?? []).includes(season)
                          return (
                            <label key={season} className="mr-3 inline-flex min-h-11 items-center gap-2 text-sm text-zinc-200">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => setSelectedSeasons((current) => ({
                                  ...current,
                                  [item.id]: checked
                                    ? (current[item.id] ?? []).filter((value) => value !== season)
                                    : [...(current[item.id] ?? []), season],
                                }))}
                              />
                              Season {season}
                            </label>
                          )
                        })}
                        <Button
                          type="button"
                          className="mt-2 w-full"
                          disabled={request.isPending || !(selectedSeasons[item.id]?.length)}
                          onClick={() => request.mutate({ mediaId: item.id, mediaType: "tv", seasons: selectedSeasons[item.id] })}
                        >
                          {request.isPending && request.variables?.mediaId === item.id ? "Simulating request…" : "Simulate selected seasons"}
                        </Button>
                      </fieldset>
                    ) : (
                      <Button
                        type="button"
                        className="w-full"
                        disabled={request.isPending}
                        onClick={() => request.mutate({ mediaId: item.id, mediaType: "movie" })}
                      >
                        {request.isPending && request.variables?.mediaId === item.id ? "Simulating request…" : "Simulate request"}
                      </Button>
                    )}
                  </div>
                )}
                {request.isError && request.variables?.mediaId === item.id && (
                  <p role="alert" className="mt-3 text-sm text-amber-200">
                    {request.error instanceof ApiError && request.error.status === 400
                      ? "The selected season list is invalid. No request was queued."
                      : request.error instanceof ApiError && request.error.status === 409
                        ? "This title or season is already requested."
                        : request.error instanceof ApiError && request.error.status === 403
                          ? "This profile lacks request permission or has reached its request limit."
                        : "Could not confirm whether the request was accepted. It was not retried; refresh status before trying again."}
                  </p>
                )}
                {request.isSuccess && request.variables?.mediaId === item.id && (
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm">
                    <p role="status" className="text-amber-200">
                      {item.requestStatus === "approved" || item.availability === "available"
                        ? "Local mock status updated."
                        : "Queued in the local mock."}
                    </p>
                    <Button type="button" variant="secondary" size="sm" onClick={() => void search.refetch()}>
                      Refresh status
                    </Button>
                  </div>
                )}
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
