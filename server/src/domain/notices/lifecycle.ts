import type { Sample } from './rule.js';
export type Notice = {
  opened: number;
  closed: number | null;
  asks: number[];
  sessions: string[];
  limits: string[];
  foundLater: boolean;
};
export type State = { latest?: Notice; history?: Notice[] };
export function advance(
  state: State,
  steps: readonly { at: number; sample: Sample }[],
  asOf: number,
): State {
  void steps;
  void asOf;
  return state;
}
