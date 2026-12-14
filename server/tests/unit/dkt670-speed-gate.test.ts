/**
 * The speed gate's rule (DKT-670), on samples recorded from GitHub-hosted
 * runners (run 49281862268, Work board first read at canonical scale). The
 * gate itself runs in tests/perf/scale.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { judgeSpeed, type SpeedSample } from '../perf/speed-gate.js';

/** The first-read limit when these samples were recorded. The live one moves with Docket. */
const RECORDED_LIMIT_MS = 350;

/** Pair each calibration pass with the read timed after it, both in ms. */
function samples(calibration: string, reads: string): SpeedSample[] {
  const passes = calibration.split(' ').map(Number);
  return reads.split(' ').map((ms, i) => ({ calibration: passes[i]!, ms: Number(ms) }));
}

/** Today's Docket on ordinary runners. */
const ORDINARY: Record<string, SpeedSample[]> = {
  'Intel 6975P-C': samples('175 167 167 165 188', '321 224 214 207 226'),
  'AMD 9V45, the highest ordinary result': samples('173 181 239 186 187', '325 240 253 230 236'),
  'AMD 9V74': samples('197 193 201 197 196', '359 246 296 235 294'),
  'AMD 7763': samples('257 258 250 247 251', '453 299 300 291 311'),
  'Intel 8370C, busy': samples('271 274 284 283 275', '535 374 449 348 426'),
};

/** The same Docket on a runner held to 60% of one core, or with every core kept busy. */
const SLOW_MACHINE: Record<string, SpeedSample[]> = {
  'AMD 7763 at 60%': samples('443 475 440 440 684', '1111 601 924 536 686'),
  'AMD 9V45 at 60%': samples(
    '194 281 237 294 239 285 291 299 293 287',
    '695 409 325 361 316 475 306 313 304 371',
  ),
  'AMD 7763 at 60%, again': samples(
    '451 514 444 498 507 487 501 511 531 409',
    '1499 787 593 700 660 777 598 958 534 886',
  ),
  'Intel 6975P-C, all cores busy': samples(
    '434 430 494 471 411 304 476 247 372 461',
    '805 536 546 569 379 405 585 347 358 574',
  ),
};

/** Docket made 30% slower on ordinary runners. */
const SLOWER_DOCKET: Record<string, SpeedSample[]> = {
  'Intel 6973P-C': samples(
    '180 169 236 185 181 227 181 173 172 175',
    '460 314 358 315 296 373 298 302 329 312',
  ),
  'AMD 7763': samples(
    '267 271 262 262 275 273 305 257 254 257',
    '636 441 402 412 427 410 445 394 391 402',
  ),
  'AMD 9V45, the fastest machine': samples(
    '177 174 193 171 177 171 171 168 168 176',
    '399 285 348 269 315 254 278 277 282 282',
  ),
};

const judge = (list: readonly SpeedSample[]) => judgeSpeed('Work', list, RECORDED_LIMIT_MS);

describe('the Work speed gate (DKT-670)', () => {
  it.each(Object.entries(ORDINARY))('passes on an ordinary runner: %s', (_, list) => {
    expect(judge(list)).toMatchObject({ ok: true });
  });

  it.each(Object.entries(SLOW_MACHINE))('passes on a machine slow throughout: %s', (_, list) => {
    expect(judge(list)).toMatchObject({ ok: true });
  });

  it('gives a run the same result on a machine half as fast', () => {
    for (const list of Object.values(ORDINARY)) {
      const halfSpeed = list.map((s) => ({ calibration: s.calibration * 2, ms: s.ms * 2 }));
      expect(judge(halfSpeed)).toMatchObject({ ok: true });
      expect(judge(halfSpeed).adjusted).toBeCloseTo(judge(list).adjusted);
    }
  });

  it('passes when one read meets a busy moment', () => {
    for (const list of Object.values(ORDINARY))
      for (let i = 0; i < list.length; i++)
        expect(judge(list.map((s, at) => (at === i ? { ...s, ms: s.ms + 600 } : s))).ok).toBe(true);
  });

  it.each(Object.entries(SLOWER_DOCKET))(
    'fails when Docket is slower by 30 percent: %s',
    (_, list) => {
      expect(judge(list)).toMatchObject({ ok: false });
      expect(judge(list.slice(0, 5)), 'before any extra samples').toMatchObject({ ok: false });
    },
  );

  it('fails when every read takes 1,000 ms longer', () => {
    for (const list of [...Object.values(ORDINARY), ...Object.values(SLOW_MACHINE)])
      expect(judge(list.map((s) => ({ ...s, ms: s.ms + 1_000 }))).ok).toBe(false);
  });

  it('prints every sample and every calibration pass', () => {
    const { line } = judge(ORDINARY['AMD 7763']!);
    expect(line).toContain('samples 453 299 300 291 311 ms');
    expect(line).toContain('calibration 257 258 250 247 251 ms');
  });
});
