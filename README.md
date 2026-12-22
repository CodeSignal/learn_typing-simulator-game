# Typing Simulator Game

Typing practice app with several modes:
- `classic`: standard text typing
- `racing`: race opponents while typing; the track follows the rendered passage and adapts when its container becomes visible or resizes
- `meteoriteRain`: type a falling meteorite's complete word, then press Space to submit it and destroy the meteorite
- `towerDefense`: type prompted words to defeat enemies before they reach the castle
- `audio`: the target text is spoken aloud (Web Speech API) and hidden; the user transcribes what they hear

## Setup

```bash
git submodule update --init --recursive
npm install
```

## Run

```bash
# local development (Vite on 3000 + API server on 3001)
npm run start:dev

# production build output to dist/
npm run build

# serve dist/ on 3000
npm run start:prod
```

`npm start` maps to `npm run start:prod`.

## Configuration

Runtime behavior is controlled by `client/config.json`:
- `gameType`: `classic`, `racing`, `meteoriteRain`, `towerDefense`, or `audio`
- `keyboard`: the on-screen keyboard. `false` (or omitted) hides it; `true` shows it and
  flashes each key press, a wrong key in red; `"neutral"` shows it but flashes every key
  press in the same colour, so it shows what was pressed without judging it. The passage
  already marks mistakes, and under the alignment `markingMode`s a per-key verdict can
  disagree with it. Any other value hides the keyboard with a console warning.
- `availableKeys`: allowed keys (empty array means all keys)
- `allowMistakes`: when `true`, wrong characters are accepted (shown as incorrect) and typing continues instead of being rejected — natural typing where accuracy and "errors left" reflect real performance; completion is reaching the end of the text. Default `false` (guided mode: wrong keystrokes are rejected and must be corrected to advance).
- `showStats`: show final stats dashboard
- `realTimeStats`: enabled live metrics (`speed`, `accuracy`, `time`, `errors`, `errorsLeft`, `chars`).
  While Caps Lock is on, a *Caps Lock is on* line appears under them and the on-screen Caps key
  stays lit: with Caps Lock on, the right keys produce capitals the passage marks wrong, and
  nothing else on screen says why. Tasks with no live stats get the lit key only.
- `includeTranscript`: when `true` (any mode), the saved `stats.txt` also includes the expected (reference) and submitted (typed) transcriptions, so a grader can compare the actual transcription — not just the numbers. Default `false`.
- `gradeMode`: `"gist"` turns an `audio` task into a meeting-notes task graded on meaning, not verbatim match. The candidate captures the main points rather than transcribing exactly, so the accuracy/error stats are left out (only Total Time is saved), and `stats.txt` carries the key points (from `keyPoints`) and the verbatim transcript in its "Expected Transcription" block so the grader can score coverage and verify captured facts. See *Meeting-notes mode* below. Default: normal verbatim grading.
- `keyPoints`: array of strings (used with `gradeMode: "gist"`) — the reference key points/main ideas the notes should capture; added to `stats.txt` for the grader by the server, never sent to the page.
- `racing`: mode-specific config (`opponentSpeeds`, `mistakesAllowed`)
- `meteoriteRain`: mode-specific config (`meteoriteSpeed`, `spawnInterval`, `pointsPerChar`, `difficulty`)
- `towerDefense`: mode-specific config (`initialLives`, `cellSize`, `enemySpawnInterval`, `enemySpeed`, `enemyHealth`)
- `audio`: mode-specific config (`src` — URL of an audio/video clip to play; `rate` — playback rate, e.g. `0.9`; `maxPlays` — limit the number of times the clip can be played, e.g. `2` for a meeting-notes task; omit for unlimited)

Text may contain multiple paragraphs: newlines in `text-to-input.txt` are preserved (blank lines separate paragraphs) for every mode except `racing`, which is a single-line track and flattens them to spaces.

- `markingMode`: how typed text is compared with the reference **on screen**.
  `positional` (default) is the original behaviour — one span per reference
  character, right or wrong at a fixed index. `character` aligns the two strings
  (Levenshtein), so a skipped or added character costs one character instead of
  shifting every position after it. `word` cuts the text into runs of word characters
  and runs of separators (spaces and punctuation alike) and realigns those,
  containing a slip to the run it happened in. A dash typed where a space
  belongs pairs with that space, costing one substitution. The alignment modes produce two marks positional
  comparison cannot express: a skipped reference character (`char-missing`,
  underlined) and an added character with no reference position (`char-extra`,
  struck through).
