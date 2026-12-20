(()=>{
"use strict";
const KEY="atlasDataV1";
let selectedId="";
let filter="all";
const $=id=>document.getElementById(id);
const read=()=>{try{return JSON.parse(localStorage.getItem(KEY)||"{}")||{};}catch(e){return {};}};
const money=value=>(Number(value)||0).toLocaleString("fr-FR",{style:"currency",currency:"EUR"});
const esc=value=>String(value??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
function getSessions(payload){
 const map=payload.employeePadSessionsByEmployee&&typeof payload.employeePadSessionsByEmployee==="object"?payload.employeePadSessionsByEmployee:{};
 const out=[];
 Object.entries(map).forEach(([ownerId,entry])=>(Array.isArray(entry?.activeTables)?entry.activeTables:[]).forEach(s=>{
  if(!s?.id)return;
  const employee=entry.employee||payload.employeeInvitations?.[ownerId]?.employee||{};
  out.push({...s,ownerInviteId:ownerId,employeeName:[employee.firstName,employee.lastName].filter(Boolean).join(" ")||s.employeeName||"Employé"});
 }));
 (payload.employeePadSessions?.activeTables||[]).forEach(s=>{if(s?.id&&!out.some(x=>String(x.id)===String(s.id)))out.push({...s,ownerInviteId:String(s.ownerInviteId||s.employeeSessionKey||""),employeeName:s.employeeName||"Employé"});});
 return out.sort((a,b)=>String(a.tableName||"").localeCompare(String(b.tableName||""),"fr",{numeric:true,sensitivity:"base"}));
}
function current(){
 const p=read();return {payload:p,sessions:getSessions(p),session:getSessions(p).find(s=>String(s.id)===String(selectedId))||null};
}
function writePayload(payload){
 localStorage.setItem(KEY,JSON.stringify(payload));
 // Sauvegarder exactement le payload construit ici : saveData() réinjecterait
 // les anciens tableaux globaux et pourrait écraser le stock modifié dans ce module.
 if(window.AtlasCloud?.isReady())window.AtlasCloud.queueSave(payload);
 window.dispatchEvent(new CustomEvent("atlasadmin:tables-updated"));
}
function persistSession(session,mutatePayload){
 const p=read(),map=p.employeePadSessionsByEmployee&&typeof p.employeePadSessionsByEmployee==="object"?p.employeePadSessionsByEmployee:{};
 const owner=String(session.ownerInviteId||session.employeeSessionKey||"");
 if(!owner){alert("Propriétaire de cette table introuvable. Aucune modification enregistrée.");return false;}
 const entry=map[owner];
 if(!entry||!Array.isArray(entry.activeTables)){alert("La session du propriétaire n'est plus disponible. Actualise les tables.");return false;}
 const index=entry.activeTables.findIndex(x=>String(x.id)===String(session.id));
 if(index<0){alert("Cette table a été modifiée ou clôturée sur un autre appareil. Actualise.");return false;}
 entry.activeTables[index]=session;
 map[owner]=entry;p.employeePadSessionsByEmployee=map;
 if(typeof mutatePayload==="function")mutatePayload(p);
 p.employeePadSessions={...(p.employeePadSessions||{}),activeTables:Object.values(map).flatMap(x=>Array.isArray(x?.activeTables)?x.activeTables:[]),completedOrders:Object.values(map).flatMap(x=>Array.isArray(x?.completedOrders)?x.completedOrders:[]),updatedAt:new Date().toISOString()};
 writePayload(p);return true;
}
function total(session){
 const lines=[...(session.items||[]),...(session.sentOrders||[]).flatMap(o=>o.items||[])];
 const cents=lines.reduce((sum,line)=>sum+Math.round((((Number(line.price)||0)+(line.options||[]).reduce((s,o)=>s+(Number(o.price)||0),0))*(Number(line.quantity)||0))*100),0);
 const tx=(session.paymentData?.transactions||[]);
 const paid=tx.reduce((s,t)=>s+Math.round((Number(t.amountCents)!==undefined?Number(t.amountCents)/100:Number(t.amount)||0)*100),0);
 return {cents,paidCents:paid,dueCents:Math.max(0,cents-paid)};
}
function orderItems(session){
 const rows=[];
 (session.items||[]).forEach((x,i)=>rows.push({kind:"draft",index:i,line:x}));
 (session.sentOrders||[]).filter(o=>!o.closed&&!o.cancelled).forEach(o=>(o.items||[]).forEach(x=>rows.push({kind:"sent",order:o,line:x})));
 return rows;
}
function render(){
 const root=$("adminTablesRoot");if(!root)return;
 const {sessions,session}=current();
 const opened=sessions.filter(s=>filter==="all"||String(s.ownerInviteId)===filter);
 const owners=[...new Map(sessions.map(s=>[s.ownerInviteId,s.employeeName])).entries()];
 root.innerHTML="";
 const toolbar=document.createElement("div");toolbar.className="admin-tables-toolbar";
 const all=document.createElement("button");all.type="button";all.className="secondary-button";all.textContent="Toutes les tables ("+sessions.length+")";all.onclick=()=>{filter="all";render();};
 toolbar.appendChild(all);
 owners.forEach(([id,name])=>{const b=document.createElement("button");b.type="button";b.className="secondary-button";b.textContent=name+" ("+sessions.filter(s=>s.ownerInviteId===id).length+")";b.onclick=()=>{filter=id;render();};toolbar.appendChild(b);});
 root.appendChild(toolbar);
 if(!sessions.length){const empty=document.createElement("div");empty.className="panel-card empty-state";empty.textContent="Aucune table ouverte pour le moment. Les tables ouvertes depuis Admin ou n’importe quel PAD apparaîtront ici.";root.appendChild(empty);return;}
 const layout=document.createElement("div");layout.className="admin-tables-layout";
 const list=document.createElement("div");list.className="admin-tables-list";
 opened.forEach(s=>{
  const b=document.createElement("button");b.type="button";b.className="admin-live-table-card"+(String(s.id)===String(selectedId)?" active":"");
  const t=total(s),items=orderItems(s),ready=(s.sentOrders||[]).some(o=>["bar","cuisine"].some(k=>o.stationStatus?.[k]==="done"&&!o.stationAcknowledgedAt?.[k]));
  b.innerHTML='<span class="admin-live-table-top"><strong>Table '+esc(s.tableName||"—")+'</strong><span class="admin-live-table-status">Ouverte</span></span><span class="admin-live-table-meta">'+esc(s.guests||0)+' couverts · '+esc(s.roomName||"Service")+'</span><span class="admin-live-table-meta">Propriétaire : '+esc(s.employeeName)+'</span><span class="admin-live-table-total">'+money(t.cents/100)+' · '+items.length+' ligne(s)</span>'+(ready?'<span class="pad-table-ready-label">COMMANDE PRÊTE</span>':"");
  b.onclick=()=>{selectedId=s.id;render();};list.appendChild(b);
 });
 layout.appendChild(list);
 const detail=document.createElement("div");detail.className="admin-table-detail";
 if(!session){detail.innerHTML='<div class="panel-card muted">Sélectionne une table pour consulter son contenu.</div>';}
 else renderDetail(detail,session);
 layout.appendChild(detail);root.appendChild(layout);
}
function renderDetail(host,s){
 const sums=total(s);
 const heading=document.createElement("div");heading.className="panel-card";
 heading.innerHTML='<div class="admin-table-detail-heading"><div><span class="eyebrow">TABLE OUVERTE</span><h2>Table '+esc(s.tableName||"—")+'</h2><p>Propriétaire : <strong>'+esc(s.employeeName)+'</strong> · '+esc(s.guests||0)+' couverts</p></div><button type="button" class="secondary-button" id="adminTableBack">← Toutes les tables</button></div><div class="admin-table-totals"><div><span>Total de la table</span><strong>'+money(sums.cents/100)+'</strong></div><div><span>Déjà encaissé</span><strong>'+money(sums.paidCents/100)+'</strong></div><div><span>Reste à payer</span><strong>'+money(sums.dueCents/100)+'</strong></div></div>';
 host.appendChild(heading);$("adminTableBack").onclick=()=>{selectedId="";render();};
 const items=document.createElement("section");items.className="panel-card";items.innerHTML="<h3>Articles et commandes</h3>";
 const rows=orderItems(s);
 if(!rows.length){const p=document.createElement("p");p.className="muted";p.textContent="Aucun article sur cette table.";items.appendChild(p);}
 rows.forEach(row=>{
  const x=row.line,price=(Number(x.price)||0)+(x.options||[]).reduce((a,o)=>a+(Number(o.price)||0),0);
  const line=document.createElement("div");line.className="admin-table-item";
  const info=document.createElement("div");info.innerHTML='<strong>'+esc(x.quantity||0)+' × '+esc(x.name||"Article")+'</strong><small>'+esc(x.cuisson||"")+(x.options?.length?" · "+esc(x.options.map(o=>o.name).join(", ")):"")+'</small><small>'+money(price*(Number(x.quantity)||0))+' · '+(row.kind==="draft"?"Panier non envoyé":"Commande envoyée")+'</small>';
  line.appendChild(info);
  if(row.kind==="draft"){const remove=document.createElement("button");remove.type="button";remove.className="small-button";remove.textContent="Retirer";remove.onclick=()=>removeDraft(s.id,row.index);line.appendChild(remove);}
  items.appendChild(line);
 });
 host.appendChild(items);
 const add=document.createElement("section");add.className="panel-card";add.innerHTML="<h3>Ajouter un article au panier</h3><p class=\"muted\">L’article est ajouté au panier de la table et le stock est mis à jour.</p>";
 const products=Array.isArray(current().payload.stockProducts)?current().payload.stockProducts:[];
 const select=document.createElement("select");select.className="admin-table-product-select";select.innerHTML='<option value="">Choisir un produit…</option>'+products.map(p=>'<option value="'+esc(p.id)+'">'+esc(p.name)+' · '+money(p.price)+' · stock '+esc(p.quantity)+'</option>').join("");
 const qty=document.createElement("input");qty.type="number";qty.min="1";qtystep(qty);qty.value="1";qty.className="admin-table-quantity";
 const addBtn=document.createElement("button");addBtn.type="button";addBtn.className="primary";addBtn.textContent="Ajouter au panier";addBtn.onclick=()=>addProduct(s.id,select.value,qty.value);
 add.append(select,qty,addBtn);host.appendChild(add);
 const actions=document.createElement("section");actions.className="panel-card";actions.innerHTML="<h3>Gestion de la table</h3>";
 const close=document.createElement("button");close.type="button";close.className="danger-button";close.textContent="Clôturer la table";
 close.onclick=()=>closeTable(s.id);
 actions.appendChild(close);host.appendChild(actions);
 const payments=(s.paymentData?.transactions||[]);
 if(payments.length){const history=document.createElement("section");history.className="panel-card";history.innerHTML="<h3>Paiements enregistrés</h3>";payments.forEach(t=>{const p=document.createElement("p");p.textContent=(t.method||"Paiement")+" · "+money((Number(t.amountCents)||0)/100)+" · "+(t.createdAt?new Date(t.createdAt).toLocaleString("fr-FR"):"");history.appendChild(p);});host.appendChild(history);}
}
function qtystep(input){input.step="1";input.inputMode="numeric";}
function addProduct(sessionId,productId,quantity){
 const {payload,session}=current();if(!session||String(session.id)!==String(sessionId))return;
 const product=(payload.stockProducts||[]).find(p=>String(p.id)===String(productId));const n=Math.floor(Number(quantity));
 if(!product||!Number.isInteger(n)||n<1){alert("Choisis un produit et une quantité valide.");return;}
 if((Number(product.quantity)||0)<n){alert("Stock insuffisant pour "+product.name+".");return;}
 product.quantity=Number(((Number(product.quantity)||0)-n).toFixed(3));product.updatedAt=new Date().toISOString();
 session.items=Array.isArray(session.items)?session.items:[];
 const existing=session.items.find(x=>String(x.productId)===String(product.id)&&!x.cuisson&&!(x.options||[]).length);
 if(existing){existing.quantity=(Number(existing.quantity)||0)+n;existing.stockDeducted=true;}
 else session.items.push({productId:String(product.id),name:product.name,price:Number(product.price)||0,quantity:n,unit:product.unit||"unité",cuisson:"",options:[],stockDeducted:true,optionStockDeductedQuantity:0});
 persistSession(session,p=>{p.stockProducts=payload.stockProducts;});
 render();
}
function removeDraft(sessionId,index){
 const {payload,session}=current();if(!session||!session.items?.[index])return;
 const line=session.items[index];
 if(line.stockDeducted===true){const product=(payload.stockProducts||[]).find(p=>String(p.id)===String(line.productId));if(product)product.quantity=Number(((Number(product.quantity)||0)+(Number(line.quantity)||0)).toFixed(3));}
 (line.options||[]).forEach(o=>{if(!o.stockProductId)return;const product=(payload.stockProducts||[]).find(p=>String(p.id)===String(o.stockProductId));if(product)product.quantity=Number(((Number(product.quantity)||0)+(Number(o.stockQuantity)||0)*(Number(line.optionStockDeductedQuantity)||0)).toFixed(3));});
 session.items.splice(index,1);
 persistSession(session,p=>{p.stockProducts=payload.stockProducts;});render();
}
function closeTable(sessionId){
 const {session}=current();if(!session||String(session.id)!==String(sessionId))return;
 const t=total(session);
 if(t.dueCents>0){alert("Impossible de clôturer : il reste "+money(t.dueCents/100)+" à encaisser. Le paiement doit être enregistré depuis le PAD.");return;}
 if(!confirm("Clôturer la table "+session.tableName+" ?"))return;
 const p=read(),map=p.employeePadSessionsByEmployee||{},owner=String(session.ownerInviteId||"");
 const entry=map[owner];if(!entry)return;
 entry.activeTables=(entry.activeTables||[]).filter(x=>String(x.id)!==String(session.id));
 entry.completedOrders=Array.isArray(entry.completedOrders)?entry.completedOrders:[];
 entry.completedOrders.unshift({...session,closedAt:new Date().toISOString(),revenue:t.cents/100});
 entry.updatedAt=new Date().toISOString();map[owner]=entry;p.employeePadSessionsByEmployee=map;
 p.employeePadSessions={...(p.employeePadSessions||{}),activeTables:Object.values(map).flatMap(x=>x.activeTables||[]),completedOrders:Object.values(map).flatMap(x=>x.completedOrders||[]),updatedAt:new Date().toISOString()};
 if(session.floorTableId&&p.floorPlanTableStates)p.floorPlanTableStates[session.floorTableId]=false;
 writePayload(p);selectedId="";render();
}
function init(){
 const root=$("adminTablesRoot");if(!root)return;
 render();
 window.addEventListener("storage",e=>{if(e.key===KEY&&$("tablesSection")?.classList.contains("active"))render();});
 window.addEventListener("atlascloud:saved",()=>{if($("tablesSection")?.classList.contains("active"))render();});
 window.AtlasAdminTables={render,open:id=>{selectedId=String(id);render();}};
}
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",init);else init();
})();