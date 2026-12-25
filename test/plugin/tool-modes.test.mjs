import {test} from "node:test";
import assert from "node:assert/strict";
import {Config, normalizePluginConfig} from "../../src/plugin/config.mjs";
import {setupController} from "./onboarding-fixture.mjs";

test("旧配置保留完整工具，三档经宿主配置解包，错误值拒绝启动",async t=>{
  assert.equal(normalizePluginConfig({}).toolMode,"full");
  for(const toolMode of ["full","standard","lite"])
    assert.equal(normalizePluginConfig(Config({toolMode})).toolMode,toolMode);
  for(const toolMode of [null,"mini",{},false]){
    assert.throws(()=>normalizePluginConfig({toolMode}));
    await assert.rejects(setupController(t,{topics:0,toolMode}));
  }
});

for (const [toolMode,count] of [["full",19],["standard",12],["lite",10]]) {
  test(toolMode+" 模型可见范围、顺序、权限与面板回归",async t=>{
    const {controller,registered,trusted}=await setupController(t,{topics:0,toolMode});
    const api=controller.management;
    const names=registered.tools.map(x=>x.name);
    const hidden=["core_write","topic_append","group_manage","spark_graph","spark_link","spark_unlink","spark_feedback"];
    if(toolMode==="lite") hidden.push("soul_update","spark_forget");
    const full=["soul_read","soul_update","memory_read","memory_search","memory_append","memory_rewrite",
      "core_write","topic_append","topic_create","memory_list_topics","group_manage","spark_save","spark_read",
      "spark_update","spark_forget","spark_feedback","spark_graph","spark_link","spark_unlink"];
    assert.deepEqual(names,full.filter(n=>toolMode==="full"||!hidden.includes(n)));
    const status=await api.getStatus(trusted,{});
    const summary=status.diagnostics.toolSurface;
    assert.equal(summary.mode,toolMode);
    const wire=registered.tools.map(({name,description,inputSchema})=>({name,description,inputSchema}));
    const json=JSON.stringify(wire);
    assert.equal(summary.profiles[toolMode].json,json.length);
    assert.deepEqual(summary.profiles[toolMode], {
      full: { count: 19, top: 9725, params: 4387, total: 14112, json: 19088 },
      standard: { count: 12, top: 3666, params: 2563, total: 6229, json: 9086 },
      lite: { count: 10, top: 2884, params: 2288, total: 5172, json: 7486 },
    }[toolMode]);
    assert.equal(names.length,count);
    assert.ok(wire.every(tool=>tool.description && tool.inputSchema));
    if(toolMode!=="full") for(const n of hidden) assert.ok(!json.includes(n),n);
    assert.ok(!json.includes("core/core.md"));
    assert.match(json,/3-5 DISTINCT/);
    for(const key of ["memory_append","spark_save"])assert.match(wire.find(t=>t.name===key).description,/proactively/i);
    const run=(name,args)=>api.executeTool({...trusted,principal:{kind:"owner"}},{name,args});
    const view=await api.getMemoryView(trusted,{});
    await run("core_write",{content:"保留面板写入",expectedRevision:view.l1.revision});
    assert.equal((await api.getMemoryView(trusted,{})).l1.body.trim(),"保留面板写入");
    await run("group_manage",{action:"list"});
    const read=registered.tools.find(t=>t.name==="memory_read");
    await assert.rejects(read.execute({scopeId:"other",name:"group_manage"},{agent:{session:{id:"s-panel"}}}),{code:"INVALID_INPUT"});
    if(toolMode!=="full") await assert.rejects(api.executeTool({...trusted,source:"tool-exec"},{name:"group_manage",args:{action:"list"}}));
    t.diagnostic(JSON.stringify(summary.profiles[toolMode]));
  });
}

test("轻量模式保留面板连线、反馈和归档，只允许已授权的当前卡",async t=>{
  const {controller,trusted,registered}=await setupController(t,{topics:0,toolMode:"lite",l2:{enabled:true}});
  const api=controller.management, owner={...trusted,principal:{kind:"owner"}};
  const status=()=>api.getStatus(owner,{});
  const ref=async name=>(await status()).diagnostics.cards.find(x=>x.name===name).ref;
  const cardRef=await ref("amber");
  const tool=(name,args,extra={})=>api.executeTool(owner,{name,args,...extra});
  const save=title=>tool("spark_save",{title,content:title,triggers:[title],vitality:"evergreen"});
  const a=await save("试用闪回"),b=await save("测试节点");
  const edge=await tool("spark_link",{id:a.id,target:b.id,expectedRevision:a.revision},{cardRef});
  assert.ok((await api.getGraph(owner,{cardRef,relationsFor:a.id})).relations.some(e=>e.target===b.id));
  await tool("spark_unlink",{id:a.id,target:b.id,expectedRevision:edge.revision},{cardRef});
  const input={id:"input",role:"user",source:{kind:"user"},content:[{type:"text",text:"试用闪回"}]};
  const out=await registered.preStep({agent:{session:trusted.session},messages:[input]},async()=>({kind:"enter",messages:[]}));
  const preview=(await status()).diagnostics.contextPreview;
  assert.equal(preview.flash.count,1);
  assert.equal(preview.flash.chars,out.messages[0].content[0].text.length);
  assert.equal((await api.getStatus({...owner,session:{id:"another"}},{})).diagnostics.contextPreview.flash,null);
  await tool("spark_feedback",{id:a.id,used:true},{cardRef});
  await tool("soul_update",{content:"测试人设",expectedRevision:null},{createCard:"other"});
  const args={id:b.id,mode:"archive",expectedRevision:b.revision};
  await assert.rejects(tool("spark_forget",args,{cardRef:await ref("other")}),{code:"UNAUTHORIZED"});
  await assert.rejects(api.executeTool(trusted,{name:"spark_forget",args}),{code:"UNAUTHORIZED"});
  await tool("spark_forget",args,{cardRef});
  assert.ok((await api.getMemoryView(owner,{archivedSparks:true})).archivedSparks.some(c=>c.id===b.id));
});

test("标准模式按组再读成员，工具定义和闪回不计入核心水位",async t=>{
  const {controller,trusted,registered}=await setupController(t,{topics:0,toolMode:"standard"});
  const owner={...trusted,principal:{kind:"owner"}};
  const api=controller.management;
  const call=(name,args)=>registered.tools.find(t=>t.name===name).execute(args,{agent:{session:trusted.session}});
  await api.executeTool(owner,{name:"group_manage",args:{action:"create",key:"demo",title:"演示",summary:"",order:20}});
  await call("topic_create",{topic:"handoff",title:"交接",summary:"交接要求",group:["demo"]});
  await call("memory_append",{topic:"handoff",section:"检查",content:"核对版本"});
  await call("memory_read",{});
  await call("memory_append",{section:"约定",content:"使用中文"});
  const members=await call("memory_read",{topic:"demo"});
  assert.equal(members.kind,"group");
  assert.match(JSON.stringify(members),/handoff/);
  assert.match((await call("memory_read",{topic:"handoff"})).content,/核对版本/);
  const status=await api.getStatus(owner,{});
  const {coreChars,indexChars}=status.diagnostics.contextPreview;
  assert.ok(coreChars>0 && indexChars>0);
  assert.equal(coreChars+indexChars,status.occupancy.l1Chars);
  assert.equal(status.occupancy.l1Chars,(await call("memory_read",{})).content.length);
});
