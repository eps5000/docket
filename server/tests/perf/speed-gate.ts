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
 * The Work page's limits. The higher of a run's two first reads (Board and
 * List) was at most 330 ms in 26 ordinary hosted runs on six processor types,
 * and at least 367 ms in six runs with Docket made 30% slower. The limit sits
 * midway. A read after a write was at most 300 ms in the ordinary runs.
 */
export const COLD_WORK_FIRST_MS = 350;
export const COLD_WORK_POST_WRITE_MS = 320;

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

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}
