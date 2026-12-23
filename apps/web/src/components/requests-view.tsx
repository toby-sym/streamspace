import { useState, type FormEvent } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { AlertCircle, LoaderCircle, Search } from "lucide-react"
import {
  ApiError,
  api,
  type SeerrConnectionReadiness,
  type SeerrMockRequestResult,
  type SeerrOwnRequestList,
  type SeerrRequestPreview,
  type SeerrRequestSubmissionResult,
  type SeerrSessionLinkResult,
} from "../lib/api"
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
  const [linkEmail, setLinkEmail] = useState("")
  const [linkPassword, setLinkPassword] = useState("")
  const [linkMessage, setLinkMessage] = useState<string | null>(null)
  const [pendingRequest, setPendingRequest] = useState<{
    mediaId: number
    mediaType: "movie" | "tv"
    seasons?: number[]
    title: string
  } | null>(null)
  const queryClient = useQueryClient()
  const connectionKey = ["seerr-connection", profileId]
  const connection = useQuery({
    queryKey: connectionKey,
    queryFn: () =>
      api<SeerrConnectionReadiness>(
        `/v1/profiles/${encodeURIComponent(profileId)}/seerr/connection`,
      ),
    retry: false,
  })
  const unlink = useMutation({
    mutationFn: () =>
      api<{ state: "profile-unlinked"; canUnlink: false }>(
        `/v1/profiles/${encodeURIComponent(profileId)}/seerr/connection`,
        { method: "DELETE" },
      ),
    retry: false,
    onSuccess: () => {
      queryClient.setQueryData(connectionKey, { state: "profile-unlinked", canUnlink: false })
      queryClient.removeQueries({ queryKey: ["seerr-search", profileId] })
      queryClient.removeQueries({ queryKey: ["seerr-requests", profileId] })
      setSubmittedQuery("")
      setLinkEmail("")
      setLinkPassword("")
      setPendingRequest(null)
    },
  })
  const link = useMutation({
    mutationFn: () =>
      api<SeerrSessionLinkResult>(
        `/v1/profiles/${encodeURIComponent(profileId)}/seerr/connection`,
        { method: "POST", body: JSON.stringify({ email: linkEmail, password: linkPassword }) },
      ),
    retry: false,
    onSuccess: (result) => {
      setLinkPassword("")
      if (result.state === "linked") {
        setLinkEmail("")
        setLinkMessage(null)
        queryClient.invalidateQueries({ queryKey: connectionKey })
        queryClient.invalidateQueries({ queryKey: ["seerr-requests", profileId] })
        queryClient.invalidateQueries({ queryKey: ["seerr-search", profileId] })
      } else if (result.state === "invalid-credentials") {
        setLinkMessage("Seerr did not accept those sign-in details. Check them and try again.")
      } else if (result.state === "not-authorized") {
        setLinkMessage("Link a non-admin Seerr account. Admin accounts are not accepted for profile requests.")
      } else {
        setLinkMessage("Seerr could not verify this account right now. Try again later.")
      }
    },
    onError: () => {
      setLinkPassword("")
      setLinkMessage("Seerr account linking failed. Check the connection and try again.")
    },
  })
  const ownRequests = useQuery({
    queryKey: ["seerr-requests", profileId],
    enabled: connection.data?.state === "ready-for-read" && !connection.isError,
    queryFn: () =>
      api<SeerrOwnRequestList>(
        `/v1/profiles/${encodeURIComponent(profileId)}/seerr/requests`,
      ),
    retry: false,
  })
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
  const request = useMutation<SeerrRequestSubmissionResult | SeerrMockRequestResult, Error, { mediaId: number; mediaType: "movie" | "tv"; seasons?: number[] }>({
    mutationFn: (body: { mediaId: number; mediaType: "movie" | "tv"; seasons?: number[] }) =>
      api<SeerrRequestSubmissionResult | SeerrMockRequestResult>(
        `/v1/profiles/${encodeURIComponent(profileId)}/seerr/requests`,
        { method: "POST", body: JSON.stringify(body) },
      ),
    retry: false,
    onSuccess: (result) => {
      if (result.state !== "queued") {
        if (result.state === "submitted") {
          setPendingRequest(null)
          void queryClient.invalidateQueries({ queryKey: ["seerr-requests", profileId] })
          void queryClient.invalidateQueries({ queryKey: ["seerr-search", profileId] })
        }
        return
      }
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

  const submitLink = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setLinkMessage(null)
    link.mutate()
  }

  const submitLiveRequest = () => {
    if (!pendingRequest) return
    request.mutate({ mediaId: pendingRequest.mediaId, mediaType: pendingRequest.mediaType, seasons: pendingRequest.seasons })
  }

  const unavailable = !(search.error instanceof ApiError && search.error.status === 404)

  return (
    <main className={pageClassName}>
      <PageHeader
        title="Add to Library"
        description={search.data?.state === "ready" && search.data.submissionMode === "mock"
          ? `Search titles and simulate profile requests for ${profileName}. This local mock does not contact Seerr.`
          : search.data?.state === "ready" && search.data.submissionMode === "live"
            ? `Search Seerr and submit requests using ${profileName}’s linked account.`
            : `Search Seerr titles and view request status for ${profileName}.`}
      />

      <section
        aria-labelledby="seerr-connection-heading"
        className="mb-5 max-w-2xl rounded-2xl border border-zinc-800 bg-zinc-900/50 p-4"
        aria-live="polite"
        aria-busy={connection.isFetching || unlink.isPending}
      >
        <h2 id="seerr-connection-heading" className="text-sm font-semibold text-zinc-100">
          Seerr connection
        </h2>
        {connection.isLoading && (
          <p className="mt-2 text-sm text-zinc-400" role="status">Checking this profile’s Seerr connection…</p>
        )}
        {connection.isError && connection.error instanceof ApiError && connection.error.status === 404 && (
          <p className="mt-2 text-sm text-zinc-400" role="status">
            Profile linking is not configured on this server. Requests remain preview-only; no live submission is available.
          </p>
        )}
        {connection.isError && !(connection.error instanceof ApiError && connection.error.status === 404) && (
          <div className="mt-2 flex flex-wrap items-center justify-between gap-3" role="alert">
            <p className="text-sm text-amber-200">Connection status is unavailable. Requests remain preview-only.</p>
            <Button type="button" variant="secondary" size="sm" onClick={() => void connection.refetch()}>
              Retry status
            </Button>
          </div>
        )}
        {connection.data?.state === "profile-unlinked" && (
          <p className="mt-2 text-sm text-zinc-400" role="status">
            {profileName} is not linked to a Seerr account. A server-side profile link is required.
          </p>
        )}
        {connection.data?.state === "session-expired" && (
          <p className="mt-2 text-sm text-amber-200" role="status">
            The linked Seerr session expired. Reconnect this profile; live submissions remain disabled.
          </p>
        )}
        {connection.data?.state === "session-unavailable" && (
          <p className="mt-2 text-sm text-amber-200" role="status">
            The linked Seerr session could not be verified. Check the server-side connection for this profile.
          </p>
        )}
        {connection.data?.state === "no-request-permission" && (
          <p className="mt-2 text-sm text-amber-200" role="status">
            Linked for this profile, but the Seerr account has no request permission. Request actions remain preview-only.
          </p>
        )}
        {connection.data?.state === "ready-for-read" && (
          <p className="mt-2 text-sm text-emerald-200" role="status">
            {connection.data.canLink
              ? "This profile is linked to Seerr. Request status and eligible actions use this profile’s own Seerr session."
              : "Ready to read this profile’s request status. Live request submission is disabled; available actions are preview-only."}
          </p>
        )}
        {unlink.isError && (
          <p className="mt-2 text-sm text-amber-200" role="alert">
            Could not unlink this profile’s Seerr session. No other profile was changed.
          </p>
        )}
        {connection.data?.canUnlink && (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="mt-3"
            disabled={unlink.isPending}
            onClick={() => unlink.mutate()}
          >
            {unlink.isPending ? "Unlinking…" : `Unlink ${profileName} from Seerr`}
          </Button>
        )}
        {connection.data?.canLink && connection.data.state !== "ready-for-read" && (
          <form className="mt-4 grid max-w-md gap-3 border-t border-zinc-800 pt-4" onSubmit={submitLink}>
            <p className="text-sm text-zinc-300">Link this profile to its own non-admin Seerr account. The password is used once to verify the account; only the encrypted Seerr session is stored.</p>
            <label className="grid gap-1 text-sm text-zinc-300" htmlFor="seerr-link-email">
              Seerr email
              <Input id="seerr-link-email" type="email" autoComplete="username" maxLength={320} value={linkEmail} onChange={(event) => setLinkEmail(event.target.value)} required />
            </label>
            <label className="grid gap-1 text-sm text-zinc-300" htmlFor="seerr-link-password">
              Seerr password
              <Input id="seerr-link-password" type="password" autoComplete="current-password" maxLength={512} value={linkPassword} onChange={(event) => setLinkPassword(event.target.value)} required />
            </label>
            {linkMessage && <p role="alert" className="text-sm text-amber-200">{linkMessage}</p>}
            <Button type="submit" className="w-fit" disabled={link.isPending || !linkEmail.trim() || !linkPassword}>
              {link.isPending ? "Verifying Seerr account…" : "Link Seerr account"}
            </Button>
          </form>
        )}
      </section>

      {connection.data?.state === "ready-for-read" && (
        <section aria-labelledby="seerr-own-requests-heading" aria-live="polite" aria-busy={ownRequests.isFetching} className="mb-6 max-w-3xl">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 id="seerr-own-requests-heading" className="text-lg font-semibold text-white">Your Seerr requests</h2>
            <Button type="button" variant="secondary" size="sm" disabled={ownRequests.isFetching} onClick={() => void ownRequests.refetch()}>
              {ownRequests.isFetching ? "Refreshing…" : "Refresh requests"}
            </Button>
          </div>
          {ownRequests.isLoading && <p role="status" className="text-sm text-zinc-400">Loading this profile’s request status…</p>}
          {ownRequests.isError && <p role="alert" className="text-sm text-amber-200">This profile’s request status is temporarily unavailable. Try refreshing.</p>}
          {ownRequests.data?.state === "ready-for-read" && ownRequests.data.syntheticFixture && <p className="mb-2 text-xs text-amber-200">Synthetic test fixture — not a real Seerr request.</p>}
          {ownRequests.data?.state === "ready-for-read" && ownRequests.data.requests.length === 0 && (
            <p role="status" className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4 text-sm text-zinc-400">This Seerr account has no requests yet.</p>
          )}
          {ownRequests.data?.state === "ready-for-read" && ownRequests.data.requests.length > 0 && (
            <ul className="grid gap-3 sm:grid-cols-2">
              {ownRequests.data.requests.map((item, index) => (
                <li key={`${item.type}:${item.title ?? index}:${index}`} className="min-w-0 rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
                  <h3 className="break-words font-medium text-white">{item.title ?? "Untitled request"}</h3>
                  <p className="mt-1 text-xs capitalize text-zinc-500">{item.type}</p>
                  <dl className="mt-3 grid grid-cols-2 gap-3 border-t border-zinc-800 pt-3 text-xs">
                    <div><dt className="text-zinc-500">Request status</dt><dd className="mt-1 text-zinc-200">{statusLabel(item.requestStatus)}</dd></div>
                    <div><dt className="text-zinc-500">Availability</dt><dd className="mt-1 text-zinc-200">{statusLabel(item.availability)}</dd></div>
                  </dl>
                </li>
              ))}
            </ul>
          )}
          {ownRequests.data?.state === "session-expired" && <p role="status" className="text-sm text-amber-200">This profile’s Seerr session expired. Reconnect it to check request status.</p>}
          {ownRequests.data?.state === "session-unavailable" && <p role="status" className="text-sm text-amber-200">This profile’s Seerr session could not be verified.</p>}
          {ownRequests.data?.state === "no-request-permission" && <p role="status" className="text-sm text-zinc-400">This Seerr account cannot read request status.</p>}
        </section>
      )}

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
          <p className="text-sm text-zinc-400">Search Seerr for movies and seasons, then check this profile’s request and availability status.</p>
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
        {search.data?.state === "session-expired" && <p role="status" className="text-sm text-amber-200">This profile’s Seerr session expired. Relink it before searching or requesting.</p>}
        {search.data?.state === "session-unavailable" && <p role="alert" className="text-sm text-amber-200">This profile’s Seerr session could not be verified. Reconnect it or try again later.</p>}
        {search.data?.state === "no-request-permission" && <p role="status" className="text-sm text-zinc-400">This profile’s Seerr account does not have permission to search and request titles.</p>}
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
                {search.data?.state === "ready" && (search.data.submissionMode === "mock" || search.data.submissionMode === "live") && item.requestStatus === "not-requested" && (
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
                          onClick={() => {
                            const seasons = [...(selectedSeasons[item.id] ?? [])].sort((a, b) => a - b)
                            if (search.data?.state !== "ready" || search.data.submissionMode !== "live") {
                              request.mutate({ mediaId: item.id, mediaType: "tv", seasons })
                              return
                            }
                            setPendingRequest({ mediaId: item.id, mediaType: "tv", seasons, title: item.title })
                          }}
                        >
                          {request.isPending && request.variables?.mediaId === item.id
                            ? "Submitting request…"
                            : search.data?.submissionMode === "live" ? "Review selected seasons" : "Simulate selected seasons"}
                        </Button>
                      </fieldset>
                    ) : (
                      <Button
                        type="button"
                        className="w-full"
                        disabled={request.isPending}
                        onClick={() => {
                          if (search.data?.state === "ready" && search.data.submissionMode === "live") {
                            setPendingRequest({ mediaId: item.id, mediaType: "movie", title: item.title })
                          } else {
                            request.mutate({ mediaId: item.id, mediaType: "movie" })
                          }
                        }}
                      >
                        {request.isPending && request.variables?.mediaId === item.id
                          ? "Submitting request…"
                          : search.data?.submissionMode === "live" ? "Review request" : "Simulate request"}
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
                {request.isSuccess && request.variables?.mediaId === item.id && request.data?.state === "queued" && (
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
                {request.isSuccess && request.variables?.mediaId === item.id && request.data?.state === "duplicate" && (
                  <p role="status" className="mt-3 text-sm text-zinc-300">Seerr reports this title or season is already requested.</p>
                )}
                {request.isSuccess && request.variables?.mediaId === item.id && request.data?.state === "provider-rejected" && (
                  <p role="alert" className="mt-3 text-sm text-amber-200">Seerr rejected this request. Check this profile’s request permission and quota.</p>
                )}
                {request.isSuccess && request.variables?.mediaId === item.id && request.data?.state === "outcome-unknown" && (
                  <p role="alert" className="mt-3 text-sm text-amber-200">Seerr’s response was not confirmed. The request was not retried; refresh status before trying again.</p>
                )}
                {request.isSuccess && request.variables?.mediaId === item.id && request.data?.state === "submitted" && (
                  <p role="status" className="mt-3 text-sm text-emerald-200">Seerr accepted the request. Refresh status to see its latest state.</p>
                )}
                {request.isSuccess && request.variables?.mediaId === item.id && ["disabled", "profile-unlinked", "session-unavailable", "profile-session-mismatch", "not-authorized"].includes(request.data?.state ?? "") && (
                  <p role="alert" className="mt-3 text-sm text-amber-200">The request was not submitted. Recheck this profile’s Seerr connection and permission.</p>
                )}
              </li>
            ))}
          </ul>
        )}
        {pendingRequest && search.data?.state === "ready" && search.data.submissionMode === "live" && (
          <section aria-labelledby="seerr-confirm-request" className="mt-5 max-w-2xl rounded-xl border border-violet-400/30 bg-violet-400/5 p-4">
            <h2 id="seerr-confirm-request" className="font-medium text-white">Confirm request</h2>
            <p className="mt-1 text-sm text-zinc-300">
              Request <strong>{pendingRequest.title}</strong>{pendingRequest.seasons ? `, season${pendingRequest.seasons.length === 1 ? "" : "s"} ${pendingRequest.seasons.join(", ")}` : ""} for {profileName}’s linked Seerr account?
            </p>
            <p className="mt-2 text-xs text-zinc-400">This sends one request to Seerr. If the result is uncertain, Streamspace will not retry it automatically.</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button type="button" disabled={request.isPending} onClick={submitLiveRequest}>
                {request.isPending ? "Submitting…" : "Submit request"}
              </Button>
              <Button type="button" variant="secondary" disabled={request.isPending} onClick={() => setPendingRequest(null)}>Cancel</Button>
            </div>
          </section>
        )}
        {search.data?.state === "ready" && search.data.hasMore && (
          <p className="mt-4 text-xs text-zinc-500">Showing the first 20 matches.</p>
        )}
      </section>
    </main>
  )
}
