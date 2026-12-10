import type { Decision,History } from "./book.js";
import type { Confirmation,Exercise,Located,MoveRef,Transfer } from "./entries.js";
import { lex } from "./fields.js";
import type { Evidence } from "../wire/bundles.js";
import type { Decision as Approval } from "./approval.js";
import type { Rules,Window } from "./policy.js";

export type ConfirmStatus="usable"|"wrong_frame"|"same_party"|"too_early"|"no_order"|"wrong_station";
export interface ConfirmRow {
  row:Located<Confirmation>;
  status:ConfirmStatus;
}
export interface OrderState {
  subject:string;
  row:Located<Transfer>;
  status:"confirmed"|"awaiting";
  confirms:ConfirmRow[];
  evidence:Evidence[];
}
export interface Relocation {
  key:string;
  station:string;
  channel:string;
  name:string;
  revision:number;
  device:string;
  fromStation:string;
  toStation:string;
  toChannel:string;
  effect:number;
  order:string;
  orderRevision:number;
}
export interface MoveLedger {
  orders:OrderState[];
  detached:ConfirmRow[];
  index:Map<string,Relocation[]>;
  decisions:Decision[];
}

function orderKey(row:Located<Transfer>) {
  return row.station+"/"+row.target+"/"+row.name;
}

function journalTrial(history:History,ref:MoveRef):Located<Exercise>|undefined {
  const slot=history.lookup("trial/"+ref.station+"/"+ref.name);
  const live=slot?.live;
  if (live && live.kind==="trial" && live.revision===ref.revision) return live;
  return undefined;
}

