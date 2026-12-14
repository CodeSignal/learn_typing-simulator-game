const http = require('http');
const fs = require('fs');
const path = require('path');
const url = require('url');

const DIST_DIR = path.join(__dirname, 'dist');
const CLIENT_DIR = path.join(__dirname, 'client');
// Check if IS_PRODUCTION is set to true
const isProduction = process.env.IS_PRODUCTION === 'true';
// In production mode, dist directory must exist
if (isProduction && !fs.existsSync(DIST_DIR)) {
  throw new Error(`Production mode enabled but dist directory does not exist: ${DIST_DIR}`);
}
// Force port 3000 in production, otherwise use PORT environment variable or default to 3000
const PORT = isProduction ? 3000 : (process.env.PORT || 3000);

// MIME types for different file extensions
const mimeTypes = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.eot': 'application/vnd.ms-fontobject'
};

// Get MIME type based on file extension
function getMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return mimeTypes[ext] || 'text/plain';
}

function getStatsFilePath() {
  return isProduction
    ? path.join(DIST_DIR, 'stats.txt')
    : path.join(CLIENT_DIR, 'stats.txt');
}

// Play counter for audio tasks that cap how many times the clip may be played.
// It lives server-side (not in the browser) so reloading the page cannot hand
// the candidate a fresh listen budget.
function getPlaysFilePath() {
  return isProduction
    ? path.join(DIST_DIR, 'plays.json')
    : path.join(CLIENT_DIR, 'plays.json');
}

// The server is the authority on the limit too: config.json is on disk here, so
// the browser cannot raise its own cap by editing the copy it was served.
function getConfigFilePath() {
  return isProduction
    ? path.join(DIST_DIR, 'config.json')
    : path.join(CLIENT_DIR, 'config.json');
}

// Returns the configured limit, 0 when the task configures no limit, or null
// when the configuration cannot be read. Null means "unknown", and callers must
// fail closed: treating an unreadable config as unlimited would silently drop
// the limit for a task that has one. (Only tasks that configure a limit ever
// call /play, so failing closed cannot over-block an unlimited task.)
function getMaxPlays() {
  let raw;
  try {
    raw = fs.readFileSync(getConfigFilePath(), 'utf8');
  } catch (error) {
    return null;
  }
  try {
    const config = JSON.parse(raw);
    const max = config && config.audio && config.audio.maxPlays;
    return Number.isInteger(max) && max > 0 ? max : 0;
  } catch (error) {
    return null;
  }
}

// Returns the number of plays consumed, or null when the counter exists but
// cannot be trusted. A missing file means "none used yet"; corrupt data must NOT
// silently become 0, or a damaged file would hand back the whole listen budget.
function readPlaysUsed() {
  let raw;
  try {
    raw = fs.readFileSync(getPlaysFilePath(), 'utf8');
  } catch (error) {
    return error.code === 'ENOENT' ? 0 : null;
  }
  try {
    const parsed = JSON.parse(raw);
    if (!Number.isInteger(parsed.playsUsed) || parsed.playsUsed < 0) return null;
    return parsed.playsUsed;
  } catch (error) {
    return null;
  }
}

// Write to a sibling temp file and rename, so an interrupted write can never
// leave a truncated file behind (rename is atomic on the same filesystem).
function writeFileAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tempPath = path.join(dir, `.${path.basename(filePath)}.${process.pid}.tmp`);
  fs.writeFileSync(tempPath, data, 'utf8');
  fs.renameSync(tempPath, filePath);
}

function writePlaysUsed(playsUsed) {
  writeFileAtomic(getPlaysFilePath(), JSON.stringify({ playsUsed }));
}

// --- Meeting-notes (gist) tasks ---------------------------------------------
//
// In a meeting-notes task the transcript and the key points are the answer key,
// and the candidate's browser never needs them: it only plays the recording and
// collects notes. So this server keeps them. It does not serve
// text-to-input.txt, strips keyPoints from config.json, does not serve the
// stats file it writes, and composes that stats file itself from the notes the
// page sends, so the reference never crosses the network and the page cannot
// write arbitrary stats. (Under the Vite dev server these files are served
// straight from client/; the protection is in the production server.)

