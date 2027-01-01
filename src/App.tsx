import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Camera,
  CameraOff,
  ChevronLeft,
  ChevronRight,
  Circle,
  Cloud,
  CloudOff,
  Copy,
  Download,
  FileUp,
  Flag,
  FlipHorizontal2,
  GripVertical,
  HelpCircle,
  Maximize2,
  Minimize2,
  Moon,
  PanelLeft,
  PanelRight,
  Pause,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Square,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import {
  CUE_TAG_PATTERN,
  STARTER_SCRIPTS,
  analyzeScriptReadability,
  countSpokenWords,
  estimateReadSeconds,
  exportScriptToSrt,
  flattenCaptionLines,
  formatClock,
  importPptxToScript,
  rebuildMarkdownFromSlides,
  recommendedWpm,
  slugifyFilename,
  splitScriptIntoSlides,
  stripMarkdownInline,
  stripToPlainText,
} from './scriptParser';
import type {
  ClipFlag,
  PrompterMode,
  PrompterSettings,
  RehearsalSession,
  ScriptDoc,
  ScriptFolder,
} from './types';
import { mergeStageBackup, parseStageBackup, type ParsedStageBackup, type StageStore } from './data/backup';
import {
  clearAllClipRecords,
  deleteClipRecord,
  deleteSlideImage,
  deleteSlideImagesForScript,
  loadAllSlideImages,
  loadClipRecords,
  saveClipRecord,
  saveSlideImage,
} from './data/clips';
import type { StageCloud } from './data/cloud';
import { hasSession } from './data/session';
import { getOrCreateClientId, type VaultRecordEnvelope, type VaultSyncStatus } from './vaultSync';

type StageTab = 'studio' | 'editor' | 'slides' | 'takes' | 'settings';

const TAB_DEFS: Array<[StageTab, string]> = [
  ['studio', 'Studio'],
  ['editor', 'Script'],
  ['slides', 'Slides'],
  ['takes', 'Takes'],
  ['settings', 'Settings'],
];

const STORAGE_KEY = 'harsh-stage-vault-v1';
const SETTINGS_KEY = 'harsh-stage-settings-v3';
const DEVICES_KEY = 'harsh-stage-devices-v1';
const MAX_SLIDE_IMG_BYTES = 5 * 1024 * 1024;
const FOLDERS: ScriptFolder[] = ['3MT / Talks', 'Presentations', 'Thesis Defense', 'Interview STAR', 'Quick Scripts'];
const CUE_PRESETS = ['[PAUSE]', '[SMILE]', '[ADVANCE]', '[SLOW]', '[BREATHE]'];

const DEFAULT_SETTINGS: PrompterSettings = {
  mode: 'split',
  wpm: 145,
  fontSize: 28,
  crawlTiltDeg: 22,
  overlayOpacity: 0.56,
  overlayWidthPct: 86,
  mirrorVideo: true,
  showGuides: false,
  showSlideCard: true,
  burnCaptions: false,
  countdownSec: 3,
  textColor: 'white',
  cameraSide: 'right',
  splitScriptPct: 60,
  cameraHeightPct: 66,
  fontFamily: 'sans',
  lineSpacing: 'normal',
  autoPauseOnCue: false,
  pauseOnSilence: false,
  keepClipsLocal: true,
};

interface SessionClip {
  id: string;
  scriptTitle: string;
  url: string;
  ext: string;
  durationSec: number;
  sizeBytes: number;
  hasAudio: boolean;
  createdAt: string;
  savedLocally?: boolean;
  flags?: ClipFlag[];
}

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function pickRecorderMime(hasAudio: boolean): { mimeType?: string; ext: string } {
  if (typeof MediaRecorder === 'undefined') return { ext: 'webm' };
  const candidates = hasAudio
    ? [
      'video/webm;codecs=vp9,opus',
      'video/webm;codecs=vp8,opus',
      'video/webm',
      'video/mp4;codecs=avc1,mp4a.40.2',
      'video/mp4',
    ]
    : ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4'];
  const mimeType = candidates.find((m) => {
    try { return MediaRecorder.isTypeSupported(m); } catch { return false; }
  });
  return { mimeType, ext: mimeType?.includes('mp4') ? 'mp4' : 'webm' };
}

function readTabFromHash(): StageTab {
  const h = window.location.hash.replace('#', '').toLowerCase();
  return TAB_DEFS.some(([id]) => id === h) ? (h as StageTab) : 'studio';
}

function uid(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function makeEnv<T>(id: string, clientId: string, data: T, updatedAtMs = Date.now()): VaultRecordEnvelope<Record<string, unknown>> {
  return { schemaVersion: 1, id, updatedAtMs, clientId, deleted: false, data: data as unknown as Record<string, unknown> };
}

function makeTomb(id: string, clientId: string, updatedAtMs = Date.now()): VaultRecordEnvelope<Record<string, unknown>> {
  return { schemaVersion: 1, id, updatedAtMs, clientId, deleted: true };
}

function loadStore(clientId: string): StageStore {
  const empty: StageStore = { scripts: {}, sessions: {}, meta: {} };
  for (const s of STARTER_SCRIPTS) empty.scripts[s.id] = makeEnv(s.id, clientId, s, 1);
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as StageStore;
    if (parsed && parsed.scripts) return { scripts: parsed.scripts, sessions: parsed.sessions ?? {}, meta: parsed.meta ?? {} };
  } catch { /* ignore */ }
  return empty;
}

const clampNum = (value: unknown, min: number, max: number, fallback: number) => (
  typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback
);
const pickOne = <T extends string | number>(value: unknown, options: readonly T[], fallback: T): T => (
  options.includes(value as T) ? (value as T) : fallback
);

function loadSettings(): PrompterSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const p = JSON.parse(raw) as Partial<PrompterSettings>;
    return {
      mode: pickOne(p.mode, ['split', 'crawl', 'captions', 'classic'], DEFAULT_SETTINGS.mode),
      wpm: Math.round(clampNum(p.wpm, 70, 260, DEFAULT_SETTINGS.wpm)),
      fontSize: Math.round(clampNum(p.fontSize, 20, 46, DEFAULT_SETTINGS.fontSize)),
      crawlTiltDeg: Math.round(clampNum(p.crawlTiltDeg, 14, 42, DEFAULT_SETTINGS.crawlTiltDeg)),
      overlayOpacity: clampNum(p.overlayOpacity, 0.2, 0.95, DEFAULT_SETTINGS.overlayOpacity),
      overlayWidthPct: Math.round(clampNum(p.overlayWidthPct, 55, 100, DEFAULT_SETTINGS.overlayWidthPct)),
      mirrorVideo: typeof p.mirrorVideo === 'boolean' ? p.mirrorVideo : DEFAULT_SETTINGS.mirrorVideo,
      showGuides: typeof p.showGuides === 'boolean' ? p.showGuides : DEFAULT_SETTINGS.showGuides,
      showSlideCard: typeof p.showSlideCard === 'boolean' ? p.showSlideCard : DEFAULT_SETTINGS.showSlideCard,
      burnCaptions: typeof p.burnCaptions === 'boolean' ? p.burnCaptions : DEFAULT_SETTINGS.burnCaptions,
      countdownSec: pickOne(p.countdownSec, [0, 3, 5] as const, DEFAULT_SETTINGS.countdownSec),
      textColor: pickOne(p.textColor, ['gold', 'white'], DEFAULT_SETTINGS.textColor),
      cameraSide: pickOne(p.cameraSide, ['left', 'right'], DEFAULT_SETTINGS.cameraSide),
      splitScriptPct: Math.round(clampNum(p.splitScriptPct, 35, 78, DEFAULT_SETTINGS.splitScriptPct)),
      cameraHeightPct: Math.round(clampNum(p.cameraHeightPct, 35, 85, DEFAULT_SETTINGS.cameraHeightPct)),
      fontFamily: pickOne(p.fontFamily, ['sans', 'serif'], DEFAULT_SETTINGS.fontFamily),
      lineSpacing: pickOne(p.lineSpacing, ['cozy', 'normal', 'airy'], DEFAULT_SETTINGS.lineSpacing),
      autoPauseOnCue: typeof p.autoPauseOnCue === 'boolean' ? p.autoPauseOnCue : DEFAULT_SETTINGS.autoPauseOnCue,
      pauseOnSilence: typeof p.pauseOnSilence === 'boolean' ? p.pauseOnSilence : DEFAULT_SETTINGS.pauseOnSilence,
      keepClipsLocal: typeof p.keepClipsLocal === 'boolean' ? p.keepClipsLocal : DEFAULT_SETTINGS.keepClipsLocal,
    };
  } catch { return DEFAULT_SETTINGS; }
}

function loadSavedDevices(): { videoId: string; audioId: string } {
  try {
    const raw = localStorage.getItem(DEVICES_KEY);
    if (!raw) return { videoId: '', audioId: '' };
    const p = JSON.parse(raw) as { videoId?: unknown; audioId?: unknown };
    return {
      videoId: typeof p.videoId === 'string' ? p.videoId : '',
      audioId: typeof p.audioId === 'string' ? p.audioId : '',
    };
  } catch {
    return { videoId: '', audioId: '' };
  }
}

function playEndChime() {
  try {
    const ctx = new AudioContext();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(660, ctx.currentTime);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.55);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.onended = () => { void ctx.close().catch(() => undefined); };
    osc.start();
    osc.stop(ctx.currentTime + 0.55);
  } catch { /* optional */ }
}

