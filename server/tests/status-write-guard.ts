import type Database from 'better-sqlite3';
import { workflowStatusWriteActive } from '../src/domain/workflow/status-write-marker.js';

/** Test-only database gate. A test case may arrange a historical fixture with
 * direct SQL; application and test-support code must use the workflow writer.
 * The trigger observes assembled SQL at execution time, beyond static scans. */
export function installStatusWriteGuard(sqlite: Database.Database): void {
  sqlite.function('docket_status_writer_allowed', () => {
    if (workflowStatusWriteActive(sqlite)) return 1;
    const origin = new Error().stack
      ?.split('\n')
      .slice(1)
      .find(
        (line) =>
          /[\\/]server[\\/](?:src|tests)[\\/]/.test(line) &&
          !line.includes('status-write-guard.ts') &&
          !/[\\/]server[\\/]src[\\/]domain[\\/]write\.ts/.test(line),
      );
    return origin && /[\\/]server[\\/]tests[\\/].*\.(?:test|spec)\.ts/.test(origin) ? 1 : 0;
  });
  sqlite.exec(`
    CREATE TEMP TRIGGER docket_test_status_writer
    BEFORE UPDATE OF status ON main.items
    WHEN docket_status_writer_allowed() = 0
    BEGIN SELECT RAISE(ABORT, 'item status update outside workflow writer'); END;
  `);
}
