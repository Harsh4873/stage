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
  FileText,
  FileUp,
  FlipHorizontal2,
  HelpCircle,
  History,
  Layers,
  Maximize2,
  Minimize2,
  Moon,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Settings2,
  Square,
  Sun,
  Trash2,
  Video,
  X,
} from 'lucide-react';
import {
  CUE_TAG_PATTERN,
  STARTER_SCRIPTS,
  analyzeScriptReadability,
  countSpokenWords,
  estimateReadSeconds,
  flattenCaptionLines,
  formatClock,
  importPptxToScript,
  rebuildMarkdownFromSlides,
  recommendedWpm,
  splitScriptIntoSlides,
} from './scriptParser';
import type {
  PrompterMode,
  PrompterSettings,
  RehearsalSession,
  ScriptDoc,
  ScriptFolder,
} from './types';
import { getOrCreateClientId, useStageSync, type VaultRecordEnvelope } from './vaultSync';

type StageTab = 'studio' | 'editor' | 'slides' | 'takes' | 'settings';

const TAB_DEFS: Array<[StageTab, string, typeof Video]> = [
  ['studio', 'Studio', Video],
  ['editor', 'Script & Cues', FileText],
  ['slides', 'Slides & Deck', Layers],
  ['takes', 'Takes & History', History],
  ['settings', 'Settings & Devices', Settings2],
];

const STORAGE_KEY = 'harsh-stage-vault-v1';
const SETTINGS_KEY = 'harsh-stage-settings-v2';
const FOLDERS: ScriptFolder[] = ['3MT / Talks', 'Presentations', 'Thesis Defense', 'Interview STAR', 'Quick Scripts'];
const CUE_PRESETS = ['[PAUSE]', '[SMILE]', '[ADVANCE]', '[SLOW]', '[BREATHE]', '[LOOK UP]'];

const DEFAULT_SETTINGS: PrompterSettings = {
  mode: 'split',
  wpm: 145,
  fontSize: 30,
  crawlTiltDeg: 22,
  overlayOpacity: 0.62,
  overlayWidthPct: 88,
  mirrorVideo: true,
  showGuides: true,
  showSlideCard: true,
  burnCaptions: false,
  countdownSec: 3,
  textColor: 'white',
};

type StageStore = Record<'scripts' | 'sessions' | 'meta', Record<string, VaultRecordEnvelope<Record<string, unknown>>>>;

