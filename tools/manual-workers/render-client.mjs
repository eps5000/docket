import { mcpClientScript } from '../../server/src/domain/mcp-client-script.ts';

import { manualWaitSh } from '../../server/src/domain/wait-scripts.ts';

process.stdout.write(process.argv[2] === 'wait' ? manualWaitSh() : mcpClientScript());
