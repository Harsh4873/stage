import JSZip from 'jszip';
import type { ScriptDoc, SlideSegment } from './types';

// Match only recognized stage cue tags so citations like [1], [Smith 2024], or [n = 42] stay intact.
export const CUE_TAG_PATTERN = /\[(?:PAUSE(?:\s+\d+\s*s?)?|SMILE|ADVANCE|NEXT(?:\s+SLIDE)?|SLOW(?:\s+DOWN)?|FAST|BREATHE|LOOK\s+UP|CLICK|EMPHASIZE|BEAT|NOD|STOP|WAIT)\]/gi;

export function stripMarkdownInline(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\((?:https?:\/\/|\/|#)[^)]+\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\*([^*\n]+)\*/g, '$1')
    .replace(/_([^_\n]+)_/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1');
}

export function countSpokenWords(text: string): number {
  const cleaned = stripMarkdownInline(text)
    .replace(CUE_TAG_PATTERN, ' ')
    .replace(/[#*_`>~]/g, ' ')
    .trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).filter((token) => /[A-Za-z0-9]/.test(token)).length;
}

export function splitScriptIntoSlides(markdown: string): SlideSegment[] {
  const normalized = markdown.replace(/\r\n/g, '\n');
  if (!normalized.trim()) {
    return [{ index: 0, title: 'Slide 1', rawText: '', lines: [], spokenWordCount: 0 }];
  }

  const rawBlocks: Array<{ title: string; body: string }> = [];
  const lines = normalized.split('\n');
  let currentTitle = 'Slide 1';
  let buffer: string[] = [];
  let slideNum = 1;
  let startedHeading = false;

  const stripOuterBlankLines = (items: string[]) => {
    let start = 0;
    let end = items.length;
    while (start < end && items[start].trim() === '') start += 1;
    while (end > start && items[end - 1].trim() === '') end -= 1;
    return items.slice(start, end).join('\n');
  };

  const flush = (force = false) => {
    const body = stripOuterBlankLines(buffer);
    if (force || startedHeading || body.trim() || rawBlocks.length === 0) {
      rawBlocks.push({ title: currentTitle, body });
    }
    buffer = [];
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (/^---+$/.test(trimmed)) {
      flush(startedHeading || buffer.some((b) => b.trim()));
      slideNum += 1;
      currentTitle = `Slide ${slideNum}`;
      startedHeading = false;
      continue;
    }
    const heading = trimmed.match(/^#{1,3}\s*(.*)$/);
    if (heading && /^#{1,3}(\s|$)/.test(trimmed)) {
      if (startedHeading || buffer.some((b) => b.trim())) {
        flush(true);
        slideNum += 1;
      }
      currentTitle = heading[1].trim() || `Slide ${slideNum}`;
      startedHeading = true;
      continue;
    }
    buffer.push(line);
  }
  flush(startedHeading);

  if (rawBlocks.length === 0) {
    return [{ index: 0, title: 'Slide 1', rawText: '', lines: [], spokenWordCount: 0 }];
  }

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

const ABBREVIATIONS = /\b(?:Dr|Mr|Mrs|Ms|Prof|Sr|Jr|St|Fig|Eq|Ref|vs|etc|e\.g|i\.e|U\.S|U\.K|No|Vol|Ch)\./gi;

export function splitSentences(text: string): string[] {
  const clean = text.trim();
  if (!clean) return [];
  const placeholder = '\u0000';
  const protectedText = clean
    .replace(ABBREVIATIONS, (match) => match.replace(/\./g, placeholder))
    .replace(/(\d)\.(\d)/g, `$1${placeholder}$2`);
  const matches = protectedText.match(/[^.!?]+(?:[.!?]+["']?)?|[^.!?]+$/g) ?? [protectedText];
  return matches
    .map((segment) => segment.replaceAll(placeholder, '.').trim())
    .filter(Boolean);
}

export function flattenCaptionLines(slides: SlideSegment[]): Array<{ slideIndex: number; slideTitle: string; text: string; isSlideStart: boolean }> {
  const out: Array<{ slideIndex: number; slideTitle: string; text: string; isSlideStart: boolean }> = [];
  for (const slide of slides) {
    if (slide.lines.length === 0) continue;
    slide.lines.forEach((raw, idx) => {
      const sentences = splitSentences(stripMarkdownInline(raw));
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

export function slugifyFilename(name: string, fallback = 'stage-script'): string {
  // eslint-disable-next-line no-control-regex
  const cleaned = name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return (cleaned.replace(/\s+/g, '_').slice(0, 80) || fallback);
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
  const lines = markdown
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !/^#{1,3}(\s|$)/.test(line) && !/^---+$/.test(line));
  const cleanedSentences: string[] = [];
  for (const line of lines) {
    const noCues = stripMarkdownInline(line).replace(CUE_TAG_PATTERN, ' ');
    for (const sentence of splitSentences(noCues)) {
      const normalized = sentence.replace(/\s+/g, ' ').trim();
      if (countSpokenWords(normalized) > 0) cleanedSentences.push(normalized);
    }
  }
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
    .map((s, i) => `## ${s.title || `Slide ${i + 1}`}\n${s.rawText}`)
    .join('\n\n---\n\n');
}

export function stripToPlainText(markdown: string): string {
  return stripMarkdownInline(markdown)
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
    const clean = stripMarkdownInline(line.text)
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

export function decodeXmlEntities(str: string): string {
  return str
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : _;
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : _;
    })
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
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

function resolveZipTarget(baseDir: string, target: string): string {
  const clean = decodeXmlEntities(target).replace(/\\/g, '/');
  if (clean.startsWith('/')) return clean.slice(1);
  const parts = `${baseDir}/${clean}`.split('/');
  const out: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return out.join('/');
}

function parseRelationships(xml: string): Map<string, { target: string; type: string }> {
  const map = new Map<string, { target: string; type: string }>();
  for (const match of xml.matchAll(/<Relationship\b([^>]*)\/?>/gi)) {
    const attrs = match[1];
    const id = attrs.match(/\bId="([^"]+)"/i)?.[1];
    const target = attrs.match(/\bTarget="([^"]+)"/i)?.[1];
    const type = attrs.match(/\bType="([^"]+)"/i)?.[1] ?? '';
    if (id && target) map.set(id, { target, type });
  }
  return map;
}

const MAX_PPTX_BYTES = 25 * 1024 * 1024;

export async function importPptxToScript(file: File): Promise<{ title: string; markdown: string; slideCount: number }> {
  if (file.size > MAX_PPTX_BYTES) {
    throw new Error('That PowerPoint file is larger than 25 MB. Export speaker notes or trim media first.');
  }
  const buf = await file.arrayBuffer();
  const zip = await JSZip.loadAsync(buf);

  let orderedSlides: string[] = [];
  const presXml = await zip.file('ppt/presentation.xml')?.async('text');
  const presRelsXml = await zip.file('ppt/_rels/presentation.xml.rels')?.async('text');
  if (presXml && presRelsXml) {
    const rels = parseRelationships(presRelsXml);
    const idMatches = [...presXml.matchAll(/<p:sldId\b[^>]*r:id="([^"]+)"/gi)];
    orderedSlides = idMatches
      .map((m) => rels.get(m[1])?.target)
      .filter((t): t is string => Boolean(t))
      .map((t) => resolveZipTarget('ppt', t))
      .filter((path) => Boolean(zip.file(path)));
  }

  if (orderedSlides.length === 0) {
    orderedSlides = Object.keys(zip.files)
      .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
      .sort((a, b) => Number(a.match(/slide(\d+)\.xml/i)?.[1] ?? 0) - Number(b.match(/slide(\d+)\.xml/i)?.[1] ?? 0));
  }

  if (orderedSlides.length === 0) {
    throw new Error('No slides were found inside that .pptx file.');
  }

  const sections: string[] = [];
  for (let i = 0; i < orderedSlides.length; i += 1) {
    const slidePath = orderedSlides[i];
    const displayNum = i + 1;
    const slideFile = slidePath.split('/').pop() ?? '';
    const relsPath = `ppt/slides/_rels/${slideFile}.rels`;
    const slideXml = await zip.file(slidePath)?.async('text');
    let notePath: string | null = null;
    const slideRelsXml = await zip.file(relsPath)?.async('text');
    if (slideRelsXml) {
      const slideRels = parseRelationships(slideRelsXml);
      for (const rel of slideRels.values()) {
        if (/notesSlide/i.test(rel.type) || /notesSlides\//i.test(rel.target)) {
          notePath = resolveZipTarget('ppt/slides', rel.target);
          break;
        }
      }
    } else {
      const fallbackNum = slideFile.match(/slide(\d+)\.xml/i)?.[1];
      if (fallbackNum) notePath = `ppt/notesSlides/notesSlide${fallbackNum}.xml`;
    }
    const noteXml = notePath ? await zip.file(notePath)?.async('text') : undefined;

    const slideText = slideXml ? extractDrawingText(slideXml) : '';
    const noteText = noteXml ? extractDrawingText(noteXml) : '';
    const headingLine = slideText.split('\n').map((l) => l.trim()).find(Boolean) ?? `Slide ${displayNum}`;
    const body = noteText.trim() || slideText.trim() || '[PAUSE] Add speaker script for this slide.';
    sections.push(`## Slide ${displayNum}: ${headingLine.slice(0, 64)}\n${body}`);
  }

  const baseName = file.name.replace(/\.pptx$/i, '').trim() || 'Imported Deck';
  return {
    title: baseName,
    markdown: sections.join('\n\n---\n\n'),
    slideCount: orderedSlides.length,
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