function downloadText(name: string, content: string, mime: string) {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function renderWithCueTags(text: string) {
  const clean = stripMarkdownInline(text);
  const parts: Array<{ type: 'text' | 'cue'; value: string }> = [];
  let lastIdx = 0;
  for (const match of clean.matchAll(CUE_TAG_PATTERN)) {
    const idx = match.index ?? 0;
    if (idx > lastIdx) parts.push({ type: 'text', value: clean.slice(lastIdx, idx) });
    parts.push({ type: 'cue', value: match[0].slice(1, -1).toUpperCase() });
    lastIdx = idx + match[0].length;
  }
  if (lastIdx < clean.length) parts.push({ type: 'text', value: clean.slice(lastIdx) });
  return parts.map((p, i) => (p.type === 'cue' ? <span key={i} className="cue-pill">{p.value}</span> : <span key={i}>{p.value}</span>));
}

export function App() {
  const clientIdRef = useRef(getOrCreateClientId('harsh-stage-client-id-v1'));
  const [store, setStore] = useState<StageStore>(() => loadStore(clientIdRef.current));
  const storeRef = useRef(store);
  storeRef.current = store;

  const [tab, setTabState] = useState<StageTab>(readTabFromHash);
  const setTab = useCallback((next: StageTab) => {
    setTabState(next);
    if (window.location.hash !== `#${next}`) window.location.hash = next;
  }, []);
  useEffect(() => {
    const onHash = () => setTabState(readTabFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const [settings, setSettings] = useState<PrompterSettings>(loadSettings);
  const [theme, setTheme] = useState<'dark' | 'light'>(() => (document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'));
  const [fullscreen, setFullscreen] = useState(false);

  const scripts = useMemo(() => {
    const out: ScriptDoc[] = [];
    for (const env of Object.values(store.scripts)) if (!env.deleted && env.data) out.push(env.data as unknown as ScriptDoc);
    return out.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  }, [store.scripts]);

  const sessions = useMemo(() => {
    const out: RehearsalSession[] = [];
    for (const env of Object.values(store.sessions)) if (!env.deleted && env.data) out.push(env.data as unknown as RehearsalSession);
    return out.sort((a, b) => b.dateIso.localeCompare(a.dateIso));
  }, [store.sessions]);

  const [activeId, setActiveId] = useState<string>(() => scripts[0]?.id ?? STARTER_SCRIPTS[0].id);
  const activeScript = useMemo(() => scripts.find((s) => s.id === activeId) ?? scripts[0] ?? STARTER_SCRIPTS[0], [scripts, activeId]);
  const [slideImages, setSlideImages] = useState<Record<string, string>>({});
  const [sessionClips, setSessionClips] = useState<SessionClip[]>([]);
  const [findText, setFindText] = useState('');
  const [replaceText, setReplaceText] = useState('');
  const [takeFilter, setTakeFilter] = useState('all');

  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [crawlScrollPx, setCrawlScrollPx] = useState(0);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const [cameraOn, setCameraOn] = useState(false);
  const [hasAudioTrack, setHasAudioTrack] = useState(false);
  const [startingCamera, setStartingCamera] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [videoDevices, setVideoDevices] = useState<MediaDeviceInfo[]>([]);
  const [audioDevices, setAudioDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedVideoId, setSelectedVideoId] = useState(() => loadSavedDevices().videoId);
  const [selectedAudioId, setSelectedAudioId] = useState(() => loadSavedDevices().audioId);
  const [recording, setRecording] = useState(false);
  const [recElapsedSec, setRecElapsedSec] = useState(0);
  const [liveFlags, setLiveFlags] = useState<ClipFlag[]>([]);
  const [fsIdle, setFsIdle] = useState(false);
  const [previewClip, setPreviewClip] = useState<SessionClip | null>(null);
  const [previewRate, setPreviewRate] = useState(1);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [restoreBackup, setRestoreBackup] = useState<ParsedStageBackup | null>(null);
  const [restoreMode, setRestoreMode] = useState<'add' | 'replace'>('add');
  const [heldSlideIdx, setHeldSlideIdx] = useState<number | null>(null);
  const [overSlideIdx, setOverSlideIdx] = useState<number | null>(null);
  const [dragArmedIdx, setDragArmedIdx] = useState<number | null>(null);
  const [syncState, setSyncState] = useState<{ status: VaultSyncStatus; signedIn: boolean; message?: string }>({ status: 'signed-out', signedIn: false });
  const cloudRef = useRef<StageCloud | null>(null);
  const loadingCloudRef = useRef(false);
  const lastPausedCueRef = useRef<number>(-1);
  const cameraReqRef = useRef(0);
  const stopCamAfterRef = useRef(false);
  const pendingPushesRef = useRef<Map<string, { timer: number; store: string; env: VaultRecordEnvelope<Record<string, unknown>> }>>(new Map());
  const sessionClipsRef = useRef<SessionClip[]>([]);
  sessionClipsRef.current = sessionClips;
  const liveFlagsRef = useRef<ClipFlag[]>([]);
  liveFlagsRef.current = liveFlags;
  const vadArmedRef = useRef(false);
  const vadPausedRef = useRef(false);
  const lastVoiceMsRef = useRef(0);
  const playingRef = useRef(false);
  playingRef.current = playing;
  const pauseOnSilenceRef = useRef(settings.pauseOnSilence);
  pauseOnSilenceRef.current = settings.pauseOnSilence;
  const [toast, setToast] = useState<{ id: number; message: string; undo?: () => void } | null>(null);
  const [draggingSplit, setDraggingSplit] = useState<'col' | 'row' | null>(null);

  const previewVideoRef = useRef<HTMLVideoElement | null>(null);
  const showToast = useCallback((message: string, undo?: () => void) => {
    setToast({ id: Date.now(), message, undo });
  }, []);

  useEffect(() => {
    if (!toast) return undefined;
    const id = window.setTimeout(() => setToast(null), 8000);
    return () => window.clearTimeout(id);
  }, [toast]);

  useEffect(() => {
    if (previewVideoRef.current) previewVideoRef.current.playbackRate = previewRate;
  }, [previewRate, previewClip]);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const rightColRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const editorRef = useRef<HTMLTextAreaElement | null>(null);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const crawlShellRef = useRef<HTMLDivElement | null>(null);
  const crawlTrackRef = useRef<HTMLDivElement | null>(null);
  const slideElRefs = useRef<Array<HTMLDivElement | null>>([]);
  const scrollAccumRef = useRef(0);
  const crawlScrollRef = useRef(0);
  const elapsedRef = useRef(0);
  const recStartMsRef = useRef(0);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const burnRafRef = useRef<number | null>(null);
  const burnTrackRef = useRef<MediaStreamTrack | null>(null);
  const chimePlayedRef = useRef(false);
  const audioMeterFillRef = useRef<HTMLDivElement | null>(null);
  const beginRecordingNowRef = useRef<() => void>(() => undefined);

  const slides = useMemo(() => splitScriptIntoSlides(activeScript.content), [activeScript.content]);
  const captionLines = useMemo(() => flattenCaptionLines(slides), [slides]);
  const totalWords = useMemo(() => countSpokenWords(activeScript.content), [activeScript.content]);
  const readability = useMemo(() => analyzeScriptReadability(activeScript.content), [activeScript.content]);
  const estSeconds = useMemo(() => estimateReadSeconds(totalWords, settings.wpm), [totalWords, settings.wpm]);
  const targetWpm = useMemo(() => recommendedWpm(totalWords, activeScript.targetSeconds), [totalWords, activeScript.targetSeconds]);

  const activeCaptionIdx = useMemo(() => {
    if (captionLines.length === 0) return 0;
    if (settings.mode === 'captions') {
      const targetWords = (elapsedSec / 60) * settings.wpm;
      let running = 0;
      for (let i = 0; i < captionLines.length; i += 1) {
        running += Math.max(1, countSpokenWords(captionLines[i].text));
        if (targetWords < running) return i;
      }
      return captionLines.length - 1;
    }
    return Math.min(captionLines.length - 1, Math.floor(progress * captionLines.length));
  }, [captionLines, elapsedSec, settings.mode, settings.wpm, progress]);

  const activeSlideIndex = captionLines[activeCaptionIdx]?.slideIndex ?? 0;
  const currentSlide = slides[activeSlideIndex] ?? slides[0];
  const currentSlideImage = slideImages[`${activeScript.id}:${currentSlide.index}`];

  const paceDeltaSec = useMemo(() => {
    if (!playing || activeScript.targetSeconds <= 0 || elapsedSec < 4) return null;
    const expectedProgress = elapsedSec / activeScript.targetSeconds;
    return Math.round((progress - expectedProgress) * activeScript.targetSeconds);
  }, [playing, activeScript.targetSeconds, elapsedSec, progress]);

  const currentSlideTargetSec = activeScript.slideTargets?.[String(currentSlide.index)] ?? 0;
  const currentSlideElapsedSec = useMemo(() => {
    if (!currentSlideTargetSec || currentSlideTargetSec <= 0) return null;
    let wordsBefore = 0;
    for (let i = 0; i < currentSlide.index; i += 1) wordsBefore += slides[i]?.spokenWordCount ?? 0;
    const estStart = (wordsBefore / Math.max(1, settings.wpm)) * 60;
    return Math.max(0, Math.round(elapsedSec - estStart));
  }, [currentSlide.index, currentSlideTargetSec, elapsedSec, settings.wpm, slides]);

  const activeCaptionRef = useRef('');
  activeCaptionRef.current = stripMarkdownInline(captionLines[activeCaptionIdx]?.text ?? '').replace(CUE_TAG_PATTERN, '').trim();
  const mirrorRef = useRef(settings.mirrorVideo);
  mirrorRef.current = settings.mirrorVideo;

  const persistStore = useCallback((next: StageStore) => {
    storeRef.current = next;
    setStore(next);
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); } catch { setStatusMsg('Local storage full — export a JSON backup in Settings.'); }
  }, []);

  useEffect(() => {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch { /* ignore */ }
  }, [settings]);

  const getLocalMap = useCallback((name: string) => new Map(Object.entries(storeRef.current[name as keyof StageStore] ?? {})), []);
  const applyRemote = useCallback((name: string, incoming: VaultRecordEnvelope<Record<string, unknown>>[]) => {
    const key = name as keyof StageStore;
    const cur = storeRef.current;
    const nextCol = { ...cur[key] };
    for (const r of incoming) nextCol[r.id] = r;
    persistStore({ ...cur, [key]: nextCol });
  }, [persistStore]);

  const loadCloud = useCallback(async (): Promise<StageCloud | null> => {
    if (cloudRef.current) return cloudRef.current;
    if (loadingCloudRef.current) return null;
    loadingCloudRef.current = true;
    try {
      const { connectStageCloud } = await import('./data/cloud');
      const connected = connectStageCloud({
        getLocalMap,
        applyRemoteRecords: applyRemote,
        reportStatus: setSyncState,
      });
      cloudRef.current = connected;
      return connected;
    } catch {
      loadingCloudRef.current = false;
      setSyncState({ status: 'offline', signedIn: hasSession(), message: 'Could not load sync module.' });
      return null;
    }
  }, [applyRemote, getLocalMap]);

  useEffect(() => {
    if (hasSession()) void loadCloud();
    return () => {
      cloudRef.current?.dispose();
      cloudRef.current = null;
    };
  }, [loadCloud]);

  useEffect(() => {
    try { localStorage.setItem(DEVICES_KEY, JSON.stringify({ videoId: selectedVideoId, audioId: selectedAudioId })); } catch { /* ignore */ }
  }, [selectedVideoId, selectedAudioId]);

  // Restore saved video clips and slide images from IndexedDB on mount
  useEffect(() => {
    let active = true;
    if (settings.keepClipsLocal) {
      void loadClipRecords().then((rows) => {
        if (!active || rows.length === 0) return;
        const loaded: SessionClip[] = rows.map((row) => ({
          id: row.id,
          scriptTitle: row.scriptTitle,
          url: URL.createObjectURL(row.blob),
          ext: row.ext,
          durationSec: row.durationSec,
          sizeBytes: row.sizeBytes,
          hasAudio: row.hasAudio,
          createdAt: row.createdAt,
          savedLocally: true,
          flags: row.flags,
        }));
        setSessionClips((prev) => {
          const seen = new Set(prev.map((c) => c.id));
          const unique: SessionClip[] = [];
          for (const clip of loaded) {
            if (seen.has(clip.id)) {
              try { URL.revokeObjectURL(clip.url); } catch { /* ignore */ }
            } else {
              seen.add(clip.id);
              unique.push(clip);
            }
          }
          return unique.length > 0 ? [...prev, ...unique] : prev;
        });
      });
    }
    void loadAllSlideImages().then((imgs) => {
      if (!active || Object.keys(imgs).length === 0) return;
      setSlideImages((prev) => ({ ...imgs, ...prev }));
    });
    return () => { active = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Revoke clip blob URLs and stop lingering caption canvas loop on unmount
  useEffect(() => () => {
    if (burnRafRef.current) { cancelAnimationFrame(burnRafRef.current); burnRafRef.current = null; }
    burnTrackRef.current?.stop();
    burnTrackRef.current = null;
    for (const pending of pendingPushesRef.current.values()) {
      window.clearTimeout(pending.timer);
      if (cloudRef.current) void cloudRef.current.pushRecord(pending.store, pending.env);
    }
    pendingPushesRef.current.clear();
    sessionClipsRef.current.forEach((c) => { try { URL.revokeObjectURL(c.url); } catch { /* ignore */ } });
  }, []);

  const pushSync = useCallback((storeName: string, env: VaultRecordEnvelope<Record<string, unknown>>) => {
    const mapKey = `${storeName}:${env.id}`;
    const existing = pendingPushesRef.current.get(mapKey);
    if (existing) { window.clearTimeout(existing.timer); pendingPushesRef.current.delete(mapKey); }
    if (cloudRef.current) void cloudRef.current.pushRecord(storeName, env);
  }, []);

  const schedulePush = useCallback((storeName: string, env: VaultRecordEnvelope<Record<string, unknown>>) => {
    const mapKey = `${storeName}:${env.id}`;
    const existing = pendingPushesRef.current.get(mapKey);
    if (existing) window.clearTimeout(existing.timer);
    const timer = window.setTimeout(() => {
      pendingPushesRef.current.delete(mapKey);
      if (cloudRef.current) void cloudRef.current.pushRecord(storeName, env);
    }, 750);
    pendingPushesRef.current.set(mapKey, { timer, store: storeName, env });
  }, []);

  const upsertScript = useCallback((docData: ScriptDoc, immediate = false) => {
    const stamped = { ...docData, updatedAtMs: Date.now() };
    const env = makeEnv(stamped.id, clientIdRef.current, stamped, stamped.updatedAtMs);
    persistStore({ ...storeRef.current, scripts: { ...storeRef.current.scripts, [stamped.id]: env } });
    if (immediate) pushSync('scripts', env);
    else schedulePush('scripts', env);
  }, [persistStore, pushSync, schedulePush]);

  const createNewScript = () => {
    const created: ScriptDoc = {
      id: uid('scr'),
      title: 'Untitled Script',
      folder: 'Presentations',
      targetSeconds: 180,
      content: '## Opening\nStart with one clear sentence that hooks the room. [PAUSE]\n\n## Main Point\nExplain the key idea in plain words.',
      updatedAtMs: Date.now(),
    };
    upsertScript(created, true);
    setActiveId(created.id);
    restart();
    setTab('editor');
  };

  const deleteScript = (id: string) => {
    if (scripts.length <= 1) return;
    const prev = storeRef.current.scripts[id];
    const title = (prev?.data as unknown as ScriptDoc | undefined)?.title ?? 'script';
    const tomb = makeTomb(id, clientIdRef.current, Math.max(Date.now(), (prev?.updatedAtMs ?? 0) + 1));
    persistStore({ ...storeRef.current, scripts: { ...storeRef.current.scripts, [id]: tomb } });
    pushSync('scripts', tomb);
    const remaining = scripts.find((s) => s.id !== id);
    if (remaining) { setActiveId(remaining.id); restart(); }
    if (prev?.data) {
      showToast(`Deleted "${title}"`, () => {
        const curTomb = storeRef.current.scripts[id];
        const restored = makeEnv(id, clientIdRef.current, prev.data, Math.max(Date.now(), (curTomb?.updatedAtMs ?? 0) + 1));
        persistStore({ ...storeRef.current, scripts: { ...storeRef.current.scripts, [id]: restored } });
        pushSync('scripts', restored);
        setActiveId(id);
        restart();
      });
    } else {
      void deleteSlideImagesForScript(id);
      setSlideImages((cur) => Object.fromEntries(Object.entries(cur).filter(([k]) => !k.startsWith(`${id}:`))));
    }
  };

  const duplicateScript = () => {
    const copy: ScriptDoc = {
      ...activeScript,
      id: uid('scr'),
      title: `${activeScript.title} (Copy)`,
      slideTargets: activeScript.slideTargets ? { ...activeScript.slideTargets } : undefined,
      updatedAtMs: Date.now(),
    };
    upsertScript(copy, true);
    const copiedImgs: Record<string, string> = {};
    for (const [k, v] of Object.entries(slideImages)) {
      if (k.startsWith(`${activeScript.id}:`)) {
        const idx = k.slice(activeScript.id.length + 1);
        const newKey = `${copy.id}:${idx}`;
        copiedImgs[newKey] = v;
        void saveSlideImage(newKey, v);
      }
    }
    if (Object.keys(copiedImgs).length > 0) setSlideImages((prev) => ({ ...prev, ...copiedImgs }));
    setActiveId(copy.id);
    restart();
    showToast(`Duplicated "${activeScript.title}"`);
  };

  const discardClip = (id: string) => {
    const clip = sessionClips.find((c) => c.id === id);
    if (!clip) return;
    try { URL.revokeObjectURL(clip.url); } catch { /* ignore */ }
    void deleteClipRecord(id);
    setSessionClips((prev) => prev.filter((c) => c.id !== id));
    if (previewClip?.id === id) setPreviewClip(null);
    showToast(`Discarded clip "${clip.scriptTitle}"`);
  };

  const logRehearsal = useCallback((durationSec: number, flags: ClipFlag[] = []) => {
    if (durationSec < 3) return;
    const rec: RehearsalSession = {
      id: uid('ses'), scriptId: activeScript.id, scriptTitle: activeScript.title,
      dateIso: new Date().toISOString(), durationSec: Math.round(durationSec),
      targetSeconds: activeScript.targetSeconds, wpm: settings.wpm, mode: settings.mode, note: '',
      ...(flags.length > 0 ? { flags } : {}),
    };
    const env = makeEnv(rec.id, clientIdRef.current, rec);
    persistStore({ ...storeRef.current, sessions: { ...storeRef.current.sessions, [rec.id]: env } });
    pushSync('sessions', env);
  }, [activeScript, persistStore, settings.mode, settings.wpm, pushSync]);

  const updateSession = (rec: RehearsalSession) => {
    const env = makeEnv(rec.id, clientIdRef.current, rec);
    persistStore({ ...storeRef.current, sessions: { ...storeRef.current.sessions, [rec.id]: env } });
    schedulePush('sessions', env);
  };

  const deleteSession = (id: string) => {
    const prev = storeRef.current.sessions[id];
    const tomb = makeTomb(id, clientIdRef.current, Math.max(Date.now(), (prev?.updatedAtMs ?? 0) + 1));
    persistStore({ ...storeRef.current, sessions: { ...storeRef.current.sessions, [id]: tomb } });
    pushSync('sessions', tomb);
    if (prev?.data) {
      showToast('Removed log entry', () => {
        const curTomb = storeRef.current.sessions[id];
        const restored = makeEnv(id, clientIdRef.current, prev.data, Math.max(Date.now(), (curTomb?.updatedAtMs ?? 0) + 1));
        persistStore({ ...storeRef.current, sessions: { ...storeRef.current.sessions, [id]: restored } });
        pushSync('sessions', restored);
      });
    }
  };

  const stopCamera = useCallback(() => {
    cameraReqRef.current += 1;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    if (audioMeterFillRef.current) audioMeterFillRef.current.style.width = '0%';
    setHasAudioTrack(false);
    setCameraOn(false);
  }, []);

  const startCamera = useCallback(async (vidId = selectedVideoId, audId = selectedAudioId): Promise<boolean> => {
    setCameraError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError('Camera is not available in this browser.');
      setStatusMsg('Camera API unavailable in this browser.');
      return false;
    }
    const reqId = cameraReqRef.current + 1;
    cameraReqRef.current = reqId;
    setStartingCamera(true);
    try {
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      const videoConstraints: MediaTrackConstraints = vidId
        ? { deviceId: { exact: vidId }, width: { ideal: 1280 }, height: { ideal: 720 } }
        : { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' };
      let stream: MediaStream;
      let micAttached = true;
      let micDenied = false;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: videoConstraints,
          audio: audId ? { deviceId: { exact: audId } } : true,
        });
      } catch (firstErr) {
        const name = firstErr instanceof DOMException ? firstErr.name : '';
        if (name === 'NotAllowedError' || name === 'SecurityError') micDenied = true;
        // Fallback to video-only when audio device is missing or audio permission fails
        stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraints, audio: false });
        micAttached = false;
      }
      if (cameraReqRef.current !== reqId) {
        stream.getTracks().forEach((t) => t.stop());
        return false;
      }
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => undefined);
      }
      const activeVid = stream.getVideoTracks()[0]?.getSettings().deviceId;
      const activeAud = stream.getAudioTracks()[0]?.getSettings().deviceId;
      if (activeVid) setSelectedVideoId(activeVid);
      if (activeAud) setSelectedAudioId(activeAud);
      setHasAudioTrack(stream.getAudioTracks().length > 0);
      setCameraOn(true);
      if (!micAttached) {
        setStatusMsg(micDenied
          ? 'Camera is on (microphone permission denied — recording video only).'
          : 'Camera is on (no microphone detected — recording video only).');
      }
      const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
      if (cameraReqRef.current === reqId) {
        setVideoDevices(devices.filter((d) => d.kind === 'videoinput'));
        setAudioDevices(devices.filter((d) => d.kind === 'audioinput'));
      }
      return true;
    } catch (err) {
      if (cameraReqRef.current !== reqId) return false;
      const msg = err instanceof Error ? err.message : 'Camera permission was denied.';
      setCameraError(msg);
      setStatusMsg(`Could not start camera: ${msg}`);
      setHasAudioTrack(false);
      setCameraOn(false);
      return false;
    } finally {
      if (cameraReqRef.current === reqId) setStartingCamera(false);
    }
  }, [selectedAudioId, selectedVideoId]);

  // Keep camera video element bound when switching tabs or layout modes
  useEffect(() => {
    if (tab === 'studio' && cameraOn && videoRef.current && streamRef.current) {
      if (videoRef.current.srcObject !== streamRef.current) {
        videoRef.current.srcObject = streamRef.current;
        void videoRef.current.play().catch(() => undefined);
      }
    }
  }, [tab, cameraOn, settings.mode]);

  useEffect(() => {
    if (!recording) { setRecElapsedSec(0); return; }
    const id = window.setInterval(() => {
      setRecElapsedSec((Date.now() - recStartMsRef.current) / 1000);
    }, 250);
    return () => window.clearInterval(id);
  }, [recording]);

  useEffect(() => () => stopCamera(), [stopCamera]);

  useEffect(() => {
    if (tab !== 'studio' && countdown !== null) {
      setCountdown(null);
      setStatusMsg('Countdown cancelled because you left Studio.');
    }
  }, [tab, countdown]);

  useEffect(() => {
    if (tab !== 'studio' || !cameraOn || !streamRef.current || streamRef.current.getAudioTracks().length === 0) return;
    let raf = 0;
    let ctx: AudioContext | null = null;
    let src: MediaStreamAudioSourceNode | null = null;
    let analyser: AnalyserNode | null = null;
    try {
      ctx = new AudioContext();
      void ctx.resume().catch(() => undefined);
      src = ctx.createMediaStreamSource(streamRef.current);
      analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      src.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);
      lastVoiceMsRef.current = performance.now();
      const tick = () => {
        if (!analyser) return;
        analyser.getByteTimeDomainData(data);
        let peak = 0;
        for (let i = 0; i < data.length; i += 1) peak = Math.max(peak, Math.abs(data[i] - 128) / 128);
        if (audioMeterFillRef.current) {
          audioMeterFillRef.current.style.width = `${Math.min(100, peak * 190)}%`;
        }
        if (pauseOnSilenceRef.current && vadArmedRef.current) {
          const nowMs = performance.now();
          if (peak > 0.055) {
            lastVoiceMsRef.current = nowMs;
            if (vadPausedRef.current && !playingRef.current) {
              vadPausedRef.current = false;
              setPlaying(true);
            }
          } else if (peak < 0.035 && playingRef.current && nowMs - lastVoiceMsRef.current > 1500) {
            vadPausedRef.current = true;
            setPlaying(false);
          }
        }
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    } catch { /* meter optional */ }
    return () => {
      cancelAnimationFrame(raf);
      try { src?.disconnect(); analyser?.disconnect(); } catch { /* ignore */ }
      void ctx?.close().catch(() => undefined);
    };
  }, [cameraOn, tab]);

  // Smooth auto-scroll: native scrollTop for Split/Overlay, transform for Crawl
  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    let raf = 0;
    const pxPerSec = settings.wpm * (settings.fontSize / 28) * 0.44;
    if (scrollerRef.current) scrollAccumRef.current = scrollerRef.current.scrollTop;

    const frame = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      elapsedRef.current += dt;
      setElapsedSec(elapsedRef.current);

      if (settings.mode === 'crawl') {
        const trackH = crawlTrackRef.current?.scrollHeight ?? 900;
        const shellH = crawlShellRef.current?.clientHeight ?? 280;
        const max = Math.max(1, trackH - Math.min(trackH - 1, Math.round(shellH * 0.45)) + 96);
        crawlScrollRef.current = Math.min(max, crawlScrollRef.current + pxPerSec * dt);
        setCrawlScrollPx(crawlScrollRef.current);
        const pct = Math.min(1, Math.max(0, crawlScrollRef.current / max));
        setProgress(pct);
        if (crawlScrollRef.current >= max) { vadArmedRef.current = false; setPlaying(false); return; }
      } else if (settings.mode === 'captions') {
        const est = Math.max(1, estimateReadSeconds(totalWords, settings.wpm));
        const pct = Math.min(1, elapsedRef.current / est);
        setProgress(pct);
        if (pct >= 1) { vadArmedRef.current = false; setPlaying(false); return; }
      } else if (scrollerRef.current) {
        const el = scrollerRef.current;
        const max = Math.max(0, el.scrollHeight - el.clientHeight);
        if (max <= 2) {
          const est = Math.max(1, estimateReadSeconds(totalWords, settings.wpm));
          const pct = Math.min(1, elapsedRef.current / est);
          setProgress(pct);
          if (pct >= 1) { vadArmedRef.current = false; setPlaying(false); return; }
        } else {
          scrollAccumRef.current = Math.min(max, scrollAccumRef.current + pxPerSec * dt);
          el.scrollTop = scrollAccumRef.current;
          const pct = Math.min(1, Math.max(0, scrollAccumRef.current / max));
          setProgress(pct);
          if (scrollAccumRef.current >= max) { vadArmedRef.current = false; setPlaying(false); return; }
        }
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [playing, settings.wpm, settings.fontSize, settings.mode, totalWords]);

  // Auto-pause once per [PAUSE] cue when enabled
  useEffect(() => {
    if (!playing || !settings.autoPauseOnCue) return;
    const line = captionLines[activeCaptionIdx];
    if (line && /\[PAUSE(?:\s+\d+\s*s?)?\]/i.test(line.text) && lastPausedCueRef.current !== activeCaptionIdx) {
      lastPausedCueRef.current = activeCaptionIdx;
      vadArmedRef.current = false;
      setPlaying(false);
      showToast('Paused at [PAUSE] cue — press Space to continue.');
    }
  }, [activeCaptionIdx, captionLines, playing, settings.autoPauseOnCue, showToast]);

  useEffect(() => {
    if (playing && activeScript.targetSeconds > 0 && elapsedSec >= activeScript.targetSeconds && !chimePlayedRef.current) {
      chimePlayedRef.current = true;
      playEndChime();
    }
  }, [activeScript.targetSeconds, elapsedSec, playing]);

  const togglePlay = useCallback(() => {
    setPlaying((prev) => {
      const next = !prev;
      vadPausedRef.current = false;
      vadArmedRef.current = next;
      if (next) lastVoiceMsRef.current = performance.now();
      return next;
    });
  }, []);

  const flagMoment = useCallback(() => {
    const sec = Math.max(0, Math.round((recording ? (Date.now() - recStartMsRef.current) / 1000 : elapsedRef.current) * 10) / 10);
    const next: ClipFlag = { sec, slideTitle: currentSlide?.title || `Slide ${activeSlideIndex + 1}` };
    setLiveFlags((prev) => [...prev, next]);
    showToast(`Flagged ${formatClock(sec)} · ${next.slideTitle}`);
  }, [activeSlideIndex, currentSlide?.title, recording, showToast]);

  const restart = useCallback(() => {
    vadArmedRef.current = false;
    vadPausedRef.current = false;
    setPlaying(false);
    elapsedRef.current = 0;
    setElapsedSec(0);
    setProgress(0);
    setLiveFlags([]);
    crawlScrollRef.current = 0;
    setCrawlScrollPx(0);
    scrollAccumRef.current = 0;
    lastPausedCueRef.current = -1;
    if (scrollerRef.current) scrollerRef.current.scrollTop = 0;
    chimePlayedRef.current = false;
  }, []);

  const handleNativeScroll = () => {
    const el = scrollerRef.current;
    if (!el) return;
    const max = Math.max(1, el.scrollHeight - el.clientHeight);
    if (!playing) scrollAccumRef.current = el.scrollTop;
    else if (Math.abs(el.scrollTop - scrollAccumRef.current) > 24) scrollAccumRef.current = el.scrollTop;
    const nextPct = Math.min(1, Math.max(0, el.scrollTop / max));
    if (nextPct < progress - 0.05) lastPausedCueRef.current = -1;
    setProgress(nextPct);
  };

  useEffect(() => {
    const el = crawlShellRef.current;
    if (!el || settings.mode !== 'crawl') return undefined;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const trackH = crawlTrackRef.current?.scrollHeight ?? 900;
      const shellH = el.clientHeight || 280;
      const max = Math.max(1, trackH - Math.min(trackH - 1, Math.round(shellH * 0.45)) + 96);
      const next = Math.max(0, Math.min(max, crawlScrollRef.current + e.deltaY * 0.85));
      crawlScrollRef.current = next;
      setCrawlScrollPx(next);
      setProgress(next / max);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [settings.mode, tab]);

  const jumpToSlide = useCallback((idx: number) => {
    const clamped = Math.max(0, Math.min(slides.length - 1, idx));
    let wordsBefore = 0;
    for (let i = 0; i < clamped; i += 1) wordsBefore += slides[i].spokenWordCount;
    const frac = wordsBefore / Math.max(1, totalWords);
    const nextSec = (wordsBefore / Math.max(1, settings.wpm)) * 60;
    elapsedRef.current = nextSec;
    setElapsedSec(nextSec);
    lastPausedCueRef.current = -1;

    if (settings.mode === 'crawl') {
      const trackH = crawlTrackRef.current?.scrollHeight ?? 900;
      const shellH = crawlShellRef.current?.clientHeight ?? 280;
      const max = Math.max(1, trackH - Math.min(trackH - 1, Math.round(shellH * 0.45)) + 96);
      crawlScrollRef.current = frac * max;
      setCrawlScrollPx(crawlScrollRef.current);
    } else if (settings.mode !== 'captions' && scrollerRef.current) {
      const targetEl = slideElRefs.current[clamped];
      const scroller = scrollerRef.current;
      const offset = targetEl ? Math.max(0, targetEl.offsetTop - Math.round(scroller.clientHeight * 0.22)) : frac * Math.max(1, scroller.scrollHeight - scroller.clientHeight);
      scrollAccumRef.current = offset;
      if (playing) scroller.scrollTop = offset;
      else scroller.scrollTo({ top: offset, behavior: 'smooth' });
    }
    setProgress(Math.min(1, Math.max(0, frac)));
  }, [playing, slides, totalWords, settings.mode, settings.wpm]);

  const stopRecording = useCallback((stopCamAfter = false) => {
    stopCamAfterRef.current = stopCamAfter;
    vadArmedRef.current = false;
    vadPausedRef.current = false;
    const rec = recorderRef.current;
    if (!rec) {
      setRecording(false);
      setPlaying(false);
      if (stopCamAfter) { stopCamAfterRef.current = false; stopCamera(); }
      return;
    }
    try {
      if (rec.state === 'recording') {
        try { rec.requestData(); } catch { /* optional */ }
        rec.stop();
      } else if (stopCamAfter) {
        stopCamAfterRef.current = false;
        stopCamera();
      }
    } catch (err) {
      setStatusMsg(err instanceof Error ? `Stop failed: ${err.message}` : 'Could not stop recording.');
      if (stopCamAfter) { stopCamAfterRef.current = false; stopCamera(); }
    }
    setRecording(false);
    setPlaying(false);
  }, [stopCamera]);

  const beginRecordingNow = useCallback(() => {
    const stream = streamRef.current;
    if (!stream) { setStatusMsg('Turn on your camera first to record video.'); return; }
    if (typeof MediaRecorder === 'undefined') {
      setStatusMsg('This browser does not support video recording (MediaRecorder unavailable). Try Chrome, Edge, or Safari.');
      return;
    }

    chunksRef.current = [];
    const hasAudio = stream.getAudioTracks().length > 0;
    const { mimeType, ext } = pickRecorderMime(hasAudio);
    let recordStream: MediaStream = stream;

    if (settings.burnCaptions && videoRef.current) {
      try {
        const videoEl = videoRef.current;
        const canvas = document.createElement('canvas');
        if (typeof canvas.captureStream !== 'function') throw new Error('captureStream unavailable');
        canvas.width = videoEl.videoWidth || 1280;
        canvas.height = videoEl.videoHeight || 720;
        const ctx = canvas.getContext('2d');
        const drawLoop = () => {
          if (!ctx) return;
          ctx.save();
          if (videoEl.readyState >= 2) {
            ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
          }
          ctx.restore();
          const caption = activeCaptionRef.current;
          if (caption) {
            const fontPx = Math.max(18, Math.round(canvas.height * 0.044));
            const padX = Math.max(18, Math.round(canvas.width * 0.04));
            ctx.font = `600 ${fontPx}px "Avenir Next", Avenir, Helvetica, sans-serif`;
            const words = caption.split(/\s+/);
            const lines: string[] = [];
            let cur = '';
            for (const w of words) {
              const test = cur ? `${cur} ${w}` : w;
              if (ctx.measureText(test).width > canvas.width - padX * 2.5 && cur) { lines.push(cur); cur = w; }
              else cur = test;
            }
            if (cur) lines.push(cur);
            const lineH = Math.round(fontPx * 1.32);
            const boxH = lines.length * lineH + Math.round(fontPx * 0.85);
            const boxY = canvas.height - boxH - Math.round(canvas.height * 0.035);
            ctx.fillStyle = 'rgba(0,0,0,0.68)';
            ctx.fillRect(padX, boxY, canvas.width - padX * 2, boxH);
            ctx.fillStyle = settings.textColor === 'gold' ? '#f0cf67' : '#ffffff';
            ctx.textAlign = 'center';
            lines.forEach((ln, i) => ctx.fillText(ln, canvas.width / 2, boxY + Math.round(fontPx * 1.28) + i * lineH));
          }
          burnRafRef.current = requestAnimationFrame(drawLoop);
        };
        burnRafRef.current = requestAnimationFrame(drawLoop);
        const canvasStream = canvas.captureStream(30);
        burnTrackRef.current = canvasStream.getVideoTracks()[0] ?? null;
        stream.getAudioTracks().forEach((t) => canvasStream.addTrack(t));
        recordStream = canvasStream;
      } catch {
        setStatusMsg('Caption burn-in unavailable in this browser — recording clean video instead.');
        recordStream = stream;
      }
    }

    let recorder: MediaRecorder;
    try {
      recorder = mimeType ? new MediaRecorder(recordStream, { mimeType }) : new MediaRecorder(recordStream);
    } catch {
      try {
        recorder = new MediaRecorder(recordStream);
      } catch (err) {
        if (burnRafRef.current) { cancelAnimationFrame(burnRafRef.current); burnRafRef.current = null; }
        setStatusMsg(`Could not start recorder: ${err instanceof Error ? err.message : 'unsupported codec'}`);
        return;
      }
    }

    const startMs = Date.now();
    recStartMsRef.current = startMs;
    const actualMime = recorder.mimeType || mimeType || 'video/webm';
    const actualExt = actualMime.includes('mp4') ? 'mp4' : ext;

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
    };
    const stopBurn = () => {
      if (burnRafRef.current) { cancelAnimationFrame(burnRafRef.current); burnRafRef.current = null; }
      burnTrackRef.current?.stop();
      burnTrackRef.current = null;
    };

    recorder.onerror = () => {
      stopBurn();
      chunksRef.current = [];
      setRecording(false);
      setPlaying(false);
      setStatusMsg('Recording stopped due to a browser MediaRecorder error.');
      if (stopCamAfterRef.current) { stopCamAfterRef.current = false; stopCamera(); }
    };
    recorder.onstop = () => {
      stopBurn();
      const capturedChunks = chunksRef.current;
      chunksRef.current = [];
      const dur = Math.max(0.5, (Date.now() - startMs) / 1000);
      const blob = new Blob(capturedChunks, { type: actualMime });
      const flags = [...liveFlagsRef.current];
      recorderRef.current = null;
      if (stopCamAfterRef.current) { stopCamAfterRef.current = false; stopCamera(); }
      if (blob.size === 0) {
        setStatusMsg('Recording was empty — try letting it run for at least 1 second and check camera permissions.');
        return;
      }
      const clipId = uid('clip');
      const createdAt = new Date().toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
      const clip: SessionClip = {
        id: clipId,
        scriptTitle: activeScript.title,
        url: URL.createObjectURL(blob),
        ext: actualExt,
        durationSec: dur,
        sizeBytes: blob.size,
        hasAudio,
        createdAt,
        savedLocally: false,
        ...(flags.length > 0 ? { flags } : {}),
      };
      setSessionClips((prev) => [clip, ...prev]);
      setPreviewRate(1);
      setPreviewClip(clip);
      if (settings.keepClipsLocal) {
        void saveClipRecord({
          id: clipId,
          scriptTitle: activeScript.title,
          blob,
          ext: actualExt,
          durationSec: dur,
          sizeBytes: blob.size,
          hasAudio,
          createdAt,
          savedAtMs: Date.now(),
          ...(flags.length > 0 ? { flags } : {}),
        }).then((saved) => {
          if (saved) {
            setSessionClips((prev) => prev.map((item) => (item.id === clipId ? { ...item, savedLocally: true } : item)));
            setPreviewClip((cur) => (cur?.id === clipId ? { ...cur, savedLocally: true } : cur));
            setStatusMsg(`Saved take (${formatClock(dur)} · ${formatBytes(blob.size)}) locally — watch or download now.`);
          } else {
            setStatusMsg(`Take ready (${formatClock(dur)} · ${formatBytes(blob.size)}), but browser storage was full — download it now to keep it.`);
          }
        });
      } else {
        setStatusMsg(`Take ready (${formatClock(dur)} · ${formatBytes(blob.size)}) — session only until you download it.`);
      }
      logRehearsal(dur, flags);
    };

    try {
      recorder.start(500);
    } catch {
      try {
        recorder.start();
      } catch (err) {
        stopBurn();
        setStatusMsg(`Recorder failed to start: ${err instanceof Error ? err.message : 'unknown error'}`);
        return;
      }
    }

    recorderRef.current = recorder;
    setRecElapsedSec(0);
    setLiveFlags([]);
    setRecording(true);
    vadArmedRef.current = true;
    vadPausedRef.current = false;
    lastVoiceMsRef.current = performance.now();
    setPlaying(true);
    setStatusMsg('Recording started — click Stop when finished.');
  }, [activeScript.title, logRehearsal, settings.burnCaptions, settings.keepClipsLocal, settings.textColor, stopCamera]);

  beginRecordingNowRef.current = beginRecordingNow;

  const startWithCountdown = async () => {
    if (recording) { stopRecording(); return; }
    if (countdown !== null) { setCountdown(null); setStatusMsg('Recording cancelled.'); return; }
    if (!cameraOn) {
      setStatusMsg('Turning on camera to record…');
      const ok = await startCamera();
      if (!ok) return;
    }
    restart();
    if (settings.countdownSec === 0) beginRecordingNow();
    else {
      setStatusMsg(`Starting in ${settings.countdownSec}s — click Cancel to abort.`);
      setCountdown(settings.countdownSec);
    }
  };

  // Drag resize handlers for Split width (col) and camera/slide height (row)
  const startColResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDraggingSplit('col');
  };
  const onColResizeMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (draggingSplit !== 'col' || !viewportRef.current) return;
    const rect = viewportRef.current.getBoundingClientRect();
    const relX = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
    const pct = settings.cameraSide === 'left'
      ? ((rect.width - relX) / rect.width) * 100
      : (relX / rect.width) * 100;
    const clamped = Math.round(Math.max(35, Math.min(78, pct)));
    setSettings((s) => ({ ...s, splitScriptPct: clamped }));
  };
  const stopResize = () => setDraggingSplit(null);

  const startRowResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDraggingSplit('row');
  };
  const onRowResizeMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (draggingSplit !== 'row' || !rightColRef.current) return;
    const rect = rightColRef.current.getBoundingClientRect();
    const pct = ((e.clientY - rect.top) / Math.max(1, rect.height)) * 100;
    const clamped = Math.round(Math.max(35, Math.min(85, pct)));
    setSettings((s) => ({ ...s, cameraHeightPct: clamped }));
  };

  useEffect(() => {
    if (countdown === null) return;
    if (countdown === 0) {
      setCountdown(null);
      beginRecordingNowRef.current();
      return;
    }
    const id = window.setTimeout(() => setCountdown((c) => (c !== null ? c - 1 : null)), 1000);
    return () => window.clearTimeout(id);
  }, [countdown]);

  // Fullscreen auto-fading controls wake on pointer/touch activity
  useEffect(() => {
    if (!fullscreen) { setFsIdle(false); return undefined; }
    let timer = window.setTimeout(() => { if (playingRef.current) setFsIdle(true); }, 2500);
    const wake = () => {
      setFsIdle(false);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => { if (playingRef.current) setFsIdle(true); }, 2500);
    };
    window.addEventListener('pointermove', wake);
    window.addEventListener('pointerdown', wake);
    window.addEventListener('keydown', wake);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pointermove', wake);
      window.removeEventListener('pointerdown', wake);
      window.removeEventListener('keydown', wake);
    };
  }, [fullscreen, playing]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (previewClip) { setPreviewClip(null); return; }
        if (restoreBackup) { setRestoreBackup(null); return; }
        if (showShortcuts) { setShowShortcuts(false); return; }
        if (fullscreen) { setFullscreen(false); return; }
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;
      if (tab !== 'studio') return;
      if (e.code === 'Space') {
        if (tag === 'BUTTON' || tag === 'A') return;
        e.preventDefault();
        togglePlay();
      }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setSettings((s) => ({ ...s, wpm: Math.min(260, s.wpm + 10) })); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); setSettings((s) => ({ ...s, wpm: Math.max(70, s.wpm - 10) })); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); jumpToSlide(activeSlideIndex + 1); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); jumpToSlide(activeSlideIndex - 1); }
      else if (e.key.toLowerCase() === 'r') restart();
      else if (e.key.toLowerCase() === 'b') flagMoment();
      else if (e.key.toLowerCase() === 'm') setSettings((s) => ({ ...s, mirrorVideo: !s.mirrorVideo }));
      else if (e.key.toLowerCase() === 'f') setFullscreen((v) => !v);
      else if (e.key === '[') setSettings((s) => ({ ...s, fontSize: Math.max(20, s.fontSize - 2) }));
      else if (e.key === ']') setSettings((s) => ({ ...s, fontSize: Math.min(46, s.fontSize + 2) }));
      else if (e.key === '?') { e.preventDefault(); setShowShortcuts((v) => !v); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeSlideIndex, flagMoment, fullscreen, jumpToSlide, previewClip, restart, restoreBackup, showShortcuts, tab, togglePlay]);

  const handleTextScriptImport = async (file: File) => {
    try {
      const content = (await file.text()).trim();
      if (!content) { setStatusMsg('That file is empty.'); return; }
      const title = file.name.replace(/\.(txt|md|markdown)$/i, '').trim() || 'Imported Script';
      const docData: ScriptDoc = { id: uid('scr'), title, folder: 'Presentations', targetSeconds: 180, content, updatedAtMs: Date.now() };
      upsertScript(docData, true);
      setActiveId(docData.id);
      restart();
      setStatusMsg(`Imported "${title}".`);
    } catch {
      setStatusMsg('Could not read that text file.');
    }
  };

  const handleProgressBarClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const nextSec = frac * estimateReadSeconds(totalWords, settings.wpm);
    elapsedRef.current = nextSec;
    setElapsedSec(nextSec);
    lastPausedCueRef.current = -1;
    if (scrollerRef.current) {
      const el = scrollerRef.current;
      const max = Math.max(0, el.scrollHeight - el.clientHeight);
      scrollAccumRef.current = frac * max;
      if (playing) el.scrollTop = scrollAccumRef.current;
      else el.scrollTo({ top: scrollAccumRef.current, behavior: 'smooth' });
    }
    setProgress(frac);
  };

  const handlePptxImport = async (file: File) => {
    try {
      const parsed = await importPptxToScript(file);
      const docData: ScriptDoc = { id: uid('scr'), title: parsed.title, folder: 'Presentations', targetSeconds: 180, content: parsed.markdown, updatedAtMs: Date.now() };
      upsertScript(docData, true);
      setActiveId(docData.id);
      restart();
      setStatusMsg(`Imported ${parsed.slideCount} slides from ${file.name}.`);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Could not parse PPTX file.');
    }
  };

  const handleSlideImageUpload = (slideIdx: number, file: File) => {
    if (!file.type.startsWith('image/')) { setStatusMsg('Please choose an image file.'); return; }
    if (file.size > MAX_SLIDE_IMG_BYTES) { setStatusMsg('Keep slide images under 5 MB each.'); return; }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result ?? '');
      if (!dataUrl) return;
      const key = `${activeScript.id}:${slideIdx}`;
      setSlideImages((prev) => ({ ...prev, [key]: dataUrl }));
      void saveSlideImage(key, dataUrl).then((ok) => {
        if (!ok) setStatusMsg('Slide image loaded for this session (browser storage full).');
      });
    };
    reader.readAsDataURL(file);
  };

  const handleBatchSlideImages = (files: FileList) => {
    const imgs = [...files].filter((f) => f.type.startsWith('image/') && f.size <= MAX_SLIDE_IMG_BYTES).slice(0, slides.length);
    if (imgs.length === 0) { setStatusMsg('No valid image files under 5 MB selected.'); return; }
    imgs.forEach((file, idx) => handleSlideImageUpload(idx, file));
    showToast(`Attached ${imgs.length} slide image${imgs.length === 1 ? '' : 's'}.`);
  };

  const removeSlideImage = (slideIdx: number) => {
    const key = `${activeScript.id}:${slideIdx}`;
    setSlideImages((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    void deleteSlideImage(key);
  };

  const reorderSlideMeta = (order: number[]) => {
    const nextTargets: Record<string, number> = {};
    const prevTargets = activeScript.slideTargets ?? {};
    order.forEach((oldIdx, newIdx) => {
      const val = prevTargets[String(oldIdx)];
      if (val && val > 0) nextTargets[String(newIdx)] = val;
    });
    const nextImgs: Record<string, string> = {};
    const prefix = `${activeScript.id}:`;
    setSlideImages((prev) => {
      const copy = { ...prev };
      for (const k of Object.keys(copy)) {
        if (k.startsWith(prefix)) delete copy[k];
      }
      order.forEach((oldIdx, newIdx) => {
        const oldVal = prev[`${prefix}${oldIdx}`];
        if (oldVal) {
          copy[`${prefix}${newIdx}`] = oldVal;
          nextImgs[`${prefix}${newIdx}`] = oldVal;
        }
      });
      return copy;
    });
    void deleteSlideImagesForScript(activeScript.id).then(() => {
      for (const [k, v] of Object.entries(nextImgs)) void saveSlideImage(k, v);
    });
    return Object.keys(nextTargets).length > 0 ? nextTargets : undefined;
  };

  const insertCue = (snippet: string) => {
    const el = editorRef.current;
    if (!el) { upsertScript({ ...activeScript, content: `${activeScript.content} ${snippet}` }); return; }
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const updated = `${activeScript.content.slice(0, start)}${snippet}${activeScript.content.slice(end)}`;
    upsertScript({ ...activeScript, content: updated });
    requestAnimationFrame(() => { el.focus(); el.selectionStart = el.selectionEnd = start + snippet.length; });
  };

  const mutateSlides = (next: Array<{ title: string; rawText: string }>, slideTargets?: Record<string, number> | null) => {
    upsertScript({
      ...activeScript,
      content: rebuildMarkdownFromSlides(next),
      slideTargets: slideTargets === null ? undefined : (slideTargets ?? activeScript.slideTargets),
    });
  };

  const toggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem('harsh-theme', next); } catch { /* ignore */ }
  };

  const remaining = activeScript.targetSeconds > 0 ? activeScript.targetSeconds - elapsedSec : null;
  const timerState = remaining === null ? '' : remaining <= 10 ? 'danger' : remaining <= 30 ? 'warn' : '';
  const textCol = settings.textColor === 'gold' ? 'var(--gold)' : '#f4f2ec';

  const renderScriptBlocks = (align: 'left' | 'center') => (
    <>
      {slides.map((sl, i) => (
        <div
          key={sl.index}
          ref={(el) => { slideElRefs.current[i] = el; }}
          className={`script-slide-block ${sl.index === activeSlideIndex ? 'active-slide' : ''}`}
          style={{ textAlign: align }}
          onClick={() => jumpToSlide(sl.index)}
        >
          <div className="slide-eyebrow">{String(sl.index + 1).padStart(2, '0')} · {sl.title}</div>
          {sl.lines.map((line, li) => <p key={li}>{renderWithCueTags(line)}</p>)}
        </div>
      ))}
    </>
  );

  const renderScriptPicker = (extra?: React.ReactNode) => (
    <div className="row-between">
      <div className="row-gap">
        <select
          className="script-select"
          aria-label="Choose script"
          value={activeScript.id}
          onChange={(e) => { setActiveId(e.target.value); restart(); }}
        >
          {scripts.map((s) => (
            <option key={s.id} value={s.id}>{s.title}</option>
          ))}
        </select>
        <button type="button" className="btn btn-sm btn-ghost" onClick={createNewScript}>
          <Plus size={14} /> New
        </button>
      </div>
      {extra}
    </div>
  );

  const filteredSessions = useMemo(() => (takeFilter === 'all' ? sessions : sessions.filter((s) => s.scriptId === takeFilter)), [sessions, takeFilter]);
  const codecSupport = useMemo(() => {
    if (typeof MediaRecorder === 'undefined') return [];
    return ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'].map((m) => {
      let ok = false;
      try { ok = MediaRecorder.isTypeSupported(m); } catch { ok = false; }
      return { mime: m, ok };
    });
  }, []);
  const storageBytes = useMemo(() => (tab === 'settings' ? (() => { try { return new Blob([JSON.stringify(store)]).size; } catch { return 0; } })() : 0), [store, tab]);
  const totalBudgetSec = useMemo(() => slides.reduce((sum, sl) => sum + (activeScript.slideTargets?.[String(sl.index)] ?? 0), 0), [activeScript.slideTargets, slides]);
  const syncLabel = syncState.status === 'synced'
    ? 'Synced'
    : syncState.status === 'offline'
      ? 'Offline'
      : syncState.status === 'action-needed'
        ? 'Check sync'
        : syncState.signedIn
          ? 'Syncing'
          : 'Sync';

  return (
    <div>
      <header className="topbar">
        <div className="brand-group">
          <div className="brand-mark" aria-hidden="true"><Camera size={15} /></div>
          <h1 className="brand-title">Stage</h1>
          <a href="/apps/" className="nav-link">Apps</a>
          <a href="/stage/documentation/" className="nav-link">Help</a>
        </div>

        <nav className="nav-tabs" aria-label="Stage sections">
          {TAB_DEFS.map(([id, label]) => (
            <button key={id} type="button" className={`nav-tab ${tab === id ? 'active' : ''}`} aria-current={tab === id ? 'page' : undefined} onClick={() => setTab(id)}>
              {label}
              {id === 'takes' && sessionClips.length > 0 && <span className="tab-count tnum">{sessionClips.length}</span>}
            </button>
          ))}
        </nav>

        <div className="topbar-right">
          {recording && (
            <button type="button" className="rec-badge-header tnum" onClick={() => stopRecording()} title="Stop recording">
              <span className="rec-dot" style={{ background: '#fff' }} /> REC {formatClock(recElapsedSec)}
            </button>
          )}
          <button
            type="button"
            className="sync-badge"
            onClick={() => {
              void loadCloud().then((c) => {
                if (!c) return;
                if (syncState.signedIn) void c.signOut();
                else void c.signIn();
              });
            }}
            title={syncState.message ?? (syncState.signedIn ? 'Signed in to owner vault (scripts & logs sync)' : 'Sign in to sync scripts across devices')}
          >
            <span className={`sync-dot ${syncState.status}`} />
            {syncState.signedIn ? <Cloud size={14} /> : <CloudOff size={14} />}
            <span>{syncLabel}</span>
          </button>
          <button type="button" className="icon-btn icon-btn-ghost" onClick={() => setShowShortcuts(true)} aria-label="Keyboard shortcuts" title="Keyboard shortcuts (?)">
            <HelpCircle size={15} />
          </button>
          <button type="button" className="icon-btn icon-btn-ghost" onClick={toggleTheme} aria-label="Toggle light or dark mode">
            {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
          </button>
        </div>
      </header>

      <main className={`page-shell ${tab === 'studio' ? '' : 'narrow'}`}>
        {statusMsg && (
          <div className="banner">
            <span>{statusMsg}</span>
            <button type="button" className="icon-btn icon-btn-ghost" style={{ width: 26, height: 26 }} onClick={() => setStatusMsg(null)} aria-label="Dismiss message">
              <X size={13} />
            </button>
          </div>
        )}

        {/* STUDIO */}
        {tab === 'studio' && (
          <>
            <div className="studio-bar">
              <div className="row-gap">
                <select
                  className="script-select"
                  aria-label="Choose script"
                  value={activeScript.id}
                  onChange={(e) => { setActiveId(e.target.value); restart(); }}
                >
                  {scripts.map((s) => (
                    <option key={s.id} value={s.id}>{s.title}</option>
                  ))}
                </select>
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => setTab('editor')}>
                  <Pencil size={13} /> Edit
                </button>
                <button type="button" className="btn btn-sm btn-ghost" onClick={createNewScript}>
                  <Plus size={14} /> New
                </button>
                <span className="muted-tiny tnum" style={{ marginLeft: 4 }}>
                  ~{formatClock(estSeconds)} · {slides.length} slide{slides.length === 1 ? '' : 's'}
                </span>
              </div>

              <div className="row-gap">
                {settings.mode === 'split' && (
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    style={{ border: '1px solid var(--rule)' }}
                    onClick={() => setSettings((s) => ({ ...s, cameraSide: s.cameraSide === 'left' ? 'right' : 'left' }))}
                    title="Move camera to the left or right side"
                  >
                    {settings.cameraSide === 'left' ? <PanelLeft size={14} /> : <PanelRight size={14} />}
                    Cam: {settings.cameraSide === 'left' ? 'Left' : 'Right'}
                  </button>
                )}
                <div className="segmented" role="group" aria-label="Layout">
                  {([['split', 'Split'], ['crawl', 'Crawl'], ['captions', 'Captions'], ['classic', 'Overlay']] as Array<[PrompterMode, string]>).map(([m, label]) => (
                    <button key={m} type="button" aria-pressed={settings.mode === m} className={settings.mode === m ? 'active' : ''} onClick={() => setSettings((s) => ({ ...s, mode: m }))}>
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div
              ref={viewportRef}
              className={`stage-viewport mode-${settings.mode} ${settings.mode === 'split' ? `cam-${settings.cameraSide}` : ''} ${fullscreen ? 'fullscreen' : ''}`}
              style={settings.mode === 'split' ? {
                gridTemplateColumns: settings.cameraSide === 'left'
                  ? `minmax(0, ${100 - settings.splitScriptPct}%) 12px minmax(0, ${settings.splitScriptPct}%)`
                  : `minmax(0, ${settings.splitScriptPct}%) 12px minmax(0, ${100 - settings.splitScriptPct}%)`,
              } : undefined}
            >
              {settings.mode === 'split' && (
                <div className="split-script-pane">
                  <div className="script-pane-fade-top" aria-hidden="true" />
                  <div className="eyeline-guide" style={{ fontSize: `${settings.fontSize}px` }} aria-hidden="true" />
                  {paceDeltaSec !== null && (
                    <div className={`pace-pill tnum ${Math.abs(paceDeltaSec) <= 8 ? 'good' : 'off'}`}>
                      {Math.abs(paceDeltaSec) <= 8 ? 'On pace' : paceDeltaSec > 0 ? `${paceDeltaSec}s ahead` : `${Math.abs(paceDeltaSec)}s behind`}
                    </div>
                  )}
                  <div
                    ref={scrollerRef}
                    className="script-scroller"
                    onScroll={handleNativeScroll}
                  >
                    <div className={`script-measure ${settings.fontFamily === 'serif' ? 'is-serif' : ''} space-${settings.lineSpacing}`} style={{ color: textCol, fontSize: `${settings.fontSize}px` }}>
                      {renderScriptBlocks('left')}
                    </div>
                  </div>
                  <div className="script-pane-fade-bottom" aria-hidden="true" />
                  <div
                    className="split-progress-bar"
                    role="slider"
                    tabIndex={0}
                    aria-label="Jump through script"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(progress * 100)}
                    title="Click or use arrow keys to jump"
                    onClick={handleProgressBarClick}
                    onKeyDown={(e) => {
                      if (e.key === 'ArrowRight') { e.preventDefault(); jumpToSlide(activeSlideIndex + 1); }
                      else if (e.key === 'ArrowLeft') { e.preventDefault(); jumpToSlide(activeSlideIndex - 1); }
                    }}
                  >
                    <div style={{ width: `${Math.round(progress * 100)}%` }} />
                  </div>
                </div>
              )}

              {settings.mode === 'split' && (
                <div
                  className={`split-resizer ${draggingSplit === 'col' ? 'dragging' : ''}`}
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="Drag to resize camera and script panes. Double-click to reset."
                  title="Drag to resize (double-click to reset)"
                  onPointerDown={startColResize}
                  onPointerMove={onColResizeMove}
                  onPointerUp={stopResize}
                  onPointerCancel={stopResize}
                  onDoubleClick={() => setSettings((s) => ({ ...s, splitScriptPct: 60, cameraHeightPct: 66 }))}
                />
              )}

              <div ref={rightColRef} className="stage-right-column">
                <div
                  className={`camera-box ${recording ? 'is-recording' : ''}`}
                  style={settings.mode === 'split' && settings.showSlideCard && (slides.length > 1 || currentSlideImage)
                    ? { flex: `0 0 ${settings.cameraHeightPct}%` }
                    : undefined}
                >
                  <video ref={videoRef} playsInline muted autoPlay className={`camera-video ${settings.mirrorVideo ? 'mirrored' : ''}`} style={{ opacity: cameraOn ? 1 : 0 }} />
                  {!cameraOn && (
                    <div className="camera-fallback">
                      <CameraOff size={28} />
                      <strong style={{ color: '#f2f0ea', fontSize: '0.96rem' }}>
                        {startingCamera ? 'Starting camera…' : cameraError ? 'Camera unavailable' : 'Camera is off'}
                      </strong>
                      {cameraError && <span style={{ fontSize: '0.82rem', maxWidth: 260 }}>{cameraError}</span>}
                      <button type="button" className="btn btn-primary btn-sm" disabled={startingCamera} onClick={() => void startCamera()}>
                        <Camera size={14} /> {startingCamera ? 'Opening…' : 'Turn on camera'}
                      </button>
                    </div>
                  )}
                  {settings.showGuides && cameraOn && (<><div className="framing-grid" /><div className="eyeline-bar" /></>)}
                  <div className="stage-hud-top">
                    <div className="row-gap">
                      <span className={`hud-pill tnum ${recording ? 'danger' : timerState}`}>
                        {recording && <span className="rec-dot" />}
                        {recording
                          ? `REC ${formatClock(recElapsedSec)}`
                          : (remaining !== null ? `${remaining < 0 ? '-' : ''}${formatClock(Math.abs(remaining))}` : formatClock(elapsedSec))}
                      </span>
                      {cameraOn && hasAudioTrack && (
                        <span className="hud-pill" aria-label="Microphone level">
                          <div className="audio-meter"><div ref={audioMeterFillRef} className="audio-meter-fill" style={{ width: '0%' }} /></div>
                        </span>
                      )}
                    </div>
                    <button type="button" className="hud-pill" onClick={() => setFullscreen((v) => !v)} aria-label="Toggle fullscreen" title="Fullscreen (F)">
                      {fullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
                    </button>
                  </div>
                </div>

                {settings.mode === 'split' && settings.showSlideCard && (slides.length > 1 || currentSlideImage) && (
                  <>
                    <div
                      className={`row-resizer ${draggingSplit === 'row' ? 'dragging' : ''}`}
                      role="separator"
                      aria-orientation="horizontal"
                      aria-label="Drag to resize camera height"
                      title="Drag to resize camera height"
                      onPointerDown={startRowResize}
                      onPointerMove={onRowResizeMove}
                      onPointerUp={stopResize}
                      onPointerCancel={stopResize}
                      onDoubleClick={() => setSettings((s) => ({ ...s, cameraHeightPct: 66 }))}
                    />
                    <div className="split-slide-panel" style={{ flex: 1 }}>
                      {currentSlideImage && <img src={currentSlideImage} alt={currentSlide.title} />}
                      <div className="row-between">
                        <div style={{ minWidth: 0 }}>
                          <div className="muted-tiny tnum">
                            Slide {currentSlide.index + 1} of {slides.length}
                            {currentSlideTargetSec > 0 && currentSlideElapsedSec !== null && (
                              <> · {currentSlideElapsedSec <= currentSlideTargetSec ? `${currentSlideTargetSec - currentSlideElapsedSec}s left` : `+${currentSlideElapsedSec - currentSlideTargetSec}s over`}</>
                            )}
                          </div>
                          <strong style={{ fontSize: '0.92rem', display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{currentSlide.title}</strong>
                        </div>
                        <div className="row-gap" style={{ flexWrap: 'nowrap', gap: 5 }}>
                          <button type="button" className="icon-btn" onClick={() => jumpToSlide(activeSlideIndex - 1)} disabled={activeSlideIndex <= 0} aria-label="Previous slide"><ChevronLeft size={15} /></button>
                          <button type="button" className="icon-btn" onClick={() => jumpToSlide(activeSlideIndex + 1)} disabled={activeSlideIndex >= slides.length - 1} aria-label="Next slide"><ChevronRight size={15} /></button>
                        </div>
                      </div>
                    </div>
                  </>
                )}
              </div>

              {countdown !== null && (
                <div
                  className="countdown-overlay tnum"
                  onClick={() => { setCountdown(null); setStatusMsg('Recording cancelled.'); }}
                  title="Click to cancel"
                >
                  {countdown}
                </div>
              )}

              {settings.mode === 'crawl' && (
                <div ref={crawlShellRef} className="prompter-crawl-shell" style={{ width: `${settings.overlayWidthPct}%`, background: `linear-gradient(to bottom, rgba(0,0,0,0) 0%, rgba(0,0,0,${(settings.overlayOpacity * 0.55).toFixed(2)}) 34%, rgba(0,0,0,${Math.min(0.92, settings.overlayOpacity + 0.16).toFixed(2)}) 100%)` }}>
                  <div className="crawl-fade-top" aria-hidden="true" />
                  <div className="crawl-plane" style={{ transform: `rotateX(${settings.crawlTiltDeg}deg)` }}>
                    <div ref={crawlTrackRef} className={`crawl-track script-measure ${settings.fontFamily === 'serif' ? 'is-serif' : ''} space-${settings.lineSpacing}`} style={{ color: settings.textColor === 'gold' ? 'var(--gold)' : '#f7f5f0', fontSize: `${settings.fontSize}px`, transform: `translate3d(0, ${Math.round(96 - crawlScrollPx)}px, 0)` }}>
                      {renderScriptBlocks('center')}
                    </div>
                  </div>
                </div>
              )}

              {settings.mode === 'captions' && (
                <div className={`prompter-captions-shell ${settings.fontFamily === 'serif' ? 'is-serif' : ''} space-${settings.lineSpacing}`} style={{ width: `${settings.overlayWidthPct}%`, background: `rgba(10,10,9,${settings.overlayOpacity.toFixed(2)})`, color: textCol, fontSize: `${settings.fontSize}px` }}>
                  <div className="caption-line active">{captionLines[activeCaptionIdx] ? renderWithCueTags(captionLines[activeCaptionIdx].text) : 'Add lines in the Script tab.'}</div>
                  {captionLines[activeCaptionIdx + 1] && <div className="caption-line next">{renderWithCueTags(captionLines[activeCaptionIdx + 1].text)}</div>}
                </div>
              )}

              {settings.mode === 'classic' && (
                <div
                  ref={scrollerRef}
                  className="prompter-classic-shell"
                  onScroll={handleNativeScroll}
                  style={{ width: `${Math.min(76, settings.overlayWidthPct)}%`, background: `rgba(10,10,9,${settings.overlayOpacity.toFixed(2)})` }}
                >
                  <div className={`script-measure ${settings.fontFamily === 'serif' ? 'is-serif' : ''} space-${settings.lineSpacing}`} style={{ color: textCol, fontSize: `${settings.fontSize}px` }}>
                    {renderScriptBlocks('left')}
                  </div>
                </div>
              )}
              {fullscreen && (
                <div className={`fs-controls ${fsIdle ? 'is-idle' : ''}`} role="toolbar" aria-label="Fullscreen controls">
                  <button type="button" className="btn btn-primary btn-sm" onClick={togglePlay}>
                    {playing ? <Pause size={14} /> : <Play size={14} />}
                    {playing ? 'Pause' : 'Play'}
                  </button>
                  <button type="button" className={`btn btn-sm btn-record ${recording ? 'is-recording' : ''}`} disabled={startingCamera} onClick={() => void startWithCountdown()}>
                    {recording ? <Square size={12} /> : <Circle size={12} fill="currentColor" />}
                    {recording ? formatClock(recElapsedSec) : 'Rec'}
                  </button>
                  <button type="button" className="icon-btn icon-btn-ghost" onClick={flagMoment} title="Flag moment (B)" aria-label="Flag moment">
                    <Flag size={14} />
                  </button>
                  <button type="button" className="icon-btn icon-btn-ghost" onClick={() => setSettings((s) => ({ ...s, wpm: Math.max(70, s.wpm - 10) }))} aria-label="Slower">−</button>
                  <span className="muted-tiny tnum" style={{ color: '#f2f0ea', minWidth: 52, textAlign: 'center' }}>{settings.wpm} wpm</span>
                  <button type="button" className="icon-btn icon-btn-ghost" onClick={() => setSettings((s) => ({ ...s, wpm: Math.min(260, s.wpm + 10) }))} aria-label="Faster">+</button>
                  <button type="button" className="icon-btn icon-btn-ghost" onClick={restart} title="Restart (R)" aria-label="Restart"><RotateCcw size={14} /></button>
                  <button type="button" className="icon-btn icon-btn-ghost" onClick={() => setFullscreen(false)} title="Exit fullscreen (Esc)" aria-label="Exit fullscreen"><Minimize2 size={14} /></button>
                </div>
              )}
            </div>

            <div className="control-bar">
              <div className="row-gap">
                <button type="button" className="btn btn-primary btn-lg" onClick={togglePlay}>
                  {playing ? <Pause size={16} /> : <Play size={16} />}
                  {playing ? 'Pause' : 'Play'}
                </button>
                <button type="button" className={`btn btn-record ${recording ? 'is-recording' : ''}`} disabled={startingCamera} onClick={() => void startWithCountdown()}>
                  {recording ? <Square size={14} /> : <Circle size={13} fill="currentColor" />}
                  {startingCamera
                    ? 'Starting…'
                    : countdown !== null
                      ? `Cancel (${countdown})`
                      : recording
                        ? `Stop · ${formatClock(recElapsedSec)}`
                        : 'Record'}
                </button>
                <button type="button" className="icon-btn icon-btn-ghost" onClick={flagMoment} title="Flag moment (B)" aria-label="Flag moment">
                  <Flag size={16} />
                </button>
                <button type="button" className="icon-btn icon-btn-ghost" onClick={restart} title="Restart (R)" aria-label="Restart">
                  <RotateCcw size={16} />
                </button>
              </div>

              <div className="row-gap" style={{ gap: 16 }}>
                <label className="control-slider">
                  <span>Speed</span>
                  <input type="range" min={70} max={260} step={1} value={settings.wpm} onChange={(e) => setSettings((s) => ({ ...s, wpm: Number(e.target.value) }))} />
                  <strong>{settings.wpm} wpm</strong>
                </label>
                <label className="control-slider">
                  <span>Text</span>
                  <input type="range" min={20} max={46} value={settings.fontSize} onChange={(e) => setSettings((s) => ({ ...s, fontSize: Number(e.target.value) }))} />
                  <strong>{settings.fontSize} px</strong>
                </label>
              </div>

              <div className="row-gap">
                {targetWpm && Math.abs(targetWpm - settings.wpm) > 10 && (
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() => setSettings((s) => ({ ...s, wpm: Math.max(70, Math.min(260, targetWpm)) }))}
                    title={`Match speed to finish in ${formatClock(activeScript.targetSeconds)}`}
                  >
                    Auto {targetWpm}
                  </button>
                )}
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => setSettings((s) => ({ ...s, mirrorVideo: !s.mirrorVideo }))} title="Mirror camera (M)">
                  <FlipHorizontal2 size={14} /> Mirror
                </button>
                <button type="button" className="btn btn-sm" onClick={() => { if (cameraOn) { if (recording) stopRecording(true); else stopCamera(); } else void startCamera(); }}>
                  {cameraOn ? <CameraOff size={14} /> : <Camera size={14} />}
                  {cameraOn ? 'Cam off' : 'Camera'}
                </button>
              </div>
            </div>
          </>
        )}

        {/* SCRIPT */}
        {tab === 'editor' && (
          <>
            {renderScriptPicker(
              <div className="row-gap">
                <label className="btn btn-sm" style={{ cursor: 'pointer' }}>
                  <FileUp size={13} /> Import .txt / .md
                  <input type="file" accept=".txt,.md,.markdown,text/plain,text/markdown" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void handleTextScriptImport(f); e.target.value = ''; }} />
                </label>
                <label className="btn btn-sm" style={{ cursor: 'pointer' }}>
                  <FileUp size={13} /> Import .pptx
                  <input type="file" accept=".pptx" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void handlePptxImport(f); e.target.value = ''; }} />
                </label>
                <button type="button" className="btn btn-sm" onClick={duplicateScript}>
                  <Copy size={13} /> Duplicate
                </button>
                <button type="button" className="btn btn-sm" onClick={() => downloadText(`${slugifyFilename(activeScript.title)}.md`, activeScript.content, 'text/markdown')}>
                  <Download size={13} /> .md
                </button>
                <button type="button" className="btn btn-sm" onClick={() => downloadText(`${slugifyFilename(activeScript.title)}.txt`, stripToPlainText(activeScript.content), 'text/plain')}>
                  <Download size={13} /> .txt
                </button>
                <button type="button" className="btn btn-sm" onClick={() => downloadText(`${slugifyFilename(activeScript.title)}.srt`, exportScriptToSrt(activeScript.content, settings.wpm), 'application/x-subrip')}>
                  <Download size={13} /> .srt
                </button>
                {scripts.length > 1 && (
                  <button type="button" className="icon-btn" onClick={() => deleteScript(activeScript.id)} aria-label="Delete script" title="Delete script">
                    <Trash2 size={14} />
                  </button>
                )}
              </div>,
            )}

            <div className="editor-grid">
              <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <input
                  className="title-input"
                  value={activeScript.title}
                  placeholder="Script title"
                  onChange={(e) => upsertScript({ ...activeScript, title: e.target.value })}
                />
                <div className="row-gap">
                  <select className="select" style={{ width: 'auto', minWidth: 160 }} value={activeScript.folder} onChange={(e) => upsertScript({ ...activeScript, folder: e.target.value as ScriptFolder })}>
                    {FOLDERS.map((f) => <option key={f}>{f}</option>)}
                  </select>
                  <select className="select" style={{ width: 'auto' }} value={activeScript.targetSeconds} onChange={(e) => upsertScript({ ...activeScript, targetSeconds: Number(e.target.value) })}>
                    <option value={0}>No timer</option><option value={30}>0:30 Elevator</option><option value={90}>1:30 STAR</option>
                    <option value={180}>3:00 3MT</option><option value={300}>5:00 Lightning</option><option value={600}>10:00 Talk</option><option value={1200}>20:00 Defense</option>
                  </select>
                </div>

                <div className="row-gap">
                  {CUE_PRESETS.map((c) => (
                    <button key={c} type="button" className="btn btn-sm btn-ghost" style={{ border: '1px solid var(--rule)' }} onClick={() => insertCue(` ${c} `)}>
                      {c}
                    </button>
                  ))}
                  <button type="button" className="btn btn-sm btn-ghost" style={{ border: '1px solid var(--rule)' }} onClick={() => insertCue('\n\n## Slide Title\n')}>
                    + Slide break
                  </button>
                </div>

                <textarea
                  ref={editorRef}
                  className="textarea editor-textarea"
                  value={activeScript.content}
                  placeholder="Write your script here. Start a new slide anytime with ## Slide Title."
                  onChange={(e) => upsertScript({ ...activeScript, content: e.target.value })}
                />

                <details>
                  <summary style={{ cursor: 'pointer', fontSize: '0.82rem', color: 'var(--muted)' }}>Find &amp; replace</summary>
                  <div className="row-gap" style={{ marginTop: 8 }}>
                    <input className="input" style={{ flex: 1 }} placeholder="Find…" value={findText} onChange={(e) => setFindText(e.target.value)} />
                    <input className="input" style={{ flex: 1 }} placeholder="Replace with…" value={replaceText} onChange={(e) => setReplaceText(e.target.value)} />
                    <button type="button" className="btn btn-sm" disabled={!findText} onClick={() => {
                      const prevContent = activeScript.content;
                      const pieces = prevContent.split(findText);
                      const count = pieces.length - 1;
                      if (count <= 0) { setStatusMsg(`No matches found for "${findText}".`); return; }
                      upsertScript({ ...activeScript, content: pieces.join(replaceText) });
                      showToast(`Replaced ${count} match${count === 1 ? '' : 'es'}.`, () => upsertScript({ ...activeScript, content: prevContent }));
                    }}>Replace all</button>
                  </div>
                </details>
              </div>

              <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div>
                  <div className="muted-tiny">Estimated read time</div>
                  <div className="tnum" style={{ fontSize: '2.1rem', fontWeight: 700, letterSpacing: '-0.02em' }}>{formatClock(estSeconds)}</div>
                  <div className="muted-tiny tnum">{readability.words} spoken words · {slides.length} slide{slides.length === 1 ? '' : 's'} · {readability.cueCount} cue{readability.cueCount === 1 ? '' : 's'}</div>
                </div>

                {targetWpm && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    style={{ alignSelf: 'flex-start' }}
                    onClick={() => setSettings((s) => ({ ...s, wpm: Math.max(70, Math.min(260, targetWpm)) }))}
                  >
                    Set speed to {targetWpm} wpm to hit {formatClock(activeScript.targetSeconds)}
                  </button>
                )}

                <div className="muted-tiny tnum" style={{ borderTop: '1px solid var(--rule)', paddingTop: 12 }}>
                  Slow (120): <strong>{formatClock(readability.est120Sec)}</strong><br />
                  Normal (145): <strong>{formatClock(readability.est145Sec)}</strong><br />
                  Fast (165): <strong>{formatClock(readability.est165Sec)}</strong>
                </div>

                <div style={{ borderTop: '1px solid var(--rule)', paddingTop: 12 }}>
                  <div style={{ fontSize: '0.84rem', fontWeight: 650, marginBottom: 6 }}>
                    Long sentences ({readability.longSentences.length})
                  </div>
                  {readability.longSentences.length === 0 ? (
                    <p className="muted-tiny" style={{ margin: 0 }}>Every sentence is short and easy to say in one breath.</p>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {readability.longSentences.slice(0, 5).map((ls, i) => (
                        <div key={i} className="muted-tiny" style={{ padding: '8px 10px', borderRadius: 9, background: 'var(--bg-subtle)' }}>
                          <strong style={{ color: 'var(--text)' }}>{ls.words} words:</strong> {ls.text.length > 100 ? `${ls.text.slice(0, 100)}…` : ls.text}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <button type="button" className="btn btn-primary" onClick={() => setTab('studio')}>
                  <Play size={15} /> Practice in Studio
                </button>
              </div>
            </div>
          </>
        )}

        {/* SLIDES */}
        {tab === 'slides' && (
          <>
            {renderScriptPicker(
              <div className="row-gap">
                {totalBudgetSec > 0 && (
                  <span className={`chip tnum ${activeScript.targetSeconds > 0 && totalBudgetSec > activeScript.targetSeconds ? 'warn' : ''}`}>
                    Budget: {formatClock(totalBudgetSec)}{activeScript.targetSeconds > 0 ? ` / ${formatClock(activeScript.targetSeconds)}` : ''}
                  </span>
                )}
                <label className="btn btn-sm" style={{ cursor: 'pointer' }}>
                  <FileUp size={13} /> Batch images
                  <input type="file" accept="image/*" multiple hidden onChange={(e) => { if (e.target.files?.length) handleBatchSlideImages(e.target.files); e.target.value = ''; }} />
                </label>
                <label className="btn btn-sm" style={{ cursor: 'pointer' }}>
                  <FileUp size={13} /> Import .pptx
                  <input type="file" accept=".pptx" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void handlePptxImport(f); e.target.value = ''; }} />
                </label>
                <button type="button" className="btn btn-sm" onClick={async () => {
                  const sheet = slides.map((s) => `Slide ${s.index + 1}: ${s.title} (~${estimateReadSeconds(s.spokenWordCount, settings.wpm)}s)\n${s.rawText}`).join('\n\n---\n\n');
                  try {
                    await navigator.clipboard.writeText(sheet);
                    setStatusMsg('Copied slide notes to clipboard.');
                  } catch {
                    setStatusMsg('Browser blocked clipboard access.');
                  }
                }}>
                  <Copy size={13} /> Copy notes
                </button>
                <button type="button" className="btn btn-primary btn-sm" onClick={() => mutateSlides([...slides.map((s) => ({ title: s.title, rawText: s.rawText })), { title: `Slide ${slides.length + 1}`, rawText: 'Write what you want to say on this slide.' }])}>
                  <Plus size={13} /> Add slide
                </button>
              </div>,
            )}

            <div className="slide-grid">
              {slides.map((sl, idx) => {
                const img = slideImages[`${activeScript.id}:${sl.index}`];
                const budgetVal = activeScript.slideTargets?.[String(idx)] ?? '';
                const moveSlides = (fromIdx: number, toIdx: number) => {
                  const arr = slides.map((s) => ({ title: s.title, rawText: s.rawText }));
                  const order = slides.map((_, i) => i);
                  const [moved] = arr.splice(fromIdx, 1);
                  const [movedOrder] = order.splice(fromIdx, 1);
                  arr.splice(toIdx, 0, moved);
                  order.splice(toIdx, 0, movedOrder);
                  const nextTargets = reorderSlideMeta(order);
                  mutateSlides(arr, nextTargets ?? null);
                };
                return (
                  <div
                    key={idx}
                    draggable={dragArmedIdx === idx}
                    onDragStart={() => setHeldSlideIdx(idx)}
                    onDragOver={(e) => { if (heldSlideIdx !== null) { e.preventDefault(); setOverSlideIdx(idx); } }}
                    onDragEnd={() => { setHeldSlideIdx(null); setOverSlideIdx(null); setDragArmedIdx(null); }}
                    onDrop={(e) => {
                      e.preventDefault();
                      if (heldSlideIdx !== null && heldSlideIdx !== idx) moveSlides(heldSlideIdx, idx);
                      setHeldSlideIdx(null);
                      setOverSlideIdx(null);
                      setDragArmedIdx(null);
                    }}
                    className={`card slide-card-drag ${heldSlideIdx === idx ? 'is-held' : ''} ${overSlideIdx === idx && heldSlideIdx !== idx ? 'is-over' : ''}`}
                    style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
                  >
                    <div className="row-between">
                      <span className="row-gap" style={{ gap: 6 }}>
                        <span
                          className="drag-grip"
                          title="Drag to reorder"
                          onPointerDown={() => setDragArmedIdx(idx)}
                          onPointerUp={() => setDragArmedIdx(null)}
                        >
                          <GripVertical size={14} />
                        </span>
                        <span className="chip tnum">Slide {idx + 1} · ~{estimateReadSeconds(sl.spokenWordCount, settings.wpm)}s</span>
                      </span>
                      <div className="row-gap" style={{ gap: 4 }}>
                        <button type="button" className="icon-btn icon-btn-ghost" style={{ width: 28, height: 28 }} disabled={idx === 0} onClick={() => moveSlides(idx, idx - 1)} aria-label="Move slide earlier"><ArrowUp size={13} /></button>
                        <button type="button" className="icon-btn icon-btn-ghost" style={{ width: 28, height: 28 }} disabled={idx === slides.length - 1} onClick={() => moveSlides(idx, idx + 1)} aria-label="Move slide later"><ArrowDown size={13} /></button>
                        {slides.length > 1 && (
                          <button
                            type="button"
                            className="icon-btn icon-btn-ghost"
                            style={{ width: 28, height: 28 }}
                            onClick={() => {
                              const prevSlides = slides.map((s) => ({ title: s.title, rawText: s.rawText }));
                              const prevTargets = activeScript.slideTargets ? { ...activeScript.slideTargets } : undefined;
                              const keptOrder = slides.map((_, i) => i).filter((i) => i !== idx);
                              const nextTargets = reorderSlideMeta(keptOrder);
                              mutateSlides(prevSlides.filter((_, j) => j !== idx), nextTargets ?? null);
                              showToast(`Removed slide ${idx + 1}`, () => mutateSlides(prevSlides, prevTargets ?? null));
                            }}
                            aria-label="Delete slide"
                          >
                            <Trash2 size={13} />
                          </button>
                        )}
                      </div>
                    </div>
                    {img && (
                      <div className="slide-img-wrap">
                        <img src={img} alt={sl.title} className="slide-card-img" />
                        <button type="button" className="slide-img-remove" onClick={() => removeSlideImage(sl.index)} aria-label={`Remove image for ${sl.title}`}>
                          <X size={13} />
                        </button>
                      </div>
                    )}
                    <input className="input" aria-label={`Slide ${idx + 1} title`} value={sl.title} onChange={(e) => {
                      const arr = slides.map((s) => ({ title: s.title, rawText: s.rawText }));
                      arr[idx].title = e.target.value;
                      mutateSlides(arr);
                    }} />
                    <textarea className="textarea" aria-label={`Slide ${idx + 1} script`} rows={5} value={sl.rawText} onChange={(e) => {
                      const arr = slides.map((s) => ({ title: s.title, rawText: s.rawText }));
                      arr[idx].rawText = e.target.value;
                      mutateSlides(arr);
                    }} />
                    <div className="row-between">
                      <label className="btn btn-sm btn-ghost" style={{ cursor: 'pointer', border: '1px solid var(--rule)' }}>
                        {img ? 'Change image' : '+ Slide image'}
                        <input type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) handleSlideImageUpload(sl.index, f); e.target.value = ''; }} />
                      </label>
                      <label className="row-gap muted-tiny" style={{ gap: 6 }}>
                        <span>Target (s)</span>
                        <input
                          type="number"
                          min={0}
                          max={3600}
                          className="input slide-budget-input tnum"
                          aria-label={`Target seconds for slide ${idx + 1}`}
                          placeholder="—"
                          value={budgetVal}
                          onChange={(e) => {
                            const raw = e.target.value;
                            const nextTargets = { ...(activeScript.slideTargets ?? {}) };
                            const num = Number(raw);
                            if (!raw || !Number.isFinite(num) || num <= 0) delete nextTargets[String(idx)];
                            else nextTargets[String(idx)] = Math.round(num);
                            upsertScript({ ...activeScript, slideTargets: Object.keys(nextTargets).length > 0 ? nextTargets : undefined });
                          }}
                        />
                      </label>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}

        {/* TAKES */}
        {tab === 'takes' && (
          <>
            <div className="kpi-grid">
              <div className="kpi-card"><div className="kpi-label">Logged takes</div><div className="kpi-value tnum">{filteredSessions.length}</div></div>
              <div className="kpi-card"><div className="kpi-label">Practice time</div><div className="kpi-value tnum">{formatClock(filteredSessions.reduce((s, r) => s + r.durationSec, 0))}</div></div>
              <div className="kpi-card"><div className="kpi-label">Average speed</div><div className="kpi-value tnum">{filteredSessions.length > 0 ? `${Math.round(filteredSessions.reduce((s, r) => s + r.wpm, 0) / filteredSessions.length)} wpm` : '—'}</div></div>
            </div>

            {sessionClips.length > 0 && (
              <div className="card">
                <h2 className="card-title">Saved videos</h2>
                <p className="muted-tiny" style={{ marginTop: 0 }}>
                  Videos stay on this device{settings.keepClipsLocal ? ' (kept across refreshes in browser storage)' : ' for this session only'}. Nothing uploads.
                </p>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {sessionClips.map((c) => (
                    <div key={c.id} className="banner">
                      <div>
                        <strong>{c.scriptTitle}</strong>
                        <div className="muted-tiny tnum">{c.createdAt} · {formatClock(c.durationSec)} · {formatBytes(c.sizeBytes)} · .{c.ext}{c.hasAudio ? '' : ' · video only'}{c.savedLocally ? ' · saved here' : ''}</div>
                      </div>
                      <div className="row-gap">
                        <button type="button" className="btn btn-sm" onClick={() => { setPreviewRate(1); setPreviewClip(c); }}>Play</button>
                        <a href={c.url} download={`${slugifyFilename(c.scriptTitle)}-${c.id}.${c.ext}`} className="btn btn-primary btn-sm"><Download size={13} /> Download</a>
                        <button type="button" className="icon-btn icon-btn-ghost" style={{ width: 28, height: 28 }} onClick={() => discardClip(c.id)} aria-label="Discard clip" title="Discard clip from memory">
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="card">
              <div className="row-between" style={{ marginBottom: 10 }}>
                <h2 className="card-title" style={{ margin: 0 }}>Practice log</h2>
                <div className="row-gap">
                  <select className="select" style={{ width: 'auto' }} value={takeFilter} onChange={(e) => setTakeFilter(e.target.value)}>
                    <option value="all">All scripts</option>
                    {scripts.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
                  </select>
                  <button type="button" className="btn btn-sm" onClick={() => {
                    const csv = ['date,script,duration_sec,target_sec,wpm,mode,note', ...filteredSessions.map((s) => `${s.dateIso},"${s.scriptTitle.replace(/"/g, '""')}",${s.durationSec},${s.targetSeconds},${s.wpm},${s.mode},"${s.note.replace(/"/g, '""')}"`)].join('\n');
                    downloadText('stage-rehearsals.csv', csv, 'text/csv');
                  }}><Download size={13} /> CSV</button>
                </div>
              </div>
              {filteredSessions.length === 0 ? (
                <p className="muted-tiny" style={{ margin: 0 }}>No takes logged yet. Record a run in Studio to see it here.</p>
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead><tr><th>Date</th><th>Script</th><th>Layout</th><th className="right">Length</th><th className="right">Speed</th><th>Note</th><th /></tr></thead>
                    <tbody>
                      {filteredSessions.map((ses) => (
                        <tr key={ses.id}>
                          <td className="tnum muted">{ses.dateIso.slice(0, 10)}</td>
                          <td><strong>{ses.scriptTitle}</strong></td>
                          <td><span className="chip">{ses.mode}</span></td>
                          <td className="right tnum">{formatClock(ses.durationSec)}</td>
                          <td className="right tnum">{ses.wpm} wpm</td>
                          <td><input className="input" style={{ padding: '5px 8px' }} value={ses.note} placeholder="Add note…" onChange={(e) => updateSession({ ...ses, note: e.target.value })} /></td>
                          <td className="right"><button type="button" className="icon-btn icon-btn-ghost" style={{ width: 28, height: 28 }} onClick={() => deleteSession(ses.id)} aria-label="Delete log entry"><Trash2 size={13} /></button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </>
        )}

        {/* SETTINGS */}
        {tab === 'settings' && (
          <div className="panel-grid">
            <div className="card">
              <h2 className="card-title">Reading</h2>
              <div className="setting-row">
                <span>Text size ({settings.fontSize} px)</span>
                <input type="range" min={20} max={46} value={settings.fontSize} onChange={(e) => setSettings((s) => ({ ...s, fontSize: Number(e.target.value) }))} />
              </div>
              <div className="setting-row">
                <span>Speed ({settings.wpm} wpm)</span>
                <input type="range" min={70} max={260} step={5} value={settings.wpm} onChange={(e) => setSettings((s) => ({ ...s, wpm: Number(e.target.value) }))} />
              </div>
              <div className="setting-row">
                <span>Text color</span>
                <div className="segmented">
                  <button type="button" className={settings.textColor === 'white' ? 'active' : ''} onClick={() => setSettings((s) => ({ ...s, textColor: 'white' }))}>White</button>
                  <button type="button" className={settings.textColor === 'gold' ? 'active' : ''} onClick={() => setSettings((s) => ({ ...s, textColor: 'gold' }))}>Gold</button>
                </div>
              </div>
              <div className="setting-row">
                <span>Font style</span>
                <div className="segmented">
                  <button type="button" className={settings.fontFamily === 'sans' ? 'active' : ''} onClick={() => setSettings((s) => ({ ...s, fontFamily: 'sans' }))}>Sans</button>
                  <button type="button" className={settings.fontFamily === 'serif' ? 'active' : ''} onClick={() => setSettings((s) => ({ ...s, fontFamily: 'serif' }))}>Serif</button>
                </div>
              </div>
              <div className="setting-row">
                <span>Line spacing</span>
                <div className="segmented">
                  <button type="button" className={settings.lineSpacing === 'cozy' ? 'active' : ''} onClick={() => setSettings((s) => ({ ...s, lineSpacing: 'cozy' }))}>Cozy</button>
                  <button type="button" className={settings.lineSpacing === 'normal' ? 'active' : ''} onClick={() => setSettings((s) => ({ ...s, lineSpacing: 'normal' }))}>Normal</button>
                  <button type="button" className={settings.lineSpacing === 'airy' ? 'active' : ''} onClick={() => setSettings((s) => ({ ...s, lineSpacing: 'airy' }))}>Airy</button>
                </div>
              </div>
              <div className="setting-row">
                <span>Camera side (Split mode)</span>
                <div className="segmented">
                  <button type="button" className={settings.cameraSide === 'left' ? 'active' : ''} onClick={() => setSettings((s) => ({ ...s, cameraSide: 'left' }))}>Left</button>
                  <button type="button" className={settings.cameraSide === 'right' ? 'active' : ''} onClick={() => setSettings((s) => ({ ...s, cameraSide: 'right' }))}>Right</button>
                </div>
              </div>
              <div className="setting-row">
                <span>Script / camera split ({settings.splitScriptPct}% / {100 - settings.splitScriptPct}%)</span>
                <input type="range" min={35} max={78} value={settings.splitScriptPct} onChange={(e) => setSettings((s) => ({ ...s, splitScriptPct: Number(e.target.value) }))} />
              </div>
              <div className="setting-row">
                <span>Show slide card below camera</span>
                <input type="checkbox" checked={settings.showSlideCard} onChange={(e) => setSettings((s) => ({ ...s, showSlideCard: e.target.checked }))} />
              </div>
              <div className="setting-row">
                <span>Star Wars tilt ({settings.crawlTiltDeg}°)</span>
                <input type="range" min={14} max={42} value={settings.crawlTiltDeg} onChange={(e) => setSettings((s) => ({ ...s, crawlTiltDeg: Number(e.target.value) }))} />
              </div>
              <div className="setting-row">
                <span>Overlay width ({settings.overlayWidthPct}%)</span>
                <input type="range" min={55} max={100} value={settings.overlayWidthPct} onChange={(e) => setSettings((s) => ({ ...s, overlayWidthPct: Number(e.target.value) }))} />
              </div>
              <div className="setting-row">
                <span>Camera height in Split ({settings.cameraHeightPct}%)</span>
                <input type="range" min={35} max={85} value={settings.cameraHeightPct} onChange={(e) => setSettings((s) => ({ ...s, cameraHeightPct: Number(e.target.value) }))} />
              </div>
              <div className="setting-row">
                <span>Overlay backdrop ({Math.round(settings.overlayOpacity * 100)}%)</span>
                <input type="range" min={0.2} max={0.95} step={0.05} value={settings.overlayOpacity} onChange={(e) => setSettings((s) => ({ ...s, overlayOpacity: Number(e.target.value) }))} />
              </div>
            </div>

            <div className="card">
              <h2 className="card-title">Camera &amp; Recording</h2>
              <div className="setting-row">
                <span>Mirror camera</span>
                <input type="checkbox" checked={settings.mirrorVideo} onChange={(e) => setSettings((s) => ({ ...s, mirrorVideo: e.target.checked }))} />
              </div>
              <div className="setting-row">
                <span>Show framing grid &amp; eye-line</span>
                <input type="checkbox" checked={settings.showGuides} onChange={(e) => setSettings((s) => ({ ...s, showGuides: e.target.checked }))} />
              </div>
              <div className="setting-row">
                <span>Countdown before recording</span>
                <select className="select" style={{ width: 'auto' }} value={settings.countdownSec} onChange={(e) => setSettings((s) => ({ ...s, countdownSec: Number(e.target.value) as 0 | 3 | 5 }))}>
                  <option value={0}>None</option><option value={3}>3 seconds</option><option value={5}>5 seconds</option>
                </select>
              </div>
              <div className="setting-row">
                <span>Burn captions into saved video</span>
                <input type="checkbox" checked={settings.burnCaptions} onChange={(e) => setSettings((s) => ({ ...s, burnCaptions: e.target.checked }))} />
              </div>
              <div className="setting-row">
                <span>Auto-pause at [PAUSE] cues</span>
                <input type="checkbox" checked={settings.autoPauseOnCue} onChange={(e) => setSettings((s) => ({ ...s, autoPauseOnCue: e.target.checked }))} />
              </div>
              <div className="setting-row">
                <span>Pause when I stop talking</span>
                <input type="checkbox" checked={settings.pauseOnSilence} onChange={(e) => setSettings((s) => ({ ...s, pauseOnSilence: e.target.checked }))} />
              </div>
              <div className="setting-row">
                <span>Keep recorded clips across refreshes</span>
                <input type="checkbox" checked={settings.keepClipsLocal} onChange={(e) => setSettings((s) => ({ ...s, keepClipsLocal: e.target.checked }))} />
              </div>
              {videoDevices.length > 0 && (
                <div className="setting-row">
                  <span>Camera</span>
                  <select className="select" disabled={recording} style={{ maxWidth: 220 }} value={selectedVideoId} onChange={(e) => { setSelectedVideoId(e.target.value); void startCamera(e.target.value, selectedAudioId); }}>
                    {videoDevices.map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || `Camera ${i + 1}`}</option>)}
                  </select>
                </div>
              )}
              {audioDevices.length > 0 && (
                <div className="setting-row">
                  <span>Microphone</span>
                  <select className="select" disabled={recording} style={{ maxWidth: 220 }} value={selectedAudioId} onChange={(e) => { setSelectedAudioId(e.target.value); void startCamera(selectedVideoId, e.target.value); }}>
                    {audioDevices.map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || `Mic ${i + 1}`}</option>)}
                  </select>
                </div>
              )}
              {recording && (videoDevices.length > 0 || audioDevices.length > 0) && (
                <p className="muted-tiny" style={{ margin: '6px 0 0' }}>Stop recording to switch camera or microphone.</p>
              )}
            </div>

            <div className="card">
              <h2 className="card-title">Backup &amp; Shortcuts</h2>
              <p className="muted-tiny" style={{ marginTop: 0 }}>
                Saved in this browser ({(storageBytes / 1024).toFixed(1)} KB). Videos never upload.
              </p>
              <div className="row-gap" style={{ marginBottom: 12 }}>
                <button type="button" className="btn btn-sm" onClick={() => downloadText('stage-backup.json', JSON.stringify(store, null, 2), 'application/json')}>
                  <Download size={13} /> Export backup
                </button>
                <label className="btn btn-sm" style={{ cursor: 'pointer' }}>
                  <FileUp size={13} /> Restore backup
                  <input
                    type="file"
                    accept=".json,application/json"
                    hidden
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      e.target.value = '';
                      if (!f) return;
                      try {
                        setRestoreMode('add');
                        setRestoreBackup(parseStageBackup(await f.text()));
                      } catch (err) {
                        setStatusMsg(err instanceof Error ? err.message : 'Could not read that backup.');
                      }
                    }}
                  />
                </label>
                {sessionClips.length > 0 && (
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    style={{ border: '1px solid var(--rule)' }}
                    onClick={() => {
                      sessionClips.forEach((c) => { try { URL.revokeObjectURL(c.url); } catch { /* ignore */ } });
                      setSessionClips([]);
                      setPreviewClip(null);
                      void clearAllClipRecords();
                      showToast('Cleared all saved video clips.');
                    }}
                  >
                    Clear clips
                  </button>
                )}
                <a href="/stage/documentation/" className="btn btn-sm">Documentation</a>
              </div>
              <p className="muted-tiny" style={{ marginBottom: 10 }}>
                <strong>Space</strong> play/pause · <strong>↑/↓</strong> speed · <strong>[ / ]</strong> text size · <strong>←/→</strong> slide · <strong>R</strong> restart · <strong>M</strong> mirror · <strong>F</strong> fullscreen · <strong>?</strong> shortcuts
              </p>
              <div className="row-gap">
                {codecSupport.map((c) => (
                  <span key={c.mime} className="chip">{c.ok ? '✓' : '×'} {c.mime.split(';')[0]}</span>
                ))}
              </div>
            </div>
          </div>
        )}
      </main>

      {draggingSplit && (
        <div className="resize-badge tnum">
          {draggingSplit === 'col'
            ? `Script ${settings.splitScriptPct}% · Camera ${100 - settings.splitScriptPct}%`
            : `Camera height ${settings.cameraHeightPct}%`}
        </div>
      )}

      {previewClip && (
        <div className="modal-backdrop" onClick={() => setPreviewClip(null)}>
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="preview-clip-title" onClick={(e) => e.stopPropagation()}>
            <div className="row-between" style={{ marginBottom: 12 }}>
              <div>
                <h2 id="preview-clip-title" className="card-title" style={{ margin: 0 }}>{previewClip.scriptTitle}</h2>
                <div className="muted-tiny tnum">{formatClock(previewClip.durationSec)} · {formatBytes(previewClip.sizeBytes)} · .{previewClip.ext}{previewClip.hasAudio ? '' : ' · video only (no mic)'}</div>
              </div>
              <button type="button" className="icon-btn" onClick={() => setPreviewClip(null)} aria-label="Close preview"><X size={15} /></button>
            </div>
            <video ref={previewVideoRef} src={previewClip.url} controls playsInline style={{ width: '100%', borderRadius: 12, background: '#000' }} />
            {previewClip.flags && previewClip.flags.length > 0 && (
              <div className="flag-chips" aria-label="Flagged moments">
                {previewClip.flags.map((flag, i) => (
                  <button
                    key={`${flag.sec}-${i}`}
                    type="button"
                    className="flag-chip tnum"
                    onClick={() => {
                      if (previewVideoRef.current) {
                        previewVideoRef.current.currentTime = Math.min(previewClip.durationSec, flag.sec);
                        void previewVideoRef.current.play().catch(() => undefined);
                      }
                    }}
                  >
                    <Flag size={11} /> {formatClock(flag.sec)} · {flag.slideTitle}
                  </button>
                ))}
              </div>
            )}
            <div className="row-between" style={{ marginTop: 12 }}>
              <div className="segmented" role="group" aria-label="Playback speed">
                {[1, 1.25, 1.5, 2].map((rate) => (
                  <button key={rate} type="button" aria-pressed={previewRate === rate} className={previewRate === rate ? 'active' : ''} onClick={() => setPreviewRate(rate)}>{rate}×</button>
                ))}
              </div>
              <div className="row-gap">
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => discardClip(previewClip.id)}>Discard</button>
                <a href={previewClip.url} download={`${slugifyFilename(previewClip.scriptTitle)}-${previewClip.id}.${previewClip.ext}`} className="btn btn-primary btn-sm"><Download size={14} /> Download .{previewClip.ext}</a>
              </div>
            </div>
          </div>
        </div>
      )}

      {showShortcuts && (
        <div className="modal-backdrop" onClick={() => setShowShortcuts(false)}>
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="shortcuts-title" style={{ maxWidth: 440 }} onClick={(e) => e.stopPropagation()}>
            <div className="row-between" style={{ marginBottom: 14 }}>
              <h2 id="shortcuts-title" className="card-title" style={{ margin: 0 }}>Keyboard shortcuts</h2>
              <button type="button" className="icon-btn" onClick={() => setShowShortcuts(false)} aria-label="Close shortcuts"><X size={15} /></button>
            </div>
            <div className="shortcut-grid">
              <kbd>Space</kbd><span>Play / pause scrolling</span>
              <kbd>↑ / ↓</kbd><span>Speed up / slow down (10 wpm)</span>
              <kbd>[ / ]</kbd><span>Smaller / larger text (2 px)</span>
              <kbd>← / →</kbd><span>Previous / next slide</span>
              <kbd>R</kbd><span>Restart script and timer</span>
              <kbd>B</kbd><span>Flag current moment</span>
              <kbd>M</kbd><span>Mirror camera preview</span>
              <kbd>F</kbd><span>Toggle fullscreen</span>
              <kbd>?</kbd><span>Show or hide shortcuts</span>
              <kbd>Esc</kbd><span>Exit fullscreen or close dialog</span>
            </div>
          </div>
        </div>
      )}

      {restoreBackup && (
        <div className="modal-backdrop" onClick={() => setRestoreBackup(null)}>
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="restore-backup-title" style={{ maxWidth: 460 }} onClick={(e) => e.stopPropagation()}>
            <div className="row-between" style={{ marginBottom: 10 }}>
              <h2 id="restore-backup-title" className="card-title" style={{ margin: 0 }}>Restore Stage backup</h2>
              <button type="button" className="icon-btn" onClick={() => setRestoreBackup(null)} aria-label="Close"><X size={15} /></button>
            </div>
            <p className="muted-tiny" style={{ marginTop: 0 }}>
              Found {restoreBackup.scripts} script{restoreBackup.scripts === 1 ? '' : 's'} and {restoreBackup.sessions} practice log{restoreBackup.sessions === 1 ? '' : 's'}
              {restoreBackup.skipped > 0 ? ` (${restoreBackup.skipped} unreadable item${restoreBackup.skipped === 1 ? '' : 's'} skipped)` : ''}.
            </p>
            <div className="segmented" style={{ marginBottom: 14 }}>
              <button type="button" aria-pressed={restoreMode === 'add'} className={restoreMode === 'add' ? 'active' : ''} onClick={() => setRestoreMode('add')}>Add missing &amp; newer</button>
              <button type="button" aria-pressed={restoreMode === 'replace'} className={restoreMode === 'replace' ? 'active' : ''} onClick={() => setRestoreMode('replace')}>Replace everything</button>
            </div>
            <div className="row-between">
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => setRestoreBackup(null)}>Cancel</button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => {
                  const { next, changed } = mergeStageBackup(storeRef.current, restoreBackup.store, restoreMode, clientIdRef.current);
                  persistStore(next);
                  for (const item of changed) pushSync(item.store, item.env);
                  const first = Object.values(next.scripts).find((env) => !env.deleted && env.data);
                  if (first) setActiveId(first.id);
                  restart();
                  setRestoreBackup(null);
                  showToast(restoreMode === 'replace' ? 'Replaced scripts and logs from backup.' : 'Restored backup entries.');
                }}
              >
                Restore
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="toast-area" role="status">
        {toast && (
          <div className="toast" key={toast.id}>
            <span>{toast.message}</span>
            {toast.undo && (
              <button type="button" onClick={() => { toast.undo!(); setToast(null); }}>Undo</button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
