# JetBrains check run — 2026-12-17

Licences redeemed on the entrant's JetBrains Account on 2026-12-17 through the
Cloud9 x JetBrains hackathon: **All Products Pack** and **JetBrains AI
Ultimate** (both active; no payment method added, so they expire without
auto-renewal). Activating the local IDE still requires signing in with that
JetBrains Account inside IntelliJ IDEA (Help | Manage Subscriptions); that
sign-in was not performed in this workspace, so no GUI activation is claimed.

Everything below ran with the official **IntelliJ IDEA 2026.3**
(build IU-263.7307.200) already used for this project.

## Formatter (IntelliJ `format.sh`, project code style)

```
Formatting src/engine.ts...OK
Formatting src/main.ts...OK
Formatting tests/engine.test.ts...OK
3 file(s) scanned. 3 file(s) formatted.
```

No diff: the source was already in project style.

## Inspection (IntelliJ `inspect.sh`, project profile, scope `src/`)

| Inspection | Count | Triage |
| --- | ---: | --- |
| GrazieStyle | 0 | The 4 spelling findings from 2026-12-16 are fixed and stay fixed. |
| TypeScriptUnresolvedReference | 1696 | Headless false positives (Phaser types in `node_modules` not indexed headlessly); strict `tsc --noEmit` passes. |
| JSUnusedLocalSymbols | 95 | Same unresolved-Phaser cause. |
| JSUnusedGlobalSymbols | 60 | Tween config properties + exported engine API used by tests. |
| TypeScriptValidateTypes | 1 | False positive on `Phaser.Scene` base constructor. |
| TypeScriptCheckImport | 1 | False positive; Vite/tsc resolve `phaser`. |

No new real findings; nothing to fix.

## Tests, build, booth suite

- `npm test`: **19/19 passed** (Vitest, deterministic engine).
- `npm run build`: succeeded (`tsc --noEmit` strict + Vite; JS gzip 360 kB).
- `npm run check:booth` against the preview build: **20/20 passed**,
  load 2092 ms, 46.5 fps headless software canvas, heap +1.09 MB,
  zero external requests.

## Debugger evidence

- New committed run configuration **HYPE BOOTH Debug**
  (`.idea/runConfigurations/HYPE_BOOTH_Debug.xml`, JavaScript Debug against
  the Vite dev server at `http://127.0.0.1:5173`) for breakpoint debugging in
  IntelliJ IDEA Ultimate.
- A real V8-inspector breakpoint session (the protocol the IntelliJ
  JavaScript debugger speaks) was run against the compiled engine:
  breakpoint inside `applyAnswer` hit at line 201, frame variables read live
  (`result: "correct"`, `speedRatio: 0.9`, `combo: 0`, `score: 0` before the
  answer was applied), then resumed to completion
  (`TARGET_DONE 15 288 288 1` — 15 scheduled incidents, 288 points, combo 1).
  This was a protocol-level session, not a GUI session; it is documented as
  such and no GUI debugging is claimed.

## AI Ultimate

JetBrains AI Ultimate is licensed on the account but has not been used to
write or change this game, so there is still no `AI_SHOWCASE.md` and no
AI-workflow claim. If Junie/Air/AI Assistant is genuinely used later, that
use will be documented then.

## Local activation attempt (2026-12-17, later)

The IntelliJ IDEA GUI was opened on this project in a virtual display:
project trusted (persisted in `trusted-paths.xml`), **HYPE BOOTH Booth
Check** run configuration loaded, status pill "Unlock Ultimate" (free tier;
the 30-day trial was not started or consumed). Help | Manage Subscriptions
shows "IntelliJ IDEA / No subscription" with JetBrains Account / Activation
code / License server options.

Clicking "Log In to JetBrains Account" fails before any browser opens: this
workspace's network policy denies direct TCP connections from the IDE's Java
process (verified down to a plain socket to localhost; the egress proxy
answers "Other TCP connections is turned off for this assistant"). Manual
proxy settings and a localhost forward proxy cannot help because the IDE
process itself may not open TCP sockets. No payment method was added and no
licence bypass was attempted.

Remaining official routes: (1) download the **offline activation code** for
the All Products Pack licence from the JetBrains Account licences page and
apply it via Manage Subscriptions → Activation code; (2) relax the workspace
network policy (`other_tcp`) so the IDE can sign in online, which would also
enable AI Assistant sign-in for AI Ultimate. Until one of those happens,
Ultimate activation in the local IDE is **not** claimed.

Re-run after the attempt, same official build: formatter 3 files OK, no
diff; inspection scope `src/` — GrazieStyle 0, TypeScriptUnresolvedReference
1747, JSUnusedLocalSymbols 95, JSUnusedGlobalSymbols 60,
TypeScriptValidateTypes 1, TypeScriptCheckImport 1 (same documented headless
false positives, no new real findings); `npm test` **19/19 passed**. The IDE
GUI also generated `.idea/vcs.xml` (Git mapping), committed as evidence.

## Offline activation completed (2026-12-17, later still)

The official offline activation code for the All Products Pack licence was
downloaded from the JetBrains Account licences page and applied in the IDE
GUI via Help | Manage Subscriptions → Activation code (the code itself is
not recorded anywhere in this repository). Manage Subscriptions then showed
"IntelliJ IDEA — Ultimate subscription, issued to Angga Gumelar, valid
through 2027-02-15". After an IDE restart the "Unlock Ultimate" pill is
gone, `disabled_plugins.txt` no longer disables the Ultimate plugin, and
the IDE log reports `AI is enabled=true`. Proof:
[jetbrains-ultimate-active-2026-12-17.png](jetbrains-ultimate-active-2026-12-17.png)
(top bar after restart + subscription dialog header; no code visible).

Re-run after activation, same official build IU-263.7307.200: formatter
3 files OK, no diff; inspection scope `src/` — GrazieStyle 0,
TypeScriptUnresolvedReference 1696, JSUnusedLocalSymbols 95,
JSUnusedGlobalSymbols 60, TypeScriptValidateTypes 1, TypeScriptCheckImport 1
(same documented headless false positives, no new real findings);
`npm test` **19/19 passed**. No payment method was added; no submission
was made from this check.
