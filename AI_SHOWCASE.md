# HYPE BOOTH — AI-Powered Workflow Story


## The game

HYPE BOOTH is a 75-second event mini game: you are the live broadcast
director of an esports show, switching between four cameras and firing
effects to keep the crowd's HYPE meter alive through random incidents.
Play it: https://adara1992.github.io/hype-booth-cloud9/

Demo video (2:24): https://youtu.be/q8JGcaUjs0Q

## IntelliJ IDEA Ultimate — where the game was built

IntelliJ IDEA 2026.3 (build IU-263.7307.200) was chosen deliberately over
a narrower web-only IDE because it covers TypeScript, testing, debugging,
Git, and inspections in one place.

Real moments from the build:

- The deterministic show engine (seeded incident scheduler, pure scoring)
  was shaped test-first in the IDE. Every fairness guarantee — identical
  "Same Show" for every player, no repeated incidents, early coverage of
  all four cameras — is a Vitest unit test run from the committed
  **HYPE BOOTH Tests** run configuration. 22/22 tests pass (19 original + Junie clamping test + FINAL CALL boundary tests).
- Five run configurations are committed in `.idea/runConfigurations/`:
  Dev, Tests, Build, Booth Check (automated function/performance suite,
  20/20), and Debug (JavaScript Debug against the Vite dev server).
- A headless inspection run with the project profile found 4 real spelling
  issues, which we fixed; the remaining findings were documented headless
  false positives, with strict `tsc --noEmit` as the authoritative gate.
  We rejected "fixing" the false positives — chasing them would have
  churned working code for no player benefit.
- Source is formatted with the IntelliJ command-line formatter using the
  committed project code style; a re-run shows no diff.
- Licences: All Products Pack and JetBrains AI Ultimate were redeemed
  through the hackathon on 2026-12-17, no payment method added. Local
  Ultimate activation was completed with JetBrains' official offline
  activation code because this workspace's network policy blocks direct
  TCP from the IDE process; the subscription shows valid through
  2027-02-15. Proof screenshot is in the repo docs.

## Junie — first real task, accepted

Junie CLI 26.12.2 (4327.12) was installed from the official installer on
30 December 2026. A first authorization attempt succeeded in a cloud
browser but redirected to that browser's localhost, so the CLI on our
machine never received it — a real stuck moment. The fix was Junie's
manual-code flow (`m` on the waiting screen), which redirects to a
JetBrains callback page showing a code to paste into the CLI. The first
manual code then failed on TLS (see below); after importing our egress
CA into Junie's truststore and authorizing again, Junie signed in on
30 December evening.

First real task, on a working copy so the live build was never at risk.
Prompt given to Junie:

> Add exactly one meaningful unit test to tests/engine.test.ts for an
> uncovered edge case in src/engine.ts (for example speedRatio clamping
> in applyAnswer, or another real gap you find). Do not change anything
> under src/ unless you find a genuine bug - if so, stop and report it
> instead of fixing. Run npm test and report the result. Keep the test
> in the existing style.

What Junie did (about 0.05 credits): read the engine and its tests,
planned first, then added exactly one test (+16 lines),
`clamps out-of-range speed ratios to the scoring endpoints`, proving
`applyAnswer` with speed ratios -0.5 and 1.5 behaves exactly like 0 and
1 — comparing both returned points and the complete resulting state. It
changed nothing under `src/` and ran the suite: 20/20 tests pass
(baseline was 19/19).

Our decision: **accepted**. We verified independently — the diff is
only that one test, production hashes are unchanged, and re-running
`npm test` ourselves also gives 20/20. The test covers a real uncovered
edge in the existing style with no churn. (At that moment it still lived
on the working copy; it was moved into the real repo with the owner's
approval on 30 December night.)

## JetBrains Air — first attempt stuck on IDE sign-in (historical; later solved, see night update)

Air (com.intellij.air, 263.7307.200-linux-x86_64) is bundled in our
IntelliJ IDEA 2026.3 and the HYPE BOOTH project is registered in it. On
30 December evening we opened IntelliJ on a working copy specifically
to try Air after Junie authenticated. The IDE log is explicit: "No
JetBrains Account sign-in. Cannot load the AI terms document" and "Air
reads the own ACP agents of the user at start-up: None", even though
"AI is enabled=true for Air". Junie CLI authorization does not by
itself give Air a session; Air still needs JetBrains Account sign-in
inside the IDE. No Air task has run yet, and we do not claim otherwise.
Planned first real task once signed in, on a working copy: delegate one
small review/improvement task to an agent in Air, then record the
result and our accept/reject decision.

## What we rejected, and why

- Inspection false positives (above): rejected, documented, not churned.
- Claiming Junie/Air use before it happened: rejected. Junie is only
  claimed above after its first real task ran and was verified; Air is
  still not claimed at that point, because no Air session had run yet
  (it ran later that night — see the night update below).

### Update 30 Dec 2026 (evening): the TLS stuck moment, fixed

Pasting the manual authorization code into Junie CLI failed with
"Secure connection to JetBrains services failed" — our workspace egress
proxy performs TLS interception and Junie's Java runtime did not trust
its CA. We imported the egress CA into Junie's runtime truststore (and
IntelliJ's JBR truststore for Air) with keytool. A detour setting Java
proxy system properties made it worse (OkHttp tried TLS straight to the
proxy) and was reverted. Because restarting Junie starts a fresh PKCE
session, a fresh manual code was needed; with that code pasted, Junie
signed in and its first real task above ran and was accepted.

### Update 30 Dec 2026 (later evening): Air opened, FINAL CALL prepared, auth stuck twice

