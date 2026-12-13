import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, posix, win32 } from 'node:path';
import { once } from 'node:events';
import { startAgent } from '../acp-client.mjs';
import { createGateway } from './gateway.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const safeAlias = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const safeId = /^dp_[A-Za-z0-9_]+$/;
const safeRef = /^origin\/[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;
const safeBranch = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;
const githubRepository = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const sshExecutable = (config) =>
  config.sshExecutable ||
  (process.platform === 'win32' ? 'C:/Windows/System32/OpenSSH/ssh.exe' : 'ssh');

function placement(machine) {
  const target = machine?.config?.target;
  const workDir = machine?.config?.work_dir;
  const path = /^[A-Za-z]:[\\/]/.test(workDir || '') ? win32 : posix;
  if (
    !safeAlias.test(target || '') ||
    typeof workDir !== 'string' ||
    !path.isAbsolute(workDir) ||
    path.parse(workDir).root === workDir ||
    workDir.split(/[\\/]/).includes('..') ||
    /[\r\n\0"]/.test(workDir)
  )
    throw new Error('SSH machine needs a safe config alias and absolute work_dir');
  return { target, workDir: workDir.replace(/[\\/]+$/, ''), path };
}

function remoteNodeCommand(script, configPath) {
  const encoded = Buffer.from(JSON.stringify({ script, configPath })).toString('base64');
  return `node -e "const p=JSON.parse(Buffer.from(process.argv[1],'base64'));process.argv[2]=p.configPath;require(p.script)" ${encoded}`;
}

function sshArgs(config, machine, command, reverse) {
  const { target } = placement(machine);
  return [
    '-T',
    '-o',
    'BatchMode=yes',
    '-o',
    'ServerAliveInterval=3',
    '-o',
    'ServerAliveCountMax=2',
    '-o',
    'ControlMaster=no',
    '-o',
    'ControlPath=none',
    '-o',
    'ConnectTimeout=10',
    ...(config.sshConfigPath ? ['-F', config.sshConfigPath] : []),
    ...(reverse ? ['-o', 'ExitOnForwardFailure=yes', '-R', reverse] : []),
    '--',
    target,
    command,
  ];
}

function remoteCommand(config, machine, source, payload = {}, timeout = 30_000) {
  const args = sshArgs(config, machine, 'node -');
  const input = `const payload=JSON.parse(Buffer.from('${Buffer.from(JSON.stringify(payload)).toString('base64')}','base64'));\n(async()=>{${source}\n})().catch(()=>{process.exitCode=1});\n`;
  return new Promise((resolve, reject) => {
    const child = spawn(sshExecutable(config), args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    const timer = setTimeout(() => child.kill(), timeout);
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      if (stdout.length > 65_536) child.kill();
    });
    child.stderr.resume();
    child.once('error', reject);
    child.once('exit', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout.trim());
      else
        reject(
          Object.assign(new Error('SSH machine command failed'), {
            code: 'ssh_unavailable',
          }),
        );
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

async function remoteJson(config, machine, source, payload, timeout) {
  return JSON.parse(await remoteCommand(config, machine, source, payload, timeout));
}

function privateDir(machine, dispatch) {
  const { workDir, path } = placement(machine);
  if (!safeId.test(dispatch?.id || '')) throw new Error('Invalid SSH dispatch');
  return path.join(workDir, '.docket-runner', dispatch.id);
}

async function removePrivate(config, machine, dispatch) {
  const { workDir } = placement(machine);
  const folder = privateDir(machine, dispatch);
  await remoteCommand(
    config,
    machine,
    `
    const fs=require('node:fs');const path=require('node:path');
    if(fs.existsSync(payload.folder)){
      const root=fs.realpathSync(payload.workDir);
      const expectedParent=path.join(root,'.docket-runner');
      const parent=fs.realpathSync(path.dirname(payload.folder));
      const target=fs.realpathSync(payload.folder);
      if(parent!==expectedParent||path.dirname(target)!==parent||
        fs.lstatSync(payload.folder).isSymbolicLink())throw Error('unsafe private folder');
      fs.rmSync(payload.folder,{recursive:true,force:true});
    }
    process.stdout.write('ok');
  `,
    { workDir, folder },
  );
}

async function installFiles(config, machine, dispatch, files) {
  const folder = privateDir(machine, dispatch);
  await remoteCommand(
    config,
    machine,
    `
    const fs=require('node:fs');const path=require('node:path');
    if(process.platform==='win32')throw Error('Remote Windows ACLs are unavailable');
    let current=path.parse(payload.folder).root;
    for(const segment of path.relative(current,payload.folder).split(/[\\/]/).filter(Boolean)){
      current=path.join(current,segment);
      if(fs.existsSync(current)&&fs.lstatSync(current).isSymbolicLink())throw Error('symlink');
    }
    fs.mkdirSync(payload.folder,{recursive:true,mode:0o700});
    fs.chmodSync(payload.folder,0o700);
    for(const [name,content] of Object.entries(payload.files)){
      const file=path.join(payload.folder,name);
      if(fs.existsSync(file)&&fs.lstatSync(file).isSymbolicLink())throw Error('symlink');
      fs.writeFileSync(file,content,{mode:0o600});fs.chmodSync(file,0o600);
    }
    process.stdout.write('ok');
  `,
    { folder, files },
  );
  return folder;
}

async function checkPermission(config, machine, cwd, params) {
  const { path: remotePath } = placement(machine);
  const call = params?.toolCall;
  if (
    !call ||
    ![
      'read',
      'search',
      'think',
      'edit',
      'delete',
      'move',
      'execute',
      'fetch',
      'switch_mode',
    ].includes(call.kind)
  )
    return false;
  const paths = Array.isArray(call.locations) ? call.locations.map((x) => x.path) : [];
  if (call.kind === 'execute' && call.rawInput?.cwd) paths.push(call.rawInput.cwd);
  if (!paths.length) return call.kind === 'execute';
  if (
    paths.some(
      (path) =>
        typeof path !== 'string' ||
        !remotePath.isAbsolute(path) ||
        path.split(/[\\/]/).includes('..'),
    )
  )
    return false;
  try {
    return (
      (await remoteJson(
        config,
        machine,
        `
      const fs=require('node:fs');const path=require('node:path');
      const root=path.resolve(payload.cwd);
      const inside=(target)=>{const full=path.resolve(target);if(full!==root&&!full.startsWith(root+path.sep))return false;
        let current=path.parse(full).root;for(const part of path.relative(current,full).split(/[\\/]/).filter(Boolean)){
          current=path.join(current,part);try{if(fs.lstatSync(current).isSymbolicLink())return false;}
          catch(e){if(e.code==='ENOENT')break;return false;}}
        return true;};
      process.stdout.write(JSON.stringify(payload.paths.every(inside)));
    `,
        { cwd, paths },
      )) === true
    );
  } catch {
    return false;
  }
}

export function createSshAdapter(config) {
  const gateway = createGateway({ baseUrl: config.baseUrl || 'http://127.0.0.1:7420' });
  const bridgeStates = new Map();
  return {
    async snapshotResume({ dispatch, machine }) {
      const folder = privateDir(machine, dispatch);
      return remoteJson(
        config,
        machine,
        `
        const fs=require('node:fs');const path=require('node:path');const dir=path.join(payload.folder,'resume');
        const files={};if(fs.existsSync(dir))for(const bucket of fs.readdirSync(dir)){
          if(!/^[a-f0-9]{24}$/.test(bucket))throw Error('unexpected credential folder');
          const sub=path.join(dir,bucket);if(!fs.lstatSync(sub).isDirectory()||fs.lstatSync(sub).isSymbolicLink())throw Error('unsafe credential folder');
          for(const name of fs.readdirSync(sub)){
            if(!/^run_[A-Za-z0-9_-]+\\.json$/.test(name))throw Error('unexpected credential file');
            const file=path.join(sub,name);const stat=fs.lstatSync(file);
            if(!stat.isFile()||stat.isSymbolicLink()||stat.size>16384||files[name])throw Error('unsafe credential file');
            files[name]=fs.readFileSync(file).toString('base64');
          }
        }
        process.stdout.write(JSON.stringify(files));
      `,
        { folder },
      );
    },
    async restoreResume({ dispatch, machine, files }) {
      const folder = privateDir(machine, dispatch);
      if (
        !files ||
        Object.entries(files).some(
          ([name, bytes]) =>
            !/^run_[A-Za-z0-9_-]+\.json$/.test(name) ||
            typeof bytes !== 'string' ||
            bytes.length > 22000,
        )
      )
        throw new Error('Invalid saved box run credential');
      await remoteCommand(
        config,
        machine,
        `
        const fs=require('node:fs');const path=require('node:path');const crypto=require('node:crypto');const root=fs.realpathSync(payload.folder);
        const bridge=JSON.parse(fs.readFileSync(path.join(root,'bridge.json'),'utf8'));
        if(!Number.isInteger(bridge.proxyPort)||bridge.proxyPort<1||bridge.proxyPort>65535||
          !/^[a-f0-9]{64}$/.test(bridge.proxyKey))throw Error('unsafe bridge URL');
        const url='http://127.0.0.1:'+bridge.proxyPort+'/'+bridge.proxyKey;
        const base=path.join(root,'resume');if(fs.existsSync(base)&&fs.lstatSync(base).isSymbolicLink())throw Error('unsafe resume folder');
        const dir=path.join(base,crypto.createHash('sha256').update(url).digest('hex').slice(0,24));
        fs.mkdirSync(dir,{recursive:true,mode:0o700});fs.chmodSync(dir,0o700);
        for(const [name,bytes] of Object.entries(payload.files)){
          if(!/^run_[A-Za-z0-9_-]+\\.json$/.test(name))throw Error('unsafe credential name');
          const record=JSON.parse(Buffer.from(bytes,'base64').toString('utf8'));
          if(record.run_id!==name.slice(0,-5)||!/^http:\\/\\/127\\.0\\.0\\.1:[0-9]{1,5}\\/[a-f0-9]{64}$/.test(record.url))throw Error('unsafe saved credential');
          record.url=url;
          const file=path.join(dir,name);if(fs.existsSync(file)&&fs.lstatSync(file).isSymbolicLink())throw Error('unsafe credential file');
          fs.writeFileSync(file,JSON.stringify(record),{mode:0o600});fs.chmodSync(file,0o600);
        }
        process.stdout.write('ok');
      `,
        { folder, files },
      );
    },
    async branchState({ machine, cwd }) {
      const { workDir, path } = placement(machine);
      const root = path.resolve(workDir);
      const checkout = path.resolve(cwd || '');
      if (!checkout.startsWith(root + path.sep) || path.dirname(checkout) !== root)
        throw new Error('SSH worktree is outside the machine folder');
      return remoteJson(
        config,
        machine,
        `
        const cp=require('node:child_process');const fs=require('node:fs');const path=require('node:path');
        const root=fs.realpathSync(payload.root);const cwd=fs.realpathSync(payload.cwd);
        if(path.dirname(cwd)!==root)throw Error('unsafe worktree');
        const git=(args)=>cp.execFileSync('git',['-C',cwd,...args],{encoding:'utf8',timeout:30000}).trim();
        const clean=!git(['status','--porcelain'])&&!git(['stash','list']);let pushed=false;
        try{
          git(['fetch','--prune','origin']);
          const local=[git(['rev-parse','HEAD']),...git(['for-each-ref','--format=%(objectname)','refs/heads']).split('\\n').filter(Boolean)];
          const remote=git(['for-each-ref','--format=%(refname) %(objectname)','refs/remotes/origin'])
            .split('\\n').filter(line=>line&&!line.startsWith('refs/remotes/origin/HEAD '))
            .map(line=>line.split(' ')[1]);
          pushed=!!remote.length&&local.every(tip=>remote.some(ref=>{
            try{git(['merge-base','--is-ancestor',tip,ref]);return true;}catch{return false;}
          }));
        }catch{}
        process.stdout.write(JSON.stringify({clean,pushed}));
      `,
        { root, cwd: checkout },
      );
    },
    async check({ machine, agents = [] }) {
      const versions = await remoteJson(
        config,
        machine,
        `
        const cp=require('node:child_process');
        const run=(cmd,args)=>cp.execFileSync(cmd,args,{encoding:'utf8',timeout:10000}).trim();
        process.stdout.write(JSON.stringify({node:run('node',['--version']),git:run('git',['--version'])}));
      `,
      );
      const states = {};
      for (const agent of agents) {
        const probe = { id: `dp_check_${randomUUID().replace(/-/g, '')}` };
        let started;
        try {
          if (!agent?.name || !agent?.command || !Array.isArray(agent.args || [])) throw Error();
          const folder = await installFiles(config, machine, probe, {
            'remote-agent.cjs': await readFile(join(here, 'remote-agent.cjs'), 'utf8'),
            'agent.json': JSON.stringify({
              command: agent.command,
              args: agent.args || [],
              env: agent.env || {},
              cwd: placement(machine).workDir,
            }),
          });
          started = await startAgent(
            {
              command: sshExecutable(config),
              args: sshArgs(
                config,
                machine,
                remoteNodeCommand(
                  placement(machine).path.join(folder, 'remote-agent.cjs'),
                  placement(machine).path.join(folder, 'agent.json'),
                ),
              ),
            },
            config.repository || config.home || process.cwd(),
            () => {},
          );
          states[agent.name] = 'ready';
        } catch {
          states[agent.name] = 'unavailable';
        } finally {
          await started?.close().catch(() => {});
          await removePrivate(config, machine, probe).catch(() => {});
        }
      }
      return { ...versions, agents: states };
    },
    async prepare({ dispatch, workspace, machine }) {
      const { workDir, path: remotePath } = placement(machine);
      const branch = workspace?.branch_hint?.replace('<owner>', config.workerBranchOwner || '');
      const repository = workspace?.repository;
      const repositoryName =
        typeof repository === 'string' &&
        githubRepository.test(repository) &&
        !repository.split('/').some((part) => part === '.' || part === '..');
      const localRepository =
        typeof repository === 'string' &&
        remotePath.isAbsolute(repository) &&
        !repository.split(/[\\/]/).includes('..');
      if (
        !safeRef.test(workspace?.base_ref || '') ||
        workspace.base_ref.includes('..') ||
        !safeBranch.test(branch || '') ||
        branch.includes('..') ||
        branch.includes('//') ||
        (!repositoryName && !localRepository) ||
        /[\r\n\0]/.test(repository)
      )
        throw new Error('SSH worker repository or branch is invalid');
      const cloneUrl = repositoryName ? `https://github.com/${repository}.git` : repository;
      const cwd = remotePath.join(workDir, dispatch.id);
      await remoteCommand(
        config,
        machine,
        `
        const fs=require('node:fs');const cp=require('node:child_process');
        const git=(args)=>cp.execFileSync('git',args,{encoding:'utf8',timeout:120000}).trim();
        fs.mkdirSync(payload.workDir,{recursive:true,mode:0o700});
        const fresh=!fs.existsSync(payload.cwd+'/.git');
        if(fresh)git(['clone','--no-checkout','--',payload.repository,payload.cwd]);
        const origin=git(['-C',payload.cwd,'config','--get','remote.origin.url']);
        if(origin!==payload.repository)throw Error('repository mismatch');
        git(['-C',payload.cwd,'fetch','origin',payload.base]);
        const current=git(['-C',payload.cwd,'branch','--show-current']);
        if(!fresh&&current&&current!==payload.branch)throw Error('branch mismatch');
        if(fresh){
          const pushed=git(['-C',payload.cwd,'ls-remote','--heads','origin',payload.branch]);
          if(pushed)git(['-C',payload.cwd,'fetch','origin',payload.branch]);
          git(['-C',payload.cwd,'switch','-c',payload.branch,'origin/'+(pushed?payload.branch:payload.base)]);
        }
        else if(!current){
          const existing=git(['-C',payload.cwd,'branch','--list',payload.branch]);
          git(['-C',payload.cwd,'switch',...(existing?[]:['-c']),payload.branch,...(existing?[]:['origin/'+payload.base])]);
        }
        const dirty=git(['-C',payload.cwd,'status','--porcelain']);
        if(!dirty){try{git(['-C',payload.cwd,'merge','--ff-only','origin/'+payload.base]);}catch{}}
        process.stdout.write(payload.cwd);
      `,
        {
          workDir,
          cwd,
          repository: cloneUrl,
          base: workspace.base_ref.slice(7),
          branch,
        },
        180_000,
      );
      await installFiles(config, machine, dispatch, {
        'remote-agent.cjs': await readFile(join(here, 'remote-agent.cjs'), 'utf8'),
      });
      return cwd;
    },
    async openBridge({ dispatch, machine }) {
      const { path: remotePath } = placement(machine);
      const folder = privateDir(machine, dispatch);
      const previous = await remoteJson(
        config,
        machine,
        `
        const fs=require('node:fs');let value=null;
        try{value=JSON.parse(fs.readFileSync(payload.file,'utf8'));}
        catch(error){if(error.code!=='ENOENT')throw error;}
        process.stdout.write(JSON.stringify(value));
      `,
        { file: remotePath.join(folder, 'bridge.json') },
      );
      if (
        previous &&
        (!Number.isInteger(previous.proxyPort) ||
          previous.proxyPort < 1 ||
          previous.proxyPort > 65535 ||
          !/^[a-f0-9]{64}$/.test(previous.proxyKey))
      )
        throw new Error('Saved SSH bridge URL is invalid');
      await remoteCommand(
        config,
        machine,
        `const fs=require('node:fs');fs.rmSync(payload.file,{force:true});process.stdout.write('ok');`,
        { file: remotePath.join(folder, 'session.json') },
      );
      const gate = await gateway.open({ dispatchId: dispatch.id });
      let tunnel;
      try {
        const forwardPort = Number(
          await remoteCommand(
            config,
            machine,
            `
          const net=require('node:net');const server=net.createServer();
          server.listen(0,'127.0.0.1',()=>{const port=server.address().port;server.close(()=>process.stdout.write(String(port)));});
        `,
          ),
        );
        if (!Number.isInteger(forwardPort) || forwardPort < 1)
          throw new Error('Remote forward port unavailable');
        const proxyKey =
          previous?.proxyKey || randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, '');
        await installFiles(config, machine, dispatch, {
          'remote-proxy.cjs': await readFile(join(here, 'remote-proxy.cjs'), 'utf8'),
          'remote-bridge.cjs': await readFile(join(here, 'remote-bridge.cjs'), 'utf8'),
          'mcp-stdio.cjs': await readFile(join(here, '../mcp-stdio.cjs'), 'utf8'),
          'docket-mcp.cjs': await readFile(config.bridgePath, 'utf8'),
          'proxy.json': JSON.stringify({
            forwardPort,
            key: gate.key,
            proxyKey,
            listenPort: previous?.proxyPort || 0,
          }),
        });
        tunnel = spawn(
          sshExecutable(config),
          sshArgs(
            config,
            machine,
            remoteNodeCommand(
              remotePath.join(folder, 'remote-proxy.cjs'),
              remotePath.join(folder, 'proxy.json'),
            ),
            `127.0.0.1:${forwardPort}:127.0.0.1:${gate.address.port}`,
          ),
          { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
        );
        const ready = await Promise.race([
          new Promise((resolve, reject) => {
            let line = '';
            tunnel.stdout.on('data', (chunk) => {
              line += chunk;
              if (line.includes('\n')) {
                try {
                  resolve(JSON.parse(line.slice(0, line.indexOf('\n'))));
                } catch {
                  reject(new Error('Remote gateway readiness invalid'));
                }
              }
            });
            tunnel.once('error', reject);
            tunnel.once('exit', () => reject(new Error('SSH gateway tunnel exited')));
          }),
          pause(15_000).then(() => {
            throw new Error('SSH gateway tunnel did not become ready');
          }),
        ]);
        if (
          !Number.isInteger(ready.port) ||
          ready.port < 1 ||
          ready.port > 65535 ||
          (previous && ready.port !== previous.proxyPort)
        )
          throw new Error('Remote gateway port unavailable');
        const publicBind = await remoteJson(
          config,
          machine,
          `
          const os=require('node:os');const net=require('node:net');
          const addresses=Object.values(os.networkInterfaces()).flat().filter(x=>x&&!x.internal).map(x=>x.address);
          const reaches=(host)=>new Promise(resolve=>{const socket=net.connect({host,port:payload.port});
            socket.setTimeout(500);socket.once('connect',()=>{socket.destroy();resolve(true)});
            socket.once('error',()=>resolve(false));socket.once('timeout',()=>{socket.destroy();resolve(false)});});
          process.stdout.write(JSON.stringify(!addresses.length||(await Promise.all(addresses.map(reaches))).some(Boolean)));
        `,
          { port: forwardPort },
        );
        if (publicBind) throw new Error('SSH public reverse bind refused');
        await installFiles(config, machine, dispatch, {
          'bridge.json': JSON.stringify({ proxyPort: ready.port, proxyKey }),
        });
        let sessionId = null;
        let closed = false;
        let closing = null;
        const state = { preserve: false };
        bridgeStates.set(dispatch.id, state);
        const sessionFile = remotePath.join(folder, 'session.json');
        const mcpServer = {
          name: 'docket',
          command: 'node',
          args: [remotePath.join(folder, 'remote-bridge.cjs')],
          env: [],
        };
        const bridge = {
          mcpServer,
          gatewayAddress: gate.address,
          remoteForwardPort: forwardPort,
          remoteProxyPort: ready.port,
          get sessionId() {
            return sessionId;
          },
          async ready() {
            for (let attempt = 0; attempt < 50; attempt++) {
              const state = await remoteJson(
                config,
                machine,
                `
                const fs=require('node:fs');let value={};
                try{value=JSON.parse(fs.readFileSync(payload.file,'utf8'));}catch{}
                process.stdout.write(JSON.stringify(value));
              `,
                { file: sessionFile },
              );
              if (state.session_id) {
                sessionId = state.session_id;
                return sessionId;
              }
              await pause(100);
            }
            throw new Error('Remote MCP bridge did not start');
          },
          async call(name, args) {
            const reply = await remoteJson(
              config,
              machine,
              `
              const fs=require('node:fs');
              const session=JSON.parse(fs.readFileSync(payload.file,'utf8'));
              const response=await fetch('http://127.0.0.1:'+session.control_port,{
                method:'POST',headers:{authorization:'Bearer '+session.control_token,'content-type':'application/json'},
                body:JSON.stringify({name:payload.name,args:payload.args})});
              if(!response.ok)throw Error('control refused');
              const result=await response.json();
              const latest=JSON.parse(fs.readFileSync(payload.file,'utf8'));
              process.stdout.write(JSON.stringify({result,sessionId:latest.session_id}));
            `,
              { file: sessionFile, name, args },
            );
            if (reply.sessionId) sessionId = reply.sessionId;
            const result = reply.result;
            if (result.isError || result.structuredContent?.code)
              throw new Error(`Remote Docket ${name} refused`);
            return result.structuredContent;
          },
          async hasCredential(runId) {
            return remoteJson(
              config,
              machine,
              `
              const fs=require('node:fs');const path=require('node:path');
              let found=false;const visit=(p)=>{if(!fs.existsSync(p))return;for(const name of fs.readdirSync(p)){
                const child=path.join(p,name);if(fs.statSync(child).isDirectory())visit(child);else if(name===payload.run+'.json')found=true;}};
              visit(payload.folder);process.stdout.write(JSON.stringify(found));
            `,
              { folder: remotePath.join(folder, 'resume'), run: runId },
            );
          },
          async close() {
            if (closed) return;
            if (closing) return closing;
            closing = (async () => {
              await gate.close();
              tunnel.stdin.end();
              if (tunnel.exitCode === null && tunnel.signalCode === null)
                await Promise.race([once(tunnel, 'exit'), pause(1500)]);
              if (tunnel.exitCode === null && tunnel.signalCode === null) tunnel.kill();
              if (!state.preserve) await removePrivate(config, machine, dispatch);
              closed = true;
              bridgeStates.delete(dispatch.id);
            })();
            try {
              await closing;
            } finally {
              closing = null;
            }
          },
        };
        return bridge;
      } catch (error) {
        tunnel?.kill();
        await gate.close();
        bridgeStates.delete(dispatch.id);
        if (previous) {
          await remoteCommand(
            config,
            machine,
            `
            const fs=require('node:fs');const path=require('node:path');
            const root=fs.realpathSync(payload.folder);
            for(const name of ['proxy.json','session.json']){
              const file=path.join(root,name);
              if(path.dirname(file)!==root)throw Error('unsafe bridge file');
              fs.rmSync(file,{force:true});
            }
            process.stdout.write('ok');
          `,
            { folder },
          ).catch(() => {});
        } else await removePrivate(config, machine, dispatch).catch(() => {});
        throw error;
      }
    },
    async start({ agentConfig, cwd, dispatch, machine, onUpdate }) {
      const folder = privateDir(machine, dispatch);
      if (!agentConfig?.command || !Array.isArray(agentConfig.args || []))
        throw new Error('Invalid SSH ACP command');
      await installFiles(config, machine, dispatch, {
        'agent.json': JSON.stringify({
          command: agentConfig.command,
          args: agentConfig.args || [],
          env: agentConfig.env || {},
          cwd,
        }),
        'remote-agent.cjs': await readFile(join(here, 'remote-agent.cjs'), 'utf8'),
      });
      return startAgent(
        {
          command: sshExecutable(config),
          args: sshArgs(
            config,
            machine,
            remoteNodeCommand(
              placement(machine).path.join(folder, 'remote-agent.cjs'),
              placement(machine).path.join(folder, 'agent.json'),
            ),
          ),
        },
        config.repository || config.home || process.cwd(),
        onUpdate,
        (params) => checkPermission(config, machine, cwd, params),
      );
    },
    async teardown({ agent, dispatch, machine, reason }) {
      const preserve = ['parked', 'stopped', 'closing', 'wake retry'].includes(reason);
      const state = bridgeStates.get(dispatch.id);
      if (state) state.preserve = preserve;
      try {
        await agent?.close();
      } finally {
        if (!preserve) await removePrivate(config, machine, dispatch);
      }
    },
    close: () => gateway.close(),
  };
}
