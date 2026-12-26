import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  CameraOff,
  ChevronLeft,
  ChevronRight,
  Circle,
  Cloud,
  CloudOff,
  Download,
  FileUp,
  FlipHorizontal2,
  Maximize2,
  Minimize2,
  Moon,
  Pause,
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
  countSpokenWords,
  estimateReadSeconds,
  flattenCaptionLines,
  formatClock,
  importPptxToScript,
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
import {
  getOrCreateClientId,
  useStageSync,
  type VaultRecordEnvelope,
} from './vaultSync';

const STORAGE_KEY = 'harsh-stage-vault-v1';
const SETTINGS_KEY = 'harsh-stage-settings-v2';
const FOLDERS: ScriptFolder[] = ['3MT / Talks', 'Presentations', 'Thesis Defense', 'Interview STAR', 'Quick Scripts'];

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
  for (const s of STARTER_SCRIPTS) {
    empty.scripts[s.id] = makeEnv(s.id, clientId, s, 1);
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as StageStore;
    if (parsed && parsed.scripts) {
      return {
        scripts: parsed.scripts,
        sessions: parsed.sessions ?? {},
        meta: parsed.meta ?? {},
      };
    }
  } catch {
    // ignore invalid cache
  }
  return empty;
}

function loadSettings(): PrompterSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    return { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<PrompterSettings>) };
  } catch {
    return DEFAULT_SETTINGS;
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
    osc.start();
    osc.stop(ctx.currentTime + 0.55);
  } catch {
    // audio optional
  }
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
  return parts.map((p, i) =>
    p.type === 'cue' ? <span key={i} className="cue-pill">{p.value}</span> : <span key={i}>{p.value}</span>,
  );
}

