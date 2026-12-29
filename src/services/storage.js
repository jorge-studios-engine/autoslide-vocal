import { DEFAULT_LINE_MATCHER_CONFIG, DEFAULT_MATCHER_CONFIG, LINE_MATCHER_VERSION } from '../engine/matcher.js';
import { DEFAULT_STAGE_COMMAND_CONFIG } from '../engine/stageCommands.js';
import { normalizeSongBlocks } from '../engine/lyricsParser.js';
import { DEMO_SONGS } from '../data/demoSongs.js';

const STORAGE_KEYS = {
  songs: 'autoslide-vocal:v1:songs',
  activeSongId: 'autoslide-vocal:v1:active-song-id',
  setlist: 'autoslide-vocal:v1:setlist',
  settings: 'autoslide-vocal:v1:settings',
  snapshot: 'autoslide-vocal:v1:snapshot',
  theme: 'autoslide-vocal:v1:theme',
};

export const THEME_COLORS = {
  light: '#F5EFE6',
  dark: '#000000',
};

export function loadTheme() {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEYS.theme);
    return saved === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

export function saveTheme(theme) {
  const normalized = theme === 'dark' ? 'dark' : 'light';
  try {
    window.localStorage.setItem(STORAGE_KEYS.theme, normalized);
  } catch {
    // ignora
  }
  return normalized;
}

export function applyTheme(theme) {
  const normalized = theme === 'dark' ? 'dark' : 'light';
  if (typeof document !== 'undefined') {
    document.documentElement.setAttribute('data-theme', normalized);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', THEME_COLORS[normalized]);
    }
  }
  return normalized;
}

export const PROJECTION_SETTINGS_VERSION = 3;

export const DEFAULT_HOTKEYS = {
  next: 'ArrowRight',
  prev: 'ArrowLeft',
  chorus: 'KeyC',
  blackout: 'KeyB',
  mode: 'KeyA',
  mic: 'KeyM',
  undo: 'KeyZ',
  nextSong: 'KeyN',
};

export const DEFAULT_PROJECTION_SETTINGS = {
  version: PROJECTION_SETTINGS_VERSION,
  displayMode: 'teleprompter', // 'teleprompter' | 'slides'
  karaokeHighlight: true,
  autoFit: true,
  textScalePct: 100,
  fontSizePx: 180,
  textAlign: 'center',
  showBlockBadge: false,
  showSongTitle: false,
  uppercase: false,
  bgColor: '#F5EFE6',
  textColor: '#27272A',
  transitionMs: 220,
};

export const DEFAULT_APP_SETTINGS = {
  matcher: { ...DEFAULT_MATCHER_CONFIG },
  lineMatcher: { ...DEFAULT_LINE_MATCHER_CONFIG },
  stageCommands: { ...DEFAULT_STAGE_COMMAND_CONFIG },
  stageCommandsEnabled: true,
  projection: { ...DEFAULT_PROJECTION_SETTINGS },
  hotkeys: { ...DEFAULT_HOTKEYS },
  vocalBandpass: false,
  speechProvider: 'web_speech',
  wsUrl: 'ws://localhost:8765',
  selectedMicId: '',
  autoDetectChorusOnImport: true,
};

function safeReadJson(key) {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function safeWriteJson(key, value) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Falha silenciosa em modo privado/quota cheia
  }
}

function migrateProjectionSettings(savedProj) {
  const merged = {
    ...DEFAULT_PROJECTION_SETTINGS,
    ...(savedProj && typeof savedProj === 'object' ? savedProj : {}),
  };
  merged.karaokeHighlight =
    typeof savedProj?.karaokeHighlight === 'boolean'
      ? savedProj.karaokeHighlight
      : true;
  const savedVersion = Number(savedProj?.version || 1);
  if (merged.displayMode !== 'teleprompter' && merged.displayMode !== 'slides') {
    merged.displayMode = DEFAULT_PROJECTION_SETTINGS.displayMode;
  }
  if (savedVersion < 2) {
    // Ignora valores antigos pequenos de fontSizePx/textScalePct salvos em versões anteriores (v1)
    return {
      ...merged,
      version: PROJECTION_SETTINGS_VERSION,
      displayMode: DEFAULT_PROJECTION_SETTINGS.displayMode,
      autoFit: true,
      textScalePct: DEFAULT_PROJECTION_SETTINGS.textScalePct,
      fontSizePx: DEFAULT_PROJECTION_SETTINGS.fontSizePx,
    };
  }
  if (savedVersion < PROJECTION_SETTINGS_VERSION) {
    // v2 -> v3: define Teleprompter como padrão mantendo demais ajustes
    return {
      ...merged,
      version: PROJECTION_SETTINGS_VERSION,
      displayMode: DEFAULT_PROJECTION_SETTINGS.displayMode,
    };
  }
  return merged;
}

