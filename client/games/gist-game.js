// gist-game.js — Meeting-notes (gist) mode
// A variant of audio dictation where the candidate is NOT transcribing: they
// listen to a recording (a limited number of times) and write notes capturing
// its main points. The listen limit and the notes box come from AudioGame; this
// class changes how the recording plays, what the page says, and how the notes
// are saved.
//
// - Each listen plays through like a meeting: a play button instead of the
//   native player, so there is no pause, seek or playback-speed control.
// - The notes are saved to the server as the candidate types, so a reload
//   restores them and they are graded even if Finish is never pressed. Once
//   Finish is pressed the server refuses further saves, and a reload shows the
//   finished view instead of reopening the task. A page load shows nothing of
//   the task until it knows which of these it is.
// - The server composes the stats file and holds the reference (key points and
//   transcript); the page never receives it (see server.js, /notes).

import { state } from '../state.js';
import { updateRealtimeStats } from '../stats.js';
import { showRecordedResult } from '../completion.js';
import { AudioGame } from './audio-game.js';

// How long typing has to pause before the notes are saved.
const AUTOSAVE_DELAY_MS = 1000;

// Waits between attempts at the final save while it is not getting through;
// the last one repeats.
const FINAL_SAVE_RETRY_MS = [1000, 2000, 4000];

// How long a page load waits for the saved state before showing the task anyway.
const RESTORE_TIMEOUT_MS = 5000;

// Media keys, headphone buttons and the OS media controls drive the page's
// media session; with a handler set, the browser calls it instead of acting,
// so these do nothing during a listen.
const LOCKED_MEDIA_ACTIONS = ['pause', 'stop', 'seekbackward', 'seekforward', 'seekto', 'previoustrack', 'nexttrack'];