export function App() {
  const clientIdRef = useRef(getOrCreateClientId('harsh-stage-client-id-v1'));
  const [store, setStore] = useState<StageStore>(() => loadStore(clientIdRef.current));
  const storeRef = useRef(store);
  storeRef.current = store;

  const [settings, setSettings] = useState<PrompterSettings>(loadSettings);
  const [theme, setTheme] = useState<'dark' | 'light'>(() =>
    document.documentElement.dataset.theme === 'light' ? 'light' : 'dark',
  );
  const [fullscreen, setFullscreen] = useState(false);

  const scripts = useMemo(() => {
    const out: ScriptDoc[] = [];
    for (const env of Object.values(store.scripts)) {
      if (!env.deleted && env.data) out.push(env.data as unknown as ScriptDoc);
    }
    return out.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  }, [store.scripts]);

  const sessions = useMemo(() => {
    const out: RehearsalSession[] = [];
    for (const env of Object.values(store.sessions)) {
      if (!env.deleted && env.data) out.push(env.data as unknown as RehearsalSession);
    }
    return out.sort((a, b) => b.dateIso.localeCompare(a.dateIso));
  }, [store.sessions]);

  const [activeId, setActiveId] = useState<string>(() => scripts[0]?.id ?? STARTER_SCRIPTS[0].id);
  const activeScript = useMemo(
    () => scripts.find((s) => s.id === activeId) ?? scripts[0] ?? STARTER_SCRIPTS[0],
    [scripts, activeId],
  );

  // Local-only slide image previews keyed by `${scriptId}:${slideIndex}`
  const [slideImages, setSlideImages] = useState<Record<string, string>>({});

  // Playback & scrolling state
  const [playing, setPlaying] = useState(false);
  const [scrollPx, setScrollPx] = useState(0);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // Camera & recording state
  const [cameraOn, setCameraOn] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [videoDevices, setVideoDevices] = useState<MediaDeviceInfo[]>([]);
  const [audioDevices, setAudioDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedVideoId, setSelectedVideoId] = useState<string>('');
  const [selectedAudioId, setSelectedAudioId] = useState<string>('');
  const [audioLevel, setAudioLevel] = useState(0);
  const [recording, setRecording] = useState(false);
  const [recordedTake, setRecordedTake] = useState<{ url: string; ext: string; durationSec: number } | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const burnRafRef = useRef<number | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const chimePlayedRef = useRef(false);

  const slides = useMemo(() => splitScriptIntoSlides(activeScript.content), [activeScript.content]);
  const captionLines = useMemo(() => flattenCaptionLines(slides), [slides]);
  const totalWords = useMemo(() => countSpokenWords(activeScript.content), [activeScript.content]);
  const estSeconds = useMemo(() => estimateReadSeconds(totalWords, settings.wpm), [totalWords, settings.wpm]);
  const targetWpm = useMemo(() => recommendedWpm(totalWords, activeScript.targetSeconds), [totalWords, activeScript.targetSeconds]);

  const progressFraction = useMemo(() => {
    const trackH = trackRef.current?.scrollHeight ?? 900;
    const maxScroll = Math.max(1, trackH - 120);
    return Math.min(1, Math.max(0, scrollPx / maxScroll));
  }, [scrollPx]);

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

  // Refs for burn-in canvas recording loop
  const activeCaptionRef = useRef('');
  activeCaptionRef.current = captionLines[activeCaptionIdx]?.text.replace(CUE_TAG_PATTERN, '').trim() ?? '';
  const mirrorRef = useRef(settings.mirrorVideo);
  mirrorRef.current = settings.mirrorVideo;

  const persistStore = useCallback((next: StageStore) => {
    storeRef.current = next;
    setStore(next);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      setStatusMsg('Local storage full — export or delete old entries.');
    }
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      // ignore
    }
  }, [settings]);

  const getLocalMap = useCallback((name: string) => {
    const m = storeRef.current[name as keyof StageStore] ?? {};
    return new Map(Object.entries(m));
  }, []);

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
    if (durationSec < 5) return;
    const rec: RehearsalSession = {
      id: uid('ses'),
      scriptId: activeScript.id,
      scriptTitle: activeScript.title,
      dateIso: new Date().toISOString(),
      durationSec: Math.round(durationSec),
      targetSeconds: activeScript.targetSeconds,
      wpm: settings.wpm,
      mode: settings.mode,
      note: '',
    };
    const env = makeEnv(rec.id, clientIdRef.current, rec);
    persistStore({ ...storeRef.current, sessions: { ...storeRef.current.sessions, [rec.id]: env } });
    void sync.pushRecord('sessions', env);
  }, [activeScript, persistStore, settings.mode, settings.wpm, sync]);

  // Camera lifecycle
  const stopCamera = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setCameraOn(false);
    setAudioLevel(0);
  }, []);

  const startCamera = useCallback(async (vidId = selectedVideoId, audId = selectedAudioId) => {
    setCameraError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError('Camera API is unavailable in this browser.');
      return;
    }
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

  // Audio level meter
  useEffect(() => {
    if (!cameraOn || !streamRef.current) return;
    const audioTracks = streamRef.current.getAudioTracks();
    if (audioTracks.length === 0) return;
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
        for (let i = 0; i < data.length; i += 1) {
          peak = Math.max(peak, Math.abs(data[i] - 128) / 128);
        }
        setAudioLevel(Math.min(100, peak * 190));
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    } catch {
      // meter optional
    }
    return () => {
      cancelAnimationFrame(raf);
      void ctx?.close();
    };
  }, [cameraOn]);

  // Smooth scrolling + elapsed clock loop
  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    let raf = 0;
    // Map WPM to comfortable pixels/sec (~0.32 px/s per WPM scaled with font size)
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

  // 3MT / target timer end chime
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
    const totalW = Math.max(1, totalWords);
    let wordsBefore = 0;
    for (let i = 0; i < clamped; i += 1) wordsBefore += slides[i].spokenWordCount;
    setScrollPx((wordsBefore / totalW) * Math.max(0, trackH - 120));
    if (settings.mode === 'captions') {
      setElapsedSec((wordsBefore / Math.max(1, settings.wpm)) * 60);
    }
  }, [slides, totalWords, settings.mode, settings.wpm]);

  const beginRecordingNow = useCallback(() => {
    if (!streamRef.current) {
      setStatusMsg('Turn on the camera first to record video.');
      return;
    }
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
        if (mirrorRef.current) {
          ctx.translate(canvas.width, 0);
          ctx.scale(-1, 1);
        }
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
            if (ctx.measureText(test).width > canvas.width - padX * 2.5 && cur) {
              lines.push(cur);
              cur = w;
            } else {
              cur = test;
            }
          }
          if (cur) lines.push(cur);
          const lineH = 42;
          const boxH = lines.length * lineH + 28;
          const boxY = canvas.height - boxH - 24;
          ctx.fillStyle = 'rgba(0, 0, 0, 0.68)';
          ctx.fillRect(padX, boxY, canvas.width - padX * 2, boxH);
          ctx.fillStyle = settings.textColor === 'gold' ? '#f0c954' : '#ffffff';
          ctx.textAlign = 'center';
          lines.forEach((ln, i) => {
            ctx.fillText(ln, canvas.width / 2, boxY + 42 + i * lineH);
          });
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
    recorder.ondataavailable = (ev) => {
      if (ev.data.size > 0) chunksRef.current.push(ev.data);
    };
    recorder.onstop = () => {
      if (burnRafRef.current) {
        cancelAnimationFrame(burnRafRef.current);
        burnRafRef.current = null;
      }
      const dur = (Date.now() - startMs) / 1000;
      const blob = new Blob(chunksRef.current, { type: mimeType || 'video/webm' });
      const url = URL.createObjectURL(blob);
      setRecordedTake({ url, ext, durationSec: dur });
      logRehearsal(dur);
    };
    recorder.start(250);
    recorderRef.current = recorder;
    setRecording(true);
    setPlaying(true);
  }, [logRehearsal, settings.burnCaptions, settings.textColor]);

  const startWithCountdown = () => {
    if (recording) {
      recorderRef.current?.stop();
      setRecording(false);
      setPlaying(false);
      return;
    }
    if (!cameraOn) {
      setStatusMsg('Turn on your camera to record a video take.');
      return;
    }
    restart();
    if (settings.countdownSec === 0) {
      beginRecordingNow();
      return;
    }
    setCountdown(settings.countdownSec);
  };

  useEffect(() => {
    if (countdown === null) return;
    if (countdown === 0) {
      setCountdown(null);
      beginRecordingNow();
      return;
    }
    const id = window.setTimeout(() => setCountdown((c) => (c !== null ? c - 1 : null)), 1000);
    return () => window.clearTimeout(id);
  }, [countdown, beginRecordingNow]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.code === 'Space') {
        e.preventDefault();
        setPlaying((p) => !p);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSettings((s) => ({ ...s, wpm: Math.min(260, s.wpm + 10) }));
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSettings((s) => ({ ...s, wpm: Math.max(70, s.wpm - 10) }));
      } else if (e.key === 'ArrowRight') {
        jumpToSlide(activeSlideIndex + 1);
      } else if (e.key === 'ArrowLeft') {
        jumpToSlide(activeSlideIndex - 1);
      } else if (e.key.toLowerCase() === 'r') {
        restart();
      } else if (e.key.toLowerCase() === 'm') {
        setSettings((s) => ({ ...s, mirrorVideo: !s.mirrorVideo }));
      } else if (e.key.toLowerCase() === 'f') {
        setFullscreen((v) => !v);
      } else if (e.key === 'Escape' && fullscreen) {
        setFullscreen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeSlideIndex, fullscreen, jumpToSlide, restart]);

  const handlePptxImport = async (file: File) => {
    try {
      const parsed = await importPptxToScript(file);
      const docData: ScriptDoc = {
        id: uid('scr'),
        title: parsed.title,
        folder: 'Presentations',
        targetSeconds: 180,
        content: parsed.markdown,
        updatedAtMs: Date.now(),
      };
      upsertScript(docData);
      setActiveId(docData.id);
      setStatusMsg(`Imported ${parsed.slideCount} slides from ${file.name}.`);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Could not parse PPTX file.');
    }
  };

  const handleSlideImageUpload = (slideIdx: number, file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      setSlideImages((prev) => ({
        ...prev,
        [`${activeScript.id}:${slideIdx}`]: String(reader.result ?? ''),
      }));
    };
    reader.readAsDataURL(file);
  };

  const toggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem('harsh-theme', next);
    } catch {
      // ignore
    }
  };

  const remaining = activeScript.targetSeconds > 0 ? activeScript.targetSeconds - elapsedSec : null;
  const timerState = remaining === null ? '' : remaining <= 10 ? 'danger' : remaining <= 30 ? 'warn' : '';
  const textCol = settings.textColor === 'gold' ? 'var(--gold)' : '#f7f5f0';

  const handleWheelScrub = (e: React.WheelEvent) => {
    const trackH = trackRef.current?.scrollHeight ?? 900;
    const maxScroll = Math.max(0, trackH - 120);
    setScrollPx((prev) => Math.max(0, Math.min(maxScroll, prev + e.deltaY * 0.85)));
  };

  const renderScriptBlocks = (align: 'left' | 'center') => (
    <>
      {slides.map((sl) => (
        <div
          key={sl.index}
          className={`script-slide-block ${sl.index === activeSlideIndex ? 'active-slide' : ''}`}
          style={{ textAlign: align }}
          onClick={() => jumpToSlide(sl.index)}
        >
          <div className="crawl-slide-head" style={{ textAlign: align }}>
            Slide {sl.index + 1} · {sl.title}
          </div>
          {sl.lines.map((line, li) => (
            <p key={li} style={{ margin: '0 0 18px' }}>{renderWithCueTags(line)}</p>
          ))}
        </div>
      ))}
      <div style={{ height: 320 }} />
    </>
  );

  return (
    <div>
      <header className="topbar">
        <div className="brand-group">
          <div className="brand-mark" aria-hidden="true"><Camera size={17} /></div>
          <div>
            <h1 className="brand-title">Stage</h1>
            <p className="brand-sub">Camera teleprompter, Star Wars crawl & rehearsal studio</p>
          </div>
          <a href="/apps/" className="back-apps">Apps</a>
        </div>

        <div className="row-gap">
          <div className="segmented" role="group" aria-label="Prompter mode">
            {([
              ['split', 'Split Call'],
              ['crawl', 'Star Wars Crawl'],
              ['captions', 'Captions'],
              ['classic', 'Overlay'],
            ] as Array<[PrompterMode, string]>).map(([m, label]) => (
              <button key={m} type="button" className={settings.mode === m ? 'active' : ''} onClick={() => setSettings((s) => ({ ...s, mode: m }))}>
                {label}
              </button>
            ))}
          </div>

          <button
            type="button"
            className="sync-badge"
            onClick={() => (sync.user ? void sync.signOut() : void sync.signIn())}
            title={sync.message ?? 'Sync scripts & rehearsal logs via owner vault (videos stay local)'}
          >
            <span className={`sync-dot ${sync.status}`} />
            {sync.user ? <Cloud size={13} /> : <CloudOff size={13} />}
            <span>{sync.status === 'synced' ? 'Synced' : sync.status === 'syncing' ? 'Syncing…' : sync.user ? 'Vault' : 'Sign in'}</span>
          </button>

          <button type="button" className="icon-btn" onClick={toggleTheme} aria-label="Toggle theme">
            {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
          </button>
        </div>
      </header>

      <div className="workspace">
        <aside className="sidebar">
          <div className="row-between">
            <strong style={{ fontSize: '0.88rem' }}>Scripts ({scripts.length})</strong>
            <div className="row-gap">
              <label className="btn btn-sm" style={{ cursor: 'pointer' }} title="Import PPTX slide notes">
                <FileUp size={13} /> PPTX
                <input type="file" accept=".pptx" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void handlePptxImport(f); e.target.value = ''; }} />
              </label>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => {
                  const created: ScriptDoc = {
                    id: uid('scr'),
                    title: 'Untitled Script',
                    folder: 'Presentations',
                    targetSeconds: 180,
                    content: '## Slide 1: Opening\nWrite your opening lines here. [PAUSE]\n\n## Slide 2: Main Point\nAdd your key message here.',
                    updatedAtMs: Date.now(),
                  };
                  upsertScript(created);
                  setActiveId(created.id);
                  restart();
                }}
              >
                <Plus size={13} /> New
              </button>
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
            {scripts.map((s) => (
              <button
                key={s.id}
                type="button"
                className={`script-item ${s.id === activeScript.id ? 'active' : ''}`}
                onClick={() => { setActiveId(s.id); restart(); }}
              >
                <strong style={{ fontSize: '0.85rem' }}>{s.title}</strong>
                <span className="muted-tiny">{s.folder} · {countSpokenWords(s.content)} words{s.targetSeconds > 0 ? ` · ${formatClock(s.targetSeconds)}` : ''}</span>
              </button>
            ))}
          </div>

          <hr style={{ border: 0, borderTop: '1px solid var(--rule)', margin: '6px 0' }} />

          <div>
            <strong style={{ fontSize: '0.84rem' }}>Slides in this script</strong>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8 }}>
              {slides.map((sl) => (
                <div key={sl.index} className={`script-item ${sl.index === activeSlideIndex ? 'active' : ''}`} style={{ cursor: 'pointer' }} onClick={() => jumpToSlide(sl.index)}>
                  <div className="row-between">
                    <span style={{ fontSize: '0.8rem', fontWeight: 600 }}>{sl.title}</span>
                    <span className="muted-tiny tnum">{estimateReadSeconds(sl.spokenWordCount, settings.wpm)}s</span>
                  </div>
                  <div className="row-between" style={{ marginTop: 3 }}>
                    <span className="muted-tiny">{sl.spokenWordCount} words</span>
                    <label className="chip" style={{ cursor: 'pointer' }} onClick={(e) => e.stopPropagation()}>
                      {slideImages[`${activeScript.id}:${sl.index}`] ? 'Change img' : '+ Slide img'}
                      <input type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) handleSlideImageUpload(sl.index, f); e.target.value = ''; }} />
                    </label>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {sessions.length > 0 && (
            <>
              <hr style={{ border: 0, borderTop: '1px solid var(--rule)', margin: '6px 0' }} />
              <div>
                <strong style={{ fontSize: '0.84rem' }}>Recent takes ({sessions.length})</strong>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginTop: 6 }}>
                  {sessions.slice(0, 6).map((ses) => (
                    <div key={ses.id} className="muted-tiny" style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span>{ses.scriptTitle.slice(0, 18)}</span>
                      <span className="tnum">{formatClock(ses.durationSec)} · {ses.wpm} WPM</span>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </aside>

        <main className="studio-main">
          {statusMsg && (
            <div className="control-bar" style={{ borderColor: 'var(--crimson)' }}>
              <span style={{ fontSize: '0.83rem' }}>{statusMsg}</span>
              <button type="button" className="icon-btn" style={{ width: 26, height: 26 }} onClick={() => setStatusMsg(null)}><X size={13} /></button>
            </div>
          )}

          {/* LIVE STAGE: SPLIT CALL (60% script / 40% camera top-right) OR OVERLAY MODES */}
          <div className={`stage-viewport mode-${settings.mode} ${fullscreen ? 'fullscreen' : ''}`}>
            {/* SPLIT CALL: 60% SCRIPT ON THE LEFT */}
            {settings.mode === 'split' && (
              <div className="split-script-pane" onWheel={handleWheelScrub}>
                <div className="split-script-header">
                  <span className="chip tnum">Slide {currentSlide.index + 1} / {slides.length} · {currentSlide.title}</span>
                  <span className="muted-tiny">Scroll or click a section to jump</span>
                </div>
                <div className="split-reading-band" aria-hidden="true" />
                <div className="split-script-scroll">
                  <div
                    ref={trackRef}
                    className="split-script-track"
                    style={{
                      color: textCol,
                      fontSize: `${settings.fontSize}px`,
                      transform: `translateY(${Math.round(112 - scrollPx)}px)`,
                    }}
                  >
                    {renderScriptBlocks('left')}
                  </div>
                </div>
                <div className="split-progress-bar" aria-hidden="true">
                  <div style={{ width: `${Math.round(progressFraction * 100)}%` }} />
                </div>
              </div>
            )}

            {/* SHARED CAMERA PANE (Top-right 40% in Split Call, full-bleed in overlay modes) */}
            <div className="stage-right-column">
              <div className="camera-box">
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  autoPlay
                  className={`camera-video ${settings.mirrorVideo ? 'mirrored' : ''}`}
                  style={{ opacity: cameraOn ? 1 : 0 }}
                />

                {!cameraOn && (
                  <div className="camera-fallback">
                    <CameraOff size={30} />
                    <strong style={{ color: '#f0eee8' }}>{cameraError ? 'Camera unavailable' : 'Camera is off'}</strong>
                    <span style={{ fontSize: '0.82rem', maxWidth: 280 }}>
                      {cameraError ?? 'Enable your camera to see yourself on the right while reading the script.'}
                    </span>
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => void startCamera()}>
                      <Camera size={14} /> Enable Camera & Mic
                    </button>
                  </div>
                )}

                {settings.showGuides && cameraOn && (
                  <>
                    <div className="framing-grid" />
                    <div className="eyeline-bar" title="Camera eye-line guide" />
                  </>
                )}

                <div className="stage-hud-top">
                  <div className="row-gap">
                    <span className={`hud-pill tnum ${timerState}`}>
                      {recording && <span className="rec-dot" />}
                      {remaining !== null
                        ? `${remaining < 0 ? '-' : ''}${formatClock(Math.abs(remaining))}`
                        : formatClock(elapsedSec)}
                    </span>
                    <span className="hud-pill tnum">{settings.wpm} WPM</span>
                    {cameraOn && (
                      <span className="hud-pill" title="Mic level">
                        <div className="audio-meter"><div className="audio-meter-fill" style={{ width: `${audioLevel}%` }} /></div>
                      </span>
                    )}
                  </div>

                  <div className="row-gap" style={{ alignItems: 'flex-start' }}>
                    {settings.mode !== 'split' && settings.showSlideCard && (
                      <div className="slide-pip">
                        {currentSlideImage && <img src={currentSlideImage} alt={currentSlide.title} />}
                        <strong>{currentSlide.title}</strong>
                        <div style={{ opacity: 0.72, marginTop: 2 }}>Slide {currentSlide.index + 1} of {slides.length}</div>
                      </div>
                    )}
                    <button type="button" className="hud-pill" onClick={() => setFullscreen((v) => !v)} title="Toggle fullscreen (F)">
                      {fullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
                    </button>
                  </div>
                </div>
              </div>

              {settings.mode === 'split' && settings.showSlideCard && (
                <div className="split-slide-panel">
                  {currentSlideImage && <img src={currentSlideImage} alt={currentSlide.title} />}
                  <div className="row-between">
                    <div style={{ minWidth: 0 }}>
                      <div className="muted-tiny">Current slide ({currentSlide.index + 1} of {slides.length})</div>
                      <strong style={{ fontSize: '0.92rem' }}>{currentSlide.title}</strong>
                    </div>
                    <div className="row-gap" style={{ flexWrap: 'nowrap' }}>
                      <button type="button" className="icon-btn" onClick={() => jumpToSlide(activeSlideIndex - 1)} title="Prev slide">
                        <ChevronLeft size={14} />
                      </button>
                      <button type="button" className="icon-btn" onClick={() => jumpToSlide(activeSlideIndex + 1)} title="Next slide">
                        <ChevronRight size={14} />
                      </button>
                    </div>
                  </div>
                  <div className="muted-tiny tnum">
                    {currentSlide.spokenWordCount} words · ~{estimateReadSeconds(currentSlide.spokenWordCount, settings.wpm)}s at {settings.wpm} WPM
                  </div>
                </div>
              )}
            </div>

            {countdown !== null && <div className="countdown-overlay tnum">{countdown}</div>}

            {/* MODE: STAR WARS BOTTOM CRAWL (fixed for Safari/Chrome 3D clipping) */}
            {settings.mode === 'crawl' && (
              <div
                className="prompter-crawl-shell"
                onWheel={handleWheelScrub}
                style={{
                  width: `${settings.overlayWidthPct}%`,
                  background: `linear-gradient(to bottom, rgba(0,0,0,0) 0%, rgba(0,0,0,${(settings.overlayOpacity * 0.55).toFixed(2)}) 34%, rgba(0,0,0,${Math.min(0.92, settings.overlayOpacity + 0.16).toFixed(2)}) 100%)`,
                }}
              >
                <div className="crawl-fade-top" aria-hidden="true" />
                <div
                  className="crawl-plane"
                  style={{
                    transform: `rotateX(${settings.crawlTiltDeg}deg)`,
                  }}
                >
                  <div
                    ref={trackRef}
                    className="crawl-track"
                    style={{
                      color: settings.textColor === 'gold' ? 'var(--gold)' : '#f7f5f0',
                      fontSize: `${settings.fontSize}px`,
                      transform: `translate3d(0, ${Math.round(92 - scrollPx)}px, 0)`,
                    }}
                  >
                    {renderScriptBlocks('center')}
                  </div>
                </div>
              </div>
            )}

            {/* MODE: ROLLING BOTTOM CAPTIONS */}
            {settings.mode === 'captions' && (
              <div
                className="prompter-captions-shell"
                style={{
                  width: `${settings.overlayWidthPct}%`,
                  background: `rgba(8, 8, 7, ${settings.overlayOpacity.toFixed(2)})`,
                  color: textCol,
                  fontSize: `${settings.fontSize}px`,
                }}
              >
                {activeCaptionIdx > 0 && (
                  <div className="caption-line past">{renderWithCueTags(captionLines[activeCaptionIdx - 1].text)}</div>
                )}
                <div className="caption-line active">
                  {captionLines[activeCaptionIdx] ? renderWithCueTags(captionLines[activeCaptionIdx].text) : 'Add script lines below.'}
                </div>
                {captionLines[activeCaptionIdx + 1] && (
                  <div className="caption-line next">{renderWithCueTags(captionLines[activeCaptionIdx + 1].text)}</div>
                )}
              </div>
            )}

            {/* MODE: CLASSIC OVERLAY TELEPROMPTER */}
            {settings.mode === 'classic' && (
              <div
                className="prompter-classic-shell"
                onWheel={handleWheelScrub}
                style={{
                  width: `${Math.min(78, settings.overlayWidthPct)}%`,
                  background: `rgba(8, 8, 7, ${settings.overlayOpacity.toFixed(2)})`,
                }}
              >
                <div
                  ref={trackRef}
                  className="classic-track"
                  style={{
                    color: textCol,
                    fontSize: `${settings.fontSize}px`,
                    transform: `translateY(${Math.round(120 - scrollPx)}px)`,
                  }}
                >
                  {renderScriptBlocks('left')}
                </div>
              </div>
            )}
          </div>

          {/* PLAYBACK + CAMERA BAR */}
          <div className="control-bar">
            <div className="row-gap">
              <button type="button" className="btn btn-primary" onClick={() => setPlaying((p) => !p)}>
                {playing ? <Pause size={15} /> : <Play size={15} />}
                {playing ? 'Pause' : 'Play'}
              </button>
              <button type="button" className="btn btn-record" onClick={startWithCountdown}>
                {recording ? <Square size={14} /> : <Circle size={14} fill="currentColor" />}
                {recording ? 'Stop Take' : 'Record'}
              </button>
              <button type="button" className="icon-btn" onClick={restart} title="Restart (R)"><RotateCcw size={15} /></button>
              <button type="button" className="icon-btn" onClick={() => jumpToSlide(activeSlideIndex - 1)} title="Prev slide (←)"><ChevronLeft size={15} /></button>
              <span className="chip tnum">Slide {currentSlide.index + 1}/{slides.length}</span>
              <button type="button" className="icon-btn" onClick={() => jumpToSlide(activeSlideIndex + 1)} title="Next slide (→)"><ChevronRight size={15} /></button>
            </div>

            <div className="row-gap">
              <button type="button" className="btn btn-sm" onClick={() => (cameraOn ? stopCamera() : void startCamera())}>
                {cameraOn ? <CameraOff size={14} /> : <Camera size={14} />}
                {cameraOn ? 'Camera off' : 'Camera on'}
              </button>
              <button type="button" className="btn btn-sm" onClick={() => setSettings((s) => ({ ...s, mirrorVideo: !s.mirrorVideo }))} title="Mirror camera (M)">
                <FlipHorizontal2 size={14} /> {settings.mirrorVideo ? 'Mirrored' : 'Normal'}
              </button>
              {targetWpm && (
                <button type="button" className="btn btn-sm" onClick={() => setSettings((s) => ({ ...s, wpm: Math.max(70, Math.min(260, targetWpm)) }))}>
                  Match {targetWpm} WPM
                </button>
              )}
            </div>
          </div>

          {/* TUNING + SCRIPT EDITOR */}
          <div className="panel-grid">
            <div className="card" style={{ gridColumn: 'span 1' }}>
              <div className="row-between" style={{ marginBottom: 10 }}>
                <h2 className="card-title" style={{ margin: 0 }}>Prompter & Camera Tuning</h2>
                <span className="chip tnum">Est. {formatClock(estSeconds)}</span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
                <div className="slider-row">
                  <span>Speed ({settings.wpm} WPM)</span>
                  <input type="range" min={70} max={260} step={5} value={settings.wpm} onChange={(e) => setSettings((s) => ({ ...s, wpm: Number(e.target.value) }))} />
                </div>
                <div className="slider-row">
                  <span>Font size ({settings.fontSize}px)</span>
                  <input type="range" min={18} max={44} value={settings.fontSize} onChange={(e) => setSettings((s) => ({ ...s, fontSize: Number(e.target.value) }))} />
                </div>
                {settings.mode === 'crawl' && (
                  <div className="slider-row">
                    <span>Star Wars tilt ({settings.crawlTiltDeg}°)</span>
                    <input type="range" min={14} max={44} value={settings.crawlTiltDeg} onChange={(e) => setSettings((s) => ({ ...s, crawlTiltDeg: Number(e.target.value) }))} />
                  </div>
                )}
                {settings.mode !== 'split' && (
                  <>
                    <div className="slider-row">
                      <span>Backdrop ({Math.round(settings.overlayOpacity * 100)}%)</span>
                      <input type="range" min={0.2} max={0.95} step={0.05} value={settings.overlayOpacity} onChange={(e) => setSettings((s) => ({ ...s, overlayOpacity: Number(e.target.value) }))} />
                    </div>
                    <div className="slider-row">
                      <span>Width ({settings.overlayWidthPct}%)</span>
                      <input type="range" min={50} max={100} value={settings.overlayWidthPct} onChange={(e) => setSettings((s) => ({ ...s, overlayWidthPct: Number(e.target.value) }))} />
                    </div>
                  </>
                )}
                <div className="row-gap" style={{ marginTop: 4 }}>
                  <button type="button" className="btn btn-sm" onClick={() => setSettings((s) => ({ ...s, textColor: s.textColor === 'gold' ? 'white' : 'gold' }))}>
                    Text: {settings.textColor === 'gold' ? 'Gold' : 'White'}
                  </button>
                  <button type="button" className="btn btn-sm" onClick={() => setSettings((s) => ({ ...s, showGuides: !s.showGuides }))}>
                    Guides: {settings.showGuides ? 'On' : 'Off'}
                  </button>
                  <button type="button" className="btn btn-sm" onClick={() => setSettings((s) => ({ ...s, showSlideCard: !s.showSlideCard }))}>
                    Slide card: {settings.showSlideCard ? 'On' : 'Off'}
                  </button>
                  <button type="button" className="btn btn-sm" onClick={() => setSettings((s) => ({ ...s, burnCaptions: !s.burnCaptions }))}>
                    Export captions: {settings.burnCaptions ? 'Burned in' : 'Clean video'}
                  </button>
                </div>
                <div className="row-gap">
                  <label className="muted-tiny">Countdown:</label>
                  <select className="select" style={{ width: 'auto' }} value={settings.countdownSec} onChange={(e) => setSettings((s) => ({ ...s, countdownSec: Number(e.target.value) as 0 | 3 | 5 }))}>
                    <option value={0}>None</option>
                    <option value={3}>3 sec</option>
                    <option value={5}>5 sec</option>
                  </select>
                  {videoDevices.length > 1 && (
                    <select className="select" style={{ flex: 1 }} value={selectedVideoId} onChange={(e) => { setSelectedVideoId(e.target.value); void startCamera(e.target.value, selectedAudioId); }}>
                      {videoDevices.map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || `Camera ${i + 1}`}</option>)}
                    </select>
                  )}
                  {audioDevices.length > 1 && (
                    <select className="select" style={{ flex: 1 }} value={selectedAudioId} onChange={(e) => { setSelectedAudioId(e.target.value); void startCamera(selectedVideoId, e.target.value); }}>
                      {audioDevices.map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || `Mic ${i + 1}`}</option>)}
                    </select>
                  )}
                </div>
                <p className="muted-tiny" style={{ margin: '4px 0 0' }}>
                  Keys: <strong>Space</strong> play/pause · <strong>↑/↓</strong> speed · <strong>←/→</strong> slide · <strong>R</strong> restart · <strong>M</strong> mirror · <strong>F</strong> fullscreen. Video stays 100% on-device.
                </p>
              </div>
            </div>

            <div className="card">
              <div className="row-between" style={{ marginBottom: 8 }}>
                <input
                  className="input"
                  style={{ fontWeight: 700, flex: 1 }}
                  value={activeScript.title}
                  onChange={(e) => upsertScript({ ...activeScript, title: e.target.value })}
                />
                {scripts.length > 1 && (
                  <button type="button" className="icon-btn" onClick={() => deleteScript(activeScript.id)} aria-label="Delete script">
                    <Trash2 size={14} />
                  </button>
                )}
              </div>
              <div className="row-gap" style={{ marginBottom: 8 }}>
                <select
                  className="select"
                  style={{ flex: 1 }}
                  value={activeScript.folder}
                  onChange={(e) => upsertScript({ ...activeScript, folder: e.target.value as ScriptFolder })}
                >
                  {FOLDERS.map((f) => <option key={f}>{f}</option>)}
                </select>
                <select
                  className="select"
                  style={{ width: 'auto' }}
                  value={activeScript.targetSeconds}
                  onChange={(e) => upsertScript({ ...activeScript, targetSeconds: Number(e.target.value) })}
                >
                  <option value={0}>Free timer</option>
                  <option value={90}>1:30 (STAR)</option>
                  <option value={180}>3:00 (3MT)</option>
                  <option value={300}>5:00</option>
                  <option value={600}>10:00</option>
                </select>
              </div>
              <textarea
                className="textarea"
                rows={10}
                value={activeScript.content}
                onChange={(e) => upsertScript({ ...activeScript, content: e.target.value })}
                placeholder={'## Slide 1: Hook\nUse ## headings or --- to split slides. Add [PAUSE], [SMILE], or [ADVANCE] cues.'}
              />
              <div className="row-between" style={{ marginTop: 6 }}>
                <span className="muted-tiny tnum">{totalWords} spoken words · {slides.length} slides</span>
                <span className="muted-tiny">Cues like <code>[PAUSE]</code> are excluded from word count</span>
              </div>
            </div>
          </div>
        </main>
      </div>

      {/* LOCAL VIDEO PREVIEW MODAL */}
      {recordedTake && (
        <div className="modal-backdrop" onClick={() => { URL.revokeObjectURL(recordedTake.url); setRecordedTake(null); }}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="row-between" style={{ marginBottom: 12 }}>
              <h2 className="card-title" style={{ margin: 0 }}>Recorded Take ({formatClock(recordedTake.durationSec)})</h2>
              <button type="button" className="icon-btn" onClick={() => { URL.revokeObjectURL(recordedTake.url); setRecordedTake(null); }}><X size={15} /></button>
            </div>
            <video src={recordedTake.url} controls style={{ width: '100%', borderRadius: 12, background: '#000' }} />
            <div className="row-between" style={{ marginTop: 12 }}>
              <span className="muted-tiny">Saved only in memory until you download it — never uploaded.</span>
              <a
                href={recordedTake.url}
                download={`stage-take-${Date.now()}.${recordedTake.ext}`}
                className="btn btn-primary"
              >
                <Download size={14} /> Download .{recordedTake.ext}
              </a>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
