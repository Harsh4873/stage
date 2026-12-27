import { describe, expect, it } from 'vitest';
import {
  analyzeScriptReadability,
  countSpokenWords,
  estimateReadSeconds,
  exportScriptToSrt,
  flattenCaptionLines,
  formatClock,
  rebuildMarkdownFromSlides,
  recommendedWpm,
  splitScriptIntoSlides,
  stripToPlainText,
} from './scriptParser';

describe('stage script parser', () => {
  it('excludes cue tags from spoken word count', () => {
    expect(countSpokenWords('Hello world [PAUSE] this is a test [SMILE].')).toBe(6);
  });

  it('splits markdown into slides using headings and dividers', () => {
    const md = [
      '## Slide 1: Hook',
      'Opening line one.',
      '---',
      '## Slide 2: Body',
      'Middle sentence one. Middle sentence two.',
    ].join('\n');
    const slides = splitScriptIntoSlides(md);
    expect(slides).toHaveLength(2);
    expect(slides[0].title).toBe('Slide 1: Hook');
    expect(slides[1].title).toBe('Slide 2: Body');
    expect(slides[1].spokenWordCount).toBe(6);
  });

  it('flattens slides into readable caption lines', () => {
    const slides = splitScriptIntoSlides('## Intro\nFirst sentence. Second sentence.');
    const lines = flattenCaptionLines(slides);
    expect(lines).toHaveLength(2);
    expect(lines[0].isSlideStart).toBe(true);
    expect(lines[1].isSlideStart).toBe(false);
  });

  it('computes WPM pacing and formatted clock', () => {
    expect(estimateReadSeconds(150, 150)).toBe(60);
    expect(recommendedWpm(450, 180)).toBe(150);
    expect(formatClock(185)).toBe('3:05');
  });

  it('analyzes script readability and flags long sentences', () => {
    const long = Array.from({ length: 32 }, (_, i) => `word${i}`).join(' ') + '.';
    const report = analyzeScriptReadability(`## Hook\nShort line [PAUSE]. ${long}`);
    expect(report.cueCount).toBe(1);
    expect(report.longSentences).toHaveLength(1);
    expect(rebuildMarkdownFromSlides([{ title: 'A', rawText: 'Body A' }, { title: 'B', rawText: 'Body B' }])).toContain('---');
  });

  it('strips cues and markdown for plain text and generates timed SRT subtitles', () => {
    const md = '## Intro\nHello there [PAUSE].\n\n---\n\n## Point\nThis is a clean timed caption.';
    expect(stripToPlainText(md)).toBe('Intro\nHello there.\n\nPoint\nThis is a clean timed caption.');
    const srt = exportScriptToSrt(md, 120);
    expect(srt).toContain('00:00:00,000 --> ');
    expect(srt).toContain('Hello there.');
    expect(srt).toContain('This is a clean timed caption.');
    expect(srt).not.toContain('[PAUSE]');
  });
});
