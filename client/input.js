// input.js — input event handling for all game modes

import { state } from './state.js';
import { highlightKey, isKeyAvailable } from './keyboard.js';
import { renderText } from './text.js';
import { updateRealtimeStats } from './stats.js';
import { countNewErrors, maxTypedLength } from './text-metrics.js';

export function handleInput(e) {
  let input = e.target.value;

  // Special handling for meteorite rain game (word-based typing)
  if (state.config.gameType === 'meteoriteRain' && state.currentGame) {
    // Don't allow typing if game hasn't started
    if (!state.currentGame.hasStarted) {
      e.target.value = '';
      return;
    }

    // Filter out unavailable keys if availableKeys is configured
    if (state.availableKeysSet.size > 0) {
      let filteredInput = '';
      for (let i = 0; i < input.length; i++) {
        const char = input[i];
        if (isKeyAvailable(char)) {
          filteredInput += char;
        }
      }
      input = filteredInput;
      e.target.value = input;
    }

    // Update game with current typed word (no spaces allowed in word input)
    const currentWord = input.trim();
    if (state.currentGame.setTypedWord) {
      state.currentGame.setTypedWord(currentWord);
    }

    // Highlight keys for meteorite rain
    if (state.keyboardEnabled && currentWord.length > 0) {
      const lastChar = currentWord[currentWord.length - 1];
      highlightKey(lastChar, false);
    }

    return; // Don't process further for meteorite rain (Enter key handled in handleKeyDown)
  }

  // Special handling for tower defense game
  if (state.config.gameType === 'towerDefense' && state.currentGame) {
    // Don't allow typing if game hasn't started
    if (!state.currentGame.hasStarted) {
      // Start game immediately when user starts typing
      if (input.length > 0) {
        state.currentGame.beginGame();
        // Continue processing the input after starting the game
      } else {
        // No input yet, clear and return
        e.target.value = '';
        return;
      }
    }

    // Update typed word for tower defense (track only the current word being typed)
    // Extract the last word from input (everything after the last space)
    const lastSpaceIndex = input.lastIndexOf(' ');
    const previousTypedWord = state.currentGame.typedWord || '';
    if (lastSpaceIndex === -1) {
      // No space found, entire input is the current word
      state.currentGame.typedWord = input;
    } else {
      // Get everything after the last space
      state.currentGame.typedWord = input.substring(lastSpaceIndex + 1);
    }

    // Highlight keyboard key for the last character typed
    if (state.keyboardEnabled && state.currentGame.typedWord.length > previousTypedWord.length) {
      // A new character was added
      const lastChar = state.currentGame.typedWord[state.currentGame.typedWord.length - 1];
      const currentWord = state.currentGame.currentWord;

      if (currentWord && state.currentGame.typedWord.length <= currentWord.length) {
        // Check if the character is correct
        const expectedChar = currentWord[state.currentGame.typedWord.length - 1];
        const isError = lastChar !== expectedChar;
        highlightKey(lastChar, isError);
      } else {
        // Character beyond word length - treat as error
        highlightKey(lastChar, true);
      }
    } else if (state.keyboardEnabled && state.currentGame.typedWord.length < previousTypedWord.length) {
      // Backspace was used
      if (isKeyAvailable('backspace')) {
        highlightKey('backspace', false);
      }
    }

    // Update word display
    if (state.currentGame.updateWordDisplay) {
      state.currentGame.updateWordDisplay();
    }

    // Don't process further for tower defense (word-based, not character-based)
    // But allow the input to be stored normally
    return;
  }

  // Original character-by-character handling for other game types
  // Filter out unavailable keys if availableKeys is configured
  if (state.availableKeysSet.size > 0) {
    let filteredInput = '';
    for (let i = 0; i < input.length; i++) {
      const char = input[i];
      if (isKeyAvailable(char)) {
        filteredInput += char;
      }
    }
    input = filteredInput;
    e.target.value = input;
  }

  // Start timer on first keypress
  if (state.startTime === null && input.length > 0) {
    state.startTime = Date.now();
  }

  // Prevent typing beyond the end of the passage. Under the alignment marking
  // modes an extra character moves that end one keystroke further out, so the
  // limit comes from the marking mode rather than the passage length alone.
  const limit = maxTypedLength(state.config.markingMode, state.originalText.length);
  if (input.length > limit) {
    input = input.slice(0, limit);
    e.target.value = input;
  }

  // Editing commands (option+delete, cmd+z, select-and-retype) mean edits are
  // not always appended at the end, even though the cursor itself is kept at the
  // end (arrow keys are refused; see CURSOR_KEYS). Diffing by length and
  // slicing the tail desyncs the moment the caret leaves the end — every keystroke
  // then re-reads the same trailing character and the render drifts off-by-one.
  // Instead, reconcile the whole state from the input's real value each event, and
  // find the edited run by trimming the prefix and suffix that `input` still shares
  // with the previous value. What remains in `input` (positions [start, endCur)) is
  // the text this event inserted or substituted; each of those characters counts as
  // one keystroke. This is robust to insertions, deletions, and same-length
  // replacements alike, and needs no caret — which the value mutations above would
  // have reset to the end anyway.
  const prevTyped = state.typedText;
  let start = 0;
  const maxPrefix = Math.min(prevTyped.length, input.length);
  while (start < maxPrefix && prevTyped[start] === input[start]) {
    start++;
  }
  let endPrev = prevTyped.length;
  let endCur = input.length;
  while (endCur > start && endPrev > start && prevTyped[endPrev - 1] === input[endCur - 1]) {
    endPrev--;
    endCur--;
  }

  let lastInsertedChar = null;
  let lastInsertedIsError = false;
  // Every accepted keystroke counts, including any past the end of the passage:
  // under the alignment marking modes the text may run longer than the passage
  // (see maxTypedLength), and the keystroke that finishes it can be one of those.
  for (let pos = start; pos < endCur; pos++) {
    state.totalInputs++;
    lastInsertedChar = input[pos];
    lastInsertedIsError = pos >= state.originalText.length || input[pos] !== state.originalText[pos];
  }

  // How many of those keystrokes count as mistakes depends on the configured
  // metric. Positional charges one per position that no longer lines up, so a
  // single omission charges every character after it; the alignment metrics
  // charge for the slip itself and let the typing carry on (text-metrics.js).
  state.totalErrors += countNewErrors(state.config.errorMetric, prevTyped, input, state.originalText);

  // Guided mode (no allowMistakes; also racing) rejects everything from the first
  // character that doesn't match the expected text, so the user must fix it before
  // advancing. Racing is always guided because its finish requires every character
  // to be correct. Natural typing (allowMistakes, non-racing) keeps what was typed
  // — wrong characters show as incorrect and stay an "error left" until fixed.
  const naturalTyping = state.config.allowMistakes && state.config.gameType !== 'racing';
  if (!naturalTyping) {
    let correct = 0;
    while (correct < input.length && input[correct] === state.originalText[correct]) {
      correct++;
    }
    if (correct < input.length) {
      input = input.slice(0, correct);
      e.target.value = input;
    }
  }

  // Reconcile tracked text and per-character states from the actual input value.
  state.typedText = input;
  for (let i = 0; i < state.originalText.length; i++) {
    if (i < input.length) {
      state.charStates[i] = input[i] === state.originalText[i] ? 'correct' : 'incorrect';
    } else {
      state.charStates[i] = 'pending';
    }
  }

  renderText();
  updateRealtimeStats();

  // Highlight the keyboard for the most recent edit. This runs last on purpose:
  // the on-screen keyboard is decoration, and it must never be able to keep the
  // typed text and the stats from being painted.
  if (state.keyboardEnabled) {
    if (lastInsertedChar !== null) {
      highlightKey(lastInsertedChar, lastInsertedIsError);
    } else if (input.length < prevTyped.length && isKeyAvailable('backspace')) {
      highlightKey('backspace', false);
    }
  }
}

