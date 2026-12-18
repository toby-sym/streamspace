import { useState } from "react"
import { Film } from "lucide-react"

/** A lazy poster image with a stable placeholder for absent or unavailable artwork. */
export function PosterArtwork({ src }: { src?: string }) {
  const [failedSource, setFailedSource] = useState<string>()

  if (!src || failedSource === src) {
    return (
      <span
        aria-hidden="true"
        className="grid h-full place-items-center text-zinc-600"
      >
        <Film />
      </span>
    )
  }

  return (
    <img
      className="h-full w-full object-cover"
      src={src}
      alt=""
      loading="lazy"
      decoding="async"
      width={300}
      height={450}
      onError={() => setFailedSource(src)}
    />
  )
}
