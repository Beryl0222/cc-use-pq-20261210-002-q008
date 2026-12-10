import assert from "node:assert/strict";
import { test } from "node:test";
import { digest,render } from "../src/wire/notation.js";
import { inspect } from "../src/reports/inspect.js";
import { stationStatus,trace } from "../src/reports/inspect.js";
import { moves as movesReport } from "../src/reports/moves.js";
import { table } from "../src/reports/coverage-table.js";
import { check,move,parse,query,rule,sample,sheet } from "./example.js";

const policy={
  event:"PaperMove",
  requiredDuration:10,
  stations:[
    {id:"A",label:"纸山台",channels:[
      {id:"A1",household:"Red",observer:"Obs1"},
      {id:"A2",household:"Blue",observer:"Obs2"},
      {id:"A3",household:"Green",observer:"Obs3"},
    ]},
    {id:"B",label:"纸桥台",channels:[
      {id:"B1",household:"Red",observer:"Obs1"},
      {id:"B2",household:"Blue",observer:"Obs2"},
      {id:"B3",household:"Green",observer:"Obs3"},
    ]},
  ],
  publishers:[
    {id:"Obs1",role:"observer",team:"Team1",stations:["A","B"]},
    {id:"Obs2",role:"observer",team:"Team2",stations:["A","B"]},
    {id:"Obs3",role:"observer",team:"Team3",stations:["A","B"]},
    {id:"Rev1",role:"reviewer",team:"AuditA",stations:["A"]},
    {id:"Rev2",role:"reviewer",team:"AuditB",stations:["B"]},
    {id:"Rev3",role:"reviewer",team:"AuditC",stations:["A","B"]},
  ],
};

function trial(name:string,station:string,channel:string,start:number,end:number,outcome="pass") {
  return ["TRIAL",name,"1",station,channel,String(start),String(end),outcome,"观察"];
}

const tCarried=trial("Carried","A","A3",0,40);
const tLabelOnly=trial("LabelOnly","A","A3",0,40);
const tNativeB=trial("NativeB","B","B2",10,45);
const docs=()=>[
  parse("obsA3",sheet("Obs3","GroupA3",5,[tCarried,tLabelOnly])),
  parse("obsB2",sheet("Obs2","GroupB2",6,[tNativeB])),
  parse("checksA",sheet("Rev1","ChecksA",7,[check("R1",tCarried),check("R2",tLabelOnly)])),
  parse("checksB",sheet("Rev2","ChecksB",8,[check("R3",tNativeB)])),
];

const order=move("M1","A","B","B3","A3",20,["A/Carried/1"]);
function outConfirm(rev=1,frame=order) {
  return ["CONFIRM","CO","1","A","M1",String(rev),"out",digest(render(frame))];
}
function takeConfirm(rev=1,frame=order) {
  return ["CONFIRM","CT","1","B","M1",String(rev),"take",digest(render(frame))];
}
const scope={start:0,end:50,cutoff:40};

test("a fully confirmed move carries only the listed observation to the new station",()=>{
  const files=[...docs(),
    parse("moveDoc",sheet("Obs3","Move1",10,[order])),
    parse("outDoc",sheet("Rev1","Out1",11,[outConfirm()])),
    parse("takeDoc",sheet("Rev2","Take1",12,[takeConfirm()])),
  ];
  const view=inspect(policy,files,scope);
  const ledger=view.book.moves;
  assert.equal(ledger.orders.length,1);
  assert.equal(ledger.orders[0].status,"confirmed");
  assert.deepEqual([...ledger.index.keys()],["A/Carried"]);
  const stationB=stationStatus(view,"B");
  const names=stationB.pairs.flatMap(pair=>pair.trials);
  assert.ok(names.includes("Carried"));
  assert.equal(names.includes("LabelOnly"),false);
  const stationA=stationStatus(view,"A");
  assert.equal(stationA.pairs.flatMap(pair=>pair.trials).includes("Carried"),false);
});