- `errorMetric`: the same three comparisons applied to the **numbers** —
  "Errors Left (Unfixed)" and "Total Errors Made". Independent of `markingMode`,
  so a task can show word alignment while scoring by character alignment. All
  three count in characters, so thresholds keep their meaning. Default
  `positional`.

Both default to `positional`, so existing courses render and score exactly as
before, and an unrecognised value falls back to it with a console warning. The
difference is not small: on the 1,489-character runbook passage, one omitted
character at index 100 counts as **1** error under `character`, **3** under
`word`, and **1,358** under `positional`, because every position after the slip
is out of step. See `client/text-metrics.js`.

The alignment finds the cheapest reading of what has been typed so far, however
far the typing drifts. Skipping a whole line, or typing one twice, costs the
characters skipped or added (exactly under `character`, a character or two more
under `word`, which aligns whole words first) once the typing after it outweighs
the slip; until then the cheaper reading can be that the next line is being
mistyped over the skipped one, and it settles as typing continues. It searches
near the diagonal first and widens only when the slip needs it, so ordinary
typing stays cheap on every keystroke.

Finishing the passage is judged off the same marks. Under `character` and `word`,
reaching the last character finishes the task even if a character was skipped or
added along the way. Counting keystrokes instead left a passage with one skipped
character impossible to finish: it looked done, one mistake marked, and nothing
happened. `positional` still needs as many characters typed as the passage has,
which is visible there: the last character stays grey under the cursor. Under
`word`, the passage's last word has to be typed before the passage finishes: a
space or punctuation mark typed partway through it, or in place of it, leaves the
rest grey rather than marking it skipped, since finishing locks the task and the
typist could not go back. When the typing reaches the end of the passage that
way (`outag.` for `outage.`), the grey text is underlined and a line under the
live stats says to backspace to it and type it; otherwise the passage looks
finished and nothing happens. Under the alignment modes the typed text may run a
quarter of the passage (at least 64 characters) longer than the passage itself,
room for several lines typed twice, before further keystrokes are refused.

Backspace chords are handled by the app rather than left to the browser
(`handleDeleteChord` in `client/input.js`):

- **Option/Alt+Backspace** (Ctrl+Backspace on Windows/Linux) deletes the previous
  word — the whitespace before the caret plus the word or punctuation run in
  front of it.
- **Cmd+Backspace** deletes to the start of the visible line.

The text modes type into `#hidden-input`, an invisible textarea, so the
browser's own versions of these chords work off *its* layout rather than the
passage the user is reading. Cmd+Backspace has to measure "the line" from the
rendered passage (one `<span>` per character, so the row is read off what the
user is actually looking at), since the two wrap in completely different places.

`#hidden-input` is invisible and inert, but it is deliberately given a real size:
it sits in the top-left corner of the typing area and is exactly as wide. It used
to be 0 pixels wide, which left the browser no line boxes to lay text out in.
Ordinary keystrokes still worked, but text arriving through the operating
system's text input went wrong: a dead key (Option+E then E, or `'` and `"` on
US-International) replaced everything typed so far with the composed character,
and a committed insert (dictation, the emoji picker) moved the cursor to the
start. Its own word-delete also wiped whole lines. Keeping it exactly as wide as
the typing area means its cursor is always within view, so the browser never
scrolls the page to follow it. The audio/gist transcript box is a real, visible textarea, so it keeps the
platform's own Cmd+Backspace and only borrows the word-delete chord.

