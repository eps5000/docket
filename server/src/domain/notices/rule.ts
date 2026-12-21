export type Quarter = {
  slots: readonly {
    session_id: string;
    responses: number;
    confident_tokens: number;
    ambiguous_tokens: number;
  }[];
  limits: ReadonlyMap<string, { percent: number; reset: number }>;
};
export type Window = {
  tokens: number;
  responses: number;
  totals: Map<string, number>;
  limits: Map<string, number | null>;
};
export type Sample =
  | { status: 'unavailable' }
  | { status: 'learning'; workingHours: number }
  | {
      status: 'ready';
      workingHours: number;
      tokens: number;
      typical: number;
      busy: number;
      p99: number;
      sessions: string[];
      limits: Map<string, { rise: number; busy: number } | null>;
      unexpected?: boolean;
    };
export function measure(data: ReadonlyMap<number, Quarter>, at: number): Window | null {
  void data;
  void at;
  return null;
}
export function compare(read: (at: number) => Window | null, at: number): Sample {
  void read;
  void at;
  return { status: 'unavailable' };
}
