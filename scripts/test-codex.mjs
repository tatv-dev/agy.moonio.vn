import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { once } from 'node:events';
import { test } from 'node:test';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';

await test('Codex device login, owner-only access and model changes across turns', async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agy-codex-test-')));
  const app = Fastify();
  const childCode = String.raw`
const line = require('node:readline').createInterface({input:process.stdin});
const fs = require('node:fs');
const auth = require('node:path').join(process.env.CODEX_HOME, 'fixture-auth');
const send = packet => process.stdout.write(JSON.stringify(packet)+'\n');
let count = 0;
line.on('line', raw => {
  const {id,method,params} = JSON.parse(raw);
  const reply = result => send({id,result});
  const note = (method,params) => send({method,params});
  if (method === 'initialized') return;
  if (method === 'initialize') return reply({});
  if (method === 'account/read') return reply({account:fs.existsSync(auth)?{type:'chatgpt',email:'test@example.org',planType:'plus'}:null});
  if (method === 'account/login/start' && params.type === 'chatgptDeviceCode') {
    reply({type:'chatgptDeviceCode',loginId:'fixture-id',verificationUrl:'https://auth.openai.com/codex/device',userCode:'FIXTURE'});
    const timer = setInterval(() => { if (fs.existsSync(require('node:path').join(process.env.CODEX_HOME, 'authorized'))) {
      clearInterval(timer); fs.writeFileSync(auth,'connected'); note('account/login/completed',{loginId:'fixture-id',success:true});
    } }, 15);
    return;
  }
  if (method === 'account/logout') { fs.rmSync(auth,{force:true}); return reply({}); }
  if (method === 'account/rateLimits/read') return reply({rateLimits:{limitId:'codex',limitName:'Codex',planType:'plus',primary:{usedPercent:15,windowDurationMins:300,resetsAt:1798000000},secondary:{usedPercent:40,windowDurationMins:10080,resetsAt:1798500000}}});
  if (method === 'model/list') return reply({data:[{id:'catalog-default',model:'fast-code',displayName:'Fast',isDefault:true,defaultReasoningEffort:'medium',supportedReasoningEfforts:[{reasoningEffort:'medium'},{reasoningEffort:'xhigh',description:'Extra depth'}]},{id:'catalog-review',model:'review-code',displayName:'Review'},{id:'hidden',hidden:true}],nextCursor:null});
  if (method === 'thread/start' && params.approvalPolicy === 'never' && params.sandbox === 'read-only') return reply({thread:{id:'one-thread'}});
  if (method === 'turn/start' && params.threadId === 'one-thread' && (params.sandboxPolicy.type === 'readOnly' || params.sandboxPolicy.type === 'workspaceWrite') && !params.sandboxPolicy.networkAccess && (params.model === 'fast-code' ? params.effort === 'xhigh' : params.effort === undefined)) {
    const turn = {id:'turn-'+(++count),status:'completed'};
    reply({turn}); note('turn/started',{threadId:params.threadId,turn});
    note('item/agentMessage/delta',{threadId:'other-thread',turnId:turn.id,itemId:'other',delta:'not ours'});
    note('item/agentMessage/delta',{threadId:params.threadId,turnId:turn.id,itemId:'output',delta:'Using '+params.model+':'+params.sandboxPolicy.type+(params.input.some(i=>i.type==='image'&&i.image_url==='data:image/png;base64,AAAA')?'+img':'')});
    return note('turn/completed',{threadId:params.threadId,turn});
  }
  send({id,error:{code:-1,message:'Unexpected test fixture request'}});
});
`;
  // Fixture child only: exercise the stdio transport without contacting OpenAI or a real profile.
  const child = path.join(dir, 'fixture.cjs');
  fs.writeFileSync(child, childCode);
  const projects = path.join(dir, 'projects');
  fs.mkdirSync(projects);
  const realSpawn = cp.spawn;
  const spawnMock = t.mock.method(cp, 'spawn', (_bin, args, options) => {
    assert.deepEqual(args, ['-c', 'cli_auth_credentials_store="file"', 'app-server']);
    assert.equal(options.env.DB_ENCRYPTION_KEY, undefined);
    return realSpawn(process.execPath, [child], options);
  });
  syncBuiltinESMExports();
  Object.assign(process.env, { CODEX_BIN: process.execPath, CODEX_OWNER: 'owner', DB_PATH: path.join(dir, 'test.db'), ALLOWED_ROOTS: projects, DB_ENCRYPTION_KEY: 'e'.repeat(64), APP_MASTER_KEY: 'f'.repeat(64) });
  process.env.CODEX_RUN_AS = '';
  const { codexCommand } = await import('../server/dist/codex/rpc.js');
  for (const runAs of ['agyweb:agyweb', 'www-data:www-data']) {
    const [user, group] = runAs.split(':');
    for (const args of [['--version'], ['login','status'], ['app-server']]) {
      assert.deepEqual(codexCommand(args, runAs, 'linux'), {
        bin: '/usr/bin/setpriv', args: [`--reuid=${user}`,`--regid=${group}`,'--init-groups','--no-new-privs','--',process.execPath,...args], runAs,
      });
    }
  }
  assert.throws(() => codexCommand([], 'bad format', 'linux'));
  assert.throws(() => codexCommand([], 'root', 'linux'));
  assert.throws(() => codexCommand([], 'agyweb:agyweb', 'win32'));
  const { getDb, closeDb } = await import('../server/dist/db/index.js');
  const { hashToken } = await import('../server/dist/auth/crypto.js');
  const { registerCodexRoutes } = await import('../server/dist/codex/routes.js');
  const { registerAgentRoutes } = await import('../server/dist/antigravity/agent-routes.js');
  const { deleteCodexSession, findCodexSession, stopCodex } = await import('../server/dist/codex/provider.js');
  let id;
  try {
    await app.register(cookie);
    registerCodexRoutes(app);
    await registerAgentRoutes(app);
    const db = getDb();
    for (const name of ['owner','other']) db.prepare('INSERT INTO users (id,username,password_hash,role,created_at,updated_at) VALUES (?,?,?,\'admin\',0,0)').run(name,name,'unused');
    for (const [sid, uid] of [['owner-browser-session','owner'],['owner-second-session','owner'],['other-browser-session','other']]) {
      db.prepare('INSERT INTO sessions (id,user_id,token_hash,expires_at,created_at) VALUES (?,?,?,?,0)').run(sid,uid,hashToken(sid),Date.now()+60000);
    }
    db.prepare('INSERT INTO projects (id,name,root_path,created_at) VALUES (?,?,?,0)').run('p','project',projects);
    function inject(method, url, token = 'owner-browser-session', payload) { return app.inject({ method, url, headers: { cookie: 'agy_session='+token }, payload }); }
    assert.equal((await inject('GET','/api/codex/account','other-browser-session')).statusCode,403);
    const disconnected = await inject('POST', '/api/projects/p/sessions', undefined, { mode: 'codex' });
    assert.equal(disconnected.statusCode, 409, disconnected.body);
    const login = await inject('POST','/api/codex/login');
    assert.equal(login.statusCode,200,login.body);
    assert.equal(login.headers['cache-control'],'no-store');
    assert.equal(login.json().device.code,'FIXTURE');
    assert.equal((await inject('GET','/api/codex/account','owner-second-session')).json().device,null);
    fs.writeFileSync(path.join(dir,'codex-profile','authorized'),'approved');
    let connected;
    for (let i=0;i<30 && !connected;i++) {
      await new Promise(resolve=>setTimeout(resolve,20));
      connected=(await inject('GET','/api/codex/account')).json().connected;
    }
    assert.equal(connected,true);
    const catalog = (await inject('GET','/api/codex/models')).json();
    assert.equal(catalog.connected, true);
    assert.deepEqual(catalog.models.map(m => m.id), ['fast-code', 'review-code']);
    assert.equal(catalog.models[0].efforts.length, 2);
    const create = await inject('POST','/api/projects/p/sessions',undefined,{mode:'codex'});
    assert.equal(create.statusCode,200,create.body);
    id = create.json().session.id;
    assert.equal(findCodexSession(id,'other'),null);
    const session = findCodexSession(id,'owner');
    assert.ok(session);
    const events=[];
    session.on('event',event=>{events.push(event);if(event.type==='turn_complete')session.emit('fixtureTurnComplete');});
    await session.prepare();
    assert.deepEqual(events.at(-1).payload.options.map(model=>model.id),['fast-code','review-code']);
    await session.setModel('hidden');
    assert.equal(events.at(-1).type,'model_error');
    for (const model of ['fast-code','review-code']) {
      await session.setModel(model);
      if (model === 'fast-code') {
        assert.equal(events.at(-1).payload.reasoning.currentId, 'medium');
        assert.deepEqual(events.at(-1).payload.reasoning.options.map(level => level.id), ['medium', 'xhigh']);
        await session.setReasoning('low');
        assert.equal(events.at(-1).type, 'model_error');
        await session.setReasoning('xhigh');
        assert.equal(events.at(-1).payload.reasoning.currentId, 'xhigh');
      } else assert.equal(events.at(-1).payload.reasoning, undefined);
      if (model === 'review-code') session.setExecutionMode('turbo');
      const done=once(session,'fixtureTurnComplete',{signal:AbortSignal.timeout(2000)});
      await session.sendPrompt('Review', model === 'fast-code' ? [{ name: 'shot.png', mimeType: 'image/png', kind: 'image', data: 'AAAA', size: 4 }] : []);
      await done;
      assert.equal(events.filter(e=>e.type==='message_chunk').at(-1).payload.text,'Using '+model+(model === 'fast-code' ? ':readOnly+img' : ':workspaceWrite'));
    }
    assert.deepEqual((await inject('GET',`/api/sessions/${id}/messages`)).json().messages.map(m=>m.content.text),['Review','Using fast-code:readOnly+img','Review','Using review-code:workspaceWrite']);
    const quota = (await inject('GET','/api/codex/quota')).json();
    assert.equal(quota.connected, true);
    assert.equal(quota.quota.planType, 'plus');
    assert.equal(quota.quota.buckets[0].windows[0].remainingPercent, 85);
    assert.equal(quota.quota.buckets[0].windows[1].remainingPercent, 60);
    assert.equal((await inject('DELETE','/api/codex/account')).statusCode,200);
    await session.prepare();
    assert.equal(events.at(-1).type,'model_error');
  } finally {
    if (id) deleteCodexSession(id);
    stopCodex();
    closeDb();
    await app.close();
    spawnMock.mock.restore();
    syncBuiltinESMExports();
    await fs.promises.rm(dir,{recursive:true,force:true,maxRetries:10,retryDelay:100});
  }
});