test("the same observation cannot serve two stations as independent lanes",()=>{
  const files=[...docs(),
    parse("moveDoc",sheet("Obs3","Move1",10,[order])),
    parse("outDoc",sheet("Rev1","Out1",11,[outConfirm()])),
    parse("takeDoc",sheet("Rev2","Take1",12,[takeConfirm()])),
  ];
  const view=inspect(policy,files,scope);
  const atA=stationStatus(view,"A");
  const atB=stationStatus(view,"B");
  const inA=atA.intervals.some(w=>w.start<20&&w.end>20);
  assert.equal(inA,false);
  const carriedAtB=atB.pairs.filter(pair=>pair.trials.includes("Carried"));
  assert.ok(carriedAtB.every(pair=>pair.start>=20));
  const carriedAtA=atA.pairs.filter(pair=>pair.trials.includes("Carried"));
  assert.ok(carriedAtA.every(pair=>pair.end<=20));
});

test("a move without both station confirmations stays pending and moves nothing",()=>{
  const files=[...docs(),
    parse("moveDoc",sheet("Obs3","Move1",10,[order])),
    parse("outDoc",sheet("Rev1","Out1",11,[outConfirm()])),
  ];
  const view=inspect(policy,files,scope);
  assert.equal(view.book.moves.orders[0].status,"awaiting");
  assert.equal(view.book.moves.index.size,0);
  assert.equal(stationStatus(view,"B").pairs.flatMap(p=>p.trials).includes("Carried"),false);
});

test("two confirms from the same party do not complete the handover",()=>{
  const files=[...docs(),
    parse("moveDoc",sheet("Obs3","Move1",10,[order])),
    parse("out1",sheet("Rev3","Out1",11,[
      ["CONFIRM","CO","1","A","M1","1","out",digest(render(order))]])),
    parse("out2",sheet("Rev3","Out2",13,[
      ["CONFIRM","CT2","1","B","M1","1","take",digest(render(order))]])),
  ];
  const view=inspect(policy,files,scope);
  assert.equal(view.book.moves.orders[0].status,"awaiting");
  const statuses=view.book.moves.orders[0].confirms.map(c=>c.status);
  assert.deepEqual(statuses,["usable","same_party"]);
});

test("a confirmation on the wrong station or wrong frame is rejected",()=>{
  const badFrame=["MOVE","M1","1","A","B","B3","A3","20","out","A/Carried/1","篡改"];
  const files=[...docs(),
    parse("moveDoc",sheet("Obs3","Move1",10,[order])),
    parse("wrongStation",sheet("Rev3","WS",11,[
      ["CONFIRM","CW","1","B","M1","1","out",digest(render(order))]])),
    parse("wrongFrame",sheet("Rev2","WF",12,[
      ["CONFIRM","CF","1","B","M1","1","take",digest(render(badFrame))]])),
    parse("takeDoc",sheet("Rev2","Take1",13,[takeConfirm()])),
  ];
  const view=inspect(policy,files,scope);
  const statuses=view.book.moves.orders[0].confirms.map(c=>c.status).sort();
  assert.deepEqual(statuses,["usable","wrong_frame","wrong_station"]);
  assert.equal(view.book.moves.orders[0].status,"awaiting");
});

test("shared household at the new location never yields a double qualifying route",()=>{
  const clash={...policy};
  clash.stations[1].channels[1]={id:"B2",household:"Green",observer:"Obs2"};
  const files=[...docs(),
    parse("moveDoc",sheet("Obs3","Move1",10,[order])),
    parse("outDoc",sheet("Rev1","Out1",11,[outConfirm()])),
    parse("takeDoc",sheet("Rev2","Take1",12,[takeConfirm()])),
  ];
  const view=inspect(clash,files,scope);
  const atB=stationStatus(view,"B");
  assert.equal(atB.pairs.some(pair=>pair.trials.includes("Carried")&&pair.trials.includes("NativeB")),false);
});