We found a way to open Air without IDE sign-in: a custom ACP agent
pointing at our local Junie CLI, registered in the Air New Session
menu. Junie really launched inside an Air session tab on the working
copy. The high-impact task we prepared for that session is a "FINAL
CALL" finale — double points in the last 15 seconds, with a banner,
a persistent indicator, and doubling popups — because the 75-second
show had no peak moment distinguishing its final stretch.

Then the machine restarted and Junie's authorization was lost. Two
fresh manual codes failed with the same TLS error: the egress CA had
rotated after the restart, and after re-importing it, the already
running Junie process still held the old truststore in memory. The
fix is a completely fresh Junie process, which loads the matching CA;
it is now waiting for a fresh manual code. No FINAL CALL code has
changed yet, and Air is not claimed as having completed the task
until that session actually runs the prompt and we verify the result.

### Update 30 Dec 2026 (night): Air + Junie shipped the FINAL CALL finale

With a fresh Junie process (which loads the rotated egress CA), manual
authorization succeeded, and a new Air session in IntelliJ launched Junie
through our custom ACP agent — logged in, model loaded, on the working
copy. We gave that Air/Junie session the high-impact task, verbatim:

> Implement a high-impact improvement to HYPE BOOTH in this working copy:
> a "FINAL CALL" finale. In the last 15 seconds of the 75-second show
> (elapsed >= 60s), correct calls earn double points. Requirements:
> (1) engine logic in src/engine.ts must be pure and unit-tested - expose
> the finale state/multiplier cleanly, keep applyAnswer backward
> compatible for existing tests if possible, and recalibrate rating
> thresholds only if your scoring change makes them trivially easy
> (justify in your report); (2) src/main.ts must make FINAL CALL
> unmistakable to the player and the queue: a clear banner/announcement
> when it starts, a persistent visible indicator while active, and points
> popups/feedback that show the doubling - English UI, readable at a
> glance, respecting the existing reduced-motion setting; (3) add
> meaningful unit tests for the finale boundary (just before vs at/after
> 60s) and doubled scoring; (4) run npm test and npx tsc --noEmit, report
> results; (5) do not change game name, controls, incident schedule
> fairness, or anything outside src/ and tests/. Keep the change focused
> and in the existing code style. Report exactly what you changed and why
> it improves the booth experience.

What Junie did in the Air session (about 0.11 credits, 4 minutes): it
explored the engine, display, and tests, wrote the boundary tests first
and watched them fail, then added pure `isFinalCall` /
`finalCallMultiplier` helpers and an optional elapsed-time argument to
`applyAnswer` (existing three-argument calls unchanged), a one-time
reduced-motion-aware FINAL CALL banner, a persistent "FINAL CALL ·
DOUBLE POINTS" badge, doubled-points popups, and queue shouts. It left
rating thresholds unchanged and justified it: the bonus applies only to
correct finale calls, while rating accuracy requirements and combo
rules still constrain strong ratings. Its run: 22/22 tests pass,
`tsc --noEmit` clean.

Our decision: **accepted**. We verified independently — read the diff
(only `src/engine.ts`, `src/main.ts`, `tests/engine.test.ts` differ from
the real repo), re-ran `npm test` ourselves (22/22) and
`npx tsc --noEmit` (clean). The change gives the finale a real peak
moment without touching the name, controls, or incident fairness. With the owner's approval it was moved into the real repo
(commit deb8f95) and deployed to the live demo on 30 December night;
a real gameplay screenshot of the finale was captured during the
30 December audit rounds.

All three tools have now genuinely been used on HYPE BOOTH: IntelliJ
IDEA Ultimate (build, tests, inspections, and hosting Air), Junie (first
test task, then FINAL CALL), and JetBrains Air (the delegation session
that ran FINAL CALL). No payment method was added at any point.

### Update 30 Dec 2026 (late night): Junie audit, four booth fixes accepted

We then gave Junie an audit task in a separate copy: judge the game as a
judge, booth operator, and phone player would hit it (desktop and phone,
touch-only play end to end, FINAL CALL clarity/fairness, reduced-motion,
sound), rank the gaps against the five Cloud9 criteria, and implement only
the top provably correct fixes. Air was tried first for this round and its
Send stayed blocked ("Cannot resolve project path for this request"), so
this audit ran in Junie CLI — we do not claim Air for it.

Junie (about 0.23 credits) found and fixed four verified gaps: phone
portrait fit plus a stale Phaser FIT canvas after rotation (portrait hint
and a scale refresh on resize, verified 693x390 landscape both ways);
keyboard-only initials on the results screen (per-letter touch controls,
and the untouched ACE placeholder can no longer pollute the leaderboard);
results never returning to attract on their own (20-second
activity-resettable idle timer that saves once and returns); and FINAL
CALL never being taught before it happens (attract copy now states the
final 15 seconds score 2x). It deliberately did not fix OS
prefers-reduced-motion not being read yet (the manual MOTION: CALM toggle
works and persists), and left rating thresholds and audio alone with
evidence. Its browser audit passed 28/28 on desktop and mobile emulation.

Our decision: **accepted all four**. We read the full diff, re-ran
`npm test` (22/22), `tsc --noEmit` (clean), and the production build
(clean) ourselves, preserved our earlier shout-wrap fix that Junie's
older base copy did not have, and committed the result to the real repo
(commit cc68dbf).

### Update 30 Dec 2026 (late night): demo video

Junie reviewed the demo-video narration script and made three suggestions,
all accepted (one with a wording modification): add a FINAL CALL line,
replace an outdated "do not claim Junie/Air" instruction with the accurate
three-tool story, and make the leaderboard line concrete. Air was not
re-run for the video, and we do not claim it edited the video. The final
2:24 demo video was published on 30 December 2026: https://youtu.be/q8JGcaUjs0Q
