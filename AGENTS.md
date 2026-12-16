# Repository Guidelines

## Product Context

This repository hosts a typing simulator game built with vanilla JavaScript and
the CodeSignal Design System.

Supported game modes are configured in `client/config.json`:
- `classic`: standard line-by-line typing flow
- `racing`: player car vs opponents progressing across the typed text
- `meteoriteRain`: type falling words before they hit the ground
- `towerDefense`: type prompted words to defeat enemies before they reach the castle
- `audio`: a recorded clip (`audio.src`, falling back to the Web Speech API) is played while the target text stays hidden; the user transcribes what they hear

The `allowMistakes` config flag (classic/text modes) toggles natural typing (wrong
characters are accepted and marked incorrect, completion is reaching the end of the
text) versus the default guided mode (wrong keystrokes are rejected until corrected).

The `keyboard` config flag takes `false` (hidden, the default), `true` (shown; a wrong
key flashes red), or `"neutral"` (shown; every key press flashes the same colour, so the
keyboard never judges a keystroke). The verdict is applied in one place, `highlightKey`
in `client/keyboard.js`, so every game mode honours it.

The `markingMode` config flag (text modes) chooses how typed text is compared with
the reference *on screen*: `positional` (default, the original behaviour — one span
per reference character, right or wrong at a fixed index), `character` (Levenshtein
alignment, so a skipped or added character costs one character rather than shifting
every position after it), or `word` (realign on runs of word characters and runs of
separators — spaces and punctuation alike — so a slip is contained to the run it
happened in). The alignment modes can produce two marks positional comparison cannot
express, `char-missing` and `char-extra`.

