export type PrompterMode = 'split' | 'crawl' | 'captions' | 'classic';

export type ScriptFolder =
  | '3MT / Talks'
  | 'Presentations'
  | 'Thesis Defense'
  | 'Interview STAR'
  | 'Quick Scripts';

export interface ClipFlag {
  sec: number;
  slideTitle: string;
}

export interface ScriptDoc {
  id: string;
  title: string;
  folder: ScriptFolder;
  targetSeconds: number; // 0 = free pacing, 180 = 3MT
  content: string; // markdown split by ## Slide or ---
  slideTargets?: Record<string, number>; // optional per-slide target seconds by slide index
  updatedAtMs: number;
}

export interface RehearsalSession {
  id: string;
  scriptId: string;
  scriptTitle: string;
  dateIso: string;
  durationSec: number;
  targetSeconds: number;
  wpm: number;
  mode: PrompterMode;
  note: string;
  flags?: ClipFlag[];
}

export interface SlideSegment {
  index: number;
  title: string;
  rawText: string;
  lines: string[];
  spokenWordCount: number;
}

export interface PrompterSettings {
  mode: PrompterMode;
  wpm: number; // reading pace
  fontSize: number; // px
  crawlTiltDeg: number; // 14..42 for Star Wars perspective
  overlayOpacity: number; // 0.2..0.95
  overlayWidthPct: number; // 55..100
  mirrorVideo: boolean;
  showGuides: boolean;
  showSlideCard: boolean;
  burnCaptions: boolean; // composite captions onto exported video
  countdownSec: 0 | 3 | 5;
  textColor: 'gold' | 'white';
  cameraSide: 'left' | 'right';
  splitScriptPct: number; // 35..78 width allocated to script pane in Split mode
  cameraHeightPct: number; // 35..85 height allocated to camera vs slide card in Split mode
  fontFamily: 'sans' | 'serif';
  lineSpacing: 'cozy' | 'normal' | 'airy';
  autoPauseOnCue: boolean;
  pauseOnSilence: boolean;
  keepClipsLocal: boolean;
}
