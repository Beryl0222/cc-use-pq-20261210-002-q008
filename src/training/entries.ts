import type { Evidence, Line } from "../wire/bundles.js";
import { id,int,sha,valueText } from "./fields.js";
import { window,type Window } from "./policy.js";

interface Base {
  name:string;
  revision:number;
  station:string;
}

export interface Exercise extends Base,Window {
  kind:"trial";
  channel:string;
  passed:boolean;
  comment:string;
}
export interface Review extends Base {
  kind:"review";
  trial:string;
  trialRevision:number;
  verdict:"accept"|"reject";
  frame:string;
}
export interface Cancellation extends Base {
  kind:"cancel";
  type:"trial"|"review";
  reason:string;
}
export interface MoveRef {
  station:string;
  name:string;
  revision:number;
}
export interface Transfer extends Base {
  kind:"move";
  target:string;
  targetChannel:string;
  device:string;
  effect:number;
  side:"out"|"take";
  carries:MoveRef[];
  comment:string;
}
export interface Confirmation extends Base {
  kind:"confirm";
  order:string;
  orderRevision:number;
  side:"out"|"take";
  frame:string;
}

export type Entry=Exercise|Review|Cancellation|Transfer|Confirmation;
export type Located<T extends Entry=Entry>=T & { origin:Evidence; minute:number };

export function subject(row: Entry) {
  if (row.kind==="move") return "move/"+row.station+"/"+row.target+"/"+row.name;
  if (row.kind==="confirm") return "confirm/"+row.station+"/"+row.name;
  return (row.kind==="cancel"?row.type:row.kind)+"/"+row.station+"/"+row.name;
}

export function parseEntry(row:Line,minute:number): Located {
  const [kind,name,revision,station,...rest]=row.fields;
  const base={name:id(name,"entry"),revision:int(revision,"revision",1,99999),
    station:id(station,"station"),origin:row.evidence,minute};
  if (kind==="TRIAL" && rest.length===5) {
    const [channel,start,end,result,comment]=rest;
    if (result!=="pass" && result!=="fail") throw new Error("unknown trial result");
    return {...base,kind:"trial",channel:id(channel,"channel"),...window(start,end),
      passed:result==="pass",comment:valueText(comment,"trial comment")};
  }
  if (kind==="CHECK" && rest.length===4) {
    const [trial,rev,verdict,frame]=rest;
    if (verdict!=="accept" && verdict!=="reject") throw new Error("unknown check result");
    return {...base,kind:"review",trial:id(trial,"trial"),trialRevision:int(rev,"trial revision",1,99999),
      verdict,frame:sha(frame,"trial proof")};
  }
  if (kind==="CANCEL" && rest.length===2) {
    const [type,reason]=rest;
    if (type!=="trial" && type!=="review") throw new Error("unknown cancellation subject");
    return {...base,kind:"cancel",type,reason:valueText(reason,"withdrawal reason")};
  }
  if (kind==="MOVE" && rest.length===7) {
    const [target,targetChannel,device,effect,side,refs,note]=rest;
    if (side!=="out" && side!=="take") throw new Error("unknown transfer side");
    const parts=refs.length ? refs.split(",") : [];
    if (parts.length>200) throw new Error("too many carried observations");
    const carries=parts.map(part=>{
      const cells=part.split("/");
      if (cells.length!==3) throw new Error("malformed carried observation");
      return {station:id(cells[0],"carried station"),name:id(cells[1],"carried observation"),
        revision:int(cells[2],"carried revision",1,99999)};
    });
    return {...base,kind:"move",target:id(target,"target station"),
      targetChannel:id(targetChannel,"target channel"),device:id(device,"device channel"),
      effect:int(effect,"effect mark",0,999999),side,carries,
      comment:valueText(note,"transfer note")};
  }
  if (kind==="CONFIRM" && rest.length===4) {
    const [order,rev,side,frame]=rest;
    if (side!=="out" && side!=="take") throw new Error("unknown transfer side");
    return {...base,kind:"confirm",order:id(order,"transfer order"),
      orderRevision:int(rev,"transfer revision",1,99999),side,frame:sha(frame,"transfer proof")};
  }
  throw new Error("unknown row shape");
}
