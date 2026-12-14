/** The rule behind the Work page's speed limits: one cold read against a fixed time. */
export const COLD_WORK_FIRST_MS = 480;

export interface SpeedSample {
  calibration: number;
  ms: number;
}

export interface SpeedVerdict {
  ok: boolean;
  adjusted: number;
  line: string;
}

export function judgeSpeed(
  name: string,
  samples: readonly SpeedSample[],
  limitMs: number,
): SpeedVerdict {
  const adjusted = samples[0]!.ms;
  return { ok: adjusted < limitMs, adjusted, line: `${name}: ${adjusted} ms, limit ${limitMs} ms` };
}