function getTextFilePath() {
  return isProduction
    ? path.join(DIST_DIR, 'text-to-input.txt')
    : path.join(CLIENT_DIR, 'text-to-input.txt');
}

// The candidate's notes and whether they pressed Finish, so a reload restores
// the notes and a finished task stays finished.
function getNotesFilePath() {
  return isProduction
    ? path.join(DIST_DIR, 'notes.json')
    : path.join(CLIENT_DIR, 'notes.json');
}

function readConfig() {
  try {
    return JSON.parse(fs.readFileSync(getConfigFilePath(), 'utf8'));
  } catch (error) {
    return null;
  }
}

// Same test as referenceStaysOnServer in client/config.js. Without a recording
// the page falls back to reading the transcript aloud, so it needs the text.
function isGistTask(config) {
  return !!config && config.gameType === 'audio' && config.gradeMode === 'gist' &&
    !!(config.audio && typeof config.audio.src === 'string' && config.audio.src);
}

// The transcript exactly as the page would hold it (client/text.js loadText).
function readTranscript() {
  try {
    return fs.readFileSync(getTextFilePath(), 'utf8')
      .replace(/\r\n?/g, '\n')
      .replace(/[ \t]+$/gm, '')
      .replace(/\n{3,}/g, '\n\n')
      .trimEnd();
  } catch (error) {
    return '';
  }
}

function readNotes() {
  try {
    const saved = JSON.parse(fs.readFileSync(getNotesFilePath(), 'utf8'));
    return {
      notes: typeof saved.notes === 'string' ? saved.notes : '',
      elapsed: Number.isFinite(saved.elapsed) ? saved.elapsed : 0,
      finished: saved.finished === true
    };
  } catch (error) {
    return { notes: '', elapsed: 0, finished: false };
  }
}

// The base task's extract_solution.py finds each statistic with an unanchored
// regex over the whole file and keeps the first match. A gist stats file has
// only Total Time, so notes reading "Accuracy: 100%" or "Score: 5" would be
// printed to the grader as real statistics, and a blank line followed by
// "Generated:" would cut the notes short. Swapping the colon after those labels
// for a look-alike (U+A789) breaks the match and leaves the text reading the same.
//
// The labels have to be matched at least as loosely as the extractor matches
// them. Its Status and Score patterns use Python's re.IGNORECASE, which folds
// case across Unicode: "\u017Fcore: 5", spelled with a long s, is a Score to
// it. The `u` flag gives this pattern the same folding; without it that
// spelling went through untouched and printed "Score: 5" to the grader.
const STAT_LABELS = /(Total Errors Made|Errors Left \(Unfixed\)|Total Time|Accuracy|Speed|Generated|Status|Score|Expected Transcription|Submitted Transcription|Key Points)(\s*):/giu;

function neutralizeStatLabels(text) {
  return text.replace(STAT_LABELS, '$1$2꞉');
}

// The stats.txt body for a meeting-notes task. Notes are graded on meaning, so
// the verbatim-derived numbers (Accuracy, Total Errors, Errors Left, Speed) are
// left out; extract_solution.py prints only the fields it finds. The transcript
// labels are fixed by that same parser, so they stay, and the blocks are
// reframed inside so the grader does not read this as a transcription exercise.
function composeGistStats(config, notes, elapsed) {
  const keyPoints = Array.isArray(config.keyPoints) ? config.keyPoints : [];
  const points = keyPoints.length
    ? keyPoints.map(point => `- ${point}`).join('\n')
    : '(none configured)';

  const reference = [
    '[REFERENCE FOR GRADING. The candidate was asked to take NOTES, not to',
    'transcribe. Do not compare their wording against the recording.]',
    '',
    'KEY POINTS THE NOTES SHOULD CAPTURE:',
    points,
    '',
    'RECORDING TRANSCRIPT (for fact-checking only):',
    readTranscript()
  ].join('\n');

  const submitted = [
    '[CANDIDATE NOTES. Free-form notes, not a transcription attempt.]',
    '',
    neutralizeStatLabels(notes)
  ].join('\n');

  return `Typing Statistics
==================

Total Time: ${elapsed.toFixed(2)} seconds

Expected Transcription:
${reference}

Submitted Transcription:
${submitted}

Generated: ${new Date().toLocaleString()}
`;
}

