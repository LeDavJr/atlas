const ATLAS_KDS_STORAGE_KEY = "atlasDataV1";
const kdsParams = new URLSearchParams(location.search);
const kdsStation = String(kdsParams.get("station") || "cuisine").slice(0,100);
let kdsTitle = kdsStation === "bar" ? "ÉCRAN BAR" : kdsStation === "cuisine" ? "ÉCRAN CUISINE" : "ÉCRAN DE PRÉPARATION";
document.title = "Atlas — " + kdsTitle;

function kdsElement(id){return document.getElementById(id);}
function kdsReadState(){
  try{return JSON.parse(localStorage.getItem(ATLAS_KDS_STORAGE_KEY)||"{}");}
  catch(error){return {};}
}
function kdsTime(value){
  const date=new Date(value);
  if(Number.isNaN(date.getTime()))return "Heure inconnue";
  return new Intl.DateTimeFormat("fr-FR",{hour:"2-digit",minute:"2-digit"}).format(date);
}
function kdsEmployeeAvatarKey(name){
  return String(name||"").trim().toLocaleLowerCase("fr-FR").normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/\s+/g," ");
}
function kdsAppendServerName(host,order,state){
  const employeeName=String(order.employeeName||"").trim();
  if(!employeeName)return;
  const server=document.createElement("div");
  server.className="kds-ticket-server";
  const avatar=document.createElement("span");
  avatar.className="kds-ticket-server-avatar";
  const photo=state?.employeeAvatars?.[kdsEmployeeAvatarKey(employeeName)]||"";
  if(typeof photo==="string"&&photo.startsWith("data:image/")){
    const image=document.createElement("img");
    image.src=photo;
    image.alt="";
    image.loading="lazy";
    avatar.appendChild(image);
  }else{
    avatar.classList.add("kds-ticket-server-initials");
    avatar.textContent=employeeName.split(/\s+/).filter(Boolean).slice(0,2).map(part=>part[0]).join("").toLocaleUpperCase("fr-FR")||"?";
  }
  const label=document.createElement("span");
  label.className="kds-ticket-server-label";
  label.textContent="Envoyé par "+employeeName;
  server.append(avatar,label);
  host.appendChild(server);
}
function kdsStartTimestamp(order){
  const value=order.stationReceivedAt?.[kdsStation]||order.createdAt;
  const parsed=Date.parse(value);
  return Number.isFinite(parsed)?parsed:Date.now();
}
function kdsFormatDuration(milliseconds){
  const total=Math.max(0,Math.floor(milliseconds/1000));
  const seconds=total%60;
  const minutes=Math.floor(total/60)%60;
  const hours=Math.floor(total/3600);
  const two=value=>String(value).padStart(2,"0");
  return hours>0?hours+":"+two(minutes)+":"+two(seconds):two(Math.floor(total/60))+":"+two(seconds);
}
function kdsDraftStation(item,state){
  if(Array.isArray(item.stationIds)&&item.stationIds.length)return item.stationIds.includes(kdsStation)?kdsStation:"";
  if(item.station==="bar"||item.station==="cuisine")return item.station===kdsStation?kdsStation:"";
  const product=(state.stockProducts||[]).find(product=>String(product.id)===String(item.productId));
  const category=(state.stockCategories||[]).find(category=>String(category.id)===String(product?.categoryId));
  if(Array.isArray(state.productionScreens))return (state.productionScreens||[]).some(screen=>String(screen.id)===kdsStation&&(screen.categoryIds||[]).map(String).includes(String(category?.id)))?kdsStation:"";
  const area=(state.stockAreas||[]).find(area=>String(area.id)===String(category?.area));
  const areaId=String(area?.id||category?.area||"").toLocaleLowerCase("fr-FR"),areaName=String(area?.name||"").toLocaleLowerCase("fr-FR");
  return areaId==="salle"||areaId==="bar"||areaName.includes("bar")?"bar":"cuisine";
}
function kdsRender(){
  const state=kdsReadState();
  const configuredScreen=(state.productionScreens||[]).find(screen=>String(screen.id)===kdsStation);
  kdsTitle="ÉCRAN "+String(configuredScreen?.name||(kdsStation==="bar"?"BAR":kdsStation==="cuisine"?"CUISINE":kdsStation||"PRODUCTION")).toLocaleUpperCase("fr-FR");
  document.title="Atlas — "+kdsTitle;
  const orderMap=new Map();
  (Array.isArray(state.serviceOrders)?state.serviceOrders:[]).forEach(order=>{
    if(order?.id)orderMap.set(String(order.id),order);
  });
  const employeeSessions=state.employeePadSessionsByEmployee&&typeof state.employeePadSessionsByEmployee==="object"
    ?Object.values(state.employeePadSessionsByEmployee):[];
  employeeSessions.forEach(entry=>{
    [...(Array.isArray(entry?.activeTables)?entry.activeTables:[]),...(Array.isArray(entry?.completedOrders)?entry.completedOrders:[])].forEach(session=>{
      (Array.isArray(session?.sentOrders)?session.sentOrders:[]).forEach(padOrder=>{
        if(!padOrder?.id)return;
        const id=String(padOrder.id);
        const sharedOrder=orderMap.get(id);
        if(!sharedOrder){orderMap.set(id,padOrder);return;}
        // Les copies PAD/cloud peuvent avoir un ordre différent après une fusion.
        // On rapproche les lignes par identité métier, jamais par leur seul index.
        const sharedItems=Array.isArray(sharedOrder.items)?sharedOrder.items:[];
        const itemIdentity=item=>[
          String(item?.productId||""),
          String(item?.menuParent?"menu-parent":item?.menuChild?"menu-child":"product"),
          String(item?.menuId||""),
          String(item?.menuStepIndex??""),
          String(item?.personId||""),
          (Array.isArray(item?.sharePersonIds)?item.sharePersonIds.map(String).sort():[]).join(","),
          String(item?.cuisson||""),
          (Array.isArray(item?.options)?item.options.map(option=>String(option?.groupId||"")+":"+String(option?.id||"")).sort():[]).join(",")
        ].join("|");
        const sharedQueues=new Map();
        sharedItems.forEach(item=>{
          const key=itemIdentity(item);
          if(!sharedQueues.has(key))sharedQueues.set(key,[]);
          sharedQueues.get(key).push(item);
        });
        const mergedItems=(Array.isArray(padOrder.items)?padOrder.items:[]).map(item=>{
          const queue=sharedQueues.get(itemIdentity(item));
          const sharedItem=queue?.shift()||null;
          return {
            ...(sharedItem||{}),
            ...item,
            note:String(item?.note||sharedItem?.note||""),
            options:Array.isArray(item?.options)&&item.options.length?item.options:(sharedItem?.options||[])
          };
        });
        // Un PAD snapshot may be older than the shared cloud ticket. Keep any
        // cloud-only lines instead of silently dropping them from the KDS view.
        sharedQueues.forEach(queue=>mergedItems.push(...queue));
        orderMap.set(id,{
          ...padOrder,
          ...sharedOrder,
          // Le statut du poste (pending/preparing/done) vient de la source
          // que l'écran vient de modifier. Le PAD ne doit pas réécrire un ancien statut.
          stationStatus:sharedOrder.stationStatus||padOrder.stationStatus||{},
          stationCompletedAt:sharedOrder.stationCompletedAt||padOrder.stationCompletedAt||{},
          stationAcknowledgedAt:sharedOrder.stationAcknowledgedAt||padOrder.stationAcknowledgedAt||{},
          items:mergedItems
        });
      });
    });
  });
  const waitingByTable=[];
  employeeSessions.forEach(entry=>(Array.isArray(entry?.activeTables)?entry.activeTables:[]).forEach(session=>{
    const items=(session.items||[]).filter(item=>item.dispatchStatus==="waiting"&&item.type!=="menu"&&kdsDraftStation(item,state)===kdsStation);
    if(items.length)waitingByTable.push({session,items});
  }));
  const waitingHost=kdsElement("kdsWaiting");waitingHost.innerHTML="";
  if(!waitingByTable.length){const empty=document.createElement("div");empty.className="kds-empty kds-empty-compact";empty.textContent="Aucun article en attente.";waitingHost.appendChild(empty);}
  else waitingByTable.forEach(({session,items})=>{const card=document.createElement("article");card.className="kds-ticket kds-ticket-waiting";const head=document.createElement("div");head.className="kds-ticket-head";const title=document.createElement("div");title.className="kds-table-title";title.textContent="Table "+session.tableName+" — "+(session.guests||0)+" couverts";const meta=document.createElement("div");meta.className="kds-ticket-meta";meta.textContent="En attente · "+kdsTime(items[0].dispatchUpdatedAt||session.openedAt);head.append(title,meta);const lines=document.createElement("div");lines.className="kds-ticket-lines";items.forEach(item=>{const row=document.createElement("div");row.className="kds-ticket-line";const qty=document.createElement("strong");qty.textContent=String(item.quantity);const name=document.createElement("span");name.textContent=item.name;row.append(qty,name);if(item.cuisson){const cooking=document.createElement("small");cooking.className="kds-ticket-cooking";cooking.textContent="Cuisson : "+item.cuisson;row.appendChild(cooking);}if(item.options?.length){const options=document.createElement("small");options.className="kds-ticket-options";options.textContent=item.options.map(option=>option.name).join(" · ");row.appendChild(options);}if(item.note){const note=document.createElement("small");note.className="kds-ticket-note";note.textContent="NOTE : "+item.note;row.appendChild(note);}lines.appendChild(row);});card.append(head,lines);waitingHost.appendChild(card);});
  const orders=[...orderMap.values()];
  const relevant=orders.filter(order=>!order.closed&&(order.items||[]).some(item=>Array.isArray(item.stationIds)&&item.stationIds.length?item.stationIds.includes(kdsStation):item.station===kdsStation));
  const tickets=relevant.filter(order=>{
    const status=order.stationStatus?.[kdsStation]||"none";
    return status==="pending"||status==="preparing";
  }).sort((a,b)=>kdsStartTimestamp(a)-kdsStartTimestamp(b));
  const completed=relevant.filter(order=>(order.stationStatus?.[kdsStation]||"none")==="done")
    .sort((a,b)=>Date.parse(b.stationCompletedAt?.[kdsStation]||b.updatedAt||b.createdAt)-Date.parse(a.stationCompletedAt?.[kdsStation]||a.updatedAt||a.createdAt))
    .slice(0,6);

  kdsElement("kdsEyebrow").textContent="POSTE · "+String(configuredScreen?.name||(kdsStation==="bar"?"Boissons":kdsStation==="cuisine"?"Cuisine":"Production")).toLocaleUpperCase("fr-FR");
  kdsElement("kdsTitle").textContent=kdsTitle;
  kdsElement("kdsCount").textContent=String(tickets.length);

  const host=kdsElement("kdsTickets");
  host.innerHTML="";
  if(!tickets.length){
    const empty=document.createElement("div");
    empty.className="kds-empty";
    empty.innerHTML="<span>✓</span><strong>Aucune commande en attente</strong><small>Les nouveaux tickets apparaîtront automatiquement ici.</small>";
    host.appendChild(empty);
  }else{
    tickets.slice(0,6).forEach(order=>{
      const card=document.createElement("article");
      card.className="kds-ticket";
      const head=document.createElement("div");
      head.className="kds-ticket-head";
      const table=document.createElement("div");
      table.className="kds-table-title";
      table.textContent="Table "+order.tableName+" — "+order.guests+" couverts";
      const meta=document.createElement("div");
      meta.className="kds-ticket-meta";
      meta.textContent=kdsTime(order.createdAt)+(order.roomName?" · "+order.roomName:"");
      const timer=document.createElement("div");
      timer.className="kds-ticket-timer";
      timer.dataset.kdsTimer="true";
      timer.dataset.startTime=String(kdsStartTimestamp(order));
      timer.textContent=kdsFormatDuration(Date.now()-kdsStartTimestamp(order));
      head.append(table,meta);
      kdsAppendServerName(head,order,state);
      head.appendChild(timer);

      const lines=document.createElement("div");
      lines.className="kds-ticket-lines";
      (order.items||[]).filter(item=>Array.isArray(item.stationIds)&&item.stationIds.length?item.stationIds.includes(kdsStation):item.station===kdsStation).forEach(item=>{
        const row=document.createElement("div");
        row.className="kds-ticket-line";
        const qty=document.createElement("strong");
        qty.textContent=String(item.quantity);
        const name=document.createElement("span");
        name.textContent=item.name;
        row.append(qty,name);
        if(item.cuisson){
          const cooking=document.createElement("small");
          cooking.className="kds-ticket-cooking";
          cooking.textContent="Cuisson : "+item.cuisson;
          row.appendChild(cooking);
        }
        if(Array.isArray(item.options)&&item.options.length){
          const extras=document.createElement("small");
          extras.className="kds-ticket-options";
          extras.textContent=item.options.map(option=>option.name).join(" · ");
          row.appendChild(extras);
        }
        if(String(item.note||"").trim()){
          const note=document.createElement("small");
          note.className="kds-ticket-note";
          note.textContent="NOTE : "+String(item.note).trim();
          row.appendChild(note);
        }
        lines.appendChild(row);
      });

      const footer=document.createElement("div");
      footer.className="kds-ticket-footer";
      const info=document.createElement("span");
      info.className="kds-running-label";
      info.textContent="Temps écoulé";
      const action=document.createElement("button");
      action.type="button";
      action.textContent="Terminer";
      action.addEventListener("click",()=>kdsCompleteTicket(order.id));
      footer.append(info,action);
      card.append(head,lines,footer);
      host.appendChild(card);
    });
  }

  const completedHost=kdsElement("kdsCompletedTickets");
  completedHost.innerHTML="";
  if(!completed.length){
    const empty=document.createElement("div");
    empty.className="kds-empty kds-empty-compact";
    empty.textContent="Aucun bon terminé pour le moment.";
    completedHost.appendChild(empty);
  }else{
    completed.forEach(order=>{
      const card=document.createElement("article");
      card.className="kds-ticket kds-ticket-completed";
      const head=document.createElement("div");
      head.className="kds-ticket-head";
      const table=document.createElement("div");
      table.className="kds-table-title";
      table.textContent="Table "+order.tableName+" — "+order.guests+" couverts";
      const completeTime=order.stationCompletedAt?.[kdsStation]||order.updatedAt||order.createdAt;
      const meta=document.createElement("div");
      meta.className="kds-ticket-meta";
      meta.textContent="Terminé à "+kdsTime(completeTime);
      head.append(table,meta);
      kdsAppendServerName(head,order,state);
      const lines=document.createElement("div");
      lines.className="kds-ticket-lines";
      (order.items||[]).filter(item=>Array.isArray(item.stationIds)&&item.stationIds.length?item.stationIds.includes(kdsStation):item.station===kdsStation).forEach(item=>{
        const row=document.createElement("div");
        row.className="kds-ticket-line";
        const qty=document.createElement("strong");
        qty.textContent=String(item.quantity);
        const name=document.createElement("span");
        name.textContent=item.name;
        row.append(qty,name);
        if(item.cuisson){
          const cooking=document.createElement("small");
          cooking.className="kds-ticket-cooking";
          cooking.textContent="Cuisson : "+item.cuisson;
          row.appendChild(cooking);
        }
        if(Array.isArray(item.options)&&item.options.length){
          const extras=document.createElement("small");
          extras.className="kds-ticket-options";
          extras.textContent=item.options.map(option=>option.name).join(" · ");
          row.appendChild(extras);
        }
        if(String(item.note||"").trim()){
          const note=document.createElement("small");
          note.className="kds-ticket-note";
          note.textContent="NOTE : "+String(item.note).trim();
          row.appendChild(note);
        }
        lines.appendChild(row);
      });
      const footer=document.createElement("div");
      footer.className="kds-ticket-completed-footer";
      const label=document.createElement("span");
      label.textContent="Temps de préparation";
      const duration=document.createElement("strong");
      duration.textContent=kdsFormatDuration(Date.parse(completeTime)-kdsStartTimestamp(order));
      footer.append(label,duration);
      card.append(head,lines,footer);
      completedHost.appendChild(card);
    });
  }
}
function kdsUpdateTimers(){
  document.querySelectorAll("[data-kds-timer]").forEach(timer=>{
    const start=Number(timer.dataset.startTime);
    if(Number.isFinite(start))timer.textContent=kdsFormatDuration(Date.now()-start);
  });
}
async function kdsCompleteTicket(orderId){
  if(!window.AtlasCloud?.isReady()){
    alert("Écran non connecté au cloud : impossible de confirmer la préparation.");
    return;
  }
  const state=kdsReadState();
  if(!Array.isArray(state.serviceOrders))state.serviceOrders=[];
  let order=state.serviceOrders.find(item=>item.id===orderId&&!item.closed);
  if(!order){
    const sessions=state.employeePadSessionsByEmployee&&typeof state.employeePadSessionsByEmployee==="object"
      ?Object.values(state.employeePadSessionsByEmployee):[];
    for(const entry of sessions){
      const session=[...(Array.isArray(entry?.activeTables)?entry.activeTables:[]),...(Array.isArray(entry?.completedOrders)?entry.completedOrders:[])]
        .find(item=>(item.sentOrders||[]).some(ticket=>ticket.id===orderId));
      if(session){order=session.sentOrders.find(ticket=>ticket.id===orderId);break;}
    }
    if(order)state.serviceOrders.unshift(order);
  }
  if(!order||order.closed)return;
  const current=order.stationStatus?.[kdsStation]||"none";
  if(current!=="pending"&&current!=="preparing")return;
  const previousStatus=order.stationStatus?.[kdsStation]||"none";
  const previousCompletedAt=order.stationCompletedAt?.[kdsStation]||null;
  const previousUpdatedAt=order.updatedAt||"";
  const completedAt=new Date().toISOString();
  if(!order.stationStatus)order.stationStatus={};
  if(!order.stationCompletedAt)order.stationCompletedAt={};
  order.stationStatus[kdsStation]="done";
  order.stationCompletedAt[kdsStation]=completedAt;
  order.updatedAt=completedAt;
  try{
    localStorage.setItem(ATLAS_KDS_STORAGE_KEY,JSON.stringify(state));
    window.AtlasCloud.queueSave(state);
    const saved=await window.AtlasCloud.flush();
    if(!saved)throw new Error("La sauvegarde cloud n'a pas été confirmée.");
    kdsRender();
  }catch(error){
    order.stationStatus[kdsStation]=previousStatus;
    if(previousCompletedAt)order.stationCompletedAt[kdsStation]=previousCompletedAt;
    else delete order.stationCompletedAt[kdsStation];
    order.updatedAt=previousUpdatedAt;
    try{localStorage.setItem(ATLAS_KDS_STORAGE_KEY,JSON.stringify(state));}catch(_){}
    alert("La préparation n'a pas été confirmée dans le cloud. Le ticket reste à traiter ; réessaie.");
    kdsRender();
  }
}
kdsElement("kdsConnection").textContent="Connexion au cloud…";
window.addEventListener("storage",event=>{
  if(event.key===ATLAS_KDS_STORAGE_KEY)kdsRender();
});
kdsRender();
window.setInterval(kdsUpdateTimers,1000);

if(window.AtlasCloud){
  window.AtlasCloud.initialize().then(result=>{
    if(!result?.ready)return;
    kdsElement("kdsConnection").textContent="Connecté au cloud · temps réel";
    kdsRender();
    window.AtlasCloud.onState(()=>kdsRender());
    window.AtlasCloud.onConflict(detail=>{
      console.warn("Conflit de synchronisation écran de préparation :",detail);
      alert(detail?.message||"Conflit de synchronisation. Recharge l'écran de préparation.");
    });
  }).catch(error=>{
    console.error("Connexion cloud de l'écran impossible :",error);
    kdsElement("kdsConnection").textContent="Erreur de connexion cloud";
  });
}
