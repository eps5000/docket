// The checker has to catch each kind of mistake: node --test docs/workflow-map/v2/check.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { check } from './check.mjs';
import { machines } from './model.mjs';

const broken = (change) => {
  const copy = structuredClone(machines);
  change(copy);
  return check(copy).join('\n');
};
const move = (m, from, on) => m.states[from].out.find((g) => g.on === on);

test('the model passes', () => assert.deepEqual(check(machines), []));
const cases = {
  'contract does not line up': [
    (m) => (move(m.ticket, 'Checking tests', 'tests match their cases').gives = []),
    /enters Building without "tests locked"/,
  ],
  'starts without its contract': [(m) => delete m.ticket.born, /starts without "has a producer"/],
  'no way out': [(m) => (m.run.states.Lost.out = []) && (m.run.always = []), /Lost: no way out/],
  'no time limit': [(m) => delete m.ticket.states.Building.limit, /Building: no time limit/],
  'owner has no packet': [(m) => delete m.epic.states['Spec review'].ask, /no packet/],
  'two answers for one event': [
    (m) => m.ticket.states.Merging.out.push({ ...m.ticket.states.Merging.out[0], to: 'Building' }),
    /leads two ways/,
  ],
  'loop with no limit': [
    (m) => delete move(m.ticket, 'Checking work', 'something differs').bound,
    /loop with no limit/,
  ],
  'limit with no next step': [
    (m) =>
      (m.ticket.states.Merging.out = m.ticket.states.Merging.out.filter(
        (g) => !g.on.includes('4th'),
      )),
    /Merging: "clashes with main" stops after 3/,
  ],
  'nothing listens': [
    (m) => (m.ticket.states['On dev'].out = m.ticket.states['On dev'].out.slice(1)),
    /nothing listens|nothing sends/,
  ],
  'message arrives at a bad time': [
    (m) => delete m.epic.late['all tickets done'],
    /"all tickets done" arriving in/,
  ],
  'state that is never reached': [
    (m) => (m.epic.states.Extra = { ...m.epic.states.Held }),
    /Extra: can never be reached/,
  ],
};
for (const [name, [change, expected]] of Object.entries(cases))
  test(name, () => assert.match(broken(change), expected));
