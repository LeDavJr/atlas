const ATLAS_KDS_STORAGE_KEY = "atlasDataV1";
const kdsParams = new URLSearchParams(location.search);
const kdsStation = kdsParams.get("station") === "bar" ? "bar" : "cuisine";
const kdsTitle = kdsStation === "bar" ? "ÉCRAN BAR" : "ÉCRAN CUISINE";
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
function kdsRender(){
  const state=kdsReadState();
  const orders=Array.isArray(state.serviceOrders)?state.serviceOrders:[];
  const tickets=orders.filter(order=>{
    if(order.closed)return false;
    const lines=(order.items||[]).filter(item=>item.station===kdsStation);
    const status=order.stationStatus?.[kdsStation]||"none";
    return lines.length>0&&(status==="pending"||status==="preparing");
  }).sort((a,b)=>String(a.createdAt).localeCompare(String(b.createdAt)));
  kdsElement("kdsEyebrow").textContent=kdsStation==="bar"?"POSTE BOISSONS":"POSTE CUISINE";
  kdsElement("kdsTitle").textContent=kdsTitle;
  kdsElement("kdsCount").textContent=String(tickets.length);
  const host=kdsElement("kdsTickets");
  host.innerHTML="";
  if(!tickets.length){
    const empty=document.createElement("div");
    empty.className="kds-empty";
    empty.innerHTML="<span>✓</span><strong>Aucune commande en attente</strong><small>Les nouveaux tickets apparaîtront automatiquement ici.</small>";
    host.appendChild(empty);
    return;
  }
  tickets.forEach(order=>{
    const status=order.stationStatus[kdsStation];
    const card=document.createElement("article");
    card.className="kds-ticket "+status;
    const head=document.createElement("div");
    head.className="kds-ticket-head";
    const table=document.createElement("div");
    table.className="kds-table-title";
    table.textContent="Table "+order.tableName+" — "+order.guests+" couverts";
    const meta=document.createElement("div");
    meta.className="kds-ticket-meta";
    meta.textContent=kdsTime(order.createdAt)+(order.roomName?" · "+order.roomName:"");
    head.append(table,meta);
    const lines=document.createElement("div");
    lines.className="kds-ticket-lines";
    (order.items||[]).filter(item=>item.station===kdsStation).forEach(item=>{
      const row=document.createElement("div");
      row.className="kds-ticket-line";
      const qty=document.createElement("strong");
      qty.textContent=String(item.quantity);
      const name=document.createElement("span");
      name.textContent=item.name;
      row.append(qty,name);
      lines.appendChild(row);
    });
    const footer=document.createElement("div");
    footer.className="kds-ticket-footer";
    const badge=document.createElement("span");
    badge.className="kds-status "+status;
    badge.textContent=status==="pending"?"À PRÉPARER":"EN PRÉPARATION";
    const action=document.createElement("button");
    action.type="button";
    action.textContent=status==="pending"?"Prendre en charge":"Terminer";
    action.addEventListener("click",()=>kdsAdvanceTicket(order.id));
    footer.append(badge,action);
    card.append(head,lines,footer);
    host.appendChild(card);
  });
}
function kdsAdvanceTicket(orderId){
  const state=kdsReadState();
  const orders=Array.isArray(state.serviceOrders)?state.serviceOrders:[];
  const order=orders.find(item=>item.id===orderId&&!item.closed);
  if(!order)return;
  const current=order.stationStatus?.[kdsStation]||"none";
  if(current==="pending")order.stationStatus[kdsStation]="preparing";
  else if(current==="preparing")order.stationStatus[kdsStation]="done";
  else return;
  order.updatedAt=new Date().toISOString();
  try{
    localStorage.setItem(ATLAS_KDS_STORAGE_KEY,JSON.stringify(state));
    kdsRender();
  }catch(error){
    alert("Impossible d'enregistrer l'état de cette commande sur cet appareil.");
  }
}
kdsElement("kdsConnection").textContent="Synchronisation locale · même navigateur";
window.addEventListener("storage",event=>{
  if(event.key===ATLAS_KDS_STORAGE_KEY)kdsRender();
});
kdsRender();