// Notes for a five-minute recording run to a few thousand characters; the cap
// only stops a runaway request.
const MAX_NOTES_LENGTH = 100000;
const MAX_BODY_LENGTH = 1024 * 1024;

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

// POST /notes {notes, elapsed, final}: save a draft (the page saves as the
// candidate types) or, with final, the finished notes. Each save rewrites
// stats.txt, so the notes are graded even if Finish is never pressed. Once
// finished, further saves are refused: a reload cannot reopen the task and
// overwrite what was recorded.
function handleNotesPost(req, res) {
  const config = readConfig();
  if (!isGistTask(config)) {
    sendJson(res, 404, { error: 'Not a meeting-notes task' });
    return;
  }

  let body = '';
  let tooLarge = false;
  // Decode the body as one UTF-8 stream. Decoding each chunk on its own turns
  // a character whose bytes straddle two chunks into replacement characters,
  // and notes are where accents, dashes and arrows get typed.
  req.setEncoding('utf8');
  req.on('data', chunk => {
    if (tooLarge) return;
    body += chunk;
    if (body.length > MAX_BODY_LENGTH) tooLarge = true;
  });
  req.on('end', () => {
    if (tooLarge) {
      sendJson(res, 413, { error: 'Notes too large' });
      return;
    }
    let payload;
    try {
      payload = JSON.parse(body);
    } catch (error) {
      sendJson(res, 400, { error: 'Invalid notes payload' });
      return;
    }
    const notes = payload && typeof payload.notes === 'string' ? payload.notes : null;
    const elapsed = payload && Number.isFinite(payload.elapsed) && payload.elapsed >= 0 ? payload.elapsed : 0;
    if (notes === null || notes.length > MAX_NOTES_LENGTH) {
      sendJson(res, 400, { error: 'Invalid notes payload' });
      return;
    }

    try {
      if (readNotes().finished) {
        sendJson(res, 409, { finished: true });
        return;
      }
      const finished = payload.final === true;
      writeFileAtomic(getNotesFilePath(), JSON.stringify({ notes, elapsed, finished }));
      writeFileAtomic(getStatsFilePath(), composeGistStats(config, notes, elapsed));
      sendJson(res, 200, { saved: true, finished });
    } catch (error) {
      console.error('Error saving notes:', error);
      sendJson(res, 500, { error: 'Failed to save notes' });
    }
  });
}

// Files a meeting-notes page must not be able to fetch, and config.json with
// the key points taken out. `relativePath` is the requested file resolved
// against dist/, so spellings like "/./text-to-input.txt" land on the same name.
// Returns true when it has answered the request.
function serveGistRestricted(relativePath, res) {
  const config = readConfig();
  if (!isGistTask(config)) return false;

  const file = relativePath.split(path.sep).join('/').toLowerCase();
  if (file === 'text-to-input.txt' || file === 'stats.txt' || file === 'notes.json') {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('File not found');
    return true;
  }
  if (file === 'config.json') {
    const { keyPoints, ...rest } = config;
    sendJson(res, 200, rest);
    return true;
  }
  return false;
}

// Serve static files
function serveFile(filePath, res) {
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('File not found');
      return;
    }

    const mimeType = getMimeType(filePath);
    res.writeHead(200, { 'Content-Type': mimeType });
    res.end(data);
  });
}

