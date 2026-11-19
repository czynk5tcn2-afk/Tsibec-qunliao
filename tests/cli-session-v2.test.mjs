import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { claudeResult } from '../reply-runtime.mjs';
const source=fs.readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
const fn=n=>source.match(new RegExp(`^(?:async )?function ${n}\\([^]*?^}`,'m'))[0];
function fixture(type,stdout,reject=false) {
  const c=vm.createContext({path,os,crypto,Date,claudeResult,refreshCliPaths:async()=>{},cliSelections:{},ensureGroupFilesDir:()=>'/mock',previousUsage:()=>({}),readCodexTurns:()=>[],CLI_PATHS:{codex:'/mock',claude:'/mock',agy:'/mock'},fs:{existsSync:()=>type==='cli-gemini',rmSync(){}},createPublicProgress:()=>({}),CLAUDE_NOTION_READ_TOOLS:[],beginConnectorDiagnostics:()=>({args:[],finish:()=>null}),
    runSpawn:async()=>{if(reject)throw Object.assign(new Error('cancelled'),{stdout});return {code:1,stdout,stderr:'mock failure'};}});
  vm.runInContext(['recoverCliSession',type==='cli-codex'?'invokeCodexCli':type==='cli-claude'?'invokeClaudeCli':'invokeGeminiCli'].map(fn).join('\n'),c);
  const invoke=type==='cli-codex'?c.invokeCodexCli:type==='cli-claude'?c.invokeClaudeCli:c.invokeGeminiCli;
  return ()=>invoke({group:{id:'g'},agent:{cleanPrompt:false},agentState:{sessionId:null},model:'mock',skillDirs:[],promptText:'mock'});
}
for(const [type,event] of [
 ['cli-codex',{type:'thread.started',thread_id:'real-codex'}],
 ['cli-claude',{type:'system',subtype:'init',session_id:'real-claude'}],
 ['cli-gemini',{step_update:{conversation_id:'real-agy'}}],
]) for(const rejected of [false,true]) test(`${type} preserves emitted session on ${rejected?'spawn cancellation':'failed first turn'}`,async()=>{
  await assert.rejects(fixture(type,JSON.stringify(event)+'\n',rejected)(),e=>{assert.match(e.sessionId,/^real-/);return true;});
});
test('no emitted session does not fabricate a resumable session',async()=>{
  await assert.rejects(fixture('cli-codex','not json\n')(),e=>{assert.equal(e.sessionId,null);return true;});
});
test('performAgentTurn saves incomplete CLI state without advancing cursor',async()=>{
 const group={id:'g',nextSeq:2,messages:[],agentStates:{a:{sessionId:null,lastReadSeq:1}}};let saved;
 const error=Object.assign(new Error('failure'),{stdout:JSON.stringify({type:'thread.started',thread_id:'real-resume'})});
 const c=vm.createContext({crypto,Date,path,fs,ensureGroupFilesDir:()=>os.tmpdir(),TEST_MODE:false,state:{groups:[group]},storageFailure:null,attachNotionReceipts(){},earlierPublicProgress:()=>[],groupAgents:()=>[{id:"a",type:"cli-codex",handle:"A",name:"A"}],runContext:{getStore:()=>undefined},
  buildIncrementalPrompt:()=>({fullPrompt:'mock',promptConfig:'config',includedAttachmentSeqs:[]}), selectModel:()=> 'mock-model',effectiveEffort:()=> 'high',skillDirsFor:()=>[],invokeCodexCli:async()=>{throw error;},previousUsage:()=>({}),recoverCliUsage:()=>({}),calculateCostUsd:()=>null,recordUsageCall(){},saveState:s=>saved=JSON.parse(JSON.stringify(s)),
 });
 vm.runInContext(['recoverCliSession','performAgentTurn'].map(fn).join('\n'),c);
 await c.performAgentTurn(group,{id:'a',type:'cli-codex',handle:'A',name:'A'},{upToSeq:4});
 const state=saved.groups[0].agentStates.a;
 assert.equal(state.sessionId,'real-resume');assert.equal(state.lastReadSeq,1);
 assert.equal(state.incompleteTurn.status,'failed');assert.equal(state.incompleteTurn.upToSeq,4);
 assert.equal(state.lastModel,'mock-model');assert.equal(state.promptConfig,'config');
});
