import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { recoverApiTurn } from '../api-turn-recovery.mjs';
import { modelIds } from '../frontend-next/src/model-catalog.mjs';
const source=fs.readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
const fn=n=>source.match(new RegExp(`^(?:async )?function ${n}\\([^]*?^}`,'m'))[0];
const copy=x=>JSON.parse(JSON.stringify(x));
test('crash snapshot during tool return recovers matching receipt into private model context without rerunning tool',async()=>{
 const agentState={apiHistory:[],lastReadSeq:4},group={id:'g',messages:[],agentStates:{a:agentState}},state={groups:[group]};let receiptSnapshot,notify;const reached=new Promise(r=>notify=r);let count=0;
 const c=vm.createContext({crypto,structuredClone,recoverApiTurn,modelIds,state,saveState(){},runContext:{getStore:()=>undefined},getNotionToken:()=>true,NOTION_WRITE_AGENT_IDS:['a'],NOTION_TOOLS:[],NOTION_WRITE_TOOLS:[],NOTION_PAGE_CHAR_LIMIT:10000,effectiveEffort:()=>null,estimateTokens:x=>x.length,extractNotionIdsFromText:()=>[],normalizeApiUsage:()=>({measurement:'unknown'}),previousUsage:()=>({}),publicMessageText:(_g,m)=>m.content,requestText:async()=>{
  if(++count===1)return {ok:true,status:200,text:JSON.stringify({choices:[{message:{tool_calls:[{id:'c1',type:'function',function:{name:'notion_append',arguments:'{}'}},{id:'c2',type:'function',function:{name:'notion_fetch',arguments:'{}'}}]}}]})};notify();return new Promise(()=>{});
 },runNotionTool:async(name,args,ctx)=>{
   if(name==='notion_append') {group.messages.push({role:'system',ignored:true,meta:{notionWrites:[{id:'w',agentId:ctx.agent.id,apiTurnId:ctx.apiTurnId,toolCallId:ctx.toolCallId,pageId:'target',url:'https://notion.so/target',label:'追加',title:'章节',uncertain:false}]}});receiptSnapshot=copy(state)}
   return {text:'已完成工具',summary:'done'};
 }});
 vm.runInContext(fn('invokeCustomApi'),c);
 c.invokeCustomApi({group,agent:{id:'a',handle:'A',apiKey:'mock',baseUrl:'https://example.invalid'},agentState,promptText:'追加一次'}).catch(()=>{});await reached;
 const restored=receiptSnapshot.groups[0],member=restored.agentStates.a;assert.equal(member.apiHistory.length,0);assert.equal(member.pendingApiTurn.activeToolCallId,'c1');
 assert.equal(recoverApiTurn(member,restored,'a'),true);assert.equal(member.lastReadSeq,4);
 assert.match(member.apiHistory.find(m=>m.tool_call_id==='c1').content,/已完成操作.*target/);assert.match(member.apiHistory.find(m=>m.tool_call_id==='c2').content,/尚未执行/);assert.match(member.apiHistory.at(-1).content,/不要重复/);
 assert.equal(recoverApiTurn(member,restored,'a'),false);assert.equal(count,2);
});
test('recovery distinguishes uncertain from confirmed and ignores other members or turns',()=>{
 const member={apiHistory:[],pendingApiTurn:{id:'turn',agentId:'a',activeToolCallId:'c',messages:[{role:'assistant',tool_calls:[{id:'c'}]}],prefetchedIds:['p'],sessionId:'api_same'}};
 const group={messages:[{meta:{notionWrites:[{agentId:'b',apiTurnId:'turn',toolCallId:'c',uncertain:false},{agentId:'a',apiTurnId:'old',toolCallId:'c',uncertain:false},{agentId:'a',apiTurnId:'turn',toolCallId:'c',uncertain:true,pageId:'p'}]}}]};
 assert.equal(recoverApiTurn(member,group,'b'),false);recoverApiTurn(member,group,'a');assert.match(member.apiHistory[1].content,/未确认/);assert.doesNotMatch(member.apiHistory[1].content,/已完成/);assert.equal(member.sessionId,'api_same');assert.deepEqual(member.notionPrefetched,['p']);
});
test('startup loadState recovers persisted pendingApiTurn across groups', () => {
 const match = source.match(/for \(const g of s\.groups \|\| \[\]\) \{\n(?:\s*\/\/.*\n)?\s*delete g\.pendingPublicProgress;\n\s*for \(const \[agentId, st\] of Object\.entries\(g\.agentStates \|\| \{\}\)\) \{\n\s*if \(st && typeof st === 'object'\) recoverApiTurn\(st, g, agentId\);\n\s*\}\n\s*\}/);
 assert.ok(match, 'loadState must clear leftover public progress and recover pendingApiTurn at startup');
 const g = { id: 'g', messages: [], agentStates: { a: { apiHistory: [], lastReadSeq: 2, pendingApiTurn: { id: 't1', agentId: 'a', activeToolCallId: 'c1', messages: [{ role: 'assistant', tool_calls: [{ id: 'c1' }] }], prefetchedIds: [], sessionId: 'api_1' } } } };
 assert.equal(recoverApiTurn(g.agentStates.a, g, 'a'), true);
 assert.equal(g.agentStates.a.pendingApiTurn, undefined);
 assert.ok(g.agentStates.a.apiHistory.length > 0);
});
