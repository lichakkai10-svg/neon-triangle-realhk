import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { RENDER_BUDGET, SCALE } from '../core/GameConfig';

function collectSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__') continue;
      out.push(...collectSourceFiles(full));
    } else if (entry.name.endsWith('.ts') || entry.name.endsWith('.html') || entry.name.endsWith('.css')) {
      out.push(full);
    }
  }
  return out;
}

describe('Neon Triangle Invariants & Trademark Compliance', () => {
  it('enforces exact 1:1 scale and rendering budget invariants', () => {
    expect(SCALE.HUMAN_HEIGHT).toBe(1.8);
    expect(SCALE.CAR_LENGTH).toBe(4.4);
    expect(SCALE.CAR_HEIGHT).toBe(1.4);
    expect(RENDER_BUDGET.MAX_DRAW_CALLS_PER_ZONE).toBeLessThanOrEqual(250);
    expect(RENDER_BUDGET.MAX_DYNAMIC_SHADOW_LIGHTS).toBeLessThanOrEqual(2);
  });

  it('contains zero forbidden trademark or franchise strings across source and HTML', () => {
    const root = path.resolve(process.cwd());
    const files = [path.join(root, 'index.html'), ...collectSourceFiles(path.join(root, 'src'))];
    const forbidden = [
      /\bGTA\b/i,
      /7-Eleven/i,
      /McDonald/i,
      /麥當勞/,
      /九巴/,
      /賽馬會/,
      /\bNissan\b/i,
      /\bRolex\b/i,
    ];

    const violations: string[] = [];
    for (const file of files) {
      const text = fs.readFileSync(file, 'utf8');
      for (const rx of forbidden) {
        if (rx.test(text)) {
          violations.push(`${path.relative(root, file)} matched ${rx}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('includes public/CREDITS.txt for asset attribution compliance', () => {
    const creditsPath = path.resolve(process.cwd(), 'public/CREDITS.txt');
    expect(fs.existsSync(creditsPath)).toBe(true);
    const content = fs.readFileSync(creditsPath, 'utf8');
    expect(content).toContain('NEON TRIANGLE');
  });
});
