/**
 * The speed gate's rule (DKT-670), on samples recorded from GitHub-hosted
 * runners (run 49281862268, Work board first read at canonical scale). The
 * gate itself runs in tests/perf/scale.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { judgeRatio, judgeSpeed, type SpeedSample } from '../perf/speed-gate.js';

/** The first-read limit when the samples below were recorded. The live one moves with Docket. */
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

/**
 * After Work stopped reading its tickets twice, with the limits chosen then
 * (runs 49293603115 and 49295748797).
 */
const LATER_LIMITS = { first: 290, postWrite: 280 };

/**
 * The highest of 34 ordinary runs, on an AMD 9V45: about 20% above others on
 * that processor with the same calibration, in all four reads.
 */
const ODD_MACHINE: [string, number, SpeedSample[]][] = [
  [
    'Board, first read',
    LATER_LIMITS.first,
    samples('193 184 182 198 183 189 188 177 179 171', '337 224 220 217 213 221 215 214 208 204'),
  ],
  [
    'Board, after a write',
    LATER_LIMITS.postWrite,
    samples('193 184 182 198 183 189 188 177 179 171', '234 213 195 208 257 230 198 204 197 203'),
  ],
  [
    'List, first read',
    LATER_LIMITS.first,
    samples('215 194 190 186 199 218 173 178 186 173', '254 214 253 206 221 246 224 226 266 203'),
  ],
  [
    'List, after a write',
    LATER_LIMITS.postWrite,
    samples('215 194 190 186 199 218 173 178 186 173', '214 194 216 209 194 195 205 201 204 196'),
  ],
];

/** Docket made 30% slower: List first reads on two other processors. */
const LATER_SLOWER_DOCKET: Record<string, SpeedSample[]> = {
  'AMD 7763': samples(
    '245 254 244 242 258 243 230 226 229 233',
    '365 320 329 309 322 375 295 287 295 287',
  ),
  'Intel 6975P-C': samples(
    '160 163 161 159 161 160 154 151 151 154',
    '253 201 207 203 199 198 205 197 197 204',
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

  it.each(ODD_MACHINE)(
    'passes on the odd machine the calibration does not see: %s',
    (_, limit, list) => {
      expect(judgeSpeed('Work', list, limit)).toMatchObject({ ok: true });
    },
  );

  it.each(Object.entries(LATER_SLOWER_DOCKET))(
    'fails when the faster Docket is slower by 30 percent: %s',
    (_, list) => {
      expect(judgeSpeed('Work', list, LATER_LIMITS.first)).toMatchObject({ ok: false });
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

describe('a limit as a multiple of another read in the same run (DKT-659)', () => {
  /** Rounds of the switch-off read (base) and the switch-on read (ms), in ms. */
  const rounds = (base: string, reads: string) => {
    const bases = base.split(' ').map(Number);
    return reads.split(' ').map((ms, i) => ({ base: bases[i]!, ms: Number(ms) }));
  };
  const today = rounds('12 12.4 11.8 12.1 12.6 12 12.2', '15.6 16.1 15.4 15.9 16.3 15.7 16');

  it('passes a read within the limit, on a machine half as fast too', () => {
    expect(judgeRatio('switch on', today, 1.46)).toMatchObject({ ok: true });
    const half = today.map((s) => ({ base: s.base * 2, ms: s.ms * 2 }));
    expect(judgeRatio('switch on', half, 1.46).adjusted).toBeCloseTo(
      judgeRatio('switch on', today, 1.46).adjusted,
    );
  });

  it('passes when one read meets a busy moment', () => {
    for (let i = 0; i < today.length; i++)
      expect(
        judgeRatio(
          'switch on',
          today.map((s, at) => (at === i ? { ...s, ms: s.ms * 3 } : s)),
          1.46,
        ).ok,
      ).toBe(true);
  });

  it('fails when the read is 20 percent slower than the limit allows', () => {
    const slower = today.map((s) => ({ ...s, ms: s.base * 1.46 * 1.2 }));
    expect(judgeRatio('switch on', slower, 1.46)).toMatchObject({ ok: false });
  });

  it('fails a lasting slowdown that one fast round would hide', () => {
    // One round at 1.45, eight at 1.55: the fastest ratio passes, the middle one doesn't.
    const lasting = [14.5, 15.5, 15.5, 15.5, 15.5, 15.5, 15.5, 15.5, 15.5].map((ms) => ({
      base: 10,
      ms,
    }));
    expect(judgeRatio('switch on', lasting, 1.46)).toMatchObject({ ok: false });
  });

  it('prints every sample and every base', () => {
    const { line } = judgeRatio('switch on', today, 1.46);
    expect(line).toContain('samples 15.60 16.10');
    expect(line).toContain('base 12.00 12.40');
  });
});
