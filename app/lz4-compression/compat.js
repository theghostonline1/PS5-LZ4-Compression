// Community game reports: "[Game report]" issues on GitHub,
// counted here (one vote per person per game, their newest report wins).
import {FileSystem, Platform} from '@ps5-react/core';
import {request} from './net.js';
import {APP_VERSION} from './version.js';

const SITE = 'https://github.com';
const REPO = 'theghostonline1/PS5-LZ4-Compression';
const PAGE = 100;
const ISSUES_URL = `https://api.github.com/repos/${REPO}/issues?state=all&per_page=${PAGE}`;
const MAX_PAGES = 20;
const DATA = Platform.OS === 'ps5' ? '/data/LZ4Compression' : `${FileSystem.dataDir}/LZ4Compression`;
const CACHE = `${DATA}/compat-cache.json`;
const REPORTED = `${DATA}/compat-reported.json`;
// A test copy of the issue list can be pointed at with this file.
const COMPAT_OVERRIDE = `${DATA}/compat-url`;

const FIELDS = {
  'title id': 'titleId', 'game': 'game', 'how does it run?': 'status', 'game version': 'gameVersion',
};
const IGNORED_LABELS = ['invalid', 'duplicate', 'spam'];

export const REPORT_CHOICES = [
  {status: 'works', label: 'Works', form: 'Works'},
  {status: 'issues', label: 'Works with issues', form: 'Works with issues'},
  {status: 'noStart', label: "Won't start", form: "Won't start (black screen or crash on launch)"},
  {status: 'crash', label: 'Crashes in game', form: 'Crashes in game'},
];

function readJson(path, fallback) {
  try {
    return FileSystem.exists(path) ? JSON.parse(FileSystem.readFile(path)) : fallback;
  } catch (err) {
    return fallback;
  }
}

function writeJson(path, value) {
  try {
    FileSystem.mkdir(DATA, {recursive: true});
    FileSystem.writeFile(path, JSON.stringify(value));
  } catch (err) {
    // Only a cache.
  }
}

