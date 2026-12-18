// @vitest-environment jsdom

import { act, createElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { flushProgressOutbox, progressOutboxStorageKey, usePlaybackProgress } from "./progress"

;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

describe("playback progress outbox", () => {
  let root: Root
  let host: HTMLDivElement
  let queryClient: QueryClient

  beforeEach(() => {
    host = document.createElement("div")
    document.body.append(host)
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    window.localStorage.clear()
  })

  afterEach(() => {
    act(() => root?.unmount())
    queryClient.clear()
    host.remove()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it("keeps a failed checkpoint and retries the newest position", async () => {
    let save: ((position: number, duration: number, force?: boolean) => Promise<void>) | undefined
    function Harness() {
      save = usePlaybackProgress(
        "00000000-0000-4000-8000-000000000001",
        "episode-1",
        { mediaType: "series", mediaId: "show", name: "Show", videoTitle: "Episode 1" },
        undefined,
        "user-1",
      ).save
      return null
    }

    let putAttempts = 0
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST") {
        putAttempts += 1
        if (putAttempts === 1) throw new Error("offline")
      }
      return new Response(JSON.stringify({ item: null }), { status: 200 })
    })
    vi.stubGlobal("fetch", fetchMock)

    root = createRoot(host)
    await act(async () => {
      root.render(
        createElement(QueryClientProvider, { client: queryClient }, createElement(Harness)),
      )
      await Promise.resolve()
    })
    expect(save).toBeDefined()
    await act(async () => {
      await save?.(10, 100, true)
    })

    const queued = JSON.parse(
      window.localStorage.getItem(progressOutboxStorageKey("user-1")) ?? "[]",
    )
    expect(queued).toHaveLength(1)
    expect(queued[0].positionMs).toBe(10_000)

    await act(async () => {
      await save?.(20, 100, true)
    })

    expect(window.localStorage.getItem(progressOutboxStorageKey("user-1"))).toBeNull()
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining(
        "/v1/profiles/00000000-0000-4000-8000-000000000001/progress/operations",
      ),
      expect.objectContaining({ method: "POST" }),
    )
    const putBodies = fetchMock.mock.calls
      .map(([, init]) => init?.body)
      .filter((body): body is string => typeof body === "string")
      .map((body) => JSON.parse(body))
    expect(putBodies.at(-1)?.operation.positionMs).toBe(20_000)
  })

  it("keeps a final checkpoint with its original profile, episode, and source", async () => {
    type Context = {
      profileId: string
      videoId: string
      metadata: {
        mediaType: string
        mediaId: string
        name: string
        videoTitle: string
        season: number
        episode: number
      }
      source: { addonId: string; sourceKey: string; kind: "url" }
    }
    const first: Context = {
      profileId: "profile-one",
      videoId: "episode-one",
      metadata: {
        mediaType: "series",
        mediaId: "show",
        name: "Show",
        videoTitle: "First episode",
        season: 1,
        episode: 1,
      },
      source: { addonId: "addon-one", sourceKey: "source-one", kind: "url" },
    }
    const second: Context = {
      profileId: "profile-two",
      videoId: "episode-two",
      metadata: {
        mediaType: "series",
        mediaId: "show",
        name: "Show",
        videoTitle: "Second episode",
        season: 1,
        episode: 2,
      },
      source: { addonId: "addon-two", sourceKey: "source-two", kind: "url" },
    }
    const posts: Array<{ url: string; body: { operation: Record<string, unknown> } }> = []
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST") {
        posts.push({ url: String(input), body: JSON.parse(String(init.body)) })
        return new Response(JSON.stringify({ accepted: true, generation: 1, revision: 1 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      }
      return new Response(JSON.stringify({ item: null }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    })
    vi.stubGlobal("fetch", fetchMock)

    let save: ((position: number, duration: number, force?: boolean) => Promise<void>) | undefined
    function Harness({ context }: { context: Context }) {
      save = usePlaybackProgress(
        context.profileId,
        context.videoId,
        context.metadata,
        context.source,
        "account-one",
      ).save
      return null
    }
    const render = async (context: Context) => {
      await act(async () => {
        root.render(
          createElement(
            QueryClientProvider,
            { client: queryClient },
            createElement(Harness, { context }),
          ),
        )
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
    }

    root = createRoot(host)
    await render(first)
    await act(async () => {
      await save?.(52, 100, true)
    })
    await render(second)

    const firstProfilePosts = () =>
      posts.filter((post) => post.url.includes("/profiles/profile-one/progress/operations"))
    const previousEpisodeCheckpoint = firstProfilePosts().at(-1)?.body.operation
    expect(previousEpisodeCheckpoint).toMatchObject({
      identity: { videoId: "episode-one", season: 1, episode: 1 },
      videoTitle: "First episode",
      playbackSource: first.source,
      positionMs: 52_000,
    })

    await act(async () => {
      window.dispatchEvent(new Event("pagehide"))
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    expect(
      posts.some((post) => post.url.includes("/profiles/profile-two/progress/operations")),
    ).toBe(false)

    await act(async () => {
      await save?.(8, 100, true)
    })
    const newEpisodeCheckpoint = posts
      .filter((post) => post.url.includes("/profiles/profile-two/progress/operations"))
      .at(-1)?.body.operation
    expect(newEpisodeCheckpoint).toMatchObject({
      identity: { videoId: "episode-two", season: 1, episode: 2 },
      videoTitle: "Second episode",
      playbackSource: second.source,
      positionMs: 8_000,
    })
  })

  it("retries a persisted checkpoint with the same operation ID", async () => {
    const key = progressOutboxStorageKey("user-1")
    window.localStorage.setItem(
      key,
      JSON.stringify([
        {
          operationId: "00000000-0000-4000-8000-000000000099",
          profileId: "00000000-0000-4000-8000-000000000001",
          videoId: "episode-1",
          mediaType: "series",
          mediaId: "show",
          name: "Show",
          positionMs: 10_000,
          durationMs: 100_000,
          checkpointSessionId: "session-1",
          checkpointSequence: 1,
          checkpointUpdatedAt: "2026-08-23T00:00:00.000Z",
        },
      ]),
    )
    const operationIds: string[] = []
    let attempts = 0
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body))
        operationIds.push(body.operationId)
        attempts += 1
        if (attempts === 1) throw new Error("offline")
        return new Response(JSON.stringify({ accepted: true, generation: 1, revision: 1 }), {
          status: 200,
        })
      }),
    )

    await flushProgressOutbox("user-1")
    await flushProgressOutbox("user-1")

    expect(operationIds).toEqual([
      "00000000-0000-4000-8000-000000000099",
      "00000000-0000-4000-8000-000000000099",
    ])
    expect(window.localStorage.getItem(key)).toBeNull()
  })
})