// Word characters for word-wise deletion. Runs of these form one "word"; runs
// of anything else (punctuation, symbols) form their own chunk, which is how
// native editors treat `foo.bar` as three deletions rather than one.
const WORD_CHAR = /[\p{L}\p{N}_]/u;

// Start offset of the word-wise deletion that ends at `caret`, matching the
// platform convention: swallow the whitespace right before the caret, then the
// single chunk before that. Returns `caret` when there is nothing to delete.
export function wordDeleteStart(value, caret) {
  let i = caret;

  // Whitespace immediately before the caret goes with the deletion, so
  // "brown fox |" deletes back through "fox".
  while (i > 0 && /\s/.test(value[i - 1])) {
    i--;
  }
  if (i === 0) {
    return 0;
  }

  const deletingWord = WORD_CHAR.test(value[i - 1]);
  while (i > 0 && WORD_CHAR.test(value[i - 1]) === deletingWord && !/\s/.test(value[i - 1])) {
    i--;
  }

  return i;
}

// Start offset of the visible row `rowIndex` sits on, or null when the passage
// has no layout to measure — it is hidden once the stats dashboard takes over
// after completion, and every rect would then read as zero, which would collapse
// the row onto the whole passage.
function visibleRowStart(chars, rowIndex) {
  if (!chars[rowIndex].parentElement.getClientRects().length) {
    return null;
  }

  // Round off sub-pixel layout noise so characters sharing a row compare equal.
  const rowTop = Math.round(chars[rowIndex].getBoundingClientRect().top);
  let i = rowIndex;
  while (i > 0 && Math.round(chars[i - 1].getBoundingClientRect().top) === rowTop) {
    i--;
  }

  return i;
}