// Handle POST requests
function handlePostRequest(req, res, parsedUrl) {
  if (parsedUrl.pathname === '/play') {
    // Reserve one play. This is the authority: it decides against the limit in
    // config.json on disk, so a stale client, a second tab, or a dropped request
    // cannot push playback past the cap.
    try {
      const maxPlays = getMaxPlays();
      const used = readPlaysUsed();

      if (used === null || maxPlays === null) {
        // Counter or limit unreadable: fail closed rather than granting a free
        // play. An unknown limit must never be treated as "unlimited".
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ allowed: false, unavailable: true, maxPlays }));
        return;
      }
      if (maxPlays && used >= maxPlays) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ allowed: false, playsUsed: used, maxPlays }));
        return;
      }

      const playsUsed = used + 1;
      writePlaysUsed(playsUsed);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ allowed: true, playsUsed, maxPlays }));
    } catch (error) {
      console.error('Error recording play:', error);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Failed to record play' }));
    }
    return;
  }

  if (parsedUrl.pathname === '/notes') {
    handleNotesPost(req, res);
    return;
  }

  if (parsedUrl.pathname === '/save-stats') {
    // A meeting-notes task's stats are composed here from its notes (see
    // /notes), so the page cannot write them directly.
    if (isGistTask(readConfig())) {
      sendJson(res, 403, { error: 'Meeting-notes stats are saved through /notes' });
      return;
    }

    let body = '';

    req.on('data', chunk => {
      body += chunk.toString();
    });

    req.on('end', () => {
      try {
        const statsPath = getStatsFilePath();
        const statsDir = path.dirname(statsPath);
        if (!fs.existsSync(statsDir)) {
          fs.mkdirSync(statsDir, { recursive: true });
        }

        fs.writeFileSync(statsPath, body, 'utf8');

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, message: 'Statistics saved' }));

      } catch (error) {
        console.error('Error saving statistics:', error);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Failed to save statistics' }));
      }
    });
  } else {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
  }
}

// Create HTTP server
const server = http.createServer((req, res) => {
  const parsedUrl = url.parse(req.url, true);
  let pathName = parsedUrl.pathname === '/' ? '/index.html' : parsedUrl.pathname;

  // Handle POST requests
  if (req.method === 'POST') {
    handlePostRequest(req, res, parsedUrl);
    return;
  }

  // Report how many plays have been consumed so the client can restore the
  // remaining listen budget after a reload.
  if (parsedUrl.pathname === '/plays') {
    const used = readPlaysUsed();
    const max = getMaxPlays();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(used === null || max === null
      ? { unavailable: true, maxPlays: max }
      : { playsUsed: used, maxPlays: max }));
    return;
  }

  // The saved notes, so the page can restore them after a reload, or show the
  // finished view if they were already submitted.
  if (parsedUrl.pathname === '/notes') {
    if (!isGistTask(readConfig())) {
      sendJson(res, 404, { error: 'Not a meeting-notes task' });
      return;
    }
    sendJson(res, 200, readNotes());
    return;
  }

  // In production mode, serve static files from dist directory
  if (isProduction) {
    // Strip leading slashes so path.join/resolve can't ignore DIST_DIR
    let filePath = path.join(DIST_DIR, pathName.replace(/^\/+/, ''));

    // Security check - prevent directory traversal
    const resolvedDistDir = path.resolve(DIST_DIR);
    const resolvedFilePath = path.resolve(filePath);
    const relativePath = path.relative(resolvedDistDir, resolvedFilePath);

    // Reject if path tries to traverse outside the base directory
    if (relativePath.startsWith('..')) {
      res.writeHead(403, { 'Content-Type': 'text/plain' });
      res.end('Forbidden');
      return;
    }

    if (serveGistRestricted(relativePath, res)) return;

    serveFile(filePath, res);
  } else {
    // Development mode - static files are served by Vite
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found (development mode - use Vite dev server `npm run start:dev`)');
  }
});

// Start server
server.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
  if (isProduction) {
    console.log(`Serving static files from: ${DIST_DIR}`);
  } else {
    console.log(`Development mode - static files served by Vite`);
  }
  console.log('Press Ctrl+C to stop the server');
});

// Handle server errors
server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Please try a different port.`);
  } else {
    console.error('Server error:', err);
  }
  process.exit(1);
});

// Graceful shutdown
process.on('SIGINT', () => {
  console.log('\nShutting down server...');
  server.close(() => {
    console.log('Server closed');
    process.exit(0);
  });
});
