/** Installed worker bridge. Kept dependency-free so the generated install works outside this repo. */
export function mcpClientScript(): string {
  return String.raw`#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const META_KEY = 'docket/run_resume_token';
const safeRun = /^run_[A-Za-z0-9_-]{1,96}$/;
const hash = (s) => crypto.createHash('sha256').update(s).digest('hex');
const baseUrl = (value) => (value || process.env.DOCKET_URL || 'http://127.0.0.1:7420').replace(/\/+$/, '').replace(/\/mcp$/, '');
const error = (message, code) => Object.assign(new Error(message), { code });
const isForbidden = (result) => result && result.isError &&
  (result.structuredContent && result.structuredContent.code === 'forbidden' ||
    /^forbidden\b/i.test(result.content && result.content[0] && result.content[0].text || ''));

function createClient(options = {}) {
  const url = baseUrl(options.url);
  const redirect = options.gatewayKey ? 'error' : 'follow';
  const token = options.gatewayKey ? undefined : options.token || process.env.DOCKET_TOKEN;
  let clientName = options.clientName || process.env.DOCKET_CLIENT || 'docket-worker';
  const store = options.store || path.join(process.env.DOCKET_RESUME_DIR || path.join(os.homedir(), '.docket', 'run-resume'), hash(url).slice(0, 24));
  let session = null;
  let streamAbort = null;
  let sequence = 0;
  const credentialPath = (runId) => {
    if (!safeRun.test(runId)) throw error('Invalid run ID', 'validation');
    return path.join(store, runId + '.json');
  };
  const readCredential = (runId) => {
    try {
      const record = JSON.parse(fs.readFileSync(credentialPath(runId), 'utf8'));
      if (record.url !== url || record.run_id !== runId) return null;
      record.tokens = Array.isArray(record.tokens) ? record.tokens : [record.token];
      if (!record.tokens.every((value) => typeof value === 'string' && value.length === 43)) throw Error();
      return record;
    } catch (cause) {
      if (cause.code === 'ENOENT') return null;
      throw error('Cannot read the private run credential', 'credential_store');
    }
  };
  const saveCredential = (runId, secrets, label, sessionId = session, pendingSession = null, itemId = null) => {
    const tokens = Array.isArray(secrets) ? secrets : [secrets];
    if (!tokens.length || !tokens.every((value) => typeof value === 'string' && value.length === 43)) throw error('Missing private run credential', 'credential_store');
    fs.mkdirSync(store, { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32') fs.chmodSync(store, 0o700);
    const target = credentialPath(runId);
    const temporary = target + '.' + crypto.randomBytes(8).toString('hex') + '.tmp';
    try {
      fs.writeFileSync(temporary, JSON.stringify({ url, run_id: runId, item_id: itemId, token: tokens.at(-1), tokens, session_id: sessionId, pending_session_id: pendingSession, agent_label: label || null, client: clientName }), { mode: 0o600, flag: 'wx' });
      fs.renameSync(temporary, target);
    } finally {
      try { fs.unlinkSync(temporary); } catch (cause) { if (cause.code !== 'ENOENT') throw cause; }
    }
  };
  // DKT-531: a requested worker's way back to the run that Docket made for it. It is saved before
  // Docket hears of it, and only its digest leaves this store.
  const createRunCredential = (runId, owner = {}) => withCredentialLock(runId, () => {
    const secret = crypto.randomBytes(32).toString('base64url');
    saveCredential(runId, secret, owner.agent_label, session, null, owner.item_id);
    return { digest: hash('docket/run-resume/v1\0' + runId + '\0' + secret) };
  });
  const forgetCredential = (runId) => {
    try { fs.unlinkSync(credentialPath(runId)); } catch (cause) { if (cause.code !== 'ENOENT') throw cause; }
  };
  async function withCredentialLock(runId, action) {
    fs.mkdirSync(store, { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32') fs.chmodSync(store, 0o700);
    const lock = credentialPath(runId) + '.lock';
    let descriptor;
    for (let attempt = 0; attempt < 120; attempt++) {
      try { descriptor = fs.openSync(lock, 'wx', 0o600); fs.writeSync(descriptor, String(process.pid)); break; }
      catch (cause) {
        if (cause.code !== 'EEXIST') throw error('Cannot lock the private run credential', 'credential_store');
        try {
          const owner = Number(fs.readFileSync(lock, 'utf8'));
          let dead = false;
          if (Number.isSafeInteger(owner) && owner > 0) {
            try { process.kill(owner, 0); } catch (failure) { dead = failure.code === 'ESRCH'; }
          }
          if (dead || Date.now() - fs.statSync(lock).mtimeMs > 60_000) fs.unlinkSync(lock);
        } catch (failure) { if (failure.code !== 'ENOENT') throw failure; }
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
    if (descriptor === undefined) throw error('Private run credential is busy', 'credential_store');
    try { return await action(); }
    finally {
      fs.closeSync(descriptor);
      try { fs.unlinkSync(lock); } catch (cause) { if (cause.code !== 'ENOENT') throw cause; }
    }
  }
  const headers = (extra = {}) => ({
    'content-type': 'application/json',
    ...(options.gatewayKey ? { 'x-docket-gateway-key': options.gatewayKey } : {}),
    accept: 'application/json, text/event-stream',
    ...(token ? { authorization: 'Bearer ' + token } : {}),
    ...(session ? { 'mcp-session-id': session } : {}),
    ...extra,
  });
  // A restarting server or proxy can send HTML instead of a JSON-RPC envelope.
  // Keep 404 for the MCP session-loss check below.
  async function request(options) {
    let response;
    try { response = await fetch(url + '/mcp', { ...options, redirect }); }
    catch { throw error('MCP connection ended', session ? 'session_lost' : 'transport'); }
    if (response.status >= 500 || response.status === 401 || response.status === 403) {
      await response.body?.cancel();
      if (response.status >= 500) throw error('MCP temporarily unavailable', 'transport');
      throw error('MCP authorization denied', 'forbidden');
    }
    return response;
  }
  async function rpc(method, params) {
    const response = await request({ method: 'POST', headers: headers(), body: JSON.stringify({ jsonrpc: '2.0', id: ++sequence, method, params }) });
    session = response.headers.get('mcp-session-id') || session;
    const body = await response.text();
    const data = /^data: (.*)$/m.exec(body);
    let json;
    try { json = JSON.parse(data ? data[1] : body); } catch { throw error('Invalid MCP response', 'protocol'); }
    if (response.status === 404 && json.error && json.error.code === -32001) throw error('MCP session ended', 'session_lost');
    if (json.error) throw error('MCP request failed', json.error.code);
    return json.result;
  }
  async function connect() {
    session = null;
    if (streamAbort) streamAbort.abort();
    const initialized = await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: clientName, version: '1' } });
    if (!initialized || !session) throw error('MCP initialize did not issue a session', 'protocol');
    await request({ method: 'POST', headers: headers(), body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) });
  }
  async function openRecoveryStream() {
    streamAbort = new AbortController();
    const stream = await request({ method: 'GET', headers: headers({ accept: 'text/event-stream' }), signal: streamAbort.signal });
    if (!stream.ok || !stream.body) throw error('MCP stream did not open', 'protocol');
  }
  async function rebind(runId, force = false) {
    return withCredentialLock(runId, () => rebindUnlocked(runId, force));
  }
  async function rebindUnlocked(runId, force = false) {
    const record = readCredential(runId);
    if (!record) throw error('No private credential for this run', 'credential_store');
    if (!session && record.client) clientName = record.client;
    if (!session && !force && record.session_id) session = record.session_id;
    if (session) {
      try {
        const identity = await rpc('tools/call', { name: 'whoami', arguments: {} });
        if (isForbidden(identity)) throw error('MCP authorization denied', 'forbidden');
        if (identity.isError) throw error('Cannot verify saved MCP session', 'rebind_retry');
      }
      catch (cause) {
        if (cause.code !== 'session_lost') throw cause;
        session = null;
      }
    }
    if (force && record.session_id === session) await connect();
    if (!force && record.session_id === session && record.tokens.length === 1) return false;
    if (!session) await connect();
    await openRecoveryStream();
    try {
      const candidates = [...record.tokens];
      if (record.pending_session_id === session) {
        const current = candidates.at(-1);
        const confirmed = await rpc('tools/call', { name: 'recover_run_session', arguments: { target_run_id: runId, role: 'implementer', agent_label: record.agent_label || undefined, resume_token: current } });
        if (!confirmed.isError) {
          saveCredential(runId, current, record.agent_label, session, null, record.item_id);
          return true;
        }
        if (!isForbidden(confirmed))
          throw error('Docket recovery is temporarily unavailable', 'rebind_retry');
      }
      for (const candidate of [...candidates].reverse()) {
        const nextToken = crypto.randomBytes(32).toString('base64url');
        saveCredential(runId, [...candidates, nextToken], record.agent_label, record.session_id, session, record.item_id);
        const result = await rpc('tools/call', { name: 'recover_run_session', arguments: { target_run_id: runId, role: 'implementer', agent_label: record.agent_label || undefined, resume_token: candidate, next_resume_token: nextToken } });
        if (result.isError) {
          if (!isForbidden(result))
            throw error('Docket recovery is temporarily unavailable', 'rebind_retry');
          continue;
        }
        saveCredential(runId, nextToken, record.agent_label, session, null, record.item_id);
        return true;
      }
      // A definitive denial after trying every locally held proof means the
      // credential was revoked (including owner release) or is unusable.
      forgetCredential(runId);
      throw error('Docket refused run recovery', 'rebind_refused');
    } finally {
      streamAbort.abort();
      streamAbort = null;
    }
  }
  async function call(name, args = {}) {
    if (!session && args.run_id) {
      const saved = readCredential(args.run_id);
      if (saved) {
        if (saved.client) clientName = saved.client;
        await rebind(args.run_id);
      }
    }
    if (!session) await connect();
    if (args.run_id) {
      const prior = readCredential(args.run_id);
      if (prior && prior.session_id !== session) await rebind(args.run_id);
    }
    let result;
    const requestArgs = name === 'claim_lead' || name === 'start_run'
      ? { ...args, resume_capability: true }
      : args;
    try { result = await rpc('tools/call', { name, arguments: requestArgs }); }
    catch (cause) {
      if (cause.code !== 'session_lost') throw cause;
      await connect();
      if (args.run_id) await rebind(args.run_id);
      result = await rpc('tools/call', { name, arguments: requestArgs });
    }
    if (!result.isError && (name === 'claim_lead' || name === 'start_run')) {
      const runId = (result.structuredContent && result.structuredContent.run_id) || (result._meta && result._meta['docket/run_id']);
      if (runId) {
        const newToken = result._meta && result._meta[META_KEY];
        if (newToken) saveCredential(runId, newToken, args.agent_label, session, null, args.id);
        else if (!readCredential(runId)) throw error('Claim succeeded without a recoverable credential', 'credential_store');
      }
    }
    if (!result.isError && (name === 'finish_run' || name === 'release_lead') && args.run_id) forgetCredential(args.run_id);
    const ended = result.structuredContent && result.structuredContent.code === 'conflict'
      ? result.structuredContent.message
      : result.content && result.content[0] && result.content[0].text;
    if (result.isError && args.run_id && typeof ended === 'string' && /^\s*(?:conflict: )?Run run_[A-Za-z0-9_-]+ has ended\b/.test(ended)) forgetCredential(args.run_id);
    if (result._meta) delete result._meta[META_KEY];
    return result;
  }
  async function close() {
    if (streamAbort) streamAbort.abort();
    if (session) {
      try { await fetch(url + '/mcp', { method: 'DELETE', redirect, headers: headers() }); } catch {}
    }
    session = null;
  }
  async function list() {
    if (!session) await connect();
    try { return await rpc('tools/list', {}); }
    catch (cause) {
      if (cause.code !== 'session_lost') throw cause;
      await connect();
      return rpc('tools/list', {});
    }
  }
  return { call, list, rebind, close, credentialPath, createRunCredential };
}

module.exports = createClient;
if (require.main === module) {
  const args = process.argv.slice(2);
  if (args[0] !== '--rebind-run' || !args[1]) {
    process.stderr.write('Usage: docket-mcp.cjs --rebind-run RUN_ID [--url URL]\n');
    process.exitCode = 1;
  } else {
    const urlAt = args.indexOf('--url');
    const client = createClient({ url: urlAt >= 0 ? args[urlAt + 1] : undefined });
    client.rebind(args[1]).then((changed) => {
      process.stdout.write(changed ? 'run rebound\n' : 'run session still active\n');
      // Keep this session available to the next short-lived wait process.
    }).catch((cause) => {
      process.stderr.write('docket-mcp: ' + cause.message + '\n');
      process.exitCode = 1;
      return client.close();
    });
  }
}
`;
}