// Start offset for a delete-to-start-of-line. The platform derives "the line"
// from the field's own layout, which is meaningless for the text modes: they
// type into an invisible textarea that wraps at its own width, while the
// passage the user actually reads is rendered elsewhere as one span per
// character and wraps somewhere else entirely. So take the row from those
// spans, and fall back to the logical line only in the modes that render no
// passage at all (tower defense, meteorite rain).
function lineDeleteStart(field, caret) {
  const cursor = field === state.hiddenInput ? document.querySelector('.cursor-position') : null;
  const chars = cursor && cursor.parentElement && cursor.parentElement.children;

  if (chars && chars.length) {
    // A caret one past the last span means the passage is fully typed and the
    // render stopped before appending the trailing cursor span, because
    // completion returns early; the final character is then the caret's row.
    const rowStart = visibleRowStart(chars, Math.min(caret, chars.length - 1));

    // An unmeasurable passage has no visible row to delete back to, so leave the
    // text alone rather than guessing at one.
    return rowStart === null ? caret : rowStart;
  }

  return field.value.lastIndexOf('\n', caret - 1) + 1;
}

function applyDelete(field, start, end) {
  if (start >= end) {
    return;
  }

  if (state.keyboardEnabled && isKeyAvailable('backspace')) {
    highlightKey('backspace', false);
  }

  // A visible text box (the audio/gist notes, the meteorite answer) has an undo
  // history the user relies on, and assigning `value` wipes it: Cmd+Z after an
  // over-eager word delete brought nothing back. Deleting through the editor
  // keeps the step undoable, and the editor fires the `input` event itself.
  if (field !== state.hiddenInput) {
    field.setSelectionRange(start, end);
    if (document.execCommand && document.execCommand('delete')) {
      return;
    }
  }

  field.value = field.value.slice(0, start) + field.value.slice(end);
  field.setSelectionRange(start, start);

  // Mirrors the Tab handler below: the value was changed programmatically, so
  // the consumers listening for `input` have to be told.
  field.dispatchEvent(new Event('input', { bubbles: true }));
}

// Backspace chords: Option/Alt (or Ctrl on Windows/Linux) deletes the previous
// word, Cmd deletes to the start of the line. The browser's own versions work
// off the invisible field's layout rather than the passage the user reads, and
// they used to fail outright while `#hidden-input` was 0 pixels wide (word
// delete wiped the whole line). Routing both chords through here makes every
// typing surface behave the same, off the layout the user is actually looking
// at.
export function handleDeleteChord(e) {
  if (e.key !== 'Backspace') {
    return false;
  }

  const field = e.target;
  if (!field || typeof field.value !== 'string') {
    return false;
  }

  const wordDelete = (e.altKey || e.ctrlKey) && !e.metaKey;
  // Cmd+Backspace only needs taking over on the hidden textarea. A real, visible
  // text box (the audio/gist transcript) already deletes the row the user sees,
  // so leave that one to the platform.
  const lineDelete = e.metaKey && !e.altKey && !e.ctrlKey && field === state.hiddenInput;
  if (!wordDelete && !lineDelete) {
    return false;
  }

  // A task that restricts the keyboard still always allows backspace, but keep
  // the chord honest about it rather than assuming.
  if (!isKeyAvailable('Backspace')) {
    e.preventDefault();
    return true;
  }

  e.preventDefault();

  const selectionStart = field.selectionStart ?? field.value.length;
  const selectionEnd = field.selectionEnd ?? selectionStart;

  // A selection deletes itself, exactly as a plain backspace would.
  if (selectionStart !== selectionEnd) {
    applyDelete(field, selectionStart, selectionEnd);
    return true;
  }

  const start = wordDelete
    ? wordDeleteStart(field.value, selectionStart)
    : lineDeleteStart(field, selectionStart);
  applyDelete(field, start, selectionStart);

  return true;
}