// A report's fields: the form writes "### Label" and the answer under it.
function parseBody(body) {
  const out = {};
  const parts = String(body || '').split(/^### +(.+?)\s*$/m);
  for (let i = 1; i < parts.length - 1; i += 2) {
    const key = FIELDS[parts[i].trim().toLowerCase()];
    const value = parts[i + 1].trim();
    if (key && value && value !== '_No response_') out[key] = value.replace(/\s+/g, ' ');
  }
  return out;
}

// "How does it run?" as one of REPORT_CHOICES. Reports from the web page leave it to the reporter,
// so read free text too ("can't start", "Works well, runs better than exFAT"), then the title's
// ": Works" suffix that the app's own links add.
export function reportChoice(text, title) {
  const s = String(text || '').toLowerCase().replace(/[\u2018\u2019]/g, "'").trim();
  const exact = REPORT_CHOICES.find(item => item.form.toLowerCase() === s || item.label.toLowerCase() === s);
  if (exact) return exact;
  const pick = status => REPORT_CHOICES.find(item => item.status === status);
  if (/works with issues/.test(s)) return pick('issues');
  if (/^works?\b/.test(s)) return pick('works');
  if (/won'?t (start|boot|load|launch)|can'?t (start|boot|load|launch)|cannot (start|boot|load|launch)|(does|did)n'?t (start|boot|load|launch)|not (start|boot|load|launch)|black screen|freez|stuck/.test(s)) return pick('noStart');
  if (/crash/.test(s)) return pick('crash');
  if (/stutter|issue|glitch|lag/.test(s)) return pick('issues');
  if (/\b(works|runs|playable|fine)\b/.test(s)) return pick('works');
  const suffix = /:\s*([^:]+)$/.exec(String(title || ''));
  return suffix ? reportChoice(suffix[1]) : null;
}

// Who opened a report and when. Reports that moved here start with a line about where they come
// from, "_Moved from theghostonline.dev #12, opened by name on 2026-11-02._", and the oldest have
// a second one from the move before that: the last line has the first author and date.
export function reportOrigin(issue) {
  let author = String((issue.user && issue.user.login) || `#${issue.number}`);
  let date = issue.created_at || '';
  let rest = String(issue.body || '');
  for (;;) {
    const line = /^\s*_Moved from (\S+) #(\d+), opened (?:by @?(\S+) )?on (\d{4}-\d{2}-\d{2})[^\n]*/.exec(rest);
    if (!line) return {author: author.toLowerCase(), date};
    author = line[3] || `${line[1]}#${line[2]}`;
    date = line[4];
    rest = rest.slice(line[0].length);
  }
}

export function countReports(issues) {
  const latest = new Map();
  for (const issue of issues) {
    if (issue.pull_request) continue;
    const labels = (issue.labels || []).map(label => String(label.name || '').toLowerCase());
    if (labels.some(label => IGNORED_LABELS.includes(label))) continue;
    const fields = parseBody(issue.body);
    const titleId = String(fields.titleId || '').toUpperCase();
    const choice = reportChoice(fields.status || '', issue.title);
    if (!/^[A-Z]{4}\d{5}$/.test(titleId) || !choice) continue;
    const {author, date} = reportOrigin(issue);
    const report = {status: choice.status, game: String(fields.game || '').slice(0, 80), date};
    const key = `${titleId} ${author}`;
    const seen = latest.get(key);
    if (!seen || report.date >= seen.report.date) latest.set(key, {titleId, report});
  }
  const games = {};
  for (const {titleId, report} of latest.values()) {
    const game = games[titleId] || (games[titleId] = {name: '', works: 0, issues: 0, noStart: 0, crash: 0, reports: 0});
    game[report.status]++;
    game.reports++;
    if (report.game && !game.name) game.name = report.game;
  }
  return games;
}

// The reports, or the last copy that loaded when the site can't be reached.
export async function loadCompat() {
  try {
    let url = ISSUES_URL;
    try {
      if (FileSystem.exists(COMPAT_OVERRIDE)) url = FileSystem.readFile(COMPAT_OVERRIDE).trim() || ISSUES_URL;
    } catch (err) {
      // Use the real list.
    }
    const issues = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const response = await request(`${url}&page=${page}`, {maxBytes: 4 * 1024 * 1024}, 20000);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const batch = await response.json();
      if (!Array.isArray(batch)) throw new Error('Not an issue list');
      issues.push(...batch);
      if (batch.length < PAGE) break;
    }
    const games = countReports(issues);
    writeJson(CACHE, games);
    return games;
  } catch (err) {
    return readJson(CACHE, {});
  }
}

// "Works for 4 of 5", or null when nobody has reported the game yet.
export function compatSummary(entry) {
  if (!entry || !entry.reports) return null;
  const working = (entry.works || 0) + (entry.issues || 0);
  const broken = (entry.noStart || 0) + (entry.crash || 0);
  const text = working && !broken ? `Works for ${entry.reports === 1 ? '1 person' : `all ${entry.reports}`}`
    : !working ? `Broken for ${entry.reports === 1 ? '1 person' : `all ${entry.reports}`}`
    : `Works for ${working} of ${entry.reports}`;
  return {text, tone: broken > working ? 'bad' : broken ? 'warn' : 'good'};
}

export function loadReported() {
  return readJson(REPORTED, {});
}

export function markReported(titleId, status) {
  const all = readJson(REPORTED, {});
  all[titleId] = status;
  writeJson(REPORTED, all);
}

// The "Game report" issue form (.github/ISSUE_TEMPLATE/compat.yml) with what the app knows filled
// in, short enough to scan off a TV. Firmware and notes are left for the person to fill in.
export function reportUrl(game, status) {
  const choice = REPORT_CHOICES.find(item => item.status === status) || REPORT_CHOICES[0];
  const name = String(game.name || '').slice(0, 60);
  const params = [
    ['template', 'compat.yml'],
    ['title', `[Game report] ${name || game.titleId}: ${choice.label}`],
    ['title_id', game.titleId],
    ['game', name],
    ['status', choice.form],
    ['game_version', game.version || game.contentVersion || ''],
    ['app_version', APP_VERSION],
  ].filter(([, value]) => value);
  return `${SITE}/${REPO}/issues/new?${params.map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join('&')}`;
}