export function loadSongs() {
  const saved = safeReadJson(STORAGE_KEYS.songs);
  if (Array.isArray(saved) && saved.length > 0) {
    let anyChanged = false;
    const normalized = saved.map((song) => {
      const next = normalizeSongBlocks(song);
      if (next !== song) anyChanged = true;
      return next;
    });
    if (anyChanged) {
      saveSongs(normalized);
    }
    return normalized;
  }
  saveSongs(DEMO_SONGS);
  return DEMO_SONGS;
}

export function saveSongs(songs) {
  safeWriteJson(STORAGE_KEYS.songs, songs);
}

export function loadActiveSongId(fallbackId) {
  try {
    return window.localStorage.getItem(STORAGE_KEYS.activeSongId) || fallbackId;
  } catch {
    return fallbackId;
  }
}

export function saveActiveSongId(songId) {
  try {
    window.localStorage.setItem(STORAGE_KEYS.activeSongId, songId);
  } catch {
    // ignora
  }
}

export function loadSetlist(songs = []) {
  const saved = safeReadJson(STORAGE_KEYS.setlist);
  const validIds = new Set(Array.isArray(songs) ? songs.map((s) => s.id) : []);
  if (Array.isArray(saved)) {
    return saved.filter((id) => typeof id === 'string' && (validIds.size === 0 || validIds.has(id)));
  }
  return [];
}

export function saveSetlist(setlistIds) {
  safeWriteJson(
    STORAGE_KEYS.setlist,
    Array.isArray(setlistIds) ? setlistIds.filter((id) => typeof id === 'string') : [],
  );
}

export function loadSettings() {
  const saved = safeReadJson(STORAGE_KEYS.settings);
  if (!saved || typeof saved !== 'object') return structuredClone(DEFAULT_APP_SETTINGS);
  const migratedProj = migrateProjectionSettings(saved.projection);
  const savedLineVersion = Number(saved.lineMatcher?.version || 1);
  const migratedLineMatcher =
    savedLineVersion < LINE_MATCHER_VERSION
      ? { ...DEFAULT_LINE_MATCHER_CONFIG }
      : {
          ...DEFAULT_LINE_MATCHER_CONFIG,
          ...(saved.lineMatcher ?? {}),
        };
  const next = {
    ...DEFAULT_APP_SETTINGS,
    ...saved,
    matcher: {
      ...DEFAULT_MATCHER_CONFIG,
      ...(saved.matcher ?? {}),
    },
    lineMatcher: migratedLineMatcher,
    stageCommands: {
      ...DEFAULT_STAGE_COMMAND_CONFIG,
      ...(saved.stageCommands ?? {}),
    },
    stageCommandsEnabled:
      typeof saved.stageCommandsEnabled === 'boolean' ? saved.stageCommandsEnabled : true,
    projection: migratedProj,
    hotkeys: {
      ...DEFAULT_HOTKEYS,
      ...(saved.hotkeys ?? {}),
    },
  };
  if (
    Number(saved.projection?.version || 1) < PROJECTION_SETTINGS_VERSION ||
    savedLineVersion < LINE_MATCHER_VERSION
  ) {
    saveSettings(next);
  }
  return next;
}

export function saveSettings(settings) {
  safeWriteJson(STORAGE_KEYS.settings, settings);
}

export function loadSyncSnapshot() {
  const snap = safeReadJson(STORAGE_KEYS.snapshot);
  if (!snap || typeof snap !== 'object') return snap;
  const migratedProj = migrateProjectionSettings(snap.projectionSettings);
  if (Array.isArray(snap.slides) && snap.slides.length > 0) {
    const normalized = normalizeSongBlocks({ blocks: snap.slides });
    const slides = normalized.blocks ?? snap.slides;
    const idx = Number.isInteger(snap.currentIndex)
      ? Math.max(0, Math.min(snap.currentIndex, slides.length - 1))
      : 0;
    return {
      ...snap,
      slides,
      currentIndex: idx,
      projectionSettings: migratedProj,
    };
  }
  return {
    ...snap,
    projectionSettings: migratedProj,
  };
}

export function saveSyncSnapshot(snapshot) {
  safeWriteJson(STORAGE_KEYS.snapshot, snapshot);
}

export function getSnapshotStorageKey() {
  return STORAGE_KEYS.snapshot;
}