function formatClock(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '--:--';
  const whole = Math.floor(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

export class GistGame extends AudioGame {
  constructor() {
    super();
    this.player = document.getElementById('gist-player');
    this.listenButton = document.getElementById('btn-gist-listen');
    this.progressBar = document.getElementById('gist-progress');
    this.progressFill = document.getElementById('gist-progress-fill');
    this.timeEl = document.getElementById('gist-time');
    this.volumeInput = document.getElementById('gist-volume');

    this.saveTimer = null;
    this.lastSaved = null;
    this.saveRefused = false;

    this._onListen = this._onListen.bind(this);
    this._onVolume = () => {
      if (this.audioEl && this.volumeInput) this.audioEl.volume = Number(this.volumeInput.value);
    };
    // Playback speed is part of the pressure the task measures; put it back if
    // anything changes it.
    this._onRateChange = () => {
      const rate = this._configuredRate();
      if (this.audioEl && this.audioEl.playbackRate !== rate) this.audioEl.playbackRate = rate;
    };
    this._onPlayerChange = () => this._renderPlayer();
    this._onPageHide = () => this._saveNow({ beacon: true });
    this._onVisibility = () => {
      if (document.visibilityState === 'hidden') this._saveNow({ beacon: true });
    };
  }

  // Restarting would clear the notes and invite another attempt at a one-shot
  // listening task, so the restart / Start Over controls are hidden entirely.
  allowsRestart() {
    return false;
  }

  initialize() {
    super.initialize();

    // Notes, not a transcription: say so on screen, matching the task.
    const instructions = this.container && this.container.querySelector('.audio-instructions');
    if (instructions) instructions.textContent = 'Listen to the recording and take notes on its main points.';
    if (this.input) this.input.placeholder = 'Type your notes here…';
    if (this.submitButton) this.submitButton.textContent = 'Finish notes';

    if (this.hasAudioFile()) {
      // The play button stands in for the native player, whose controls
      // (pause, seek, speed, download) are exactly what a listen must not offer.
      this.audioEl.controls = false;
      this.audioEl.style.display = 'none';
      if (this.player) this.player.style.display = '';
      if (this.listenButton) this.listenButton.addEventListener('click', this._onListen);
      if (this.volumeInput) this.volumeInput.addEventListener('input', this._onVolume);
      for (const type of ['play', 'pause', 'ended', 'timeupdate', 'durationchange', 'loadedmetadata']) {
        this.audioEl.addEventListener(type, this._onPlayerChange);
      }
      this.audioEl.addEventListener('ratechange', this._onRateChange);
      this._lockMediaSession(true);
    }

    window.addEventListener('pagehide', this._onPageHide);
    document.addEventListener('visibilitychange', this._onVisibility);

    this._renderPlayer();
    this._showTaskWhenRestored();
  }

  // The saved state (the notes, the listens used, whether Finish was pressed)
  // lives on the server and arrives a moment after the page does. Until it
  // does, the task is kept off screen: showing it first puts up an empty notes
  // box and a full listen budget, then swaps them for what was saved or, on a
  // finished task, for the finished view. If the server does not answer in
  // time, the task is shown anyway, as it is when nothing was saved.
  async _showTaskWhenRestored() {
    this._setTaskShown(false);
    const restored = Promise.all([this._restoreNotes(), this.playsLoaded]);
    const timeout = new Promise((resolve) => setTimeout(resolve, RESTORE_TIMEOUT_MS));
    await Promise.race([restored, timeout]);
    if (!this.hasSubmitted) this._setTaskShown(true);
  }

  // The task is the recording and notes box plus the live timer under them.
  _setTaskShown(shown) {
    if (this.container) this.container.style.display = shown ? 'flex' : 'none';
    if (state.keyboardStatsWrapper) state.keyboardStatsWrapper.style.display = shown ? '' : 'none';
  }

  _configuredRate() {
    const rate = state.config.audio && state.config.audio.rate;
    return typeof rate === 'number' && rate > 0 ? rate : 1;
  }

  _lockMediaSession(locked) {
    if (typeof navigator === 'undefined' || !navigator.mediaSession) return;
    for (const action of LOCKED_MEDIA_ACTIONS) {
      try {
        navigator.mediaSession.setActionHandler(action, locked ? () => {} : null);
      } catch (e) { /* action not supported by this browser */ }
    }
  }

  // Start a listen, or carry on with one that something other than the
  // candidate interrupted (the browser losing the audio device, say). Carrying
  // on does not use up another listen: AudioGame counts only a play that starts
  // while no listen is in progress.
  _onListen() {
    if (!this.hasAudioFile() || this.hasSubmitted) return;
    if (!this.listenInProgress) {
      const max = this._maxPlays();
      if (max && this.playsUsed >= max) return;
      try { this.audioEl.currentTime = 0; } catch (e) { /* ignore */ }
    }
    const playing = this.audioEl.play();
    if (playing && typeof playing.catch === 'function') {
      playing.catch(() => this._updateStatus('Could not play the recording. Check your sound and try again.'));
    }
  }

  _renderPlayer() {
    if (!this.player || !this.audioEl) return;

    const max = this._maxPlays();
    const left = max ? Math.max(0, max - this.playsUsed) : Infinity;
    const playing = !this.audioEl.paused && !this.audioEl.ended;

    let label = 'Play recording';
    let disabled = false;
    if (this.hasSubmitted) {
      disabled = true;
    } else if (playing) {
      label = 'Playing…';
      disabled = true;
    } else if (this.listenInProgress) {
      label = 'Continue listening';
    } else if (left === 0) {
      label = 'No listens left';
      disabled = true;
    } else if (this.playsUsed > 0) {
      label = 'Listen again';
    }
    if (this.listenButton) {
      this.listenButton.textContent = label;
      this.listenButton.disabled = disabled;
    }

    const duration = this.audioEl.duration;
    const current = this.audioEl.ended ? duration : this.audioEl.currentTime;
    const percent = Number.isFinite(duration) && duration > 0 ? Math.min(100, (current / duration) * 100) : 0;
    if (this.progressFill) this.progressFill.style.width = `${percent}%`;
    if (this.progressBar) this.progressBar.setAttribute('aria-valuenow', String(Math.round(percent)));
    if (this.timeEl) this.timeEl.textContent = `${formatClock(current)} / ${formatClock(duration)}`;
  }

  _resetStatus() {
    super._resetStatus();
    this._renderPlayer();
  }

  _limitStatus(max) {
    if (this.listenInProgress) {
      return `Listen ${this.playsUsed} of ${max}. It plays through to the end, like a meeting.`;
    }
    const left = max - this.playsUsed;
    if (left <= 0) return `You have used all ${max} listens.`;
    if (this.playsUsed === 0) {
      return `You can listen ${max === 1 ? 'once' : `${max} times`}. Each listen plays through without pausing.`;
    }
    return `${left} listen${left === 1 ? '' : 's'} left.`;
  }

  _onInput(e) {
    super._onInput(e);
    this._scheduleSave();
  }

  _scheduleSave() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this._saveNow(), AUTOSAVE_DELAY_MS);
  }

  _elapsedSeconds() {
    return state.startTime === null ? 0 : Math.max(0, (Date.now() - state.startTime) / 1000);
  }

  // Save the notes as a draft. On the way out of the page a beacon is used,
  // since a normal request may be cancelled as the page unloads.
  async _saveNow({ beacon = false } = {}) {
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    if (this.hasSubmitted || !this.input) return;

    const notes = this.input.value;
    if (notes === this.lastSaved) return;
    const body = JSON.stringify({ notes, elapsed: this._elapsedSeconds(), final: false });

    if (beacon && typeof navigator !== 'undefined' && navigator.sendBeacon) {
      if (navigator.sendBeacon('/notes', body)) this.lastSaved = notes;
      return;
    }
    try {
      const response = await fetch('/notes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
      if (response.ok) this.lastSaved = notes;
    } catch (error) {
      // Offline for a moment: the next keystroke tries again.
    }
  }

  // Called by completion.js on Finish, in place of posting a stats file: the
  // server composes it from the notes. A 409 means the notes were already
  // submitted (another tab), which is fine to treat as done.
  //
  // The notes box is already gone by now, so this save is the candidate's last
  // word: if it does not get through (the connection dropped, the server is
  // restarting), it is retried until it does, and the page says the notes are
  // not saved yet instead of that they were recorded. Only an answer that
  // asking again cannot change (the notes are refused) gives up.
  async saveStats(stats) {
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    const body = JSON.stringify({
      notes: state.typedText,
      elapsed: stats && Number.isFinite(stats.totalTime) ? stats.totalTime : this._elapsedSeconds(),
      final: true
    });

    for (let attempt = 0; ; attempt++) {
      let status = 0;
      try {
        const response = await fetch('/notes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
        if (response.ok || response.status === 409) return;
        status = response.status;
      } catch (error) {
        // No answer at all: try again below.
      }
      if (status >= 400 && status < 500) {
        this.saveRefused = true;
        throw new Error(`Saving notes failed (${status})`);
      }
      this._showResult('Your notes are not saved yet. Keep this page open: it is still trying, and will say when they are recorded.');
      await new Promise((resolve) => setTimeout(resolve, FINAL_SAVE_RETRY_MS[Math.min(attempt, FINAL_SAVE_RETRY_MS.length - 1)]));
    }
  }

  // After a reload: put the saved notes back, or, if they were already
  // submitted, show the finished view rather than reopening the task.
  async _restoreNotes() {
    let saved;
    try {
      const response = await fetch('/notes', { cache: 'no-store' });
      if (!response.ok) return;
      saved = await response.json();
    } catch (error) {
      return;
    }

    if (saved.finished) {
      this.hasSubmitted = true;
      this._stopPlayback();
      this._renderPlayer();
      showRecordedResult();
      return;
    }

    // Don't overwrite anything typed while the request was out.
    if (typeof saved.notes === 'string' && saved.notes && this.input && !this.input.value) {
      this.input.value = saved.notes;
      this.typedText = saved.notes;
      state.typedText = saved.notes;
      this.lastSaved = saved.notes;
      if (state.startTime === null && Number.isFinite(saved.elapsed)) {
        state.startTime = Date.now() - saved.elapsed * 1000;
      }
      updateRealtimeStats();
    }
  }

  // No stats dashboard: speed and accuracy are not what this task measures, and
  // showing them would push the candidate toward the wrong behaviour.
  renderResult() {
    this._showResult(this.saveRefused
      ? 'Your notes could not be saved. Reload the page and press Finish notes again.'
      : 'Your notes have been recorded.');
  }

  // The finished view, with one line of text.
  _showResult(text) {
    if (!state.completionScreen) return;
    const heading = state.completionScreen.querySelector('h2');
    const message = state.completionScreen.querySelector('p');
    if (heading) heading.style.display = 'none';
    if (message) message.textContent = text;
    const startOver = document.getElementById('btn-start-over');
    if (startOver) startOver.style.display = 'none';
    if (state.statsDashboard) state.statsDashboard.style.display = 'none';
    state.completionScreen.style.display = 'flex';
  }

  destroy() {
    clearTimeout(this.saveTimer);
    if (this.listenButton) this.listenButton.removeEventListener('click', this._onListen);
    if (this.volumeInput) this.volumeInput.removeEventListener('input', this._onVolume);
    if (this.audioEl) {
      for (const type of ['play', 'pause', 'ended', 'timeupdate', 'durationchange', 'loadedmetadata']) {
        this.audioEl.removeEventListener(type, this._onPlayerChange);
      }
      this.audioEl.removeEventListener('ratechange', this._onRateChange);
    }
    window.removeEventListener('pagehide', this._onPageHide);
    document.removeEventListener('visibilitychange', this._onVisibility);
    this._lockMediaSession(false);
    super.destroy();
  }
}