// Keys that only move the cursor. The typing field is invisible — the cursor on
// screen is drawn from the marks — so moving the real one leaves no trace: the
// next keystrokes land somewhere the typist can't see, and Delete can end up
// with nothing in front of it to remove. Typing here is linear, and going back
// to fix something is what Backspace is for.
const CURSOR_KEYS = new Set([
  'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'
]);

// The keys above are refused outright; this puts back anything else that still
// moves the cursor — macOS's Ctrl+B / Ctrl+P style bindings, undo — once the key
// is released. It also collapses a selection, which the typing field never
// needs: after select-all, one Delete clears the passage and one typed letter
// replaces it. Select-all is refused as a keystroke below, but the browser's
// Edit menu selects without sending one, so this also runs on `select`. It
// stays out of the way mid-composition, where a dead key (´ then a → á) is
// still being built and moving the cursor would break it.
export function keepCaretAtEnd(e) {
  const field = state.hiddenInput;
  if (!field || composing || (e && e.isComposing)) {
    return;
  }

  const end = field.value.length;
  if (field.selectionStart !== end || field.selectionEnd !== end) {
    field.setSelectionRange(end, end);
  }
}

// Whether an input method is mid-composition: a dead key, or a Japanese or
// Chinese IME building up text. Key events say so (isComposing), but `select`
// does not, and an IME may own a selection over the text it is composing, so
// keep track here and leave the cursor alone until the composition is done.
let composing = false;

export function trackComposition(e) {
  composing = e.type === 'compositionstart';
  if (!composing) {
    keepCaretAtEnd();
  }
}

// Keystrokes an input method is handling. During a composition the IME uses the
// arrow keys to move through its candidates or its segments, so they must reach
// it. `isComposing` covers the composition itself; keyCode 229 is how browsers
// mark a keystroke the IME has taken, including the one that starts it.
function isImeKeystroke(e) {
  return e.isComposing || e.keyCode === 229;
}

