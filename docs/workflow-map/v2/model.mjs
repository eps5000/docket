// The ideal workflow as data. check.mjs proves it, render.mjs draws it.
// Nobody sets a state. People and agents record facts; Docket's code makes the move.
//
// state(who, means, { holds, limit, ask, out })
//   holds  facts that are always true in this state (its entry contract)
//   limit  [time, what Docket does when it passes]; required unless the owner acts
//   ask    'packet' = Docket asks the owner; 'own' = the owner starts it when they like
// born     facts that are already true when something starts in a later state
// late     what happens when a message arrives in a state that is not waiting for it
// go(on, to, { by, gives, clears, bound, sends })
//   on     what happened; '@x' means it is sent by another machine
//   by     whose recorded fact triggers it; default 'docket' (computed by code)
//   bound  why a loop through this move cannot run forever
//   sends  ['machine:signal']
const state = (who, means, o = {}) => ({ who, means, holds: [], out: [], ...o });
const go = (on, to, o = {}) => ({ on, to, by: 'docket', gives: [], clears: [], sends: [], ...o });
const end = (means, holds = []) => ({ who: 'nobody', means, holds, out: [], end: true });

export const machines = {
  project: {
    title: 'Project setup',
    start: ['Connecting'],
    states: {
      Connecting: state(
        'owner',
        'The owner picks a folder or GitHub repo; Docket reads it and prefills the rest',
        {
          ask: 'own',
          out: [
            go('folder and repo read', 'Setting rules', { gives: ['folder known', 'repo known'] }),
            go('no Git or no GitHub repo', 'Creating repo', { gives: ['folder known'] }),
            go('already a Docket project', 'Already here'),
            go('owner stops', 'Abandoned', { by: 'owner' }),
          ],
        },
      ),
      'Creating repo': state('docket', 'Docket creates a private repo once the owner agrees', {
        holds: ['folder known'],
        limit: ['10 minutes', 'show the error on the setup screen'],
        out: [
          go('repo created', 'Setting rules', { gives: ['repo known'] }),
          go('owner declines or it fails', 'Connecting', { by: 'owner', clears: ['folder known'] }),
        ],
      }),
      'Setting rules': state(
        'owner',
        'The owner answers the project rules, prefilled from what was found',
        {
          ask: 'own',
          holds: ['folder known', 'repo known'],
          out: [
            go('rules answered', 'Installing', { by: 'owner', gives: ['rules set'] }),
            go('owner stops', 'Abandoned', { by: 'owner' }),
          ],
        },
      ),
      Installing: state('docket', 'Docket connects the agents and installs their files', {
        holds: ['folder known', 'repo known', 'rules set'],
        limit: ['10 minutes', 'move to Setup problem'],
        out: [
          go('files installed', 'Testing setup', { gives: ['agents connected'] }),
          go('install fails or times out', 'Setup problem'),
        ],
      }),
      'Testing setup': state(
        'docket',
        'Docket proves an agent can connect, read the repo and open a PR',
        {
          holds: ['folder known', 'repo known', 'rules set', 'agents connected'],
          limit: ['10 minutes', 'move to Setup problem'],
          out: [
            go('every check passes', 'Studying', { gives: ['setup proven'] }),
            go('a check fails', 'Setup problem'),
          ],
        },
      ),
      'Setup problem': state('owner', 'Something only the owner can fix, such as a sign-in', {
        ask: 'packet',
        holds: ['folder known', 'repo known', 'rules set'],
        out: [
          go('owner says it is fixed', 'Installing', { by: 'owner', clears: ['agents connected'] }),
          go('owner stops', 'Abandoned', { by: 'owner' }),
        ],
      }),
      Studying: state(
        'coordinator',
        'An agent studies the code, writes the playbook and proves it by running it',
        {
          holds: ['rules set', 'setup proven'],
          limit: ['4 hours', 'tell the owner what is taking so long'],
          out: [
            go('playbook runs as written', 'Ready', { by: 'verifier', gives: ['playbook saved'] }),
            go('app will not start or tests fail', 'Ready, with problems', {
              by: 'verifier',
              gives: ['playbook saved', 'problems listed'],
            }),
          ],
        },
      ),
      Ready: state('coordinator', 'Features, epics and tickets can start', {
        holds: ['rules set', 'setup proven', 'playbook saved'],
        limit: [
          'none: lasting state',
          'playbook facts are rechecked when the code they describe changes',
        ],
        out: [go('owner archives it', 'Archived', { by: 'owner' })],
      }),
      'Ready, with problems': state(
        'coordinator',
        'Work can start, and the known problems are shown',
        {
          holds: ['rules set', 'setup proven', 'playbook saved', 'problems listed'],
          limit: ['none: lasting state', 'the problems stay on the project page until fixed'],
          out: [
            go('problems fixed and proven', 'Ready', {
              by: 'verifier',
              clears: ['problems listed'],
            }),
            go('owner archives it', 'Archived', { by: 'owner' }),
          ],
        },
      ),
      Archived: end('Kept for reference'),
      'Already here': end('The existing project is opened'),
      Abandoned: end('Setup stopped; can be started again'),
    },
  },

  feature: {
    title: 'Feature',
    start: ['Stub'],
    states: {
      Stub: state('owner', 'A name, a sentence or two and the original ideas', {
        ask: 'own',
        out: [
          go('owner opens its chat', 'Being assessed', { by: 'owner' }),
          go('same as another feature', 'Merged', { by: 'owner' }),
          go('owner drops it', 'Dropped', { by: 'owner', gives: ['reason saved'] }),
        ],
      }),
      'Being assessed': state('feature owner', 'The chat works out the brief, phases and slices', {
        limit: ['none while the owner is away', 'keeps its place; never nags'],
        out: [
          go('brief complete', 'Brief review', {
            by: 'feature owner',
            gives: ['brief written', 'next phase sliced', 'slices sized'],
          }),
          go('it is really two features', 'Stub', {
            by: 'owner',
            bound: 'each split is an owner choice',
          }),
          go('same as another feature', 'Merged', { by: 'owner' }),
          go('owner drops it', 'Dropped', { by: 'owner', gives: ['reason saved'] }),
        ],
      }),
      'Brief review': state('owner', 'The owner approves this version of the feature page', {
        ask: 'packet',
        holds: ['brief written', 'next phase sliced', 'slices sized'],
        out: [
          go('owner approves', 'Active', {
            by: 'owner',
            gives: ['brief approved'],
            sends: ['phase:brief approved'],
          }),
          go('owner wants changes', 'Being assessed', {
            by: 'owner',
            clears: ['brief written', 'next phase sliced', 'slices sized'],
          }),
          go('owner drops it', 'Dropped', { by: 'owner', gives: ['reason saved'] }),
        ],
      }),
      Active: state(
        'feature owner',
        'Phases are planned, built or landed; upkeep tickets have a home',
        {
          holds: ['brief approved'],
          limit: ['none: lasting state', 'wakes on a new idea, a phase landing or a problem'],
          out: [
            go('owner wants a new version', 'Being assessed', {
              by: 'owner',
              clears: ['brief written', 'next phase sliced', 'slices sized'],
            }),
            go('@phase landed', 'Active', { bound: 'once per phase' }),
            go('@phase does not work', 'Being assessed', {
              clears: ['brief written', 'next phase sliced', 'slices sized'],
              bound: 'once per stopped phase',
            }),
            go('owner retires it', 'Retired', {
              by: 'owner',
              gives: ['reason saved'],
              sends: ['prototype:feature retired'],
            }),
          ],
        },
      ),
      Merged: end('Its ideas and history moved to the other feature'),
      Dropped: end('Kept with the reason so it does not come back as new', ['reason saved']),
      Retired: end('No more phases or upkeep', ['reason saved']),
    },
    late: {
      'phase landed':
        'In Being assessed or Brief review the page is updated in place; ended features keep a note',
      'phase does not work':
        'In Being assessed or Brief review it is added to the open chat; ended features keep a note',
    },
  },

  phase: {
    title: 'Phase of a feature',
    start: ['Later'],
    states: {
      Later: state('owner', 'In the roadmap order, kept light', {
        ask: 'own',
        out: [
          go('@brief approved', 'Drawing the vision', { gives: ['brief approved'] }),
          go('owner removes it', 'Stopped', { by: 'owner', gives: ['reason saved'] }),
        ],
      }),
      'Drawing the vision': state(
        'feature owner',
        'The main screens, how you move between them and the parts they share, built from the real product',
        {
          holds: ['brief approved'],
          limit: ['1 day', 'tell the coordinator'],
          out: [
            go('every main journey can be clicked through', 'Vision review', {
              by: 'verifier',
              gives: ['vision drawn'],
            }),
            go('nothing on screen, or one epic is enough', 'Splitting', {
              by: 'feature owner',
              gives: ['vision agreed'],
            }),
          ],
        },
      ),
      'Vision review': state('owner', 'The owner plays with the whole journey before it is split', {
        ask: 'packet',
        holds: ['brief approved', 'vision drawn'],
        out: [
          go('owner approves', 'Splitting', {
            by: 'owner',
            gives: ['vision agreed'],
            sends: ['prototype:vision approved'],
          }),
          go('owner wants changes', 'Drawing the vision', {
            by: 'owner',
            clears: ['vision drawn'],
          }),
          go('owner wants the feature to do something else', 'Later', {
            by: 'owner',
            clears: ['brief approved', 'vision drawn'],
            sends: ['feature:phase does not work'],
          }),
        ],
      }),
      Splitting: state(
        'feature owner',
        'Checks code and other epics, then proposes epics, order, borders and which epic owns each screen',
        {
          holds: ['brief approved', 'vision agreed'],
          limit: ['1 day', 'tell the coordinator'],
          out: [
            go('split covers every requirement', 'Split review', {
              by: 'feature owner',
              gives: ['phase plan written', 'requirements covered', 'each screen has one owner'],
            }),
            go('the phase cannot work', 'Stopped', {
              by: 'feature owner',
              gives: ['reason saved'],
              sends: ['feature:phase does not work'],
            }),
          ],
        },
      ),
      'Split review': state('owner', 'The owner approves the epics and their order', {
        ask: 'packet',
        holds: [
          'brief approved',
          'phase plan written',
          'requirements covered',
          'vision agreed',
          'each screen has one owner',
        ],
        out: [
          go('owner approves', 'Running', {
            by: 'owner',
            gives: ['split approved'],
            sends: ['epic:epic created'],
          }),
          go('owner wants changes', 'Splitting', {
            by: 'owner',
            clears: ['phase plan written', 'requirements covered', 'each screen has one owner'],
          }),
        ],
      }),
      Running: state('coordinator', 'Its epics are planned, built and released', {
        holds: ['brief approved', 'split approved', 'vision agreed'],
        limit: ['none: each epic has its own limits', 'the roadmap shows what holds it up'],
        out: [
          go('@epic finished', 'Checking result', { gives: ['all epics ended'] }),
          go('an epic shows the split is wrong', 'Splitting', {
            by: 'feature owner',
            clears: ['phase plan written', 'requirements covered', 'split approved'],
            bound: 'each new split needs owner approval',
          }),
          go('owner stops it', 'Stopped', {
            by: 'owner',
            gives: ['reason saved'],
            sends: ['epic:phase stopped'],
          }),
        ],
      }),
      'Checking result': state('feature owner', 'Is the original problem solved?', {
        holds: ['brief approved', 'split approved', 'all epics ended'],
        limit: ['1 day', 'tell the coordinator'],
        out: [
          go('result recorded', 'Landed', {
            by: 'feature owner',
            gives: ['result recorded'],
            sends: ['feature:phase landed'],
          }),
        ],
      }),
      Landed: end('Live, with the result on the feature page', ['result recorded']),
      Stopped: end('Not going ahead', ['reason saved']),
    },
    late: {
      'brief approved':
        'Once a phase is running, a new brief updates epics that have not started and asks the owner about ones being built',
      'epic finished': 'Counted; it only matters in Running, when it is the last one',
    },
  },

  prototype: {
    title: 'Feature prototype (one per feature)',
    start: ['Waiting for a vision'],
    always: [go('@feature retired', 'Retired', { gives: ['reason saved'] })],
    states: {
      'Waiting for a vision': state('docket', 'Nothing agreed yet', {
        limit: ['none: waits for the phase or its only epic', 'the phase limit applies'],
        out: [
          go('@vision approved', 'Agreed', { gives: ['all journeys pass'] }),
          go('@slice proposed', 'Trying a slice'),
        ],
      }),
      Agreed: state('docket', 'The one approved picture of the feature; nobody edits it directly', {
        holds: ['all journeys pass'],
        limit: ['none: lasting state', 'changes wait in a queue and go in one at a time'],
        out: [
          go('@vision approved', 'Agreed', { bound: 'once per phase' }),
          go('@slice proposed', 'Trying a slice', { bound: 'the epic has max 3 tries' }),
          go('@slice approved', 'Locking a slice', { bound: 'each needs owner approval' }),
          go('@shared change agreed', 'Changing a shared part', {
            clears: ['all journeys pass'],
            bound: 'each is agreed by the feature owner or the owner',
          }),
          go('@epic live', 'Matching the product', {
            clears: ['all journeys pass'],
            bound: 'once per epic',
          }),
          go('@epic removed', 'Matching the product', {
            clears: ['all journeys pass'],
            bound: 'once per epic',
          }),
        ],
      }),
      'Trying a slice': state(
        'docket',
        'On a copy, every approved journey runs again with the new slice',
        {
          limit: ['30 minutes', 'tell the feature owner'],
          out: [
            go('every journey passes', 'Agreed', {
              gives: ['all journeys pass'],
              sends: ['epic:slice fits'],
            }),
            go('a journey breaks', 'Agreed', {
              gives: ['all journeys pass'],
              sends: ['epic:slice does not fit'],
            }),
          ],
        },
      ),
      'Locking a slice': state(
        'docket',
        'Runs once more, in case another epic went in first, then the slice becomes part of the picture',
        {
          holds: ['all journeys pass'],
          limit: ['30 minutes', 'tell the feature owner'],
          out: [
            go('every journey passes', 'Agreed', { sends: ['epic:slice locked'] }),
            go('a journey breaks', 'Agreed', { sends: ['epic:slice does not fit'] }),
          ],
        },
      ),
      'Changing a shared part': state(
        'feature owner',
        'Navigation or another shared part is changed once, for everyone',
        {
          limit: ['4 hours', 'tell the coordinator'],
          out: [
            go('changed and every journey passes', 'Agreed', {
              gives: ['all journeys pass'],
              sends: ['epic:shared part changed'],
            }),
          ],
        },
      ),
      'Matching the product': state('feature owner', 'Brought in line with what is really live', {
        limit: ['1 day', 'tell the coordinator'],
        out: [
          go('matches and every journey passes', 'Agreed', {
            by: 'verifier',
            gives: ['all journeys pass'],
          }),
        ],
      }),
      Retired: end('Kept with the feature', ['reason saved']),
    },
    late: {
      'vision approved': 'Waits in the queue; one change at a time',
      'slice proposed': 'Waits in the queue; one change at a time',
      'slice approved': 'Waits in the queue; one change at a time',
      'shared change agreed': 'Waits in the queue; one change at a time',
      'epic live': 'Waits in the queue; one change at a time',
      'epic removed': 'Waits in the queue; one change at a time',
    },
  },

  epic: {
    title: 'Epic',
    start: ['Waiting to plan'],
    always: [
      go('owner cancels it', 'Canceling', {
        by: 'owner',
        gives: ['reason saved'],
        sends: ['ticket:epic canceled'],
      }),
      go('@phase stopped', 'Canceling', {
        gives: ['reason saved'],
        sends: ['ticket:epic canceled'],
      }),
    ],
    states: {
      'Waiting to plan': state(
        'owner',
        'Created from an approved slice; Docket says when planning is due',
        {
          ask: 'own',
          out: [
            go('@epic created', 'Waiting to plan', { bound: 'once, at creation' }),
            go('owner clicks Start Planning', 'Writing the spec', { by: 'owner' }),
          ],
        },
      ),
      'Writing the spec': state('producer', 'Chat with the owner until nothing important is open', {
        limit: ['none while the owner is away', 'keeps its place'],
        out: [
          go('spec written, no open questions', 'Spec review', {
            by: 'producer',
            gives: ['spec written'],
          }),
        ],
      }),
      'Spec review': state('owner', 'The owner approves what it must do', {
        ask: 'packet',
        holds: ['spec written'],
        out: [
          go('approved, something on screen', 'Prototyping', {
            by: 'owner',
            gives: ['spec approved'],
          }),
          go('approved, nothing on screen', 'Planning', {
            by: 'owner',
            gives: ['spec approved', 'look agreed'],
          }),
          go('owner wants changes', 'Writing the spec', { by: 'owner', clears: ['spec written'] }),
        ],
      }),
      Prototyping: state(
        'producer',
        "Adds this epic's slice, in full detail, to the feature prototype",
        {
          holds: ['spec approved'],
          limit: ['1 day', 'tell the coordinator'],
          out: [
            go('covers every requirement', 'Checking the fit', {
              by: 'verifier',
              gives: ['prototype covers spec', 'fakes listed'],
              sends: ['prototype:slice proposed'],
            }),
            go('the approved vision already covers it', 'Planning', {
              by: 'verifier',
              gives: ['look agreed'],
            }),
            go('a shared part would have to change', 'Fit decision', {
              by: 'producer',
              gives: ['proposal written'],
            }),
            go('the spec is wrong', 'Spec review', {
              by: 'producer',
              gives: ['spec written'],
              clears: ['spec approved'],
              bound: 'each return needs owner approval',
            }),
          ],
        },
      ),
      'Checking the fit': state('docket', 'Does the slice work with everything already approved?', {
        holds: ['spec approved', 'prototype covers spec', 'fakes listed'],
        limit: ['1 hour', 'tell the producer'],
        out: [
          go('@slice fits', 'Prototype review', { gives: ['fits the whole prototype'] }),
          go('@slice does not fit', 'Prototyping', {
            clears: ['prototype covers spec', 'fakes listed'],
            bound: 'max 3, then the feature owner decides',
          }),
          go('does not fit a 4th time', 'Fit decision', { gives: ['proposal written'] }),
        ],
      }),
      'Fit decision': state('feature owner', 'Which gives way: this epic or the shared part?', {
        holds: ['spec approved', 'proposal written'],
        limit: ['4 hours', 'tell the coordinator'],
        out: [
          go('this epic adapts', 'Prototyping', {
            by: 'feature owner',
            clears: ['proposal written'],
            bound: 'max 2, then the owner decides',
          }),
          go('the shared part may change', 'Prototyping', {
            by: 'feature owner',
            clears: ['proposal written'],
            sends: ['prototype:shared change agreed'],
            bound: 'max 2, then the owner decides',
          }),
          go('it changes something approved, or a 3rd time', 'Vision decision', {
            by: 'feature owner',
          }),
        ],
      }),
      'Vision decision': state('owner', 'It would change the vision the owner approved', {
        ask: 'packet',
        holds: ['spec approved', 'proposal written'],
        out: [
          go('change the vision', 'Prototyping', {
            by: 'owner',
            clears: ['proposal written'],
            sends: ['prototype:shared change agreed'],
          }),
          go('keep the vision', 'Prototyping', { by: 'owner', clears: ['proposal written'] }),
          go('change what this epic does', 'Writing the spec', {
            by: 'owner',
            clears: ['proposal written', 'spec approved'],
          }),
        ],
      }),
      'Prototype review': state(
        'owner',
        'The owner plays with what is new or changed, inside the whole feature',
        {
          ask: 'packet',
          holds: [
            'spec approved',
            'prototype covers spec',
            'fakes listed',
            'fits the whole prototype',
          ],
          out: [
            go('owner approves', 'Locking the look', {
              by: 'owner',
              gives: ['slice approved'],
              sends: ['prototype:slice approved'],
            }),
            go('owner wants changes to the look', 'Prototyping', {
              by: 'owner',
              clears: ['prototype covers spec', 'fakes listed', 'fits the whole prototype'],
            }),
            go('owner wants it to do something else', 'Writing the spec', {
              by: 'owner',
              clears: [
                'spec written',
                'spec approved',
                'prototype covers spec',
                'fakes listed',
                'fits the whole prototype',
              ],
            }),
          ],
        },
      ),
      'Locking the look': state('docket', 'The approved slice becomes part of the one prototype', {
        holds: ['spec approved', 'slice approved', 'prototype covers spec', 'fakes listed'],
        limit: ['1 hour', 'tell the producer'],
        out: [
          go('@slice locked', 'Planning', { gives: ['look agreed'] }),
          go('@slice does not fit', 'Prototyping', {
            clears: ['slice approved', 'prototype covers spec', 'fakes listed'],
            bound: 'max 3, then the feature owner decides',
          }),
          go('does not fit a 4th time', 'Fit decision', { gives: ['proposal written'] }),
        ],
      }),
      Planning: state(
        'producer',
        'Technical plan and QA plan by different agents; browser tests run on the prototype',
        {
          holds: ['spec approved', 'look agreed'],
          limit: ['1 day', 'tell the coordinator'],
          out: [
            go('both plans written', 'Analyzing', {
              by: 'producer',
              gives: [
                'technical plan written',
                'QA plan written',
                'browser tests pass on prototype',
              ],
            }),
            go('the prototype has a gap', 'Prototyping', {
              by: 'QA agent',
              clears: ['look agreed', 'prototype covers spec', 'fakes listed'],
              bound: 'each return needs owner approval',
            }),
            go('more than 15 tickets or score 13', 'Planning decision', {
              by: 'producer',
              gives: ['options written'],
            }),
          ],
        },
      ),
      Analyzing: state('verifier', 'Do the spec, prototype and both plans agree?', {
        holds: [
          'spec approved',
          'look agreed',
          'technical plan written',
          'QA plan written',
          'browser tests pass on prototype',
        ],
        limit: ['2 hours', 'start another verifier'],
        out: [
          go('everything agrees', 'Plan review', { by: 'verifier', gives: ['documents agree'] }),
          go('gaps found', 'Planning', {
            by: 'verifier',
            clears: [
              'technical plan written',
              'QA plan written',
              'browser tests pass on prototype',
            ],
            bound: 'max 3, then the owner decides',
          }),
          go('gaps found a 4th time', 'Planning decision', {
            by: 'verifier',
            gives: ['options written'],
          }),
        ],
      }),
      'Plan review': state('owner', 'The owner approves the technical and QA plans', {
        ask: 'packet',
        holds: [
          'spec approved',
          'look agreed',
          'technical plan written',
          'QA plan written',
          'documents agree',
        ],
        out: [
          go('owner approves', 'Writing tickets', {
            by: 'owner',
            gives: ['plans approved'],
            sends: ['test:plans approved'],
          }),
          go('owner wants changes', 'Planning', {
            by: 'owner',
            clears: [
              'technical plan written',
              'QA plan written',
              'documents agree',
              'browser tests pass on prototype',
            ],
          }),
        ],
      }),
      'Writing tickets': state('producer', 'Splits the approved plan into tickets', {
        holds: [
          'spec approved',
          'look agreed',
          'technical plan written',
          'QA plan written',
          'documents agree',
          'plans approved',
        ],
        limit: ['4 hours', 'tell the coordinator'],
        out: [
          go('tickets written', 'Checking tickets', {
            by: 'producer',
            gives: ['tickets written'],
            sends: ['ticket:ticket planned'],
          }),
        ],
      }),
      'Checking tickets': state(
        'verifier',
        'Does every requirement and test case belong to a ticket?',
        {
          holds: [
            'spec approved',
            'look agreed',
            'technical plan written',
            'QA plan written',
            'documents agree',
            'plans approved',
            'tickets written',
          ],
          limit: ['2 hours', 'start another verifier'],
          out: [
            go('everything is covered', 'Ready', { by: 'verifier', gives: ['tickets cover plan'] }),
            go('something is missing', 'Writing tickets', {
              by: 'verifier',
              clears: ['tickets written'],
              bound: 'max 3, then the owner decides',
            }),
            go('missing a 4th time', 'Planning decision', {
              by: 'verifier',
              gives: ['options written'],
            }),
            go('tickets change something approved', 'Plan review', {
              by: 'verifier',
              clears: ['plans approved', 'tickets written'],
              bound: 'each return needs owner approval',
            }),
          ],
        },
      ),
      Ready: state('coordinator', 'Waits for its turn in roadmap order', {
        holds: [
          'spec approved',
          'look agreed',
          'plans approved',
          'tickets cover plan',
          'technical plan written',
          'QA plan written',
          'documents agree',
          'tickets written',
        ],
        limit: ['none: roadmap order decides', 'the roadmap shows what is ahead of it'],
        out: [
          go('its turn, and an agent is free', 'Building', { sends: ['ticket:epic started'] }),
          go('owner holds it', 'Held', { by: 'owner' }),
          go('@shared part changed', 'Checking tickets', {
            clears: ['tickets cover plan'],
            bound: 'once per change',
          }),
        ],
      }),
      Held: state('owner', 'The owner paused it before building', {
        ask: 'own',
        holds: [
          'spec approved',
          'look agreed',
          'plans approved',
          'tickets cover plan',
          'technical plan written',
          'QA plan written',
          'documents agree',
          'tickets written',
        ],
        out: [
          go('owner releases it', 'Checking tickets', {
            by: 'owner',
            clears: ['tickets cover plan'],
          }),
        ],
      }),
      Building: state('producer', 'Tickets are built and merged, switched off for users', {
        holds: ['spec approved', 'look agreed', 'plans approved', 'tickets cover plan'],
        limit: ['1 day with no ticket moving', 'tell the coordinator'],
        out: [
          go('@all tickets done', 'Proving', { gives: ['all tickets done'] }),
          go('@ticket needs epic decision', 'Build decision', {
            by: 'producer',
            gives: ['options written'],
          }),
          go('grown by half', 'Building', {
            by: 'feature owner',
            bound: 'asked once per 50% growth; new ideas leave the epic',
          }),
          go('@shared part changed', 'Building', {
            bound: 'once per change; affected tickets are checked before they continue',
          }),
        ],
      }),
      Proving: state(
        'verifier',
        'Switched on in dev; all test cases run together and screens are compared with the prototype',
        {
          holds: [
            'spec approved',
            'look agreed',
            'plans approved',
            'tickets cover plan',
            'all tickets done',
          ],
          limit: ['4 hours', 'tell the producer'],
          out: [
            go('all pass, users get something new', 'Owner review', {
              by: 'verifier',
              gives: ['proven together', 'differences listed'],
            }),
            go('all pass, nothing new for users', 'Going live', {
              by: 'verifier',
              gives: ['proven together', 'release agreed'],
            }),
            go('something fails or differs', 'Building', {
              by: 'verifier',
              clears: ['all tickets done'],
              sends: ['ticket:bug found in epic'],
              bound: 'max 3, then the owner decides',
            }),
            go('fails a 4th time', 'Build decision', {
              by: 'verifier',
              gives: ['options written'],
            }),
          ],
        },
      ),
      'Owner review': state('owner', 'The owner tries it on dev', {
        ask: 'packet',
        holds: [
          'spec approved',
          'look agreed',
          'plans approved',
          'tickets cover plan',
          'all tickets done',
          'proven together',
          'differences listed',
        ],
        out: [
          go('owner accepts', 'Going live', { by: 'owner', gives: ['release agreed'] }),
          go('must be fixed first', 'Building', {
            by: 'owner',
            clears: ['all tickets done', 'proven together', 'differences listed'],
            sends: ['ticket:bug found in epic'],
          }),
        ],
      }),
      'Going live': state(
        'docket',
        'Goes live straight away, or when the owner presses the button if the project asks for that',
        {
          holds: [
            'spec approved',
            'look agreed',
            'plans approved',
            'tickets cover plan',
            'all tickets done',
            'proven together',
            'release agreed',
          ],
          limit: ['30 minutes after it may go', 'tell the producer'],
          out: [
            go('@version live', 'Watching', { gives: ['live'] }),
            go('release fails', 'Build decision', { gives: ['options written'] }),
          ],
        },
      ),
      Watching: state(
        'docket',
        'Docket watches for serious problems; one is fixed by switching the epic off',
        {
          holds: [
            'spec approved',
            'look agreed',
            'plans approved',
            'tickets cover plan',
            'release agreed',
            'live',
          ],
          limit: ['1 day', 'move to Closing'],
          out: [
            go('nothing serious for 1 day', 'Closing', {
              gives: ['watch passed'],
              sends: ['ticket:remove the switch', 'prototype:epic live'],
            }),
            go('@live problem', 'Build decision', {
              gives: ['options written', 'switched off'],
              clears: ['live', 'release agreed'],
            }),
          ],
        },
      ),
      Closing: state('producer', 'Remove the switch, clean up, save the lessons', {
        holds: ['live', 'watch passed'],
        limit: ['1 day', 'tell the coordinator'],
        out: [
          go('nothing left behind', 'Done', {
            gives: ['switch removed', 'cleaned up', 'lessons saved'],
            sends: ['phase:epic finished'],
          }),
        ],
      }),
      'Planning decision': state(
        'owner',
        'Agents could not settle the plan; the packet has the options',
        {
          ask: 'packet',
          holds: ['spec approved', 'look agreed', 'options written'],
          out: [
            go('plan it this way', 'Planning', { by: 'owner', clears: ['options written'] }),
            go('change what it does', 'Writing the spec', {
              by: 'owner',
              clears: ['options written', 'spec approved', 'look agreed'],
            }),
          ],
        },
      ),
      'Build decision': state(
        'owner',
        'Agents could not settle it after approval; the packet has the options',
        {
          ask: 'packet',
          holds: [
            'spec approved',
            'look agreed',
            'plans approved',
            'tickets cover plan',
            'options written',
          ],
          out: [
            go('fix it this way', 'Building', { by: 'owner', clears: ['options written'] }),
            go('plan it again', 'Planning', {
              by: 'owner',
              clears: ['options written', 'plans approved', 'tickets cover plan'],
            }),
            go('change what it does', 'Writing the spec', {
              by: 'owner',
              clears: [
                'options written',
                'spec approved',
                'look agreed',
                'plans approved',
                'tickets cover plan',
              ],
            }),
          ],
        },
      ),
      Done: end('Live and tidy', ['live', 'switch removed', 'cleaned up', 'lessons saved']),
      Canceling: state('producer', 'Merged code that will never be switched on is removed', {
        holds: ['reason saved'],
        limit: ['1 day', 'tell the coordinator'],
        out: [
          go('nothing left behind', 'Canceled', {
            gives: ['cleaned up'],
            sends: ['phase:epic finished', 'prototype:epic removed'],
          }),
        ],
      }),
      Canceled: end('Stopped, with nothing left in the product', ['reason saved', 'cleaned up']),
    },
    late: {
      'epic created': 'Creates a new epic',
      'phase stopped': 'Already canceling',
      'all tickets done': 'Docket works it out again on entering Building, so it cannot be missed',
      'ticket needs epic decision':
        'Added to the open packet; while Held or Proving no ticket is being built',
      'version live': 'Only matters while Going live',
      'live problem': 'After Watching, it becomes an urgent bug on the feature',
      'slice fits': 'Only matters while Checking the fit',
      'slice does not fit': 'Only matters while checking or locking',
      'slice locked': 'Only matters while Locking the look',
      'shared part changed':
        'While planning, the next fit or Analyze check covers it. Held epics are always rechecked on release. After Building, Proving compares with the changed prototype',
    },
  },

  ticket: {
    title: 'Ticket',
    start: ['Sorting', 'Shaping'],
    born: { Shaping: ['has a feature', 'has a producer'] },
    always: [
      go('no longer needed', 'Closed', {
        by: 'producer',
        gives: ['reason saved'],
        sends: ['run:job gone'],
      }),
      go('@epic canceled', 'Closed', { gives: ['reason saved'], sends: ['run:job gone'] }),
    ],
    states: {
      Sorting: state('coordinator', 'A loose ticket is matched to a feature', {
        limit: ['1 day, urgent at once', 'tell the owner once, as one grouped item'],
        out: [
          go('@bug filed', 'Sorting', { bound: 'once, at creation' }),
          go('belongs to an open epic', 'Shaping', {
            by: 'coordinator',
            gives: ['has a feature', 'has a producer'],
          }),
          go('belongs to a feature', 'Upkeep list', {
            by: 'coordinator',
            gives: ['has a feature'],
            sends: ['upkeep:ticket added'],
          }),
          go('really a new idea', 'Closed', { by: 'coordinator', gives: ['reason saved'] }),
          go('duplicate or already fixed', 'Closed', {
            by: 'coordinator',
            gives: ['reason saved'],
          }),
        ],
      }),
      'Upkeep list': state('docket', 'Waits for the next upkeep batch', {
        holds: ['has a feature'],
        limit: ['7 days', 'start a batch ahead of roadmap work'],
        out: [go('@batch picked it', 'Shaping', { gives: ['has a producer'] })],
      }),
      Shaping: state('producer', 'Outcome, test cases, shared parts and blockers are written', {
        holds: ['has a feature', 'has a producer'],
        limit: ['4 hours', 'tell the coordinator'],
        out: [
          go('@ticket planned', 'Shaping', { bound: 'once, at creation' }),
          go('@bug found in epic', 'Shaping', { bound: 'once, at creation' }),
          go('@remove the switch', 'Shaping', { bound: 'once, at creation' }),
          go('everything needed is written', 'Ready', {
            by: 'producer',
            gives: ['shaped', 'has test cases'],
          }),
        ],
      }),
      Ready: state('producer', 'Waits for blockers, its epic and a free agent', {
        holds: ['has a feature', 'has a producer', 'shaped', 'has test cases'],
        limit: ['4 hours once nothing blocks it', 'tell the coordinator'],
        out: [
          go('@epic started', 'Ready', { bound: 'once per epic' }),
          go('nothing blocks it and an agent is free', 'Writing tests', {
            gives: ['claimed', 'branch and PR made'],
          }),
          go('a blocker was canceled', 'Shaping', {
            clears: ['shaped', 'has test cases'],
            bound: 'once per canceled blocker',
          }),
        ],
      }),
      'Writing tests': state(
        'test agent',
        'Writes the tests; an untestable result gets a written case',
        {
          holds: [
            'has a feature',
            'has a producer',
            'claimed',
            'branch and PR made',
            'has test cases',
          ],
          limit: ['2 hours', 'tell the producer'],
          out: [
            go('tests fail as they should', 'Checking tests', { gives: ['tests seen failing'] }),
            go('cannot tell what to expect', 'Unclear case', { by: 'test agent' }),
          ],
        },
      ),
      'Checking tests': state('verifier', 'Does each test really check its case?', {
        holds: [
          'has a feature',
          'has a producer',
          'claimed',
          'branch and PR made',
          'has test cases',
          'tests seen failing',
        ],
        limit: ['1 hour', 'start another verifier'],
        out: [
          go('tests match their cases', 'Building', {
            by: 'verifier',
            gives: ['tests locked'],
            sends: ['test:test checked'],
          }),
          go('a test is wrong', 'Writing tests', {
            by: 'verifier',
            clears: ['tests seen failing'],
            bound: 'max 2, then Unclear case',
          }),
          go('wrong a 3rd time', 'Unclear case', { by: 'verifier' }),
        ],
      }),
      'Unclear case': state('QA agent', 'The test case does not say enough to test', {
        holds: ['has a feature', 'has a producer', 'claimed', 'branch and PR made'],
        limit: ['2 hours', 'tell the producer'],
        out: [
          go('case made clear', 'Writing tests', {
            by: 'QA agent',
            gives: ['has test cases'],
            bound: 'max 1, then the epic decides',
          }),
          go('the spec does not say', 'Waiting on a decision', {
            by: 'QA agent',
            sends: ['epic:ticket needs epic decision'],
          }),
        ],
      }),
      Building: state('implementer', 'Builds until the locked tests pass', {
        holds: ['has a feature', 'has a producer', 'claimed', 'branch and PR made', 'tests locked'],
        limit: ['twice its estimate', 'tell the producer'],
        out: [
          go('quick checks pass', 'Checking work', { gives: ['quick checks pass'] }),
          go('the plan or ticket is wrong', 'Producer decides', { by: 'implementer' }),
        ],
      }),
      'Checking work': state(
        'verifier',
        'Compares the work with the spec, test cases and prototype',
        {
          holds: [
            'has a feature',
            'has a producer',
            'claimed',
            'branch and PR made',
            'tests locked',
            'quick checks pass',
          ],
          limit: ['1 hour', 'start another verifier'],
          out: [
            go('matches', 'Merging', { by: 'verifier', gives: ['work verified'] }),
            go('something differs', 'Building', {
              by: 'verifier',
              clears: ['quick checks pass'],
              bound: 'max 2, then Producer decides',
            }),
            go('differs a 3rd time', 'Producer decides', { by: 'verifier' }),
          ],
        },
      ),
      Merging: state('docket', 'Docket merges one change at a time', {
        holds: [
          'has a feature',
          'has a producer',
          'claimed',
          'branch and PR made',
          'tests locked',
          'quick checks pass',
          'work verified',
        ],
        limit: ['15 minutes', 'tell the producer'],
        out: [
          go('merged', 'On dev', { gives: ['merged'], sends: ['version:change merged'] }),
          go('clashes with main', 'Building', {
            clears: ['quick checks pass', 'work verified'],
            bound: 'max 3, then Producer decides',
          }),
          go('clashes a 4th time', 'Producer decides'),
        ],
      }),
      'On dev': state('docket', 'Its change is in a version running the full suite', {
        holds: ['has a feature', 'has a producer', 'claimed', 'tests locked', 'merged'],
        limit: ['1 hour', 'tell the producer'],
        out: [
          go('@version passed', 'Done', {
            gives: ['proven on dev'],
            sends: ['epic:all tickets done', 'upkeep:all tickets done', 'failure:fix done'],
          }),
          go('@change undone', 'Building', {
            gives: ['branch and PR made'],
            clears: ['merged', 'quick checks pass', 'work verified'],
            bound: 'max 2, then Producer decides',
          }),
          go('undone a 3rd time', 'Producer decides', {
            gives: ['branch and PR made'],
            clears: ['merged'],
          }),
        ],
      }),
      'Producer decides': state('producer', 'The ticket or the plan is wrong', {
        holds: ['has a feature', 'has a producer', 'claimed', 'branch and PR made', 'tests locked'],
        limit: ['4 hours', 'tell the coordinator, then the owner'],
        out: [
          go('reshape the ticket', 'Shaping', {
            by: 'producer',
            clears: [
              'claimed',
              'shaped',
              'has test cases',
              'tests seen failing',
              'tests locked',
              'quick checks pass',
              'work verified',
            ],
            bound: 'max 2, then the epic decides',
          }),
          go('try again with another agent', 'Building', {
            by: 'producer',
            clears: ['quick checks pass', 'work verified'],
            bound: 'max 1',
          }),
          go('put it back on the list', 'Upkeep list', {
            by: 'producer',
            clears: ['claimed', 'has a producer'],
            sends: ['upkeep:ticket returned'],
            bound: 'max 2, then the feature owner looks',
          }),
          go('something approved has to change', 'Waiting on a decision', {
            by: 'producer',
            sends: ['epic:ticket needs epic decision'],
          }),
        ],
      }),
      'Waiting on a decision': state(
        'owner',
        'The epic asks the owner; a loose ticket asks with its own packet',
        {
          ask: 'packet',
          holds: ['has a feature', 'has a producer', 'claimed'],
          out: [
            go('the owner decides', 'Shaping', {
              by: 'owner',
              clears: ['claimed', 'shaped', 'has test cases', 'tests locked'],
            }),
          ],
        },
      ),
      Done: end('Merged and proven on dev', ['merged', 'proven on dev']),
      Closed: end('Not going ahead', ['reason saved']),
    },
    late: {
      'version passed': 'Only matters to tickets in that version',
      'change undone': 'If the ticket is already Done, the failure owns a new fix ticket',
      'epic started': 'Tickets not Ready yet start when they become Ready',
      'batch picked it': 'A batch can only pick from the Upkeep list',
      'ticket planned': 'Creates a new ticket',
      'bug filed': 'Creates a new ticket',
      'bug found in epic': 'Creates a new ticket',
      'remove the switch': 'Creates a new ticket',
    },
  },

  test: {
    title: 'Test case and its test',
    start: ['Case drafted'],
    always: [
      go('its requirement was removed', 'Retired', { by: 'QA agent', gives: ['reason saved'] }),
    ],
    states: {
      'Case drafted': state(
        'QA agent',
        'Preconditions, steps and expected results, tied to a requirement',
        {
          limit: ['covered by the epic Planning limit', 'tell the producer'],
          out: [go('@plans approved', 'Writing', { gives: ['case approved'] })],
        },
      ),
      Writing: state('test agent', 'The test is written from the approved case', {
        holds: ['case approved'],
        limit: ['2 hours', 'tell the producer'],
        out: [go('written and failing as it should', 'Checking', { gives: ['seen failing'] })],
      }),
      Checking: state('verifier', 'Does it really check the case?', {
        holds: ['case approved', 'seen failing'],
        limit: ['1 hour', 'start another verifier'],
        out: [
          go('@test checked', 'Locked', { gives: ['locked'] }),
          go('it does not', 'Writing', {
            by: 'verifier',
            clears: ['seen failing'],
            bound: 'max 2, then the ticket goes to Producer decides',
          }),
          go('wrong a 3rd time', 'Case unclear', { by: 'verifier' }),
        ],
      }),
      'Case unclear': state('QA agent', 'The case does not say enough to test', {
        holds: ['case approved'],
        limit: ['2 hours', 'tell the producer'],
        out: [
          go('case made clear', 'Writing', {
            by: 'QA agent',
            clears: ['seen failing'],
            bound: 'once; after that its ticket asks the owner',
          }),
        ],
      }),
      Locked: state('docket', 'Expected to fail until its ticket is done; nobody can edit it', {
        holds: ['case approved', 'locked'],
        limit: ['until its ticket is done', 'then a failure counts as real'],
        out: [
          go('passes', 'Passing', { gives: ['seen passing'] }),
          go('someone proposes a change', 'Change proposed', {
            by: 'implementer',
            gives: ['proposal written'],
          }),
        ],
      }),
      Passing: state('docket', 'Guards finished work', {
        holds: ['case approved', 'locked', 'seen passing'],
        limit: ['none: lasting state', 'runs on every version'],
        out: [
          go('fails on dev', 'Failing', { sends: ['failure:test failed'] }),
          go('someone proposes a change', 'Change proposed', {
            by: 'implementer',
            gives: ['proposal written'],
          }),
        ],
      }),
      Failing: state('investigator', 'Its failure is being investigated', {
        holds: ['case approved', 'locked'],
        limit: ['the failure limits apply', 'see Failure'],
        out: [
          go('passes again', 'Passing', {
            gives: ['seen passing'],
            bound: 'a 2nd flip in 7 days counts as unreliable',
          }),
          go('@test is unreliable', 'Set aside', { gives: ['gap shown'] }),
        ],
      }),
      'Set aside': state(
        'test agent',
        'Does not block others; epics that rely on it cannot be released',
        {
          holds: ['case approved', 'gap shown'],
          limit: ['1 day', 'tell the coordinator, then the owner'],
          out: [
            go('rewritten', 'Checking', {
              by: 'test agent',
              gives: ['seen failing'],
              clears: ['locked', 'gap shown'],
              bound: 'set aside twice in 30 days goes to the QA agent',
            }),
          ],
        },
      ),
      'Change proposed': state('QA agent', 'Judged only against the approved spec and prototype', {
        holds: ['case approved', 'locked', 'proposal written'],
        limit: ['2 hours', 'tell the producer'],
        out: [
          go('the test is wrong', 'Writing', {
            by: 'QA agent',
            clears: ['locked', 'proposal written', 'seen failing'],
            bound: 'a new proposal needs new evidence',
          }),
          go('the test is right', 'Locked', {
            by: 'QA agent',
            clears: ['proposal written'],
            bound: 'a new proposal needs new evidence',
          }),
          go('the expected result would change', 'Owner decides', { by: 'QA agent' }),
        ],
      }),
      'Owner decides': state(
        'owner',
        'The owner approved this result, so only the owner can change it',
        {
          ask: 'packet',
          holds: ['case approved', 'locked', 'proposal written'],
          out: [
            go('owner changes the result', 'Writing', {
              by: 'owner',
              clears: ['locked', 'proposal written', 'seen failing'],
            }),
            go('owner keeps it', 'Locked', { by: 'owner', clears: ['proposal written'] }),
          ],
        },
      ),
      Retired: end('No longer needed', ['reason saved']),
    },
    late: {
      'plans approved': 'Cases already approved keep their approval unless their text changed',
      'test checked': 'Only matters in Checking',
      'test is unreliable': 'Only a failing test can be found unreliable',
    },
  },

  version: {
    title: 'Version of main',
    start: ['Waiting to test'],
    states: {
      'Waiting to test': state(
        'docket',
        'New changes on main, waiting for the current run to end',
        {
          limit: ['45 minutes', 'tell the coordinator'],
          out: [
            go('@change merged', 'Waiting to test', { bound: 'joins the next run' }),
            go('the last run ended', 'Testing', { gives: ['on dev'] }),
          ],
        },
      ),
      Testing: state('docket', 'Runs the full suite on dev', {
        holds: ['on dev'],
        limit: ['45 minutes', 'treat it as a setup failure'],
        out: [
          go('everything passes', 'Can be released', {
            gives: ['passed everything'],
            sends: ['ticket:version passed', 'failure:version passed'],
          }),
          go('something fails', 'Broken'),
        ],
      }),
      Broken: state(
        'investigator',
        'Can never be released; the last good version stays available',
        {
          holds: ['on dev'],
          limit: ['the failure limits apply', 'see Failure'],
          out: [
            go('@rerun needed', 'Testing', { bound: 'max 2, then it counts as a real failure' }),
            go('fails a 3rd time', 'Never released'),
            go('a newer version exists', 'Replaced'),
          ],
        },
      ),
      'Can be released': state('docket', 'Goes live when an accepted epic or fix is in it', {
        holds: ['passed everything'],
        limit: ['until the next good version', 'replace it'],
        out: [
          go('released', 'Live', { gives: ['live'], sends: ['epic:version live'] }),
          go('a newer good version exists', 'Replaced'),
        ],
      }),
      Live: state('docket', 'What users have', {
        holds: ['passed everything', 'live'],
        limit: ['none: lasting state', 'watched for serious problems'],
        out: [
          go('a newer version goes live', 'Replaced', { clears: ['live'] }),
          go('something serious breaks', 'Rolled back', {
            clears: ['live'],
            sends: ['failure:live problem', 'epic:live problem'],
          }),
        ],
      }),
      'Never released': end('The fix arrives as a newer version'),
      Replaced: end('A newer version took its place'),
      'Rolled back': end(
        'The last good version is live again; data saved since is never replaced by an old backup',
      ),
    },
    late: {
      'change merged':
        'A version is fixed once its run starts, so later merges go into the next one',
      'rerun needed': 'Ignored if a newer version is already testing',
    },
  },

  failure: {
    title: 'Failure loop',
    start: ['Grouping'],
    states: {
      Grouping: state('docket', 'Failures with the same cause become one', {
        limit: ['5 minutes', 'treat each as its own'],
        out: [
          go('@test failed', 'Grouping', { bound: 'closes when the run ends' }),
          go('@live problem', 'Investigating', { gives: ['evidence saved'] }),
          go('group is new', 'Investigating', { gives: ['evidence saved'] }),
          go('same as an open failure', 'Closed', { gives: ['outcome saved'] }),
        ],
      }),
      Investigating: state('investigator', 'Reruns it on this version and the last good one', {
        holds: ['evidence saved'],
        limit: ['1 hour', 'undo the change and tell the producer'],
        out: [
          go('a real bug', 'Fixing', {
            by: 'investigator',
            gives: ['cause known', 'has a ticket'],
            sends: ['ticket:bug filed'],
          }),
          go('an unreliable test', 'Fixing the test', {
            by: 'investigator',
            gives: ['cause known', 'has a ticket'],
            sends: ['test:test is unreliable', 'ticket:bug filed'],
          }),
          go('setup or an outage', 'Rerunning', {
            by: 'investigator',
            gives: ['cause known'],
            sends: ['version:rerun needed'],
          }),
          go('cannot tell', 'Producer decides', { by: 'investigator' }),
        ],
      }),
      Rerunning: state('docket', 'Same version, run again', {
        holds: ['evidence saved', 'cause known'],
        limit: ['1 hour', 'tell the coordinator'],
        out: [
          go('@version passed', 'Closed', { gives: ['outcome saved'] }),
          go('fails again', 'Investigating', {
            clears: ['cause known'],
            bound: 'max 2, then Producer decides',
          }),
          go('fails a 3rd time', 'Producer decides'),
        ],
      }),
      Fixing: state('implementer', 'A test that shows the bug comes first, then the fix', {
        holds: ['evidence saved', 'cause known', 'has a ticket'],
        limit: ['1 hour', 'undo the change, so main works while the fix goes on'],
        out: [
          go('@fix done', 'Closed', { gives: ['outcome saved'] }),
          go('not fixed in time', 'Undoing'),
          go('two fixes failed', 'Producer decides'),
        ],
      }),
      Undoing: state('docket', 'Takes the change out of main', {
        holds: ['evidence saved', 'cause known', 'has a ticket'],
        limit: ['15 minutes', 'move to Producer decides'],
        out: [
          go('undone', 'Fixing after undo', {
            gives: ['main works again'],
            sends: ['ticket:change undone'],
          }),
          go('cannot be undone safely', 'Producer decides'),
        ],
      }),
      'Fixing after undo': state(
        'implementer',
        'Main works; the fix comes back as a normal change',
        {
          holds: ['evidence saved', 'cause known', 'has a ticket', 'main works again'],
          limit: ['1 day', 'tell the producer'],
          out: [
            go('@fix done', 'Closed', { gives: ['outcome saved'] }),
            go('two fixes failed', 'Producer decides'),
          ],
        },
      ),
      'Fixing the test': state('test agent', 'The test is set aside while it is fixed', {
        holds: ['cause known', 'has a ticket'],
        limit: ['1 day', 'tell the coordinator, then the owner'],
        out: [go('@fix done', 'Closed', { gives: ['outcome saved'] })],
      }),
      'Producer decides': state(
        'producer',
        'The epic producer, or the coordinator when there is no epic',
        {
          holds: ['evidence saved'],
          limit: ['2 hours', 'ask the owner'],
          out: [
            go('new fix', 'Fixing', {
              by: 'producer',
              gives: ['cause known', 'has a ticket'],
              bound: 'max 1, then Owner decides',
            }),
            go('cannot settle it', 'Owner decides', { by: 'producer', gives: ['options written'] }),
          ],
        },
      ),
      'Owner decides': state('owner', 'Still stuck; the packet has the options', {
        ask: 'packet',
        holds: ['evidence saved', 'options written'],
        out: [
          go('fix it this way', 'Fixing', { by: 'owner', gives: ['cause known', 'has a ticket'] }),
          go('accept it', 'Closed', { by: 'owner', gives: ['outcome saved'] }),
        ],
      }),
      Closed: end('Proven on dev, or settled with a reason', ['outcome saved']),
    },
    late: {
      'version passed': 'Only matters while Rerunning',
      'fix done': 'Only matters while a fix is open',
      'test failed': 'Later failures start a new group',
      'live problem': 'Starts a new failure',
    },
  },

  upkeep: {
    title: 'Upkeep batch',
    start: ['Collecting'],
    states: {
      Collecting: state('docket', 'Code checks the list daily; no agent is running', {
        limit: ['7 days for the oldest ticket', 'start ahead of roadmap work'],
        out: [
          go('@ticket added', 'Collecting', { bound: 'once per ticket' }),
          go('5 tickets, 7 days, urgent, or owner starts it', 'Picking', {
            gives: ['has a producer'],
          }),
        ],
      }),
      Picking: state('producer', 'Picks tickets that fit together and writes a short batch plan', {
        holds: ['has a producer'],
        limit: ['2 hours', 'tell the coordinator'],
        out: [
          go('batch scores 5 or less', 'Building', {
            by: 'producer',
            gives: ['batch plan written'],
            sends: ['ticket:batch picked it'],
          }),
          go('nothing can be done now', 'Closed', { by: 'producer', gives: ['summary sent'] }),
        ],
      }),
      Building: state('producer', 'Its tickets go through the normal ticket states', {
        holds: ['has a producer', 'batch plan written'],
        limit: ['1 day with no ticket moving', 'tell the coordinator'],
        out: [
          go('@all tickets done', 'Closed', { gives: ['summary sent'] }),
          go('@ticket returned', 'Building', { bound: 'each ticket can leave once' }),
        ],
      }),
      Closed: end('Producer stood down; the feature owner has the summary', ['summary sent']),
    },
    late: {
      'ticket added': 'Waits for the next batch unless it is urgent',
      'ticket returned': 'Only matters while Building',
      'all tickets done': 'Only matters while Building',
    },
  },

  run: {
    title: "An agent's run",
    start: ['Starting'],
    always: [go('@job gone', 'Ended', { gives: ['handover saved'], clears: ['holds the job'] })],
    states: {
      Starting: state('docket', 'Docket gives one agent one job', {
        limit: ['10 minutes', 'move to Lost'],
        out: [
          go('agent reports in', 'Working', { gives: ['holds the job'] }),
          go('never starts', 'Lost'),
        ],
      }),
      Working: state('agent', 'Recording progress', {
        holds: ['holds the job'],
        limit: ['15 minutes with no sign of life', 'move to Quiet'],
        out: [
          go('has to wait', 'Waiting', { by: 'agent', gives: ['wait has an end time'] }),
          go('no sign of life', 'Quiet'),
          go('job handed over', 'Ended', {
            by: 'agent',
            gives: ['handover saved'],
            clears: ['holds the job'],
          }),
        ],
      }),
      Waiting: state('agent', 'Says what for and until when', {
        holds: ['holds the job', 'wait has an end time'],
        limit: ['the end time it gave', 'tell the producer, who decides'],
        out: [
          go('what it waited for happened', 'Working', {
            clears: ['wait has an end time'],
            bound: 'every wait has an end time',
          }),
          go('the end time passed', 'Quiet', { clears: ['wait has an end time'] }),
        ],
      }),
      Quiet: state(
        'producer',
        'Docket prompts the producer; the job is never taken away automatically',
        {
          holds: ['holds the job'],
          limit: ['30 minutes', 'tell the coordinator'],
          out: [
            go('it answers', 'Working', {
              bound: 'the 3rd time quiet, the producer must replace it or say why not',
            }),
            go('producer confirms it is gone', 'Lost', { by: 'producer' }),
          ],
        },
      ),
      Lost: state('producer', 'The saved branch, tests and notes are checked', {
        limit: ['30 minutes', 'tell the coordinator'],
        out: [
          go('a new agent takes the job', 'Replaced', {
            gives: ['handover saved'],
            clears: ['holds the job'],
          }),
        ],
      }),
      Ended: end('Nothing left running', ['handover saved']),
      Replaced: end('A new run has the job', ['handover saved']),
    },
  },

  request: {
    title: 'Anything that needs the owner',
    start: ['Being written'],
    states: {
      'Being written': state(
        'agent',
        'Why, where to go, exact steps, what to expect, what happens next',
        {
          limit: ['1 hour', 'tell the producer'],
          out: [
            go('packet complete', 'Waiting on owner', {
              gives: ['packet complete', 'in Needs You'],
            }),
            go('an agent can settle it', 'Withdrawn', { by: 'producer', gives: ['reason saved'] }),
          ],
        },
      ),
      'Waiting on owner': state(
        'owner',
        'Shown in Needs You on the live Docket; other work carries on',
        {
          ask: 'packet',
          holds: ['packet complete', 'in Needs You'],
          out: [
            go('owner answers', 'Answered', {
              by: 'owner',
              gives: ['answer saved'],
              clears: ['in Needs You'],
            }),
            go('owner wants to discuss', 'Being discussed', { by: 'owner' }),
            go('owner defers', 'Deferred', {
              by: 'owner',
              gives: ['return point set'],
              clears: ['in Needs You'],
            }),
            go('what it describes changed', 'Out of date', {
              clears: ['in Needs You', 'packet complete'],
            }),
            go('no longer needed', 'Withdrawn', {
              by: 'producer',
              gives: ['reason saved'],
              clears: ['in Needs You'],
            }),
          ],
        },
      ),
      'Being discussed': state('owner', 'Nothing is decided until the owner says so', {
        ask: 'own',
        holds: ['packet complete', 'in Needs You'],
        out: [
          go('owner answers', 'Answered', {
            by: 'owner',
            gives: ['answer saved'],
            clears: ['in Needs You'],
          }),
          go('the request has to change', 'Out of date', {
            by: 'owner',
            clears: ['in Needs You', 'packet complete'],
          }),
        ],
      }),
      Deferred: state('docket', 'Returns just before the work that needs it starts', {
        holds: ['packet complete', 'return point set'],
        limit: ['its return point', 'ask again'],
        out: [
          go('return point reached', 'Waiting on owner', {
            gives: ['in Needs You'],
            clears: ['return point set'],
            bound: 'each deferral is an owner choice',
          }),
          go('no longer needed', 'Withdrawn', { by: 'producer', gives: ['reason saved'] }),
        ],
      }),
      'Out of date': state(
        'agent',
        'The old request cannot be answered; a new version is written',
        {
          limit: ['1 hour', 'tell the producer'],
          out: [
            go('still needed', 'Being written', {
              by: 'agent',
              bound: 'only when what it describes really changed',
            }),
            go('no longer needed', 'Withdrawn', { by: 'producer', gives: ['reason saved'] }),
          ],
        },
      ),
      Answered: state('docket', 'The answer becomes a decision and reaches whoever needs it', {
        holds: ['answer saved'],
        limit: ['15 minutes', 'give it to the producer, then the coordinator'],
        out: [
          go('decision saved and picked up', 'Settled', { gives: ['decision saved', 'picked up'] }),
        ],
      }),
      Settled: end('Work carries on with the answer', ['decision saved', 'picked up']),
      Withdrawn: end('The owner no longer sees it', ['reason saved']),
    },
  },
};