test("a duplicate identical transfer submission does not create a second order",()=>{
  const files=[...docs(),
    parse("moveDoc",sheet("Obs3","Move1",10,[order])),
    parse("moveAgain",sheet("Obs3","Move1",10,[order])),
    parse("outDoc",sheet("Rev1","Out1",11,[outConfirm()])),
    parse("takeDoc",sheet("Rev2","Take1",12,[takeConfirm()])),
  ];
  const view=inspect(policy,files,scope);
  assert.equal(view.book.moves.orders.length,1);
  assert.equal(view.book.moves.index.size,1);
  const duplicate=view.book.sources.filter(s=>s.code==="Move1").map(s=>s.status);
  assert.ok(duplicate.includes("duplicate"));
});

test("earlier cutoffs reproduce the old station evidence using original numbering",()=>{
  const files=[...docs(),
    parse("moveDoc",sheet("Obs3","Move1",10,[order])),
    parse("outDoc",sheet("Rev1","Out1",11,[outConfirm()])),
    parse("takeDoc",sheet("Rev2","Take1",12,[takeConfirm()])),
  ];
  const before=inspect(policy,files,{...scope,cutoff:9});
  assert.equal(before.book.moves.orders.length,0);
  assert.equal(stationStatus(before,"B").pairs.flatMap(p=>p.trials).includes("Carried"),false);
  const oldA=stationStatus(before,"A");
  assert.ok(oldA.trials.some(t=>t.row.name==="Carried"&&t.row.end>20));
  const later=inspect(policy,files,scope);
  assert.equal(stationStatus(later,"A").trials.some(t=>t.row.name==="Carried"),true);
  const traceNow=trace(later,"A","Carried");
  assert.equal(traceNow.relocations[0].toStation,"B");
  assert.equal(traceNow.relocations[0].toChannel,"B3");
  assert.equal(traceNow.relocations[0].effect,20);
});

test("the moves report exposes both confirmations and provenance",()=>{
  const files=[...docs(),
    parse("moveDoc",sheet("Obs3","Move1",10,[order])),
    parse("outDoc",sheet("Rev1","Out1",11,[outConfirm()])),
    parse("takeDoc",sheet("Rev2","Take1",12,[takeConfirm()])),
  ];
  const report=movesReport(inspect(policy,files,scope));
  assert.equal(report.orders[0].device,"A3");
  assert.equal(report.orders[0].targetChannel,"B3");
  assert.deepEqual(report.orders[0].confirms.map(c=>[c.side,c.status]),
    [["out","usable"],["take","usable"]]);
  assert.equal(report.orders[0].relocations[0].name,"Carried");
});

test("baseline fixtures without moves keep their original coverage",()=>{
  const view=inspect(rule,sample(),query);
  assert.deepEqual(view.overall.best,{start:12,end:35});
  assert.equal(view.book.moves.orders.length,0);
  const summary=table(view);
  assert.equal(summary.common,23);
});

test("a failed observation stays ineligible at the new location; qualification is independent",()=>{
  const failed=trial("Failed","A","A3",0,40,"fail");
  const failedOrder=move("MF","A","B","B3","A3",20,["A/Failed/1"]);
  const files=[
    parse("obsA3",sheet("Obs3","GroupFail",5,[failed])),
    parse("obsB2",sheet("Obs2","GroupB2",6,[tNativeB])),
    parse("checksB",sheet("Rev2","ChecksB",8,[check("R3",tNativeB)])),
    parse("moveDoc",sheet("Obs3","MoveF",10,[failedOrder])),
    parse("outDoc",sheet("Rev1","OutF",11,[
      ["CONFIRM","CO","1","A","MF","1","out",digest(render(failedOrder))]])),
    parse("takeDoc",sheet("Rev2","TakeF",12,[
      ["CONFIRM","CT","1","B","MF","1","take",digest(render(failedOrder))]])),
  ];
  const view=inspect(policy,files,scope);
  assert.equal(view.book.moves.index.size,1);
  const atB=stationStatus(view,"B");
  assert.equal(atB.pairs.flatMap(p=>p.trials).includes("Failed"),false);
  assert.ok(atB.trials.every(t=>t.row.name!=="Failed"||t.status!=="eligible"));
});

