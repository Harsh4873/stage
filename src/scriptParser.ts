import JSZip from 'jszip';
import type { ScriptDoc, SlideSegment } from './types';

export const CUE_TAG_PATTERN = /\[(?:PAUSE|SMILE|ADVANCE|SLOW|BREATHE|LOOK UP|CLICK|EMPHASIZE|[^\]]{1,24})\]/gi;

export function countSpokenWords(text: string): number {
  const cleaned = text.replace(CUE_TAG_PATTERN, ' ').replace(/[#*_`>~]/g, ' ').trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).filter((token) => /[A-Za-z0-9]/.test(token)).length;
}

export function splitScriptIntoSlides(markdown: string): SlideSegment[] {
  const normalized = markdown.replace(/\r\n/g, '\n').trim();
  if (!normalized) {
    return [{ index: 0, title: 'Slide 1', rawText: '', lines: [], spokenWordCount: 0 }];
  }

  const rawBlocks: Array<{ title: string; body: string }> = [];
  const lines = normalized.split('\n');
  let currentTitle = 'Slide 1';
  let buffer: string[] = [];
  let slideNum = 1;

  const flush = () => {
    const body = buffer.join('\n').trim();
    if (body || rawBlocks.length === 0) {
      rawBlocks.push({ title: currentTitle, body });
    }
    buffer = [];
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (/^---+$/.test(trimmed)) {
      if (buffer.some((b) => b.trim())) {
        flush();
        slideNum += 1;
        currentTitle = `Slide ${slideNum}`;
      }
      continue;
    }
    const heading = trimmed.match(/^#{1,3}\s+(.+)$/);
    if (heading) {
      if (buffer.some((b) => b.trim())) {
        flush();
        slideNum += 1;
      }
      currentTitle = heading[1].trim();
      continue;
    }
    buffer.push(line);
  }
  flush();

  return rawBlocks.map((block, index) => {
    const scriptLines = block.body
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    return {
      index,
      title: block.title || `Slide ${index + 1}`,
      rawText: block.body,
      lines: scriptLines,
      spokenWordCount: countSpokenWords(block.body),
    };
  });
}

export function flattenCaptionLines(slides: SlideSegment[]): Array<{ slideIndex: number; slideTitle: string; text: string; isSlideStart: boolean }> {
  const out: Array<{ slideIndex: number; slideTitle: string; text: string; isSlideStart: boolean }> = [];
  for (const slide of slides) {
    if (slide.lines.length === 0) continue;
    slide.lines.forEach((raw, idx) => {
      // Split long paragraphs into comfortable readable caption chunks
      const sentences = raw.match(/[^.!?]+[.!?]+["']?|[^.!?]+$/g) ?? [raw];
      sentences.forEach((s, sIdx) => {
        const clean = s.trim();
        if (!clean) return;
        out.push({
          slideIndex: slide.index,
          slideTitle: slide.title,
          text: clean,
          isSlideStart: idx === 0 && sIdx === 0,
        });
      });
    });
  }
  return out;
}

export function estimateReadSeconds(wordCount: number, wpm: number): number {
  if (wordCount <= 0 || wpm <= 0) return 0;
  return Math.round((wordCount / wpm) * 60);
}

export function recommendedWpm(wordCount: number, targetSeconds: number): number | null {
  if (wordCount <= 0 || targetSeconds <= 0) return null;
  return Math.round((wordCount / targetSeconds) * 60);
}

export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

export interface ReadabilityReport {
  words: number;
  cueCount: number;
  sentences: number;
  avgWordsPerSentence: number;
  longSentences: Array<{ text: string; words: number }>;
  est120Sec: number;
  est145Sec: number;
  est165Sec: number;
}

export function analyzeScriptReadability(markdown: string): ReadabilityReport {
  const words = countSpokenWords(markdown);
  const cueCount = [...markdown.matchAll(CUE_TAG_PATTERN)].length;
  const plain = markdown
    .replace(/^#{1,3}\s+.*$/gm, ' ')
    .replace(/^---+$/gm, ' ')
    .replace(CUE_TAG_PATTERN, ' ')
    .trim();
  const rawSentences = plain ? (plain.match(/[^.!?]+[.!?]+|[^.!?]+$/g) ?? []) : [];
  const cleanedSentences = rawSentences.map((s) => s.replace(/\s+/g, ' ').trim()).filter((s) => countSpokenWords(s) > 0);
  const longSentences = cleanedSentences
    .map((text) => ({ text, words: countSpokenWords(text) }))
    .filter((item) => item.words > 28);
  return {
    words,
    cueCount,
    sentences: cleanedSentences.length,
    avgWordsPerSentence: cleanedSentences.length > 0 ? Math.round((words / cleanedSentences.length) * 10) / 10 : 0,
    longSentences,
    est120Sec: estimateReadSeconds(words, 120),
    est145Sec: estimateReadSeconds(words, 145),
    est165Sec: estimateReadSeconds(words, 165),
  };
}

export function rebuildMarkdownFromSlides(slides: Array<{ title: string; rawText: string }>): string {
  return slides
    .map((s, i) => `## ${s.title.trim() || `Slide ${i + 1}`}\n${s.rawText.trim()}`)
    .join('\n\n---\n\n');
}

export function stripToPlainText(markdown: string): string {
  return markdown
    .replace(/\r\n/g, '\n')
    .replace(/^---+$/gm, '')
    .replace(/^#{1,3}\s+(.+)$/gm, '$1')
    .replace(CUE_TAG_PATTERN, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+([.,!?;:])/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .trim();
}

function formatSrtTime(totalSeconds: number): string {
  const clamped = Math.max(0, totalSeconds);
  const ms = Math.round((clamped - Math.floor(clamped)) * 1000);
  const whole = Math.floor(clamped);
  const s = whole % 60;
  const m = Math.floor(whole / 60) % 60;
  const h = Math.floor(whole / 3600);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms === 1000 ? 999 : ms).padStart(3, '0')}`;
}

export function exportScriptToSrt(markdown: string, wpm: number): string {
  const safeWpm = Math.max(60, Math.min(300, wpm || 145));
  const lines = flattenCaptionLines(splitScriptIntoSlides(markdown));
  const cues: string[] = [];
  let cursor = 0;
  for (const line of lines) {
    const clean = line.text
      .replace(CUE_TAG_PATTERN, '')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/[ \t]+([.,!?;:])/g, '$1')
      .trim();
    if (!clean) continue;
    const words = Math.max(1, countSpokenWords(clean));
    const duration = Math.max(1.2, (words / safeWpm) * 60);
    const start = cursor;
    const end = cursor + duration;
    cues.push(`${cues.length + 1}\n${formatSrtTime(start)} --> ${formatSrtTime(end)}\n${clean}`);
    cursor = end + 0.15;
  }
  return cues.join('\n\n') + (cues.length > 0 ? '\n' : '');
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function extractDrawingText(xml: string): string {
  const paragraphs = xml.split(/<\/a:p>/i);
  const lines: string[] = [];
  for (const p of paragraphs) {
    const matches = [...p.matchAll(/<a:t[^>]*>([\s\S]*?)<\/a:t>/gi)];
    if (!matches.length) continue;
    const text = matches.map((m) => decodeXmlEntities(m[1])).join('').trim();
    if (text) lines.push(text);
  }
  return lines.join('\n');
}

export async function importPptxToScript(file: File): Promise<{ title: string; markdown: string; slideCount: number }> {
  const buf = await file.arrayBuffer();
  const zip = await JSZip.loadAsync(buf);

  const slideNames = Object.keys(zip.files)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
    .sort((a, b) => {
      const na = Number(a.match(/slide(\d+)\.xml/i)?.[1] ?? 0);
      const nb = Number(b.match(/slide(\d+)\.xml/i)?.[1] ?? 0);
      return na - nb;
    });

  const sections: string[] = [];
  for (const slidePath of slideNames) {
    const num = slidePath.match(/slide(\d+)\.xml/i)?.[1] ?? '1';
    const notePath = `ppt/notesSlides/notesSlide${num}.xml`;
    const slideXml = await zip.file(slidePath)?.async('text');
    const noteXml = await zip.file(notePath)?.async('text');

    const slideText = slideXml ? extractDrawingText(slideXml) : '';
    const noteText = noteXml ? extractDrawingText(noteXml) : '';
    const headingLine = slideText.split('\n').map((l) => l.trim()).find(Boolean) ?? `Slide ${num}`;
    const body = noteText.trim() || slideText.trim() || '[PAUSE] Add speaker script for this slide.';
    sections.push(`## Slide ${num}: ${headingLine.slice(0, 64)}\n${body}`);
  }

  const baseName = file.name.replace(/\.pptx$/i, '').trim() || 'Imported Deck';
  return {
    title: baseName,
    markdown: sections.join('\n\n---\n\n'),
    slideCount: slideNames.length,
  };
}

export const STARTER_SCRIPTS: ScriptDoc[] = [
  {
    id: 'tpl_3mt',
    title: '3-Minute Talk (Template)',
    folder: '3MT / Talks',
    targetSeconds: 180,
    updatedAtMs: 1,
    content: [
      '## Slide 1: The Hook',
      'Imagine running an experiment for weeks, only to discover the single assumption hiding in plain sight. [PAUSE]',
      'Today I want to walk you through how a clear, testable question can cut through that noise in under three minutes.',
      '',
      '## Slide 2: Why It Matters',
      'Most real-world datasets are messy, incomplete, and constantly shifting. When we treat missing evidence as zero, we make confident mistakes.',
      '[SLOW] Separating uncertainty from signal is what makes a conclusion trustworthy.',
      '',
      '## Slide 3: The Approach',
      'Instead of relying on one black-box score, we compare independent methods against the same ground-truth benchmark. [ADVANCE]',
      'When they agree, we move forward. When they disagree, that tension tells us exactly where to look next.',
      '',
      '## Slide 4: Closing Takeaway',
      'The takeaway is simple: build workflows that show their receipts, verify every step, and stay honest about what is still unknown. [SMILE] Thank you.',
    ].join('\n'),
  },
  {
    id: 'tpl_star',
    title: 'Interview STAR Story (Template)',
    folder: 'Interview STAR',
    targetSeconds: 90,
    updatedAtMs: 1,
    content: [
      '## Situation',
      'During a team project on a tight deadline, an automated pipeline kept producing inconsistent results right before review. [PAUSE]',
      '',
      '## Task',
      'My job was to isolate the root cause without delaying the deliverable or hiding incomplete coverage.',
      '',
      '## Action',
      'I built a small reproducible probe, checked inputs and outputs across every stage, and surfaced explicit failure states instead of silent fallbacks.',
      '',
      '## Result',
      'The team shipped on time with verified outputs, faster debugging, and clear provenance across every step. [SMILE]',
    ].join('\n'),
  },
];