The `errorMetric` config flag (text modes) chooses the same three comparisons for the
*numbers* — "Errors Left (Unfixed)" and "Total Errors Made" — and is independent of
`markingMode`, so a task can show word alignment while scoring by character alignment.
Every metric counts in characters, so a task's thresholds keep their meaning. Finishing
a passage (`allowMistakes`) is judged off the `markingMode` marks too: nothing left to
type, rather than a keystroke count, so a skipped character can't make it unfinishable
(under `word`, only a later word counts as moving past a word, so the last word stays
pending until typed; a separator alone can't end the passage mid-word). When the typing
reaches the end of the passage with text still pending behind it, `renderText` sets
`state.textLeftBehind`: the pending text is underlined (`char-left-behind`) and the live
stats show a notice, the same way they show the Caps Lock one.
The alignments find the cheapest reading of the text typed so far, at any drift: they
start in a narrow band and widen until the result is provably optimal. "Cheapest" is
per mode: `character` minimises character edits; `word` minimises token edits first and
aligns characters only inside paired tokens, so its counts can run a little higher. A
skipped or repeated line is charged its own characters (exactly, under `character`)
once the typing after it outweighs it; until then the cheaper reading can be that the
next line is being mistyped over it. The error count under `character` is the
alignment's cost, computed from two rows of its table without building marks. The
typed-length cap (`maxTypedLength`) is the passage length under `positional`, which
leaves no room for extras; under `character` and `word` it adds the greater of 64
characters or a quarter of the passage, and input past it is cut off. Both flags
default to `positional`, leaving existing courses unchanged, and an unrecognised value
falls back to it with a console warning. See `client/text-metrics.js`.

The `includeTranscript` config flag (any mode) makes completion append the expected
and submitted transcriptions to `stats.txt` on submit — handled in `completion.js`
(`saveCompletionStats`, layered on top of the shared serializer so `stats.js` stays
untouched). The base task's `.codesignal/extract_solution.py` surfaces those
transcripts in STDOUT for the grader.

## Runtime Architecture

- `client/index.html`: single-page shell with containers and controls for classic, racing, meteorite rain, and tower defense modes
- `client/typing-simulator.js`: entry point and initialization orchestrator; wires DOM, listeners, focus management, config/text loading, and mode bootstrapping
- `client/state.js`: shared mutable state singleton used across all client modules
- `client/config.js`: loads and normalizes runtime configuration from `client/config.json`
- `client/text.js`: loads `client/text-to-input.txt`, initializes character state, renders text, and triggers completion for text-based modes
- `client/text-metrics.js`: pure text-comparison helpers shared by rendering and scoring — positional, character-alignment (Levenshtein) and word-alignment marking, plus the error counts derived from them
- `client/input.js`: central input and keydown handling with per-mode branches
- `client/keyboard.js`: visual keyboard rendering, key availability checks, and key highlighting, plus Caps Lock tracking (`trackCapsLock`: the lit Caps key and the notice under the live stats)
- `client/stats.js`: real-time/final stats calculation, stats parsing, and `/save-stats` persistence
- `client/completion.js`: completion screen and stats dashboard flow
- `client/restart.js`: reset and restart flow for all game modes
- `client/game-manager.js`: game factory/lifecycle coordinator that instantiates the active mode and starts its loops
- `client/games/classic-game.js`: classic mode adapter
- `client/games/racing-game.js`: racing mode behavior and animation
- `client/games/meteorite-rain-game.js`: meteorite rain gameplay loop
- `client/games/tower-defense-game.js`: tower defense gameplay loop and UI updates
- `client/games/audio-game.js`: audio dictation mode (plays the clip with an optional listen limit, captures the transcription, and triggers stats)
- `client/games/gist-game.js`: meeting-notes mode (`gradeMode: "gist"`), extending audio-game.js: a play-only player, notes autosaved to and restored from `/notes`, and a final save the server composes into `stats.txt`. `referenceStaysOnServer` in `client/config.js` and `isGistTask` in `server.js` must agree on which tasks keep their transcript and key points server-side
- `client/typing-simulator.css`: simulator visuals for all game modes
- `client/help.js`: help modal bootstrap
- `client/design-system/components/modal/modal.js`: design-system modal component used by help modal flow
- `client/public/help-content.html`: help guide loaded into the modal at runtime (Vite copies it into `dist/`)
- `client/config.json`: runtime feature toggles and mode parameters
- `client/text-to-input.txt`: source text used for typing content/word pool
- `server.js`: API server for `/save-stats`, the listen counter (`/play`, `/plays`), meeting-notes saving (`/notes`, which also composes the gist `stats.txt`), and production static hosting (which withholds a gist task's transcript, key points and stats file)
- `extract_solution.py`: utility that parses and prints `client/stats.txt`

## Development Commands

```bash
# first-time setup
git submodule update --init --recursive
npm install

# local dev (Vite on :3000, API server on :3001)
npm run start:dev

# production build
npm run build

# serve dist/ in production mode on :3000
npm run start:prod
```

## Data and API Contracts

- Text source: client fetches `./text-to-input.txt`
- Config source: client fetches `./config.json`
- Stats write path:
  - client POSTs plain text to `/save-stats`
  - server writes payload to `client/stats.txt`

## Contribution Rules

- Keep the app framework-free unless a migration is explicitly requested.
- Keep cross-cutting logic in the shared modules above; do NOT dump new behavior into `client/typing-simulator.js` unless it is truly initialization/orchestration code.
- Keep mode-specific gameplay inside `client/games/` and shared behavior in the top-level client modules.
- Preserve the `id` and class hooks used across `client/index.html`, `client/typing-simulator.js`, `client/help.js`, and the game modules.
- If you change gameplay behavior, update both `README.md` and `client/public/help-content.html`.
- If you add, remove, or rename client modules, update the runtime architecture sections in both this file and `README.md` in the same change.
- If you change config keys or API payloads, update this file and README in the same change.
- `client/app.css` contains shared shell styles; keep `client/index.html` and the design-system asset includes aligned to that file.

## Validation Checklist

- Run `npm run build` after JavaScript/CSS/HTML changes.
- For UI/flow changes, manually verify:
  - help modal opens from `#btn-help`
  - active game mode from `client/config.json` initializes the correct container and input flow
  - completion and restart flows still work
  - affected game loops still start/reset correctly (`racing`, `meteoriteRain`, `towerDefense`, `audio`)
  - stats persist to `client/stats.txt` through `/save-stats`
