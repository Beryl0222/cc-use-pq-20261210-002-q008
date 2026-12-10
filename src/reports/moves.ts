import type { Inspection } from "./inspect.js";
import { lex } from "../training/fields.js";

export function moves(view:Inspection) {
  const ledger=view.book.moves;
  return {
    cutoff:view.asked.cutoff,
    orders:ledger.orders.map(order=>({
      name:order.row.name,
      revision:order.row.revision,
      from:order.row.station,
      to:order.row.target,
      device:order.row.device,
      targetChannel:order.row.targetChannel,
      effect:order.row.effect,
      side:order.row.side,
      status:order.status,
      carries:order.row.carries.map(ref=>({...ref})),
      note:order.row.comment,
      confirms:order.confirms.map(item=>({
        publisher:item.row.origin.publisher,
        station:item.row.station,
        side:item.row.side,
        minute:item.row.minute,
        status:item.status,
        origin:item.row.origin,
      })),
      relocations:[...ledger.index.values()].flat().filter(row=>row.order===order.row.name &&
        row.orderRevision===order.row.revision)
        .sort((a,b)=>lex(a.name,b.name)),
      evidence:order.evidence,
    })),
    detached:ledger.detached.map(item=>({
      publisher:item.row.origin.publisher,
      station:item.row.station,
      order:item.row.order,
      minute:item.row.minute,
      status:item.status,
      origin:item.row.origin,
    })),
  };
}
