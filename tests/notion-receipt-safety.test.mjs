import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { createKeyedQueue } from '../next-core.mjs';
const source = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
const fn = name => source.match(new RegExp(`^(?:async )?function ${name}\\([^]*?^}`, 'm'))[0];
const plain = x => JSON.parse(JSON.stringify(x));
function fixture({ failCompleted = false, create = false } = {}) {
  const group = { id: 'g', messages: [], nextSeq: 1 }, snapshots = [], files = new Map();
  let remote = 'before', patches = 0;
  const c = vm.createContext({ path, crypto, state: { groups: [group] }, storageFailure: null,
    withNotionPageLease: createKeyedQueue(),
    notionUndoDir: () => '/mock', saveState: s => snapshots.push(plain(s)),
    atomicWrite: (file, content) => { if (failCompleted && JSON.parse(content).status === 'completed') throw Error('ENOSPC'); files.set(file, content); },
    normalizeNotionId: x => x, notionTitleOf: () => 'title', notionPageUrl: (_p,id) => 'https://notion.so/'+id,
    notionRequest: async method => method === 'POST' ? { id: 'created', url: 'https://notion.so/created' } : {},
    notionGetMarkdown: async () => ({ markdown: remote, complete: true }), requireCompleteMarkdown() {},
    notionPatchMarkdown: async () => { patches++; remote += ' added'; return { markdown: remote }; },
    notionWriteSettings: () => ({ confirm: false }), NOTION_WRITE_VERSION: 'mock', runContext: { run: (_x,f) => f() },
  });
  vm.runInContext(['saveNotionReceipt','attachNotionReceipts','performNotionWriteTool'].map(fn).join('\n'),c);
  return {c,group,snapshots,files,get patches(){return patches},async write(){const writes=[];try {await c.performNotionWriteTool(create?'notion_create_page':'notion_append',{page_id:'page',parent_id:'parent',title:'new',markdown:'added'},{group,agent:{},writes});}catch(error){return {writes,error}}return {writes}}};
}
test('write intent and completed receipt are persisted before final AI reply, then atomically attached', async () => {
 const f=fixture();const {writes}=await f.write();assert.equal(f.patches,1);
 const pending=f.snapshots[0].groups[0].messages[0].meta.notionWrites[0];assert.equal(pending.uncertain,true);assert.equal(pending.pageId,'page');
 const done=f.snapshots.at(-1).groups[0].messages[0].meta.notionWrites[0];assert.equal(done.undoable,true);assert.equal(done.uncertain,false);
 assert.equal(JSON.parse([...f.files.values()][0]).groupId,'g');
 f.group.messages.push({id:'reply',meta:{notionWrites:writes}});f.c.attachNotionReceipts(f.group,writes);assert.equal(f.group.messages.length,1);assert.equal(f.group.messages[0].id,'reply');
});
test('backup failure after remote write cannot erase its visible receipt or invite retry',async()=>{
 const f=fixture({failCompleted:true});const {writes,error}=await f.write();assert.equal(f.patches,1);assert.match(error.message,/回执备份失败/);assert.equal(writes.length,1);
 const saved=f.snapshots.at(-1).groups[0].messages[0].meta.notionWrites[0];assert.equal(saved.uncertain,true);assert.equal(saved.undoable,false);assert.match(saved.undoNote,/不要重复/);
});
test('created page id is durable immediately, before verification fetch',async()=>{
 const f=fixture({create:true});await f.write();const found=f.snapshots.find(s=>s.groups[0].messages[0]?.meta.notionWrites[0].pageId==='created');assert.ok(found);assert.equal(found.groups[0].messages[0].meta.notionWrites[0].undoable,true);
});
test('active document lease rejects delete and is visible in public runtime state',async()=>{
 const lease=createKeyedQueue();let release;const work=lease('g',()=>new Promise(r=>release=r));await Promise.resolve();
 const group={id:'g',messages:[]};let sent;
 const c=vm.createContext({withDocumentLease:lease,liveRuns:new Map(),state:{groups:[group]},readJsonBody:async()=>({groupId:'g'}),req:{method:'POST'},res:{},pathname:'/api/groups/delete',sendJson:(_r,status,body)=>sent={status,body},publicApprovals:()=>[],storageFailure:null});
 const route=source.match(/^    if \(req.method === 'POST' && pathname === '\/api\/groups\/delete'\) \{[^]*?^    }/m)[0];await vm.runInContext(`(async()=>{${route}})()`,c);assert.equal(sent.status,409);assert.equal(c.state.groups.length,1);
 vm.runInContext(fn('publicLive'),c);assert.equal(c.publicLive(group).running,true);assert.equal(c.publicLive(group).documentBusy,true);
 release();await work;assert.equal(c.publicLive(group).running,false);
});
test('undo saves each successful result before attempting the next remote write',async()=>{
 const records=[{id:'a',pageId:'a',title:'A',undoable:true},{id:'b',pageId:'b',title:'B',undoable:true}];const saves=[];let calls=0;
 const c=vm.createContext({path,storageFailure:null,state:{records},notionUndoDir:()=>'/mock',fs:{readFileSync:()=>JSON.stringify({before:'original',after:'changed'})},atomicWrite(){},saveState:s=>saves.push(plain(s)),notionPatchMarkdown:async()=>{calls++;if(calls===2)assert.ok(saves.some(s=>s.records[1].undone===true));},notionGetMarkdown:async()=>({markdown:'original',complete:true})});
 vm.runInContext(fn('undoNotionWrites'),c);const r=await c.undoNotionWrites({id:'g'},{meta:{notionWrites:records}},true);assert.equal(r.ok,true);assert.equal(records.every(w=>w.undone),true);assert.equal(calls,2);
});

test('state persistence failure before sending prevents all remote writes',async()=>{
 const f=fixture();f.c.saveState=()=>{throw Error('state ENOSPC')};const {error}=await f.write();assert.match(error.message,/ENOSPC/);assert.equal(f.patches,0);
});
