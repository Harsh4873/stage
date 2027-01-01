import { describe, expect, it } from 'vitest';
import {
  analyzeScriptReadability,
  countSpokenWords,
  decodeXmlEntities,
  estimateReadSeconds,
  exportScriptToSrt,
  flattenCaptionLines,
  formatClock,
  rebuildMarkdownFromSlides,
  recommendedWpm,
  slugifyFilename,
  splitScriptIntoSlides,
  splitSentences,
  stripToPlainText,
} from './scriptParser';

describe('stage script parser', () => {
  it('excludes recognized cue tags from spoken word count while keeping citations', () => {
    expect(countSpokenWords('Hello world [PAUSE] this is a test [SMILE].')).toBe(6);
    expect(countSpokenWords('Prior work [Smith 2024] found significance [n = 42] [PAUSE 2s].')).toBe(8);
  });

  it('splits markdown into slides using headings and dividers without dropping empty slides', () => {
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

    const withEmpty = splitScriptIntoSlides('## First\n\n---\n\n## Second\nHello world.');
    expect(withEmpty).toHaveLength(2);
    expect(withEmpty[0].title).toBe('First');
    expect(withEmpty[0].rawText).toBe('');
    expect(withEmpty[1].title).toBe('Second');
  });

  it('splits sentences safely around abbreviations and decimals', () => {
    expect(splitSentences('Dr. Lee visited the U.S. in Fig. 2 with score 3.14. Next sentence!')).toEqual([
      'Dr. Lee visited the U.S. in Fig. 2 with score 3.14.',
      'Next sentence!',
    ]);
  });

  it('flattens slides into readable caption lines', () => {
    const slides = splitScriptIntoSlides('## Intro\nFirst sentence. Second sentence.');
    const lines = flattenCaptionLines(slides);
    expect(lines).toHaveLength(2);
    expect(lines[0].isSlideStart).toBe(true);
    expect(lines[1].isSlideStart).toBe(false);
  });

  it('computes WPM pacing, clock formatting, and safe filenames', () => {
    expect(estimateReadSeconds(150, 150)).toBe(60);
    expect(recommendedWpm(450, 180)).toBe(150);
    expect(formatClock(185)).toBe('3:05');
    expect(slugifyFilename('Talk: A/B? *Test*')).toBe('Talk_A_B_Test');
    expect(slugifyFilename('   ')).toBe('stage-script');
  });

  it('analyzes script readability and flags long sentences', () => {
    const long = Array.from({ length: 32 }, (_, i) => `word${i}`).join(' ') + '.';
    const report = analyzeScriptReadability(`## Hook\nShort line [PAUSE]. ${long}`);
    expect(report.cueCount).toBe(1);
    expect(report.longSentences).toHaveLength(1);
    expect(rebuildMarkdownFromSlides([{ title: 'A', rawText: 'Body A ' }, { title: 'B', rawText: 'Body B' }])).toContain('## A\nBody A \n\n---\n\n## B\nBody B');
  });

  it('strips cues and inline markdown for plain text and timed SRT subtitles', () => {
    const md = '## Intro\n**Hello** *there* [PAUSE] with [details](https://example.com) and [1].\n\n---\n\n## Point\nThis is a clean timed caption.';
    expect(stripToPlainText(md)).toBe('Intro\nHello there with details and [1].\n\nPoint\nThis is a clean timed caption.');
    const srt = exportScriptToSrt(md, 120);
    expect(srt).toContain('00:00:00,000 --> ');
    expect(srt).toContain('Hello there with details and [1].');
    expect(srt).toContain('This is a clean timed caption.');
    expect(srt).not.toContain('[PAUSE]');
    expect(srt).not.toContain('**');
  });

  it('decodes XML entities without double-decoding &amp;lt;', () => {
    expect(decodeXmlEntities('&amp;lt;tag&amp;gt; &#8217; &#x2019;')).toBe('&lt;tag&gt; ’ ’');
  });
});
