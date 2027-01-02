(()=>{
"use strict";
const KEY="atlasDataV1";
let selectedId="",busy=false,catalogSelection=["",""];
let adminSuppressTableUpdateRender=false;
const adminProductPressFinishers=new Map();
document.addEventListener("pointerup",event=>{const finish=adminProductPressFinishers.get(event.pointerId);if(finish)finish(event,false);},true);
document.addEventListener("pointercancel",event=>{const finish=adminProductPressFinishers.get(event.pointerId);if(finish)finish(event,true);},true);
let heldAdminTableLockKey="",adminTableLockTimer=null,adminTableLockBusy=false;
function adminTableLockKey(session){
 const tableName=String(session?.tableName||session?.name||"").trim();
 if(!tableName)throw new Error("Nom de table manquant : verrouillage impossible.");
 const normalized=tableName.toLocaleLowerCase("fr-FR").normalize("NFD")
  .replace(/[\u0300-\u036f]/g,"").replace(/[^a-z0-9 _.-]/g," ").replace(/\s+/g," ").trim();
 if(!normalized)throw new Error("Nom de table invalide : verrouillage impossible.");
 return "name:"+normalized;
}
async function refreshAdminTableLock(){
 if(!heldAdminTableLockKey||adminTableLockBusy)return;
 adminTableLockBusy=true;
 try{
  const result=await window.AtlasCloud?.claimRestaurantTableViewLock?.(heldAdminTableLockKey,"Administration");
  if(!result||result.claimed!==true){
   clearAdminTableLock();
   alert("Le verrou de cette table n'est plus confirmé. La fenêtre est fermée pour éviter une modification concurrente.");
   closeTableWindow();
   return;
  }
 }catch(error){
  console.warn("Renouvellement du verrou de table Admin impossible :",error);
  clearAdminTableLock();
  alert("Connexion au verrou de table perdue. La fenêtre est fermée par sécurité ; actualise avant de reprendre.");
  closeTableWindow();
 }finally{adminTableLockBusy=false;}
}
function hasAdminTableLock(session){
 if(!session||!heldAdminTableLockKey)return false;
 try{return heldAdminTableLockKey===adminTableLockKey(session);}catch(error){return false;}
}
function requireAdminTableLock(session){
 if(hasAdminTableLock(session))return true;
 alert("Le verrou de cette table n'est pas actif. Ferme puis rouvre la table avant de modifier le paiement.");
 closeTableWindow();
 return false;
}
async function ensureAdminTableLock(session){
 if(!hasAdminTableLock(session)){
  requireAdminTableLock(session);
  return false;
 }
 try{
  const cloud=window.AtlasCloud;
  if(!cloud?.isReady?.())throw new Error("Connexion cloud indisponible.");
  const result=await cloud.claimRestaurantTableViewLock(heldAdminTableLockKey,"Administration");
  if(result?.claimed===true)return true;
  clearAdminTableLock();
  alert("Le verrou de cette table a été perdu. Aucune opération de caisse n'a été effectuée.");
  closeTableWindow();
  return false;
 }catch(error){
  console.warn("Vérification du verrou avant encaissement impossible :",error);
  clearAdminTableLock();
  alert("Impossible de confirmer le verrou dans le cloud. Aucune opération de caisse n'a été effectuée.");
  closeTableWindow();
  return false;
 }
}
async function acquireAdminTableLock(session){
 const key=adminTableLockKey(session);
 try{
  const cloud=window.AtlasCloud;
  if(!cloud)throw new Error("Le module cloud Atlas n'est pas chargé.");
  if(!cloud.isReady?.()){
   const connection=await cloud.initialize();
   if(!connection?.ready||!cloud.isReady?.())throw new Error("La connexion administrateur au cloud n'est pas prête.");
  }
  if(heldAdminTableLockKey&&heldAdminTableLockKey!==key)await releaseAdminTableLock();
  const result=await cloud.claimRestaurantTableViewLock(key,"Administration");
  if(!result||result.claimed!==true){
   alert("Cette table est déjà utilisée par : "+(result?.holderName||"un autre appareil")+".");
   return false;
  }
  heldAdminTableLockKey=key;
  if(adminTableLockTimer)clearInterval(adminTableLockTimer);
  adminTableLockTimer=setInterval(refreshAdminTableLock,10000);
  return true;
 }catch(error){
  console.error("Verrouillage Admin impossible :",error);
  alert("Impossible de vérifier l'utilisation de cette table dans le cloud. La table reste fermée. "+(error?.message||""));
  return false;
 }
}
async function releaseAdminTableLock(){
 const key=heldAdminTableLockKey;
 clearAdminTableLock();
 if(!key)return;
 try{await window.AtlasCloud?.releaseRestaurantTableViewLock?.(key);}catch(error){console.warn("Libération du verrou Admin impossible :",error);}
}
function clearAdminTableLock(){
 heldAdminTableLockKey="";
 if(adminTableLockTimer)clearInterval(adminTableLockTimer);
 adminTableLockTimer=null;
}
const $=id=>document.getElementById(id);
const read=()=>{try{return JSON.parse(localStorage.getItem(KEY)||"{}")||{};}catch(e){return {};}};
const money=cents=>(Number(cents||0)/100).toLocaleString("fr-FR",{style:"currency",currency:"EUR"});
const esc=value=>String(value??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const cents=value=>{const amount=Number(value);if(!Number.isFinite(amount))return 0;return Math.max(-Number.MAX_SAFE_INTEGER,Math.min(Number.MAX_SAFE_INTEGER,Math.round(amount*100)));};
function sessions(p){
 const map=p.employeePadSessionsByEmployee&&typeof p.employeePadSessionsByEmployee==="object"?p.employeePadSessionsByEmployee:{},out=[];
 Object.entries(map).forEach(([ownerId,entry])=>(Array.isArray(entry?.activeTables)?entry.activeTables:[]).forEach(s=>{
  if(!s?.id)return;const employee=entry.employee||p.employeeInvitations?.[ownerId]?.employee||{};
  out.push({...s,ownerInviteId:ownerId,employeeName:[employee.firstName,employee.lastName].filter(Boolean).join(" ")||s.employeeName||"Employé"});
 }));
 const seenIds=new Set(out.map(session=>String(session.id)));
 (p.employeePadSessions?.activeTables||[]).forEach(s=>{
  if(!s?.id)return;
  const id=String(s.id);if(seenIds.has(id))return;
  seenIds.add(id);
  out.push({...s,ownerInviteId:String(s.ownerInviteId||s.employeeSessionKey||""),employeeName:s.employeeName||"Employé"});
 });
 return out.sort((a,b)=>String(a.tableName||"").localeCompare(String(b.tableName||""),"fr",{numeric:true,sensitivity:"base"}));
}
function current(){const p=read(),all=sessions(p);return {p,all,session:all.find(s=>String(s.id)===String(selectedId))||null};}
function mergeMirroredStationStatus(previous,next){
 const rank={none:0,pending:1,preparing:2,done:3},result={...(previous||{})};
 Object.entries(next||{}).forEach(([station,status])=>{
  const old=String(result[station]||"none"),incoming=String(status||"none");
  if((rank[incoming]??-1)>(rank[old]??-1))result[station]=incoming;
  else if(!(old in rank)&&incoming in rank)result[station]=incoming;
 });
 return result;
}
function mergeMirroredStationTimes(previous,next){
 const result={...(next||{})};
 Object.entries(previous||{}).forEach(([station,value])=>{if(value)result[station]=value;});
 return result;
}
function ordersFor(s,p,includeClosed=false){
 const map=new Map(),table=String(s.tableName||"").toLocaleLowerCase("fr-FR");
 const sessionOrders=Array.isArray(s.sentOrders)?s.sentOrders:[];
 const sharedOrders=Array.isArray(p.serviceOrders)?p.serviceOrders:[];
 sessionOrders.forEach(o=>{if(o&&o.source==="employee-pad"&&(o.employeeSessionId===s.id||(!o.employeeSessionId&&String(o.tableName||"").toLocaleLowerCase("fr-FR")===table)))map.set(String(o.id),o);});
 sharedOrders.forEach(o=>{
  if(!o||o.source!=="employee-pad"||!(o.employeeSessionId===s.id||(!o.employeeSessionId&&String(o.tableName||"").toLocaleLowerCase("fr-FR")===table)))return;
  const previous=map.get(String(o.id))||{};
  map.set(String(o.id),{...previous,...o,items:Array.isArray(previous.items)&&previous.items.length?previous.items:(Array.isArray(o.items)?o.items:[]),stationStatus:mergeMirroredStationStatus(previous.stationStatus,o.stationStatus),stationReceivedAt:mergeMirroredStationTimes(previous.stationReceivedAt,o.stationReceivedAt),stationCompletedAt:mergeMirroredStationTimes(previous.stationCompletedAt,o.stationCompletedAt),stationAcknowledgedAt:mergeMirroredStationTimes(previous.stationAcknowledgedAt,o.stationAcknowledgedAt),closed:Boolean(previous.closed||o.closed),cancelled:Boolean(previous.cancelled||o.cancelled),cancelledAt:previous.cancelledAt||o.cancelledAt,stockReturnedAt:previous.stockReturnedAt||o.stockReturnedAt});
 });
 return [...map.values()].filter(o=>!o.cancelled&&!o.cancelledAt&&!o.voidedAt&&(includeClosed||!o.closed)).sort((a,b)=>new Date(a.serverSentAt||a.createdAt)-new Date(b.serverSentAt||b.createdAt));
}
function paymentData(s){if(!s.paymentData||typeof s.paymentData!=="object")s.paymentData={transactions:[],discountCents:0,notes:[]};if(!Array.isArray(s.paymentData.transactions))s.paymentData.transactions=[];if(!Array.isArray(s.paymentData.notes))s.paymentData.notes=[];return s.paymentData;}
function paymentRecordedAmountCents(tx){
 if(!tx||tx.voidedAt)return 0;
 const amount=Number(tx.amountCents);
 return Number.isFinite(amount)&&amount>0?Math.floor(amount):0;
}
function paymentCreditAvailable(tx){
 if(!tx||tx.voidedAt)return 0;
 const explicit=tx.creditRemainingCents!==undefined&&tx.creditRemainingCents!==null;
 // Ledger values are integer cents; reject non-finite values and malformed
 // fractional legacy values instead of propagating them into payment math.
 const raw=Number(explicit?tx.creditRemainingCents:tx.amountCents);
 if(!Number.isFinite(raw)||raw<=0)return 0;
 if(!explicit&&Array.isArray(tx.allocations)&&tx.allocations.length)return 0;
 return Math.floor(raw);
}
function restorePaymentCredits(data,uses){
 const totals=new Map(),restored=[];
 (Array.isArray(uses)?uses:[]).forEach(use=>{
  const id=String(use?.transactionId||""),amount=Number(use?.amountCents);
  if(!id||!Number.isFinite(amount)||amount<=0)return;
  totals.set(id,(totals.get(id)||0)+Math.floor(amount));
 });
 totals.forEach((requested,id)=>{
  const credit=data.transactions.find(item=>String(item.id)===id);
  if(!credit||credit.voidedAt)return;
  const original=Math.max(0,Math.floor(Number(credit.amountCents)||0));
  const current=paymentCreditAvailable(credit);
  const amountCents=Math.min(requested,Math.max(0,original-current));
  if(amountCents<=0)return;
  credit.creditRemainingCents=current+amountCents;
  restored.push({credit,amountCents});
 });
 return restored;
}
function adminDialog(s,p,person,index){
 // Utilise exactement les lignes calculées par le moteur de caisse, pour éviter
 // toute divergence entre l'attribution affichée et l'attribution encaissable.
 const assigned=[
  ...(Array.isArray(s.items)?s.items.filter(line=>!line.menuChild&&String(line.personId||"")===String(person.id)):[]),
  ...paymentLines(s,p).filter(line=>String(line.personId||"")===String(person.id))
 ];
 const overlay=document.createElement("div"),modal=document.createElement("section");overlay.className="product-options-overlay admin-table-product-options-overlay";modal.className="product-options-modal";modal.setAttribute("role","dialog");modal.setAttribute("aria-modal","true");
 modal.append(Object.assign(document.createElement("p"),{className:"kicker",textContent:"RÉPARTITION DES ARTICLES"}),Object.assign(document.createElement("h2"),{textContent:"Articles de P"+(index+1)}));
 const list=document.createElement("div");list.className="product-option-choices-list";
 if(!assigned.length)list.appendChild(Object.assign(document.createElement("p"),{className:"product-help",textContent:"Aucun article attribué à cette personne."}));
 assigned.forEach(line=>list.appendChild(Object.assign(document.createElement("div"),{className:"cart-line",textContent:(line.name||"Article")+" × "+line.quantity+((line.options||[]).length?" · "+line.options.map(option=>option.name).join(", "):"")})));
 const actions=document.createElement("div");actions.className="product-options-actions";const close=document.createElement("button");close.type="button";close.className="button button-primary";close.textContent="Fermer";close.onclick=()=>overlay.remove();actions.appendChild(close);modal.append(list,actions);overlay.appendChild(modal);overlay.onclick=event=>{if(event.target===overlay)overlay.remove();};document.body.appendChild(overlay);
}
function tablePeople(s){const count=Math.max(1,Math.min(50,Math.floor(Number(s.guests)||1)));if(!Array.isArray(s.people))s.people=[];for(let i=0;i<count;i++)if(!s.people[i])s.people[i]={id:"person-"+(i+1),name:"Personne "+(i+1)};return s.people;}
function paymentLines(s,p,includeClosed=false){
 const groups=new Map(),data=paymentData(s),allocations=data.transactions.filter(t=>!t.voidedAt).flatMap(t=>Array.isArray(t.allocations)?t.allocations:[]),paidByAllocation=new Map();
 allocations.forEach(allocation=>{
  const quantity=Number(allocation?.quantity);
  if(!Number.isFinite(quantity)||quantity<=0)return;
  const key=JSON.stringify([String(allocation.orderId),Number(allocation.lineIndex),String(allocation.sharePersonId||""),String(allocation.allocationId||"")]);
  paidByAllocation.set(key,(paidByAllocation.get(key)||0)+Math.floor(quantity));
 });
 ordersFor(s,p,includeClosed).forEach(o=>(o.items||[]).forEach((item,index)=>{
  if(item.menuChild)return;
  const opts=item.options||[],optionKey=opts.map(x=>[String(x.groupId||""),String(x.id||x.name||"")].join(":")).sort().join(","),unit=cents((Number(item.price)||0)+opts.reduce((n,x)=>n+(Number(x.price)||0),0)),baseUnitCents=item.menuParent?cents(item.menuBasePrice!=null?Number(item.menuBasePrice):Math.max(0,(Number(item.price)||0)-(Number(item.menuSupplementTotal)||0))):unit,quantity=Math.max(0,Math.floor(Number(item.quantity)||0));
  let assignments=Array.isArray(item.shareAllocations)?item.shareAllocations.filter(x=>x&&Number(x.quantity)>0&&Array.isArray(x.personIds)&&x.personIds.length):[];
  if(!assignments.length&&Array.isArray(item.sharePersonIds)&&item.sharePersonIds.length>1)assignments=[{id:"legacy-share",quantity,personIds:item.sharePersonIds.map(String)}];
  const assignedQty=Math.min(quantity,assignments.reduce((n,x)=>n+Math.max(0,Math.floor(Number(x.quantity)||0)),0));
  let assignedSoFar=0;const seenAllocationIds=new Set();
  assignments.forEach((assignment,ai)=>{
   const allocationId=String(assignment.id||ai);
   // Allocation IDs are the stable identity used by payment history. If a
   // malformed order repeats one, ignore the duplicate instead of counting
   // the same physical units twice or applying the same paid history twice.
   if(seenAllocationIds.has(allocationId))return;
   seenAllocationIds.add(allocationId);
   const requested=Math.max(0,Math.floor(Number(assignment.quantity)||0));
   const qty=Math.min(requested,Math.max(0,quantity-assignedSoFar));
   const people=[...new Set(assignment.personIds.map(String).filter(Boolean))];
   if(qty<=0||!people.length)return;
   assignedSoFar+=qty;
   people.forEach((personId,pi)=>{
    const shareUnit=people.length===1?unit:Math.floor(unit/people.length)+(pi<unit%people.length?1:0),key=[o.id,index,allocationId,personId].join("|"),g={key,productId:item.productId||null,name:item.name||"Article",cuisson:item.cuisson||"",options:opts,unitCents:shareUnit,baseUnitCents,quantity:qty,paidQuantity:0,sources:[],menuParent:Boolean(item.menuParent),menuSelections:item.menuSelections||[],personId,sharePersonId:personId};
    g.sources.push({orderId:String(o.id),lineIndex:index,quantity:qty,unitCents:shareUnit,personId,sharePersonId:personId,allocationId,physicalQuantity:quantity,physicalUnitCents:unit});groups.set(key,g);
   });
  });
  const freeQty=Math.max(0,quantity-assignedSoFar);if(freeQty){const personId=String(item.personId||""),key=[o.id,index,"unassigned",personId].join("|"),g={key,productId:item.productId||null,name:item.name||"Article",cuisson:item.cuisson||"",options:opts,unitCents:unit,baseUnitCents,quantity:freeQty,paidQuantity:0,sources:[],menuParent:Boolean(item.menuParent),menuSelections:item.menuSelections||[],personId,sharePersonId:""};g.sources.push({orderId:String(o.id),lineIndex:index,quantity:freeQty,unitCents:unit,personId,sharePersonId:"",allocationId:"",physicalQuantity:quantity,physicalUnitCents:unit});groups.set(key,g);}
 }));
 groups.forEach(g=>{g.paidQuantity=0;g.sources.forEach(src=>{
  const rawPaid=paidByAllocation.get(JSON.stringify([src.orderId,src.lineIndex,String(src.sharePersonId||""),String(src.allocationId||"")]))||0;
  // Historical or malformed allocations must never mark more units paid than
  // exist on this source line; cap each source independently before totals.
  src.paidQuantity=Math.min(src.quantity,Math.max(0,Math.floor(rawPaid)));
  g.paidQuantity+=src.paidQuantity;
 });g.remainingQuantity=Math.max(0,g.quantity-g.paidQuantity);g.grossCents=g.quantity*g.unitCents;g.remainingCents=g.remainingQuantity*g.unitCents;});
 return [...groups.values()];
}
function totals(s,p,includeClosed=false){const data=paymentData(s),lines=paymentLines(s,p,includeClosed),subtotal=lines.reduce((n,x)=>n+x.grossCents,0),rawDiscount=Number(data.discountCents),discount=Math.min(subtotal,Number.isFinite(rawDiscount)&&rawDiscount>0?Math.floor(rawDiscount):0),paid=data.transactions.reduce((n,t)=>n+paymentRecordedAmountCents(t),0),total=Math.max(0,subtotal-discount);return {lines,subtotalCents:subtotal,discountCents:discount,paidCents:paid,dueCents:Math.max(0,total-paid)};}
function orderRows(s,p){const rows=[];(s.items||[]).forEach((x,i)=>rows.push({kind:"draft",index:i,line:x}));ordersFor(s,p).forEach(o=>(o.items||[]).forEach(x=>rows.push({kind:"sent",order:o,line:x})));return rows;}
function write(p,stockReason="ajustement",employeeName=""){
 const map=p.employeePadSessionsByEmployee||{};
 const previous=(()=>{try{return JSON.parse(localStorage.getItem(KEY)||"{}")||{};}catch(error){return {};}})();
 const oldStock=new Map((Array.isArray(previous.stockProducts)?previous.stockProducts:[]).filter(item=>item&&item.id).map(item=>[String(item.id),item]));
 const movements=Array.isArray(p.stockMovements)?p.stockMovements:(Array.isArray(previous.stockMovements)?previous.stockMovements:[]);
 const at=new Date().toISOString(),changes=[];
 (Array.isArray(p.stockProducts)?p.stockProducts:[]).forEach(product=>{
  const before=oldStock.get(String(product.id));if(!before)return;
  const delta=Number(product.quantity||0)-Number(before.quantity||0);
  if(!Number.isFinite(delta)||Math.abs(delta)<0.0000001)return;
  // Les écritures Admin des tables (consommations et retours) doivent aussi
  // horodater le stock, sinon le merge cloud du PAD peut les ignorer.
  product.updatedAt=at;
  const resolvedReason=stockReason==="consommation_commande"&&delta>0?"retour_commande":String(stockReason||"ajustement");
  changes.push({id:"stock-movement-"+Date.now().toString(36)+Math.random().toString(36).slice(2,8),productId:String(product.id),productName:String(product.name||before.name||"Article"),quantityChange:Number(delta.toFixed(6)),unit:String(product.unit||before.unit||"unité"),reason:resolvedReason,createdAt:at,employeeName:String(employeeName||"Administration"),source:"admin"});
 });
 p.stockMovements=[...movements,...changes].slice(-5000);
 p.employeePadSessions={...(p.employeePadSessions||{}),activeTables:Object.values(map).flatMap(x=>Array.isArray(x?.activeTables)?x.activeTables:[]),completedOrders:Object.values(map).flatMap(x=>Array.isArray(x?.completedOrders)?x.completedOrders:[]),updatedAt:at};
 localStorage.setItem(KEY,JSON.stringify(p));
 if(window.AtlasCloud?.isReady())window.AtlasCloud.queueSave(p);
 window.dispatchEvent(new CustomEvent("atlasadmin:tables-updated"));
}

async function writeAndConfirm(p,stockReason="ajustement",employeeName=""){
 const before=localStorage.getItem(KEY),previousState=read();
 write(p,stockReason,employeeName);
 if(!window.AtlasCloud?.isReady?.())return true;
 let confirmed=false;
 try{confirmed=await window.AtlasCloud.flush()===true;}
 catch(error){console.error("Confirmation cloud de clôture impossible :",error);}
 if(confirmed)return true;
 try{
  if(before===null)localStorage.removeItem(KEY);else localStorage.setItem(KEY,before);
  window.AtlasCloud.queueSave(previousState);
  try{await window.AtlasCloud.flush();}catch(rollbackError){console.error("Rollback cloud de clôture impossible :",rollbackError);}
 }catch(error){console.error("Restauration locale après clôture impossible :",error);}
 alert("Le cloud n'a pas confirmé la clôture. L'état précédent a été restauré ; actualise les tables avant de réessayer.");
 return false;
}

function mergeAdminTableSessions(source,target,p){
 if(!source?.id||!target?.id||String(source.id)===String(target.id)){alert("Fusion impossible : les deux tables doivent être différentes et identifiables.");return null;}
 const ownerMap=p.employeePadSessionsByEmployee&&typeof p.employeePadSessionsByEmployee==="object"?p.employeePadSessionsByEmployee:{};
 const targetOwnerEntry=Object.entries(ownerMap).find(([,entry])=>Array.isArray(entry?.activeTables)&&entry.activeTables.some(item=>String(item?.id)===String(target.id)));
 const legacyTargetIndex=Array.isArray(p.employeePadSessions?.activeTables)?p.employeePadSessions.activeTables.findIndex(item=>String(item?.id)===String(target.id)):-1;
 if(!targetOwnerEntry&&legacyTargetIndex<0){alert("Fusion impossible : la table de destination n'est plus enregistrée. Actualise les tables.");return null;}
 const targetIdentity={id:target.id,tableName:target.tableName,floorTableId:target.floorTableId,ownerInviteId:target.ownerInviteId,employeeSessionKey:target.employeeSessionKey,employeeName:target.employeeName};
 const sourceOrders=Array.isArray(source.sentOrders)?source.sentOrders:[];
 const targetOrders=Array.isArray(target.sentOrders)?target.sentOrders:[];
 const sourceIds=new Set(sourceOrders.map(o=>String(o?.id||"")).filter(Boolean));
 const sourceName=String(source.tableName||"").toLocaleLowerCase("fr-FR").trim();
 const globalSourceOrders=(Array.isArray(p.serviceOrders)?p.serviceOrders:[]).filter(o=>o&&o.source==="employee-pad"&&(
   String(o.employeeSessionId||"")===String(source.id)||sourceIds.has(String(o.id||""))||
   (!o.employeeSessionId&&String(o.tableName||"").toLocaleLowerCase("fr-FR").trim()===sourceName)
 ));
 const usedOrderIds=new Set(targetOrders.map(o=>String(o?.id||"")).filter(Boolean));
 const incoming=[];[...sourceOrders,...globalSourceOrders].forEach(o=>{if(!o)return;const orderId=String(o.id||"");if(orderId&&usedOrderIds.has(orderId))return;if(orderId)usedOrderIds.add(orderId);incoming.push({...o,employeeSessionId:target.id,tableName:target.tableName});});
 target.sentOrders=[...targetOrders,...incoming];
 p.serviceOrders=(Array.isArray(p.serviceOrders)?p.serviceOrders:[]).map(o=>o&&(
   String(o.employeeSessionId||"")===String(source.id)||sourceIds.has(String(o.id||""))||
   (!o.employeeSessionId&&String(o.tableName||"").toLocaleLowerCase("fr-FR").trim()===sourceName)
 )?{...o,employeeSessionId:target.id,tableName:target.tableName}:o);
 const targetIdentityId=target.id;
 target.items=[...(Array.isArray(target.items)?target.items:[]),...(Array.isArray(source.items)?source.items:[])];
 const td=paymentData(target),sd=paymentData(source);
 const usedTxIds=new Set(td.transactions.map(t=>String(t.id||"")).filter(Boolean));
 const remap=new Map();
 const incomingTx=[],seenSourceTxIds=new Set();
 sd.transactions.forEach(t=>{
   if(!t)return;
   const sourceTxId=String(t.id||"");
   if(sourceTxId&&seenSourceTxIds.has(sourceTxId))return;
   if(sourceTxId)seenSourceTxIds.add(sourceTxId);
   const z={...t};
   if(sourceTxId&&usedTxIds.has(sourceTxId)){let next="";do{next=sourceTxId+"-merge-"+Math.random().toString(36).slice(2,10);}while(usedTxIds.has(next));z.id=next;remap.set(sourceTxId,next);}
   if(z.id)usedTxIds.add(String(z.id));
   incomingTx.push(z);
 });
 incomingTx.forEach(t=>{t.creditUses=(t.creditUses||[]).map(use=>remap.has(String(use.transactionId||""))?{...use,transactionId:remap.get(String(use.transactionId))}:use);});
 td.transactions=[...td.transactions,...incomingTx];
 td.discountCents=Math.max(0,Number(td.discountCents)||0)+Math.max(0,Number(sd.discountCents)||0);
 td.notes=[...(Array.isArray(td.notes)?td.notes:[]),...(Array.isArray(sd.notes)?sd.notes:[])];
 td.creditUses=[...(td.creditUses||[]),...(sd.creditUses||[]).map(u=>remap.has(String(u.transactionId||""))?{...u,transactionId:remap.get(String(u.transactionId))}:u)];
 target.paymentData=td;
 target.guests=Math.max(0,Number(target.guests)||0)+Math.max(0,Number(source.guests)||0);
 target.notes=[String(target.notes||"").trim(),String(source.notes||"").trim()].filter(Boolean).join("\n");
 Object.assign(target,targetIdentity);target.updatedAt=new Date().toISOString();
 const map=p.employeePadSessionsByEmployee&&typeof p.employeePadSessionsByEmployee==="object"?p.employeePadSessionsByEmployee:{};
 Object.values(map).forEach(entry=>{
   if(Array.isArray(entry?.activeTables))entry.activeTables=entry.activeTables.filter(item=>String(item?.id)!==String(source.id));
 });
 if(Array.isArray(p.employeePadSessions?.activeTables))p.employeePadSessions.activeTables=p.employeePadSessions.activeTables.filter(item=>String(item?.id)!==String(source.id));
 if(targetOwnerEntry){
   const [ownerId,entry]=targetOwnerEntry;
   const index=entry.activeTables.findIndex(item=>String(item?.id)===String(target.id));
   entry.activeTables[index]={...target,ownerInviteId:ownerId};
 }else if(legacyTargetIndex>=0){
   p.employeePadSessions.activeTables[legacyTargetIndex]={...target};
 }
 if(p.activeTableLocks&&typeof p.activeTableLocks==="object")Object.keys(p.activeTableLocks).forEach(key=>{const lock=p.activeTableLocks[key];if(lock&&String(lock.sessionId||"")===String(source.id))delete p.activeTableLocks[key];});
 if(source.floorTableId&&p.floorPlanTableStates&&typeof p.floorPlanTableStates==="object")p.floorPlanTableStates[source.floorTableId]=false;
 return target;
}

function persist(s,mutate){
 const p=read(),map=p.employeePadSessionsByEmployee||{},owner=String(s.ownerInviteId||s.employeeSessionKey||"");
 if(!owner||!map[owner]||!Array.isArray(map[owner].activeTables)){alert("Le propriétaire de cette table n'est plus disponible. Actualise les tables.");return false;}
 const entry=map[owner],i=entry.activeTables.findIndex(x=>String(x.id)===String(s.id));
 if(i<0){alert("Cette table a été clôturée ou modifiée sur un autre appareil. Actualise.");return false;}
 // Le serveur compare les versions par table : une mutation Admin doit donc
 // porter un updatedAt neuf, pas celui du snapshot chargé à l'ouverture.
 const tableUpdatedAt=new Date().toISOString();
 s.updatedAt=tableUpdatedAt;
 entry.activeTables[i]={...s,updatedAt:tableUpdatedAt};entry.updatedAt=tableUpdatedAt;map[owner]=entry;p.employeePadSessionsByEmployee=map;
 if(mutate)mutate(p);write(p,"consommation_commande",s.employeeName||"Administration");return true;
}

async function persistAndConfirm(s,mutate){
 const before=localStorage.getItem(KEY),previousState=read();
 if(!persist(s,mutate))return false;
 if(!window.AtlasCloud?.isReady?.())return true;
 let confirmed=false;
 try{confirmed=await window.AtlasCloud.flush()===true;}
 catch(error){console.error("Confirmation cloud de la caisse impossible :",error);}
 if(confirmed)return true;
 try{
  if(before===null)localStorage.removeItem(KEY);else localStorage.setItem(KEY,before);
  window.AtlasCloud.queueSave(previousState);
  try{await window.AtlasCloud.flush();}catch(rollbackError){console.error("Rollback cloud de la caisse impossible :",rollbackError);}
 }catch(rollbackError){console.error("Restauration locale de la caisse impossible :",rollbackError);}
 alert("Le cloud n'a pas confirmé cette modification. L'état précédent a été restauré ; vérifie la synchronisation avant de recommencer.");
 return false;
}

const ADMIN_READY_ALERT_DELAY_MS=60*1000;
function adminScreenName(station,p){return (p?.productionScreens||[]).find(screen=>String(screen.id)===String(station))?.name||({bar:"Bar",cuisine:"Cuisine"}[station]||String(station));}
function adminOrderStationKeys(order){return [...new Set((order?.items||[]).flatMap(item=>Array.isArray(item.stationIds)&&item.stationIds.length?item.stationIds:(item.station&&item.station!=="none"?[item.station]:[])).map(String))];}
function adminElapsed(ms){const total=Math.max(0,Math.floor(ms/1000)),pad=n=>String(n).padStart(2,"0"),hours=Math.floor(total/3600),minutes=Math.floor(total/60)%60,seconds=total%60;return hours>0?hours+":"+pad(minutes)+":"+pad(seconds):pad(Math.floor(total/60))+":"+pad(seconds);}
function adminStationTimerData(order,station){
 const status=order.stationStatus?.[station]||"none",sentValue=order.stationReceivedAt?.[station]||order.serverSentAt||order.createdAt,sentAt=Date.parse(sentValue),completedValue=order.stationCompletedAt?.[station]||order.updatedAt||sentValue,completedAt=Date.parse(completedValue),ackAt=Date.parse(order.stationAcknowledgedAt?.[station]||""),start=status==="done"&&Number.isFinite(completedAt)?completedAt:(Number.isFinite(sentAt)?sentAt:Date.now());
 return {status,start,stop:Number.isFinite(ackAt)?ackAt:Date.now(),finished:Number.isFinite(ackAt),ready:status==="done"&&!Number.isFinite(ackAt)};
}
function createAdminStationTimer(order,station,compact=false){
 const data=adminStationTimerData(order,station),label=adminScreenName(station,read());
 const row=document.createElement(compact?"span":"div");row.className="pad-station-timer-row pad-station-timer-"+station+(compact?" compact":"");
 const name=document.createElement("span");name.className="pad-station-timer-label";name.textContent=label+" · "+(data.status==="done"?"Prête depuis":"Temps de préparation");
 const timer=document.createElement("strong");timer.className="pad-order-elapsed pad-order-elapsed-"+station;timer.dataset.adminOrderTimer="true";timer.dataset.startTime=String(data.start);timer.dataset.stopTime=String(data.stop);timer.dataset.finished=String(data.finished);timer.dataset.readyUnacknowledged=String(data.ready);timer.dataset.station=station;timer.dataset.orderId=String(order.id||"");timer.textContent=adminElapsed(data.stop-data.start);
 row.append(name,timer);return row;
}
function getAdminOrderStations(orders){return [...new Set((orders||[]).flatMap(adminOrderStationKeys))].filter(station=>(orders||[]).some(order=>(order.stationStatus?.[station]||"none")!=="none"&&!order.stationAcknowledgedAt?.[station]));}
function adminOrderOverdue(order,station,now=Date.now()){if(order.stationStatus?.[station]!=="done"||order.stationAcknowledgedAt?.[station])return false;const value=order.stationCompletedAt?.[station]||order.updatedAt||order.createdAt,at=Date.parse(value);return Number.isFinite(at)&&now-at>=ADMIN_READY_ALERT_DELAY_MS;}
async function acknowledgeAdminOrderStation(orderId,station){
 const p=read(),shared=Array.isArray(p.serviceOrders)?p.serviceOrders:[],map=p.employeePadSessionsByEmployee||{},matches=[];
 shared.forEach(order=>{if(order&&String(order.id)===String(orderId))matches.push(order);});
 Object.values(map).forEach(entry=>(Array.isArray(entry?.activeTables)?entry.activeTables:[]).forEach(session=>(Array.isArray(session?.sentOrders)?session.sentOrders:[]).forEach(order=>{if(order&&String(order.id)===String(orderId))matches.push(order);})));
 const eligible=matches.filter(order=>order.stationStatus?.[station]==="done"&&!order.stationAcknowledgedAt?.[station]);
 if(!eligible.length)return;
 const now=new Date().toISOString();
 eligible.forEach(order=>{order.stationAcknowledgedAt={...(order.stationAcknowledgedAt||{}),[station]:now};order.updatedAt=now;});
 if(await writeAndConfirm(p)){render();}
}
function renderAdminOrderStationStatus(host,order){
 const wrap=document.createElement("div");wrap.className="pad-order-stations admin-order-stations";
 adminOrderStationKeys(order).forEach(station=>{
  const status=order.stationStatus?.[station]||"none";if(status==="none"||order.stationAcknowledgedAt?.[station])return;
  const label=adminScreenName(station,read()),overdue=adminOrderOverdue(order,station);
  const card=document.createElement("div");card.className="pad-order-station-card pad-station-card-"+station+(status==="done"?" pad-ready-"+station:"")+(overdue?" pad-overdue":"");
  const state=document.createElement("strong");state.className="pad-ready-label";state.textContent=status==="done"?(overdue?label+" · À RÉCUPÉRER":label+" prêt · en attente d’envoi"):label+" · en préparation";
  card.append(state,createAdminStationTimer(order,station));
  if(status==="done"){const ack=document.createElement("button");ack.type="button";ack.className="pad-acknowledge-button";ack.textContent="Commande envoyée";ack.addEventListener("click",async()=>{ack.disabled=true;await acknowledgeAdminOrderStation(order.id,station);if(ack.isConnected)ack.disabled=false;});card.append(ack);}
  wrap.append(card);
 });
 if(wrap.childElementCount)host.append(wrap);
}
const adminAlertedOrderStations=new Set();
let adminAudioContext=null,adminBellPending=false;
function unlockAdminAudio(){
 try{const AudioContextClass=window.AudioContext||window.webkitAudioContext;if(!AudioContextClass)return;if(!adminAudioContext)adminAudioContext=new AudioContextClass();if(adminAudioContext.state==="suspended")adminAudioContext.resume();if(adminBellPending)playAdminAlertBell();}catch(error){}
}
function playAdminAlertBell(){
 const context=adminAudioContext;if(!context||context.state!=="running"){adminBellPending=true;return false;}
 try{const now=context.currentTime,envelope=context.createGain();envelope.gain.setValueAtTime(.0001,now);envelope.gain.exponentialRampToValueAtTime(.16,now+.018);envelope.gain.exponentialRampToValueAtTime(.0001,now+.95);envelope.connect(context.destination);
 [[880,.72],[1320,.27],[1760,.12]].forEach(([frequency,volume])=>{const oscillator=context.createOscillator(),partial=context.createGain();oscillator.type="sine";oscillator.frequency.setValueAtTime(frequency,now);partial.gain.setValueAtTime(volume,now);oscillator.connect(partial);partial.connect(envelope);oscillator.start(now);oscillator.stop(now+1);});adminBellPending=false;return true;}catch(error){adminBellPending=true;return false;}
}
function updateAdminOrderTimers(){
 const now=Date.now(),liveAlerts=new Set();let hasNewAlert=false;
 document.querySelectorAll("[data-admin-order-timer]").forEach(timer=>{
  const start=Number(timer.dataset.startTime),stop=timer.dataset.finished==="true"?Number(timer.dataset.stopTime):now;
  if(Number.isFinite(start)&&Number.isFinite(stop))timer.textContent=adminElapsed(stop-start);
  const overdue=timer.dataset.readyUnacknowledged==="true"&&Number.isFinite(start)&&now-start>=ADMIN_READY_ALERT_DELAY_MS;
  timer.classList.toggle("pad-overdue",overdue);timer.closest(".pad-station-timer-row")?.classList.toggle("pad-overdue",overdue);
  const card=timer.closest(".pad-order-station-card");if(card){card.classList.toggle("pad-overdue",overdue);const label=card.querySelector(".pad-ready-label");if(label&&overdue)label.textContent=adminScreenName(timer.dataset.station,read())+" · À RÉCUPÉRER";else if(label&&timer.dataset.readyUnacknowledged==="true")label.textContent=adminScreenName(timer.dataset.station,read())+" prêt · en attente d’envoi";}
 });
 const allOrders=window.__atlasAdminTableOrders||{};
 Object.entries(allOrders).forEach(([id,orders])=>{
  const overdueOrders=orders.flatMap(order=>getAdminOrderStations([order]).filter(station=>adminOrderOverdue(order,station,now)).map(station=>({order,station})));
  const overdueStations=[...new Set(overdueOrders.map(x=>x.station))],ready=getAdminOrderStations(orders).filter(station=>orders.some(o=>o.stationStatus?.[station]==="done"&&!o.stationAcknowledgedAt?.[station]));
  overdueOrders.forEach(({order,station})=>{const key=String(order.id)+"::"+station;liveAlerts.add(key);if(!adminAlertedOrderStations.has(key)){adminAlertedOrderStations.add(key);hasNewAlert=true;}});
  document.querySelectorAll("[data-admin-table-orders]").forEach(card=>{if(card.dataset.adminTableOrders!==id)return;card.classList.toggle("pad-table-overdue",overdueStations.length>0);card.classList.toggle("pad-table-ready",ready.length>0);card.classList.toggle("pad-ready-bar",ready.includes("bar"));card.classList.toggle("pad-ready-cuisine",ready.includes("cuisine"));const label=card.querySelector("[data-admin-table-status]");if(label)label.textContent=overdueStations.length?"À RÉCUPÉRER · "+overdueStations.map(x=>adminScreenName(x,p).toLocaleUpperCase("fr-FR")).join(" · "):ready.map(x=>adminScreenName(x,p).toLocaleUpperCase("fr-FR")+" PRÊT").join(" · ")||"OUVERTE";});
  document.querySelectorAll("[data-admin-session-heading]").forEach(header=>{if(header.dataset.adminSessionHeading===id){header.classList.toggle("pad-table-overdue",overdueStations.length>0);header.classList.toggle("pad-table-ready",ready.length>0);header.classList.toggle("pad-ready-bar",ready.includes("bar"));header.classList.toggle("pad-ready-cuisine",ready.includes("cuisine"));}});
 });
 for(const key of adminAlertedOrderStations)if(!liveAlerts.has(key))adminAlertedOrderStations.delete(key);
 if(hasNewAlert&&document.visibilityState==="visible"){playAdminAlertBell();try{if(typeof navigator!=="undefined"&&typeof navigator.vibrate==="function")navigator.vibrate([240,120,240]);}catch(error){}}
}
function localDateKey(value){const date=new Date(value||Date.now());if(Number.isNaN(date.getTime()))return "";return [date.getFullYear(),String(date.getMonth()+1).padStart(2,"0"),String(date.getDate()).padStart(2,"0")].join("-");}
function tableHistoryForDate(p,dateKey){
 const map=p.employeePadSessionsByEmployee&&typeof p.employeePadSessionsByEmployee==="object"?p.employeePadSessionsByEmployee:{},all=[],seen=new Set();
 Object.entries(map).forEach(([ownerId,entry])=>{
  const employee=entry.employee||p.employeeInvitations?.[ownerId]?.employee||{},employeeName=[employee.firstName,employee.lastName].filter(Boolean).join(" ")||"Employé";
  [...(Array.isArray(entry.completedOrders)?entry.completedOrders:[]),...(Array.isArray(entry.activeTables)?entry.activeTables:[])].forEach(session=>{
   if(!session?.id||seen.has(String(session.id)))return;
   if(localDateKey(session.openedAt||session.createdAt||session.closedAt)!==dateKey)return;
   seen.add(String(session.id));all.push({...session,ownerInviteId:ownerId,employeeName:session.employeeName||employeeName});
  });
 });
 [...(p.employeePadSessions?.completedOrders||[]),...(p.employeePadSessions?.activeTables||[])].forEach(session=>{
  if(!session?.id||seen.has(String(session.id)))return;
  if(localDateKey(session.openedAt||session.createdAt||session.closedAt)!==dateKey)return;
  seen.add(String(session.id));all.push({...session,ownerInviteId:String(session.ownerInviteId||session.employeeSessionKey||""),employeeName:session.employeeName||"Employé"});
 });
 return all.sort((a,b)=>new Date(a.openedAt||a.createdAt||0)-new Date(b.openedAt||b.createdAt||0));
}
function openTableHistory(){
 const overlay=document.createElement("div");overlay.className="admin-table-window-overlay admin-table-history-overlay";
 Object.assign(overlay.style,{position:"fixed",inset:"0",zIndex:"100000",background:"rgba(0,0,0,.68)",display:"flex",alignItems:"center",justifyContent:"center",padding:"14px",overflowY:"auto"});
 const modal=document.createElement("section");modal.className="admin-table-window admin-table-history-window";
 Object.assign(modal.style,{width:"min(100%,760px)",maxHeight:"92vh",overflowY:"auto",padding:"20px"});
 modal.setAttribute("role","dialog");modal.setAttribute("aria-modal","true");
 const head=document.createElement("div");head.className="admin-table-history-header";
 const title=document.createElement("div");title.append(Object.assign(document.createElement("p"),{className:"kicker",textContent:"ATLAS · TABLES"}),Object.assign(document.createElement("h2"),{textContent:"Historique des tables"}));
 head.append(title,makeButton("Fermer",()=>overlay.remove(),"small-button"));modal.appendChild(head);
 const dateLabel=document.createElement("label");dateLabel.className="admin-table-history-date-label";dateLabel.textContent="Date de service";
 const dateInput=document.createElement("input");dateInput.type="date";dateInput.value=localDateKey(new Date());dateInput.className="admin-table-history-date";dateInput.setAttribute("aria-label","Choisir la date de l'historique");dateLabel.appendChild(dateInput);modal.appendChild(dateLabel);
 const content=document.createElement("div");content.className="admin-table-history-results";modal.appendChild(content);
 function showHistory(){
  const p=read(),items=tableHistoryForDate(p,dateInput.value);content.innerHTML="";
  const labelDate=dateInput.value?new Date(dateInput.value+"T12:00:00").toLocaleDateString("fr-FR",{weekday:"long",day:"numeric",month:"long",year:"numeric"}):"";
  content.appendChild(Object.assign(document.createElement("p"),{className:"admin-table-history-count",textContent:items.length+" table(s) ouverte(s) "+(labelDate?"le "+labelDate:"")}));
  if(!items.length){content.appendChild(Object.assign(document.createElement("p"),{className:"empty-state",textContent:"Aucune table enregistrée pour cette date."}));return;}
  items.forEach(session=>{
   const card=document.createElement("article");card.className="admin-table-history-card";
   const opened=new Date(session.openedAt||session.createdAt||session.closedAt||Date.now()),closed=session.closedAt?new Date(session.closedAt):null,calc=totals(session,p,true);
   const top=document.createElement("div");top.className="admin-table-history-entry";
   const left=document.createElement("div");left.append(Object.assign(document.createElement("strong"),{textContent:"Table "+String(session.tableName||"—")}),Object.assign(document.createElement("small"),{textContent:opened.toLocaleTimeString("fr-FR",{hour:"2-digit",minute:"2-digit"})+" · "+String(session.guests||0)+" couverts · "+String(session.employeeName||"Équipe")}));
   const right=document.createElement("div");right.append(Object.assign(document.createElement("strong"),{textContent:money(calc.totalCents)}),Object.assign(document.createElement("small"),{textContent:closed?"Clôturée à "+closed.toLocaleTimeString("fr-FR",{hour:"2-digit",minute:"2-digit"}):"Encore ouverte"}));
   top.append(left,right);card.appendChild(top);
   const actions=document.createElement("div");actions.className="admin-table-history-actions";
   actions.append(makeButton("Réimprimer l’addition",()=>{overlay.remove();openTableAddition(session,"admin",true);},"button button-secondary"));
   actions.append(makeButton("Créer une note",()=>{overlay.remove();openTableNotes(session,"admin",true);},"button button-primary"));
   card.appendChild(actions);content.appendChild(card);
  });
 }
 dateInput.addEventListener("change",showHistory);showHistory();
 overlay.appendChild(modal);overlay.addEventListener("click",event=>{if(event.target===overlay)overlay.remove();});document.body.appendChild(overlay);
 const onKey=event=>{if(event.key==="Escape"){overlay.remove();document.removeEventListener("keydown",onKey);}};document.addEventListener("keydown",onKey);
}
function render(){
 const root=$("adminTablesRoot");if(!root)return;
 // Garder les trois positions de défilement avant de reconstruire les éléments.
 const pageScroll=window.scrollY||document.documentElement.scrollTop||0;
 const previousOverlay=document.querySelector(".admin-table-window-overlay");
 const overlayScroll=previousOverlay?.scrollTop||0;
 const bodyScroll=previousOverlay?.querySelector(".admin-table-window-body")?.scrollTop||0;
 const {p,all,session}=current();root.innerHTML="";
 const toolbar=document.createElement("div");toolbar.className="admin-tables-toolbar";
 toolbar.appendChild(makeButton("Historique",openTableHistory,"button button-secondary admin-table-history-button"));root.appendChild(toolbar);
 const covers=all.reduce((n,s)=>n+Math.max(0,Number(s.guests)||0),0);
 const summary=document.createElement("section");summary.className="admin-tables-summary";
 summary.innerHTML='<div><strong>'+all.length+' '+(all.length>1?'tables ouvertes':'table ouverte')+'</strong><span>'+covers+' '+(covers>1?'couverts':'couvert')+'</span></div>';root.appendChild(summary);
 if(!all.length){const empty=document.createElement("div");empty.className="admin-tables-empty";empty.textContent="Aucune table ouverte pour le moment.";root.appendChild(empty);}
 else{
  const list=document.createElement("div");list.className="admin-tables-list";
  window.__atlasAdminTableOrders={};root.appendChild(list);all.forEach(session=>{const card=document.createElement("button");card.type="button";card.className="admin-live-table-card";card.dataset.adminTableOrders=String(session.id);card.onclick=event=>{event.preventDefault();event.stopPropagation();selectedId=String(session.id);try{openTableWindow(session,p);}catch(error){console.error("Atlas Admin: ouverture directe de la table impossible",session.id,error);}};list.appendChild(card);const title=esc(session.tableName||"—"),guests=esc(session.guests||0),owner=esc(session.employeeName||"Équipe");card.innerHTML='<strong class="admin-table-tile-name">'+title+'</strong><span class="admin-table-tile-covers">'+guests+' couverts</span><span class="admin-table-tile-owner">'+owner+'</span><span class="admin-table-tile-status" data-admin-table-status="true">OUVERTE</span><span class="admin-table-tile-timers"></span><span class="admin-table-tile-total"></span>';try{const orders=ordersFor(session,p);window.__atlasAdminTableOrders[String(session.id)]=orders;const totalsData=totals(session,p),rows=orderRows(session,p),active=getAdminOrderStations(orders),ready=active.filter(station=>orders.some(order=>order.stationStatus?.[station]==="done"&&!order.stationAcknowledgedAt?.[station]));const overdue=ready.some(station=>orders.some(order=>adminOrderOverdue(order,station)));if(ready.length)card.classList.add("pad-table-ready",...ready.map(value=>"pad-ready-"+value));if(overdue)card.classList.add("pad-table-overdue");card.querySelector('[data-admin-table-status="true"]').textContent=ready.length?ready.map(value=>value==="bar"?"BAR PRÊT":"CUISINE PRÊTE").join(" · "):"OUVERTE";card.querySelector(".admin-table-tile-total").textContent=money(totalsData.totalCents)+" · "+rows.length+" ligne(s)";const timers=card.querySelector(".admin-table-tile-timers");orders.forEach(order=>(Array.isArray(order.items)?order.items:[]).length&&adminOrderStationKeys(order).forEach(station=>{if((order.stationStatus?.[station]||"none")==="none"||order.stationAcknowledgedAt?.[station])return;timers.append(createAdminStationTimer(order,station,true));}));}catch(error){console.error("Atlas Admin: affichage de la table impossible",session.id,error);card.querySelector(".admin-table-tile-total").textContent="Ouvrir la table";}});
 }
 if(session){
  openTableWindow(session,p);
  const nextOverlay=document.querySelector(".admin-table-window-overlay");
  const nextBody=nextOverlay?.querySelector(".admin-table-window-body");
  if(nextOverlay)nextOverlay.scrollTop=overlayScroll;
  if(nextBody)nextBody.scrollTop=bodyScroll;
 }
 // Restaurer immédiatement puis après le rendu, pour neutraliser le scroll automatique du focus.
 window.scrollTo(0,pageScroll);
 if(typeof window.requestAnimationFrame==="function")window.requestAnimationFrame(()=>window.scrollTo(0,pageScroll));
}
function closeTableWindow(){document.querySelector(".admin-table-window-overlay")?.remove();selectedId="";catalogSelection=["",""];releaseAdminTableLock();render();}
async function openTableWindow(session,p){
 if(!await acquireAdminTableLock(session))return;
 document.querySelector(".admin-table-window-overlay")?.remove();
 const overlay=document.createElement("div");overlay.className="admin-table-window-overlay admin-table-pad-overlay";
 const modal=document.createElement("section");modal.className="admin-table-window admin-table-pad-window";modal.setAttribute("role","dialog");modal.setAttribute("aria-modal","true");
 const body=document.createElement("div");body.className="admin-table-window-body";modal.appendChild(body);overlay.appendChild(modal);
 // Afficher immédiatement la fenêtre : une erreur dans une donnée secondaire ne doit jamais rendre la table inouvrable.
 document.body.appendChild(overlay);
 try{renderDetail(body,session,p);}
 catch(error){
  console.error("Atlas Admin: impossible de rendre le contenu de la table",session?.id,error);
  const fallback=document.createElement("section");fallback.className="card";fallback.appendChild(Object.assign(document.createElement("h2"),{textContent:"Table "+String(session?.tableName||"—")}));
  fallback.appendChild(Object.assign(document.createElement("p"),{textContent:"La table est bien ouverte, mais son affichage a rencontré une erreur technique."}));const diagnostic=Object.assign(document.createElement("pre"),{className:"admin-table-render-diagnostic",textContent:(error?.name||"Erreur")+(error?.message?": "+error.message:"")+(error?.stack?"\n"+String(error.stack).split("\n").slice(1,3).join("\n"):"")});diagnostic.style.cssText="white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px;color:#ffb4b4;background:#111827;padding:10px;border-radius:8px;";fallback.appendChild(diagnostic);
  const back=document.createElement("button");back.type="button";back.className="small-button";back.textContent="← Retour aux tables";back.onclick=closeTableWindow;fallback.appendChild(back);body.appendChild(fallback);
 }
 overlay.addEventListener("click",event=>{if(event.target===overlay)closeTableWindow();});
 const onKey=event=>{if(event.key==="Escape"){closeTableWindow();document.removeEventListener("keydown",onKey);}};document.addEventListener("keydown",onKey);
}function openAdminSentItemCancellation(sessionId,orderId,itemIndex){
 const latest=current(),session=latest.all.find(item=>String(item.id)===String(sessionId));
 const order=session&&(session.sentOrders||[]).find(item=>String(item.id)===String(orderId));
 const line=order?.items?.[itemIndex];
 if(!session||!order||!line||line.menuChild){alert("Cet article n'est plus disponible. Actualise la table.");return;}
 const already=Math.max(0,Number(line.cancelledQuantity)||0),available=Math.max(0,(Number(line.originalQuantity)||Number(line.quantity)||0)-already);
 if(available<=0){alert("Cet article est déjà entièrement annulé.");return;}
 const overlay=document.createElement("div"),modal=document.createElement("section");
 overlay.className="product-options-overlay admin-table-product-options-overlay";modal.className="product-options-modal";
 modal.setAttribute("role","dialog");modal.setAttribute("aria-modal","true");
 modal.append(Object.assign(document.createElement("p"),{className:"kicker",textContent:"ANNULATION ADMINISTRATEUR"}),Object.assign(document.createElement("h2"),{textContent:"Annuler "+(line.name||"l'article")}));
 modal.appendChild(Object.assign(document.createElement("p"),{className:"product-help",textContent:"Table "+String(session.tableName||"—")+" · Envoyé par "+String(order.employeeName||session.employeeName||"Équipe")+". L'annulation restera dans l'historique."}));
 const field=(labelText,control)=>{const label=document.createElement("label");label.className="product-option-group";label.append(Object.assign(document.createElement("span"),{textContent:labelText}),control);modal.appendChild(label);};
 const quantity=document.createElement("input");quantity.type="number";quantity.min="1";quantity.max=String(available);quantity.step="1";quantity.value=String(available);quantity.className="admin-cancel-quantity";field("Quantité à annuler (sur "+available+")",quantity);
 const reasons=[["casse","Casse"],["peremption","Produit périmé"],["produit_endommage","Produit abîmé / inutilisable"],["erreur_preparation","Erreur de préparation"],["perte_disparition","Perte / disparition"],["gaspillage","Gaspillage"],["autre","Autre"]];
 const reason=document.createElement("select");reason.className="admin-cancel-reason";reasons.forEach(([value,label])=>{const option=document.createElement("option");option.value=value;option.textContent=label;reason.appendChild(option);});field("Motif",reason);
 const restoreLabel=document.createElement("label");restoreLabel.className="product-option-choice";const restore=document.createElement("input");restore.type="checkbox";restore.checked=false;const restoreText=document.createElement("span");restoreText.textContent="Remettre les articles et leurs composants dans les stocks";restoreLabel.append(restore,restoreText);modal.appendChild(restoreLabel);
 const comment=document.createElement("textarea");comment.rows=3;comment.placeholder="Précision facultative…";comment.className="admin-cancel-comment";field("Commentaire (facultatif)",comment);
 const syncDefault=()=>{restore.checked=reason.value==="erreur_preparation";};reason.addEventListener("change",syncDefault);syncDefault();
 const actions=document.createElement("div");actions.className="product-options-actions";
 const close=document.createElement("button");close.type="button";close.className="small-button";close.textContent="Annuler";close.onclick=()=>overlay.remove();
 const confirmButton=document.createElement("button");confirmButton.type="button";confirmButton.className="button button-primary";confirmButton.textContent="Confirmer l'annulation";
 confirmButton.onclick=async()=>{
  const qty=Number(quantity.value),why=reason.value;
  if(!Number.isInteger(qty)||qty<1||qty>available){alert("Choisis une quantité entière comprise entre 1 et "+available+".");return;}
  let fresh=current(),freshSession=fresh.all.find(item=>String(item.id)===String(sessionId)),freshOrder=freshSession&&(freshSession.sentOrders||[]).find(item=>String(item.id)===String(orderId)),freshLine=freshOrder?.items?.[itemIndex];
  if(!freshSession||!freshOrder||!freshLine||Math.max(0,Number(freshLine.quantity)||0)<qty){alert("La commande a changé sur un autre appareil. Actualise puis recommence.");return;}
  if(!await ensureAdminTableLock(freshSession))return;
  fresh=current();freshSession=fresh.all.find(item=>String(item.id)===String(sessionId));freshOrder=freshSession&&(freshSession.sentOrders||[]).find(item=>String(item.id)===String(orderId));freshLine=freshOrder?.items?.[itemIndex];
  if(!freshSession||!freshOrder||!freshLine||Math.max(0,Number(freshLine.quantity)||0)<qty){alert("La commande a changé pendant la prise du verrou. Actualise puis recommence.");return;}
  const activeAllocations=(Array.isArray(freshSession.paymentData?.transactions)?freshSession.paymentData.transactions:[])
    .filter(transaction=>!transaction?.voidedAt)
    .flatMap(transaction=>Array.isArray(transaction.allocations)?transaction.allocations:[]);
  const lineHasPayment=activeAllocations.some(allocation=>
    String(allocation?.orderId||"")===String(freshOrder.id)&&Number(allocation?.lineIndex)===Number(itemIndex)&&Number(allocation?.quantity)>0
  );
  if(lineHasPayment){
    alert("Cet article a déjà fait l'objet d'un encaissement. Annule d'abord le paiement correspondant dans l'historique des règlements, puis recommence l'annulation de l'article.");
    return;
  }
  const now=new Date().toISOString(),eventId="item-cancel-"+Date.now().toString(36)+"-"+Math.random().toString(36).slice(2,8),p=fresh.p;
  const stockDeltas=new Map(),addStock=(id,amount)=>{if(id&&Number.isFinite(amount)&&amount>0)stockDeltas.set(String(id),(stockDeltas.get(String(id))||0)+amount);};
  const source=(p.stockProducts||[]).find(product=>String(product.id)===String(freshLine.productId));
  if(restore.checked){
   const oldQty=Math.max(1,Number(freshLine.quantity)||1),ratio=qty/oldQty;
   const recordedMain=Array.isArray(freshLine.stockDeductions)?freshLine.stockDeductions:[];
   const recordedRecipe=Array.isArray(freshLine.recipeStockDeductions)?freshLine.recipeStockDeductions:[];
   if(freshLine.menuParent&&Array.isArray(freshLine.menuSelections)){
    let menuRestoreError="";
    freshLine.menuSelections.forEach(selection=>{
     if(Array.isArray(selection.stockDeductions)&&selection.stockDeductions.length){
      selection.stockDeductions.forEach(entry=>addStock(entry.stockProductId,Number(entry.quantity)*ratio));
      return;
     }
     const component=(p.stockProducts||[]).find(product=>String(product.id)===String(selection.productId));
     if(!component){menuRestoreError="Un composant du menu est introuvable. Annulation interrompue.";return;}
     const requirement=getAdminStockRequirement(component,qty,p);
     if(requirement?.product&&Number.isFinite(requirement.quantity)&&requirement.quantity>0)addStock(requirement.product.id,requirement.quantity);
     const recipeNeeds=getAdminRecipeNeeds(component,qty,p);
     if(Array.isArray(component.recipeIngredients)&&component.recipeIngredients.length&&!recipeNeeds){menuRestoreError="La recette du composant "+component.name+" est invalide. Annulation interrompue.";return;}
     if(recipeNeeds)for(const [stockId,amount] of recipeNeeds)addStock(stockId,amount);
     (selection.options||[]).forEach(option=>addStock(option.stockProductId,(Number(option.stockQuantity)||0)*qty));
    });
    if(menuRestoreError){alert(menuRestoreError);return;}
   }else if(freshLine.menuChild&&recordedMain.length){
    recordedMain.forEach(entry=>addStock(entry.stockProductId,Number(entry.quantity)*ratio));
   }else{
    if(recordedMain.length)recordedMain.forEach(entry=>addStock(entry.stockProductId,Number(entry.quantity)*ratio));
    else if(!recordedRecipe.length&&source){const requirement=getAdminStockRequirement(source,qty,p);if(requirement?.product&&Number(requirement.quantity)>0)addStock(requirement.product.id,requirement.quantity);}
    recordedRecipe.forEach(entry=>addStock(entry.stockProductId,Number(entry.quantity)*ratio));
    const tracked=Math.min(oldQty,Math.max(0,Number(freshLine.optionStockDeductedQuantity)||0));
    if(tracked>0)(freshLine.options||[]).forEach(option=>addStock(option.stockProductId,(Number(option.stockQuantity)||0)*Math.min(qty,tracked)/oldQty));
   }
   for(const [stockId,amount] of stockDeltas){const stock=(p.stockProducts||[]).find(product=>String(product.id)===stockId);if(!stock){alert("Un composant de stock lié à cet article est introuvable. Annulation interrompue.");return;}stock.quantity=Number(((Number(stock.quantity)||0)+amount).toFixed(6));stock.updatedAt=now;}
  }
  const unitCost=Math.max(0,Number(source?.purchasePriceHT)||0),amountCents=Math.round(unitCost*qty*100);
  const qtyBeforeCancel=Math.max(1,Number(freshLine.quantity)||1);
  freshLine.originalQuantity=Math.max(Number(freshLine.originalQuantity)||0,qtyBeforeCancel);
  freshLine.quantity=Number((qtyBeforeCancel-qty).toFixed(6));
  const remainingRatio=1-qty/qtyBeforeCancel;
  if(Array.isArray(freshLine.stockDeductions))freshLine.stockDeductions=freshLine.stockDeductions.map(entry=>({...entry,quantity:Number(((Number(entry.quantity)||0)*remainingRatio).toFixed(6))}));
  if(Array.isArray(freshLine.recipeStockDeductions))freshLine.recipeStockDeductions=freshLine.recipeStockDeductions.map(entry=>({...entry,quantity:Number(((Number(entry.quantity)||0)*remainingRatio).toFixed(6))}));
  if(Array.isArray(freshLine.menuSelections))freshLine.menuSelections=freshLine.menuSelections.map(selection=>({...selection,stockDeductions:Array.isArray(selection.stockDeductions)?selection.stockDeductions.map(entry=>({...entry,quantity:Number(((Number(entry.quantity)||0)*remainingRatio).toFixed(6))})):selection.stockDeductions}));
  freshLine.optionStockDeductedQuantity=Math.max(0,(Number(freshLine.optionStockDeductedQuantity)||0)-Math.min(qty,Number(freshLine.optionStockDeductedQuantity)||0));
  freshLine.cancelledQuantity=(Number(freshLine.cancelledQuantity)||0)+qty;
  freshLine.cancellationHistory=Array.isArray(freshLine.cancellationHistory)?freshLine.cancellationHistory:[];
  freshLine.cancellationHistory.push({id:eventId,quantity:qty,reason:why,comment:String(comment.value||"").trim(),stockRestored:restore.checked,cancelledAt:now,cancelledBy:"Administration",employeeName:freshOrder.employeeName||freshSession.employeeName||"",tableName:freshSession.tableName||freshOrder.tableName||"",unitCostHT:unitCost});
  // Une annulation de menu doit aussi retirer les composants déjà envoyés
  // dans les tickets cuisine/bar. Le stock reste restauré uniquement par le
  // parent ci-dessus : les lignes enfants sont des lignes de production.
  if(freshLine.menuParent===true&&freshLine.menuParentId){
   const parentId=String(freshLine.menuParentId);
   const updateChildOrder=childOrder=>{
    if(!childOrder)return;
    (Array.isArray(childOrder.items)?childOrder.items:[]).forEach((childLine,childIndex)=>{
     if(childLine?.menuChild!==true||String(childLine.menuParentId||"")!==parentId)return;
     const childAvailable=Math.max(0,Number(childLine.quantity)||0);
     const childCancelled=Math.min(childAvailable,qty);
     if(childCancelled<=0)return;
     childLine.originalQuantity=Math.max(Number(childLine.originalQuantity)||0,childAvailable);
     const childRemainingRatio=(childAvailable-childCancelled)/childAvailable;
     childLine.quantity=Number((childAvailable-childCancelled).toFixed(6));
     // Les déductions des composants suivent la quantité encore active.
     // Le stock est restitué (ou non) par le parent ; garder les quantités
     // initiales ferait restituer une seconde fois les composants à la clôture.
     if(Array.isArray(childLine.stockDeductions))childLine.stockDeductions=childLine.stockDeductions.map(entry=>({...entry,quantity:Number(((Number(entry.quantity)||0)*childRemainingRatio).toFixed(6))}));
     childLine.cancelledQuantity=(Number(childLine.cancelledQuantity)||0)+childCancelled;
     childLine.cancellationHistory=Array.isArray(childLine.cancellationHistory)?childLine.cancellationHistory:[];
     childLine.cancellationHistory.push({id:eventId+"-child-"+String(childOrder.id||"order")+"-"+childIndex,quantity:childCancelled,reason:why,comment:String(comment.value||"").trim(),stockRestored:false,cancelledAt:now,cancelledBy:"Administration",menuParentId:parentId});
     childOrder.updatedAt=now;
    });
   };
   (Array.isArray(p.serviceOrders)?p.serviceOrders:[]).forEach(updateChildOrder);
   const padEntries=p.employeePadSessionsByEmployee&&typeof p.employeePadSessionsByEmployee==="object"
    ?Object.values(p.employeePadSessionsByEmployee):[];
   padEntries.forEach(entry=>{
    [...(Array.isArray(entry?.activeTables)?entry.activeTables:[]),...(Array.isArray(entry?.completedOrders)?entry.completedOrders:[])].forEach(table=>{
     (Array.isArray(table?.sentOrders)?table.sentOrders:[]).forEach(updateChildOrder);
    });
   });
  }
  freshOrder.updatedAt=now;
  if(!Array.isArray(p.stockMovements))p.stockMovements=[];
  if(["casse","peremption","produit_endommage","perte_disparition","gaspillage"].includes(why)){
   p.stockMovements.push({id:eventId,productId:String(freshLine.productId||""),productName:String(freshLine.name||"Article"),quantityChange:-qty,unit:String(freshLine.unit||"unité"),reason:"perte:"+why,createdAt:now,employeeName:"Administration",amountCents,lossReason:why,lossComment:String(comment.value||"").trim(),declaredProductId:String(freshLine.productId||""),declaredProductName:String(freshLine.name||"Article"),source:"admin-table-cancellation",stockRestored:restore.checked});
  }
  p.serviceOrders=(Array.isArray(p.serviceOrders)?p.serviceOrders:[]).map(item=>String(item?.id)===String(freshOrder.id)?freshOrder:item);
  confirmButton.disabled=true;confirmButton.textContent="Synchronisation…";
  const confirmed=await persistAndConfirm(freshSession,payload=>{payload.stockProducts=p.stockProducts;payload.stockMovements=p.stockMovements;payload.serviceOrders=p.serviceOrders;});
  if(confirmed){overlay.remove();render();}
  else{confirmButton.disabled=false;confirmButton.textContent="Confirmer l'annulation";}
 };
 actions.append(close,confirmButton);modal.appendChild(actions);overlay.append(modal);overlay.addEventListener("click",event=>{if(event.target===overlay)overlay.remove();});document.body.appendChild(overlay);
}
function renderAdminSentOrders(host,s,p){
 const orders=ordersFor(s,p);if(!orders.length)return [];
 const section=document.createElement("section");section.className="card pad-sent-orders";section.appendChild(Object.assign(document.createElement("p"),{className:"kicker",textContent:"SUIVI DES COMMANDES"}));
 const heading=document.createElement("div");heading.className="pad-sent-orders-heading";heading.appendChild(Object.assign(document.createElement("h2"),{textContent:"Articles sur la table"}));
 const total=Object.assign(document.createElement("strong"),{className:"pad-sent-orders-total",textContent:"0,00 €"});heading.appendChild(total);section.appendChild(heading);
 const lines=document.createElement("div");lines.className="pad-sent-order-lines";let amount=0;
 orders.forEach(order=>(order.items||[]).forEach((item,itemIndex)=>{
  if(item.menuChild)return;
  const quantity=Math.max(0,Number(item.quantity)||0),cancelled=Math.max(0,Number(item.cancelledQuantity)||0),optionPrice=(item.options||[]).reduce((n,o)=>n+(Number(o.price)||0),0),unit=(Number(item.price)||0)+optionPrice;
  amount+=unit*quantity;
  const row=document.createElement("div");row.className=item.menuParent?"pad-sent-menu-line":"pad-sent-order-item";
  const info=document.createElement("div");info.style.cssText="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;";
  const label=document.createElement("p");label.className=item.menuParent?"pad-sent-menu-title":"";label.textContent=quantity+" × "+(item.name||"Article")+(item.cuisson?" · "+item.cuisson:"")+((item.options||[]).length?" · "+item.options.map(o=>o.name).join(", "):"");
  if(cancelled)label.textContent+=" · "+cancelled+" annulé(s)";
  info.appendChild(label);
  if(quantity>0){const cancelButton=document.createElement("button");cancelButton.type="button";cancelButton.className="small-button admin-cancel-sent-item";cancelButton.textContent="Annuler l'article";cancelButton.addEventListener("click",event=>{event.preventDefault();event.stopPropagation();openAdminSentItemCancellation(s.id,order.id,itemIndex);});info.appendChild(cancelButton);}
  row.appendChild(info);
  if(item.menuParent)(item.menuSelections||[]).slice().sort((a,b)=>(Number(a.stepIndex)||0)-(Number(b.stepIndex)||0)).forEach(selection=>row.appendChild(Object.assign(document.createElement("small"),{className:"pad-sent-menu-component",textContent:"- "+selection.name+(Number(selection.supplement)>0?" · "+Number(selection.supplement).toFixed(2)+" €":"")+((selection.options||[]).length?" · "+selection.options.map(option=>option.name+(Number(option.price)>0?" (+"+Number(option.price).toFixed(2)+" €)":"")).join(", "):"")})));
  if(quantity===0){row.classList.add("admin-sent-item-cancelled");row.appendChild(Object.assign(document.createElement("small"),{textContent:"ARTICLE ANNULÉ"}));}
  lines.appendChild(row);
 }));
 total.textContent=money(cents(amount));section.appendChild(lines);
 orders.filter(order=>adminOrderStationKeys(order).some(station=>(order.stationStatus?.[station]||"none")!=="none"&&!order.stationAcknowledgedAt?.[station])).forEach(order=>{
  const wrap=document.createElement("div");wrap.className="pad-order-stations";
  adminOrderStationKeys(order).forEach(station=>{const status=order.stationStatus?.[station]||"none";if(status==="none"||order.stationAcknowledgedAt?.[station])return;const label=adminScreenName(station,p),overdue=status==="done"&&adminOrderOverdue(order,station);const card=document.createElement("div");card.className="pad-order-station-card pad-station-card-"+station+(status==="done"?" pad-ready-"+station:"")+(overdue?" pad-overdue":"");const state=status==="done"?(overdue?label+" · À RÉCUPÉRER":label+" prêt · en attente d’envoi"):label+" · en préparation";card.appendChild(Object.assign(document.createElement("strong"),{className:"pad-ready-label",textContent:state}));card.appendChild(createAdminStationTimer(order,station));if(status==="done"){const ack=document.createElement("button");ack.type="button";ack.className="pad-acknowledge-button";ack.textContent="Commande envoyée";ack.onclick=()=>acknowledgeAdminOrderStation(order.id,station);card.appendChild(ack);}wrap.appendChild(card);});
  if(wrap.childElementCount)section.appendChild(wrap);
 });
 host.appendChild(section);return orders.flatMap(order=>getAdminOrderStations([order]));
}
function openAdminTableDetails(session){
 const overlay=document.createElement("div");overlay.className="atlas-table-edit-overlay";
 const dialog=document.createElement("section");dialog.className="atlas-table-edit-dialog";dialog.setAttribute("role","dialog");dialog.setAttribute("aria-modal","true");
 const kicker=document.createElement("p");kicker.className="kicker";kicker.textContent="TABLE";
 const title=document.createElement("h2");title.textContent="Modifier la table";
 const form=document.createElement("form");form.className="atlas-table-edit-form";
 const tableLabel=document.createElement("label");tableLabel.textContent="Numéro de table";
 const tableInput=document.createElement("input");tableInput.name="tableName";tableInput.type="text";tableInput.inputMode="numeric";tableInput.maxLength=8;tableInput.required=true;tableInput.value=String(session.tableName||"");tableLabel.appendChild(tableInput);
 const guestsLabel=document.createElement("label");guestsLabel.textContent="Nombre de couverts";
 const guestsInput=document.createElement("input");guestsInput.name="guests";guestsInput.type="number";guestsInput.min="1";guestsInput.step="1";guestsInput.required=true;guestsInput.value=String(session.guests||1);guestsLabel.appendChild(guestsInput);
 const actions=document.createElement("div");actions.className="atlas-table-edit-actions";
 const cancel=document.createElement("button");cancel.type="button";cancel.className="button button-secondary";cancel.textContent="Annuler";cancel.onclick=()=>overlay.remove();
 const save=document.createElement("button");save.type="submit";save.className="button button-primary";save.textContent="Enregistrer";
 actions.append(cancel,save);form.append(tableLabel,guestsLabel,actions);dialog.append(kicker,title,form);overlay.appendChild(dialog);document.body.appendChild(overlay);
 overlay.addEventListener("click",event=>{if(event.target===overlay)overlay.remove();});
 form.addEventListener("submit",async event=>{
  event.preventDefault();const name=tableInput.value.trim(),count=Number(guestsInput.value);
  if(!name){alert("Le numéro de table est obligatoire.");tableInput.focus();return;}
  if(!Number.isInteger(count)||count<1){alert("Le nombre de couverts doit être un entier positif.");guestsInput.focus();return;}
  const latest=current(),fresh=latest.all.find(item=>String(item.id)===String(session.id));
  if(!fresh){alert("Cette table n'est plus disponible. Actualise les tables.");overlay.remove();return;}
  if(name!==String(fresh.tableName||"")){
   const duplicate=latest.all.find(item=>String(item.id)!==String(session.id)&&String(item.tableName||"").toLocaleLowerCase("fr-FR")===name.toLocaleLowerCase("fr-FR"));
   if(duplicate){
    if(!confirm("Fusionner cette table dans "+duplicate.tableName+" ? Les paiements déjà encaissés seront conservés sans être recomptés."))return;
    if(!mergeAdminTableSessions(fresh,duplicate,latest.p))return;if(await writeAndConfirm(latest.p)){selectedId=String(duplicate.id);overlay.remove();render();}return;
   }
  }
  fresh.tableName=name;fresh.guests=count;
  if(await persistAndConfirm(fresh)){overlay.remove();render();}else render();
 });
 tableInput.focus();
}
function appendAdminEditableTableField(host,session,field,value){
 const button=document.createElement("button");
 button.type="button";button.className="table-inline-edit";button.textContent=value;
 button.setAttribute("aria-label",field==="guests"?"Modifier le nombre de couverts":"Modifier le numéro de table");
 button.addEventListener("click",()=>{
  const form=document.createElement("form");form.className="inline-table-edit";
  const input=document.createElement("input");input.name="value";input.value=value;
  input.type=field==="guests"?"number":"text";
  input.inputMode="numeric";input.autocomplete="off";input.required=true;
  input.setAttribute("aria-label",field==="guests"?"Nombre de couverts":"Numéro de table");
  if(field==="guests"){input.min="1";input.step="1";}
  else{input.maxLength=8;input.pattern="[0-9]+";}
  const save=document.createElement("button");save.type="submit";save.className="small-button";save.textContent="OK";
  const cancel=document.createElement("button");cancel.type="button";cancel.className="small-button";cancel.textContent="×";
  cancel.setAttribute("aria-label","Annuler la modification");
  cancel.addEventListener("click",()=>{const fresh=current().session;if(fresh)render();});
  form.append(input,save,cancel);
  button.replaceWith(form);
  form.addEventListener("submit",async event=>{
   event.preventDefault();
   const next=input.value.trim();
   if(!next){alert(field==="guests"?"Le nombre de couverts est obligatoire.":"Le numéro de table est obligatoire.");input.focus();return;}
   if(field==="guests"&&(!Number.isInteger(Number(next))||Number(next)<1)){alert("Le nombre de couverts doit être un entier positif.");input.focus();return;}
   const latest=current(),fresh=latest.all.find(item=>String(item.id)===String(session.id));
   if(!fresh){alert("Cette table n'est plus disponible. Actualise les tables.");return;}
   if(field==="tableName"){
    const duplicate=latest.all.find(item=>String(item.id)!==String(session.id)&&String(item.tableName||"").toLocaleLowerCase("fr-FR")===next.toLocaleLowerCase("fr-FR"));
    if(duplicate){
     if(!confirm("Fusionner cette table dans "+duplicate.tableName+" ? Les paiements déjà encaissés seront conservés sans être recomptés.")){input.focus();return;}
     if(!mergeAdminTableSessions(fresh,duplicate,latest.p))return;
     if(await writeAndConfirm(latest.p)){selectedId=String(duplicate.id);render();}return;
    }
   }
   fresh[field]=field==="guests"?Number(next):next;
   if(await persistAndConfirm(fresh))render();else render();
  });
  input.focus();
  try{input.select();}catch(error){}
 });
 host.appendChild(button);
}
function renderDetail(host,s,p){
 const heading=document.createElement("section"),orders=ordersFor(s,p);
 const ready=getAdminOrderStations(orders).filter(station=>orders.some(o=>o.stationStatus?.[station]==="done"&&!o.stationAcknowledgedAt?.[station]));
 const overdue=ready.filter(station=>orders.some(o=>adminOrderOverdue(o,station)));
 heading.className="card service-session-heading"+(ready.length?" pad-table-ready "+ready.map(x=>"pad-ready-"+x).join(" "):"")+(overdue.length?" pad-table-overdue":"");heading.dataset.adminSessionHeading=String(s.id);
 const title=document.createElement("div");title.className="service-session-title";
 const titleLine=document.createElement("button");titleLine.type="button";titleLine.className="atlas-table-summary";titleLine.setAttribute("aria-label","Modifier le numéro de table et le nombre de couverts");
 const tableName=document.createElement("strong");tableName.className="atlas-table-summary-name";tableName.textContent="Table "+String(s.tableName||"—");
 const guests=document.createElement("span");guests.className="atlas-table-summary-guests";guests.textContent=String(s.guests||0)+" couverts";
 titleLine.append(tableName,guests);titleLine.addEventListener("click",()=>openAdminTableDetails(s));title.appendChild(titleLine);
 title.appendChild(Object.assign(document.createElement("p"),{className:"service-edit-hint",textContent:"Table ouverte par "+(s.employeeName||"Équipe")+" · propriétaire inchangé"}));
 if(s.roomName)title.appendChild(Object.assign(document.createElement("p"),{textContent:s.roomName}));heading.appendChild(title);
 const back=document.createElement("button");back.type="button";back.className="atlas-table-back";back.setAttribute("aria-label","Retour aux tables");back.textContent="‹";back.onclick=closeTableWindow;heading.appendChild(back);
 host.appendChild(heading);
 const actions=document.createElement("div");actions.className="button-row atlas-table-actions admin-table-actions";
 actions.setAttribute("aria-label","Actions de la table");
 const addition=document.createElement("button");addition.type="button";addition.className="button button-secondary";addition.textContent="Addition";addition.onclick=()=>openTableAddition(s,"admin");
 const payment=document.createElement("button");payment.type="button";payment.className="button button-primary";payment.textContent="Paiement · "+money(totals(s,p).dueCents);payment.onclick=()=>{getTablePaymentData(s);renderTablePaymentModal(s);};
 actions.append(addition,payment);heading.appendChild(actions);
 renderAdminSentOrders(host,s,p);
 const cart=document.createElement("section");cart.className="card employee-order-card";cart.dataset.padOrderCart=String(s.id);
 const cartHeading=document.createElement("button");cartHeading.type="button";cartHeading.className="employee-order-heading atlas-order-toggle";cartHeading.setAttribute("aria-expanded","false");
 const itemCount=(s.items||[]).reduce((n,line)=>n+(Number(line.quantity)||0),0);
 const headingLabel=Object.assign(document.createElement("h2"),{textContent:"Commande ("+itemCount+")"});
 const headingTotal=Object.assign(document.createElement("strong"),{className:"atlas-order-total",textContent:"0,00 €"});
 cartHeading.append(headingLabel,headingTotal);cartHeading.onclick=()=>{const expanded=cart.classList.toggle("is-expanded");cartHeading.setAttribute("aria-expanded",String(expanded));headingLabel.textContent="Commande ("+itemCount+")";};cart.appendChild(cartHeading);
 if(!(s.items||[]).length)cart.appendChild(Object.assign(document.createElement("p"),{className:"employee-order-empty",textContent:"Aucun article sélectionné. Les produits ajoutés apparaîtront ici."}));
 let draftTotal=0;const groupedLines=new Map();
 (s.items||[]).forEach((line,index)=>{
  const optionKey=JSON.stringify((line.options||[]).map(option=>[option.groupId||"",option.id||option.name,Number(option.price)||0]).sort());
  const key=JSON.stringify([line.productId||line.name,line.name,line.type||"",Number(line.price)||0,optionKey,line.cuisson||"",line.note||"",line.dispatchStatus||"",JSON.stringify(line.menuSelections||[])]);
  const unit=(Number(line.price)||0)+(line.options||[]).reduce((n,o)=>n+(Number(o.price)||0),0),subtotal=unit*(Number(line.quantity)||0);
  const group=groupedLines.get(key)||{line,index,quantity:0,subtotal:0};group.quantity+=Number(line.quantity)||0;group.subtotal+=subtotal;groupedLines.set(key,group);
 });
 groupedLines.forEach(({line,index,quantity,subtotal})=>{
  draftTotal+=subtotal;const row=document.createElement("div");row.className="cart-line employee-order-line";
  const info=document.createElement("div");info.className="employee-order-info";
  info.appendChild(Object.assign(document.createElement("strong"),{textContent:(line.name||"Article")+" × "+quantity}));
  if((line.options||[]).length)info.appendChild(Object.assign(document.createElement("small"),{className:"employee-order-options-label",textContent:"Option : "+line.options.map(o=>o.name).join(" · ")}));
  if(line.cuisson)info.appendChild(Object.assign(document.createElement("small"),{textContent:"Cuisson : "+line.cuisson}));
  if(line.dispatchStatus==="waiting")info.appendChild(Object.assign(document.createElement("small"),{className:"employee-order-note",textContent:"EN ATTENTE"}));
  row.append(info,Object.assign(document.createElement("strong"),{className:"employee-order-subtotal",textContent:money(cents(subtotal))}));
  if(line.type!=="menu"){row.title="Appuie pour modifier les options";row.addEventListener("click",()=>openAdminProductOptions(s.id,line.productId,index));}
  cart.appendChild(row);
 });
 headingTotal.textContent=money(cents(draftTotal));
 const total=document.createElement("div");total.className="cart-total atlas-order-expanded-total";total.append(Object.assign(document.createElement("span"),{textContent:"Total panier"}),Object.assign(document.createElement("strong"),{textContent:money(cents(draftTotal))}));cart.appendChild(total);
 cart.appendChild(Object.assign(document.createElement("p"),{className:"product-help",textContent:"Le stock est déduit dès l’ajout. Retire un article pour le remettre en stock avant l’envoi."}));
 const readyCount=(s.items||[]).filter(line=>line.dispatchStatus!=="waiting").reduce((n,line)=>n+(Number(line.quantity)||0),0),waitingCount=(s.items||[]).filter(line=>line.dispatchStatus==="waiting").reduce((n,line)=>n+(Number(line.quantity)||0),0);
 if(waitingCount)cart.appendChild(Object.assign(document.createElement("p"),{className:"product-help",textContent:waitingCount+" article(s) visible(s) en attente sur les écrans cuisine/bar."}));
 const orderActions=document.createElement("div");orderActions.className="atlas-order-actions";const send=document.createElement("button");send.type="button";send.className="button button-primary admin-table-send-button atlas-order-send";send.textContent="Envoyer";send.disabled=readyCount===0;send.onclick=()=>sendDraft(s.id);const waiting=document.createElement("button");waiting.type="button";waiting.className="button button-secondary atlas-order-wait";waiting.textContent="En attente";waiting.disabled=readyCount===0;waiting.onclick=()=>openAdminWaitingPicker(s);const suite=document.createElement("button");suite.type="button";suite.className="button button-secondary atlas-order-suite";suite.textContent="Suite";suite.disabled=waitingCount===0;suite.onclick=()=>openAdminWaitingSendPicker(s);orderActions.append(send,waiting,suite);cart.appendChild(orderActions);
 const catalog=document.createElement("section");catalog.className="service-catalogue";const selectedArea=catalogSelection[0];
 catalog.append(Object.assign(document.createElement("p"),{className:"kicker",textContent:"CATALOGUE"}),Object.assign(document.createElement("h2"),{textContent:selectedArea?(selectedArea==="__menus__"?"Menus":(p.stockAreas||[]).find(x=>String(x.id)===String(selectedArea))?.name||"Catalogue"):"Choisir un espace"}));
 catalog.appendChild(makeCatalog(s,p));host.appendChild(catalog);host.appendChild(cart);
}
function makeItemRow(s,row,p){
 const x=row.line,unit=(Number(x.price)||0)+(x.options||[]).reduce((n,o)=>n+(Number(o.price)||0),0),line=document.createElement("div");line.className="admin-table-window-item";
 const info=document.createElement("div");info.innerHTML='<strong>'+esc(x.quantity||0)+' × '+esc(x.name||"Article")+'</strong><small>'+esc(x.cuisson||"")+(x.options?.length?" · "+esc(x.options.map(o=>o.name).join(", ")):"")+'</small><small>'+money(cents(unit*(Number(x.quantity)||0)))+'</small>';
 line.appendChild(info);const status=document.createElement("small");status.className="admin-table-order-state";status.textContent="Envoyée";line.appendChild(status);return line;
}
function openPaymentAssignmentPicker(session,line,onSave){
 const people=tablePeople(session),overlay=makeNode("div","atlas-share-overlay"),modal=makeNode("section","atlas-share-modal");modal.setAttribute("role","dialog");modal.setAttribute("aria-modal","true");
 let selected=new Set((line.sharePersonIds||[]).map(String)),maxQty=Math.max(1,Number(line.quantity)||1);
 modal.append(makeNode("p","atlas-share-eyebrow","RÉPARTITION PERSONNALISÉE"),makeNode("h2","",line.name),makeNode("p","atlas-share-subtitle","La commande et son montant restent inchangés. Seule la note de chaque personne est répartie."));
 const qtyPanel=makeNode("div","atlas-share-quantity"),qtyLabel=makeNode("label","","Quantité à répartir"),qtyInput=document.createElement("input");qtyInput.type="number";qtyInput.min="1";qtyInput.max=String(maxQty);qtyInput.step="1";qtyInput.value=String(Math.min(maxQty,Number(line.assignedQuantity)||maxQty));qtyLabel.appendChild(qtyInput);qtyPanel.append(qtyLabel,makeNode("small","","sur "+maxQty+" article(s) disponibles"));modal.appendChild(qtyPanel);
 const summary=makeNode("div","atlas-share-summary","Sélectionne les personnes qui partageront le montant.");modal.appendChild(summary);
 const list=makeNode("div","atlas-share-people");
 const update=()=>{const q=Math.max(1,Math.min(maxQty,Math.floor(Number(qtyInput.value)||1)));qtyInput.value=String(q);summary.textContent=selected.size>1?q+" article(s) partagé(s) entre "+selected.size+" personnes.":selected.size===1?q+" article(s) attribué(s) à une personne.":"Sélectionne les personnes qui partageront le montant.";};
 people.forEach(person=>{const label=makeNode("label","atlas-share-person"),input=document.createElement("input");input.type="checkbox";input.checked=selected.has(String(person.id));input.onchange=()=>{input.checked?selected.add(String(person.id)):selected.delete(String(person.id));update();};label.append(input,makeNode("span","",person.name));list.appendChild(label);});
 qtyInput.addEventListener("change",update);modal.appendChild(list);
 const quick=makeNode("div","atlas-share-quick");quick.append(makeButton("Non attribué",()=>{people.forEach(p=>selected.add(String(p.id)));list.querySelectorAll("input").forEach(x=>x.checked=true);update();},"small-button"),makeButton("Retirer le partage",()=>{selected.clear();list.querySelectorAll("input").forEach(x=>x.checked=false);update();},"small-button"));modal.appendChild(quick);
 const actions=makeNode("div","atlas-share-actions");actions.append(makeButton("Annuler",()=>overlay.remove(),"small-button"),makeButton("Enregistrer",()=>{if(!selected.size){alert("Sélectionne au moins une personne.");return;}const q=Math.max(1,Math.min(maxQty,Math.floor(Number(qtyInput.value)||1)));onSave(q,[...selected]);overlay.remove();},"button button-primary"));modal.appendChild(actions);
 overlay.appendChild(modal);overlay.onclick=e=>{if(e.target===overlay)overlay.remove();};document.body.appendChild(overlay);update();
}
function openAdminSharePicker(session,line,onSave){const people=tablePeople(session),selected=new Set((line.sharePersonIds||[]).map(String)),overlay=document.createElement("div"),modal=document.createElement("section");overlay.className="product-options-overlay admin-table-product-options-overlay";modal.className="product-options-modal";modal.setAttribute("role","dialog");modal.setAttribute("aria-modal","true");modal.append(Object.assign(document.createElement("p"),{className:"kicker",textContent:"PARTAGE DE L’ARTICLE"}),Object.assign(document.createElement("h2"),{textContent:"Partager « "+line.name+" »"}),Object.assign(document.createElement("p"),{className:"product-help",textContent:"Sélectionne les personnes entre lesquelles répartir le prix. Chaque part sera ajoutée à leur note personnelle."}));const list=document.createElement("div");list.className="product-option-choices-list";people.forEach(person=>{const label=document.createElement("label"),input=document.createElement("input");label.className="product-option-choice";input.type="checkbox";input.checked=selected.has(String(person.id));input.onchange=()=>input.checked?selected.add(String(person.id)):selected.delete(String(person.id));label.append(input,Object.assign(document.createElement("span"),{textContent:person.name}));list.appendChild(label);});modal.appendChild(list);const actions=document.createElement("div");actions.className="product-options-actions";const all=document.createElement("button");all.type="button";all.className="small-button";all.textContent="Non attribué";all.onclick=()=>{people.forEach(person=>selected.add(String(person.id)));list.querySelectorAll("input").forEach(input=>input.checked=true);};const cancel=document.createElement("button");cancel.type="button";cancel.className="small-button";cancel.textContent="Annuler";cancel.onclick=()=>overlay.remove();const ok=document.createElement("button");ok.type="button";ok.className="button button-primary";ok.textContent="Valider le partage";ok.onclick=()=>{if(selected.size<2){alert("Sélectionne au moins deux personnes pour partager cet article.");return;}onSave([...selected]);overlay.remove();};actions.append(all,cancel,ok);modal.appendChild(actions);overlay.appendChild(modal);overlay.onclick=e=>{if(e.target===overlay)overlay.remove();};document.body.appendChild(overlay);}
function makeDraftRow(s,line,index,p){
 const row=document.createElement("div");row.className="admin-table-window-item";
 const info=document.createElement("div");info.innerHTML='<strong>'+esc(line.quantity||0)+' × '+esc(line.name||"Article")+'</strong><small>'+esc(line.cuisson||"")+(line.options?.length?" · "+esc(line.options.map(o=>o.name).join(", ")):"")+'</small><small>'+money(cents(((Number(line.price)||0)+(line.options||[]).reduce((n,o)=>n+(Number(o.price)||0),0))*(Number(line.quantity)||0)))+'</small>';
 const controls=document.createElement("div");controls.className="admin-table-window-qty employee-order-quantity-controls";
 const minus=document.createElement("button");minus.type="button";minus.className="employee-order-quantity-button";minus.setAttribute("aria-label","Diminuer la quantité");minus.textContent="−";minus.onclick=async()=>{minus.disabled=true;plus.disabled=true;try{await adjustDraft(s.id,index,-1);}finally{minus.disabled=false;plus.disabled=false;}};
 const qty=document.createElement("strong");qty.className="employee-order-quantity-value";qty.textContent=String(line.quantity||0);
 const plus=document.createElement("button");plus.type="button";plus.className="employee-order-quantity-button";plus.setAttribute("aria-label","Augmenter la quantité");plus.textContent="+";plus.onclick=async()=>{minus.disabled=true;plus.disabled=true;try{await adjustDraft(s.id,index,1);}finally{minus.disabled=false;plus.disabled=false;}};
 const remove=document.createElement("button");remove.type="button";remove.className="small-button";remove.textContent="Retirer";remove.onclick=()=>removeDraft(s.id,index);
 controls.append(minus,qty,plus,remove);
 const personSelect=document.createElement("select");personSelect.className="atlas-payment-person-select";personSelect.appendChild(new Option("Non attribué",""));tablePeople(s).forEach(person=>personSelect.appendChild(new Option(person.name,person.id)));personSelect.value=line.personId||"";personSelect.disabled=Array.isArray(line.sharePersonIds)&&line.sharePersonIds.length>1;personSelect.setAttribute("aria-label","Attribuer cet article à une personne");personSelect.addEventListener("change",async()=>{line.personId=personSelect.value||"";line.sharePersonIds=[];await persistAndConfirm(s);render();});const share=document.createElement("button");share.type="button";share.className="small-button";share.textContent=(line.sharePersonIds||[]).length>1?"Partagé entre "+line.sharePersonIds.length+" personnes":"À partager entre…";share.onclick=()=>openAdminSharePicker(s,line,async ids=>{line.sharePersonIds=ids;line.personId="";await persistAndConfirm(s);render();});
 row.append(info,personSelect,share,controls);return row;
}

function openMenuProductCustomization(product, existing, onSave, adminState){
  const stock=adminState||employeeState;
  const assigned=adminState?(()=>{const c=(stock.stockCategories||[]).find(x=>String(x.id)===String(product.categoryId));return [...(c?.optionGroupIds||[]),...(product.categoryOptionGroupIds||[]),...(product.optionGroupIds||[])];})():getEmployeeProductOptionGroupIds(product);
  const assignedGroups=(stock.optionGroups||[]).filter(g=>assigned.includes(g.id));
  const missing=assignedGroups.find(g=>g.required&&(!Array.isArray(g.options)||!g.options.length));
  if(missing){alert("Le groupe obligatoire « "+missing.name+" » ne contient aucune option.");return;}
  const groups=assignedGroups.filter(g=>Array.isArray(g.options)&&g.options.length),category=(stock.stockCategories||[]).find(c=>String(c.id)===String(product.categoryId)),categoryName=String(category?.name||"").toLocaleLowerCase("fr-FR"),legacy=categoryName.includes("viande")&&!groups.some(g=>String(g.name||"").toLocaleLowerCase("fr-FR").includes("cuisson"));
  let cooking=String(existing?.cuisson||"");const overlay=adminState?document.createElement("div"):makeNode("div","product-options-overlay");
  if(adminState)overlay.className="product-options-overlay admin-table-product-options-overlay";
  const modal=adminState?document.createElement("section"):makeNode("section","product-options-modal");
  if(adminState)modal.className="product-options-modal";
  modal.setAttribute("role","dialog");modal.setAttribute("aria-modal","true");
  const node=(tag,cls,txt)=>adminState?Object.assign(document.createElement(tag),{className:cls||"",textContent:txt||""}):makeNode(tag,cls||"",txt||"");
  modal.append(node("p","kicker","PERSONNALISATION DU MENU"),node("h2","",product.name));
  const note=node("textarea","product-note-textarea");note.placeholder="Consigne pour le bar ou la cuisine…";note.rows=3;note.value=String(existing?.note||"");modal.appendChild(note);
  const selected=new Map();
  if(legacy){const f=node("fieldset","product-option-group");f.appendChild(node("legend","","Cuisson · obligatoire"));["Bleu","Saignant","À point","Bien cuit"].forEach(v=>{const l=node("label","product-option-choice"),i=document.createElement("input");i.type="radio";i.name=adminState?"admin-menu-cooking":"pad-menu-cooking";i.checked=cooking===v;i.addEventListener("change",()=>{if(i.checked)cooking=v;});l.append(i,node("span","",v));f.appendChild(l);});modal.appendChild(f);}
  groups.forEach(g=>{const ids=(existing?.options||[]).filter(o=>(g.options||[]).some(x=>String(x.id)===String(o.id))).map(o=>String(o.id));selected.set(g.id,new Set(ids));const f=node("fieldset","product-option-group");f.appendChild(node("legend","",g.name+(g.required?" · obligatoire":" · facultatif")));(g.options||[]).forEach(o=>{const l=node("label","product-option-choice"),i=document.createElement("input");i.type="checkbox";i.checked=ids.includes(String(o.id));i.addEventListener("change",()=>{const set=selected.get(g.id),max=g.max===null?Infinity:Math.max(1,Number(g.max)||1);if(i.checked){if(max===1){set.clear();f.querySelectorAll("input[type=checkbox]").forEach(x=>{if(x!==i)x.checked=false;});}else if(set.size>=max){i.checked=false;alert("Maximum : "+max+" choix.");return;}set.add(String(o.id));}else set.delete(String(o.id));});l.append(i,node("span","",o.name+(Number(o.price)>0?" · +"+Number(o.price).toFixed(2)+" €":"")));f.appendChild(l);});modal.appendChild(f);});
  const actions=node("div","product-options-actions");const cancel=adminState?document.createElement("button"):null;
  if(adminState){cancel.type="button";cancel.className="small-button";cancel.textContent="Annuler";cancel.onclick=()=>overlay.remove();}else actions.appendChild(makeButton("Annuler",()=>overlay.remove(),"small-button"));
  const validate=()=>{if(legacy&&!cooking){alert("Choisis une cuisson avant de continuer.");return;}const options=[];for(const g of groups){const ids=[...(selected.get(g.id)||[])],min=Math.max(g.required?1:0,Number(g.min)||0),max=g.max===null?Infinity:Math.max(1,Number(g.max)||1);if(ids.length<min||ids.length>max){alert("Le groupe « "+g.name+" » nécessite "+min+" à "+(max===Infinity?"plusieurs":max)+" choix.");return;}ids.forEach(id=>{const o=(g.options||[]).find(x=>String(x.id)===id);if(o)options.push({id:o.id,groupId:g.id,groupName:g.name,name:o.name,price:Number(o.price)||0,stockProductId:o.stockProductId||null,stockQuantity:Number(o.stockQuantity)||1});});}overlay.remove();onSave({options,cuisson:cooking,note:String(note.value||"").trim()});};
  if(adminState){const ok=document.createElement("button");ok.type="button";ok.className="button button-primary";ok.textContent="Valider";ok.onclick=validate;actions.append(cancel,ok);}else actions.appendChild(makeButton("Valider",validate,"button button-primary"));
  modal.appendChild(actions);overlay.appendChild(modal);overlay.addEventListener("click",e=>{if(e.target===overlay)overlay.remove();});document.body.appendChild(overlay);
}

function openAdminMenuSelection(menuId,sessionId){const {p,session}=current();const menu=(p.stockMenus||[]).find(x=>String(x.id)===String(menuId)&&x.active!==false);if(!menu||!session||String(session.id)!==String(sessionId))return;const overlay=document.createElement("div");overlay.className="admin-table-window-overlay";const modal=document.createElement("section");modal.className="admin-table-window admin-menu-selection-modal";modal.setAttribute("role","dialog");modal.setAttribute("aria-modal","true");modal.append(Object.assign(document.createElement("p"),{className:"kicker",textContent:"COMPOSITION DU MENU"}),Object.assign(document.createElement("h2"),{textContent:menu.name}),Object.assign(document.createElement("p"),{textContent:Number(menu.price||0).toFixed(2)+" €"}));const choices=new Map(),steps=[],total=document.createElement("strong");total.className="cart-total";const update=()=>{total.textContent=(Number(menu.price||0)+[...choices.values()].flat().reduce((n,x)=>n+x.supplement+(x.options||[]).reduce((sum,option)=>sum+(Number(option.price)||0),0),0)).toFixed(2)+" €";};(menu.steps||[]).forEach((step,index)=>{const field=document.createElement("fieldset");field.className="product-option-group";const min=Math.max(0,Number(step.min)||0),max=Math.max(1,Number(step.max)||1);field.appendChild(Object.assign(document.createElement("legend"),{textContent:step.name+" · "+min+" à "+max+" choix"}));(step.products||[]).forEach(entry=>{const expandedProducts=entry.categoryId?(p.stockProducts||[]).filter(x=>String(x.categoryId)===String(entry.categoryId)): [(p.stockProducts||[]).find(x=>String(x.id)===String(entry.productId))].filter(Boolean);expandedProducts.forEach(product=>{const label=document.createElement("label");label.className="product-option-choice";const input=document.createElement("input");input.type="checkbox";const unavailable=Number(product.quantity||0)<=0;input.disabled=unavailable;const supplement=entry.included===false?Math.max(0,Number(entry.supplement)||0):0;const name=Object.assign(document.createElement("span"),{textContent:product.name});const price=Object.assign(document.createElement("strong"),{textContent:supplement?"+"+supplement.toFixed(2)+" €":"Inclus"});const stockStatus=unavailable?Object.assign(document.createElement("small"),{className:"menu-choice-out-of-stock",textContent:"RUPTURE DE STOCK"}):null;if(unavailable)label.classList.add("menu-choice-disabled");const addChoice=details=>{const selected=choices.get(index)||[];if(selected.length>=max){input.checked=false;alert("Maximum : "+max+" choix pour "+step.name+".");return;}selected.push({productId:String(product.id),name:product.name,unit:product.unit||"unité",station:getAdminOrderStation(product,p),supplement,stepName:step.name,stepIndex:index,options:details?.options||[],cuisson:details?.cuisson||"",note:details?.note||""});choices.set(index,selected);input.checked=true;update();};input.onchange=()=>{const selected=choices.get(index)||[];if(input.checked){if(selected.length>=max){input.checked=false;alert("Maximum : "+max+" choix pour "+step.name+".");return;}const category=(p.stockCategories||[]).find(c=>String(c.id)===String(product.categoryId)),ids=[...(category?.optionGroupIds||[]),...(product.categoryOptionGroupIds||[]),...(product.optionGroupIds||[])],groups=(p.optionGroups||[]).filter(g=>ids.includes(g.id)&&Array.isArray(g.options)&&g.options.length),legacy=String(category?.name||"").toLocaleLowerCase("fr-FR").includes("viande")&&!groups.some(g=>String(g.name||"").toLocaleLowerCase("fr-FR").includes("cuisson"));if(groups.some(g=>g.required)||legacy){input.checked=false;openMenuProductCustomization(product,null,addChoice,p);return;}addChoice(null);}else{const i=selected.findIndex(x=>x.productId===String(product.id));if(i>=0)selected.splice(i,1);choices.set(index,selected);update();}};let pressTimer=null,longPressed=false;label.addEventListener("pointerdown",event=>{if(unavailable||(event.button!==undefined&&event.button!==0))return;longPressed=false;pressTimer=setTimeout(()=>{longPressed=true;const selected=choices.get(index)||[],current=selected.find(x=>x.productId===String(product.id));openMenuProductCustomization(product,current,details=>{if(current){Object.assign(current,details);choices.set(index,selected);update();}else addChoice(details);},p);},650);});const clearPress=()=>{clearTimeout(pressTimer);pressTimer=null;};label.addEventListener("pointerup",clearPress);label.addEventListener("pointercancel",clearPress);label.addEventListener("pointerleave",clearPress);label.addEventListener("click",event=>{if(longPressed){event.preventDefault();event.stopPropagation();longPressed=false;}});label.append(input,name,price);if(stockStatus)label.append(stockStatus);field.append(label);});});modal.append(field);steps.push({step,index,min,max});});modal.append(total);update();const actions=document.createElement("div");actions.className="modal-actions";const cancel=document.createElement("button");cancel.type="button";cancel.className="small-button";cancel.textContent="Annuler";cancel.onclick=()=>overlay.remove();const add=document.createElement("button");add.type="button";add.className="primary";add.textContent="Ajouter au panier";add.onclick=async()=>{for(const s of steps){const n=(choices.get(s.index)||[]).length;if(n<s.min||n>s.max){alert("Choisis entre "+s.min+" et "+s.max+" article(s) pour "+s.step.name+".");return;}}const selected=[...choices.entries()].sort((a,b)=>a[0]-b[0]).flatMap(([,items])=>items);if(!selected.length){alert("Sélectionne les articles du menu.");return;}const deductions=new Map();let menuStockError="";selected.forEach(selection=>{const product=p.stockProducts.find(item=>String(item.id)===String(selection.productId));if(!product){menuStockError="Un article du menu n'existe plus dans le catalogue.";return;}const itemDeductions=new Map();const requirement=getAdminStockRequirement(product,1,p);if(!requirement.product||!Number.isFinite(requirement.quantity)){menuStockError="La contenance liée à "+product.name+" est invalide.";return;}if(requirement.quantity>0)itemDeductions.set(String(requirement.product.id),requirement.quantity);const recipeNeeds=getAdminRecipeNeeds(product,1,p);if(Array.isArray(product.recipeIngredients)&&product.recipeIngredients.length&&!recipeNeeds){menuStockError="La recette de "+product.name+" contient une unité ou une quantité invalide.";return;}if(recipeNeeds)for(const [stockId,amount] of recipeNeeds)itemDeductions.set(stockId,(itemDeductions.get(stockId)||0)+amount);(selection.options||[]).forEach(option=>{const stockId=String(option.stockProductId||""),amount=Number(option.stockQuantity)||0;if(stockId&&amount>0)itemDeductions.set(stockId,(itemDeductions.get(stockId)||0)+amount);});selection.stockDeductions=Array.from(itemDeductions,([stockProductId,amount])=>({stockProductId,quantity:amount}));for(const [stockId,amount] of itemDeductions)deductions.set(stockId,(deductions.get(stockId)||0)+amount);});if(menuStockError){alert(menuStockError);return;}for(const [id,n] of deductions){const product=p.stockProducts.find(x=>String(x.id)===id);if(!product||Number(product.quantity||0)<n){alert("Stock insuffisant pour "+(product?.name||"un article du menu")+".");return;}}const menuSnapshot=localStorage.getItem(KEY);deductions.forEach((n,id)=>{const product=p.stockProducts.find(x=>String(x.id)===id);product.quantity=Number(((Number(product.quantity)||0)-n).toFixed(3));product.updatedAt=new Date().toISOString();});const supplement=selected.reduce((n,x)=>n+x.supplement+(x.options||[]).reduce((sum,option)=>sum+(Number(option.price)||0),0),0);session.items=Array.isArray(session.items)?session.items:[];session.items.push({type:"menu",productId:"menu:"+menu.id,menuId:menu.id,name:menu.name,price:Number(menu.price||0)+supplement,menuBasePrice:Number(menu.price||0),menuSupplementTotal:supplement,quantity:1,menuSelections:selected,stockDeducted:true,options:[],cuisson:"",note:"",personId:String(session.activePersonId||"")});if(persist(session,p=>p.stockProducts=p.stockProducts)){let confirmed=false;try{confirmed=Boolean(window.AtlasCloud?.isReady?.()&&await window.AtlasCloud.flush());}catch(error){console.error("Synchronisation du menu Admin impossible :",error);}if(confirmed){overlay.remove();render();}else{try{const previous=menuSnapshot===null?{}:JSON.parse(menuSnapshot);if(menuSnapshot===null)localStorage.removeItem(KEY);else localStorage.setItem(KEY,menuSnapshot);if(window.AtlasCloud?.isReady?.()){window.AtlasCloud.queueSave(previous);try{await window.AtlasCloud.flush();}catch(rollbackError){console.error("Rollback du menu Admin impossible :",rollbackError);}}}catch(rollbackError){console.error("Restauration du menu Admin impossible :",rollbackError);}alert("Le cloud n'a pas confirmé l'ajout du menu. Le stock et la table ont été restaurés ; vérifie la connexion.");}}};actions.append(cancel,add);modal.append(actions);overlay.append(modal);overlay.addEventListener("click",event=>{if(event.target===overlay)overlay.remove();});document.body.append(overlay);}
function getAdminLinkedBottle(product,p){const id=product?.stockSourceBottleProductId||product?.wineSourceProductId;return id?(p?.stockProducts||[]).find(x=>String(x.id)===String(id))||null:null;}
function getAdminStockRequirement(product,quantity,p){if(Array.isArray(product?.recipeIngredients)&&product.recipeIngredients.length)return {product,quantity:0};const kegId=product?.stockSourceKegProductId,keg=kegId?(p?.stockProducts||[]).find(x=>String(x.id)===String(kegId)):null;if(keg){const serving=Number(product.servingVolumeCl)||0,litresPerKeg=Number(keg.kegVolumeL)||0;if(serving<=0||litresPerKeg<=0)return {product:keg,quantity:Infinity};return {product:keg,quantity:Number((Number(quantity)*serving/100/litresPerKeg).toFixed(6))};}const bottle=getAdminLinkedBottle(product,p);if(!bottle)return {product,quantity};const bottleVolume=Number(bottle.bottleVolumeCl)||0,serving=Number(product.servingVolumeCl)||0;if(bottleVolume<=0||serving<=0)return {product:bottle,quantity:Infinity};return {product:bottle,quantity:Number((Number(quantity)*serving/bottleVolume).toFixed(6))};}
function getAdminRecipeNeeds(product,cocktailQty,p,visited=new Set()){const productId=String(product?.id||"");if(!productId||visited.has(productId))return null;const nextVisited=new Set(visited);nextVisited.add(productId);const needs=new Map();for(const item of Array.isArray(product?.recipeIngredients)?product.recipeIngredients:[]){const ingredient=(p?.stockProducts||[]).find(x=>String(x.id)===String(item.productId));if(!ingredient)return null;const u=String(item.unit||ingredient.unit||"unité").toLowerCase(),stockUnit=String(ingredient.unit||"unité").toLowerCase();let amount=Number(item.quantity)*Number(cocktailQty);if(!Number.isFinite(amount)||amount<=0)return null;if((u==="cl"||u==="ml")&&Number(ingredient.bottleVolumeCl)>0)amount=(u==="ml"?amount/10:amount)/Number(ingredient.bottleVolumeCl);else if((u==="cl"||u==="ml")&&stockUnit==="l")amount=amount/(u==="ml"?1000:100);else if(ingredient.kegVolumeL&&u==="l")amount=amount/Number(ingredient.kegVolumeL);else if(ingredient.kegVolumeL&&u==="cl")amount=amount/100/Number(ingredient.kegVolumeL);else if(ingredient.kegVolumeL&&u==="ml")amount=amount/1000/Number(ingredient.kegVolumeL);else if(u!==stockUnit&&!(u==="unité"&&stockUnit==="unité")&&!(u==="dose"&&stockUnit==="dose")&&!(u==="portion"&&stockUnit==="portion"))return null;if(Array.isArray(ingredient.recipeIngredients)&&ingredient.recipeIngredients.length){const nested=getAdminRecipeNeeds(ingredient,amount,p,nextVisited);if(!nested)return null;for(const [id,quantity] of nested)needs.set(id,(needs.get(id)||0)+quantity);}else{const req=getAdminStockRequirement(ingredient,amount,p);if(!req.product||!Number.isFinite(req.quantity)||req.quantity<0)return null;const id=String(req.product.id);needs.set(id,(needs.get(id)||0)+req.quantity);}}return needs;}

function getAdminPreviewStockQuantity(productId,p,session,visited=new Set()){const id=String(productId||"");if(!id||visited.has(id))return 0;const stock=(p?.stockProducts||[]).find(x=>String(x.id)===id);if(!stock)return 0;const nextVisited=new Set(visited);nextVisited.add(id);if(Array.isArray(stock.recipeIngredients)&&stock.recipeIngredients.length){const needs=getAdminRecipeNeeds(stock,1,p);if(!needs)return 0;let possible=Infinity;for(const [sid,per] of needs){const available=getAdminPreviewStockQuantity(sid,p,session,nextVisited);possible=Math.min(possible,per>0?Math.floor((available+1e-9)/per):0);}return Number.isFinite(possible)?Math.max(0,possible):0;}if(stock.stockSourceBottleProductId||stock.wineSourceProductId||stock.stockSourceKegProductId){const req=getAdminStockRequirement(stock,1,p);if(!req.product||!Number.isFinite(req.quantity)||req.quantity<=0)return 0;const available=getAdminPreviewStockQuantity(req.product.id,p,session,nextVisited);return Math.floor((available+1e-9)/req.quantity);}let reserved=0;(sessions(p)||[]).forEach(table=>(table.items||[]).forEach(line=>{if(line.dispatchStatus==="waiting"||line.stockDeducted===true)return;const lineProduct=(p.stockProducts||[]).find(x=>String(x.id)===String(line.productId));if(lineProduct){const req=getAdminStockRequirement(lineProduct,Number(line.quantity)||0,p);if(String(req.product?.id)===id&&Number.isFinite(req.quantity))reserved+=req.quantity;}const tracked=Math.min(Number(line.quantity)||0,Math.max(0,Number(line.optionStockDeductedQuantity)||0)),q=Math.max(0,(Number(line.quantity)||0)-tracked);(line.options||[]).forEach(o=>{if(String(o.stockProductId||"")===id)reserved+=(Number(o.stockQuantity)||0)*q;});}));return Math.max(0,Number(((Number(stock.quantity)||0)-reserved).toFixed(6)));}
function makeCatalog(s,p){
 const wrap=document.createElement("div");wrap.className="admin-table-catalog-inner atlas-pos-admin-catalog";
 const assignmentBar=document.createElement("section");assignmentBar.className="card atlas-person-assignment";assignmentBar.appendChild(Object.assign(document.createElement("strong"),{textContent:"Articles pour"}));
 const assignmentChoices=document.createElement("div");assignmentChoices.className="atlas-person-assignment-choices";
 [["","Non attribué"],...tablePeople(s).map((person,index)=>[String(person.id),"P"+(index+1)])].forEach(([id,label])=>{const choice=document.createElement("button");choice.type="button";choice.className="atlas-person-choice"+(String(s.activePersonId||"")===id?" is-active":"");choice.textContent=label;choice.dataset.personId=id;
 if(id){let holdTimer=null,suppressClick=false;choice.addEventListener("pointerdown",event=>{if(event.button!==undefined&&event.button!==0)return;holdTimer=setTimeout(()=>{suppressClick=true;const person=tablePeople(s).find(item=>String(item.id)===id);if(person)adminDialog(s,p,person,tablePeople(s).findIndex(item=>String(item.id)===id));},550);});["pointerup","pointerleave","pointercancel"].forEach(type=>choice.addEventListener(type,()=>{clearTimeout(holdTimer);holdTimer=null;}));choice.addEventListener("click",event=>{if(suppressClick){event.preventDefault();event.stopImmediatePropagation();suppressClick=false;}},true);choice.addEventListener("contextmenu",event=>event.preventDefault());}
 choice.addEventListener("click",async()=>{s.activePersonId=id;await persistAndConfirm(s);render();});assignmentChoices.appendChild(choice);});
 assignmentBar.appendChild(assignmentChoices);wrap.appendChild(assignmentBar);
 const areas=(p.stockAreas||[]).filter(area=>area.catalogVisible!==false),categories=(p.stockCategories||[]).filter(category=>category.catalogVisible!==false),products=p.stockProducts||[];
 let [areaId,categoryId]=catalogSelection;
 if(areaId&&areaId!=="__menus__"&&!areas.some(area=>String(area.id)===String(areaId))){areaId="";categoryId="";}
 if(!areaId&&areas.length)areaId=areas[0].id;
 const currentCategories=categories.filter(cat=>String(cat.area)===String(areaId));
 if(areaId!=="__menus__"&&!currentCategories.some(cat=>String(cat.id)===String(categoryId)))categoryId=currentCategories[0]?.id||"";
 catalogSelection=[areaId,categoryId];
 const navWindow=document.createElement("section");navWindow.className="card atlas-pos-navigation-window";const mainWindow=document.createElement("div");mainWindow.className="atlas-pos-main-window";
 const main=document.createElement("nav");main.className="atlas-pos-main-categories";main.setAttribute("aria-label","Catalogues");
 areas.forEach(area=>{const b=document.createElement("button");b.type="button";b.className="atlas-pos-main-category"+(String(areaId)===String(area.id)?" is-active":"");b.textContent=area.name;b.onclick=()=>{catalogSelection=[area.id,(categories.find(c=>String(c.area)===String(area.id))||{}).id||""];render();};main.appendChild(b);});
 const mb=document.createElement("button");mb.type="button";mb.className="atlas-pos-main-category"+(areaId==="__menus__"?" is-active":"");mb.textContent="Menus";mb.onclick=()=>{catalogSelection=["__menus__",""];render();};main.appendChild(mb);
 mainWindow.appendChild(main);navWindow.appendChild(mainWindow);
 const categoryWindow=document.createElement("div");categoryWindow.className="atlas-pos-category-window";
 const sub=document.createElement("nav");sub.className="atlas-pos-subcategories";sub.setAttribute("aria-label","Catégories");
 if(areaId==="__menus__"){(p.stockMenus||[]).filter(x=>x.active!==false).forEach(menu=>{const b=document.createElement("button");b.type="button";b.className="atlas-pos-subcategory";b.textContent=menu.name+" · "+Number(menu.price||0).toFixed(2)+" €";b.onclick=()=>openAdminMenuSelection(menu.id,s.id);sub.appendChild(b);});if(!sub.childElementCount)sub.appendChild(Object.assign(document.createElement("span"),{className:"empty-state",textContent:"Aucun menu disponible."}));}
 else{const roots=currentCategories.filter(cat=>!cat.parentCategoryId);roots.forEach(cat=>{const count=products.filter(x=>String(x.categoryId)===String(cat.id)).length,children=currentCategories.filter(child=>String(child.parentCategoryId)===String(cat.id)).length;const b=document.createElement("button");b.type="button";b.className="atlas-pos-subcategory"+(String(categoryId)===String(cat.id)?" is-active":"");b.textContent=cat.name+(children?" ▸":"")+" · "+count;b.onclick=()=>{catalogSelection=[areaId,cat.id];render();};sub.appendChild(b);});const selected=currentCategories.find(cat=>String(cat.id)===String(categoryId));if(selected?.parentCategoryId){const parent=currentCategories.find(cat=>String(cat.id)===String(selected.parentCategoryId));if(parent){const back=document.createElement("button");back.type="button";back.className="atlas-pos-subcategory atlas-pos-category-back";back.textContent="‹ "+parent.name;back.onclick=()=>{catalogSelection=[areaId,parent.id];render();};sub.appendChild(back);}}if(!sub.childElementCount)sub.appendChild(Object.assign(document.createElement("span"),{className:"empty-state",textContent:"Aucune sous-catégorie."}));}
 categoryWindow.appendChild(sub);navWindow.appendChild(categoryWindow);wrap.appendChild(navWindow);const productsWindow=document.createElement("section");productsWindow.className="card atlas-pos-products-window";const pane=document.createElement("div");pane.className="atlas-pos-products";
 if(areaId==="__menus__")pane.appendChild(Object.assign(document.createElement("p"),{className:"product-help",textContent:"Sélectionne un menu dans la rangée ci-dessus."}));
 else{const category=categories.find(x=>String(x.id)===String(categoryId));if(category)pane.appendChild(Object.assign(document.createElement("h3"),{className:"atlas-pos-category-title",textContent:category.name}));
 const grid=document.createElement("div");grid.className="product-grid";
 categories.filter(child=>String(child.parentCategoryId)===String(categoryId)).forEach(child=>{const tile=document.createElement("button");tile.type="button";tile.className="product-button product-category-tile";tile.setAttribute("aria-label","Ouvrir la sous-catégorie "+child.name);tile.append(Object.assign(document.createElement("strong"),{textContent:child.name}),Object.assign(document.createElement("small"),{textContent:"Voir les articles"}));tile.onclick=()=>{catalogSelection=[areaId,child.id];render();};grid.appendChild(tile);});
 products.filter(x=>String(x.categoryId)===String(categoryId)).forEach(product=>{
  const qty=getAdminPreviewStockQuantity(product.id,p,s),stockClass=qty>=15?"product-rose":qty>=10?"product-violet":qty>0?"product-red":"product-black product-unavailable";
  const b=document.createElement("button");b.type="button";b.className="product-button "+stockClass;b.disabled=qty<=0;b.dataset.stockProductId=String(product.id);b.style.touchAction="manipulation";
  const name=Object.assign(document.createElement("strong"),{textContent:product.name}),label=document.createElement("small");label.dataset.stockQuantityLabel="true";label.textContent=qty===0?"Victime de son succès":"Restant : "+qty+" "+(product.unit||"unité");b.append(name,label);if(product.price!==null&&product.price!==undefined&&product.price!==""){const price=Object.assign(document.createElement("small"),{textContent:Number(product.price).toFixed(2)+" €"});b.append(price);}
  const wineEmojiMap={aperitif:"🥂",seafood:"🦐",fish:"🐟",white_meat:"🍗",red_meat:"🥩",charcuterie:"🥓",cheese:"🧀",vegetables:"🥬",dessert:"🍰",spicy:"🌶️"};const wineSource=product.wineSourceProductId?(p.stockProducts||[]).find(item=>String(item.id)===String(product.wineSourceProductId)):null;const effectivePairings=product.wineSourceProductId?(wineSource?.winePairings||[]):(product.winePairings||[]);const wineBadges=Array.isArray(effectivePairings)?effectivePairings.map(key=>wineEmojiMap[key]).filter(Boolean).join(" "):"";if(wineBadges)b.appendChild(Object.assign(document.createElement("small"),{className:"wine-pairing-badges",textContent:wineBadges}));
  const hasRequiredOptions=()=>{const category=(p.stockCategories||[]).find(x=>String(x.id)===String(product.categoryId));const ids=[...(category?.optionGroupIds||[]),...(product.categoryOptionGroupIds||[]),...(product.optionGroupIds||[])];const groups=(p.optionGroups||[]).filter(group=>ids.includes(group.id));const categoryName=String(category?.name||"").toLocaleLowerCase("fr-FR");return groups.some(group=>group.required===true)||(categoryName.includes("viande")&&!groups.some(group=>String(group.name||"").toLocaleLowerCase("fr-FR").includes("cuisson")));};
  const handleShortPress=()=>{if(hasRequiredOptions())openAdminProductOptions(s.id,product.id);else addProduct(s.id,product.id,1,"",[],"");};
  let timer=null,activePointer=null,longPress=false,suppressNextClick=false,suppressClickTimer=null;
  const finishPress=(event,cancelled=false)=>{
   if(activePointer!==event.pointerId)return;
   clearTimeout(timer);timer=null;activePointer=null;adminProductPressFinishers.delete(event.pointerId);
   if(cancelled)return;
   if(longPress){
    suppressNextClick=true;
    clearTimeout(suppressClickTimer);
    suppressClickTimer=setTimeout(()=>{suppressNextClick=false;},500);
   }
  };
  b.addEventListener("pointerdown",event=>{
   if((event.button!==undefined&&event.button!==0)||event.isPrimary===false||activePointer!==null)return;
   activePointer=event.pointerId;longPress=false;
   adminProductPressFinishers.set(event.pointerId,finishPress);
   timer=setTimeout(()=>{
    timer=null;if(activePointer!==event.pointerId)return;
    longPress=true;
    if(navigator.vibrate)navigator.vibrate(25);
    openAdminProductOptions(s.id,product.id);
   },650);
  });
  b.addEventListener("pointerleave",event=>{
   if(activePointer===event.pointerId&&!longPress){
    clearTimeout(timer);timer=null;activePointer=null;adminProductPressFinishers.delete(event.pointerId);
   }
  });
  b.addEventListener("contextmenu",event=>event.preventDefault());
  b.addEventListener("click",event=>{
   if(suppressNextClick){event.preventDefault();event.stopPropagation();suppressNextClick=false;clearTimeout(suppressClickTimer);return;}
   handleShortPress();
  });grid.appendChild(b);
 });
 if(!grid.childElementCount)grid.appendChild(Object.assign(document.createElement("p"),{className:"empty-state",textContent:"Aucun produit dans cette catégorie."}));pane.appendChild(grid);}
 productsWindow.appendChild(pane);wrap.appendChild(productsWindow);return wrap;
}
function showStockNotification(product,remaining){
 const old=document.querySelector(".stock-notification");if(old)old.remove();
 const unit=product.unit||"unité";
 const message=remaining<=0?product.name+" : stock épuisé (0 "+unit+").":"Attention : il reste "+remaining+" "+unit+" de "+product.name+".";
 const notice=document.createElement("div");
 const level=remaining<=0?"empty":remaining===1?"critical":remaining<=3?"urgent":remaining<=5?"warning":"normal";
 notice.className="stock-notification stock-notification--"+level;
 notice.setAttribute("role","status");notice.setAttribute("aria-live","polite");notice.textContent=message;
 document.body.appendChild(notice);
 window.setTimeout(()=>{if(notice.isConnected)notice.remove();},3200);
}
function refreshAdminCartOnly(session,p){
 const tableId=String(session.id);
 const overlay=document.querySelector(".admin-table-window-overlay");
 if(!overlay)return;
 const currentCart=[...overlay.querySelectorAll("[data-pad-order-cart]")].find(cart=>cart.dataset.padOrderCart===tableId);
 if(!currentCart)return;

 const host=document.createElement("div");
 renderDetail(host,session,p);
 const nextCart=host.querySelector("[data-pad-order-cart]");
 if(!nextCart)return;

 const expanded=currentCart.classList.contains("is-expanded");
 nextCart.classList.toggle("is-expanded",expanded);
 nextCart.querySelector(".atlas-order-toggle")?.setAttribute("aria-expanded",String(expanded));
 currentCart.replaceWith(nextCart);

 const productsById=new Map((p.stockProducts||[]).map(product=>[String(product.id),product]));
 overlay.querySelectorAll(".product-button[data-stock-product-id]").forEach(button=>{
  const product=productsById.get(String(button.dataset.stockProductId));
  if(!product)return;
  const quantity=getAdminPreviewStockQuantity(product.id,p,session);
  const label=button.querySelector("[data-stock-quantity-label]");
  if(label)label.textContent=quantity===0?"Victime de son succès":"Restant : "+quantity+" "+(product.unit||"unité");
  button.disabled=quantity<=0;
  button.classList.toggle("product-unavailable",quantity<=0);
 });
}
async function addProduct(id,productId,quantity=1,cuisson="",options=[],note=""){
 const {p,session}=current();if(!session||String(session.id)!==String(id))return;
 const product=(p.stockProducts||[]).find(x=>String(x.id)===String(productId));if(!product)return;
 const available=getAdminPreviewStockQuantity(product.id,p,session);if(available<=0){showStockNotification(product,0);return;}
 const n=Number(quantity);if(!Number.isFinite(n)||n<=0||n>available){showStockNotification(product,available);return;}
 const mainRequirement=getAdminStockRequirement(product,n,p);const deltas=new Map();if(mainRequirement.quantity>0)deltas.set(String(mainRequirement.product.id),mainRequirement.quantity);const recipeNeeds=getAdminRecipeNeeds(product,n,p);if(Array.isArray(product.recipeIngredients)&&product.recipeIngredients.length&&!recipeNeeds){alert("Vérifie les unités et les quantités de la recette de "+product.name+".");return;}if(recipeNeeds)for(const [sid,amount] of recipeNeeds)deltas.set(sid,(deltas.get(sid)||0)+amount);
 (options||[]).forEach(o=>{if(o.stockProductId)deltas.set(String(o.stockProductId),(deltas.get(String(o.stockProductId))||0)+(Number(o.stockQuantity)||0)*n);});
 for(const [stockId,needed] of deltas){const stock=(p.stockProducts||[]).find(x=>String(x.id)===stockId);if(!stock||Number(stock.quantity||0)<needed){alert("Stock insuffisant pour "+(stock?.name||product.name)+". Disponible : "+(Number(stock?.quantity)||0)+" "+(stock?.unit||"unité")+".");return;}}
 const optionKey=list=>JSON.stringify((list||[]).map(o=>[String(o.groupId||""),String(o.id||"")]).sort((x,y)=>(x[0]+"|"+x[1]).localeCompare(y[0]+"|"+y[1])));
 const personId=String(session.activePersonId||"");
 // Un ajout du catalogue ne rejoint jamais une ligne déjà en attente.
 const existing=session.items.find(x=>x.dispatchStatus!=="waiting"&&String(x.productId)===String(product.id)&&String(x.cuisson||"")===String(cuisson||"")&&optionKey(x.options)===optionKey(options)&&String(x.note||"")===String(note||"")&&String(x.personId||"")===personId);
 if(existing){existing.quantity=Number(((Number(existing.quantity)||0)+n).toFixed(3));}
 else session.items.push({productId:String(product.id),name:product.name,price:Number(product.price)||0,quantity:n,unit:product.unit||"unité",cuisson:String(cuisson||""),options:options||[],note:String(note||""),stockDeducted:false,optionStockDeductedQuantity:0,personId});
 adminSuppressTableUpdateRender=true;let saved=false;try{saved=await persistAndConfirm(session,payload=>payload.stockProducts=p.stockProducts);}finally{adminSuppressTableUpdateRender=false;}if(saved)refreshAdminCartOnly(session,p);else render();
}
async function removeDraft(id,index){
 const {p,session}=current();
 if(!session||String(session.id)!==String(id)||!Array.isArray(session.items)||!Number.isInteger(index)||!session.items[index]){
  console.error("Atlas Admin trash: invalid current line",{id,index,sessionId:session?.id,itemCount:session?.items?.length});
  alert("Impossible de retrouver cette ligne dans la table affichée. Ferme puis rouvre la table.");
  return false;
 }
 const line=session.items[index],quantity=Math.max(1,Number(line.quantity)||1);
 const stockDeltas=new Map(),addStock=(stockId,amount)=>{const key=String(stockId||""),value=Number(amount);if(!key||!Number.isFinite(value)||value<0)return false;if(value>0)stockDeltas.set(key,(stockDeltas.get(key)||0)+value);return true;};
 const fail=message=>{alert(message);return false;};
 if(line.type==="menu"){
  for(const selection of line.menuSelections||[]){
   if(Array.isArray(selection.stockDeductions)){
    for(const deduction of selection.stockDeductions){
     if(!addStock(deduction.stockProductId,(Number(deduction.quantity)||0)*quantity))return fail("Une trace de stock du menu est invalide. Suppression interrompue.");
    }
    continue;
   }
   const product=(p.stockProducts||[]).find(item=>String(item.id)===String(selection.productId));
   if(!product)return fail("Un composant du menu est introuvable. Suppression interrompue pour préserver le stock.");
   const requirement=getAdminStockRequirement(product,quantity,p);
   if(!requirement?.product||!Number.isFinite(requirement.quantity)||requirement.quantity<0)return fail("La liaison de stock de "+product.name+" est invalide. Suppression interrompue.");
   if(requirement.quantity>0)addStock(requirement.product.id,requirement.quantity);
   const recipeNeeds=getAdminRecipeNeeds(product,quantity,p);
   if(Array.isArray(product.recipeIngredients)&&product.recipeIngredients.length&&!recipeNeeds)return fail("La recette du composant "+product.name+" est invalide. Suppression interrompue.");
   if(recipeNeeds)for(const [stockId,amount] of recipeNeeds)addStock(stockId,amount);
   for(const option of selection.options||[])if(option.stockProductId)addStock(option.stockProductId,(Number(option.stockQuantity)||1)*quantity);
  }
 }else{
  if(line.stockDeducted===true){
   const source=(p.stockProducts||[]).find(item=>String(item.id)===String(line.productId));
   if(!source)return fail("Le produit d'origine est introuvable. Suppression interrompue pour préserver le stock.");
   const requirement=getAdminStockRequirement(source,quantity,p);
   if(!requirement?.product||!Number.isFinite(requirement.quantity)||requirement.quantity<0)return fail("La liaison de stock de "+source.name+" est invalide. Suppression interrompue.");
   if(requirement.quantity>0)addStock(requirement.product.id,requirement.quantity);
   const savedRecipe=Array.isArray(line.recipeStockDeductions)?line.recipeStockDeductions:null;
   if(Array.isArray(source.recipeIngredients)&&source.recipeIngredients.length&&(!savedRecipe||!savedRecipe.length))return fail("Suppression impossible : cette recette a été déduite sans historique de consommation. Fais vérifier le stock avant de la retirer.");
   const recipeNeeds=savedRecipe?new Map(savedRecipe.map(item=>[String(item.stockProductId),Number(item.quantity)||0])):getAdminRecipeNeeds(source,quantity,p);
   if(Array.isArray(source.recipeIngredients)&&source.recipeIngredients.length&&!recipeNeeds)return fail("La recette de "+source.name+" est invalide. Suppression interrompue.");
   if(recipeNeeds)for(const [stockId,amount] of recipeNeeds)if(!addStock(stockId,amount))return fail("Une trace de recette est invalide. Suppression interrompue.");
  }
  const tracked=Math.min(quantity,Math.max(0,Number(line.optionStockDeductedQuantity)||0));
  if(tracked>0)for(const option of line.options||[])if(option.stockProductId&&!addStock(option.stockProductId,(Number(option.stockQuantity)||0)*tracked))return fail("Une déduction d'option est invalide. Suppression interrompue.");
 }
 for(const [stockId,amount] of stockDeltas){
  const stock=(p.stockProducts||[]).find(item=>String(item.id)===stockId);
  if(!stock)return fail("Un composant de stock lié à cet article est introuvable. Suppression interrompue pour éviter une perte de stock.");
  if(!Number.isFinite(Number(stock.quantity)||0))return fail("La quantité de stock de "+(stock.name||"ce composant")+" est invalide. Suppression interrompue.");
 }
 const beforeItems=JSON.parse(JSON.stringify(session.items)),beforeStock=(p.stockProducts||[]).map(item=>({id:String(item.id),quantity:Number(item.quantity)||0,updatedAt:item.updatedAt||""}));
 const now=new Date().toISOString();
 stockDeltas.forEach((amount,stockId)=>{const stock=(p.stockProducts||[]).find(item=>String(item.id)===stockId);stock.quantity=Number(((Number(stock.quantity)||0)+amount).toFixed(6));stock.updatedAt=now;});
 session.items.splice(index,1);
 const saved=await persistAndConfirm(session,payload=>{payload.stockProducts=p.stockProducts;});
 if(!saved){
  session.items=beforeItems;
  const previousById=new Map(beforeStock.map(item=>[item.id,item]));
  (p.stockProducts||[]).forEach(item=>{const previous=previousById.get(String(item.id));if(previous){item.quantity=previous.quantity;item.updatedAt=previous.updatedAt;}});
  return false;
 }
 return true;
}
async function freshAdminLockedTable(id){
 const initial=current().session;
 if(!initial||String(initial.id)!==String(id)){
  alert("Cette table n’est plus active. Actualise les tables.");
  return null;
 }
 if(!hasAdminTableLock(initial)){requireAdminTableLock(initial);return null;}
 if(!await ensureAdminTableLock(initial))return null;
 const latest=current();
 if(!latest.session||String(latest.session.id)!==String(id)){
  alert("Cette table n’est plus active. Actualise les tables.");
  return null;
 }
 return latest;
}
async function recordPayment(id,method,raw){
 if(busy)return;
 busy=true;
 try{
  let latest=await freshAdminLockedTable(id);
  if(!latest)return;
  let {p,session}=latest;
  let data=paymentData(session),t=totals(session,p);
  const tender=String(raw||"").trim()?Math.round(Number(String(raw).replace(/\\s/g,"").replace(",","."))*100):t.dueCents;
  if(!Number.isFinite(tender)||tender<=0||t.dueCents<=0){alert("Montant invalide ou aucun solde à encaisser.");return;}
  if(t.dueCents<=0){alert("Aucun solde à encaisser.");return;}
  // Revalider après toute attente cloud et recalculer sur l'état le plus récent.
  latest=await freshAdminLockedTable(id);
  if(!latest)return;
  ({p,session}=latest);
  data=paymentData(session);t=totals(session,p);
  if(t.dueCents<=0){alert("Le solde de cette table a changé. Vérifie le paiement.");render();return;}
  let amount=tender,change=0,tip=0;
  if(method==="cash"){amount=Math.min(tender,t.dueCents);change=Math.max(0,tender-t.dueCents);}
  else if(method==="card"){amount=Math.min(tender,t.dueCents);tip=Math.max(0,tender-t.dueCents);}
  else if(method==="ancv"||method==="meal_ticket")amount=Math.min(tender,t.dueCents);
  if(amount<=0||amount>t.dueCents){alert("Le paiement dépasse le reste à payer.");return;}
  const allocations=[],creditUses=[];
  if(amount===t.dueCents){
   // Ne consommer que le crédit nécessaire au règlement courant : un excédent
   // antérieur doit rester disponible et ne pas disparaître lors de la clôture.
   let creditToUse=Math.min(amount,data.transactions.filter(x=>!x.voidedAt).reduce((n,x)=>n+paymentCreditAvailable(x),0));
   for(const tx of data.transactions.filter(x=>!x.voidedAt&&paymentCreditAvailable(x)>0)){
    if(creditToUse<=0)break;
    const available=paymentCreditAvailable(tx),use=Math.min(creditToUse,available);
    if(use<=0)continue;
    tx.creditRemainingCents=Math.max(0,available-use);
    creditUses.push({transactionId:tx.id,amountCents:use});creditToUse-=use;
   }
   t.lines.forEach(line=>{let qty=line.remainingQuantity;line.sources.forEach(src=>{const available=Math.max(0,src.quantity-src.paidQuantity),take=Math.min(qty,available);if(take>0){allocations.push({orderId:src.orderId,lineIndex:src.lineIndex,quantity:take,unitCents:src.unitCents,...(src.allocationId?{allocationId:src.allocationId}:{}),...(src.sharePersonId?{sharePersonId:src.sharePersonId}:{})});qty-=take;}});});
  }
  const now=new Date().toISOString(),labels={card:"Carte bancaire",cash:"Espèces",check:"Chèque",ancv:"ANCV",meal_ticket:"Chèque restaurant",meal_card:"Carte restaurant",other:"Autre"};
  data.transactions.push({id:"pay-"+Date.now().toString(36)+Math.random().toString(36).slice(2,7),method,methodLabel:labels[method]||method,amountCents:amount,tenderedCents:tender,changeCents:change,tipCents:tip,allocations,creditUses,createdAt:now,employeeName:"Administration",creditRemainingCents:allocations.length?0:amount});
  session.paymentUpdatedAt=now;
  const ok=await persistAndConfirm(session);
  if(!ok)return;
  if(change)alert("Monnaie à rendre : "+money(change));
  if(tip)alert("Pourboire CB enregistré : "+money(tip));
  render();
 }finally{busy=false;}
}
async function applyDiscount(id,type="remise"){
 let latest=await freshAdminLockedTable(id);
 if(!latest)return;
 let {p,session}=latest,data=paymentData(session),t=totals(session,p);
 if(data.transactions.some(x=>!x.voidedAt)){alert("Les remises et offres doivent être appliquées avant le premier encaissement.");return;}
 const raw=prompt(type==="offert"?"Montant offert en euros :":"Montant de la remise en euros :","0,00");
 if(raw===null)return;
 latest=await freshAdminLockedTable(id);
 if(!latest)return;
 ({p,session}=latest);data=paymentData(session);t=totals(session,p);
 const amount=Math.round(Number(raw.replace(",","."))*100);
 if(!Number.isInteger(amount)||amount<=0||amount>t.subtotalCents-data.discountCents){alert("Montant invalide ou solde modifié. Vérifie puis réessaie.");return;}
 if(data.transactions.some(x=>!x.voidedAt)){alert("Un encaissement a été enregistré entre-temps. La remise n'est plus possible.");return;}
 data.discountCents=(Number(data.discountCents)||0)+amount;
 data.notes.push({type,amountCents:amount,createdAt:new Date().toISOString(),by:"Administration"});
 if(await persistAndConfirm(session))render();
}
async function addPaymentNote(id){
 let latest=await freshAdminLockedTable(id);
 if(!latest)return;
 const note=prompt("Note interne sur l’encaissement :");
 if(!note?.trim())return;
 latest=await freshAdminLockedTable(id);
 if(!latest)return;
 paymentData(latest.session).notes.push({type:"note",text:note.trim(),createdAt:new Date().toISOString(),by:"Administration"});
 if(await persistAndConfirm(latest.session))render();
}
async function voidPayment(id,txId){
 let latest=await freshAdminLockedTable(id);
 if(!latest)return;
 let data=paymentData(latest.session),tx=data.transactions.find(x=>x.id===txId);
 if(!tx||tx.voidedAt)return;
 if(data.transactions.some(x=>!x.voidedAt&&(x.creditUses||[]).some(u=>u.transactionId===txId))){alert("Ce paiement a déjà servi à couvrir des articles. Annule d'abord le paiement qui l'utilise.");return;}
 if(!confirm("Annuler ce paiement de "+money(tx.amountCents)+" ? L'opération restera dans l'historique."))return;
 latest=await freshAdminLockedTable(id);
 if(!latest)return;
 data=paymentData(latest.session);tx=data.transactions.find(x=>x.id===txId);
 if(!tx||tx.voidedAt){alert("Ce paiement a déjà été modifié. Actualise l'historique.");return;}
 if(data.transactions.some(x=>!x.voidedAt&&(x.creditUses||[]).some(u=>u.transactionId===txId))){alert("Ce paiement est maintenant utilisé par un autre règlement. Annulation refusée.");return;}
 restorePaymentCredits(data,tx.creditUses);
 tx.voidedAt=new Date().toISOString();tx.voidedBy="Administration";
 if(await persistAndConfirm(latest.session))render();
}
async function closeTable(id){
 let latest=await freshAdminLockedTable(id);
 if(!latest)return;
 let {p,session}=latest,t=totals(session,p);
 if(t.dueCents>0){alert("Impossible de clôturer : il reste "+money(t.dueCents)+" à encaisser.");return;}
 if(!confirm("Clôturer la table "+session.tableName+" ?"))return;
 latest=await freshAdminLockedTable(id);
 if(!latest)return;
 ({p,session}=latest);t=totals(session,p);
 if(t.dueCents>0){alert("Impossible de clôturer : il reste "+money(t.dueCents)+" à encaisser.");return;}
 const map=p.employeePadSessionsByEmployee||{},owner=String(session.ownerInviteId||session.employeeSessionKey||"");
 const entry=map[owner];
 if(!owner||!entry||!Array.isArray(entry.activeTables)){alert("Impossible de clôturer : le propriétaire de cette table est introuvable. Actualise les tables.");return;}
 const activeIndex=entry.activeTables.findIndex(item=>String(item?.id)===String(session.id));
 if(activeIndex<0){alert("Impossible de clôturer : cette table n’est plus active dans la session de son propriétaire. Actualise les tables.");return;}
 entry.activeTables.splice(activeIndex,1);
 entry.completedOrders=Array.isArray(entry.completedOrders)?entry.completedOrders:[];
 entry.completedOrders.unshift({...session,closedAt:new Date().toISOString(),revenue:t.totalCents/100});
 const locks=p.activeTableLocks&&typeof p.activeTableLocks==="object"?p.activeTableLocks:{};
 Object.entries(locks).forEach(([key,lock])=>{
  if(!lock||typeof lock!=="object")return;
  const sameOwner=String(lock.ownerInviteId||"")===owner;
  const sameSession=String(lock.sessionId||"")===String(session.id);
  const sameFloor=Boolean(session.floorTableId)&&String(lock.floorTableId||"")===String(session.floorTableId);
  const sameName=sameOwner&&String(lock.tableName||"").trim().toLocaleLowerCase("fr-FR")===String(session.tableName||"").trim().toLocaleLowerCase("fr-FR");
  if(sameSession||sameFloor||sameName)delete locks[key];
 });
 p.activeTableLocks=locks;entry.updatedAt=new Date().toISOString();
 if(session.floorTableId&&p.floorPlanTableStates)p.floorPlanTableStates[session.floorTableId]=false;
 p.employeePadSessionsByEmployee=map;if(!await writeAndConfirm(p))return;
 document.querySelector(".admin-table-window-overlay")?.remove();selectedId="";render();
}
function reservationForCurrentService(p,tableName){
 const now=new Date(),key=[now.getFullYear(),String(now.getMonth()+1).padStart(2,"0"),String(now.getDate()).padStart(2,"0")].join("-");
 const current=String(now.getHours()).padStart(2,"0")+":"+String(now.getMinutes()).padStart(2,"0");
 const exception=p.exceptions?.[key],dayIndex=(now.getDay()+6)%7,day=p.weekly?.[dayIndex]||{};
 const services=exception?.type==="closed"?[]:
   exception?.type==="custom"?Object.entries(exception.services||{}).filter(([,v])=>v?.enabled).map(([serviceKey,v])=>({serviceKey,...v})):
   ["lunch","dinner"].filter(serviceKey=>day[serviceKey]?.enabled).map(serviceKey=>({serviceKey,...day[serviceKey]}));
 if(!services.some(service=>{const start=String(service.start||"").slice(0,5),end=String(service.end||"").slice(0,5);return start&&end&&current>=start&&current<end;}))return null;
 const wanted=String(tableName).trim().toLocaleLowerCase("fr-FR");
 return (p.reservations||[]).find(r=>{
   if(!r||!r.table||["cancelled","arrived","no_show"].includes(String(r.status||"").toLowerCase()))return false;
   if(String(r.table).trim().toLocaleLowerCase("fr-FR")!==wanted)return false;
   const d=new Date(r.date);if(!Number.isFinite(d.getTime()))return false;
   const dk=[d.getFullYear(),String(d.getMonth()+1).padStart(2,"0"),String(d.getDate()).padStart(2,"0")].join("-");
   if(dk!==key)return false;
   const time=String(d.getHours()).padStart(2,"0")+":"+String(d.getMinutes()).padStart(2,"0");
   return services.some(service=>{const start=String(service.start||"").slice(0,5),end=String(service.end||"").slice(0,5);return start&&end&&time>=start&&time<end;});
 })||null;
}
function confirmReservedTable(reservation,tableName){
 return new Promise(resolve=>{
  const overlay=document.createElement("div");overlay.className="admin-table-window-overlay reserved-table-warning-overlay";
  const modal=document.createElement("section");modal.className="admin-table-window admin-table-pad-window reserved-table-warning-dialog";modal.setAttribute("role","dialog");modal.setAttribute("aria-modal","true");
  const kicker=document.createElement("p");kicker.className="reserved-table-warning-kicker";kicker.textContent="RÉSERVATION";
  const title=document.createElement("h2");title.className="reserved-table-warning-title";title.textContent="Attention, la table est réservée";
  const detail=document.createElement("p");detail.className="reserved-table-warning-detail";detail.textContent="La table "+tableName+" est réservée pour "+reservation.name+" à "+new Date(reservation.date).toLocaleTimeString("fr-FR",{hour:"2-digit",minute:"2-digit"})+".";
  const actions=document.createElement("div");actions.className="reserved-table-warning-actions";
  const finish=value=>{overlay.remove();resolve(value);};
  const cancel=document.createElement("button");cancel.type="button";cancel.className="reserved-table-warning-secondary";cancel.textContent="Annuler";cancel.onclick=()=>finish("cancel");
  const open=document.createElement("button");open.type="button";open.className="reserved-table-warning-secondary";open.textContent="Ouvrir la table";open.onclick=()=>finish("open");
  const booking=document.createElement("button");booking.type="button";booking.className="reserved-table-warning-primary";booking.textContent="Réservation";booking.onclick=()=>finish("reservation");
  actions.append(cancel,open,booking);modal.append(kicker,title,detail,actions);overlay.appendChild(modal);
  overlay.addEventListener("click",event=>{if(event.target===overlay)finish("cancel");});document.body.appendChild(overlay);
 });
}
async function openAdminTable(){
 const tableName=await new Promise(resolve=>{
  const overlay=document.createElement("div");overlay.className="admin-table-window-overlay";
  const modal=document.createElement("section");modal.className="admin-table-window admin-table-pad-window";modal.setAttribute("role","dialog");modal.setAttribute("aria-modal","true");
  const heading=document.createElement("h2");heading.textContent="Ouvrir une nouvelle table";
  const label=document.createElement("label");label.textContent="Numéro ou nom de la table";
  const input=document.createElement("input");input.type="text";input.inputMode="numeric";input.pattern="[0-9]*";input.autocomplete="off";input.placeholder="N° de table";input.className="admin-table-edit-input";
  const actions=document.createElement("div");actions.className="modal-actions";
  const cancel=document.createElement("button");cancel.type="button";cancel.textContent="Annuler";
  const confirmButton=document.createElement("button");confirmButton.type="button";confirmButton.className="primary";confirmButton.textContent="Continuer";
  const finish=value=>{overlay.remove();resolve(value);};
  cancel.onclick=()=>finish(null);confirmButton.onclick=()=>finish(input.value.trim());
  input.addEventListener("keydown",event=>{if(event.key==="Enter"){event.preventDefault();finish(input.value.trim());}if(event.key==="Escape")finish(null);});
  actions.append(cancel,confirmButton);modal.append(heading,label,input,actions);overlay.appendChild(modal);document.body.appendChild(overlay);
  input.focus();input.select();
 });
 if(tableName===null||!tableName)return;
 const {p,all}=current();
 const reserved=reservationForCurrentService(p,tableName);let reservedMode="open";
 if(reserved){reservedMode=await confirmReservedTable(reserved,tableName);if(reservedMode==="cancel")return;if(reservedMode==="reservation"){reserved.status="arrived";reserved.arrivedAt=new Date().toISOString();}}
 const existing=all.find(s=>String(s.tableName||"").toLocaleLowerCase("fr-FR")===tableName.toLocaleLowerCase("fr-FR"));
 if(existing){if(!await showAdminExistingTableDialog(existing))return;selectedId=String(existing.id);render();return;}
 const guestsRaw=prompt("Nombre de couverts :", "2");if(guestsRaw===null)return;
 const guests=reservedMode==="reservation"?Math.max(1,Number(reserved?.guests)||1):Math.floor(Number(guestsRaw));if(!Number.isInteger(guests)||guests<1){alert("Nombre de couverts invalide.");return;}
 const owner="atlas-admin";p.employeePadSessionsByEmployee=p.employeePadSessionsByEmployee||{};
 const entry=p.employeePadSessionsByEmployee[owner]||{employee:{firstName:"Administration",lastName:""},activeTables:[],completedOrders:[]};
 entry.employee=entry.employee||{firstName:"Administration",lastName:""};entry.activeTables=Array.isArray(entry.activeTables)?entry.activeTables:[];
 entry.activeTables.unshift({id:"session-admin-"+Date.now().toString(36)+Math.random().toString(36).slice(2,7),tableName,guests,openedAt:new Date().toISOString(),items:[],employeeName:"Administration",ownerInviteId:owner});
 p.employeePadSessionsByEmployee[owner]=entry;if(await writeAndConfirm(p)){selectedId=entry.activeTables[0].id;render();}
}

function getAdminProductStations(product,p){
 const categoryId=String(product?.categoryId||"");
 if(Array.isArray(p.productionScreens))return p.productionScreens.filter(screen=>(screen.categoryIds||[]).map(String).includes(categoryId)).map(screen=>String(screen.id));
 const category=(p.stockCategories||[]).find(x=>String(x.id)===categoryId);
 const area=category?(p.stockAreas||[]).find(x=>String(x.id)===String(category.area)):null;
 const areaId=String(area?.id||category?.area||"").toLocaleLowerCase("fr-FR"),areaName=String(area?.name||"").toLocaleLowerCase("fr-FR");
 return [areaId==="salle"||areaId==="bar"||areaName.includes("bar")?"bar":"cuisine"];
}
function getAdminProductStation(product,p){return getAdminProductStations(product,p)[0]||"none";}
function createAdminQuantityStepper(initial,min,max,onChange){let value=Math.max(min,Math.min(max,Number(initial)||0));const wrap=document.createElement("div");wrap.className="atlas-quantity-stepper";wrap.style.cssText="display:inline-flex;align-items:center;gap:10px;flex-shrink:0;padding:4px;border:1px solid #354158;border-radius:14px;background:#111827;";const make=(label,delta)=>{const button=document.createElement("button");button.type="button";button.textContent=label;button.setAttribute("aria-label",delta<0?"Diminuer la quantité":"Augmenter la quantité");button.style.cssText="width:42px;height:42px;min-width:42px;border:0;border-radius:10px;background:#263247;color:#fff;font-size:25px;font-weight:700;line-height:1;touch-action:manipulation;";button.onclick=()=>{value=Math.max(min,Math.min(max,value+delta));render();onChange(value);};return button;};const number=document.createElement("strong");number.style.cssText="min-width:30px;text-align:center;font-size:19px;font-variant-numeric:tabular-nums;color:#fff;";const minus=make("−",-1),plus=make("+",1);function render(){number.textContent=String(value);minus.disabled=value<=min;plus.disabled=value>=max;minus.style.opacity=minus.disabled?".35":"1";plus.style.opacity=plus.disabled?".35":"1";}wrap.append(minus,number,plus);render();return {element:wrap,getValue:()=>value};}
function openAdminWaitingQuantity(sessionId,index){
 const {session,p}=current();const line=session?.items?.[index];if(!session||String(session.id)!==String(sessionId)||!line||line.type==="menu")return;
 const source=(p.stockProducts||[]).find(x=>String(x.id)===String(line.productId));
 if(line.stockDeducted===true&&Array.isArray(source?.recipeIngredients)&&source.recipeIngredients.length&&(!Array.isArray(line.recipeStockDeductions)||!line.recipeStockDeductions.length)){
  alert("Mise en attente impossible : cette recette a déjà été déduite sans historique de consommation. Fais vérifier le stock avant de la fractionner.");
  return;
 }
 const total=Math.max(0,Number(line.quantity)||0),overlay=document.createElement("div"),modal=document.createElement("section");
 overlay.className="product-options-overlay admin-table-product-options-overlay";modal.className="product-options-modal";modal.setAttribute("role","dialog");modal.setAttribute("aria-modal","true");
 modal.append(Object.assign(document.createElement("p"),{className:"kicker",textContent:"MISE EN ATTENTE"}),Object.assign(document.createElement("h2"),{textContent:line.name}),Object.assign(document.createElement("p"),{className:"product-help",textContent:"Quelle quantité veux-tu mettre en attente ?"}));
 const field=document.createElement("div");field.className="product-option-choice";field.style.cssText="display:flex;align-items:center;justify-content:space-between;gap:14px;";field.appendChild(Object.assign(document.createElement("span"),{textContent:"Quantité à mettre en attente",style:"flex:1;min-width:0;"}));const stepper=createAdminQuantityStepper(total,1,total,()=>{});field.appendChild(stepper.element);modal.appendChild(field);
 modal.appendChild(Object.assign(document.createElement("small"),{className:"product-help",textContent:"Sur "+total+" · les autres articles resteront envoyables normalement."}));
 const actions=document.createElement("div");actions.className="product-options-actions";
 const cancel=document.createElement("button");cancel.type="button";cancel.className="small-button";cancel.textContent="Annuler";cancel.onclick=()=>overlay.remove();
 const confirm=document.createElement("button");confirm.type="button";confirm.className="button button-primary";confirm.textContent="Mettre en attente";confirm.onclick=async()=>{
  const qty=stepper.getValue();if(!Number.isInteger(qty)||qty<1||qty>total){alert("Choisis une quantité comprise entre 1 et "+total+".");return;}
  const beforeRaw=localStorage.getItem(KEY),beforeLine=JSON.parse(JSON.stringify(line)),beforeStock=(p.stockProducts||[]).map(item=>({id:String(item.id),quantity:Number(item.quantity)||0,updatedAt:item.updatedAt||""}));
  const now=new Date().toISOString(),remaining=total-qty,tracked=Math.min(total,Math.max(0,Number(line.optionStockDeductedQuantity)||0)),untracked=Math.max(0,qty-tracked),deltas=new Map();
  if(line.stockDeducted!==true){const source=(p.stockProducts||[]).find(x=>String(x.id)===String(line.productId));const recipeNeeds=getAdminRecipeNeeds(source,qty,p);if(Array.isArray(source?.recipeIngredients)&&source.recipeIngredients.length){if(!recipeNeeds){alert("Vérifie la recette et les unités du cocktail.");return;}for(const [sid,amount] of recipeNeeds)deltas.set(sid,(deltas.get(sid)||0)+amount);}else{const req=getAdminStockRequirement(source,qty,p);if(!req.product||!Number.isFinite(req.quantity)){alert("Vérifie le stock de "+(source?.name||"cet article")+".");return;}if(req.quantity>0)deltas.set(String(req.product.id),req.quantity);}}
  (line.options||[]).forEach(o=>{const sid=String(o.stockProductId||""),amount=(Number(o.stockQuantity)||0)*untracked;if(sid&&amount>0)deltas.set(sid,(deltas.get(sid)||0)+amount);});
  for(const [sid,amount] of deltas){const stock=(p.stockProducts||[]).find(x=>String(x.id)===sid);if(!stock||Number(stock.quantity||0)<amount){alert("Stock insuffisant pour "+(stock?.name||line.name)+". Mise en attente annulée.");return;}}
  const source=(p.stockProducts||[]).find(x=>String(x.id)===String(line.productId));
  const savedRecipe=Array.isArray(line.recipeStockDeductions)?line.recipeStockDeductions:null;
  const recipeNeeds=line.stockDeducted===true&&savedRecipe
    ?new Map(savedRecipe.map(item=>[String(item.stockProductId),Number(item.quantity)||0]))
    :getAdminRecipeNeeds(source,total,p);
  if(Array.isArray(source?.recipeIngredients)&&source.recipeIngredients.length&&!recipeNeeds){alert("Vérifie la recette et les unités du cocktail.");return;}
  deltas.forEach((amount,sid)=>{const stock=(p.stockProducts||[]).find(x=>String(x.id)===sid);stock.quantity=Number(((Number(stock.quantity)||0)-amount).toFixed(3));stock.updatedAt=now;});
  const ratio=total>0?qty/total:1;
  const waitingRecipe=recipeNeeds?Array.from(recipeNeeds,([stockProductId,amount])=>({stockProductId,quantity:Number((line.stockDeducted===true?amount*ratio:getAdminRecipeNeeds(source,qty,p)?.get(stockProductId)||0).toFixed(6))})):[];
  const remainingRecipe=recipeNeeds?Array.from(recipeNeeds,([stockProductId,amount])=>({stockProductId,quantity:Number((line.stockDeducted===true?amount*(1-ratio):amount-(getAdminRecipeNeeds(source,qty,p)?.get(stockProductId)||0)).toFixed(6))})).filter(item=>item.quantity>0):[];
  if(remaining>0){
    const waitingLine=JSON.parse(JSON.stringify(line));line.quantity=remaining;
    line.optionStockDeductedQuantity=Math.max(0,tracked-Math.min(qty,tracked));
    if(line.stockDeducted===true)line.recipeStockDeductions=remainingRecipe;
    waitingLine.quantity=qty;waitingLine.recipeStockDeductions=waitingRecipe;waitingLine.stockDeducted=true;waitingLine.optionStockDeductedQuantity=qty;waitingLine.dispatchStatus="waiting";waitingLine.dispatchUpdatedAt=now;session.items.splice(index+1,0,waitingLine);
  }else{line.recipeStockDeductions=waitingRecipe;line.stockDeducted=true;line.optionStockDeductedQuantity=qty;line.dispatchStatus="waiting";line.dispatchUpdatedAt=now;}
  if(await persistAndConfirm(session,payload=>payload.stockProducts=p.stockProducts)){render();overlay.remove();}
  else{
    session.items[index]=beforeLine;
    session.items.splice(index+1,1);
    const previousById=new Map(beforeStock.map(item=>[item.id,item]));
    (p.stockProducts||[]).forEach(item=>{const previous=previousById.get(String(item.id));if(previous){item.quantity=previous.quantity;item.updatedAt=previous.updatedAt;}});
    try{if(beforeRaw===null)localStorage.removeItem(KEY);else localStorage.setItem(KEY,beforeRaw);}catch(error){}
  }
 };
 actions.append(cancel,confirm);modal.appendChild(actions);overlay.appendChild(modal);overlay.onclick=event=>{if(event.target===overlay)overlay.remove();};document.body.appendChild(overlay);
}
async function setAdminDraftWaiting(sessionId,index,waiting){const {session}=current();if(!session||String(session.id)!==String(sessionId)||!session.items?.[index])return;if(waiting){openAdminWaitingQuantity(sessionId,index);return;}const beforeItems=JSON.parse(JSON.stringify(session.items));const line=session.items[index];line.dispatchStatus="ready";line.dispatchUpdatedAt=new Date().toISOString();if(await persistAndConfirm(session))render();else session.items=beforeItems;}
function openAdminWaitingSendPicker(session){
 const overlay=document.createElement("div"),modal=document.createElement("section");overlay.className="product-options-overlay admin-table-product-options-overlay";modal.className="product-options-modal";modal.setAttribute("role","dialog");modal.setAttribute("aria-modal","true");
 modal.append(Object.assign(document.createElement("p"),{className:"kicker",textContent:"ENVOYER LA SUITE"}),Object.assign(document.createElement("h2"),{textContent:"Articles en attente"}),Object.assign(document.createElement("p"),{className:"product-help",textContent:"Indique la quantité à envoyer pour chaque produit. Le reste restera en attente."}));
 const choices=document.createElement("div");choices.className="product-option-choices-list";const selection={lines:[],quantities:{}};
 (session.items||[]).forEach((line,index)=>{if(line.dispatchStatus!=="waiting"||line.type==="menu")return;const total=Math.max(0,Number(line.quantity)||0),row=document.createElement("div"),label=Object.assign(document.createElement("span"),{textContent:total+" × "+(line.name||"Article")+((line.options||[]).length?" · Option : "+line.options.map(o=>o.name).join(", "):" · Sans option")});row.className="product-option-choice";row.style.cssText="display:flex;align-items:center;justify-content:space-between;gap:14px;";label.style.cssText="flex:1;min-width:0;";const stepper=createAdminQuantityStepper(0,0,total,value=>{selection.quantities[index]=value;selection.lines=Object.keys(selection.quantities).filter(key=>selection.quantities[key]>0).map(Number);});stepper.element.setAttribute("aria-label","Quantité à envoyer pour "+(line.name||"Article"));row.append(label,stepper.element);choices.appendChild(row);});
 const actions=document.createElement("div");actions.className="product-options-actions";const cancel=document.createElement("button");cancel.type="button";cancel.className="small-button";cancel.textContent="Annuler";cancel.onclick=()=>overlay.remove();const send=document.createElement("button");send.type="button";send.className="button button-primary";send.textContent="Envoyer les quantités";send.onclick=()=>{if(!selection.lines.length){alert("Indique au moins une quantité à envoyer.");return;}overlay.remove();sendDraft(session.id,selection);};actions.append(cancel,send);modal.append(choices,actions);overlay.appendChild(modal);overlay.onclick=event=>{if(event.target===overlay)overlay.remove();};document.body.appendChild(overlay);
}
function openAdminWaitingPicker(session){
 const overlay=document.createElement("div"),modal=document.createElement("section");overlay.className="product-options-overlay admin-table-product-options-overlay";modal.className="product-options-modal";modal.setAttribute("role","dialog");modal.setAttribute("aria-modal","true");
 modal.append(Object.assign(document.createElement("p"),{className:"kicker",textContent:"MISE EN ATTENTE"}),Object.assign(document.createElement("h2"),{textContent:"Choisir les quantités à mettre en attente"}),Object.assign(document.createElement("p"),{className:"product-help",textContent:"Indique combien d’unités de chaque produit doivent rester en attente. Le reste pourra être envoyé normalement."}));
 const choices=document.createElement("div");choices.className="product-option-choices-list";const selected={};
 (session.items||[]).forEach((line,index)=>{if(line.dispatchStatus==="waiting"||line.type==="menu")return;const total=Math.max(0,Number(line.quantity)||0),row=document.createElement("div"),label=Object.assign(document.createElement("span"),{textContent:total+" × "+(line.name||"Article")+((line.options||[]).length?" · Option : "+line.options.map(option=>option.name).join(", "):" · Sans option")});row.className="product-option-choice";row.style.cssText="display:flex;align-items:center;justify-content:space-between;gap:14px;";label.style.cssText="flex:1;min-width:0;";const stepper=createAdminQuantityStepper(0,0,total,value=>{selected[index]=value;});stepper.element.setAttribute("aria-label","Quantité à mettre en attente pour "+(line.name||"Article"));row.append(label,stepper.element);choices.appendChild(row);});
 const actions=document.createElement("div");actions.className="product-options-actions";const cancel=document.createElement("button");cancel.type="button";cancel.className="small-button";cancel.textContent="Annuler";cancel.onclick=()=>overlay.remove();const confirm=document.createElement("button");confirm.type="button";confirm.className="button button-primary";confirm.textContent="Mettre en attente";confirm.onclick=async()=>{const entries=Object.entries(selected).filter(([,qty])=>qty>0);if(!entries.length){alert("Indique au moins une quantité à mettre en attente.");return;}const beforeItems=JSON.parse(JSON.stringify(session.items)),now=new Date().toISOString();entries.map(([index,qty])=>({index:Number(index),qty})).sort((a,b)=>b.index-a.index).forEach(({index,qty})=>{const line=session.items[index];if(!line)return;const total=Number(line.quantity)||0;if(qty>=total){line.dispatchStatus="waiting";line.dispatchUpdatedAt=now;}else{const waitingLine=JSON.parse(JSON.stringify(line)),tracked=Math.max(0,Number(line.optionStockDeductedQuantity)||0),waitingTracked=Math.min(qty,tracked),ratio=qty/total;line.quantity=total-qty;line.optionStockDeductedQuantity=Math.max(0,tracked-waitingTracked);waitingLine.quantity=qty;waitingLine.optionStockDeductedQuantity=waitingTracked;["stockDeductions","recipeStockDeductions"].forEach(key=>{if(!Array.isArray(line[key]))return;const original=line[key];waitingLine[key]=original.map(item=>({...item,quantity:Number(((Number(item.quantity)||0)*ratio).toFixed(6))}));line[key]=original.map(item=>({...item,quantity:Number(((Number(item.quantity)||0)-Number((Number(item.quantity)||0)*ratio).toFixed(6)).toFixed(6))})).filter(item=>item.quantity>0);});waitingLine.dispatchStatus="waiting";waitingLine.dispatchUpdatedAt=now;session.items.splice(index+1,0,waitingLine);}});if(await persistAndConfirm(session)){render();overlay.remove();}else session.items=beforeItems;};actions.append(cancel,confirm);modal.append(choices,actions);overlay.appendChild(modal);overlay.onclick=event=>{if(event.target===overlay)overlay.remove();};document.body.appendChild(overlay);
}
function openAdminDispatchPicker(session){
 const overlay=document.createElement("div"),modal=document.createElement("section");overlay.className="product-options-overlay admin-table-product-options-overlay";modal.className="product-options-modal";modal.setAttribute("role","dialog");modal.setAttribute("aria-modal","true");
 modal.append(Object.assign(document.createElement("p"),{className:"kicker",textContent:"ENVOYER LA SUITE"}),Object.assign(document.createElement("h2"),{textContent:"Choisir les éléments à préparer"}),Object.assign(document.createElement("p"),{className:"product-help",textContent:"Coche les articles à transmettre. Les éléments non cochés restent dans la commande en cours. Les étapes des menus peuvent être envoyées séparément."}));
 const choices=document.createElement("div");choices.className="product-option-choices-list";const selection={lines:[],menuSteps:{}};
 const add=(label,fn)=>{const row=document.createElement("label"),input=document.createElement("input");row.className="product-option-choice";input.type="checkbox";input.onchange=()=>fn(input.checked);row.append(input,Object.assign(document.createElement("span"),{textContent:label}));choices.appendChild(row);};
 (session.items||[]).forEach((line,index)=>{if(line.dispatchStatus==="waiting")return;if(line.type==="menu"&&(line.menuSelections||[]).length){choices.appendChild(Object.assign(document.createElement("strong"),{textContent:line.name+" × "+(line.quantity||1)}));(line.menuSelections||[]).forEach((step,i)=>add((step.stepName||"Étape")+" : "+(step.name||"Article"),checked=>{const set=new Set(selection.menuSteps[index]||[]);checked?set.add(i):set.delete(i);selection.menuSteps[index]=[...set];}));}else add((Number(line.quantity)||1)+" × "+(line.name||"Article"),checked=>{const set=new Set(selection.lines);checked?set.add(index):set.delete(index);selection.lines=[...set];});});
 const actions=document.createElement("div");actions.className="product-options-actions";const cancel=document.createElement("button");cancel.type="button";cancel.className="small-button";cancel.textContent="Annuler";cancel.onclick=()=>overlay.remove();const send=document.createElement("button");send.type="button";send.className="button button-primary";send.textContent="Envoyer la sélection";send.onclick=()=>{if(!selection.lines.length&&!Object.values(selection.menuSteps).some(x=>x.length)){alert("Sélectionne au moins un article ou une étape de menu.");return;}overlay.remove();sendDraft(session.id,selection);};actions.append(cancel,send);
 modal.append(choices,actions);overlay.appendChild(modal);overlay.onclick=event=>{if(event.target===overlay)overlay.remove();};document.body.appendChild(overlay);
}
const adminDraftSendLocks=new Set();
async function sendDraft(id,selection=null){
 const sendLockKey=String(id||"");
 if(adminDraftSendLocks.has(sendLockKey))return;
 const {p,session}=current();
 if(!session||String(session.id)!==String(id)){alert("Cette table n'est plus disponible. Actualise les tables.");return;}
 if(!Array.isArray(session.items)||!session.items.length){alert("Ajoute au moins un article avant d'envoyer.");return;}
 const beforeItems=JSON.parse(JSON.stringify(session.items)),selected=new Set(selection?(selection.lines||[]):session.items.map((x,i)=>x.dispatchStatus==="waiting"?-1:i).filter(i=>i>=0)),steps=selection?.menuSteps||{},remainingDraft=[],dispatchItems=[];
 session.items.forEach((line,index)=>{if(line.type==="menu"&&(line.menuSelections||[]).length){const chosen=new Set((steps[index]||[]).map(Number)),all=line.menuSelections||[];if(!chosen.size){if(!selection&&line.dispatchStatus!=="waiting")dispatchItems.push(JSON.parse(JSON.stringify(line)));else remainingDraft.push(JSON.parse(JSON.stringify(line)));return;}const picked=all.filter((x,i)=>chosen.has(i)),left=all.filter((x,i)=>!chosen.has(i));if(picked.length){const part=JSON.parse(JSON.stringify(line));part._dispatchSelections=JSON.parse(JSON.stringify(picked));dispatchItems.push(part);if(left.length){const rest=JSON.parse(JSON.stringify(line));rest.menuSelections=JSON.parse(JSON.stringify(left));rest.menuParentSent=true;remainingDraft.push(rest);}}else remainingDraft.push(JSON.parse(JSON.stringify(line)));}else if(selected.has(index)){const total=Number(line.quantity)||0,requested=selection?.quantities?.[index]??total,qty=Math.min(total,Math.max(0,Number(requested)||0));if(qty>0){const part=JSON.parse(JSON.stringify(line));part.quantity=qty;part.optionStockDeductedQuantity=Math.min(qty,Math.max(0,Number(line.optionStockDeductedQuantity)||0));if(line.stockDeducted===true&&Array.isArray(line.recipeStockDeductions)){const ratio=total>0?qty/total:1;part.recipeStockDeductions=line.recipeStockDeductions.map(item=>({...item,quantity:Number(((Number(item.quantity)||0)*ratio).toFixed(6))}));}dispatchItems.push(part);}if(total>qty){const rest=JSON.parse(JSON.stringify(line)),tracked=Math.max(0,Number(line.optionStockDeductedQuantity)||0),sentTracked=Math.min(qty,tracked);rest.quantity=total-qty;rest.optionStockDeductedQuantity=Math.max(0,tracked-sentTracked);if(line.stockDeducted===true&&Array.isArray(line.recipeStockDeductions)){const ratio=total>0?qty/total:0;rest.recipeStockDeductions=line.recipeStockDeductions.map(item=>({...item,quantity:Number(((Number(item.quantity)||0)*(1-ratio)).toFixed(6))})).filter(item=>item.quantity>0.0000001);}remainingDraft.push(rest);}}else remainingDraft.push(JSON.parse(JSON.stringify(line)));});
 if(!dispatchItems.length){alert("Sélectionne au moins un article à envoyer.");return;}
 const grouped=new Map(),pending=new Map();
 for(const line of dispatchItems){
  if(line.type==="menu")continue;
  const productId=String(line.productId||""),quantity=Number(line.quantity)||0,options=Array.isArray(line.options)?line.options:[];
  if(!productId||!Number.isFinite(quantity)||quantity<=0){alert("Une quantité du panier est invalide.");return;}
  const personId=String(line.personId||""),sharePersonIds=Array.isArray(line.sharePersonIds)?line.sharePersonIds.map(String).sort():[];const key=productId+"|"+String(line.cuisson||"")+"|"+options.map(o=>String(o.id)).sort().join(",")+"|"+String(line.note||"")+"|"+personId+"|"+sharePersonIds.join(",");
  const entry=grouped.get(key)||{productId,quantity:0,cuisson:String(line.cuisson||""),options,note:String(line.note||""),optionStockDeductedQuantity:0,recipeStockDeductions:new Map(),personId,sharePersonIds};
  entry.quantity+=quantity;entry.optionStockDeductedQuantity+=Math.min(quantity,Math.max(0,Number(line.optionStockDeductedQuantity)||0));grouped.set(key,entry);
  const source=(p.stockProducts||[]).find(x=>String(x.id)===productId);
  if(line.stockDeducted===true&&Array.isArray(source?.recipeIngredients)&&source.recipeIngredients.length&&(!Array.isArray(line.recipeStockDeductions)||!line.recipeStockDeductions.length)){alert("Envoi impossible : cette recette a déjà été déduite sans historique de consommation. Fais vérifier le stock avant de l'envoyer.");return;}
  let recipeNeeds=null;
  if(line.stockDeducted===true){recipeNeeds=Array.isArray(line.recipeStockDeductions)?new Map(line.recipeStockDeductions.map(item=>[String(item.stockProductId),Number(item.quantity)||0])):getAdminRecipeNeeds(source,quantity,p);}
  else{const req=getAdminStockRequirement(source,quantity,p);if(!req.product||!Number.isFinite(req.quantity)){alert("La bouteille liée à "+(source?.name||"cet article")+" doit avoir une contenance valide.");return;}if(req.quantity>0){const sid=String(req.product.id);pending.set(sid,(pending.get(sid)||0)+req.quantity);}recipeNeeds=getAdminRecipeNeeds(source,quantity,p);if(Array.isArray(source?.recipeIngredients)&&source.recipeIngredients.length&&!recipeNeeds){alert("La recette de "+(source?.name||"ce cocktail")+" contient une unité ou une quantité invalide.");return;}if(recipeNeeds)for(const [sid,amount] of recipeNeeds)pending.set(sid,(pending.get(sid)||0)+amount);}
  if(recipeNeeds)for(const [sid,amount] of recipeNeeds)entry.recipeStockDeductions.set(String(sid),(entry.recipeStockDeductions.get(String(sid))||0)+amount);
  const untracked=Math.max(0,quantity-Math.min(quantity,Math.max(0,Number(line.optionStockDeductedQuantity)||0)));
  if(untracked>0)options.forEach(o=>{const sid=String(o.stockProductId||""),needed=(Number(o.stockQuantity)||0)*untracked;if(sid&&needed>0)pending.set(sid,(pending.get(sid)||0)+needed);});
 }
 const deductions=[];
 for(const [sid,qty] of pending){
  const product=(p.stockProducts||[]).find(x=>String(x.id)===sid);
  if(!product||!Number.isFinite(qty)||qty<=0||Number(product.quantity||0)<qty){alert("Stock insuffisant ou produit introuvable : "+(product?.name||"supplément")+". La commande n'a pas été envoyée.");return;}
  deductions.push({product,quantity:qty});
 }
 const orderItems=[];
 for(const line of grouped.values()){
  const product=(p.stockProducts||[]).find(x=>String(x.id)===line.productId);
  if(!product){alert("Un produit du panier n'existe plus dans le catalogue.");return;}
  const category=(p.stockCategories||[]).find(x=>String(x.id)===String(product.categoryId)),area=category?(p.stockAreas||[]).find(x=>String(x.id)===String(category.area)):null;
  orderItems.push({productId:product.id,name:product.name,cuisson:line.cuisson,options:line.options,note:line.note||"",
   optionStockDeductedQuantity:line.options.some(o=>o.stockProductId)?line.quantity:0,recipeStockDeductions:Array.from(line.recipeStockDeductions||[],([stockProductId,quantity])=>({stockProductId,quantity:Number(quantity.toFixed(6))})),quantity:line.quantity,unit:product.unit||"unité",price:Number(product.price)||0,
   categoryName:category?.name||"",areaId:area?.id||category?.area||"",areaName:area?.name||"",station:getAdminProductStation(product,p),stationIds:getAdminProductStations(product,p),personId:line.personId||"",sharePersonIds:Array.isArray(line.sharePersonIds)?line.sharePersonIds.slice():[]});
 }
 const menuOrderItems=[];dispatchItems.filter(line=>line.type==="menu").forEach(line=>{if(!line.menuParentSent)menuOrderItems.push({productId:String(line.productId||""),name:String(line.name||"Menu"),quantity:Number(line.quantity)||1,price:Number(line.price)||0,menuParent:true,menuId:String(line.menuId||""),menuBasePrice:Number(line.menuBasePrice)||0,menuSupplementTotal:Number(line.menuSupplementTotal)||0,menuSelections:line._dispatchSelections||line.menuSelections||[],station:"none",options:[],note:"",personId:line.personId||"",sharePersonIds:Array.isArray(line.sharePersonIds)?line.sharePersonIds.slice():[]});(line._dispatchSelections||line.menuSelections||[]).forEach(selection=>{const product=(p.stockProducts||[]).find(x=>String(x.id)===String(selection.productId));if(!product)return;const category=(p.stockCategories||[]).find(x=>String(x.id)===String(product.categoryId)),area=category?(p.stockAreas||[]).find(x=>String(x.id)===String(category.area)):null;orderItems.push({productId:product.id,name:product.name,quantity:1,price:0,menuChild:true,menuName:line.name,menuStep:selection.stepName||"",menuStepIndex:Number(selection.stepIndex)||0,menuSupplement:Number(selection.supplement)||0,categoryName:category?.name||"",areaId:area?.id||category?.area||"",areaName:area?.name||"",station:getAdminProductStation(product,p),stationIds:getAdminProductStations(product,p),options:selection.options||[],stockDeductions:Array.isArray(selection.stockDeductions)?selection.stockDeductions.map(entry=>({stockProductId:String(entry.stockProductId||""),quantity:Number(entry.quantity)||0})):[],cuisson:selection.cuisson||"",note:["Menu : "+line.name,selection.note||""].filter(Boolean).join(" · ")});});});orderItems.push(...menuOrderItems);
 const now=new Date().toISOString();
 const order={id:"ticket-"+Date.now().toString(36)+Math.random().toString(36).slice(2,8),tableName:String(session.tableName||"Table"),
  guests:Math.max(1,Number(session.guests)||1),roomName:session.roomName||"",createdAt:now,serverSentAt:now,employeeSessionId:session.id,items:orderItems,
  stationStatus:Object.fromEntries((p.productionScreens||[{id:"bar"},{id:"cuisine"}]).map(screen=>[screen.id,orderItems.some(item=>(item.stationIds||[item.station]).includes(screen.id))?"pending":"none"])),
  stationReceivedAt:Object.fromEntries((p.productionScreens||[{id:"bar"},{id:"cuisine"}]).map(screen=>[screen.id,orderItems.some(item=>(item.stationIds||[item.station]).includes(screen.id))?now:null])),
  stationCompletedAt:{},closed:false,source:"employee-pad",employeeName:session.employeeName||"Administration"};
 adminDraftSendLocks.add(sendLockKey);
 deductions.forEach(({product,quantity})=>{product.quantity=Number(((Number(product.quantity)||0)-quantity).toFixed(3));product.updatedAt=now;});
 const beforeOrders=Array.isArray(session.sentOrders)?JSON.parse(JSON.stringify(session.sentOrders)):[];
 session.sentOrders=Array.isArray(session.sentOrders)?session.sentOrders:[];session.sentOrders.push(JSON.parse(JSON.stringify(order)));session.items=remainingDraft;
 const ok=await persistAndConfirm(session,payload=>{payload.stockProducts=p.stockProducts;if(!Array.isArray(payload.serviceOrders))payload.serviceOrders=[];if(!payload.serviceOrders.some(x=>String(x.id)===String(order.id)))payload.serviceOrders.unshift(JSON.parse(JSON.stringify(order)));});
 if(!ok){deductions.forEach(({product,quantity})=>{product.quantity=Number(((Number(product.quantity)||0)+quantity).toFixed(3));});session.items=beforeItems;session.sentOrders=beforeOrders;adminDraftSendLocks.delete(sendLockKey);return;}
 adminDraftSendLocks.delete(sendLockKey);
 render();
}

async function editTable(id){
 const {p,all,session}=current();if(!session||String(session.id)!==String(id))return;
 const answer=prompt("Numéro ou nom de la table :",String(session.tableName||""));if(answer===null)return;
 const name=answer.trim();if(!name){alert("Le numéro de table ne peut pas être vide.");return;}
 const duplicate=all.find(x=>String(x.id)!==String(id)&&String(x.tableName||"").toLocaleLowerCase("fr-FR")===name.toLocaleLowerCase("fr-FR"));
 if(duplicate){
  if(!confirm("Fusionner cette table dans "+duplicate.tableName+" ? Les paiements déjà encaissés seront conservés sans être encaissés une deuxième fois."))return;
  if(!mergeAdminTableSessions(session,duplicate,p))return;
  if(await writeAndConfirm(p)){selectedId=String(duplicate.id);render();}return;
 }
 const raw=prompt("Nombre de couverts :",String(session.guests||2));if(raw===null)return;
 const guests=Number(raw);if(!Number.isInteger(guests)||guests<1){alert("Le nombre de couverts doit être un nombre entier positif.");return;}
 session.tableName=name;session.guests=guests;if(await persistAndConfirm(session))render();else render();
}

const tablePaymentSaveLocks=new Set();
function makeNode(tag,cls,text){const node=document.createElement(tag);if(cls)node.className=cls;if(text!==undefined&&text!==null)node.textContent=String(text);return node;}
function makeButton(text,fn,cls){const b=makeNode("button",cls||"button",text);b.type="button";b.addEventListener("click",fn);return b;}
function paymentEuro(value){return money(value);}
function paymentCents(value){return Math.round((Number(value)||0)*100);}
function getTablePaymentData(session){return paymentData(session);}
function getTablePaymentLines(session,includeClosed=false){return paymentLines(session,current().p,includeClosed);}
function getTablePaymentTotals(session,includeClosed=false){return totals(session,current().p,includeClosed);}
function getTablePaymentCredits(data){return data.transactions.filter(tx=>!tx.voidedAt).reduce((sum,tx)=>sum+paymentCreditAvailable(tx),0);}
function paymentPartPaidCents(transactions,index,targetCents){
 const target=Math.max(0,Math.floor(Number(targetCents)||0));
 if(!target)return 0;
 let total=0;
 (Array.isArray(transactions)?transactions:[]).forEach(tx=>{
  if(!tx||tx.voidedAt||total>=target)return;
  const progress=Array.isArray(tx.partProgress)?tx.partProgress.filter(item=>Number(item?.index)===index):[];
  let paid=0;
  if(progress.length){
   paid=progress.reduce((sum,item)=>{
    const amount=Number(item?.amountCents);
    return sum+(Number.isFinite(amount)&&amount>0?Math.floor(amount):0);
   },0);
  }else if(Array.isArray(tx.partIndexes)&&tx.partIndexes.some(value=>Number(value)===index)){
   paid=target;
  }
  total+=Math.min(target,paid);
 });
 return Math.min(target,total);
}
function refreshTablePaymentSplit(data,dueCents){
 const splitTransactions=data.transactions.filter(tx=>!tx.voidedAt&&((Array.isArray(tx.partIndexes)&&tx.partIndexes.length)||(Array.isArray(tx.partProgress)&&tx.partProgress.length)));
 if(!data.partSplitId){data.partSplitId="split-"+Date.now().toString(36)+Math.random().toString(36).slice(2,7);splitTransactions.forEach(tx=>{if(!tx.partSplitId)tx.partSplitId=data.partSplitId;});}
 const currentSplit=splitTransactions.filter(tx=>tx.partSplitId===data.partSplitId);if(!currentSplit.length)return;
 const count=Math.max(2,Math.min(100,Number(data.partCount)||2)),total=Math.max(0,Number(data.partTotalCents)||0),base=Math.floor(total/count),remainder=total%count;let remaining=0;
 for(let index=0;index<count;index++){const target=base+(index<remainder?1:0),paid=paymentPartPaidCents(currentSplit,index,target);remaining+=Math.max(0,target-paid);}
 if(dueCents>0&&remaining!==dueCents){data.partSplitId="split-"+Date.now().toString(36)+Math.random().toString(36).slice(2,7);data.partTotalCents=dueCents;data.partCount=0;}
}

function openTableAddition(session, mode, includeClosed=false){
  const pdf = window.jspdf && window.jspdf.jsPDF;
  if(!pdf){ alert("Le générateur PDF n'est pas disponible. Recharge la page puis réessaie."); return; }
  const doc = new pdf({orientation:"portrait",unit:"mm",format:"a5"});
  const pageW=148, margin=12, right=pageW-margin;
  const money=(cents)=>(Number(cents||0)/100).toLocaleString("fr-FR",{minimumFractionDigits:2,maximumFractionDigits:2})+" €";
  const {p}=current();
  const requiredOptionGroupIds=new Set((p.optionGroups||[]).filter(group=>group.required===true).map(group=>String(group.id)));
  const visibleOptionalOptions=options=>(options||[]).filter(option=>!requiredOptionGroupIds.has(String(option.groupId||"")));
  const lines=(mode==="admin"?getTablePaymentLines(session,includeClosed):getTablePaymentLines(session,includeClosed)).filter(line=>(Number(line.quantity)||0)>0);
  const totals=mode==="admin"?getTablePaymentTotals(session,includeClosed):getTablePaymentTotals(session,includeClosed);
  let y=15;
  doc.setFont("helvetica","bold");doc.setFontSize(18);doc.text("ATLAS",pageW/2,y,{align:"center"});
  y+=7;doc.setFontSize(11);doc.text("ADDITION",pageW/2,y,{align:"center"});
  y+=7;doc.setFont("helvetica","normal");doc.setFontSize(9);
  doc.text("Table : "+String(session.tableName||"—"),margin,y);y+=5;
  doc.text("Couverts : "+String(session.guests||1),margin,y);y+=5;
  doc.text("Date : "+new Date(session.openedAt||session.closedAt||Date.now()).toLocaleString("fr-FR"),margin,y);y+=5;
  doc.setDrawColor(120);doc.line(margin,y,right,y);y+=7;
  doc.setFont("helvetica","bold");doc.setFontSize(9);
  doc.text("ARTICLE",margin,y);doc.text("QTÉ",right-30,y,{align:"right"});doc.text("PU",right-15,y,{align:"right"});doc.text("TOTAL",right,y,{align:"right"});y+=5;
  doc.setFont("helvetica","normal");
  for(const line of lines){
    const quantity=Math.max(0,Number(line.quantity)||0);
    const paidQuantity=Math.min(quantity,Math.max(0,Number(line.paidQuantity)||0));
    const remainingQuantity=Math.max(0,quantity-paidQuantity);
    const unitCents=Number(line.unitCents)||0;
    const paidCents=paidQuantity*unitCents;
    const remainingCents=remainingQuantity*unitCents;
    const name=String(line.name||"Article")+(line.cuisson?" · "+line.cuisson:"");
    const optionRows=visibleOptionalOptions(line.options).filter(option=>String(option.name||"").trim()).map(option=>({
      name:String(option.name),
      priceCents:Math.round((Number(option.price)||0)*100)
    }));
    const nameLines=doc.splitTextToSize(name,68);
    const menuRows=line.menuParent?(line.menuSelections||[]).slice().sort((a,b)=>(Number(a.stepIndex)||0)-(Number(b.stepIndex)||0)).flatMap(selection=>[
      {name:"- "+String(selection.name||"Article"),priceCents:Math.round((Number(selection.supplement)||0)*100)},
      ...(selection.options||[]).map(option=>({name:"  "+String(option.name||"Option"),priceCents:Math.round((Number(option.price)||0)*100)}))
    ]):[];
    const menuRowLayouts=menuRows.map(item=>({...item,lines:doc.splitTextToSize(item.name,78)}));
    const menuHeight=menuRowLayouts.reduce((sum,item)=>sum+Math.max(3.5,item.lines.length*3.5),0);
    const optionRowLayouts=optionRows.map(option=>({ ...option, lines:doc.splitTextToSize(option.name,78) }));
    const optionHeight=optionRowLayouts.reduce((sum,option)=>sum+Math.max(3.5,option.lines.length*3.5),0);
    const statusLines=paidQuantity>0?1:0;
    const needed=Math.max(nameLines.length*4,4)+menuHeight+optionHeight+statusLines*3.5+3;
    if(y+needed>190){doc.addPage();y=15;}
    doc.setFont("helvetica","normal");doc.setFontSize(9);
    doc.text(nameLines,margin,y);
    let nextY=y+nameLines.length*4;
    if(menuRowLayouts.length){
      doc.setFontSize(7);
      menuRowLayouts.forEach(item=>{
        if(nextY>190){doc.addPage();nextY=15;}
        doc.text(item.lines,margin+2,nextY);
        if(item.priceCents>0){
          doc.text(money(item.priceCents),right-15,nextY,{align:"right"});
          doc.text(money(item.priceCents*quantity),right,nextY,{align:"right"});
        }
        nextY+=Math.max(3.5,item.lines.length*3.5);
      });
      doc.setFontSize(9);
    }
    if(optionRowLayouts.length){
      doc.setFontSize(7);
      optionRowLayouts.forEach(option=>{
        doc.text(option.lines,margin+2,nextY);
        const optionUnitLabel=option.priceCents>0?"+"+money(option.priceCents):money(0);
        const optionTotalCents=option.priceCents*remainingQuantity;
        const optionTotalLabel=optionTotalCents>0?"+"+money(optionTotalCents):money(0);
        doc.text(optionUnitLabel,right-15,nextY,{align:"right"});
        doc.text(optionTotalLabel,right,nextY,{align:"right"});
        nextY+=Math.max(3.5,option.lines.length*3.5);
      });
      doc.setFontSize(9);
    }
    doc.text(String(quantity),right-30,y,{align:"right"});
    doc.text(money(line.menuParent?line.baseUnitCents:unitCents),right-15,y,{align:"right"});
    doc.text(money(remainingCents),right,y,{align:"right"});
    if(paidQuantity>0){
      doc.setFontSize(7);doc.setTextColor(80,110,80);
      doc.text("Déjà réglé : "+paidQuantity,margin+2,nextY);
      doc.setTextColor(0,0,0);nextY+=3.5;
    }
    y=Math.max(y+needed,nextY+2);
  }
  y+=2;doc.setDrawColor(120);doc.line(margin,y,right,y);y+=7;
  doc.setFont("helvetica","normal");doc.text("Sous-total",right-35,y,{align:"right"});doc.text(money(totals.subtotalCents),right,y,{align:"right"});y+=6;
  if(totals.discountCents>0){doc.text("Remise",right-35,y,{align:"right"});doc.text("- "+money(totals.discountCents),right,y,{align:"right"});y+=6;}
  doc.setFont("helvetica","bold");doc.setFontSize(12);doc.text("RESTE À RÉGLER",right-35,y,{align:"right"});doc.text(money(totals.dueCents),right,y,{align:"right"});y+=7;
  if(totals.paidCents>0){doc.setFont("helvetica","normal");doc.setFontSize(9);doc.text("Déjà réglé (total)",right-35,y,{align:"right"});doc.text(money(totals.paidCents),right,y,{align:"right"});y+=6;}
  y+=3;doc.setFont("helvetica","normal");doc.setFontSize(8);doc.text("Merci de votre visite !",pageW/2,y,{align:"center"});
  doc.autoPrint();
  const blob=doc.output("blob"),url=URL.createObjectURL(blob);
  const win=window.open(url,"_blank");
  if(!win){doc.save("addition-table-"+String(session.tableName||"atlas").replace(/[^a-z0-9_-]/gi,"_")+".pdf");}
  setTimeout(()=>URL.revokeObjectURL(url),60000);
}

function openTableNotes(session, mode, includeClosed=false){
  const pdf=window.jspdf&&window.jspdf.jsPDF;
  if(!pdf){alert("Le générateur PDF n'est pas disponible. Recharge la page puis réessaie.");return;}
  const stockState=current().p;
  const products=Array.isArray(stockState.stockProducts)?stockState.stockProducts:[];
  const categories=Array.isArray(stockState.stockCategories)?stockState.stockCategories:[];
  const areas=Array.isArray(stockState.stockAreas)?stockState.stockAreas:[];
  const optionGroups=Array.isArray(stockState.optionGroups)?stockState.optionGroups:[];
  const requiredIds=new Set(optionGroups.filter(g=>g.required===true).map(g=>String(g.id)));
  const lines=getTablePaymentLines(session,includeClosed).filter(line=>(Number(line.quantity)||0)>0);
  const totals=getTablePaymentTotals(session,includeClosed);
  const totalCents=Math.max(0,Number(totals.totalCents)||0);
  const overlay=makeNode("div","atlas-notes-overlay");
  Object.assign(overlay.style,{position:"fixed",inset:"0",zIndex:"100000",background:"rgba(0,0,0,.68)",display:"flex",alignItems:"center",justifyContent:"center",padding:"16px",overflowY:"auto"});
  const modal=makeNode("section","atlas-notes-modal");
  Object.assign(modal.style,{width:"min(100%,520px)",maxHeight:"90vh",overflowY:"auto",background:"var(--panel,#fff)",color:"var(--text,#111)",borderRadius:"18px",padding:"20px",boxShadow:"0 20px 60px rgba(0,0,0,.3)"});
  const header=makeNode("div","atlas-notes-header");
  const heading=makeNode("div");
  heading.append(makeNode("p","kicker","ATLAS · DOCUMENTS"),makeNode("h2","","Notes — Table "+String(session.tableName||"—")),makeNode("p","product-help","Génération indépendante des paiements · Total initial : "+paymentEuro(totalCents)));
  const close=makeButton("✕",()=>overlay.remove(),"small-button");
  header.append(heading,close);Object.assign(header.style,{display:"flex",justifyContent:"space-between",gap:"12px",alignItems:"flex-start"});
  modal.appendChild(header);
  const choices=makeNode("div","atlas-notes-choices");
  Object.assign(choices.style,{display:"grid",gridTemplateColumns:"repeat(2,minmax(0,1fr))",gap:"10px",marginTop:"16px"});
  let selectedType=null,selectedMeals=null,selectedAmount=null;
  const choiceButtons={};
  const choice=(key,title,desc,action)=>{
    const b=makeButton(title+"\n"+desc,action,"button button-secondary");
    Object.assign(b.style,{minHeight:"76px",whiteSpace:"pre-line",display:"flex",flexDirection:"column",alignItems:"flex-start",justifyContent:"center",textAlign:"left",padding:"12px",border:"2px solid transparent"});
    choiceButtons[key]=b;choices.appendChild(b);
  };
  function updateSelection(){
    Object.entries(choiceButtons).forEach(([key,button])=>{
      const active=key===selectedType;
      button.style.border=active?"2px solid #16a34a":"2px solid transparent";
      button.style.background=active?"rgba(22,163,74,.14)":"";
      button.setAttribute("aria-pressed",active?"true":"false");
    });
    if(choiceButtons.meals)choiceButtons.meals.textContent="Nombre de repas\n"+(selectedMeals==null?"Saisir une quantité":selectedMeals+" repas");
    if(choiceButtons.amount)choiceButtons.amount.textContent="Montant\n"+(selectedAmount==null?"Modifier le total à la baisse":money(selectedAmount));
    generateButton.disabled=!selectedType;
    generateButton.style.opacity=selectedType?"1":".5";
  }
  choice("sans-details","Sans détails","Récapitulatif TVA",()=>{selectedType="sans-details";updateSelection();});
  choice("detaillee","Détaillée","Articles, HT et TVA",()=>{selectedType="detaillee";updateSelection();});
  choice("meals","Nombre de repas","Saisir une quantité",()=>openKeypad("meals"));
  choice("amount","Montant","Modifier le total à la baisse",()=>openKeypad("amount"));
  modal.appendChild(choices);
  const generateButton=makeButton("Générer la note",()=>{
    if(!selectedType){alert("Sélectionne un format de note.");return;}
    overlay.remove();
    generate(selectedType,selectedAmount,selectedMeals);
  },"button button-primary");
  Object.assign(generateButton.style,{width:"100%",marginTop:"16px",minHeight:"52px"});
  modal.appendChild(generateButton);
  updateSelection();
  overlay.appendChild(modal);
  overlay.addEventListener("click",event=>{if(event.target===overlay)overlay.remove();});
  document.body.appendChild(overlay);

  function getRate(line){
    const product=products.find(item=>String(item.id)===String(line.productId));
    const category=categories.find(item=>String(item.id)===String(product?.categoryId));
    const area=areas.find(item=>String(item.id)===String(category?.area));
    const raw=category?.vatRate!=null?category.vatRate:area?.vatRate;
    return raw==null||raw===""?null:Number(raw);
  }
  function allocateDiscount(){
    const expanded=[];
    lines.forEach(line=>{
      if(line.menuParent&&(line.menuSelections||[]).length){
        const selections=(line.menuSelections||[]).slice().sort((a,b)=>(Number(a.stepIndex)||0)-(Number(b.stepIndex)||0));
        const quantity=Math.max(1,Number(line.quantity)||1);
        const baseCents=Math.max(0,Math.round((line.menuBasePrice!=null?Number(line.menuBasePrice):Math.max(0,(Number(line.price)||0)-(Number(line.menuSupplementTotal)||0)))*100));
        const weights=selections.map(selection=>Math.max(0,Number(products.find(product=>String(product.id)===String(selection.productId))?.price)||0));
        const totalWeight=weights.reduce((sum,value)=>sum+value,0);
        let allocatedBase=0;
        selections.forEach((selection,index)=>{
          const baseShare=index===selections.length-1?baseCents-allocatedBase:(totalWeight>0?Math.round(baseCents*weights[index]/totalWeight):Math.floor(baseCents/selections.length));
          allocatedBase+=baseShare;
          const optionCents=(selection.options||[]).reduce((sum,option)=>sum+Math.round((Number(option.price)||0)*100),0);
          const extraCents=Math.round((Number(selection.supplement)||0)*100)+optionCents;
          const grossCents=(baseShare+extraCents)*quantity;
          expanded.push({...line,productId:selection.productId,name:String(line.name||"Menu")+" · "+String(selection.name||"Article"),menuParent:false,quantity,grossCents,menuSelections:undefined,vatRate:getRate({productId:selection.productId})});
        });
      }else{
        expanded.push({...line,grossCents:Math.max(0,Number(line.grossCents)||0),vatRate:getRate(line)});
      }
    });
    const subtotal=expanded.reduce((sum,line)=>sum+line.grossCents,0),discount=Math.min(subtotal,Math.max(0,Number(totals.discountCents)||0));
    let used=0;
    return expanded.map((line,index)=>{
      const share=index===expanded.length-1?discount-used:(subtotal>0?Math.round(discount*line.grossCents/subtotal):0);
      used+=share;
      return {...line,netCents:Math.max(0,line.grossCents-share)};
    });
  }
  function taxRows(amountOverride){
    const source=allocateDiscount();
    if(source.some(line=>line.vatRate==null||![5.5,10,20].includes(line.vatRate))){
      const missing=source.filter(line=>line.vatRate==null||![5.5,10,20].includes(line.vatRate)).map(line=>line.name);
      alert("TVA non configurée ou invalide pour : "+[...new Set(missing)].join(", ")+". Renseigne le taux dans les stocks Admin avant de générer la note.");
      return null;
    }
    const original=source.reduce((sum,line)=>sum+line.netCents,0);
    const scale=amountOverride==null||original<=0?1:Math.max(0,Math.min(1,amountOverride/original));
    const buckets=new Map();
    source.forEach(line=>{
      const cents=Math.round(line.netCents*scale);
      const key=String(line.vatRate);
      const bucket=buckets.get(key)||{rate:line.vatRate,ttcCents:0,htCents:0,vatCents:0};
      bucket.ttcCents+=cents;buckets.set(key,bucket);
    });
    buckets.forEach(bucket=>{
      bucket.htCents=Math.round(bucket.ttcCents/(1+bucket.rate/100));
      bucket.vatCents=bucket.ttcCents-bucket.htCents;
    });
    const rows=[...buckets.values()].sort((a,b)=>a.rate-b.rate);
    if(amountOverride!=null&&rows.length){
      const diff=amountOverride-rows.reduce((sum,row)=>sum+row.ttcCents,0);
      rows[rows.length-1].ttcCents+=diff;
      rows[rows.length-1].htCents+=Math.round(diff/(1+rows[rows.length-1].rate/100));
      rows[rows.length-1].vatCents=rows[rows.length-1].ttcCents-rows[rows.length-1].htCents;
    }
    return {rows,source:source.map(line=>({...line,netCents:Math.round(line.netCents*scale)}))};
  }
  function money(cents){return (Number(cents||0)/100).toLocaleString("fr-FR",{minimumFractionDigits:2,maximumFractionDigits:2})+" €";}
  function generate(type,amountOverride,mealsCount){
    const amount=amountOverride==null?totalCents:amountOverride;
    if(amount<0||amount>totalCents){alert("Le montant doit être compris entre 0 € et "+money(totalCents)+".");return;}
    const tax=taxRows(amountOverride);
    if(!tax)return;
    const doc=new pdf({orientation:"portrait",unit:"mm",format:"a5"});
    const pageW=148,margin=12,right=pageW-margin;
    let y=15;
    doc.setFont("helvetica","bold");doc.setFontSize(18);doc.text("ATLAS",pageW/2,y,{align:"center"});
    y+=7;doc.setFontSize(11);doc.text("NOTE DE CAISSE",pageW/2,y,{align:"center"});
    y+=7;doc.setFont("helvetica","normal");doc.setFontSize(9);
    doc.text("Table : "+String(session.tableName||"—"),margin,y);y+=5;
    doc.text("Date : "+new Date(session.openedAt||session.closedAt||Date.now()).toLocaleString("fr-FR"),margin,y);y+=5;
    doc.text("Nombre de repas : "+String(mealsCount==null?(session.guests||1):mealsCount),margin,y);y+=5;
    doc.line(margin,y,right,y);y+=7;
    if(type==="detaillee"){
      doc.setFont("helvetica","bold");doc.text("ARTICLE",margin,y);doc.text("QTÉ",right-30,y,{align:"right"});doc.text("TTC",right,y,{align:"right"});y+=5;
      doc.setFont("helvetica","normal");
      tax.source.forEach(line=>{
        if(y>185){doc.addPage();y=15;}
        const name=String(line.name||"Article")+(line.cuisson?" · "+line.cuisson:"");
        const nameLines=doc.splitTextToSize(name,88);
        doc.text(nameLines,margin,y);doc.text(String(line.quantity||0),right-30,y,{align:"right"});doc.text(money(line.netCents),right,y,{align:"right"});
        y+=Math.max(5,nameLines.length*4);
        const lineHt=Math.round(line.netCents/(1+line.vatRate/100)),lineVat=line.netCents-lineHt;
        doc.setFontSize(7);doc.text("HT "+money(lineHt)+" · TVA "+line.vatRate+" % : "+money(lineVat),margin+2,y);doc.setFontSize(9);y+=3.5;
        if(line.menuParent){
          (line.menuSelections||[]).slice().sort((a,b)=>(Number(a.stepIndex)||0)-(Number(b.stepIndex)||0)).forEach(selection=>{
            if(y>185){doc.addPage();y=15;}
            const label="- "+String(selection.name||"Article");
            doc.setFontSize(7);doc.text(doc.splitTextToSize(label,88),margin+2,y);
            if(Number(selection.supplement)>0)doc.text("Supplément : "+money(Math.round(Number(selection.supplement)*100)),right,y,{align:"right"});
            doc.setFontSize(9);y+=3.5;
            (selection.options||[]).forEach(option=>{if(y>185){doc.addPage();y=15;}doc.setFontSize(7);doc.text("  "+String(option.name||"Option"),margin+3,y);if(Number(option.price)>0)doc.text("Supplément : "+money(Math.round(Number(option.price)*100)),right,y,{align:"right"});doc.setFontSize(9);y+=3.5;});
          });
        }
        const opts=(line.options||[]).filter(option=>!requiredIds.has(String(option.groupId||"")));
        opts.forEach(option=>{
          if(y>185){doc.addPage();y=15;}
          doc.setFontSize(7);doc.text(String(option.name||""),margin+2,y);
          const unit=Math.round((Number(option.price)||0)*100),lineTotal=unit*(Number(line.quantity)||0);
          doc.text(money(lineTotal),right,y,{align:"right"});doc.setFontSize(9);y+=3.5;
        });
      });
      y+=2;doc.line(margin,y,right,y);y+=6;
    }
    doc.setFont("helvetica","bold");doc.setFontSize(10);doc.text("RÉCAPITULATIF TVA",margin,y);y+=6;
    doc.setFont("helvetica","bold");doc.setFontSize(8);doc.text("TAUX",margin,y);doc.text("HT",right-42,y,{align:"right"});doc.text("TVA",right-20,y,{align:"right"});doc.text("TTC",right,y,{align:"right"});y+=4;
    doc.setFont("helvetica","normal");
    tax.rows.forEach(row=>{
      if(y>185){doc.addPage();y=15;}
      doc.text(row.rate+" %",margin,y);doc.text(money(row.htCents),right-42,y,{align:"right"});doc.text(money(row.vatCents),right-20,y,{align:"right"});doc.text(money(row.ttcCents),right,y,{align:"right"});y+=5;
    });
    y+=2;doc.line(margin,y,right,y);y+=6;
    const ht=tax.rows.reduce((sum,row)=>sum+row.htCents,0),vat=tax.rows.reduce((sum,row)=>sum+row.vatCents,0);
    doc.setFont("helvetica","normal");doc.text("Total HT",right-35,y,{align:"right"});doc.text(money(ht),right,y,{align:"right"});y+=5;
    doc.text("Total TVA",right-35,y,{align:"right"});doc.text(money(vat),right,y,{align:"right"});y+=6;
    doc.setFont("helvetica","bold");doc.setFontSize(12);doc.text("TOTAL TTC",right-35,y,{align:"right"});doc.text(money(amount),right,y,{align:"right"});
    if(amountOverride!=null&&amount<totalCents){y+=6;doc.setFont("helvetica","normal");doc.setFontSize(8);doc.text("Montant ajusté depuis le total initial de "+money(totalCents),margin,y);}
    y+=9;doc.setFont("helvetica","normal");doc.setFontSize(8);doc.text("Document récapitulatif · Généré par ATLAS",pageW/2,y,{align:"center"});
    doc.autoPrint();
    const blob=doc.output("blob"),url=URL.createObjectURL(blob),win=window.open(url,"_blank");
    if(!win)doc.save("note-caisse-table-"+String(session.tableName||"atlas").replace(/[^a-z0-9_-]/gi,"_")+".pdf");
    setTimeout(()=>URL.revokeObjectURL(url),60000);
  }
  function openKeypad(kind){
    const keypadOverlay=makeNode("div","atlas-notes-keypad-overlay");
    Object.assign(keypadOverlay.style,{position:"fixed",inset:"0",zIndex:"100001",background:"rgba(0,0,0,.72)",display:"flex",alignItems:"center",justifyContent:"center",padding:"16px"});
    const box=makeNode("section","atlas-notes-keypad");
    Object.assign(box.style,{width:"min(100%,360px)",background:"var(--panel,#fff)",color:"var(--text,#111)",borderRadius:"18px",padding:"18px"});
    box.append(makeNode("h3","",kind==="meals"?"Nombre de repas":"Montant de la note"));
    const input=makeNode("input","atlas-payment-amount");
    input.type="text";input.inputMode=kind==="meals"?"numeric":"decimal";
    input.value=kind==="meals"?(selectedMeals==null?"":String(selectedMeals)):(selectedAmount==null?(totalCents/100).toFixed(2).replace(".",","):(selectedAmount/100).toFixed(2).replace(".",","));
    input.placeholder=kind==="meals"?"Nombre de repas":"Montant en euros";
    input.readOnly=true;input.style.width="100%";input.style.textAlign="center";input.style.fontSize="24px";
    box.appendChild(input);
    const keys=makeNode("div","atlas-payment-keypad");
    ["7","8","9","4","5","6","1","2","3",",","0","⌫"].forEach(key=>keys.appendChild(makeButton(key,()=>{
      let value=input.value;
      if(key==="⌫")value=value.slice(0,-1);
      else if(key===","){if(kind==="meals"||value.includes(","))return;value=value?value+",":"0,";}
      else value+=key;
      input.value=value;
    },"atlas-payment-key")));
    box.appendChild(keys);
    const actions=makeNode("div","atlas-notes-keypad-actions");
    Object.assign(actions.style,{display:"flex",gap:"8px",justifyContent:"flex-end",marginTop:"12px"});
    actions.append(makeButton("Annuler",()=>keypadOverlay.remove(),"small-button"),makeButton("Valider",()=>{
      const parsed=Number(input.value.replace(",","."));
      if(kind==="meals"){
        if(!Number.isInteger(parsed)||parsed<1||parsed>999){alert("Saisis un nombre de repas entier entre 1 et 999.");return;}
        selectedMeals=parsed;keypadOverlay.remove();updateSelection();
      }else{
        const cents=Math.round(parsed*100);
        if(!Number.isFinite(parsed)||cents<0||cents>totalCents){alert("Le montant ne peut pas dépasser "+money(totalCents)+".");return;}
        selectedAmount=cents;keypadOverlay.remove();updateSelection();
      }
    },"button button-primary"));
    box.appendChild(actions);keypadOverlay.appendChild(box);
    keypadOverlay.addEventListener("click",event=>{if(event.target===keypadOverlay)keypadOverlay.remove();});
    document.body.appendChild(keypadOverlay);
  }
}

function renderTablePaymentModal(session,state={}){
  const previousOverlay=document.querySelector(".atlas-payment-overlay");
  const previousModal=previousOverlay?.querySelector(".atlas-payment-modal");
  const previousOverlayScroll=previousOverlay?.scrollTop||0;
  const previousModalScroll=previousModal?.scrollTop||0;
  const previousPageScroll=window.scrollY||document.documentElement.scrollTop||0;
  previousOverlay?.remove();
  const data=getTablePaymentData(session),totals=getTablePaymentTotals(session);
  refreshTablePaymentSplit(data,totals.dueCents);
  const overlay=makeNode("div","atlas-payment-overlay");
  const modal=makeNode("section","atlas-payment-modal");
  modal.setAttribute("role","dialog");modal.setAttribute("aria-modal","true");
  const header=makeNode("header","atlas-payment-header");
  const heading=makeNode("div");
  heading.append(makeNode("p","kicker","ATLAS · ENCAISSEMENT"),makeNode("h2","","Paiement — Table "+session.tableName),makeNode("small","", "Propriétaire : "+(session.employeeName||"Administration")));
  const close=makeButton("✕",()=>overlay.remove(),"small-button");
  close.setAttribute("aria-label","Fermer la caisse");
  header.append(heading,close);modal.appendChild(header);
  const body=makeNode("div","atlas-payment-layout");
  const left=makeNode("section","atlas-payment-panel atlas-payment-order");
  left.append(makeNode("h3","","Commande de la table"),makeNode("p","product-help","Tous les articles fusionnés · options et cuissons conservées"));
  const lines=totals.lines;
  if(!lines.length)left.appendChild(makeNode("p","empty-state","Aucun article envoyé à la préparation."));
  else if(!lines.some(line=>line.remainingQuantity>0))left.appendChild(makeNode("p","empty-state","Tous les articles ont été réglés."));
  const physicalLines=new Map();
  lines.forEach(line=>line.sources.forEach(source=>{const key=String(source.orderId)+"|"+source.lineIndex;const item=physicalLines.get(key)||{line,quantity:source.physicalQuantity||source.quantity,unitCents:source.physicalUnitCents||source.unitCents,sources:[],paidQuantity:0,sharePersonIds:[],assignedQuantity:0};item.sources.push(source);item.paidQuantity=Math.max(item.paidQuantity,source.paidQuantity||0);if(source.sharePersonId&&!item.sharePersonIds.includes(source.sharePersonId))item.sharePersonIds.push(source.sharePersonId);if(source.sharePersonId)item.assignedQuantity=Math.max(item.assignedQuantity,source.quantity);physicalLines.set(key,item);}));
  physicalLines.forEach(item=>{const line=item.line,row=makeNode("div","atlas-payment-order-line atlas-payment-physical-line"),details=makeNode("div","atlas-payment-line-info");details.append(makeNode("strong","",item.quantity+" × "+line.name),makeNode("small","",paymentEuro(item.unitCents)+" / unité"+(line.cuisson?" · "+line.cuisson:"")));if(line.options?.length)details.appendChild(makeNode("small","",line.options.map(option=>option.name).join(" · ")));if(line.menuParent&&(line.menuSelections||[]).length)details.appendChild(makeNode("small","",line.menuSelections.map(selection=>selection.name+((selection.options||[]).length?" : "+selection.options.map(option=>option.name).join(", "):"")).join(" · ")));row.append(details,makeNode("strong","",paymentEuro(item.quantity*item.unitCents)));const assignment=makeButton(item.assignedQuantity?"Modifier la répartition":"Partager / attribuer",event=>{event.preventDefault();event.stopPropagation();if(item.paidQuantity>0){alert("La répartition ne peut plus être modifiée après un encaissement partiel.");return;}const saveAssignment=async(qty,ids)=>{const p=read(),orders=ordersFor(session,p,true),refs=new Map(orders.map(order=>[String(order.id),order]));const source=item.sources[0],order=refs.get(String(source.orderId)),original=order?.items?.[source.lineIndex];if(!original)return;original.shareAllocations=[{id:"share-"+Date.now().toString(36),quantity:qty,personIds:ids.slice()}];original.sharePersonIds=[];original.personId="";session.sentOrders=(session.sentOrders||[]).map(o=>refs.get(String(o.id))||o);const saved=await persistAndConfirm(session,cloud=>{cloud.serviceOrders=(cloud.serviceOrders||[]).map(o=>refs.get(String(o.id))||o);});renderTablePaymentModal(current().session||session,{...state});return saved;};openPaymentAssignmentPicker(session,{...line,quantity:item.quantity,assignedQuantity:item.assignedQuantity,sharePersonIds:item.sharePersonIds},saveAssignment);},"small-button");assignment.disabled=item.paidQuantity>0;row.appendChild(assignment);left.appendChild(row);});
 const totalsBox=makeNode("div","atlas-payment-totals");
  [["Sous-total",totals.subtotalCents],["Remise",-totals.discountCents],["Total de la table",totals.totalCents],["Déjà encaissé",totals.paidCents],["Reste à payer",totals.dueCents]].forEach(([label,value],index)=>{
    const row=makeNode("div",index===4?"atlas-payment-due":"atlas-payment-total-row");
    row.append(makeNode("span","",label),makeNode("strong","",paymentEuro(value)));totalsBox.appendChild(row);
  });
  left.appendChild(totalsBox);
  const center=makeNode("section","atlas-payment-panel atlas-payment-center");
  const modeBar=makeNode("div","atlas-payment-modes");
  const mode=state.mode||"amount";
  [["amount","Encaissement"],["parts","Partage"],["items","Par article"],["people","Par personne"],["adjust","Ajustements"]].forEach(([key,label])=>modeBar.appendChild(makeButton(label,()=>{
    if(key==="parts"){
      const latestTotals=getTablePaymentTotals(session);
      const latestData=getTablePaymentData(session);
      const hasCurrentSplitPayment=latestData.transactions.some(tx=>!tx.voidedAt&&tx.partSplitId===latestData.partSplitId&&((Array.isArray(tx.partIndexes)&&tx.partIndexes.length)||(Array.isArray(tx.partProgress)&&tx.partProgress.length)));
      if(!hasCurrentSplitPayment){
        latestData.partSplitId="split-"+Date.now().toString(36)+Math.random().toString(36).slice(2,7);
        latestData.partTotalCents=latestTotals.dueCents;
        latestData.partCount=0;
      }
      renderTablePaymentModal(session,{...state,mode:key,partCount:hasCurrentSplitPayment?(Number(latestData.partCount)||2):2,partsToPay:1,amountValue:undefined,partIndexes:[],partProgress:[],paymentFeedback:undefined});
      return;
    }
    renderTablePaymentModal(session,{...state,mode:key});
  },key===mode?"atlas-payment-mode active":"atlas-payment-mode")));
  center.appendChild(modeBar);
  let amountValue=String(state.amountValue??"");
  let selected=state.selected||{};
  if(mode==="people"){
    const people=tablePeople(session),box=makeNode("div","atlas-payment-selection");box.append(makeNode("h3","","Répartition par personne"),makeNode("p","product-help","Attribue chaque article à une personne ou partage son prix entre plusieurs couverts."));
    lines.filter(line=>line.remainingQuantity>0).forEach(line=>{const row=makeNode("div","atlas-payment-select-line"),info=makeNode("div");info.append(makeNode("strong","",line.remainingQuantity+" × "+line.name),makeNode("small","",paymentEuro(line.unitCents)+" / unité"));const select=document.createElement("select");select.className="atlas-payment-person-select";[["","À attribuer"],...people.map(person=>[person.id,person.name])].forEach(([value,label])=>{const option=document.createElement("option");option.value=value;option.textContent=label;select.appendChild(option);});select.value=line.sharePersonId?"":line.personId||"";select.addEventListener("change",()=>{savePersonAssignment(select.value?[select.value]:[]);});const share=makeButton(line.sharePersonId?"Partagé · "+(line.personId||""):"À partager / attribuer",(event)=>{event.preventDefault();event.stopPropagation();const savePersonAssignment=async ids=>{const p=read(),orders=ordersFor(session,p,true),refs=new Map(orders.map(order=>[String(order.id),order]));line.sources.forEach(source=>{const order=refs.get(String(source.orderId)),item=order?.items?.[source.lineIndex];if(!item)return;item.personId=ids.length===1?ids[0]:"";item.sharePersonIds=ids.length>1?ids.slice():[];});session.sentOrders=(session.sentOrders||[]).map(order=>refs.get(String(order.id))||order);await persistAndConfirm(session,cloud=>{cloud.serviceOrders=(cloud.serviceOrders||[]).map(order=>refs.get(String(order.id))||order);});renderTablePaymentModal(current().session||session,{...state,mode:"people"});};openPaymentAssignmentPicker(session,line,savePersonAssignment);},"small-button");row.append(info,select,share);box.appendChild(row);});
    people.forEach(person=>{const assigned=lines.filter(line=>line.personId===person.id&&line.remainingQuantity>0),amount=assigned.reduce((sum,line)=>sum+line.remainingCents,0);const pay=makeButton("Encaisser "+person.name+" · "+paymentEuro(amount),()=>{if(!assigned.length){alert("Aucun article attribué à cette personne.");return;}const selected={};assigned.forEach(line=>selected[line.key]=line.remainingQuantity);renderTablePaymentModal(session,{...state,mode:"items",selected,personId:person.id,amountValue:""});},"button button-primary");pay.disabled=!assigned.length;box.appendChild(pay);});const unassigned=lines.filter(line=>!line.personId&&line.remainingQuantity>0).reduce((sum,line)=>sum+line.remainingCents,0);box.append(makeNode("div","atlas-payment-total-row","Articles à attribuer : "+paymentEuro(unassigned)));center.appendChild(box);
  }else if(mode==="items"){
    const selection=makeNode("div","atlas-payment-selection");
    selection.append(makeNode("h3","","Articles à encaisser"),makeNode("p","product-help","Choisis une quantité pour chaque article. Tu peux payer une seule unité."));
    lines.filter(line=>line.remainingQuantity>0).forEach(line=>{
      const row=makeNode("div","atlas-payment-select-line");
      const info=makeNode("div");info.append(makeNode("strong","",line.name),makeNode("small","",paymentEuro(line.menuParent?line.baseUnitCents:line.unitCents)+" / unité"));
      const controls=makeNode("div","atlas-payment-qty-controls");
      const qty=Math.max(0,Math.min(line.remainingQuantity,Number(selected[line.key])||0));
      controls.append(makeButton("−",()=>renderTablePaymentModal(session,{...state,mode,selected:{...selected,[line.key]:Math.max(0,qty-1)}}),"small-button"),makeNode("strong","",String(qty)),makeButton("+",()=>renderTablePaymentModal(session,{...state,mode,selected:{...selected,[line.key]:Math.min(line.remainingQuantity,qty+1)}}),"small-button"));
      row.append(info,controls,makeNode("strong","",paymentEuro(qty*line.unitCents)));selection.appendChild(row);
    });
    const selectedGrossCents=lines.reduce((sum,line)=>sum+(Number(selected[line.key])||0)*line.unitCents,0);
    const selectedDiscountCents=totals.subtotalCents>0?Math.round(totals.discountCents*selectedGrossCents/totals.subtotalCents):0;
    const chosenCents=Math.max(0,selectedGrossCents-selectedDiscountCents);
    selection.append(makeNode("div","atlas-payment-total-row", "Total sélectionné : "+paymentEuro(chosenCents)));
    const tenderInput=makeNode("input","atlas-payment-amount");
    tenderInput.type="text";tenderInput.inputMode="decimal";tenderInput.placeholder="Somme remise (vide = montant exact)";tenderInput.value=String(state.amountValue??"");
    tenderInput.addEventListener("input",()=>{state.amountValue=tenderInput.value;});
    selection.appendChild(tenderInput);
    const tenderKeypad=makeNode("div","atlas-payment-keypad");
    ["7","8","9","4","5","6","1","2","3","0","00",","].forEach(digit=>tenderKeypad.appendChild(makeButton(digit,()=>{
      const next=String(state.amountValue||"");
      if(digit===","){if(next.includes(","))return;state.amountValue=next?next+",":"0,";}
      else state.amountValue=next+digit;
      renderTablePaymentModal(session,{...state,mode});
    },"atlas-payment-key")));
    tenderKeypad.appendChild(makeButton("Effacer",()=>renderTablePaymentModal(session,{...state,mode,amountValue:""}),"small-button"));
    selection.appendChild(tenderKeypad);
    center.appendChild(selection);
  }else if(mode==="parts"){
    const partBox=makeNode("div","atlas-payment-selection");
    const hasPaidParts=data.transactions.some(tx=>!tx.voidedAt&&tx.partSplitId===data.partSplitId&&((Array.isArray(tx.partIndexes)&&tx.partIndexes.length)||(Array.isArray(tx.partProgress)&&tx.partProgress.length)));
    const count=Math.max(2,Math.min(100,hasPaidParts?Number(data.partCount)||2:Number(state.partCount)||Number(data.partCount)||2));
    const splitTotal=Number(data.partTotalCents)||totals.dueCents;
    const base=Math.floor(splitTotal/count),remainder=splitTotal%count;
    const partTarget=index=>base+(index<remainder?1:0);
    const partPaid=index=>paymentPartPaidCents(data.transactions.filter(tx=>!tx.voidedAt&&tx.partSplitId===data.partSplitId&&Number(tx.partCount)===count),index,partTarget(index));
    const availablePartIndexes=Array.from({length:count},(_,i)=>i).filter(i=>partPaid(i)<partTarget(i));
    const paying=Math.max(1,Math.min(availablePartIndexes.length||1,Number(state.partsToPay)||1));
    const partAmount=availablePartIndexes.slice(0,paying).reduce((sum,index)=>sum+partTarget(index)-partPaid(index),0);
    partBox.append(makeNode("h3","","Partager la note"),makeNode("p","product-help","Les centimes restants sont répartis sans jamais dépasser deux décimales."));
    const countRow=makeNode("div","atlas-payment-part-row");
    const countInput=makeNode("input","atlas-payment-part-input");countInput.type="number";countInput.inputMode="numeric";countInput.min="2";countInput.max="100";countInput.value=String(count);countInput.disabled=hasPaidParts;
    countInput.addEventListener("change",()=>{const next=Math.max(2,Math.min(100,Math.floor(Number(countInput.value)||2)));renderTablePaymentModal(session,{...state,mode,partCount:next,partsToPay:1});});
    countRow.append(makeNode("span","","Nombre de parts"),countInput);
    const payRow=makeNode("div","atlas-payment-part-row");
    const payInput=makeNode("input","atlas-payment-part-input");payInput.type="number";payInput.inputMode="numeric";payInput.min="1";payInput.max=String(Math.max(1,availablePartIndexes.length));payInput.value=String(paying);
    payInput.addEventListener("change",()=>{const next=Math.max(1,Math.min(availablePartIndexes.length||1,Math.floor(Number(payInput.value)||1)));renderTablePaymentModal(session,{...state,mode,partCount:count,partsToPay:next});});
    payRow.append(makeNode("span","","Parts à payer"),payInput,makeNode("strong","",paymentEuro(partAmount)));
    partBox.append(countRow,makeNode("p","atlas-payment-part-result",availablePartIndexes.length+" part(s) restante(s) · "+paymentEuro(base)+" à "+paymentEuro(base+1)+" par part"),payRow);
    center.appendChild(partBox);
    amountValue=String(state.amountValue??(partAmount/100).toFixed(2).replace(".",","));
    const partAmountInput=makeNode("input","atlas-payment-amount");
    partAmountInput.type="text";partAmountInput.inputMode="decimal";partAmountInput.placeholder="Montant à encaisser sur cette/ces part(s)";partAmountInput.value=amountValue;
    partAmountInput.addEventListener("input",()=>{state.amountValue=partAmountInput.value;});
    center.appendChild(partAmountInput);
    const partKeypad=makeNode("div","atlas-payment-keypad");
    ["7","8","9","4","5","6","1","2","3","0","00",","].forEach(digit=>partKeypad.appendChild(makeButton(digit,()=>{
      const next=String(state.amountValue??amountValue??"");
      if(digit===","){if(next.includes(","))return;state.amountValue=next?next+",":"0,";}
      else state.amountValue=next+digit;
      renderTablePaymentModal(session,{...state,mode});
    },"atlas-payment-key")));
    partKeypad.appendChild(makeButton("Effacer",()=>renderTablePaymentModal(session,{...state,mode,amountValue:""}),"small-button"));
    center.appendChild(partKeypad);
  }else if(mode==="adjust"){
    const actions=makeNode("div","atlas-payment-selection");
    actions.append(makeNode("h3","","Ajustements"),makeNode("p","product-help","Les remises sont enregistrées dans la caisse et réduisent le total à payer."));
    actions.append(makeButton("Appliquer une remise en euros",async()=>{
      let latest=await freshAdminLockedTable(session.id);
      if(!latest)return;
      let activeSession=latest.session,activeData=getTablePaymentData(activeSession);
      if(activeData.transactions.some(tx=>!tx.voidedAt)){alert("Les remises doivent être appliquées avant le premier encaissement.");return;}
      const answer=prompt("Montant de la remise en euros :", "0,00");if(answer===null)return;
      latest=await freshAdminLockedTable(activeSession.id);
      if(!latest)return;
      activeSession=latest.session;activeData=getTablePaymentData(activeSession);
      const cents=paymentCents(String(answer).replace(",","."));
      const currentTotals=getTablePaymentTotals(activeSession);
      if(!Number.isInteger(cents)||cents<=0||cents>currentTotals.subtotalCents-currentTotals.discountCents){alert("Montant de remise invalide.");return;}
      if(activeData.transactions.some(tx=>!tx.voidedAt)){alert("Un encaissement a été enregistré entre-temps. La remise n'est plus possible.");return;}
      activeData.discountCents=(Number(activeData.discountCents)||0)+cents;
      activeData.notes.push({type:"remise",amountCents:cents,createdAt:new Date().toISOString(),by:activeSession.employeeName||"Administration"});
      if(await persistAndConfirm(activeSession))renderTablePaymentModal(current().session||activeSession,{mode:"adjust"});
    },"button button-primary"));
    actions.append(makeButton("Offrir un montant",async()=>{
      let latest=await freshAdminLockedTable(session.id);
      if(!latest)return;
      let activeSession=latest.session,activeData=getTablePaymentData(activeSession);
      if(activeData.transactions.some(tx=>!tx.voidedAt)){alert("Les offres doivent être enregistrées avant le premier encaissement.");return;}
      const answer=prompt("Montant offert en euros :", "0,00");if(answer===null)return;
      latest=await freshAdminLockedTable(activeSession.id);
      if(!latest)return;
      activeSession=latest.session;activeData=getTablePaymentData(activeSession);
      const cents=paymentCents(String(answer).replace(",","."));
      const currentTotals=getTablePaymentTotals(activeSession);
      if(!Number.isInteger(cents)||cents<=0||cents>currentTotals.subtotalCents-currentTotals.discountCents){alert("Montant offert invalide.");return;}
      if(activeData.transactions.some(tx=>!tx.voidedAt)){alert("Un encaissement a été enregistré entre-temps. L'offre n'est plus possible.");return;}
      activeData.discountCents=(Number(activeData.discountCents)||0)+cents;
      activeData.notes.push({type:"offert",amountCents:cents,createdAt:new Date().toISOString()});
      if(await persistAndConfirm(activeSession))renderTablePaymentModal(current().session||activeSession,{mode:"adjust"});
    },"button button-primary"));
    actions.append(makeButton("Ajouter une note",async()=>{
      let latest=await freshAdminLockedTable(session.id);
      if(!latest)return;
      const note=prompt("Note interne sur l'encaissement :");
      if(!note?.trim())return;
      latest=await freshAdminLockedTable(latest.session.id);
      if(!latest)return;
      getTablePaymentData(latest.session).notes.push({type:"note",text:note.trim(),createdAt:new Date().toISOString()});
      if(await persistAndConfirm(latest.session))renderTablePaymentModal(current().session||latest.session,{mode:"adjust"});
    },"small-button"));
    data.notes.slice().reverse().forEach(note=>actions.appendChild(makeNode("small","product-help",note.type==="note"?note.text:(note.type==="offert"?"Offert : ":"Remise : ")+paymentEuro(note.amountCents||0))));
    center.appendChild(actions);
  }else{
    const due=makeNode("div","atlas-payment-due-card");
    due.append(makeNode("span","","Montant restant à encaisser"),makeNode("strong","",paymentEuro(totals.dueCents)));
    center.appendChild(due);
    const input=makeNode("input","atlas-payment-amount");
    input.type="text";input.inputMode="decimal";input.placeholder="Montant (vide = tout encaisser)";input.value=amountValue;
    input.addEventListener("input",()=>{state.amountValue=input.value;});
    center.appendChild(input);
    const keypad=makeNode("div","atlas-payment-keypad");
    ["7","8","9","4","5","6","1","2","3","0","00",","].forEach(digit=>keypad.appendChild(makeButton(digit,()=>{
      const next=String(state.amountValue||"");
      if(digit===","){if(next.includes(","))return;state.amountValue=next?next+",":"0,";}
      else state.amountValue=next+digit;
      renderTablePaymentModal(session,{...state,mode});
    },"atlas-payment-key")));
    keypad.appendChild(makeButton("Effacer",()=>renderTablePaymentModal(session,{...state,mode,amountValue:""}),"small-button"));
    center.appendChild(keypad);
  }
  const right=makeNode("section","atlas-payment-panel atlas-payment-methods");
  right.append(makeNode("h3","","Moyens de paiement"));
  const methods=[["card","Carte bleue"],["cash","Espèces"],["check","Chèque"],["ancv","ANCV · Chèques-vacances"],["meal_ticket","Chèque restaurant"],["meal_card","Carte restaurant"],["other","Autre"]];
  const methodGrid=makeNode("div","atlas-payment-method-grid");
  methods.forEach(([key,label])=>methodGrid.appendChild(makeButton(label,()=>{if(key==="other"){const custom=prompt("Nom du moyen de paiement :");if(custom?.trim())recordTablePayment(session,key,custom.trim(),state);}else recordTablePayment(session,key,label,state);},"atlas-payment-method")));
  right.appendChild(methodGrid);
  right.append(makeNode("h3","","Paiements enregistrés"));
  const history=makeNode("div","atlas-payment-history");
  data.transactions.slice().reverse().forEach(tx=>{
    const row=makeNode("div","atlas-payment-history-row"+(tx.voidedAt?" is-void":""));
    const label=makeNode("div");label.append(makeNode("strong","",tx.methodLabel||tx.method),makeNode("small","",new Date(tx.createdAt).toLocaleString("fr-FR")));
    if(tx.allocationType==="items")label.appendChild(makeNode("small","", "Paiement par article · "+tx.allocations.reduce((sum,item)=>sum+(Number(item.quantity)||0),0)+" unité(s)"));
    else if(tx.allocationType==="settlement")label.appendChild(makeNode("small","","Solde de la table réglé"));
    if(tx.creditUses?.length)label.appendChild(makeNode("small","",paymentEuro(tx.creditUses.reduce((sum,use)=>sum+(Number(use.amountCents)||0),0))+" déjà encaissés imputés sur ce règlement"));
    if(tx.partCount)label.appendChild(makeNode("small","",tx.partsPaid+" part(s) sur "+tx.partCount));
    if(tx.method==="cash"&&Number(tx.changeCents)>0)label.appendChild(makeNode("small","","Reçu : "+paymentEuro(tx.tenderedCents||tx.amountCents)+" · Monnaie rendue : "+paymentEuro(tx.changeCents)));
    if((tx.method==="ancv"||tx.method==="meal_ticket")&&Number(tx.tenderedCents)>0)label.appendChild(makeNode("small","","Reçu : "+paymentEuro(tx.tenderedCents)));
    if(tx.method==="card"&&Number(tx.tipCents)>0)label.appendChild(makeNode("small","","Pourboire CB : "+paymentEuro(tx.tipCents)));
    const amount=makeNode("strong","",paymentEuro(tx.amountCents||0)+(tx.voidedAt?" · annulé":""));
    row.append(label,amount);
    if(!tx.voidedAt)row.appendChild(makeButton("Annuler",()=>voidTablePayment(session,tx.id,state),"small-button"));
    history.appendChild(row);
  });
  if(!data.transactions.length)history.appendChild(makeNode("p","product-help","Aucun paiement enregistré."));
  right.appendChild(history);
  body.append(left,center,right);modal.appendChild(body);
  const footer=makeNode("footer","atlas-payment-footer");
  footer.append(makeButton("Fermer",()=>overlay.remove(),"small-button"),makeButton("Notes",()=>openTableNotes(session,"admin"),"button button-secondary"),makeButton("Terminer et clôturer la table",()=>{overlay.remove();closeTable(session.id);},"button button-primary"));
  modal.appendChild(footer);overlay.appendChild(modal);
  overlay.addEventListener("click",event=>{if(event.target===overlay)overlay.remove();});
  document.body.appendChild(overlay);
  overlay.scrollTop=previousOverlayScroll;
  modal.scrollTop=previousModalScroll;
  window.scrollTo(0,previousPageScroll);
}
function showTablePaymentNotice(title,message){
 const overlay=makeNode("div","atlas-payment-notice-overlay");
 const dialog=makeNode("section","atlas-payment-notice");
 dialog.setAttribute("role","alertdialog");dialog.setAttribute("aria-modal","true");
 dialog.append(makeNode("h3","",title),makeNode("p","",message));
 dialog.appendChild(makeButton("Fermer",()=>overlay.remove(),"button button-primary"));
 overlay.appendChild(dialog);overlay.addEventListener("click",event=>{if(event.target===overlay)overlay.remove();});
 document.body.appendChild(overlay);
 const closeButton=dialog.querySelector("button");closeButton?.focus();
}
async function recordTablePayment(session,method,methodLabel,state){
  if(!await ensureAdminTableLock(session))return;
  const latestSession=current().session;
  if(!latestSession||String(latestSession.id)!==String(session?.id||"")){alert("Cette table n'est plus active. Actualise avant d'encaisser.");return;}
  session=latestSession;
  const lockKey=String(session?.id||"");
  if(tablePaymentSaveLocks.has(lockKey)){alert("Un encaissement est déjà en cours de validation.");return;}
  // Snapshot avant toute mutation (notamment la consommation des crédits).
  const paymentSnapshot=localStorage.getItem(KEY);
  const data=getTablePaymentData(session),totals=getTablePaymentTotals(session);
  let amountCents=0,tenderedCents=0,changeCents=0,tipCents=0,allocations=[],creditUses=[],partsCount=0,partsPaid=0;
  if(state.mode==="items"){
    const selected=state.selected||{};
    const chosen=totals.lines.filter(line=>(Number(selected[line.key])||0)>0);
    if(!chosen.length){alert("Sélectionne au moins un article.");return;}
    const selectedGrossCents=chosen.reduce((sum,line)=>sum+Math.min(Math.max(0,Math.floor(Number(selected[line.key])||0)),Math.max(0,line.quantity-line.paidQuantity))*line.unitCents,0);
    const previouslyPaidGrossCents=totals.lines.reduce((sum,line)=>sum+(Number(line.paidQuantity)||0)*line.unitCents,0);
    const discountBefore=totals.subtotalCents>0?Math.round(totals.discountCents*previouslyPaidGrossCents/totals.subtotalCents):0;
    const discountAfter=totals.subtotalCents>0?Math.round(totals.discountCents*Math.min(totals.subtotalCents,previouslyPaidGrossCents+selectedGrossCents)/totals.subtotalCents):0;
    const selectedDiscountCents=Math.max(0,Math.min(selectedGrossCents,discountAfter-discountBefore));
    const selectedCents=Math.max(0,selectedGrossCents-selectedDiscountCents);
    let remainingCredit=getTablePaymentCredits(data),covered=0;
    for(const tx of data.transactions.filter(tx=>!tx.voidedAt&&paymentCreditAvailable(tx)>0)){
      if(!remainingCredit)break;
      const availableCredit=paymentCreditAvailable(tx);
      const use=Math.min(availableCredit,remainingCredit,selectedCents-covered);
      if(use<=0)continue;
      creditUses.push({transactionId:tx.id,amountCents:use});covered+=use;remainingCredit-=use;
    }
    chosen.forEach(line=>{
      let qty=Number(selected[line.key])||0;
      line.sources.forEach(source=>{
        const already=source.paidQuantity||0,available=Math.max(0,source.quantity-already),take=Math.min(qty,available);
        if(take>0){allocations.push({orderId:source.orderId,lineIndex:source.lineIndex,quantity:take,unitCents:source.unitCents,...(source.sharePersonId?{sharePersonId:source.sharePersonId}:{}),...(source.allocationId?{allocationId:source.allocationId}:{})});qty-=take;}
      });
    });
    amountCents=Math.max(0,selectedCents-covered);
    const itemTenderRaw=String(state.amountValue||"").trim();
    if(itemTenderRaw){
      const entered=Number(itemTenderRaw.replace(/\s/g,"").replace(",","."));
      tenderedCents=Number.isFinite(entered)?Math.round(entered*100):NaN;
      if(!Number.isInteger(tenderedCents)||tenderedCents<amountCents){alert("La somme remise doit couvrir le montant des articles sélectionnés.");return;}
      if(method==="cash")changeCents=tenderedCents-amountCents;
      else if(method==="card")tipCents=tenderedCents-amountCents;
      else if(method!=="ancv"&&method!=="meal_ticket"&&tenderedCents>amountCents){alert("Ce moyen de paiement ne permet pas de dépasser le montant sélectionné.");return;}
    }
    if(amountCents>totals.dueCents){
      alert("Le montant sélectionné dépasse le reste à payer.");return;
    }
  }else{
    const raw=String(state.amountValue||"").trim();
    if(state.mode==="parts"){
      refreshTablePaymentSplit(data,totals.dueCents);
      const hasPaidParts=data.transactions.some(tx=>!tx.voidedAt&&tx.partSplitId===data.partSplitId&&((Array.isArray(tx.partIndexes)&&tx.partIndexes.length)||(Array.isArray(tx.partProgress)&&tx.partProgress.length)));
      const count=Math.max(2,Math.min(100,Number(data.partCount)||Number(state.partCount)||2));
      if(hasPaidParts&&Number(data.partCount)!==count){alert("Le nombre de parts ne peut plus être modifié après le premier paiement.");return;}
      if(!hasPaidParts)data.partCount=count;
      const splitTotal=Number(data.partTotalCents)||totals.dueCents;
      if(!data.partTotalCents)data.partTotalCents=splitTotal;
      const base=Math.floor(splitTotal/count),remainder=splitTotal%count;
      const target=index=>base+(index<remainder?1:0);
      const paid=index=>paymentPartPaidCents(data.transactions.filter(tx=>!tx.voidedAt&&tx.partSplitId===data.partSplitId&&Number(tx.partCount)===count),index,target(index));
      const available=Array.from({length:count},(_,i)=>i).filter(i=>paid(i)<target(i));
      const paying=Math.max(1,Math.min(available.length||1,Number(state.partsToPay)||1));
      const indexes=available.slice(0,paying);
      const partDue=indexes.reduce((sum,index)=>sum+target(index)-paid(index),0);
      const entered=String(state.amountValue??"").trim();
      const enteredNumber=entered?Number(entered.replace(/\s/g,"").replace(",", ".")):partDue;
      const requested=Number.isFinite(enteredNumber)?Math.round(enteredNumber*100):NaN;
      if(!Number.isInteger(requested)||requested<=0){alert("Indique un montant valide supérieur à 0 €.");return;}
      tenderedCents=requested;
      if(method==="cash"){amountCents=Math.min(requested,partDue);changeCents=Math.max(0,requested-partDue);}
      else if(method==="card"){amountCents=Math.min(requested,partDue);tipCents=Math.max(0,requested-partDue);}
      else if(method==="ancv"||method==="meal_ticket")amountCents=Math.min(requested,partDue);
      else{if(requested>partDue){alert("Le montant dépasse le reste à payer sur cette/ces part(s).");return;}amountCents=requested;}
      let toAllocate=amountCents;const progress=[];
      indexes.forEach(index=>{const take=Math.min(toAllocate,target(index)-paid(index));if(take>0){progress.push({index,amountCents:take});toAllocate-=take;}});
      state.partProgress=progress;
      const fullyPaid=progress.filter(p=>paid(p.index)+p.amountCents>=target(p.index)).map(p=>p.index);
      state.partIndexes=fullyPaid;partsCount=count;partsPaid=fullyPaid.length;
    }else if(!raw){
      amountCents=totals.dueCents;
      tenderedCents=amountCents;
    }else{
      const enteredAmount=Number(raw.replace(/\s/g,"").replace(",", "."));
      tenderedCents=Number.isFinite(enteredAmount)?Math.round(enteredAmount*100):NaN;
      if(!Number.isInteger(tenderedCents)||tenderedCents<=0){alert("Indique un montant valide supérieur à 0 €.");return;}
      if(totals.dueCents<=0){alert("Cette table est déjà intégralement payée. Aucun règlement supplémentaire n'est nécessaire.");return;}
      if(method==="cash"){
        amountCents=Math.min(tenderedCents,totals.dueCents);
        changeCents=Math.max(0,tenderedCents-totals.dueCents);
      }else if(method==="card"){
        amountCents=Math.min(tenderedCents,totals.dueCents);
        tipCents=Math.max(0,tenderedCents-totals.dueCents);
      }else if(method==="ancv"||method==="meal_ticket"){
        amountCents=Math.min(tenderedCents,totals.dueCents);
      }else{
        amountCents=tenderedCents;
      }
    }
    const creditOnlyItemImputation=state.mode==="items"&&amountCents===0&&creditUses.length>0;
  if(!Number.isInteger(amountCents)||(!creditOnlyItemImputation&&amountCents<=0)||amountCents>totals.dueCents){
      alert(method==="cash"?"Le montant en espèces doit être supérieur à 0 € et la table doit avoir un solde à régler.":"Montant invalide. Le paiement doit être supérieur à 0 € et ne pas dépasser le reste dû.");
      return;
    }
    if(amountCents===totals.dueCents){
      let remainingCredit=getTablePaymentCredits(data),covered=0;
      for(const previous of data.transactions.filter(tx=>!tx.voidedAt&&paymentCreditAvailable(tx)>0)){
        if(!remainingCredit||covered>=totals.dueCents)break;
        const availableCredit=paymentCreditAvailable(previous);
        const use=Math.min(availableCredit,remainingCredit,totals.dueCents-covered);
        if(use<=0)continue;
        creditUses.push({transactionId:previous.id,amountCents:use});covered+=use;remainingCredit-=use;
      }
      totals.lines.forEach(line=>{
        let qty=line.remainingQuantity;
        line.sources.forEach(source=>{
          const available=Math.max(0,source.quantity-(source.paidQuantity||0)),take=Math.min(qty,available);
          if(take>0){allocations.push({orderId:source.orderId,lineIndex:source.lineIndex,quantity:take,unitCents:source.unitCents,...(source.sharePersonId?{sharePersonId:source.sharePersonId}:{}),...(source.allocationId?{allocationId:source.allocationId}:{})});qty-=take;}
        });
      });
    }
  }
  // Merge repeated references to one credit transaction. The items flow
  // and full-settlement fallback may both discover the same credit; persisting
  // one bounded use ensures a later void restores it exactly once.
  const normalizedCreditUses=[],creditUseTotals=new Map();let creditBudget=Math.max(0,Math.floor(totals.dueCents));
  creditUses.forEach(use=>{
    const id=String(use?.transactionId||""),credit=data.transactions.find(item=>String(item.id)===id);
    const requested=Number(use?.amountCents),already=creditUseTotals.get(id)||0;
    if(!id||!credit||!Number.isFinite(requested)||requested<=0||creditBudget<=0)return;
    const take=Math.min(Math.floor(requested),Math.max(0,paymentCreditAvailable(credit)-already),creditBudget);
    if(take<=0)return;
    creditUseTotals.set(id,already+take);creditBudget-=take;
  });
  creditUseTotals.forEach((amountCents,transactionId)=>normalizedCreditUses.push({transactionId,amountCents}));
  creditUses.splice(0,creditUses.length,...normalizedCreditUses);
  creditUses.forEach(use=>{const credit=data.transactions.find(item=>String(item.id)===String(use.transactionId));if(credit)credit.creditRemainingCents=Math.max(0,paymentCreditAvailable(credit)-Number(use.amountCents||0));});
  const now=new Date().toISOString();
  const tx={id:"pay-"+Date.now().toString(36)+Math.random().toString(36).slice(2,7),method,methodLabel:amountCents===0?"Déjà encaissé (imputation)":methodLabel,allocationType:state.mode==="items"?"items":(allocations.length?"settlement":""),amountCents,tenderedCents:tenderedCents||amountCents,changeCents,tipCents,allocations,creditUses,partsCount,partsPaid,partCount:partsCount,partSplitId:state.mode==="parts"?data.partSplitId:"",partIndexes:Array.isArray(state.partIndexes)?state.partIndexes:[],partProgress:Array.isArray(state.partProgress)?state.partProgress:[],createdAt:now,employeeName:session.employeeName||"Administration",creditRemainingCents:allocations.length?0:amountCents};
  tablePaymentSaveLocks.add(lockKey);
  data.transactions.push(tx);
  session.paymentUpdatedAt=now;
  const saved=persist(session);
  if(!saved){
    data.transactions.pop();
    (tx.creditUses||[]).forEach(use=>{const credit=data.transactions.find(item=>item.id===use.transactionId);if(credit)credit.creditRemainingCents=(Number(credit.creditRemainingCents)||0)+Number(use.amountCents||0);});
    tablePaymentSaveLocks.delete(lockKey);alert("Le paiement n'a pas pu être sauvegardé.");return;
  }
  let cloudSaved=false;
  try{cloudSaved=Boolean(window.AtlasCloud?.isReady?.()&&await window.AtlasCloud.flush());}catch(error){console.error("Synchronisation du paiement impossible :",error);}
  if(!cloudSaved){
    // Restaurer le snapshot intégral : une simple suppression du ticket ne
    // suffit pas, car les crédits imputés ont déjà été décrémentés.
    try{
      const previous=paymentSnapshot===null?{}:JSON.parse(paymentSnapshot);
      if(paymentSnapshot===null)localStorage.removeItem(KEY);else localStorage.setItem(KEY,paymentSnapshot);
      if(window.AtlasCloud?.isReady?.()){
        window.AtlasCloud.queueSave(previous);
        try{await window.AtlasCloud.flush();}catch(rollbackError){console.error("Rollback cloud du paiement fractionné impossible :",rollbackError);}
      }
    }catch(rollbackError){console.error("Restauration complète du paiement impossible :",rollbackError);}
    tablePaymentSaveLocks.delete(lockKey);
    alert("Le paiement n'a pas été confirmé par le cloud. L'état précédent a été restauré localement ; vérifie la connexion et le paiement avant de recommencer.");
    return;
  }
  tablePaymentSaveLocks.delete(lockKey);
  const refreshedSession=current().session||session;
  const updated=getTablePaymentTotals(refreshedSession);
  renderTablePaymentModal(refreshedSession,{mode:state.mode==="items"?"items":(state.mode==="parts"?"parts":"amount"),selected:{},partCount:state.partCount,partsToPay:state.partsToPay,amountValue:""});
  if(changeCents>0)showTablePaymentNotice("Monnaie à rendre","Paiement accepté. Montant encaissé : "+paymentEuro(amountCents)+" · Somme remise : "+paymentEuro(tenderedCents)+" · MONNAIE À RENDRE : "+paymentEuro(changeCents));
  else if(tipCents>0)showTablePaymentNotice("Pourboire par carte","Paiement accepté. Montant encaissé : "+paymentEuro(amountCents)+" · POURBOIRE : "+paymentEuro(tipCents));
  if(updated.dueCents===0)alert("Table entièrement payée. Tu peux maintenant la clôturer.");
}
async function voidTablePayment(session,transactionId,state){
  if(!await ensureAdminTableLock(session))return;
  const latestSession=current().session;
  if(!latestSession||String(latestSession.id)!==String(session?.id||"")){alert("Cette table n'est plus active. Actualise avant d'annuler le paiement.");return;}
  session=latestSession;
  const lockKey=String(session?.id||"");
  if(tablePaymentSaveLocks.has(lockKey))return;
  let data=getTablePaymentData(session),tx=data.transactions.find(item=>item.id===transactionId);
  if(!tx||tx.voidedAt)return;
  if(data.transactions.some(other=>!other.voidedAt&&(other.creditUses||[]).some(use=>String(use.transactionId)===String(transactionId)))){
    alert("Ce paiement a déjà servi à couvrir des articles. Annule d'abord le paiement qui l'utilise.");
    return;
  }
  if(!confirm("Annuler ce paiement de "+paymentEuro(tx.amountCents)+" ? L'opération restera visible dans l'historique."))return;
  const refreshed=await freshAdminLockedTable(session.id);
  if(!refreshed)return;
  session=refreshed.session;
  data=getTablePaymentData(session);
  tx=data.transactions.find(item=>item.id===transactionId);
  if(!tx||tx.voidedAt){alert("Ce paiement a déjà été modifié. Actualise l'historique.");return;}
  if(data.transactions.some(other=>!other.voidedAt&&(other.creditUses||[]).some(use=>String(use.transactionId)===String(transactionId)))){
    alert("Ce paiement est maintenant utilisé par un autre règlement. Annulation refusée.");
    return;
  }
  if(tablePaymentSaveLocks.has(lockKey))return;
  tablePaymentSaveLocks.add(lockKey);
  const paymentSnapshot=localStorage.getItem(KEY);
  const oldPartCount=data.partCount,oldPartTotal=data.partTotalCents;
  let restoredCredits=[];
  const rollback=()=>{
    tx.voidedAt=null;tx.voidedBy="";
    restoredCredits.forEach(({credit,amountCents})=>{credit.creditRemainingCents=Math.max(0,(Number(credit.creditRemainingCents)||0)-amountCents);});
    data.partCount=oldPartCount;data.partTotalCents=oldPartTotal;
    persist(session);
  };
  try{
    restoredCredits=restorePaymentCredits(data,tx.creditUses);
    tx.voidedAt=new Date().toISOString();tx.voidedBy=session.employeeName||"Administration";
    if((Array.isArray(tx.partIndexes)&&tx.partIndexes.length||Array.isArray(tx.partProgress)&&tx.partProgress.length)&&!data.transactions.some(other=>other!==tx&&!other.voidedAt&&String(other.partSplitId||"")===String(tx.partSplitId||"")&&((Array.isArray(other.partIndexes)&&other.partIndexes.length)||(Array.isArray(other.partProgress)&&other.partProgress.length)))){data.partCount=0;data.partTotalCents=0;}
    if(!persist(session)){rollback();return;}
    let cloudSaved=false;
    try{cloudSaved=Boolean(window.AtlasCloud?.isReady?.()&&await window.AtlasCloud.flush());}catch(error){console.error("Synchronisation de l'annulation du paiement impossible :",error);}
    if(!cloudSaved){
      try{
        const previous=paymentSnapshot===null?{}:JSON.parse(paymentSnapshot);
        if(paymentSnapshot===null)localStorage.removeItem(KEY);else localStorage.setItem(KEY,paymentSnapshot);
        if(window.AtlasCloud?.isReady?.()){
          window.AtlasCloud.queueSave(previous);
          try{await window.AtlasCloud.flush();}catch(rollbackError){console.error("Rollback cloud de l'annulation du paiement impossible :",rollbackError);}
        }
      }catch(rollbackError){console.error("Restauration complète après annulation refusée impossible :",rollbackError);}
      alert("L'annulation n'a pas été confirmée par le cloud. Le paiement reste enregistré ; vérifie la connexion avant de recommencer.");
      return;
    }
    renderTablePaymentModal(current().session||session,state);
  }finally{
    tablePaymentSaveLocks.delete(lockKey);
  }
}
window.addEventListener("pagehide",()=>{const key=heldAdminTableLockKey;if(key){try{window.AtlasCloud?.releaseRestaurantTableViewLock?.(key);}catch(error){}}clearAdminTableLock();});
function init(){const root=$("adminTablesRoot");if(!root)return;render();$("adminOpenTableButton")?.addEventListener("click",openAdminTable);$("adminRefreshTablesButton")?.addEventListener("click",render);window.addEventListener("storage",e=>{if(e.key===KEY&&$("tablesSection")?.classList.contains("active"))render();});window.addEventListener("atlascloud:saved",()=>{if($("tablesSection")?.classList.contains("active"))render();});window.addEventListener("atlascloud:state",()=>{if($("tablesSection")?.classList.contains("active"))render();});window.addEventListener("atlasadmin:tables-updated",()=>{if(!adminSuppressTableUpdateRender&&$("tablesSection")?.classList.contains("active"))render();});window.AtlasAdminTables={render,open:id=>{selectedId=String(id);render();}};}
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",init);else init();
window.setInterval(updateAdminOrderTimers,1000);
document.addEventListener("pointerdown",unlockAdminAudio,{passive:true});
document.addEventListener("touchstart",unlockAdminAudio,{passive:true});
document.addEventListener("keydown",unlockAdminAudio);
document.addEventListener("click",async event=>{const button=event.target instanceof Element?event.target.closest(".admin-table-product-options-overlay .atlas-line-delete"):null;if(!button)return;event.preventDefault();event.stopPropagation();const sessionId=button.dataset.adminTrashSession,index=Number(button.dataset.adminTrashIndex),productId=button.dataset.adminTrashProduct;const {session}=current();const line=session?.items?.[index];if(!session||String(session.id)!==String(sessionId)||!line||String(line.productId)!==String(productId)){alert("Cette ligne a changé. Ferme puis rouvre ses options.");return;}if(!confirm("Retirer les "+(Number(line.quantity)||1)+" "+(line.name||button.getAttribute("aria-label")||"produits")+" de la commande ?"))return;const removed=await removeDraft(sessionId,index);if(removed){document.querySelectorAll(".admin-table-product-options-overlay").forEach(node=>node.remove());render();}},true);
function openAdminProductOptions(sessionId,productId,lineIndex=null){const {p}=current(),session=(sessions(p)||[]).find(item=>String(item.id)===String(sessionId));if(!session)return;selectedId=session.id;const product=(p.stockProducts||[]).find(x=>String(x.id)===String(productId));if(!product||!session)return;const category=(p.stockCategories||[]).find(x=>String(x.id)===String(product.categoryId));const assigned=[...(category?.optionGroupIds||[]),...(product.categoryOptionGroupIds||[]),...(product.optionGroupIds||[])],assignedGroups=(p.optionGroups||[]).filter(g=>assigned.includes(g.id)),missing=assignedGroups.find(g=>g.required&&(!Array.isArray(g.options)||!g.options.length));if(missing){alert("Le groupe obligatoire « "+missing.name+" » ne contient aucune option. Demande au responsable de le compléter.");return;}const groups=assignedGroups.filter(g=>Array.isArray(g.options)&&g.options.length),resolvedLineIndex=lineIndex!==null&&String(session.items[lineIndex]?.productId)===String(productId)?lineIndex:(session.items||[]).findIndex(item=>String(item.productId)===String(productId)&&item.type!=="menu"),existing=resolvedLineIndex<0?null:session.items[resolvedLineIndex],categoryName=String(category?.name||"").toLocaleLowerCase("fr-FR"),legacyMeatCooking=categoryName.includes("viande")&&!groups.some(g=>String(g.name||"").toLocaleLowerCase("fr-FR").includes("cuisson"));lineIndex=resolvedLineIndex;let selectedCooking=String(existing?.cuisson||"");const overlay=document.createElement("div");overlay.className="product-options-overlay admin-table-product-options-overlay";const modal=document.createElement("section");modal.className="product-options-modal";modal.setAttribute("role","dialog");modal.setAttribute("aria-modal","true");const kicker=document.createElement("p");kicker.className="kicker";kicker.textContent="PERSONNALISATION";const titleRow=document.createElement("div");titleRow.className="product-title-row";const heading=document.createElement("h2");heading.textContent=product.name;const noteButton=document.createElement("button");noteButton.type="button";noteButton.className="product-note-button";noteButton.textContent="✎";noteButton.title="Ajouter une consigne pour le bar ou la cuisine";noteButton.setAttribute("aria-label","Ajouter une note pour "+product.name);const noteArea=document.createElement("textarea");noteArea.className="product-note-textarea";noteArea.placeholder="Consigne pour le bar ou la cuisine…";noteArea.rows=3;noteArea.value=String(existing?.note||"");noteArea.hidden=!existing?.note;noteButton.addEventListener("click",()=>{noteArea.hidden=!noteArea.hidden;if(!noteArea.hidden)noteArea.focus();});titleRow.append(heading,noteButton);if(existing){const removeAll=document.createElement("button");removeAll.type="button";removeAll.className="atlas-line-delete";removeAll.textContent="🗑";removeAll.dataset.adminTrashSession=String(sessionId);removeAll.dataset.adminTrashIndex=String(lineIndex);removeAll.dataset.adminTrashProduct=String(productId);removeAll.title="Retirer toute cette ligne de commande";removeAll.setAttribute("aria-label","Retirer tous les "+product.name);titleRow.appendChild(removeAll);}modal.append(kicker,titleRow,noteArea);if(existing){const quantityBar=document.createElement("div");quantityBar.className="atlas-modal-quantity";const quantityLabel=document.createElement("strong");quantityLabel.textContent="Quantité : "+existing.quantity;const minus=document.createElement("button");minus.type="button";minus.className="atlas-modal-quantity-button";minus.textContent="−";minus.onclick=async()=>{minus.disabled=true;plus.disabled=true;try{await adjustDraft(sessionId,lineIndex,-1);const currentLine=current().session?.items?.[lineIndex];if(!currentLine||String(currentLine.productId)!==String(productId)){overlay.remove();return;}quantityLabel.textContent="Quantité : "+currentLine.quantity;}finally{minus.disabled=false;plus.disabled=false;}};const plus=document.createElement("button");plus.type="button";plus.className="atlas-modal-quantity-button";plus.textContent="+";plus.onclick=async()=>{minus.disabled=true;plus.disabled=true;try{await adjustDraft(sessionId,lineIndex,1);const currentLine=current().session?.items?.[lineIndex];if(!currentLine||String(currentLine.productId)!==String(productId)){overlay.remove();return;}quantityLabel.textContent="Quantité : "+currentLine.quantity;}finally{minus.disabled=false;plus.disabled=false;}};quantityBar.append(minus,quantityLabel,plus);modal.appendChild(quantityBar);}let customizeQuantity=1;const customizeBar=document.createElement("div");customizeBar.className="atlas-modal-quantity";const customizeLabel=document.createElement("strong");customizeLabel.textContent="Quantité à personnaliser : "+customizeQuantity;const customizeMinus=document.createElement("button");customizeMinus.type="button";customizeMinus.className="atlas-modal-quantity-button";customizeMinus.textContent="−";const customizePlus=document.createElement("button");customizePlus.type="button";customizePlus.className="atlas-modal-quantity-button";customizePlus.textContent="+";const updateCustomizeQuantity=delta=>{customizeQuantity=Math.max(1,Math.min(Number(existing?.quantity)||1,customizeQuantity+delta));customizeLabel.textContent="Quantité à personnaliser : "+customizeQuantity;};customizeMinus.onclick=()=>updateCustomizeQuantity(-1);customizePlus.onclick=()=>updateCustomizeQuantity(1);customizeBar.append(customizeMinus,customizeLabel,customizePlus);if(existing&&Number(existing.quantity)>1)modal.appendChild(customizeBar);const selections=new Map();if(legacyMeatCooking){const field=document.createElement("fieldset");field.className="product-option-group";const legend=document.createElement("legend");legend.textContent="Cuisson · obligatoire";field.appendChild(legend);["Bleu","Saignant","À point","Bien cuit"].forEach(value=>{const label=document.createElement("label");label.className="product-option-choice";const input=document.createElement("input");input.type="radio";input.name="admin-legacy-meat-cooking";input.value=value;input.checked=selectedCooking===value;input.addEventListener("change",()=>{if(input.checked)selectedCooking=value;});const span=document.createElement("span");span.textContent=value;label.append(input,span);field.appendChild(label);});modal.appendChild(field);}groups.forEach(group=>{const current=(existing?.options||[]).filter(o=>(group.options||[]).some(candidate=>candidate.id===o.id)).map(o=>o.id);selections.set(group.id,new Set(current));const field=document.createElement("fieldset");field.className="product-option-group";const legend=document.createElement("legend");legend.textContent=group.name+(group.required?" · obligatoire":" · facultatif");field.appendChild(legend);const choices=document.createElement("div");choices.className=group.displayStyle==="grid"?"product-option-choices-grid":"product-option-choices-list";(group.options||[]).forEach(option=>{const label=document.createElement("label");label.className="product-option-choice"+(group.displayStyle==="grid"?" product-option-choice-button":"");const input=document.createElement("input");input.type="checkbox";input.name="option-group-"+group.id;input.value=option.id;input.checked=current.includes(option.id);input.addEventListener("change",()=>{const set=selections.get(group.id);if(input.checked){const max=group.max===null?Infinity:Math.max(1,Number(group.max)||1);if(max===1){set.clear();choices.querySelectorAll('input[type="checkbox"]').forEach(other=>{if(other!==input)other.checked=false;});}else if(set.size>=max){input.checked=false;alert("Maximum : "+max+" choix pour « "+group.name+" ».");return;}set.add(option.id);}else set.delete(option.id);});const stock=option.stockProductId?(p.stockProducts||[]).find(x=>String(x.id)===String(option.stockProductId)):null;const span=document.createElement("span");span.textContent=option.name+(Number(option.price)>0?" · +"+Number(option.price).toFixed(2)+" €":"")+(stock?" · stock lié":"");label.append(input,span);choices.appendChild(label);});field.appendChild(choices);const limit=document.createElement("small");limit.className="product-option-limit";limit.textContent=(group.min||0)+" minimum · "+(group.max===null?"plusieurs":group.max)+" maximum";field.appendChild(limit);modal.appendChild(field);});const actions=document.createElement("div");actions.className="product-options-actions";const cancel=document.createElement("button");cancel.type="button";cancel.className="small-button";cancel.textContent="Annuler";cancel.onclick=()=>overlay.remove();const confirm=document.createElement("button");confirm.type="button";confirm.className="button button-primary";confirm.textContent=existing?"Enregistrer les modifications":"Ajouter à la commande";confirm.onclick=async()=>{const chosen=[];if(legacyMeatCooking&&!selectedCooking){alert("Choisis une cuisson avant d’ajouter ce plat.");return;}for(const group of groups){const ids=Array.from(selections.get(group.id)||[]),min=Math.max(group.required?1:0,Number(group.min)||0),max=group.max===null?Infinity:Math.max(1,Number(group.max)||1);if(ids.length<min||ids.length>max){alert("Le groupe « "+group.name+" » nécessite "+min+" à "+(max===Infinity?"plusieurs":max)+" choix.");return;}ids.forEach(id=>{const option=(group.options||[]).find(o=>o.id===id);if(option)chosen.push({id:option.id,groupId:group.id,groupName:group.name,name:option.name,price:Number(option.price)||0,stockProductId:option.stockProductId||null,stockQuantity:Number(option.stockQuantity)||1});});}if(existing){const originalQuantity=Math.max(1,Number(existing.quantity)||1),applyQuantity=Math.min(originalQuantity,Math.max(1,customizeQuantity)),oldOptions=existing.options||[],tracked=Math.min(originalQuantity,Math.max(0,Number(existing.optionStockDeductedQuantity)||0)),ids=new Set([...oldOptions.map(o=>o.id),...chosen.map(o=>o.id)]),deltas=new Map();for(const id of ids){const old=oldOptions.find(o=>o.id===id),next=chosen.find(o=>o.id===id),stockId=(next||old)?.stockProductId;if(!stockId)continue;const stock=(p.stockProducts||[]).find(x=>String(x.id)===String(stockId));if(!stock){alert("Le produit de stock lié à "+(next||old).name+" n'existe plus.");return;}const oldPerUnit=old?(Number(old.stockQuantity)||0):0,newPerUnit=next?(Number(next.stockQuantity)||0):0,previouslyTrackedQuantity=old?Math.min(applyQuantity,tracked):0,delta=newPerUnit*applyQuantity-oldPerUnit*previouslyTrackedQuantity;deltas.set(String(stockId),(deltas.get(String(stockId))||0)+delta);}for(const [stockId,delta] of deltas){const stock=(p.stockProducts||[]).find(x=>String(x.id)===stockId);if(delta>0&&Number(stock.quantity||0)<delta){alert("Stock insuffisant pour "+stock.name+". Disponible : "+Number(stock.quantity||0)+" "+(stock.unit||"unité")+".");return;}}const beforeRaw=localStorage.getItem(KEY),beforeItems=JSON.parse(JSON.stringify(session.items)),beforeStock=(p.stockProducts||[]).map(item=>({id:String(item.id),quantity:Number(item.quantity)||0,updatedAt:item.updatedAt||""}));
deltas.forEach((delta,stockId)=>{const stock=(p.stockProducts||[]).find(x=>String(x.id)===stockId);stock.quantity=Number(((Number(stock.quantity)||0)-delta).toFixed(3));stock.updatedAt=new Date().toISOString();});if(applyQuantity<originalQuantity){const remainderTracked=Math.max(0,tracked-applyQuantity),recordedRecipe=Array.isArray(existing.recipeStockDeductions)?existing.recipeStockDeductions:null,customRatio=applyQuantity/originalQuantity;existing.quantity=originalQuantity-applyQuantity;existing.optionStockDeductedQuantity=remainderTracked;const customized={...existing,quantity:applyQuantity,options:chosen,note:String(noteArea.value||"").trim(),optionStockDeductedQuantity:chosen.some(o=>o.stockProductId)?applyQuantity:0,updatedAt:new Date().toISOString()};if(recordedRecipe){customized.recipeStockDeductions=recordedRecipe.map(item=>({...item,quantity:Number(((Number(item.quantity)||0)*customRatio).toFixed(6))})).filter(item=>item.quantity>0.0000001);existing.recipeStockDeductions=recordedRecipe.map(item=>({...item,quantity:Number(((Number(item.quantity)||0)*(1-customRatio)).toFixed(6))})).filter(item=>item.quantity>0.0000001);}if(legacyMeatCooking)customized.cuisson=selectedCooking;session.items.splice(lineIndex+1,0,customized);}else{existing.options=chosen;existing.note=String(noteArea.value||"").trim();existing.optionStockDeductedQuantity=chosen.some(o=>o.stockProductId)?originalQuantity:0;if(legacyMeatCooking)existing.cuisson=selectedCooking;existing.updatedAt=new Date().toISOString();}if(await persistAndConfirm(session,payload=>payload.stockProducts=p.stockProducts)){render();overlay.remove();return;}
session.items=beforeItems;const previousById=new Map(beforeStock.map(item=>[item.id,item]));(p.stockProducts||[]).forEach(item=>{const previous=previousById.get(String(item.id));if(previous){item.quantity=previous.quantity;item.updatedAt=previous.updatedAt;}});try{if(beforeRaw===null)localStorage.removeItem(KEY);else localStorage.setItem(KEY,beforeRaw);}catch(error){}return;}await addProduct(sessionId,productId,1,legacyMeatCooking?selectedCooking:"",chosen,String(noteArea.value||"").trim());overlay.remove();};actions.append(cancel,confirm);modal.appendChild(actions);overlay.appendChild(modal);overlay.addEventListener("click",e=>{if(e.target===overlay)overlay.remove();});document.body.appendChild(overlay);}
async function adjustDraft(id,index,delta){
 const {p,session}=current(),line=session?.items?.[index];if(!session||String(session.id)!==String(id)||!line||![-1,1].includes(delta))return;
 const product=(p.stockProducts||[]).find(x=>String(x.id)===String(line.productId));if(!product){alert("Ce produit n'existe plus dans le stock.");return;}
 if(line.stockDeducted===true&&Array.isArray(product.recipeIngredients)&&product.recipeIngredients.length&&(!Array.isArray(line.recipeStockDeductions)||!line.recipeStockDeductions.length)){alert("Modification impossible : cette recette a été déduite sans historique de consommation. Fais vérifier le stock avant de la modifier.");return;}
 const beforeItems=JSON.parse(JSON.stringify(session.items)),beforeStock=(p.stockProducts||[]).map(item=>({id:String(item.id),quantity:Number(item.quantity)||0,updatedAt:item.updatedAt||""}));
 const qty=Number(line.quantity)||0,tracked=Math.min(qty,Math.max(0,Number(line.optionStockDeductedQuantity)||0)),opts=new Map();
 (line.options||[]).forEach(o=>{const sid=String(o.stockProductId||""),n=Number(o.stockQuantity)||0;if(sid&&n>0)opts.set(sid,(opts.get(sid)||0)+n);});
 const requirement=getAdminStockRequirement(product,1,p);
 if(!requirement?.product||!Number.isFinite(requirement.quantity)||requirement.quantity<0){alert("La liaison de stock de "+product.name+" est invalide. Vérifie la bouteille, le fût ou la recette.");return;}
 const recipeNeeds=getAdminRecipeNeeds(product,1,p);
 if(Array.isArray(product.recipeIngredients)&&product.recipeIngredients.length&&!recipeNeeds){alert("La recette de "+product.name+" contient une unité ou une quantité invalide.");return;}
 // When decreasing an already-consumed draft, restore the exact recorded recipe
 // quantities per unit; the catalogue recipe may have changed since deduction.
 const adjustmentRecipeNeeds=line.stockDeducted===true&&delta<0&&qty>0&&Array.isArray(line.recipeStockDeductions)&&line.recipeStockDeductions.length
  ?new Map(line.recipeStockDeductions.map(entry=>[String(entry.stockProductId),(Number(entry.quantity)||0)/qty]))
  :recipeNeeds;
 const mainDeltas=new Map();if(requirement.quantity>0)mainDeltas.set(String(requirement.product.id),requirement.quantity);
 if(adjustmentRecipeNeeds)for(const [sid,amount] of adjustmentRecipeNeeds)mainDeltas.set(sid,(mainDeltas.get(sid)||0)+amount);
 const optionDeltas=new Map();if(tracked>0)opts.forEach((amount,sid)=>optionDeltas.set(sid,amount));
 const changes=new Map();const add=(sid,amount)=>{if(sid&&Number.isFinite(amount)&&amount>0)changes.set(String(sid),(changes.get(String(sid))||0)+amount);};
 if(delta>0){
  if(line.stockDeducted!==true){
   // A normal draft has not consumed stock yet. Keep it unconsumed so sendDraft
   // deducts the complete quantity atomically, rather than only the extra unit.
   line.quantity=Number((qty+1).toFixed(3));
  }else{
   mainDeltas.forEach(add);optionDeltas.forEach(add);
   for(const [sid,n] of changes){const stock=(p.stockProducts||[]).find(x=>String(x.id)===sid);if(!stock||Number(stock.quantity||0)<n){alert("Stock insuffisant pour "+(stock?.name||product.name)+". Disponible : "+Number(stock?.quantity||0)+" "+(stock?.unit||"unité")+".");return;}}
   changes.forEach((n,sid)=>{const stock=(p.stockProducts||[]).find(x=>String(x.id)===sid);stock.quantity=Number(((Number(stock.quantity)||0)-n).toFixed(6));stock.updatedAt=new Date().toISOString();});
   line.quantity=Number((qty+1).toFixed(3));
   if(recipeNeeds){const recorded=Array.isArray(line.recipeStockDeductions)?line.recipeStockDeductions:[];const totals=new Map(recorded.map(entry=>[String(entry.stockProductId),Number(entry.quantity)||0]));recipeNeeds.forEach((amount,sid)=>totals.set(sid,(totals.get(sid)||0)+amount));line.recipeStockDeductions=Array.from(totals,([stockProductId,amount])=>({stockProductId,quantity:Number(amount.toFixed(6))}));}
   if(tracked>0)line.optionStockDeductedQuantity=tracked+1;
  }
 }else{
  if(line.stockDeducted===true){
   mainDeltas.forEach((amount,sid)=>{const stock=(p.stockProducts||[]).find(x=>String(x.id)===sid);if(stock){stock.quantity=Number(((Number(stock.quantity)||0)+amount).toFixed(6));stock.updatedAt=new Date().toISOString();}});
   if(Array.isArray(line.recipeStockDeductions))line.recipeStockDeductions=line.recipeStockDeductions.map(entry=>({...entry,quantity:Number(Math.max(0,(Number(entry.quantity)||0)-(adjustmentRecipeNeeds?.get(String(entry.stockProductId))||0)).toFixed(6))})).filter(entry=>entry.quantity>0.0000001);
  }
  if(tracked>0){optionDeltas.forEach((amount,sid)=>{const stock=(p.stockProducts||[]).find(x=>String(x.id)===sid);if(stock){stock.quantity=Number(((Number(stock.quantity)||0)+amount).toFixed(6));stock.updatedAt=new Date().toISOString();}});line.optionStockDeductedQuantity=tracked-1;}
  if(qty<=1)session.items.splice(index,1);else line.quantity=Number((qty-1).toFixed(3));
 }
 if(await persistAndConfirm(session,payload=>payload.stockProducts=p.stockProducts))render();
 else{
  session.items=beforeItems;
  const previousById=new Map(beforeStock.map(item=>[item.id,item]));
  (p.stockProducts||[]).forEach(item=>{const previous=previousById.get(String(item.id));if(previous){item.quantity=previous.quantity;item.updatedAt=previous.updatedAt;}});
 }
}
})();
