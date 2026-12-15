/**
 * The rule behind the canonical-scale speed limits (DKT-670).
 *
 * A fixed limit in milliseconds fails whenever CI hands out a slower machine,
 * and a single cold read fails on any busy moment. So each read is timed on
 * several fresh servers, each time next to a pass of a fixed calculation
 * (calibration.ts), and converted to the time the reference machine would
 * need. A machine slow throughout slows both, so the result stays the same.
 *
 * Two conversions are made: fastest read over fastest pass, and middle read
 * over middle pass. A read is slow only when both say so. The fastest ignores
 * busy moments, but on a throttled machine one pass can be lucky; the middle
 * one isn't moved by that. A slower Docket raises both.
 */

/**
 * The usual fastest pass on an AMD EPYC 7763, common among hosted runners and
 * one of the two slowest measured. Limits are in ms on that machine.
 */
export const REFERENCE_PASS_MS = 240;

/**
 * The Work page's limits, against the higher of a run's Board and List results.
 * First read: 33 of 34 ordinary hosted runs were at most 255 ms and one was
 * 283 ms; with Docket made 30% slower, 13 runs were at least 294 ms. After a
 * write: 232, 270 and 267 ms. Replaying the check on those samples, these
 * limits pass all 34 and fail all 13; a first-read limit of 295 ms already
 * misses three. See DKT-670.
 */
export const COLD_WORK_FIRST_MS = 290;
export const COLD_WORK_POST_WRITE_MS = 280;

/** One read, and the calibration pass timed on the same machine just before it. */
export interface SpeedSample {
  calibration: number;
  ms: number;
}

export interface SpeedVerdict {
  ok: boolean;
  /** The time the limit is compared with, in ms on the reference machine. */
  adjusted: number;
  /** Every number the verdict came from, for the CI log. */
  line: string;
}

export function judgeSpeed(
  name: string,
  samples: readonly SpeedSample[],
  limitMs: number,
): SpeedVerdict {
  const reads = samples.map((sample) => sample.ms);
  const passes = samples.map((sample) => sample.calibration);
  const fastest = (Math.min(...reads) * REFERENCE_PASS_MS) / Math.min(...passes);
  const middle = (median(reads) * REFERENCE_PASS_MS) / median(passes);
  const adjusted = Math.min(fastest, middle);
  const ok = adjusted < limitMs;
  const list = (values: number[]) => values.map((value) => value.toFixed(0)).join(' ');
  return {
    ok,
    adjusted,
    line:
      `${ok ? 'ok  ' : 'SLOW'} ${name}: ${adjusted.toFixed(0)} of ${limitMs} ms on the reference machine` +
      ` (by fastest ${fastest.toFixed(0)}, by middle ${middle.toFixed(0)};` +
      ` samples ${list(reads)} ms; calibration ${list(passes)} ms, reference ${REFERENCE_PASS_MS})`,
  };
}

/** A read, and the read it is compared with, timed in the same round on the same machine. */
export interface RatioSample {
  base: number;
  ms: number;
}

/**
 * A limit stated as a multiple of another read timed in the same rounds, such
 * as a switch on against the same read with it off (DKT-659). The other read
 * stands in for the calibration pass. Unlike `judgeSpeed`, the middle ratio
 * decides: a round with the base and the read side by side has no lucky pass to
 * guard against, and one fast round must not hide a lasting slowdown. The
 * fastest ratio is printed for the log only.
 */
export function judgeRatio(
  name: string,
  samples: readonly RatioSample[],
  limit: number,
): SpeedVerdict {
  const reads = samples.map((sample) => sample.ms);
  const bases = samples.map((sample) => sample.base);
  const fastest = Math.min(...reads) / Math.min(...bases);
  const middle = median(reads) / median(bases);
  const adjusted = middle;
  const ok = adjusted <= limit;
  const list = (values: number[]) => values.map((value) => value.toFixed(2)).join(' ');
  return {
    ok,
    adjusted,
    line:
      `${ok ? 'ok  ' : 'SLOW'} ${name}: ${adjusted.toFixed(3)} of ${limit} times the base` +
      ` (by middle; by fastest ${fastest.toFixed(3)};` +
      ` samples ${list(reads)} ms; base ${list(bases)} ms)`,
  };
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}
