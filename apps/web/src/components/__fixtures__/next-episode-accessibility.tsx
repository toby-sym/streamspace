import React, { useState } from "react"
import { createRoot } from "react-dom/client"
import type { PlayerUpNext } from "../../lib/queue"
import { NextEpisodePrompt } from "../player-series"
import "../../styles.css"

const next: PlayerUpNext = {
  key: "fixture-s1-e2",
  queued: false,
  heading: "Next on Fixture Show",
  title: "The Long Way Home",
  detail: "S1 E2",
}

function Fixture() {
  const [result, setResult] = useState("Current episode: The First Night")
  const [dismissed, setDismissed] = useState(false)

  return (
    <main
      style={{
        position: "relative",
        height: 560,
        overflow: "hidden",
        background: "black",
        color: "white",
      }}
    >
      <p style={{ position: "absolute", left: 16, top: 16, color: "#a1a1aa", fontSize: 14 }}>
        {result}
      </p>
      {!dismissed && (
        <NextEpisodePrompt
          upNext={next}
          position={80}
          duration={100}
          paused={false}
          autoplay={false}
          visible
          onDismiss={() => setDismissed(true)}
          onWatchNow={() => {
            setResult("Started: The Long Way Home")
            setDismissed(true)
          }}
        />
      )}
      {dismissed && (
        <p
          style={{
            position: "absolute",
            bottom: 16,
            left: 16,
            color: "#d4d4d8",
            fontSize: 14,
          }}
        >
          Next episode action complete
        </p>
      )}
    </main>
  )
}

createRoot(document.getElementById("root")!).render(<Fixture />)