test("a carried observation referencing a missing or mismatched revision is not relocated",()=>{
  const wrongOrder=move("MW","A","B","B3","A3",20,["A/Ghost/1"]);
  const files=[...docs(),
    parse("moveDoc",sheet("Obs3","MoveW",10,[wrongOrder])),
    parse("outDoc",sheet("Rev1","OutW",11,[
      ["CONFIRM","CO","1","A","MW","1","out",digest(render(wrongOrder))]])),
    parse("takeDoc",sheet("Rev2","TakeW",12,[
      ["CONFIRM","CT","1","B","MW","1","take",digest(render(wrongOrder))]])),
  ];
  const view=inspect(policy,files,scope);
  assert.equal(view.book.moves.index.size,0);
  assert.ok(view.book.decisions.some(d=>d.result==="carrying_unknown"));
});

test("a move carrying an observation from another device channel is refused",()=>{
  const other=trial("OtherDevice","A","A1",0,40);
  const wrongOrder=move("MD","A","B","B3","A3",20,["A/OtherDevice/1"]);
  const files=[
    parse("obsA1",sheet("Obs1","GroupA1",5,[other])),
    parse("obsB2",sheet("Obs2","GroupB2",6,[tNativeB])),
    parse("checksB",sheet("Rev2","ChecksB",8,[check("R3",tNativeB)])),
    parse("moveDoc",sheet("Obs1","MoveD",10,[wrongOrder])),
    parse("outDoc",sheet("Rev1","OutD",11,[
      ["CONFIRM","CO","1","A","MD","1","out",digest(render(wrongOrder))]])),
    parse("takeDoc",sheet("Rev2","TakeD",12,[
      ["CONFIRM","CT","1","B","MD","1","take",digest(render(wrongOrder))]])),
  ];
  const view=inspect(policy,files,scope);
  assert.equal(view.book.moves.index.size,0);
  assert.ok(view.book.decisions.some(d=>d.result==="carrying_wrong_device"));
});

test("a second confirmed move advances the same apparatus without duplicating its lane",()=>{
  const threeStation={
    event:"PaperChain",requiredDuration:10,
    stations:[
      ...policy.stations,
      {id:"C",label:"第三台",channels:[
        {id:"C1",household:"Red",observer:"Obs1"},
        {id:"C2",household:"Blue",observer:"Obs2"},
        {id:"C3",household:"Green",observer:"Obs3"}]},
    ],
    publishers:[
      ...policy.publishers.map(p=>p.id.startsWith("Obs")?{...p,stations:["A","B","C"]}:p),
      {id:"Rev4",role:"reviewer",team:"AuditD",stations:["C"]},
    ],
  };
  const first=move("M1","A","B","B3","A3",20,["A/Carried/1"]);
  const second=move("M2","B","C","C3","B3",30,["A/Carried/1"]);
  const files=[...docs(),
    parse("m1",sheet("Obs3","Move1",10,[first])),
    parse("m1out",sheet("Rev1","Out1",11,[
      ["CONFIRM","CO1","1","A","M1","1","out",digest(render(first))]])),
    parse("m1take",sheet("Rev2","Take1",12,[
      ["CONFIRM","CT1","1","B","M1","1","take",digest(render(first))]])),
    parse("m2",sheet("Obs3","Move2",15,[second])),
    parse("m2out",sheet("Rev2","Out2",16,[
      ["CONFIRM","CO2","1","B","M2","1","out",digest(render(second))]])),
    parse("m2take",sheet("Rev4","Take2",17,[
      ["CONFIRM","CT2","1","C","M2","1","take",digest(render(second))]])),
  ];
  const chain={start:0,end:50,cutoff:40};
  const view=inspect(threeStation,files,chain);
  const relocations=view.book.moves.index.get("A/Carried")!;
  const last=relocations.at(-1)!;
  assert.equal(last.toStation,"C");
  assert.equal(last.effect,30);
  assert.equal(relocations.length,2);
  const atB=stationStatus(view,"B");
  const carriedAtB=atB.pairs.flatMap(p=>p.trials).filter(n=>n==="Carried");
  assert.equal(carriedAtB.length,0);
  const atC=stationStatus(view,"C");
  assert.ok(atC.relocations.some(r=>r.name==="Carried"&&r.toStation==="C"));
});
