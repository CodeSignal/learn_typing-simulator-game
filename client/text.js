// text.js — text loading and rendering

import { state } from './state.js';
import { showCompletionScreen } from './completion.js';
import { markText, nothingLeftToType } from './text-metrics.js';
import { referenceStaysOnServer } from './config.js';

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

export async function loadText() {
  // The transcript is the answer key of a meeting-notes task, and the server
  // does not serve it (see referenceStaysOnServer).
  if (referenceStaysOnServer(state.config)) {
    state.originalText = '';
    state.charStates.length = 0;
    return;
  }

  try {
    const response = await fetch('./text-to-input.txt');
    if (!response.ok) {
      throw new Error('Failed to load text file');
    }
    let raw = await response.text();
    // Normalize line endings so \r\n / \r behave like \n.
    raw = raw.replace(/\r\n?/g, '\n');
    if (state.config.gameType === 'racing') {
      // Racing is a single-line track — flatten newlines to spaces.
      raw = raw.replace(/\n/g, ' ');
    } else {
      // Preserve paragraph breaks for multi-paragraph texts. Trim trailing spaces
      // on each line and collapse 3+ blank lines to a single blank line so the
      // reference stays clean and typeable.
      raw = raw.replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n');
    }
    // Trim trailing whitespace/newlines from the whole passage.
    state.originalText = raw.trimEnd();

    // Initialize character states
    state.charStates.length = 0;
    for (let i = 0; i < state.originalText.length; i++) {
      state.charStates.push('pending');
    }

    renderText();

    // For tower defense, extract words and update display after text loads
    if (state.config.gameType === 'towerDefense' && state.currentGame) {
      if (state.currentGame.extractWords) {
        state.currentGame.extractWords();
      }
      if (state.currentGame.updateWordDisplay) {
        state.currentGame.updateWordDisplay();
      }
    }
  } catch (error) {
    console.error('Error loading text:', error);
    if (state.textContainer) {
      state.textContainer.innerHTML = '<p>Error: Could not load text file.</p>';
    }
  }
}

export function renderText() {
  // Audio dictation mode hides the target text and manages its own view.
  if (state.config.gameType === 'audio') {
    return;
  }

  // Calculate correct characters count
  let correctCharsCount = 0;
  for (let i = 0; i < state.charStates.length; i++) {
    if (state.charStates[i] === 'correct') {
      correctCharsCount++;
    }
  }

  // The configured marking mode decides what the typist is shown. Positional
  // yields one span per reference character, exactly as before; the alignment
  // modes can additionally report a skipped reference character or an added
  // one that belongs to no reference position (see text-metrics.js). Computed
  // up front because finishing the passage is judged off the same marks.
  const marks = markText(state.config.markingMode, state.typedText, state.originalText);

  // Completion threshold. Racing always requires the full passage (finish-line
  // semantics). In allowMistakes mode (classic/text) the user can type through
  // errors, so completion is reaching the end of the text — judged off the same
  // marks the typist is looking at, so a skipped character doesn't leave the
  // passage looking done but unfinishable. Otherwise it requires enough correct
  // characters (guided mode, where wrong keystrokes are rejected).
  const textLength = state.originalText.length;
  const isRacing = state.config.gameType === 'racing';
  const mistakesAllowed = state.config.racing?.mistakesAllowed ?? 0;
  const requiredCorrectChars = isRacing ? textLength : textLength - mistakesAllowed;
  const isComplete = textLength > 0 && (
    (!isRacing && state.config.allowMistakes)
      ? nothingLeftToType(marks)
      : correctCharsCount >= requiredCorrectChars
  );

  // The typing can reach the end of the passage with part of it still to type:
  // under word marking a letter dropped from the last word stays pending behind
  // the final punctuation ("outag." for "outage."), because a word is only past
  // once a later word is typed. The passage then looks finished, one letter a
  // shade greyer, and nothing happens. Say so (stats.js) and underline what is
  // left. Every other pending mark sits ahead of the typing, so the last mark
  // being reached while something is pending picks out exactly this state.
  state.textLeftBehind = !isComplete && !isRacing && !!state.config.allowMistakes &&
    marks.length > 0 && marks[marks.length - 1].op !== 'pending';

  if (isComplete) {
    console.log('Completion detected! Showing completion screen.');
    console.log('Correct chars:', correctCharsCount, 'Required:', requiredCorrectChars);

    // For racing game, mark player as winner if not already finished
    if (state.config.gameType === 'racing' && state.currentGame && !state.currentGame.isFinished) {
      state.currentGame.isFinished = true;
      state.currentGame.playerWon = true;
    }

    showCompletionScreen();
    return;
  }

  // Hide completion screen if visible
  if (state.completionScreen) {
    state.completionScreen.style.display = 'none';
  }

  // Render text based on game type
  const isTowerDefense = state.config.gameType === 'towerDefense';

  // For tower defense, only render the current word (handled by updateWordDisplay)
  if (isTowerDefense && state.currentGame) {
    if (state.currentGame.updateWordDisplay) {
      state.currentGame.updateWordDisplay();
    }
    return; // Word display is handled separately
  }

  let html = '';

  // The cursor follows the typing, which is the last mark that consumed a typed
  // character \u2014 under alignment that is not the same as the first untyped one,
  // because skipped characters are marked behind it.
  let currentPosition = 0;
  for (let i = 0; i < marks.length; i++) {
    if (marks[i].op !== 'pending' && marks[i].op !== 'missing') {
      currentPosition = i + 1;
    }
  }

  const OP_CLASS = {
    match: 'char-correct',
    substitute: 'char-incorrect',
    missing: 'char-missing',
    extra: 'char-extra',
    pending: 'char-pending'
  };

  for (let i = 0; i < marks.length; i++) {
    const char = marks[i].char;
    let className = OP_CLASS[marks[i].op];

    // Handle special characters that need escaping
    let displayChar = char;
    const isSpace = char === ' ';
    if (isSpace) {
      // Use a normal (breakable) space in wrapping views so lines break between
      // words instead of mid-word. Racing is single-line, so keep it
      // non-breaking there to preserve the continuous track layout.
      displayChar = isRacing ? '\u00A0' : ' ';
      className += ' char-space'; // Add class to identify spaces
    } else if (char === '\n') {
      // For racing, convert newlines to spaces (single line display)
      displayChar = isRacing ? '\u00A0' : '<br>';
      if (isRacing) {
        className += ' char-space'; // Add class for newlines converted to spaces
      } else {
        // A newline has no visible glyph; the class lets CSS surface a marker
        // when it is mistyped (see .char-incorrect.char-newline).
        className += ' char-newline';
      }
    } else {
      displayChar = escapeHtml(char);
    }

    if (state.textLeftBehind && marks[i].op === 'pending') {
      className += ' char-left-behind';
    }

    // Add cursor class to the character at the typing position
    if (i === currentPosition) {
      className += ' cursor-position';
    }

    html += `<span class="${className}">${displayChar}</span>`;
  }

  // If all characters are typed, add a cursor position marker at the end
  if (currentPosition >= marks.length) {
    html += '<span class="char-pending cursor-position">\u00A0</span>';
  }

  // Use game's renderText method
  if (state.currentGame && state.currentGame.renderText) {
    state.currentGame.renderText(html);
  } else if (state.textContainer) {
    // Fallback to classic rendering
    state.textContainer.innerHTML = html;
  }

  // Update player position in racing game (car follows cursor)
  if (isRacing && state.currentGame && state.currentGame.updatePlayerPosition) {
    state.currentGame.updatePlayerPosition();
  }
}
