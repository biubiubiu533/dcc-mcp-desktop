import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveApprovalDescription, createApprovalToolContext, isPersistentGrantOption } from '../src/lib/approvalDescription.ts';
import { applyApprovalEvents } from '../src/windows/main/cuemesh/approvalEvents.ts';
import { loadContinuousExecution } from '../src/lib/continuousExecutionPrefs.ts';
const options = [{ id: 'accept', label: 'Allow once', kind: 'allow_once' }, { id: 'acceptForSession', label: 'Allow for session', kind: 'allow_always' }, { id: 'decline', label: 'Decline', kind: 'reject_once' }];
const command = 'Get-ChildItem -Path . | Where-Object Name -like *.txt | Select-Object Name';
const scope = { callId: 'item-a', runId: 'run-a', sessionId: 'session-a' };
const commandStarted = {
  seq: 1, session_id: 'session-a', event_type: 'prompt.tool.started',
  data: { run_id: 'run-a', tool_id: 'item-a', tool_name: command, title: command,
    kind: 'commandExecution', tool_transport: 'native',
    command_receipt: { schema: 'cuemesh.command_receipt.v1', command_id: 'item-a', run_id: 'run-a', attempt: 1, runtime: 'codex-app-server', state: 'running', execution_node: {kind:'local'} } },
};
const resolve = (extra) => resolveApprovalDescription({title:'Approve command execution',detail:'cwd: /fixture',...scope,...extra},options);
test('native shell labels/cwd are not trusted action identity', () => {
  for (const title of ['Approve command execution', 'Run command: '+command]) {
    const result = resolve({title,detail:'cwd: /fixture'});
    assert.equal(result.title,'Unidentified runtime action');
    assert.equal(result.identified,false);
    assert.equal(result.persistentGrantRecommended,false);
    assert.match(result.detail,/Reject.*stop the run/);
    assert.doesNotMatch(result.detail,/fixture|Get-ChildItem/);
  }
});
test('exact session/run/item typed native receipt identifies display only', () => {
  const result=resolve({events:[commandStarted]});
  assert.equal(result.identified,true);
  assert.match(result.title,/Run command: Get-ChildItem/);
  assert.equal(result.persistentGrantRecommended,false);
  for(const patch of [
    {sessionId:'session-other'}, {runId:'run-other'}, {callId:'item-other'},
    {events:[{...commandStarted,data:{...commandStarted.data,session_id:'session-other'}}]},
    {events:[{...commandStarted,data:{...commandStarted.data,command_receipt:undefined}}]},
    {events:[{...commandStarted,data:{...commandStarted.data,command_receipt:{...commandStarted.data.command_receipt,state:'exited'}}}]},
    {events:[{...commandStarted,data:{...commandStarted.data,command_receipt:{...commandStarted.data.command_receipt,runtime:'generic-acp'}}}]},
    {events:[{...commandStarted,data:{...commandStarted.data,tool_transport:'mcp'}}]},
    {events:[{...commandStarted,data:{...commandStarted.data,tool_name:'commandExecution'}}]},
  ]) assert.equal(resolve({events:[commandStarted],...patch}).identified,false,JSON.stringify(patch));
});
test('actual approval event reducer does not turn a command label into a grant and retains rejection', () => {
  const now=Date.parse('2026-12-01T00:00:00Z');
  const request={seq:2,event_type:'prompt.approval.requested',data:{
    run_id:'run-a',session_id:'session-a',approval_id:'approval-a',
    title:'Approve command execution',detail:'cwd: /fixture',expires_at:'2026-12-01T00:00:30Z',options,
  }};
  const result=applyApprovalEvents(undefined,[request],'run-a',now,undefined,undefined,'session-a');
  assert.equal(result.title,'Unidentified runtime action');
  assert.match(result.detail,/Reject.*stop the run/);
  assert.equal(result.options.filter(x=>!isPersistentGrantOption(x)).some(x=>x.id==='decline'),true);
  assert.equal(applyApprovalEvents(result,[{...request,event_type:'prompt.approval.resolved'}],'run-a',now,undefined,undefined,'session-a'),undefined);
});
test('existing gateway fixture still correlates and rejects cross-session projection',()=>{
  const ctx=createApprovalToolContext();
  const now=Date.parse('2026-12-01T00:00:00Z');
  const started={seq:2,event_type:'prompt.tool.started',data:{run_id:'run-a',session_id:'session-a',tool_call_id:'read',tool_name:'mcp__dcc-mcp-gateway__call',arguments:{tool_slug:'maya.scene-01.maya_scene__list_objects',arguments:{object_type:'mesh'}}}};
  const gate={seq:3,event_type:'prompt.approval.requested',data:{run_id:'run-a',session_id:'session-a',approval_id:'approval-a',title:'Approve MCP action (dcc-mcp-gateway)',detail:'Allow call?',call_id:'read',expires_at:'2026-12-01T00:00:30Z',options}};
  const result=applyApprovalEvents(undefined,[started,gate],'run-a',now,ctx,undefined,'session-a');
  assert.equal(result.title,'maya.scene-01.maya_scene__list_objects');
  assert.match(result.detail,/object_type=mesh/);
  assert.equal(applyApprovalEvents(undefined,[{...gate,data:{...gate.data,session_id:'foreign'}}],'run-a',now,ctx,undefined,'session-a'),undefined);
});
test('continuous preference canonical value has priority without mutating storage',()=>{
  for(const [current,legacy,expected] of [[null,null,false],[null,'1',true],[null,'0',false],['0','1',false],['1','0',true],['bogus','1',false]]) {
    const reads=[];
    assert.equal(loadContinuousExecution({getItem(key){reads.push(key);return key==='dcc.execution.continuous'?current:legacy;}}),expected);
    assert.equal(reads.length,current===null?2:1);
  }
  assert.equal(loadContinuousExecution({getItem(){throw Error('storage denied');}}),false);
});