// Cmd+A on macOS, Ctrl+A elsewhere. On macOS Ctrl+A moves to the start of the
// line instead, which is refused just the same.
function isSelectAll(e) {
  return (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'a';
}

export function handleKeyDown(e) {
  if (e.target === state.hiddenInput && !isImeKeystroke(e) && (CURSOR_KEYS.has(e.key) || isSelectAll(e))) {
    e.preventDefault();
    return;
  }

  if (handleDeleteChord(e)) {
    return;
  }

  // Special handling for tower defense game
  if (state.config.gameType === 'towerDefense' && state.currentGame) {
    // If input is not focused and user starts typing, focus it
    if (state.hiddenInput && document.activeElement !== state.hiddenInput &&
        e.target !== state.hiddenInput &&
        !e.ctrlKey && !e.metaKey && !e.altKey &&
        e.key.length === 1 && e.key.match(/[a-zA-Z0-9\s.,!?;:'"()-]/)) {
      state.hiddenInput.focus();
      // Let the key event propagate to the input
      return;
    }

    // Game starts automatically when user types (handled in handleInput)
    // No need to start on space key press

    // Space key checks word completion if game has started
    if ((e.key === ' ' || e.key === 'Space') && state.currentGame.hasStarted) {
      // Prevent default to handle space ourselves
      e.preventDefault();

      // Get current input value (before space is added)
      const input = state.hiddenInput ? state.hiddenInput.value : '';

      // Update typed word to current input (last word before space)
      state.currentGame.typedWord = input;

      // Check if word is complete
      if (state.currentGame.checkWordCompletion && state.currentGame.checkWordCompletion()) {
        // Word completed - complete it and select next word
        if (state.currentGame.completeWord) {
          state.currentGame.completeWord();
        }
        // Clear the input for next word
        if (state.hiddenInput) {
          state.hiddenInput.value = '';
          state.currentGame.typedWord = '';
        }
      } else {
        // Word not complete - don't add space, just update display
        // User needs to complete the word first
      }

      // Update word display
      if (state.currentGame.updateWordDisplay) {
        state.currentGame.updateWordDisplay();
      }
    }

    return;
  }

  // Special handling for meteorite rain game - Space key submits word or starts game
  if (state.config.gameType === 'meteoriteRain' && state.currentGame) {
    // Space key submits word or starts game
    if (e.key === ' ' || e.key === 'Space') {
      e.preventDefault(); // Prevent default space behavior

      // If game hasn't started, start it
      if (!state.currentGame.hasStarted) {
        state.currentGame.beginGame();
        return;
      }

      if (state.meteoriteInput) {
        const wordToCheck = state.meteoriteInput.value.trim();
        if (wordToCheck.length > 0) {
          // Check if word matches a meteorite
          if (state.currentGame.checkWordMatch && state.currentGame.checkWordMatch(wordToCheck)) {
            // Word matched! Clear input
            state.meteoriteInput.value = '';
            if (state.currentGame.setTypedWord) {
              state.currentGame.setTypedWord('');
            }
          } else {
            // Word didn't match, clear input anyway (player can try again)
            state.meteoriteInput.value = '';
            if (state.currentGame.setTypedWord) {
              state.currentGame.setTypedWord('');
            }
          }
        }
      }
      return;
    }

    // Enter key can also start the game (for convenience)
    if ((e.key === 'Enter' || e.key === 'Return') && !state.currentGame.hasStarted) {
      e.preventDefault();
      state.currentGame.beginGame();
      return;
    }
  }

  // Handle Enter key for other game types - check availability but let textarea handle insertion
  if (e.key === 'Enter' || e.key === 'Return') {
    if (!isKeyAvailable('\n')) {
      e.preventDefault(); // Prevent if not available
      return;
    }

    // Check if we can still type (not beyond original text length)
    if (state.hiddenInput.value.length >= maxTypedLength(state.config.markingMode, state.originalText.length)) {
      e.preventDefault(); // Can't type beyond original text
      return;
    }

    // Let the browser handle the newline insertion naturally
    // Highlight keyboard key if enabled
    if (state.keyboardEnabled) {
      // Use setTimeout to highlight after the newline is inserted
      setTimeout(() => {
        highlightKey('\n', false);
      }, 0);
    }

    // The input event will fire naturally, no need to manually trigger
    return;
  }

  // Handle Tab key - manually insert tab character
  if (e.key === 'Tab') {
    e.preventDefault(); // Prevent tab from moving focus

    if (!isKeyAvailable('\t')) {
      return; // Key not available, don't insert
    }

    // Check if we can still type (not beyond original text length)
    if (state.hiddenInput.value.length >= maxTypedLength(state.config.markingMode, state.originalText.length)) {
      return; // Can't type beyond original text
    }

    // Get current cursor position
    const cursorPos = state.hiddenInput.selectionStart || state.hiddenInput.value.length;

    // Insert tab at cursor position
    const currentValue = state.hiddenInput.value;
    const newValue = currentValue.slice(0, cursorPos) + '\t' + currentValue.slice(cursorPos);

    // Update input value
    state.hiddenInput.value = newValue;

    // Move cursor after the inserted tab
    setTimeout(() => {
      state.hiddenInput.setSelectionRange(cursorPos + 1, cursorPos + 1);
    }, 0);

    // Highlight keyboard key if enabled
    if (state.keyboardEnabled) {
      highlightKey('\t', false);
    }

    // Manually trigger input event to process the tab
    const inputEvent = new Event('input', { bubbles: true });
    state.hiddenInput.dispatchEvent(inputEvent);

    return;
  }

  // Prevent unavailable keys from being typed (skip for meteorite rain - it has its own input)
  if (state.config.gameType !== 'meteoriteRain' && state.availableKeysSet.size > 0 && !isKeyAvailable(e.key)) {
    e.preventDefault();
    return;
  }

  // Prevent default behavior for backspace when at start (only for hiddenInput, not meteorite input)
  if (e.key === 'Backspace' && e.target === state.hiddenInput && state.hiddenInput.value.length === 0) {
    e.preventDefault();
  }
}
