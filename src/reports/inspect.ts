import type { Document,Evidence } from "../wire/bundles.js";
import { approve,checkExplanation } from "../training/approval.js";
import { replay } from "../training/book.js";
import { affected,lineCoverage,stationCoverage } from "../training/coverage.js";
import { id,int,lex,obj,only } from "../training/fields.js";
import { readRules,window,type Window } from "../training/policy.js";

export interface Request extends Window { cutoff:number }

export function request(input:unknown):Request {
  const source=obj(input,"report request");
  only(source,["start","end","cutoff"],"report request");
  return {...window(source.start,source.end),cutoff:int(source.cutoff,"receipt cutoff")};
}

export function inspect(input:unknown, documents:Document[],query:unknown) {
  const rules=readRules(input);
  const asked=request(query);
  const book=replay(rules,documents,asked.cutoff);
  const audit=approve(rules,book);
  const stations=rules.stations.map(station=>
    stationCoverage(rules,station,audit.decisions,asked,book.moves));
  return {rules,asked,book,audit,stations,overall:lineCoverage(rules,stations,asked)};
}

export type Inspection=ReturnType<typeof inspect>;

export function preview(view:Inspection) {
  return {
    request:view.asked,
    line:view.overall,
    reasons:affected(view.stations,view.asked),
    stations:view.stations.map(({pairs,...station})=>({
      ...station,
      pairs:pairs.map(({proofs,...pair})=>pair),
    })),
    sources:view.book.sources,
    loose:view.book.loose,
  };
}

export function stationStatus(view:Inspection,place:unknown) {
  const station=id(place,"station");
  const intervals=view.stations.find(row=>row.station===station);
  if (!intervals) throw new Error("unknown station "+station);
  const relocations=[...view.book.moves.index.values()].flat()
    .filter(row=>row.fromStation===station||row.toStation===station)
    .sort((a,b)=>a.effect-b.effect||lex(a.name,b.name));
  return {
    ...intervals,
    trials:view.audit.decisions.filter(row=>row.row.station===station),
    detached:view.audit.detached.filter(row=>row.row.station===station),
    relocations,
  };
}

export function trace(view:Inspection,place:unknown,trial:unknown) {
  const placeId=id(place,"station");
  const label=id(trial,"trial");
  const native=view.rules.stations.find(row=>row.id===placeId);
  if (!native) throw new Error("unknown station");
  const decision=checkExplanation(view.audit.decisions,native,label);
  const history=view.book.decisions.filter(row=>row.ref==="trial/"+native.id+"/"+label);
  const windows=view.stations.find(row=>row.station===native.id)!.pairs
    .filter(row=>row.trials.includes(label)).map(({proofs,...data})=>data);
  const relocations=[...view.book.moves.index.values()].flat()
    .filter(row=>row.name===label&&(row.fromStation===native.id||row.toStation===native.id));
  return {decision,history,windows,relocations};
}

export function origins(view:Inspection) {
  const best=view.overall.best;
  if (!best) return [];
  const found=new Map<string,Evidence>();
  for (const station of view.stations) for (const pair of station.pairs) {
    if (pair.end<=best.start || pair.start>=best.end) continue;
    for (const member of pair.proofs) for (const record of member.evidence) {
      found.set(record.file+"/"+record.from,record);
    }
  }
  return [...found.values()].sort((a,b)=>lex(a.file,b.file)||a.from-b.from);
}