interface SessionClip {
  id: string;
  scriptTitle: string;
  url: string;
  ext: string;
  durationSec: number;
  createdAt: string;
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

function loadSettings(): PrompterSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    return raw ? { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<PrompterSettings>) } : DEFAULT_SETTINGS;
  } catch { return DEFAULT_SETTINGS; }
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
  const parts: Array<{ type: 'text' | 'cue'; value: string }> = [];
  let lastIdx = 0;
  for (const match of text.matchAll(CUE_TAG_PATTERN)) {
    const idx = match.index ?? 0;
    if (idx > lastIdx) parts.push({ type: 'text', value: text.slice(lastIdx, idx) });
    parts.push({ type: 'cue', value: match[0].slice(1, -1).toUpperCase() });
    lastIdx = idx + match[0].length;
  }
  if (lastIdx < text.length) parts.push({ type: 'text', value: text.slice(lastIdx) });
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
  const [scrollPx, setScrollPx] = useState(0);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const [cameraOn, setCameraOn] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [videoDevices, setVideoDevices] = useState<MediaDeviceInfo[]>([]);
  const [audioDevices, setAudioDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedVideoId, setSelectedVideoId] = useState('');
  const [selectedAudioId, setSelectedAudioId] = useState('');
  const [audioLevel, setAudioLevel] = useState(0);
  const [recording, setRecording] = useState(false);
  const [previewClip, setPreviewClip] = useState<SessionClip | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const editorRef = useRef<HTMLTextAreaElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const burnRafRef = useRef<number | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const chimePlayedRef = useRef(false);

  const slides = useMemo(() => splitScriptIntoSlides(activeScript.content), [activeScript.content]);
  const captionLines = useMemo(() => flattenCaptionLines(slides), [slides]);
  const totalWords = useMemo(() => countSpokenWords(activeScript.content), [activeScript.content]);
  const readability = useMemo(() => analyzeScriptReadability(activeScript.content), [activeScript.content]);
  const estSeconds = useMemo(() => estimateReadSeconds(totalWords, settings.wpm), [totalWords, settings.wpm]);
  const targetWpm = useMemo(() => recommendedWpm(totalWords, activeScript.targetSeconds), [totalWords, activeScript.targetSeconds]);

  const progressFraction = useMemo(() => {
    const trackH = trackRef.current?.scrollHeight ?? 900;
    const maxScroll = Math.max(1, trackH - 120);
    return Math.min(1, Math.max(0, scrollPx / maxScroll));
  }, [scrollPx]);

  const paceDeltaSec = useMemo(() => {
    if (activeScript.targetSeconds <= 0 || elapsedSec < 3) return null;
    const expectedProgress = elapsedSec / activeScript.targetSeconds;
    return Math.round((progressFraction - expectedProgress) * activeScript.targetSeconds);
  }, [activeScript.targetSeconds, elapsedSec, progressFraction]);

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
    return Math.min(captionLines.length - 1, Math.floor(progressFraction * captionLines.length));
  }, [captionLines, elapsedSec, settings.mode, settings.wpm, progressFraction]);

  const activeSlideIndex = captionLines[activeCaptionIdx]?.slideIndex ?? 0;
  const currentSlide = slides[activeSlideIndex] ?? slides[0];
  const currentSlideImage = slideImages[`${activeScript.id}:${currentSlide.index}`];

  const activeCaptionRef = useRef('');
  activeCaptionRef.current = captionLines[activeCaptionIdx]?.text.replace(CUE_TAG_PATTERN, '').trim() ?? '';
  const mirrorRef = useRef(settings.mirrorVideo);
  mirrorRef.current = settings.mirrorVideo;

  const persistStore = useCallback((next: StageStore) => {
    storeRef.current = next;
    setStore(next);
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); } catch { setStatusMsg('Local storage full — export a JSON backup.'); }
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
  const sync = useStageSync(getLocalMap, applyRemote);

  const upsertScript = useCallback((docData: ScriptDoc) => {
    const stamped = { ...docData, updatedAtMs: Date.now() };
    const env = makeEnv(stamped.id, clientIdRef.current, stamped, stamped.updatedAtMs);
    persistStore({ ...storeRef.current, scripts: { ...storeRef.current.scripts, [stamped.id]: env } });
    void sync.pushRecord('scripts', env);
  }, [persistStore, sync]);

  const deleteScript = (id: string) => {
    if (scripts.length <= 1) return;
    const prev = storeRef.current.scripts[id];
    const tomb = makeTomb(id, clientIdRef.current, Math.max(Date.now(), (prev?.updatedAtMs ?? 0) + 1));
    persistStore({ ...storeRef.current, scripts: { ...storeRef.current.scripts, [id]: tomb } });
    void sync.pushRecord('scripts', tomb);
    const remaining = scripts.find((s) => s.id !== id);
    if (remaining) setActiveId(remaining.id);
  };

  const logRehearsal = useCallback((durationSec: number) => {
    if (durationSec < 3) return;
    const rec: RehearsalSession = {
      id: uid('ses'), scriptId: activeScript.id, scriptTitle: activeScript.title,
      dateIso: new Date().toISOString(), durationSec: Math.round(durationSec),
      targetSeconds: activeScript.targetSeconds, wpm: settings.wpm, mode: settings.mode, note: '',
    };
    const env = makeEnv(rec.id, clientIdRef.current, rec);
    persistStore({ ...storeRef.current, sessions: { ...storeRef.current.sessions, [rec.id]: env } });
    void sync.pushRecord('sessions', env);
  }, [activeScript, persistStore, settings.mode, settings.wpm, sync]);

  const updateSession = (rec: RehearsalSession) => {
    const env = makeEnv(rec.id, clientIdRef.current, rec);
    persistStore({ ...storeRef.current, sessions: { ...storeRef.current.sessions, [rec.id]: env } });
    void sync.pushRecord('sessions', env);
  };

  const deleteSession = (id: string) => {
    const prev = storeRef.current.sessions[id];
    const tomb = makeTomb(id, clientIdRef.current, Math.max(Date.now(), (prev?.updatedAtMs ?? 0) + 1));
    persistStore({ ...storeRef.current, sessions: { ...storeRef.current.sessions, [id]: tomb } });
    void sync.pushRecord('sessions', tomb);
  };

  const stopCamera = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setCameraOn(false);
    setAudioLevel(0);
  }, []);

  const startCamera = useCallback(async (vidId = selectedVideoId, audId = selectedAudioId) => {
    setCameraError(null);
    if (!navigator.mediaDevices?.getUserMedia) { setCameraError('Camera API unavailable in this browser.'); return; }
    try {
      stopCamera();
      const stream = await navigator.mediaDevices.getUserMedia({
        video: vidId ? { deviceId: { exact: vidId }, width: { ideal: 1280 }, height: { ideal: 720 } } : { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' },
        audio: audId ? { deviceId: { exact: audId } } : true,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => undefined);
      }
      setCameraOn(true);
      const devices = await navigator.mediaDevices.enumerateDevices();
      setVideoDevices(devices.filter((d) => d.kind === 'videoinput'));
      setAudioDevices(devices.filter((d) => d.kind === 'audioinput'));
    } catch (err) {
      setCameraError(err instanceof Error ? err.message : 'Camera permission was denied.');
      setCameraOn(false);
    }
  }, [selectedAudioId, selectedVideoId, stopCamera]);

  useEffect(() => () => stopCamera(), [stopCamera]);

  useEffect(() => {
    if (!cameraOn || !streamRef.current || streamRef.current.getAudioTracks().length === 0) return;
    let raf = 0;
    let ctx: AudioContext | null = null;
    try {
      ctx = new AudioContext();
      const src = ctx.createMediaStreamSource(streamRef.current);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      src.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);
      const tick = () => {
        analyser.getByteTimeDomainData(data);
        let peak = 0;
        for (let i = 0; i < data.length; i += 1) peak = Math.max(peak, Math.abs(data[i] - 128) / 128);
        setAudioLevel(Math.min(100, peak * 190));
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    } catch { /* meter optional */ }
    return () => { cancelAnimationFrame(raf); void ctx?.close(); };
  }, [cameraOn]);

  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    let raf = 0;
    const pxPerSec = settings.wpm * (settings.fontSize / 28) * 0.42;
    const frame = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      setScrollPx((p) => p + pxPerSec * dt);
      setElapsedSec((s) => s + dt);
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [playing, settings.wpm, settings.fontSize]);

  useEffect(() => {
    if (activeScript.targetSeconds > 0 && elapsedSec >= activeScript.targetSeconds && !chimePlayedRef.current) {
      chimePlayedRef.current = true;
      playEndChime();
    }
  }, [activeScript.targetSeconds, elapsedSec]);

  const restart = useCallback(() => {
    setPlaying(false);
    setScrollPx(0);
    setElapsedSec(0);
    chimePlayedRef.current = false;
  }, []);

  const jumpToSlide = useCallback((idx: number) => {
    const clamped = Math.max(0, Math.min(slides.length - 1, idx));
    const trackH = trackRef.current?.scrollHeight ?? 900;
    let wordsBefore = 0;
    for (let i = 0; i < clamped; i += 1) wordsBefore += slides[i].spokenWordCount;
    setScrollPx((wordsBefore / Math.max(1, totalWords)) * Math.max(0, trackH - 120));
    if (settings.mode === 'captions') setElapsedSec((wordsBefore / Math.max(1, settings.wpm)) * 60);
  }, [slides, totalWords, settings.mode, settings.wpm]);

  const beginRecordingNow = useCallback(() => {
    if (!streamRef.current) { setStatusMsg('Turn on your camera first to record video.'); return; }
    chunksRef.current = [];
    const mimeCandidates = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'];
    const mimeType = mimeCandidates.find((m) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m));
    const ext = mimeType?.includes('mp4') ? 'mp4' : 'webm';
    let recordStream: MediaStream = streamRef.current;

    if (settings.burnCaptions && videoRef.current) {
      const videoEl = videoRef.current;
      const canvas = document.createElement('canvas');
      canvas.width = videoEl.videoWidth || 1280;
      canvas.height = videoEl.videoHeight || 720;
      const ctx = canvas.getContext('2d');
      const drawLoop = () => {
        if (!ctx) return;
        ctx.save();
        if (mirrorRef.current) { ctx.translate(canvas.width, 0); ctx.scale(-1, 1); }
        ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
        ctx.restore();
        const caption = activeCaptionRef.current;
        if (caption) {
          const padX = 48;
          ctx.font = '700 32px "Avenir Next", Avenir, Helvetica, sans-serif';
          const words = caption.split(/\s+/);
          const lines: string[] = [];
          let cur = '';
          for (const w of words) {
            const test = cur ? `${cur} ${w}` : w;
            if (ctx.measureText(test).width > canvas.width - padX * 2.5 && cur) { lines.push(cur); cur = w; }
            else cur = test;
          }
          if (cur) lines.push(cur);
          const lineH = 42;
          const boxH = lines.length * lineH + 28;
          const boxY = canvas.height - boxH - 24;
          ctx.fillStyle = 'rgba(0,0,0,0.68)';
          ctx.fillRect(padX, boxY, canvas.width - padX * 2, boxH);
          ctx.fillStyle = settings.textColor === 'gold' ? '#f0c954' : '#ffffff';
          ctx.textAlign = 'center';
          lines.forEach((ln, i) => ctx.fillText(ln, canvas.width / 2, boxY + 42 + i * lineH));
        }
        burnRafRef.current = requestAnimationFrame(drawLoop);
      };
      burnRafRef.current = requestAnimationFrame(drawLoop);
      const canvasStream = canvas.captureStream(30);
      streamRef.current.getAudioTracks().forEach((t) => canvasStream.addTrack(t));
      recordStream = canvasStream;
    }

    const recorder = mimeType ? new MediaRecorder(recordStream, { mimeType }) : new MediaRecorder(recordStream);
    const startMs = Date.now();
    recorder.ondataavailable = (ev) => { if (ev.data.size > 0) chunksRef.current.push(ev.data); };
    recorder.onstop = () => {
      if (burnRafRef.current) { cancelAnimationFrame(burnRafRef.current); burnRafRef.current = null; }
      const dur = (Date.now() - startMs) / 1000;
      const blob = new Blob(chunksRef.current, { type: mimeType || 'video/webm' });
      const clip: SessionClip = { id: uid('clip'), scriptTitle: activeScript.title, url: URL.createObjectURL(blob), ext, durationSec: dur, createdAt: new Date().toLocaleTimeString() };
      setSessionClips((prev) => [clip, ...prev]);
      setPreviewClip(clip);
      logRehearsal(dur);
    };
    recorder.start(250);
    recorderRef.current = recorder;
    setRecording(true);
    setPlaying(true);
  }, [activeScript.title, logRehearsal, settings.burnCaptions, settings.textColor]);

  const startWithCountdown = () => {
    if (recording) { recorderRef.current?.stop(); setRecording(false); setPlaying(false); return; }
    if (!cameraOn) { setStatusMsg('Turn on your camera first to record a video take.'); return; }
    restart();
    if (settings.countdownSec === 0) beginRecordingNow();
    else setCountdown(settings.countdownSec);
  };

  useEffect(() => {
    if (countdown === null) return;
    if (countdown === 0) { setCountdown(null); beginRecordingNow(); return; }
    const id = window.setTimeout(() => setCountdown((c) => (c !== null ? c - 1 : null)), 1000);
    return () => window.clearTimeout(id);
  }, [countdown, beginRecordingNow]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (tab !== 'studio') return;
      if (e.code === 'Space') { e.preventDefault(); setPlaying((p) => !p); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setSettings((s) => ({ ...s, wpm: Math.min(260, s.wpm + 10) })); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); setSettings((s) => ({ ...s, wpm: Math.max(70, s.wpm - 10) })); }
      else if (e.key === 'ArrowRight') jumpToSlide(activeSlideIndex + 1);
      else if (e.key === 'ArrowLeft') jumpToSlide(activeSlideIndex - 1);
      else if (e.key.toLowerCase() === 'r') restart();
      else if (e.key.toLowerCase() === 'm') setSettings((s) => ({ ...s, mirrorVideo: !s.mirrorVideo }));
      else if (e.key.toLowerCase() === 'f') setFullscreen((v) => !v);
      else if (e.key === 'Escape' && fullscreen) setFullscreen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeSlideIndex, fullscreen, jumpToSlide, restart, tab]);

  const handlePptxImport = async (file: File) => {
    try {
      const parsed = await importPptxToScript(file);
      const docData: ScriptDoc = { id: uid('scr'), title: parsed.title, folder: 'Presentations', targetSeconds: 180, content: parsed.markdown, updatedAtMs: Date.now() };
      upsertScript(docData);
      setActiveId(docData.id);
      setStatusMsg(`Imported ${parsed.slideCount} slides from ${file.name}.`);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Could not parse PPTX file.');
    }
  };

  const handleSlideImageUpload = (slideIdx: number, file: File) => {
    const reader = new FileReader();
    reader.onload = () => setSlideImages((prev) => ({ ...prev, [`${activeScript.id}:${slideIdx}`]: String(reader.result ?? '') }));
    reader.readAsDataURL(file);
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

  const mutateSlides = (next: Array<{ title: string; rawText: string }>) => {
    upsertScript({ ...activeScript, content: rebuildMarkdownFromSlides(next) });
  };

  const toggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem('harsh-theme', next); } catch { /* ignore */ }
  };

  const remaining = activeScript.targetSeconds > 0 ? activeScript.targetSeconds - elapsedSec : null;
  const timerState = remaining === null ? '' : remaining <= 10 ? 'danger' : remaining <= 30 ? 'warn' : '';
  const textCol = settings.textColor === 'gold' ? 'var(--gold)' : '#f7f5f0';

  const handleWheelScrub = (e: React.WheelEvent) => {
    const trackH = trackRef.current?.scrollHeight ?? 900;
    setScrollPx((prev) => Math.max(0, Math.min(Math.max(0, trackH - 120), prev + e.deltaY * 0.85)));
  };

  const renderScriptBlocks = (align: 'left' | 'center') => (
    <>
      {slides.map((sl) => (
        <div key={sl.index} className={`script-slide-block ${sl.index === activeSlideIndex ? 'active-slide' : ''}`} style={{ textAlign: align }} onClick={() => jumpToSlide(sl.index)}>
          <div className="crawl-slide-head" style={{ textAlign: align }}>Slide {sl.index + 1} · {sl.title}</div>
          {sl.lines.map((line, li) => <p key={li} style={{ margin: '0 0 18px' }}>{renderWithCueTags(line)}</p>)}
        </div>
      ))}
      <div style={{ height: 320 }} />
    </>
  );

  const filteredSessions = useMemo(() => (takeFilter === 'all' ? sessions : sessions.filter((s) => s.scriptId === takeFilter)), [sessions, takeFilter]);
  const codecSupport = useMemo(() => {
    if (typeof MediaRecorder === 'undefined') return [];
    return ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'].map((m) => ({ mime: m, ok: MediaRecorder.isTypeSupported(m) }));
  }, []);
  const storageBytes = useMemo(() => { try { return new Blob([JSON.stringify(store)]).size; } catch { return 0; } }, [store]);

  return (
    <div>
      <header className="topbar">
        <div className="brand-group">
          <div className="brand-mark" aria-hidden="true"><Camera size={17} /></div>
          <div>
            <h1 className="brand-title">Stage</h1>
            <p className="brand-sub">Split Call teleprompter, slides, 3MT pacing & video takes</p>
          </div>
          <a href="/apps/" className="back-apps">Apps</a>
          <a href="/stage/documentation/" className="back-apps"><HelpCircle size={13} style={{ verticalAlign: 'text-bottom', marginRight: 4 }} />Help</a>
        </div>

        <div className="row-gap">
          <div className="segmented" role="group" aria-label="Prompter mode">
            {([['split', 'Split Call'], ['crawl', 'Star Wars Crawl'], ['captions', 'Captions'], ['classic', 'Overlay']] as Array<[PrompterMode, string]>).map(([m, label]) => (
              <button key={m} type="button" className={settings.mode === m ? 'active' : ''} onClick={() => setSettings((s) => ({ ...s, mode: m }))}>{label}</button>
            ))}
          </div>
          <button type="button" className="sync-badge" onClick={() => (sync.user ? void sync.signOut() : void sync.signIn())}>
            <span className={`sync-dot ${sync.status}`} />
            {sync.user ? <Cloud size={13} /> : <CloudOff size={13} />}
            <span>{sync.status === 'synced' ? 'Synced' : sync.status === 'syncing' ? 'Syncing…' : sync.user ? 'Vault' : 'Sign in'}</span>
          </button>
          <button type="button" className="icon-btn" onClick={toggleTheme} aria-label="Toggle theme">
            {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
          </button>
        </div>
      </header>

      <nav className="tabs" aria-label="Stage sections">
        {TAB_DEFS.map(([id, label, Icon]) => (
          <button key={id} type="button" className={`tab ${tab === id ? 'active' : ''}`} onClick={() => setTab(id)}>
            <Icon size={15} /> {label}
          </button>
        ))}
      </nav>

      <div className="workspace">
        <aside className="sidebar">
          <div className="row-between">
            <strong style={{ fontSize: '0.88rem' }}>Scripts ({scripts.length})</strong>
            <div className="row-gap">
              <label className="btn btn-sm" style={{ cursor: 'pointer' }} title="Import PPTX slide notes">
                <FileUp size={13} /> PPTX
                <input type="file" accept=".pptx" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void handlePptxImport(f); e.target.value = ''; }} />
              </label>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => {
                const created: ScriptDoc = { id: uid('scr'), title: 'Untitled Script', folder: 'Presentations', targetSeconds: 180, content: '## Slide 1: Opening\nWrite your opening lines here. [PAUSE]\n\n## Slide 2: Main Point\nAdd your key message here.', updatedAtMs: Date.now() };
                upsertScript(created);
                setActiveId(created.id);
                restart();
              }}><Plus size={13} /> New</button>
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
            {scripts.map((s) => (
              <button key={s.id} type="button" className={`script-item ${s.id === activeScript.id ? 'active' : ''}`} onClick={() => { setActiveId(s.id); restart(); }}>
                <strong style={{ fontSize: '0.85rem' }}>{s.title}</strong>
                <span className="muted-tiny">{s.folder} · {countSpokenWords(s.content)} words{s.targetSeconds > 0 ? ` · ${formatClock(s.targetSeconds)}` : ''}</span>
              </button>
            ))}
          </div>

          <hr style={{ border: 0, borderTop: '1px solid var(--rule)', margin: '6px 0' }} />
          <div>
            <strong style={{ fontSize: '0.84rem' }}>Slide outline ({slides.length})</strong>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8 }}>
              {slides.map((sl) => (
                <button key={sl.index} type="button" className={`script-item ${sl.index === activeSlideIndex ? 'active' : ''}`} onClick={() => { jumpToSlide(sl.index); if (tab !== 'studio' && tab !== 'slides') setTab('studio'); }}>
                  <div className="row-between"><span style={{ fontSize: '0.8rem', fontWeight: 600 }}>{sl.title}</span><span className="muted-tiny tnum">{estimateReadSeconds(sl.spokenWordCount, settings.wpm)}s</span></div>
                  <span className="muted-tiny">{sl.spokenWordCount} words</span>
                </button>
              ))}
            </div>
          </div>
        </aside>

        <main className="studio-main">
          {statusMsg && (
            <div className="banner" style={{ borderColor: 'var(--crimson)' }}>
              <span>{statusMsg}</span>
              <button type="button" className="icon-btn" style={{ width: 26, height: 26 }} onClick={() => setStatusMsg(null)}><X size={13} /></button>
            </div>
          )}

          {/* TAB 1: STUDIO */}
          {tab === 'studio' && (
            <>
              <div className={`stage-viewport mode-${settings.mode} ${fullscreen ? 'fullscreen' : ''}`}>
                {settings.mode === 'split' && (
                  <div className="split-script-pane" onWheel={handleWheelScrub}>
                    <div className="split-script-header">
                      <span className="chip tnum">Slide {currentSlide.index + 1} / {slides.length} · {currentSlide.title}</span>
                      <div className="row-gap">
                        {paceDeltaSec !== null && (
                          <span className="chip tnum" style={{ color: Math.abs(paceDeltaSec) <= 8 ? 'var(--emerald)' : 'var(--gold)' }}>
                            {Math.abs(paceDeltaSec) <= 8 ? 'On pace' : paceDeltaSec > 0 ? `+${paceDeltaSec}s ahead` : `${Math.abs(paceDeltaSec)}s behind`}
                          </span>
                        )}
                        <span className="muted-tiny">Scroll or click slide</span>
                      </div>
                    </div>
                    <div className="split-reading-band" aria-hidden="true" />
                    <div className="split-script-scroll">
                      <div ref={trackRef} className="split-script-track" style={{ color: textCol, fontSize: `${settings.fontSize}px`, transform: `translateY(${Math.round(112 - scrollPx)}px)` }}>
                        {renderScriptBlocks('left')}
                      </div>
                    </div>
                    <div className="split-progress-bar" aria-hidden="true"><div style={{ width: `${Math.round(progressFraction * 100)}%` }} /></div>
                  </div>
                )}

                <div className="stage-right-column">
                  <div className="camera-box">
                    <video ref={videoRef} playsInline muted autoPlay className={`camera-video ${settings.mirrorVideo ? 'mirrored' : ''}`} style={{ opacity: cameraOn ? 1 : 0 }} />
                    {!cameraOn && (
                      <div className="camera-fallback">
                        <CameraOff size={30} />
                        <strong style={{ color: '#f0eee8' }}>{cameraError ? 'Camera unavailable' : 'Camera is off'}</strong>
                        <span style={{ fontSize: '0.82rem', maxWidth: 280 }}>{cameraError ?? 'Enable your camera to see yourself on the right while reading.'}</span>
                        <button type="button" className="btn btn-primary btn-sm" onClick={() => void startCamera()}><Camera size={14} /> Enable Camera & Mic</button>
                      </div>
                    )}
                    {settings.showGuides && cameraOn && (<><div className="framing-grid" /><div className="eyeline-bar" /></>)}
                    <div className="stage-hud-top">
                      <div className="row-gap">
                        <span className={`hud-pill tnum ${timerState}`}>
                          {recording && <span className="rec-dot" />}
                          {remaining !== null ? `${remaining < 0 ? '-' : ''}${formatClock(Math.abs(remaining))}` : formatClock(elapsedSec)}
                        </span>
                        <span className="hud-pill tnum">{settings.wpm} WPM</span>
                        {cameraOn && <span className="hud-pill"><div className="audio-meter"><div className="audio-meter-fill" style={{ width: `${audioLevel}%` }} /></div></span>}
                      </div>
                      <button type="button" className="hud-pill" onClick={() => setFullscreen((v) => !v)} title="Fullscreen (F)">{fullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}</button>
                    </div>
                  </div>
                  {settings.mode === 'split' && settings.showSlideCard && (
                    <div className="split-slide-panel">
                      {currentSlideImage && <img src={currentSlideImage} alt={currentSlide.title} />}
                      <div className="row-between">
                        <div style={{ minWidth: 0 }}><div className="muted-tiny">Current slide ({currentSlide.index + 1} of {slides.length})</div><strong style={{ fontSize: '0.92rem' }}>{currentSlide.title}</strong></div>
                        <div className="row-gap" style={{ flexWrap: 'nowrap' }}>
                          <button type="button" className="icon-btn" onClick={() => jumpToSlide(activeSlideIndex - 1)}><ChevronLeft size={14} /></button>
                          <button type="button" className="icon-btn" onClick={() => jumpToSlide(activeSlideIndex + 1)}><ChevronRight size={14} /></button>
                        </div>
                      </div>
                      <div className="muted-tiny tnum">{currentSlide.spokenWordCount} words · ~{estimateReadSeconds(currentSlide.spokenWordCount, settings.wpm)}s · total {formatClock(estSeconds)}</div>
                    </div>
                  )}
                </div>

                {countdown !== null && <div className="countdown-overlay tnum">{countdown}</div>}

                {settings.mode === 'crawl' && (
                  <div className="prompter-crawl-shell" onWheel={handleWheelScrub} style={{ width: `${settings.overlayWidthPct}%`, background: `linear-gradient(to bottom, rgba(0,0,0,0) 0%, rgba(0,0,0,${(settings.overlayOpacity * 0.55).toFixed(2)}) 34%, rgba(0,0,0,${Math.min(0.92, settings.overlayOpacity + 0.16).toFixed(2)}) 100%)` }}>
                    <div className="crawl-fade-top" aria-hidden="true" />
                    <div className="crawl-plane" style={{ transform: `rotateX(${settings.crawlTiltDeg}deg)` }}>
                      <div ref={trackRef} className="crawl-track" style={{ color: settings.textColor === 'gold' ? 'var(--gold)' : '#f7f5f0', fontSize: `${settings.fontSize}px`, transform: `translate3d(0, ${Math.round(92 - scrollPx)}px, 0)` }}>
                        {renderScriptBlocks('center')}
                      </div>
                    </div>
                  </div>
                )}

                {settings.mode === 'captions' && (
                  <div className="prompter-captions-shell" style={{ width: `${settings.overlayWidthPct}%`, background: `rgba(8,8,7,${settings.overlayOpacity.toFixed(2)})`, color: textCol, fontSize: `${settings.fontSize}px` }}>
                    {activeCaptionIdx > 0 && <div className="caption-line past">{renderWithCueTags(captionLines[activeCaptionIdx - 1].text)}</div>}
                    <div className="caption-line active">{captionLines[activeCaptionIdx] ? renderWithCueTags(captionLines[activeCaptionIdx].text) : 'Add script lines in Script & Cues.'}</div>
                    {captionLines[activeCaptionIdx + 1] && <div className="caption-line next">{renderWithCueTags(captionLines[activeCaptionIdx + 1].text)}</div>}
                  </div>
                )}

                {settings.mode === 'classic' && (
                  <div className="prompter-classic-shell" onWheel={handleWheelScrub} style={{ width: `${Math.min(78, settings.overlayWidthPct)}%`, background: `rgba(8,8,7,${settings.overlayOpacity.toFixed(2)})` }}>
                    <div ref={trackRef} className="classic-track" style={{ color: textCol, fontSize: `${settings.fontSize}px`, transform: `translateY(${Math.round(120 - scrollPx)}px)` }}>
                      {renderScriptBlocks('left')}
                    </div>
                  </div>
                )}
              </div>

              <div className="control-bar">
                <div className="row-gap">
                  <button type="button" className="btn btn-primary" onClick={() => setPlaying((p) => !p)}>{playing ? <Pause size={15} /> : <Play size={15} />}{playing ? 'Pause' : 'Play'}</button>
                  <button type="button" className="btn btn-record" onClick={startWithCountdown}>{recording ? <Square size={14} /> : <Circle size={14} fill="currentColor" />}{recording ? 'Stop Take' : 'Record'}</button>
                  <button type="button" className="icon-btn" onClick={restart} title="Restart (R)"><RotateCcw size={15} /></button>
                  <button type="button" className="icon-btn" onClick={() => jumpToSlide(activeSlideIndex - 1)}><ChevronLeft size={15} /></button>
                  <span className="chip tnum">Slide {currentSlide.index + 1}/{slides.length}</span>
                  <button type="button" className="icon-btn" onClick={() => jumpToSlide(activeSlideIndex + 1)}><ChevronRight size={15} /></button>
                </div>
                <div className="row-gap">
                  <span className="muted-tiny">WPM</span>
                  <input type="range" min={70} max={260} step={5} value={settings.wpm} style={{ width: 96, accentColor: 'var(--crimson)' }} onChange={(e) => setSettings((s) => ({ ...s, wpm: Number(e.target.value) }))} />
                  <span className="muted-tiny">Size</span>
                  <input type="range" min={18} max={44} value={settings.fontSize} style={{ width: 84, accentColor: 'var(--crimson)' }} onChange={(e) => setSettings((s) => ({ ...s, fontSize: Number(e.target.value) }))} />
                  <button type="button" className="btn btn-sm" onClick={() => (cameraOn ? stopCamera() : void startCamera())}>{cameraOn ? <CameraOff size={14} /> : <Camera size={14} />}{cameraOn ? 'Off' : 'Camera'}</button>
                  <button type="button" className="btn btn-sm" onClick={() => setSettings((s) => ({ ...s, mirrorVideo: !s.mirrorVideo }))}><FlipHorizontal2 size={14} /></button>
                  {targetWpm && <button type="button" className="btn btn-sm" onClick={() => setSettings((s) => ({ ...s, wpm: Math.max(70, Math.min(260, targetWpm)) }))}>Match {targetWpm}</button>}
                </div>
              </div>
            </>
          )}

          {/* TAB 2: SCRIPT & CUES EDITOR */}
          {tab === 'editor' && (
            <div className="panel-grid" style={{ gridTemplateColumns: 'minmax(0, 1.6fr) minmax(260px, 1fr)' }}>
              <div className="card">
                <div className="row-between" style={{ marginBottom: 8 }}>
                  <input className="input" style={{ fontWeight: 700, flex: 1 }} value={activeScript.title} onChange={(e) => upsertScript({ ...activeScript, title: e.target.value })} />
                  <button type="button" className="btn btn-sm" onClick={() => downloadText(`${activeScript.title.replace(/\s+/g, '_')}.md`, activeScript.content, 'text/markdown')}><Download size={13} /> .md</button>
                  {scripts.length > 1 && <button type="button" className="icon-btn" onClick={() => deleteScript(activeScript.id)}><Trash2 size={14} /></button>}
                </div>
                <div className="row-gap" style={{ marginBottom: 8 }}>
                  <select className="select" style={{ flex: 1 }} value={activeScript.folder} onChange={(e) => upsertScript({ ...activeScript, folder: e.target.value as ScriptFolder })}>
                    {FOLDERS.map((f) => <option key={f}>{f}</option>)}
                  </select>
                  <select className="select" style={{ width: 'auto' }} value={activeScript.targetSeconds} onChange={(e) => upsertScript({ ...activeScript, targetSeconds: Number(e.target.value) })}>
                    <option value={0}>Free timer</option><option value={30}>0:30 Elevator</option><option value={90}>1:30 STAR</option>
                    <option value={180}>3:00 3MT</option><option value={300}>5:00 Lightning</option><option value={600}>10:00 Talk</option><option value={1200}>20:00 Defense</option>
                  </select>
                </div>
                <div className="row-gap" style={{ marginBottom: 8 }}>
                  {CUE_PRESETS.map((c) => <button key={c} type="button" className="btn btn-sm" onClick={() => insertCue(` ${c} `)}>{c}</button>)}
                  <button type="button" className="btn btn-sm" onClick={() => insertCue('\n\n---\n\n## Slide Title\n')}>+ Slide break</button>
                </div>
                <textarea ref={editorRef} className="textarea" rows={16} value={activeScript.content} onChange={(e) => upsertScript({ ...activeScript, content: e.target.value })} />
                <div className="row-gap" style={{ marginTop: 10 }}>
                  <input className="input" style={{ flex: 1 }} placeholder="Find…" value={findText} onChange={(e) => setFindText(e.target.value)} />
                  <input className="input" style={{ flex: 1 }} placeholder="Replace with…" value={replaceText} onChange={(e) => setReplaceText(e.target.value)} />
                  <button type="button" className="btn btn-sm" disabled={!findText} onClick={() => { upsertScript({ ...activeScript, content: activeScript.content.split(findText).join(replaceText) }); setStatusMsg('Replaced matches.'); }}>Replace all</button>
                </div>
              </div>

              <div className="card">
                <h2 className="card-title">Speaking Readability & Timing</h2>
                <div className="kpi-grid" style={{ marginBottom: 12 }}>
                  <div className="kpi-card"><div className="kpi-label">Spoken words</div><div className="kpi-value tnum">{readability.words}</div></div>
                  <div className="kpi-card"><div className="kpi-label">Cue tags</div><div className="kpi-value tnum">{readability.cueCount}</div></div>
                  <div className="kpi-card"><div className="kpi-label">Avg words/sent</div><div className="kpi-value tnum">{readability.avgWordsPerSentence}</div></div>
                </div>
                <div className="banner" style={{ marginBottom: 12 }}>
                  <span>Pace estimates:</span>
                  <span className="tnum"><strong>120</strong> {formatClock(readability.est120Sec)} · <strong>145</strong> {formatClock(readability.est145Sec)} · <strong>165</strong> {formatClock(readability.est165Sec)}</span>
                </div>
                <h3 style={{ fontSize: '0.86rem', margin: '10px 0 6px' }}>Long sentences (&gt;28 words): {readability.longSentences.length}</h3>
                {readability.longSentences.length === 0 ? <p className="muted-tiny">Nice — every sentence fits comfortably in one breath.</p> : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {readability.longSentences.slice(0, 6).map((ls, i) => (
                      <div key={i} className="banner" style={{ fontSize: '0.79rem' }}><span>{ls.text.slice(0, 95)}…</span><span className="chip">{ls.words}w</span></div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 3: SLIDES & DECK */}
          {tab === 'slides' && (
            <div className="card">
              <div className="row-between" style={{ marginBottom: 12 }}>
                <div>
                  <h2 className="card-title" style={{ margin: 0 }}>Slides & Deck ({slides.length})</h2>
                  <p className="muted-tiny" style={{ margin: 0 }}>Reorder slides, attach local slide images, edit notes, or import a .pptx deck</p>
                </div>
                <div className="row-gap">
                  <label className="btn btn-sm" style={{ cursor: 'pointer' }}>
                    <FileUp size={13} /> Import .pptx
                    <input type="file" accept=".pptx" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void handlePptxImport(f); e.target.value = ''; }} />
                  </label>
                  <button type="button" className="btn btn-sm" onClick={() => {
                    const sheet = slides.map((s) => `Slide ${s.index + 1}: ${s.title} (~${estimateReadSeconds(s.spokenWordCount, settings.wpm)}s, ${s.spokenWordCount}w)\n${s.rawText}`).join('\n\n---\n\n');
                    void navigator.clipboard?.writeText(sheet);
                    setStatusMsg('Copied timing sheet to clipboard.');
                  }}><Copy size={13} /> Copy sheet</button>
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => mutateSlides([...slides.map((s) => ({ title: s.title, rawText: s.rawText })), { title: `Slide ${slides.length + 1}`, rawText: 'Add speaker notes for this slide.' }])}><Plus size={13} /> Add slide</button>
                </div>
              </div>
              <div className="slide-grid">
                {slides.map((sl, idx) => {
                  const img = slideImages[`${activeScript.id}:${sl.index}`];
                  return (
                    <div key={idx} className="card" style={{ background: 'var(--bg-subtle)', display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <div className="row-between">
                        <span className="chip tnum">Slide {idx + 1} · ~{estimateReadSeconds(sl.spokenWordCount, settings.wpm)}s</span>
                        <div className="row-gap">
                          <button type="button" className="icon-btn" style={{ width: 26, height: 26 }} disabled={idx === 0} onClick={() => {
                            const arr = slides.map((s) => ({ title: s.title, rawText: s.rawText }));
                            [arr[idx - 1], arr[idx]] = [arr[idx], arr[idx - 1]];
                            mutateSlides(arr);
                          }}><ArrowUp size={12} /></button>
                          <button type="button" className="icon-btn" style={{ width: 26, height: 26 }} disabled={idx === slides.length - 1} onClick={() => {
                            const arr = slides.map((s) => ({ title: s.title, rawText: s.rawText }));
                            [arr[idx], arr[idx + 1]] = [arr[idx + 1], arr[idx]];
                            mutateSlides(arr);
                          }}><ArrowDown size={12} /></button>
                          {slides.length > 1 && <button type="button" className="icon-btn" style={{ width: 26, height: 26 }} onClick={() => mutateSlides(slides.filter((_, j) => j !== idx).map((s) => ({ title: s.title, rawText: s.rawText })))}><Trash2 size={12} /></button>}
                        </div>
                      </div>
                      {img && <img src={img} alt={sl.title} className="slide-card-img" />}
                      <input className="input" value={sl.title} onChange={(e) => {
                        const arr = slides.map((s) => ({ title: s.title, rawText: s.rawText }));
                        arr[idx].title = e.target.value;
                        mutateSlides(arr);
                      }} />
                      <textarea className="textarea" rows={4} value={sl.rawText} onChange={(e) => {
                        const arr = slides.map((s) => ({ title: s.title, rawText: s.rawText }));
                        arr[idx].rawText = e.target.value;
                        mutateSlides(arr);
                      }} />
                      <label className="btn btn-sm" style={{ cursor: 'pointer', alignSelf: 'flex-start' }}>
                        {img ? 'Change slide image' : '+ Attach slide image'}
                        <input type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) handleSlideImageUpload(sl.index, f); e.target.value = ''; }} />
                      </label>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* TAB 4: TAKES & HISTORY */}
          {tab === 'takes' && (
            <>
              <div className="kpi-grid">
                <div className="kpi-card"><div className="kpi-label">Logged takes</div><div className="kpi-value tnum">{sessions.length}</div></div>
                <div className="kpi-card"><div className="kpi-label">Total practice time</div><div className="kpi-value tnum">{formatClock(sessions.reduce((s, r) => s + r.durationSec, 0))}</div></div>
                <div className="kpi-card"><div className="kpi-label">Avg WPM</div><div className="kpi-value tnum">{sessions.length > 0 ? Math.round(sessions.reduce((s, r) => s + r.wpm, 0) / sessions.length) : '—'}</div></div>
                <div className="kpi-card"><div className="kpi-label">Clips in memory</div><div className="kpi-value tnum">{sessionClips.length}</div></div>
              </div>

              {sessionClips.length > 0 && (
                <div className="card">
                  <h2 className="card-title">Recorded Video Clips (this session only — download to keep)</h2>
                  <div className="row-gap">
                    {sessionClips.map((c) => (
                      <div key={c.id} className="banner" style={{ gap: 12 }}>
                        <div><strong>{c.scriptTitle}</strong><div className="muted-tiny tnum">{c.createdAt} · {formatClock(c.durationSec)} · .{c.ext}</div></div>
                        <div className="row-gap">
                          <button type="button" className="btn btn-sm" onClick={() => setPreviewClip(c)}>Play</button>
                          <a href={c.url} download={`stage-take-${c.id}.${c.ext}`} className="btn btn-primary btn-sm"><Download size={12} /> Save</a>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="card">
                <div className="row-between" style={{ marginBottom: 10 }}>
                  <h2 className="card-title" style={{ margin: 0 }}>Rehearsal Log</h2>
                  <div className="row-gap">
                    <select className="select" style={{ width: 'auto' }} value={takeFilter} onChange={(e) => setTakeFilter(e.target.value)}>
                      <option value="all">All scripts</option>
                      {scripts.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
                    </select>
                    <button type="button" className="btn btn-sm" onClick={() => {
                      const csv = ['date,script,duration_sec,target_sec,wpm,mode,note', ...sessions.map((s) => `${s.dateIso},"${s.scriptTitle.replace(/"/g, '""')}",${s.durationSec},${s.targetSeconds},${s.wpm},${s.mode},"${s.note.replace(/"/g, '""')}"`)].join('\n');
                      downloadText('stage-rehearsals.csv', csv, 'text/csv');
                    }}><Download size={13} /> CSV</button>
                  </div>
                </div>
                {filteredSessions.length === 0 ? <p className="muted-tiny">No rehearsal takes logged yet. Record a take in Studio.</p> : (
                  <div className="table-wrap">
                    <table>
                      <thead><tr><th>Date</th><th>Script</th><th>Mode</th><th className="right">Duration</th><th className="right">WPM</th><th>Note</th><th /></tr></thead>
                      <tbody>
                        {filteredSessions.map((ses) => (
                          <tr key={ses.id}>
                            <td className="tnum muted">{ses.dateIso.slice(0, 10)}</td>
                            <td><strong>{ses.scriptTitle}</strong></td>
                            <td><span className="chip">{ses.mode}</span></td>
                            <td className="right tnum">{formatClock(ses.durationSec)}{ses.targetSeconds > 0 ? ` / ${formatClock(ses.targetSeconds)}` : ''}</td>
                            <td className="right tnum">{ses.wpm}</td>
                            <td><input className="input" style={{ padding: '4px 7px' }} value={ses.note} placeholder="Add note…" onChange={(e) => updateSession({ ...ses, note: e.target.value })} /></td>
                            <td className="right"><button type="button" className="icon-btn" style={{ width: 26, height: 26 }} onClick={() => deleteSession(ses.id)}><Trash2 size={12} /></button></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}

          {/* TAB 5: SETTINGS & DEVICES */}
          {tab === 'settings' && (
            <div className="panel-grid">
              <div className="card">
                <h2 className="card-title">Prompter Defaults</h2>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
                  <div className="slider-row"><span>Speed ({settings.wpm} WPM)</span><input type="range" min={70} max={260} step={5} value={settings.wpm} onChange={(e) => setSettings((s) => ({ ...s, wpm: Number(e.target.value) }))} /></div>
                  <div className="slider-row"><span>Font size ({settings.fontSize}px)</span><input type="range" min={18} max={44} value={settings.fontSize} onChange={(e) => setSettings((s) => ({ ...s, fontSize: Number(e.target.value) }))} /></div>
                  <div className="slider-row"><span>Star Wars tilt ({settings.crawlTiltDeg}°)</span><input type="range" min={14} max={42} value={settings.crawlTiltDeg} onChange={(e) => setSettings((s) => ({ ...s, crawlTiltDeg: Number(e.target.value) }))} /></div>
                  <div className="slider-row"><span>Overlay backdrop ({Math.round(settings.overlayOpacity * 100)}%)</span><input type="range" min={0.2} max={0.95} step={0.05} value={settings.overlayOpacity} onChange={(e) => setSettings((s) => ({ ...s, overlayOpacity: Number(e.target.value) }))} /></div>
                  <div className="slider-row"><span>Overlay width ({settings.overlayWidthPct}%)</span><input type="range" min={50} max={100} value={settings.overlayWidthPct} onChange={(e) => setSettings((s) => ({ ...s, overlayWidthPct: Number(e.target.value) }))} /></div>
                  <div className="row-gap">
                    <button type="button" className="btn btn-sm" onClick={() => setSettings((s) => ({ ...s, textColor: s.textColor === 'gold' ? 'white' : 'gold' }))}>Text: {settings.textColor === 'gold' ? 'Gold' : 'White'}</button>
                    <button type="button" className="btn btn-sm" onClick={() => setSettings((s) => ({ ...s, showGuides: !s.showGuides }))}>Guides: {settings.showGuides ? 'On' : 'Off'}</button>
                    <button type="button" className="btn btn-sm" onClick={() => setSettings((s) => ({ ...s, showSlideCard: !s.showSlideCard }))}>Slide card: {settings.showSlideCard ? 'On' : 'Off'}</button>
                    <button type="button" className="btn btn-sm" onClick={() => setSettings((s) => ({ ...s, burnCaptions: !s.burnCaptions }))}>Export: {settings.burnCaptions ? 'Burn captions' : 'Clean video'}</button>
                  </div>
                  <div className="row-gap">
                    <label className="muted-tiny">Countdown:</label>
                    <select className="select" style={{ width: 'auto' }} value={settings.countdownSec} onChange={(e) => setSettings((s) => ({ ...s, countdownSec: Number(e.target.value) as 0 | 3 | 5 }))}>
                      <option value={0}>None</option><option value={3}>3 sec</option><option value={5}>5 sec</option>
                    </select>
                  </div>
                </div>
              </div>

              <div className="card">
                <h2 className="card-title">Devices, Codecs & Storage</h2>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {videoDevices.length > 0 && (
                    <select className="select" value={selectedVideoId} onChange={(e) => { setSelectedVideoId(e.target.value); void startCamera(e.target.value, selectedAudioId); }}>
                      {videoDevices.map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || `Camera ${i + 1}`}</option>)}
                    </select>
                  )}
                  {audioDevices.length > 0 && (
                    <select className="select" value={selectedAudioId} onChange={(e) => { setSelectedAudioId(e.target.value); void startCamera(selectedVideoId, e.target.value); }}>
                      {audioDevices.map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || `Mic ${i + 1}`}</option>)}
                    </select>
                  )}
                  <div className="banner"><span>Local storage used</span><strong className="tnum">{(storageBytes / 1024).toFixed(1)} KB</strong></div>
                  <div className="row-gap">
                    {codecSupport.map((c) => <span key={c.mime} className="chip">{c.ok ? '✓' : '×'} {c.mime.split(';')[0]} {c.mime.split('=')[1] ?? ''}</span>)}
                  </div>
                  <div className="row-gap" style={{ marginTop: 6 }}>
                    <button type="button" className="btn btn-sm" onClick={() => downloadText('stage-backup.json', JSON.stringify(store, null, 2), 'application/json')}><Download size={13} /> Export JSON</button>
                    <a href="/stage/documentation/" className="btn btn-sm"><HelpCircle size={13} /> Documentation</a>
                  </div>
                  <p className="muted-tiny">Shortcuts (Studio): <strong>Space</strong> play/pause · <strong>↑/↓</strong> WPM · <strong>←/→</strong> slide · <strong>R</strong> restart · <strong>M</strong> mirror · <strong>F</strong> fullscreen.</p>
                </div>
              </div>
            </div>
          )}
        </main>
      </div>

      {previewClip && (
        <div className="modal-backdrop" onClick={() => setPreviewClip(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="row-between" style={{ marginBottom: 12 }}>
              <h2 className="card-title" style={{ margin: 0 }}>{previewClip.scriptTitle} ({formatClock(previewClip.durationSec)})</h2>
              <button type="button" className="icon-btn" onClick={() => setPreviewClip(null)}><X size={15} /></button>
            </div>
            <video src={previewClip.url} controls style={{ width: '100%', borderRadius: 12, background: '#000' }} />
            <div className="row-between" style={{ marginTop: 12 }}>
              <span className="muted-tiny">Kept in memory for this session — download to save permanently.</span>
              <a href={previewClip.url} download={`stage-take-${previewClip.id}.${previewClip.ext}`} className="btn btn-primary"><Download size={14} /> Download .{previewClip.ext}</a>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
