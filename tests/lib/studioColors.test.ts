import { describe, it, expect } from 'vitest';
import {
  studioColor,
  nextUnusedColor,
  effectiveHex,
  PALETTE_HEX,
} from '../../src/lib/studioColors';

describe('PALETTE_HEX', () => {
  it('has 6 entries, all valid hex', () => {
    expect(PALETTE_HEX).toHaveLength(6);
    for (const h of PALETTE_HEX) expect(h).toMatch(/^#[0-9a-fA-F]{6}$/);
  });
});

describe('studioColor', () => {
  it('derives HSL background, text, and border colors from a provided hex', () => {
    const s = studioColor('Test', '#059669');
    for (const value of [s.backgroundColor, s.color, s.borderColor])
      expect(value).toContain('hsl(');
    // Background lightness is higher than border lightness.
    const lightness = (value: string) => parseInt(value.match(/(\d+)%\)/)![1]);
    expect(lightness(s.backgroundColor)).toBeGreaterThan(lightness(s.borderColor));
  });

  it('gives the same name the same color when no hex override is set', () => {
    expect(studioColor('Yogibar')).toEqual(studioColor('Yogibar'));
  });
});

describe('effectiveHex', () => {
  it('returns stored hex when provided', () => {
    expect(effectiveHex('Any Studio', '#ff0000')).toBe('#ff0000');
  });

  it('falls back to a stable hash-derived palette color', () => {
    expect(PALETTE_HEX).toContain(effectiveHex('Zen Yoga'));
    expect(PALETTE_HEX).toContain(effectiveHex('Power House'));
    expect(effectiveHex('Yoga Place')).toBe(effectiveHex('Yoga Place'));
  });
});

describe('nextUnusedColor', () => {
  it.each([
    ['no colors are used', [], 0],
    ['one color is used', [PALETTE_HEX[0]], 1],
    ['two colors are used', [PALETTE_HEX[0], PALETTE_HEX[1]], 2],
    ['every color is used (wraps around)', [...PALETTE_HEX], 0],
    ['a used color differs only in case', [PALETTE_HEX[0].toUpperCase()], 1],
    ['a custom radial-picker hex is used', [PALETTE_HEX[0], '#ab1234'], 1],
  ])('picks the right palette slot when %s', (_, used, index) => {
    expect(nextUnusedColor(used)).toBe(PALETTE_HEX[index]);
  });
});
