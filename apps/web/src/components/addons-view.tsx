import { useState } from "react"
import { useIsMutating, useMutation, useQueryClient } from "@tanstack/react-query"
import { ArrowDown, ArrowLeft, ArrowUp, Plus, RefreshCw, Trash2 } from "lucide-react"
import { api, type InstalledAddon, type Profile } from "../lib/api"
import { addonChangeFailureMessage, addonManifestFailureMessage } from "../lib/addon-diagnostics"
import { declaredAddonCapabilities } from "../lib/addon-capabilities"
import { loadManifest } from "../lib/core"
import { Button } from "./ui/button"
import { Input } from "./ui/input"
import { PageHeader, pageClassName } from "./ui/page"
import { SwitchIndicator } from "./ui/switch"
import { Section } from "./ui/section"

const ADDON_INSTALL_GUIDANCE =
  "Use a Stremio-compatible HTTPS manifest. Browser playback needs CORS access and supported codecs; byte-range support enables seeking."

export function AddonsView({
  profile,
  addons,
  onRefresh,
  onBack,
  backLabel = "Back to Home",
  addonsLoading = false,
  addonsError = false,
  addonsRefreshing = false,
}: {
  profile: Profile
  addons: InstalledAddon[]
  onRefresh: () => void | Promise<unknown>
  onBack?: () => void
  backLabel?: string
  addonsLoading?: boolean
  addonsError?: boolean
  addonsRefreshing?: boolean
}) {
  const queryClient = useQueryClient()
  const [changeNotice, setChangeNotice] = useState<{ profileId: string; text: string } | null>(null)
  const [changeFailure, setChangeFailure] = useState<{ profileId: string; text: string } | null>(null)
  const [installFeedback, setInstallFeedback] = useState<{
    profileId: string
    kind: "success" | "error"
    text: string
  } | null>(null)
  const pendingInstallCount = useIsMutating({
    mutationKey: ["profile-addon-install", profile.id],
  })
  const pendingChangeCount = useIsMutating({
    mutationKey: ["profile-addon-change", profile.id],
  })
  const pendingRemoveCount = useIsMutating({
    mutationKey: ["profile-addon-change", profile.id, "remove"],
  })
  const invalidate = (profileId: string) =>
    queryClient.invalidateQueries({ queryKey: ["addons", profileId] })
  const install = useMutation({
    mutationKey: ["profile-addon-install", profile.id],
    mutationFn: async ({
      profileId,
      manifestUrl,
    }: {
      profileId: string
      profileName: string
      manifestUrl: string
      alreadyInstalled: boolean
    }) => {
      const input = manifestUrl.trim()
      const normalizedUrl = input.startsWith("stremio://")
        ? `https://${input.slice("stremio://".length)}`
        : input
      const manifest = await loadManifest(normalizedUrl)
      await api(`/v1/profiles/${profileId}/addons`, {
        method: "POST",
        body: JSON.stringify({ manifestUrl: normalizedUrl, manifest }),
      })
    },
    onMutate: (variables) => {
      setInstallFeedback((current) =>
        current?.profileId === variables.profileId ? null : current,
      )
    },
    onSuccess: async (_data, variables) => {
      await invalidate(variables.profileId)
      setInstallFeedback({
        profileId: variables.profileId,
        kind: "success",
        text: variables.alreadyInstalled
          ? `This add-on was already installed for ${variables.profileName}; its manifest was refreshed and it remains under Installed.`
          : `Add-on installed for ${variables.profileName} and listed under Installed.`,
      })
    },
    onError: (error, variables) => {
      setInstallFeedback({
        profileId: variables.profileId,
        kind: "error",
        text: addonManifestFailureMessage(error),
      })
    },
  })
  const update = useMutation({
    mutationKey: ["profile-addon-change", profile.id, "update"],
    mutationFn: ({
      profileId,
      id,
      values,
    }: {
      profileId: string
      profileName: string
      addonName: string
      id: string
      values: { enabled?: boolean; position?: number }
    }) =>
      api(`/v1/profiles/${profileId}/addons/${id}`, {
        method: "PATCH",
        body: JSON.stringify(values),
      }),
    onMutate: (variables) => {
      setChangeNotice((current) =>
        current?.profileId === variables.profileId ? null : current,
      )
      setChangeFailure((current) =>
        current?.profileId === variables.profileId ? null : current,
      )
    },
    onSuccess: async (_data, variables) => {
      await invalidate(variables.profileId)
      const text =
        variables.values.enabled === undefined
          ? `Order saved for ${variables.addonName} in ${variables.profileName}'s profile.`
          : `${variables.values.enabled ? "Enabled" : "Disabled"} ${variables.addonName} for ${variables.profileName}.`
      setChangeNotice({ profileId: variables.profileId, text })
      setChangeFailure((current) =>
        current?.profileId === variables.profileId ? null : current,
      )
    },
    onError: (error, variables) => {
      setChangeFailure({
        profileId: variables.profileId,
        text: addonChangeFailureMessage("update", error),
      })
    },
  })
  const remove = useMutation({
    mutationKey: ["profile-addon-change", profile.id, "remove"],
    mutationFn: ({
      profileId,
      id,
    }: { profileId: string; id: string; addonName: string }) =>
      api(`/v1/profiles/${profileId}/addons/${id}`, { method: "DELETE" }),
    onMutate: (variables) => {
      setChangeNotice((current) =>
        current?.profileId === variables.profileId ? null : current,
      )
      setChangeFailure((current) =>
        current?.profileId === variables.profileId ? null : current,
      )
    },
    onSuccess: async (_data, variables) => {
      await invalidate(variables.profileId)
      setChangeNotice({
        profileId: variables.profileId,
        text: `Removed ${variables.addonName} from this profile.`,
      })
      setChangeFailure((current) =>
        current?.profileId === variables.profileId ? null : current,
      )
    },
    onError: (error, variables) => {
      setChangeFailure({
        profileId: variables.profileId,
        text: addonChangeFailureMessage("uninstall", error),
      })
    },
  })
  const currentInstallFeedback =
    installFeedback?.profileId === profile.id ? installFeedback : undefined
  const changeError = changeFailure?.profileId === profile.id ? changeFailure.text : undefined
  const currentChangePending = pendingChangeCount > 0
  const currentRemovePending = pendingRemoveCount > 0
  const currentChangeNotice =
    changeNotice?.profileId === profile.id ? changeNotice.text : undefined
  const refreshLabel = addonsLoading
    ? "Loading…"
    : addonsRefreshing
      ? "Refreshing…"
      : addonsError
        ? "Retry"
        : "Sync"

  return (
    <ViewShell
      title="Add-ons"
      description={`Changes apply to ${profile.name}'s profile only.`}
      actions={
        onBack ? (
          <Button
            type="button"
            variant="ghost"
            className="h-11 shrink-0 sm:h-10"
            onClick={onBack}
          >
            <ArrowLeft size={16} /> {backLabel}
          </Button>
        ) : undefined
      }
    >
      <Section title="Install from manifest" description={ADDON_INSTALL_GUIDANCE}>
        <div className="p-5">
          <form
            key={profile.id}
            className="flex flex-col gap-3 sm:flex-row"
            onSubmit={(event) => {
              event.preventDefault()
              const form = event.currentTarget
              const manifestUrl = String(new FormData(form).get("manifestUrl"))
              const submittedProfileId = profile.id
              const submittedUrl = comparableManifestUrl(manifestUrl)
              const alreadyInstalled =
                submittedUrl !== undefined &&
                addons.some((addon) => comparableManifestUrl(addon.manifestUrl) === submittedUrl)
              install.mutate(
                {
                  profileId: submittedProfileId,
                  profileName: profile.name,
                  manifestUrl,
                  alreadyInstalled,
                },
                {
                  onSuccess: () => {
                    if (profile.id === submittedProfileId) form.reset()
                  },
                },
              )
            }}
          >
            <div className="min-w-0 flex-1">
              <label
                className="mb-1 block text-xs font-medium text-zinc-300"
                htmlFor="addon-manifest-url"
              >
                Manifest URL
              </label>
              <Input
                id="addon-manifest-url"
                name="manifestUrl"
                placeholder="https://your-addon.example/manifest.json"
                required
                className="min-h-11 sm:min-h-10"
              />
            </div>
            <Button
              className="h-11 w-full sm:mt-6 sm:h-10 sm:w-auto"
              disabled={pendingInstallCount > 0}
            >
              <Plus size={16} /> {pendingInstallCount > 0 ? "Verifying…" : "Install"}
            </Button>
          </form>
          {pendingInstallCount > 0 && (
            <p role="status" className="mt-3 text-sm text-zinc-300">
              Verifying and installing for {profile.name}…
            </p>
          )}
          {currentInstallFeedback?.kind === "success" && (
            <output className="mt-3 block text-sm text-emerald-300">
              {currentInstallFeedback.text}
            </output>
          )}
          {currentInstallFeedback?.kind === "error" && (
            <p role="alert" className="mt-3 text-sm text-red-400">
              {currentInstallFeedback.text}
            </p>
          )}
        </div>
      </Section>

      <Section
        className="mt-7"
        title="Installed"
        description="Higher sources are resolved first. Badges show manifest declarations; availability varies by title."
        actions={
          <Button
            size="sm"
            variant="ghost"
            className="h-11 sm:h-8"
            onClick={onRefresh}
            disabled={addonsLoading || addonsRefreshing}
          >
            <RefreshCw size={14} />
            {refreshLabel}
          </Button>
        }
      >
        {addonsError && (
          <p role="alert" className="mx-5 mt-3 text-sm text-red-400">
            Couldn’t load this profile’s add-ons. Check your connection and retry.
          </p>
        )}
        {changeError && (
          <p role="alert" className="mx-5 mt-3 text-sm text-red-400">
            {changeError}
          </p>
        )}
        {currentChangePending && (
          <p role="status" className="mx-5 mt-3 text-sm text-zinc-300">
            {currentRemovePending ? "Removing add-on…" : "Saving add-on changes…"}
          </p>
        )}
        {currentChangeNotice && (
          <p role="status" className="mx-5 mt-3 text-sm text-emerald-300">
            {currentChangeNotice}
          </p>
        )}
        {addonsLoading && (
          <p role="status" className="px-5 py-3 text-sm text-zinc-400">
            Loading installed add-ons…
          </p>
        )}
        <div className="divide-y divide-zinc-800" aria-busy={currentChangePending || undefined}>
          {addons.map((addon, index) => (
            <div
              className={`grid grid-cols-[3rem_minmax(0,1fr)] items-center gap-x-3 gap-y-3 p-4 sm:flex sm:gap-4 ${addon.enabled ? "" : "opacity-70"}`}
              key={addon.id}
            >
              <AddonLogo name={addon.manifest.name} logo={addon.manifest.logo} />
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{addon.manifest.name}</p>
                <p className="mt-1 line-clamp-1 text-xs text-zinc-400">
                  {addon.manifest.description ?? addon.manifestId}
                </p>
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <ul
                    aria-label="Manifest-declared capabilities"
                    className="flex flex-wrap gap-1.5"
                  >
                    {declaredAddonCapabilities(addon).map((capability) => (
                      <li
                        key={capability.id}
                        className="rounded-md border border-zinc-700/80 bg-zinc-950/50 px-1.5 py-0.5 text-[10px] leading-4 text-zinc-300"
                      >
                        {capability.label}
                      </li>
                    ))}
                  </ul>
                  <span
                    className={`rounded-md px-1.5 py-0.5 text-[10px] leading-4 ${
                      addon.enabled
                        ? "bg-emerald-950/70 text-emerald-300"
                        : "bg-zinc-800 text-zinc-400"
                    }`}
                  >
                    {addon.enabled ? "Enabled" : "Disabled"}
                  </span>
                </div>
              </div>
              <div className="col-span-2 flex items-center justify-end gap-1 sm:ml-auto sm:col-auto">
                <Button
                  size="icon"
                  variant="ghost"
                  className="size-11 aria-disabled:cursor-wait aria-disabled:opacity-60 sm:size-9"
                  aria-label={`Move ${addon.manifest.name} up`}
                  title="Move up"
                  disabled={index === 0}
                  aria-disabled={currentChangePending}
                  onClick={() => {
                    if (!currentChangePending) {
                      update.mutate({
                        profileId: profile.id,
                        profileName: profile.name,
                        addonName: addon.manifest.name,
                        id: addon.id,
                        values: { position: index - 1 },
                      })
                    }
                  }}
                ><ArrowUp size={15} /></Button>
                <Button
                  size="icon"
                  variant="ghost"
                  className="size-11 aria-disabled:cursor-wait aria-disabled:opacity-60 sm:size-9"
                  aria-label={`Move ${addon.manifest.name} down`}
                  title="Move down"
                  disabled={index === addons.length - 1}
                  aria-disabled={currentChangePending}
                  onClick={() => {
                    if (!currentChangePending) {
                      update.mutate({
                        profileId: profile.id,
                        profileName: profile.name,
                        addonName: addon.manifest.name,
                        id: addon.id,
                        values: { position: index + 1 },
                      })
                    }
                  }}
                ><ArrowDown size={15} /></Button>
                <button
                  type="button"
                  role="switch"
                  aria-checked={addon.enabled}
                  aria-label={`${addon.enabled ? "Disable" : "Enable"} ${addon.manifest.name}`}
                  aria-disabled={currentChangePending}
                  className="mx-1 grid size-11 place-items-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 aria-disabled:cursor-wait aria-disabled:opacity-60 sm:mx-2"
                  onClick={() => {
                    if (!currentChangePending) {
                      update.mutate({
                        profileId: profile.id,
                        profileName: profile.name,
                        addonName: addon.manifest.name,
                        id: addon.id,
                        values: { enabled: !addon.enabled },
                      })
                    }
                  }}
                >
                  <SwitchIndicator checked={addon.enabled} />
                </button>
                <Button
                  size="icon"
                  variant="ghost"
                  className="size-11 text-zinc-500 hover:text-red-400 aria-disabled:cursor-wait aria-disabled:opacity-60 sm:size-9"
                  aria-label={`Uninstall ${addon.manifest.name}`}
                  aria-disabled={currentChangePending}
                  title={`Uninstall ${addon.manifest.name}`}
                  onClick={() => {
                    if (
                      !currentChangePending &&
                      window.confirm(`Uninstall ${addon.manifest.name} from ${profile.name}?`)
                    ) {
                      remove.mutate({
                        profileId: profile.id,
                        addonName: addon.manifest.name,
                        id: addon.id,
                      })
                    }
                  }}
                ><Trash2 size={16} /></Button>
              </div>
            </div>
          ))}
          {!addonsLoading && !addonsError && addons.length === 0 && (
            <div className="p-10 text-center text-sm text-zinc-400">
              No add-ons installed for {profile.name}.
            </div>
          )}
        </div>
      </Section>
    </ViewShell>
  )
}

