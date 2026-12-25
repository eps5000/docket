import { noticeWords } from '@docket/shared';
import { compare, measure, type Quarter } from '../rule.js';
import { advance } from '../lifecycle.js';

export const usage = {
  check: 'usage',
  evaluate(data: ReadonlyMap<number, Quarter>, at: number) {
    return compare((t) => measure(data, t), at);
  },
  advance,
  words: noticeWords,
} as const;