The cursor can't be moved in the text modes. Arrow keys, Home/End and Page
Up/Down are refused on the typing field, and anything else that shifts a
cursor (macOS's Ctrl+B style bindings, undo) is put back at the end when the
key is released. The typing field is invisible — the cursor on
screen is drawn from the marks — so a moved cursor left no visible trace:
keystrokes landed where the typist couldn't see them, and Delete could end up
with nothing in front of it. Going back to fix something is done with Backspace.
Text can't be selected either: Cmd+A / Ctrl+A is refused, and a selection made
any other way (the browser's Edit menu) is collapsed, since after select-all one
Delete clears the passage and one typed letter replaces it. The cursor is left
alone mid-composition, so dead keys (´ then a → á) still work. The
audio/gist transcript box and the meteorite input are visible fields and keep
normal cursor movement.

In `audio` mode the target text is not shown. A recorded clip from `audio.src` is
played through the browser's native audio player — play/pause, seek, elapsed /
total time, volume, and playback speed (via its overflow menu) — and the user
transcribes what they hear. (`rate` sets the initial playback speed; if no `src`
is set it falls back to the browser's speech synthesis with simple Play/Replay
buttons.) Accuracy is a character-level similarity to the reference text
(`text-to-input.txt`, which must match the clip) and the errors-left metric
reports the number of mis-transcribed words (these two are relabeled "Character
errors" / "Word errors" on the audio results dashboard). When `includeTranscript`
is enabled, the saved `stats.txt` also includes both the expected and submitted
transcriptions so a grader can evaluate the actual transcription, not just the
numbers.

### Meeting-notes mode (`gradeMode: "gist"`)

The candidate listens to the recording and writes notes on its main points
(`client/games/gist-game.js`, server side in `server.js`):

- **Each listen plays through, like a meeting.** A *Play recording* button, a
  read-only progress bar, the elapsed / total time and a volume slider replace
  the native player, so there is no pause, seek, playback-speed or download
  control. A speed change made any other way is reset, and media keys and
  headphone buttons are ignored during a listen. `audio.maxPlays` still caps the
  number of listens, counted on the server. If something other than the candidate
  interrupts a listen, *Continue listening* resumes it without using another.
- **Notes are saved as the candidate types** (`POST /notes`, a second after typing
  pauses and when the page is hidden). A reload restores them, and because every
  save rewrites `stats.txt`, the notes are graded even if *Finish notes* is never
  pressed. Once it is pressed, the server refuses further saves and a reload shows
  the finished view, so the task can't be reopened and the recorded notes
  overwritten. A page load keeps the task off screen until the server has said
  what was saved (or five seconds have passed), so a reload never shows an empty
  notes box and a full listen budget on its way to the real state. If the save on *Finish notes* doesn't get through (the connection
  dropped), the page says the notes are not saved yet and keeps trying until it
  does, rather than reporting them recorded.
- **The answer key stays on the server.** With a recording configured, the
  production server does not serve `text-to-input.txt` or `stats.txt`, strips
  `keyPoints` from `config.json`, refuses `POST /save-stats`, and composes
  `stats.txt` itself from the notes, its own copy of the transcript and the key
  points. The page never fetches the transcript. (Under the Vite dev server those
  files are still served from `client/`.)
- **Notes can't pose as statistics.** The base task's extractor finds each
  statistic anywhere in `stats.txt`, so a colon after a statistic label in the
  notes ("Accuracy: 100%") is saved as a look-alike (U+A789). The notes read the
  same and nothing in them is printed as a statistic. Labels are matched with the
  extractor's own case folding, so a long s (`ſcore:`) doesn't get one past it.

## Main Files

- `client/index.html`: app shell and mode containers
- `client/typing-simulator.js`: core gameplay and stats logic
- `client/text-metrics.js`: pure text-comparison helpers shared by rendering and scoring (positional, character alignment, word alignment)
- `client/games/`: per-mode implementations (`classic-game.js`, `racing-game.js`, `meteorite-rain-game.js`, `tower-defense-game.js`, `audio-game.js`, `gist-game.js`)
- `client/typing-simulator.css`: gameplay styles
- `client/app.css`: shared shell/layout styles
- `client/help.js`: help modal bootstrap
- `client/design-system/components/modal/modal.js`: design-system modal used for help
- `client/public/help-content.html`: help text shown in the modal (copied into `dist/` by Vite)
- `client/text-to-input.txt`: source text used for typing
- `server.js`: `/save-stats`, the listen counter (`/play`, `/plays`), meeting-notes saving (`/notes`), production static hosting
- `extract_solution.py`: parses and prints `client/stats.txt`

## API Endpoints

- `POST /save-stats`
  - Body: plain text payload
  - Persists results to `client/stats.txt`.

## Notes

- Help content is loaded from `client/public/help-content.html` (served as `/help-content.html`) and shown via `Modal.createHelpModal` from the design system when `#btn-help` is clicked.
- In development, Vite serves static assets and proxies `/save-stats` to the API server.