export function settleMoves(rules:Rules,rows:Located<Transfer|Confirmation>[],history:History):MoveLedger {
  const known=new Set(rules.stations.map(row=>row.id));
  const orders=new Map<string,OrderState>();
  const nameIndex=new Map<string,string>();
  const revisions=new Map<string,{last:Located<Transfer>|null;seen:Map<number,Set<string>>}>();
  const detached:ConfirmRow[]=[];
  const decisions:Decision[]=[];

  for (const row of rows) {
    if (row.kind==="move") {
      const key=orderKey(row);
      const tracked=revisions.get(key)??{last:null,seen:new Map<number,Set<string>>()};
      const frames=tracked.seen.get(row.revision)??new Set<string>();
      frames.add(row.origin.publisher+"/"+row.origin.sha);
      tracked.seen.set(row.revision,frames);
      const prior=tracked.last;
      const base={ref:"move/"+key,rev:row.revision,minute:row.minute,origin:row.origin,
        ...(prior?{prior:prior.origin}:{})};
      let result="accepted";
      const owner=nameIndex.get(row.name);
      if (owner && owner!==key) result="duplicate_order";
      else if (prior && prior.origin.publisher!==row.origin.publisher) result="other_owner";
      else if (tracked.seen.get(row.revision)!.size>1) result="ambiguous";
      else if (prior && prior.revision>=row.revision) {
        result=prior.revision===row.revision&&prior.origin.sha===row.origin.sha?"repeat":"obsolete";
      } else if (row.revision!==((prior?.revision??0)+1)) result="missing_revision";
      decisions.push({...base,result});
      if (result==="accepted") {
        tracked.last=row;
        revisions.set(key,tracked);
        nameIndex.set(row.name,key);
        orders.set(key,{subject:key,row,status:"awaiting",confirms:[],evidence:[row.origin]});
      }
      continue;
    }
    const key=nameIndex.get(row.order);
    const match=key?orders.get(key):undefined;
    if (!match) {
      detached.push({row,status:"no_order"});
      decisions.push({ref:"confirm/"+row.station+"/"+row.name,rev:row.revision,minute:row.minute,
        result:"no_order",origin:row.origin});
      continue;
    }
    let status:ConfirmStatus="usable";
    if (row.orderRevision!==match.row.revision || row.frame!==match.row.origin.sha) status="wrong_frame";
    else if (row.minute<match.row.minute) status="too_early";
    else if (row.side==="out" ? row.station!==match.row.station : row.station!==match.row.target) {
      status="wrong_station";
    } else if (match.confirms.some(item=>item.status==="usable"&&
      item.row.origin.publisher===row.origin.publisher)) status="same_party";
    match.confirms.push({row,status});
    decisions.push({ref:"confirm/"+row.station+"/"+row.name,rev:row.revision,minute:row.minute,
      result:status,origin:row.origin});
  }

  const index=new Map<string,Relocation[]>();
  const settled:OrderState[]=[];
  for (const order of orders.values()) {
    const usable=order.confirms.filter(item=>item.status==="usable");
    const parties=new Set(usable.map(item=>item.row.origin.publisher));
    const hasOut=usable.some(item=>item.row.side==="out");
    const hasTake=usable.some(item=>item.row.side==="take");
    const complete=parties.size>=2 && hasOut && hasTake;
    const state:OrderState={...order,status:complete?"confirmed":"awaiting",
      evidence:[order.row.origin,...usable.map(item=>item.row.origin)]};
    settled.push(state);
    if (!complete) continue;
    const move=order.row;
    if (!known.has(move.target)) continue;
    const destination=rules.stations.find(station=>station.id===move.target)!;
    const targetLane=destination.channels.find(channel=>channel.id===move.targetChannel);
    if (!targetLane) {
      decisions.push({ref:"move/"+orderKey(move),rev:move.revision,minute:move.minute,
        result:"target_no_channel",note:move.targetChannel,origin:move.origin});
      continue;
    }
    for (const ref of move.carries) {
      const trial=journalTrial(history,ref);
      if (!trial) {
        decisions.push({ref:"move/"+orderKey(move),rev:move.revision,minute:move.minute,
          result:"carrying_unknown",note:ref.station+"/"+ref.name+"/"+ref.revision,origin:move.origin});
        continue;
      }
      const key=trial.station+"/"+trial.name;
      const chain=index.get(key)??[];
      const priorRelocation=chain.at(-1);
      const sourceStation=priorRelocation?.toStation??trial.station;
      const presentChannel=priorRelocation?.toChannel??trial.channel;
      const source=rules.stations.find(station=>station.id===sourceStation);
      const lane=source?.channels.find(channel=>channel.id===presentChannel);
      if (!lane || lane.id!==move.device) {
        decisions.push({ref:"move/"+orderKey(move),rev:move.revision,minute:move.minute,
          result:"carrying_wrong_device",note:ref.station+"/"+ref.name+"/"+ref.revision,origin:move.origin});
        continue;
      }
      if (priorRelocation && priorRelocation.effect>=move.effect) continue;
      const relocation:Relocation={key,station:trial.station,channel:presentChannel,name:trial.name,
        revision:trial.revision,device:move.device,fromStation:sourceStation,toStation:move.target,
        toChannel:targetLane.id,effect:move.effect,order:move.name,orderRevision:move.revision};
      chain.push(relocation);
      index.set(key,chain);
    }
  }
  settled.sort((a,b)=>lex(a.subject,b.subject));
  return {orders:settled,detached,index,decisions};
}

export interface StationEvidence extends Window {
  decision:Approval;
  key:string;
  station:string;
  channel:string;
  relocated:Relocation|null;
}

export function evidenceAt(ledger:MoveLedger,decisions:Approval[],station:string):StationEvidence[] {
  const out:StationEvidence[]=[];
  for (const decision of decisions) {
    const row=decision.row;
    const key=row.station+"/"+row.name;
    const hops=(ledger.index.get(key)??[]).slice().sort((a,b)=>a.effect-b.effect);
    if (!hops.length) {
      if (station===row.station) {
        out.push({start:row.start,end:row.end,decision,key,station:row.station,
          channel:row.channel,relocated:null});
      }
      continue;
    }
    let cursor=row.start;
    let home=row.station;
    let channel=row.channel;
    for (const hop of hops) {
      const boundary=Math.min(row.end,hop.effect);
      if (station===home && cursor<boundary) {
        out.push({start:cursor,end:boundary,decision,key,station:home,channel,relocated:null});
      }
      cursor=Math.max(cursor,hop.effect);
      home=hop.toStation;
      channel=hop.toChannel;
    }
    if (station===home && cursor<row.end) {
      out.push({start:cursor,end:row.end,decision,key,station:home,channel,relocated:hops.at(-1)!});
    }
  }
  return out;
}
