import crypto from 'node:crypto';
import { recoverApiTurn } from '../api-turn-recovery.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { AsyncLocalStorage } from 'node:async_hooks';

// Function extraction only; never start the server or load user data.
const source = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
const fn = name => source.match(new RegExp(`^(?:async )?function ${name}\\([^]*?^}`, 'm'))[0];
const plain = v => JSON.parse(JSON.stringify(v));
const id = '1234567890abcdef1234567890abcdef';
function fixture({ responses = false, tool, reply } = {}) {
  const requests = [], reads = [], calls = [];
  const controller = new AbortController();
  const runContext = new AsyncLocalStorage();
  const ctx = vm.createContext({ URL, Date, Set, runContext, crypto, structuredClone, recoverApiTurn, state: {}, saveState() {},
    snapshotGroupFiles: () => { throw Error('must not read user files'); },
    getNotionToken: () => 'mock-notion', NOTION_WRITE_AGENT_IDS: ['chatgpt-api'],
    NOTION_TOOLS: [], NOTION_WRITE_TOOLS: [], NOTION_PAGE_CHAR_LIMIT: 10000,
    effectiveEffort: () => 'high', estimateTokens: text => text.length,
    previousUsage: () => ({}), publicMessageText: (g,m) => m.content,
    normalizeApiUsage: () => ({ measurement: 'unknown' }), markActivity() {},
    delay: async () => {},
    notionFetchForEdit: async pageId => { reads.push(pageId); return { title: 'Mock', text: 'read-only mock page' }; },
    requestText: async (url, options) => { requests.push({url,body:JSON.parse(options.body)});return reply(requests.length, responses); },
    runNotionTool: async (...args) => { calls.push(args[0]); return tool ? tool(calls.length, controller) : {text:'已追加一次',summary:'mock append'}; },
  });
  vm.runInContext(fn('normalizeNotionId')+'\n'+fn('extractNotionIdsFromText')+'\n'+fn('invokeCustomApi'),ctx);
  const agentState = { apiHistory: [] };
  const agent = { id:'chatgpt-api',handle:'Mock',apiKey:'mock-key',baseUrl:responses?'https://api.openai.com/v1':'https://example.invalid/v1' };
  const run = promptText => runContext.run(controller.signal,()=>ctx.invokeCustomApi({group:{id:'g'},agent,agentState,model:responses?'gpt-6-astra':'mock',promptText}));
  return {ctx,agentState,requests,reads,calls,run};
}
function toolResponse(responses, ids=['c1']) {
  const calls = ids.map(id=>({id,type:'function',function:{name:'notion_append',arguments:'{}'}}));
  return {ok:true,status:200,text:JSON.stringify(responses?{output:calls.map(c=>({type:'function_call',call_id:c.id,name:c.function.name,arguments:'{}'}))}:{choices:[{message:{content:'',tool_calls:calls}}]})};
}
const failed = () => ({ok:false,status:400,text:'mock subsequent request failed'});
const finalReply = responses => ({ok:true,status:200,text:JSON.stringify(responses?{output:[{type:'message',content:[{type:'output_text',text:'finished'}]}]}:{choices:[{message:{content:'finished'}}]})});

for (const responses of [false,true]) test(`${responses?'Responses':'Chat'}: later API failure preserves executed tools for next request`, async()=>{
  const f=fixture({responses,reply:n=>n===1?toolResponse(responses):n===2?failed():finalReply(responses)});
  await assert.rejects(f.run('write once'),/mock subsequent request failed/);
  assert.equal(f.calls.length,1);
  assert.equal(f.agentState.apiHistory.filter(m=>m.role==='tool').length,1);
  assert.match(f.agentState.apiHistory.find(m=>m.role==='tool').content,/已追加一次/);
  await f.run('continue');
  assert.equal(f.calls.length,1);
  const input=responses?f.requests[2].body.input:f.requests[2].body.messages;
  assert.ok(input.some(m=>responses?m.type==='function_call_output'&&m.call_id==='c1':m.role==='tool'&&m.tool_call_id==='c1'));
});

test('cancellation between tools keeps completed result and marks remaining calls unexecuted',async()=>{
  const f=fixture({reply:()=>toolResponse(false,['c1','c2']),tool:(n,controller)=>{controller.abort();return {text:'first write complete',summary:'first'};}});
  await assert.rejects(f.run('two writes'));
  assert.equal(f.calls.length,1);
  const results=f.agentState.apiHistory.filter(m=>m.role==='tool');
  assert.equal(results.length,2);
  assert.equal(results[0].content,'first write complete');
  assert.match(results[1].content,/尚未执行/);
});

test('throwing active tool is uncertain, remaining tools unexecuted, all calls paired',async()=>{
  const f=fixture({reply:()=>toolResponse(false,['c1','c2']),tool:()=>{throw Error('connection lost');}});
  await assert.rejects(f.run('write'),/connection lost/);
  const results=f.agentState.apiHistory.filter(m=>m.role==='tool');
  assert.equal(results.length,2); assert.match(results[0].content,/未能确认/);assert.match(results[1].content,/尚未执行/);
});

test('Notion app links prefetch, deduplicate and reject lookalike domains',async()=>{
  const f=fixture({reply:()=>finalReply(false)});
  const text=`https://app.notion.com/${id} https://www.notion.so/${id} https://evilnotion.so/${id} https://app.notion.com.evil.test/${id}`;
  assert.deepEqual(plain(f.ctx.extractNotionIdsFromText(text)),[id]);
  assert.deepEqual(plain(f.ctx.extractNotionIdsFromText(`https://evilnotion.so/${id} https://app.notion.com.evil.test/${id}`)),[]);
  await f.run(text); await f.run(text);
  assert.deepEqual(f.reads,[id]);
  assert.match(f.requests[0].body.messages.at(-1).content,/read-only mock page/);
});

test('prefetch marker remains consistent with history after later tool/API failure',async()=>{
  const f=fixture({reply:n=>n===1?toolResponse(false):failed()});
  await assert.rejects(f.run(`https://app.notion.com/${id}`));
  assert.deepEqual(plain(f.agentState.notionPrefetched),[id]);
  assert.match(f.agentState.apiHistory[0].content,/read-only mock page/);
});

test('模型把工具调用写成文字时提醒一次重答', async()=>{
  const textCall={ok:true,status:200,text:JSON.stringify({choices:[{message:{content:'<invoke name="notion_fetch">\n<parameter name="id">abc</parameter>'}}]})};
  const f=fixture({reply:n=>n===1?textCall:finalReply(false)});
  const out=await f.run('读一下');
  assert.equal(out.reply,'finished');
  assert.equal(f.requests.length,2);
  assert.match(f.requests[1].body.messages[0].content,/写成了文字/);
});

test('提醒后还写成文字就不把标签当回答', async()=>{
  const textCall={ok:true,status:200,text:JSON.stringify({choices:[{message:{content:'<invoke name="notion_search">'}}]})};
  const f=fixture({reply:()=>textCall});
  const out=await f.run('读一下');
  assert.equal(f.requests.length,2);
  assert.match(out.reply,/写成了文字/);
  assert.doesNotMatch(out.reply,/<invoke/);
});
