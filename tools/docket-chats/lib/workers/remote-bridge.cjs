#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const folder = __dirname;
const proxy = JSON.parse(fs.readFileSync(path.join(folder, 'bridge.json'), 'utf8'));
process.env.DOCKET_CHATS_BRIDGE_PATH = path.join(folder, 'docket-mcp.cjs');
process.env.DOCKET_CHATS_SESSION_FILE = path.join(folder, 'session.json');
process.env.DOCKET_CHATS_WORKER = '1';
process.env.DOCKET_CLIENT = 'docket-worker';
process.env.DOCKET_URL = `http://127.0.0.1:${proxy.proxyPort}/${proxy.proxyKey}`;
process.env.DOCKET_RESUME_DIR = path.join(folder, 'resume');
require(path.join(folder, 'mcp-stdio.cjs'));
