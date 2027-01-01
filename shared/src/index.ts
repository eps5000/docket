/**
 * @docket/shared: definitions the server, the MCP adapter and the UI must
 * agree on byte for byte (BUILD_SPEC §13): enums, errors, write checks, the
 * MCP contract (tool schemas, copy and compact renderers), and the UI API
 * contract (route schemas and the route table).
 */
export const APP_NAME = 'Docket';

export * from './enums.js';
export * from './errors.js';
export * from './secrets.js';
export * from './chat-files.js';
export * from './mcp/index.js';
export * from './mcp-copy.js';
export * from './compact.js';
export * from './api/index.js';
export * from './usage-prices.js';
export * from './work-filter.js';
export * from './wait-kind.js';
export * from './epic-readiness.js';
export * from './release.js';
export * from './ticket-types.js';
export * from './exit-report.js';
export * from './shaping.js';
export * from './epic-planning.js';
export * from './midflight.js';
export * from './postmortem.js';
export * from './questions.js';
export * from './workflow-switches.js';
export * from './status-pin.js';
export * from './kit-templates.js';
export * from './install.js';
export * from './legacy.js';
export * from './connection.js';
export * from './connection-shell.js';
export * from './jira-site.js';
export * from './workflow/index.js';
export { noticeSubject, riseWords, exhaustionWords } from './notices/wording.js';
export * from './box-settings.js';
export * from './box-setup.js';
