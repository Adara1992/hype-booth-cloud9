# HYPE BOOTH — Direct the Show!

A 75-second event-booth game. You are not a player in the arena — you are the
**live show director**. Four camera feeds (Stage, Crowd, Mascot, Trophy) keep
throwing incidents at you: a sleepy crowd, a mascot blocking the shot, flickering
lights, a wobbling trophy. Tap the right **camera**, fire the right **effect**
(Crowd Wave, Confetti, Spotlight, Replay), build your combo, and keep the shared
**HYPE** meter alive. The queue behind you shouts the call — the booth becomes
the show.

Built for the Cloud9 × JetBrains hackathon, Category 3: Event Mini Game.

**Play the live demo:** https://adara1992.github.io/hype-booth-cloud9/

## How to play

- **Phase 1 (0–15s):** tap the camera named in the prompt. Keys `1–4`.
- **Phase 2–3:** tap the camera, then fire the effect. Keys `Q W E R`.
- Fast correct calls earn speed bonuses and **Perfect** marks.
- Combo multipliers ×2 / ×3 / ×4 at streaks of 3 / 6 / 10.
- Wrong calls and timeouts reset the combo and drain HYPE. HYPE at zero ends the show.
- Finish with a **C / B / A / S** rating, type your initials, and take the booth board.
- **Same Show** mode: everyone directs the identical seeded show that day — a fair
  leaderboard for a physical booth.
- `F` fullscreen (kiosk), `M` mute, sound/motion toggles on the attract screen.

## Why it fits a booth

- Understood in five seconds from the attract screen; one session is 75 seconds.
- Spectators participate: the queue reads the prompt and shouts the camera/effect.
- Attract mode, one-click rematch, local leaderboard, no login, runs offline from
  a static build, readable from queue distance, color + labels (never color alone).
- Festive feedback: incident entrances with per-incident symbols, effect-specific
  celebrations (wave arcs, confetti, spotlight cone, replay spin), combo milestone
  banners, glitch stamps on wrong calls, and an original synthesized soundtrack
  whose arpeggio climbs with your streak. **MOTION: CALM** keeps every label and
  badge while removing shake, sweeps, particles and pulsing.

## Tech

- **IntelliJ IDEA** — the whole project is developed in JetBrains IntelliJ IDEA
  (see [JETBRAINS.md](JETBRAINS.md)): `.idea/` project, run configurations for
  dev/test/build, inspection profile, code style, TypeScript service.
- **TypeScript + Phaser 3 + Vite** — painterly procedural art (gradients, brush
  strokes, grain), original synthesized sound, zero external assets.
- **Deterministic engine** (`src/engine.ts`): seeded incident scheduler with
  fairness guarantees (no back-to-back repeats, all four cameras covered early),
  pure scoring/rating logic, covered by Vitest unit tests.

## Run it

```bash
npm install
npm run dev     # local booth
npm test        # engine unit tests
npm run build   # static dist/ — host anywhere, works offline
npm run check:booth  # automated booth suite against a served build (BASE=…)
```

Or open the folder in IntelliJ IDEA and use the **HYPE BOOTH Dev / Tests / Build**
run configurations.

## License

MIT — see [LICENSE](LICENSE). All artwork, names, and sounds are original.
No Riot or Cloud9 assets are used in the game.