function comparableManifestUrl(value: string): string | undefined {
  const input = value.trim()
  const normalizedInput = input.startsWith("stremio://")
    ? `https://${input.slice("stremio://".length)}`
    : input
  try {
    const url = new URL(normalizedInput)
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) {
      return undefined
    }
    url.hash = ""
    return url.toString()
  } catch {
    return undefined
  }
}

/** Add-on artwork, contained so wide wordmarks are not cropped; a monogram when there is none. */
function AddonLogo({ name, logo }: { name: string; logo?: string }) {
  const [monogram, setMonogram] = useState(false)
  return (
    <div className="grid size-12 shrink-0 place-items-center overflow-hidden rounded-xl bg-zinc-800 ring-1 ring-white/5">
      {logo && !monogram ? (
        <img
          className="size-full object-contain p-1.5"
          src={logo}
          alt=""
          referrerPolicy="no-referrer"
          onError={() => setMonogram(true)}
        />
      ) : (
        <span className="font-display text-lg font-semibold text-zinc-300">
          {name.trim().charAt(0).toUpperCase() || "?"}
        </span>
      )}
    </div>
  )
}

export function ViewShell({
  title,
  description,
  actions,
  children,
}: {
  title: string
  description: string
  actions?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <main className={pageClassName}>
      <PageHeader title={title} description={description} actions={actions} />
      {children}
    </main>
  )
}
