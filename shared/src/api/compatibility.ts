/** Append an entry for every API route/schema change; bump for an incompatible change. */
export const API_COMPATIBILITY_HISTORY: readonly {
  version: number;
  digest: string;
  compatible_reason?: string;
}[] = [
  { version: 0, digest: '6517989d01c4aa146bd3ef9090b7889b2cb13ac491cd2ebb650bed8ab9eec30b' },
  { version: 1, digest: '0e7be18bcbe576d7883df92e0fa797463be04948b7adeb47523b8bbb9a1cbdaf' },
  {
    version: 1,
    digest: '9d379c510daf6e4e9900b012bef7462ec8273be8f9e387e533c08141826b10c8',
    compatible_reason:
      'DKT-254 and DKT-206 add response fields and optional MCP inputs; existing web requests and writes retain their meaning. Withdrawn proposals are absent from the web pending-proposals query.',
  },
  {
    version: 1,
    digest: 'e42a8df8897ac7f6d4aa62b0426adfc7f777c1e76a43e1186d4725c785dbd701',
    compatible_reason:
      'DKT-352 adds an owner-only preapproval route and optional Overview row state. Existing requests and response fields retain their meaning; old tabs cannot invoke the new route. The new web bundle identity prompts a reload.',
  },
  {
    version: 1,
    digest: '001a3beda47fe1e58a921bf9f62adbb6c06dad3a65b443fffde745be91163405',
    compatible_reason:
      'DKT-365 adds an optional item estimate to the item read and optional estimate inputs on create_item and update_item. A new workflow fact, estimate_missing, can appear in workflow_state.blocking (definition 13). Existing requests and response fields retain their meaning; an old tab simply does not show the estimate.',
  },
  {
    version: 1,
    digest: '77c857230022e0496b05c359f2b822cdb1b33a5ba99d8e2e15a137b2323744d9',
    compatible_reason:
      'DKT-367 adds optional per-phase actuals to the ticket item read, computed on read. Existing requests and response fields retain their meaning; an old tab simply does not show them.',
  },
  {
    version: 1,
    digest: 'e37afe875fc91dd20a51f32efe31de4c3098f0eae532757a8232dc68c439784c',
    compatible_reason:
      'DKT-366 adds optional additions, deletions and queue_events to the host collector PR record and an optional github_queue_facts flag to bootstrap sync_capabilities. Older collectors omit the fields and the web ignores the flag; existing requests and response fields retain their meaning.',
  },
  {
    version: 1,
    digest: '45a8a10dfb4684b1d5cbc86ff034d21aebceb5b99cf0593de13684571c722bd1',
    compatible_reason:
      'DKT-370 adds a read-only estimates trends route. Existing routes and response fields retain their meaning; an old tab does not request the new report.',
  },
  {
    version: 1,
    digest: '9911f59a29817d028afe56ab42157567ba556a674b4084351735072288bc4158',
    compatible_reason:
      'DKT-364 adds open_current_packet to the workflow fact vocabulary and routes an open ticket packet to the existing Review checkpoint. Response shapes and existing requests retain their meaning; definition 14 invalidates old state tokens and an old tab receives a full read.',
  },
  {
    version: 1,
    digest: '98dda5e3bc4d73621270ed681ec2f4e4637858cd07eb86e6e4c28f5b0a975a07',
    compatible_reason:
      'DKT-373 adds a host GitHub deployment record and optional github_deployments bootstrap capability. Older collectors omit it; new collectors omit it for older servers. Existing route shapes retain their meaning, and definition 15 invalidates old workflow tokens.',
  },
  {
    version: 1,
    digest: '7edcd7e4e661fe4fc59132beafb071458dc56ffd83dd6d735647fa2315ded280',
    compatible_reason:
      'DKT-378 adds an optional filter_target query and optional matched and loose_matched response fields. Without the new query, Work responses retain their prior meaning, so an older web client remains safe.',
  },
  {
    version: 1,
    digest: 'e4a2dfb51cc049e8694be522827fc86a19551b584823d747bc0c4cf055ffdfe9',
    compatible_reason:
      'DKT-390 adds an optional get_changes condition input and optional wait_result output. Existing event-feed calls and web API requests retain their meaning.',
  },
  {
    version: 1,
    digest: '110f4fe4757d89797a039026d18afb0d13ed54dfb43518946e36da0d23fe13a3',
    compatible_reason:
      'DKT-383 adds optional workflow_state.owner_step for a declared prerequisite to a pending release step. Existing response fields and requests retain their meaning; older clients ignore the field and definition 18 refreshes state tokens.',
  },
  {
    version: 1,
    digest: '608278106118e5c53932afad89b34b80f4007289115530c503b7b00e6b751cef',
    compatible_reason:
      'DKT-384 adds an optional reason to the owner question dismiss request. Existing empty requests retain their unanswered-question behavior; answered no-lead questions require a reason. The successor read keeps its shape and now names the next claimant.',
  },
  {
    version: 1,
    digest: 'ddf67bec0975ad69f5b19f618e1fc0ba96b2006f7ba58d1f7babe6144615dad7',
    compatible_reason:
      'DKT-396 adds an optional run resume proof and an installed worker bridge. Existing MCP calls and web API requests retain their meaning; older clients may continue using the prior-session proof.',
  },
  {
    version: 1,
    digest: '593f030c95ca9fc5bc23b92658b85eb7388b5fc6e7c2fa3fada7e47fb434b97d',
    compatible_reason:
      'DKT-402 adds a production owner-action kind, an optional revision note, and an owner-only production defer route. Existing requests and response fields keep their meaning; definition 19 refreshes workflow-state tokens.',
  },
  {
    version: 1,
    digest: 'f75d284d08091d5885a24bf49776be1323eba2d04ba2ddf2b192a1904d9144f0',
    compatible_reason:
      'DKT-401 adds an optional computed epic roll-up to epic item detail and a No epic read route. Existing requests and ticket fields retain their meaning; older clients ignore the optional field.',
  },
  {
    version: 1,
    digest: 'e3c310e1f9f39edded83ad943f67605340d1337b21f9327dc5f8bbe878f18437',
    compatible_reason:
      'DKT-404 adds optional computed epic context to Needs you owner actions and Overview Coming up rows. Existing requests and action counts retain their meaning; older clients ignore the new field.',
  },
  {
    version: 1,
    digest: 'b7dfafe5ec00bd4315d9bf8c8291880db267435b34b844874cc818c3097a8b29',
    compatible_reason:
      'DKT-424 adds owner chat reads and mutations, chat.updated stream vocabulary, and secret masking. Existing routes and requests keep their meaning; old clients never call the new routes and receive a full read for an unknown chat event.',
  },
  {
    version: 1,
    digest: '265a9971327694fadc56e2048535751e479b6f49bcc099fe6981983d6af9ecd2',
    compatible_reason:
      'DKT-433 adds tools/docket-chats as a known Overview host install target. Existing target values and request shapes retain their meaning; older clients can ignore the new target.',
  },
  {
    version: 1,
    digest: '827e24cb1d061e5d11e1cbae493c2983d8680861bc63160f22f52a27ad92c315',
    compatible_reason:
      'DKT-403 adds an optional level=epics Work request with epic roll-ups, No epic groups and epic links. Omitted level and level=tickets retain the previous response, so older clients keep their ticket view.',
  },
  {
    version: 1,
    digest: 'd69311c8c4228d9d3117628e3ed2124cab08d5982a2e0d4ad0103ae5671a9858',
    compatible_reason:
      'DKT-422 fills the existing nullable timeline field for the opt-in level=epics Work request with epic and No epic rows. Omitted level and level=tickets keep their prior ticket timeline; the schema shape is unchanged.',
  },
  {
    version: 1,
    digest: '4342454215b179915632c6ed9139d7a9700cdf9b5786cea870b359c21d935001',
    compatible_reason:
      'DKT-426 adds owner chat retry and settings routes plus an optional chat wait reason. Existing requests and responses retain their meaning; old clients never call the new routes.',
  },
  {
    version: 1,
    digest: '02fa3b23cf52633c71248fee39c560716d34ef7e596c6274c6165d03545df0f3',
    compatible_reason:
      'DKT-422 epic timeline data and DKT-426 chat routes are combined after the main merge. The former remains opt-in through level=epics; the latter adds optional owner routes and wait reason. Existing ticket Work and chat requests retain their meaning.',
  },
  {
    version: 1,
    digest: 'de0969e264c35ae44307f2a1d37e7d6a8b557af5d72b0b10abbf1039ef25182e',
    compatible_reason:
      'DKT-405 adds separate optional derived_blockers with ticket pairs to Roadmap rows. The existing direct blockers and required satisfied_when field retain their shape; older clients ignore the new list.',
  },
  {
    version: 1,
    digest: 'e9229b215e2c8ab37c5e749756a8413bb98f98641869a5b3d0ed4f56a3df0abc',
    compatible_reason:
      'DKT-429 adds paged record cards to chat reads, an optional card cursor on message reads, and verified chat source fields on owner REST decision reads. Existing requests and fields retain their meaning; older clients ignore the additions. MCP fields are unchanged.',
  },
  {
    version: 1,
    digest: '0fd106bcfddb15ba7ab0044ebf3aa17ee4e317b4be1f81fb2c719b471d59ea3e',
    compatible_reason:
      'DKT-441 adds owner worker machine, settings and hold routes plus worker.updated stream vocabulary. Existing routes and requests retain their meaning; old clients do not call the new routes and refresh fully for an unknown event.',
  },
  {
    version: 1,
    digest: 'e30b87635f7672b8d9d8957b9326af61921bcfe1b4039e63e804a181047f47ae',
    compatible_reason:
      'DKT-434 adds a lightweight chat status read and owner agent and read-marker mutations. Existing chat requests keep their meaning; older clients do not call the new routes.',
  },
  {
    version: 1,
    digest: '89f4afa311c5176f6fc13f4fa86b111ff24faf43472f3f5a85f3be6e3e1390bf',
    compatible_reason:
      'DKT-427 adds an optional output sequence to the host chat claim response for resumed waiting turns. Existing host and owner requests retain their meaning; older hosts ignore the additional response field.',
  },
  {
    version: 1,
    digest: '3d0012460d780b833c2e458b0b8a92bf1befda7f7f010622c8fbea91c4d87d78',
    compatible_reason:
      'DKT-443 adds a host-only worker dispatch route inventory and makes frequent worker.updated observations quiet for unfiltered agent change waits. The event still streams to Workers clients. Existing owner and MCP routes keep their meaning; older clients do not call the new routes.',
  },
  {
    version: 1,
    digest: '494afde94c8a33fdfd789f5fffad403dc30a00dec284c4e15e1b0d086945f969',
    compatible_reason:
      'DKT-406 adds an optional stalled string to Roadmap rows and a stalled_chain problem kind. The epic roll-up stalled member was already optional. Existing owner actions, badge counts and older route fields retain their meaning.',
  },
  {
    version: 1,
    digest: '7fd246ee2286553e8e7e4f8e3f7f633077fae6f4b88557033372d344bc64de5e',
    compatible_reason:
      'DKT-442 adds the Workers owner read and nullable local-machine slots for the default This PC row, combined with the DKT-406 Roadmap additions on main. Existing clients have no Workers screen and continue using their prior routes; no MCP tool changes.',
  },
  {
    version: 1,
    digest: '816c8a6bf4329065bc8fe85a5bdc0dfcd7d4e569bb829ad187d96c70de931c1c',
    compatible_reason:
      'DKT-431 adds owner advisor-memory read and versioned save routes, combined with the DKT-442 Workers additions on main. Existing chat and document requests retain their meaning; older clients do not call the new routes.',
  },
  {
    version: 1,
    digest: '3a18c4fd9ad15f5ac6ca41cf227a6865d48a1fa6120cdcefc663001a18b2e392',
    compatible_reason:
      'DKT-444 adds a read-only host worker brief route. Existing owner, MCP and host requests retain their meaning; older runners do not call the new route.',
  },
  {
    version: 1,
    digest: '46d19a165252260ddbca51ad95aebf2a760e38d869e24062fd5cfaac84d32fde',
    compatible_reason:
      'DKT-432 adds a weekly chat cost read, optional turn and chat cost fields, and optional custom agent and usage-limit settings writes. Custom commands reject shell launchers and single- or double-dash credential flags. Existing clients keep their prior settings and chat fields; older runners ignore the additive heartbeat result.',
  },
  {
    version: 1,
    digest: 'aadcb73de48f840ff2a157e3e4915526236efdfc4174da2ed4c20166f90e3e1d',
    compatible_reason:
      'DKT-475 adds optional queued role and first agent reply metadata beside the turn trigger. Older clients ignore the fields and older turns fall back to the current chat role.',
  },
  {
    version: 1,
    digest: '57bdd98c2016470494d28380de31724af0071d31e2b44cf59c3c3817240ef426',
    compatible_reason:
      'DKT-485 adds an optional bounded startup reason to chat runner agents. Older runners omit it and older clients ignore it; existing chat settings and selection fields retain their meaning.',
  },
  {
    version: 1,
    digest: '188652958df72b2bc090c05a2f64652e36c9cb5559e4411d2bc2b9079cc52015',
    compatible_reason:
      'DKT-477 adds a read-only document version metadata route for standalone previews. Existing content URLs and responses keep their meaning; older clients do not call the new route.',
  },
  {
    version: 1,
    digest: '4b9efb59d104cd5523ca297b18844bdc37591abc468c9375c60d517c14167178',
    compatible_reason:
      'DKT-487 combines DKT-477 on main with optional epic headline, latest answer, wait reason and planning document link fields on owner reads. Empty readers omit every new field for now, so existing responses and agent tools retain their shape.',
  },
  {
    version: 1,
    digest: 'ee077572c287172b37905c532a90dfd18c46e77815f83f9141293c3a4a036c33',
    compatible_reason:
      'DKT-445 adds an owner worker Message route. Existing owner routes and requests keep their meaning; older clients never call the new route.',
  },
  {
    version: 1,
    digest: 'aa3c8533508e81d7f023da70babe5ffdde7eee1debd8d0e32eb73dfc563c20a4',
    compatible_reason:
      'DKT-486 adds bounded owner message bodies to the host chat claim response. Existing host and owner request shapes retain their meaning; older runners ignore the additive field.',
  },
  {
    version: 1,
    digest: '99b3e449f1684d68c99dcdbb0a08d26fa6e7d5dd85ae0a83b585d97b26831376',
    compatible_reason:
      'DKT-463 adds an append-only flag to shared-part reads and optional owner create/update inputs, combined with DKT-445 and DKT-486 on main. Existing clients ignore the flag; the server refuses bare or non-add declarations only for parts the owner marks append-only.',
  },
  {
    version: 1,
    digest: 'c601f1fad38660ab5e89ffb16030327019e95cd038eb2b8e3715837463008495',
    compatible_reason:
      'DKT-490 adds optional entries behind the epic page headline counts. Older clients ignore them, and a response from before the change still parses without them. Work, Roadmap and agent tool contracts keep their existing shape.',
  },
  {
    version: 1,
    digest: 'e7b5a09f73fe71af1d76e0cf5f62ebc9a9ab22961b2882f627c09330a579a823',
    compatible_reason:
      'DKT-533 combines DKT-490 on main with optional runner sign-in guidance and a failed-turn retry ID to chat reads. Older runners omit the guidance and older clients ignore both fields; existing chat mutations retain their shapes.',
  },
  {
    version: 1,
    digest: 'ab81f8949c6faaef95d8080abedfd42452914fbfc83c894845532cfd789a9a3f',
    compatible_reason:
      'DKT-507 adds optional customization metadata to the Agent files list response. Older clients ignore it; newer clients can still render a response from an older server without it.',
  },
];

export const API_COMPATIBILITY_VERSION = API_COMPATIBILITY_HISTORY.at(-1)!.version;
export const API_CONTRACT_DIGEST = API_COMPATIBILITY_HISTORY.at(-1)!.digest;
