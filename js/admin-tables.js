(()=>{
"use strict";
const KEY="atlasDataV1";
let selectedId="",busy=false,catalogSelection=["",""];
const $=id=>document.getElementById(id);
const read=()=>{try{return JSON.parse(localStorage.getItem(KEY)||"{}")||{};}catch(e){return {};}};
const money=cents=>(Number(cents||0)/100).toLocaleString("fr-FR",{style:"currency",currency:"EUR"});
const esc=value=>String(value??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const cents=value=>Math.round((Number(value)||0)*100);
function sessions(p){
 const map=p.employeePadSessionsByEmployee&&typeof p.employeePadSessionsByEmployee==="object"?p.employeePadSessionsByEmployee:{},out=[];
 Object.entries(map).forEach(([ownerId,entry])=>(Array.isArray(entry?.activeTables)?entry.activeTables:[]).forEach(s=>{
  if(!s?.id)return;const employee=entry.employee||p.employeeInvitations?.[ownerId]?.employee||{};
  out.push({...s,ownerInviteId:ownerId,employeeName:[employee.firstName,employee.lastName].filter(Boolean).join(" ")||s.employeeName||"Employé"});
 }));
 (p.employeePadSessions?.activeTables||[]).forEach(s=>{if(s?.id&&!out.some(x=>String(x.id)===String(s.id)))out.push({...s,ownerInviteId:String(s.ownerInviteId||s.employeeSessionKey||""),employeeName:s.employeeName||"Employé"});});
 return out.sort((a,b)=>String(a.tableName||"").localeCompare(String(b.tableName||""),"fr",{numeric:true,sensitivity:"base"}));
}
function current(){const p=read(),all=sessions(p);return {p,all,session:all.find(s=>String(s.id)===String(selectedId))||null};}
function ordersFor(s,p){
 const map=new Map(),table=String(s.tableName||"").toLocaleLowerCase("fr-FR");
 [...(Array.isArray(s.sentOrders)?s.sentOrders:[]),...(Array.isArray(p.serviceOrders)?p.serviceOrders:[])].forEach(o=>{
  if(!o||o.source!=="employee-pad")return;
  if(o.employeeSessionId===s.id||(!o.employeeSessionId&&String(o.tableName||"").toLocaleLowerCase("fr-FR")===table))map.set(String(o.id),o);
 });
 return [...map.values()].filter(o=>!o.closed&&!o.cancelled&&!o.cancelledAt&&!o.voidedAt).sort((a,b)=>new Date(a.serverSentAt||a.createdAt)-new Date(b.serverSentAt||b.createdAt));
}
function paymentData(s){if(!s.paymentData||typeof s.paymentData!=="object")s.paymentData={transactions:[],discountCents:0,notes:[]};if(!Array.isArray(s.paymentData.transactions))s.paymentData.transactions=[];if(!Array.isArray(s.paymentData.notes))s.paymentData.notes=[];return s.paymentData;}
function paymentLines(s,p){
 const groups=new Map(),data=paymentData(s),allocations=data.transactions.filter(t=>!t.voidedAt).flatMap(t=>Array.isArray(t.allocations)?t.allocations:[]);
 ordersFor(s,p).forEach(o=>(o.items||[]).forEach((item,index)=>{
  const opts=item.options||[],optionKey=opts.map(x=>[String(x.groupId||""),String(x.id||x.name||"")].join(":")).sort().join(",");
  const unit=cents((Number(item.price)||0)+opts.reduce((n,x)=>n+(Number(x.price)||0),0)),key=[item.productId||item.name,item.name,item.cuisson||"",optionKey,unit].join("|");
  const g=groups.get(key)||{key,name:item.name||"Article",cuisson:item.cuisson||"",options:opts,unitCents:unit,quantity:0,paidQuantity:0,sources:[]};
  const qty=Math.max(0,Math.floor(Number(item.quantity)||0));g.quantity+=qty;g.sources.push({orderId:String(o.id),lineIndex:index,quantity:qty,unitCents:unit});groups.set(key,g);
 }));
 groups.forEach(g=>{g.sources.forEach(src=>{src.paidQuantity=allocations.filter(a=>String(a.orderId)===src.orderId&&Number(a.lineIndex)===src.lineIndex).reduce((n,a)=>n+(Number(a.quantity)||0),0);g.paidQuantity+=src.paidQuantity;});g.remainingQuantity=Math.max(0,g.quantity-g.paidQuantity);g.grossCents=g.quantity*g.unitCents;g.remainingCents=g.remainingQuantity*g.unitCents;});
 return [...groups.values()];
}
function totals(s,p){const data=paymentData(s),lines=paymentLines(s,p),subtotal=lines.reduce((n,x)=>n+x.grossCents,0),discount=Math.min(subtotal,Math.max(0,Number(data.discountCents)||0)),paid=data.transactions.filter(t=>!t.voidedAt).reduce((n,t)=>n+(Number(t.amountCents)||0),0),total=Math.max(0,subtotal-discount);return {lines,subtotalCents:subtotal,discountCents:discount,totalCents:total,paidCents:paid,dueCents:Math.max(0,total-paid)};}
function orderRows(s,p){const rows=[];(s.items||[]).forEach((x,i)=>rows.push({kind:"draft",index:i,line:x}));ordersFor(s,p).forEach(o=>(o.items||[]).forEach(x=>rows.push({kind:"sent",order:o,line:x})));return rows;}
function write(p){
 const map=p.employeePadSessionsByEmployee||{};
 p.employeePadSessions={...(p.employeePadSessions||{}),activeTables:Object.values(map).flatMap(x=>Array.isArray(x?.activeTables)?x.activeTables:[]),completedOrders:Object.values(map).flatMap(x=>Array.isArray(x?.completedOrders)?x.completedOrders:[]),updatedAt:new Date().toISOString()};
 localStorage.setItem(KEY,JSON.stringify(p));
 if(window.AtlasCloud?.isReady()){window.AtlasCloud.queueSave(p);window.AtlasCloud.flush().catch(e=>console.warn("Admin tables cloud save",e));}
 window.dispatchEvent(new CustomEvent("atlasadmin:tables-updated"));
}
function persist(s,mutate){
 const p=read(),map=p.employeePadSessionsByEmployee||{},owner=String(s.ownerInviteId||s.employeeSessionKey||"");
 if(!owner||!map[owner]||!Array.isArray(map[owner].activeTables)){alert("Le propriétaire de cette table n'est plus disponible. Actualise les tables.");return false;}
 const entry=map[owner],i=entry.activeTables.findIndex(x=>String(x.id)===String(s.id));
 if(i<0){alert("Cette table a été clôturée ou modifiée sur un autre appareil. Actualise.");return false;}
 entry.activeTables[i]={...s};entry.updatedAt=new Date().toISOString();map[owner]=entry;p.employeePadSessionsByEmployee=map;
 if(mutate)mutate(p);write(p);return true;
}
function render(){
 const root=$("adminTablesRoot");if(!root)return;
 const {p,all,session}=current();root.innerHTML="";
 const covers=all.reduce((n,s)=>n+Math.max(0,Number(s.guests)||0),0);
 const summary=document.createElement("section");summary.className="admin-tables-summary";
 summary.innerHTML='<div><strong>'+all.length+' '+(all.length>1?'tables ouvertes':'table ouverte')+'</strong><span>'+covers+' '+(covers>1?'couverts':'couvert')+'</span></div>';root.appendChild(summary);
 if(!all.length){const empty=document.createElement("div");empty.className="admin-tables-empty";empty.textContent="Aucune table ouverte pour le moment.";root.appendChild(empty);return;}
 const list=document.createElement("div");list.className="admin-tables-list";
 all.forEach(s=>{const b=document.createElement("button");b.type="button";b.className="admin-live-table-card";const t=totals(s,p),rows=orderRows(s,p),ready=ordersFor(s,p).some(o=>["bar","cuisine"].some(k=>o.stationStatus?.[k]==="done"&&!o.stationAcknowledgedAt?.[k]));b.innerHTML='<strong class="admin-table-tile-name">'+esc(s.tableName||"—")+'</strong><span class="admin-table-tile-covers">'+esc(s.guests||0)+' couverts</span><span class="admin-table-tile-owner">'+esc(s.employeeName||"Équipe")+'</span><span class="admin-table-tile-status">'+(ready?'COMMANDE PRÊTE':'OUVERTE')+'</span><span class="admin-table-tile-total">'+money(t.totalCents)+' · '+rows.length+' ligne(s)</span>';b.onclick=()=>{selectedId=s.id;render();};list.appendChild(b);});
 root.appendChild(list);
 if(session)openTableWindow(session,p);
}
function closeTableWindow(){document.querySelector(".admin-table-window-overlay")?.remove();selectedId="";catalogSelection=["",""];render();}
function openTableWindow(session,p){
 document.querySelector(".admin-table-window-overlay")?.remove();
 const overlay=document.createElement("div");overlay.className="admin-table-window-overlay";
 const modal=document.createElement("section");modal.className="admin-table-window";modal.setAttribute("role","dialog");modal.setAttribute("aria-modal","true");
 const top=document.createElement("header");top.className="admin-table-window-top";
 const title=document.createElement("div");title.innerHTML='<span class="eyebrow">SERVICE EN COURS · ATLAS</span><h2>Table '+esc(session.tableName||"—")+'</h2><p>'+esc(session.guests||0)+' couverts · '+esc(session.employeeName||"Équipe")+'</p>';
 const close=document.createElement("button");close.type="button";close.className="admin-table-window-close";close.textContent="✕";close.setAttribute("aria-label","Fermer");close.onclick=closeTableWindow;top.append(title,close);modal.appendChild(top);
 const body=document.createElement("div");body.className="admin-table-window-body";renderDetail(body,session,p);modal.appendChild(body);
 overlay.appendChild(modal);overlay.addEventListener("click",e=>{if(e.target===overlay)closeTableWindow();});
 document.body.appendChild(overlay);
 const onKey=e=>{if(e.key==="Escape"){closeTableWindow();document.removeEventListener("keydown",onKey);}};
 document.addEventListener("keydown",onKey);
}
function renderDetail(host,s,p){
 const t=totals(s,p);
 const bar=document.createElement("div");bar.className="admin-table-window-actions";
 const back=document.createElement("button");back.type="button";back.className="small-button";back.textContent="← Retour aux tables";back.onclick=closeTableWindow;
 const payOpen=document.createElement("button");payOpen.type="button";payOpen.className="primary";payOpen.textContent="Paiement · "+money(t.dueCents);payOpen.onclick=()=>openAdminPayment(s.id);
 const edit=document.createElement("button");edit.type="button";edit.className="small-button";edit.textContent="Modifier table";edit.onclick=()=>editTable(s.id);
 const close=document.createElement("button");close.type="button";close.className="danger-button";close.textContent="Clôturer";close.onclick=()=>closeTable(s.id);
 bar.append(back,payOpen,edit,close);host.appendChild(bar);
 const columns=document.createElement("div");columns.className="admin-table-window-columns";
 const left=document.createElement("div");left.className="admin-table-window-main";
 const sent=document.createElement("section");sent.className="admin-table-window-section";sent.innerHTML="<h3>Commandes envoyées</h3>";
 const sentRows=orderRows(s,p).filter(x=>x.kind==="sent");
 if(!sentRows.length)sent.appendChild(Object.assign(document.createElement("p"),{className:"muted",textContent:"Aucune commande envoyée."}));
 sentRows.forEach(row=>sent.appendChild(makeItemRow(s,row,p)));
 left.appendChild(sent);
 const cart=document.createElement("section");cart.className="admin-table-window-section";cart.innerHTML='<div class="admin-table-window-section-head"><h3>Commande en cours</h3><strong>'+((s.items||[]).length)+' article(s)</strong></div>';
 if(!(s.items||[]).length)cart.appendChild(Object.assign(document.createElement("p"),{className:"muted",textContent:"Aucun article sélectionné."}));
 (s.items||[]).forEach((line,index)=>cart.appendChild(makeDraftRow(s,line,index,p)));
 const draftTotal=(s.items||[]).reduce((n,x)=>n+((Number(x.price)||0)+(x.options||[]).reduce((a,o)=>a+(Number(o.price)||0),0))*(Number(x.quantity)||0),0);
 const cartTotal=document.createElement("div");cartTotal.className="admin-table-window-total";cartTotal.innerHTML='<span>Total panier</span><strong>'+money(cents(draftTotal))+'</strong>';cart.appendChild(cartTotal);
 const send=document.createElement("button");send.type="button";send.className="primary admin-table-send-button";send.textContent="Envoyer à la préparation";send.disabled=!(s.items||[]).length;send.onclick=()=>sendDraft(s.id);cart.appendChild(send);left.appendChild(cart);
 const right=document.createElement("div");right.className="admin-table-window-side";
 const summary=document.createElement("section");summary.className="admin-table-window-section";summary.innerHTML='<h3>Récapitulatif</h3><div class="admin-table-window-total"><span>Total</span><strong>'+money(t.totalCents)+'</strong></div><div class="admin-table-window-total"><span>Déjà encaissé</span><strong>'+money(t.paidCents)+'</strong></div><div class="admin-table-window-total"><span>Reste à payer</span><strong>'+money(t.dueCents)+'</strong></div>';right.appendChild(summary);
 const catalog=document.createElement("section");catalog.className="admin-table-window-section admin-table-catalog";catalog.append(makeCatalog(s,p));right.appendChild(catalog);
 columns.append(left,right);host.appendChild(columns);
}
function makeItemRow(s,row,p){
 const x=row.line,unit=(Number(x.price)||0)+(x.options||[]).reduce((n,o)=>n+(Number(o.price)||0),0),line=document.createElement("div");line.className="admin-table-window-item";
 const info=document.createElement("div");info.innerHTML='<strong>'+esc(x.quantity||0)+' × '+esc(x.name||"Article")+'</strong><small>'+esc(x.cuisson||"")+(x.options?.length?" · "+esc(x.options.map(o=>o.name).join(", ")):"")+'</small><small>'+money(cents(unit*(Number(x.quantity)||0)))+'</small>';
 line.appendChild(info);const status=document.createElement("small");status.className="admin-table-order-state";status.textContent="Envoyée";line.appendChild(status);return line;
}
function makeDraftRow(s,line,index,p){
 const row=document.createElement("div");row.className="admin-table-window-item";
 const info=document.createElement("div");info.innerHTML='<strong>'+esc(line.quantity||0)+' × '+esc(line.name||"Article")+'</strong><small>'+esc(line.cuisson||"")+(line.options?.length?" · "+esc(line.options.map(o=>o.name).join(", ")):"")+'</small><small>'+money(cents(((Number(line.price)||0)+(line.options||[]).reduce((n,o)=>n+(Number(o.price)||0,0)))*(Number(line.quantity)||0)))+'</small>';
 const controls=document.createElement("div");controls.className="admin-table-window-qty";
 const minus=document.createElement("button");minus.type="button";minus.textContent="−";minus.onclick=()=>adjustDraft(s.id,index,-1);
 const qty=document.createElement("strong");qty.textContent=String(line.quantity||0);
 const plus=document.createElement("button");plus.type="button";plus.textContent="+";plus.onclick=()=>adjustDraft(s.id,index,1);
 const remove=document.createElement("button");remove.type="button";remove.className="small-button";remove.textContent="Retirer";remove.onclick=()=>removeDraft(s.id,index);
 controls.append(minus,qty,plus,remove);row.append(info,controls);return row;
}
function makeCatalog(s,p){
 const wrap=document.createElement("div");wrap.className="admin-table-catalog-inner";
 const heading=document.createElement("h3");heading.textContent="Catalogue";wrap.appendChild(heading);
 const areas=p.stockAreas||[],categories=p.stockCategories||[],products=p.stockProducts||[];
 const [areaId,categoryId]=catalogSelection;
 if(!areaId){const grid=document.createElement("div");grid.className="admin-table-catalog-grid";areas.forEach(area=>{const b=document.createElement("button");b.type="button";b.className="admin-table-catalog-choice";b.textContent=area.name;b.onclick=()=>{catalogSelection=[area.id,""];render();};grid.appendChild(b);});if(!areas.length)grid.textContent="Aucun espace de catalogue.";wrap.appendChild(grid);}
 else if(!categoryId){const back=document.createElement("button");back.type="button";back.className="small-button";back.textContent="← Catalogue";back.onclick=()=>{catalogSelection=["",""];render();};wrap.appendChild(back);const grid=document.createElement("div");grid.className="admin-table-catalog-grid";categories.filter(x=>String(x.area)===String(areaId)).forEach(cat=>{const b=document.createElement("button");b.type="button";b.className="admin-table-catalog-choice";b.textContent=cat.name;b.onclick=()=>{catalogSelection=[areaId,cat.id];render();};grid.appendChild(b);});wrap.appendChild(grid);}
 else{const back=document.createElement("button");back.type="button";back.className="small-button";back.textContent="← Sous-catégories";back.onclick=()=>{catalogSelection=[areaId,""];render();};wrap.appendChild(back);const grid=document.createElement("div");grid.className="admin-table-catalog-products";products.filter(x=>String(x.categoryId)===String(categoryId)).forEach(product=>{const b=document.createElement("button");b.type="button";b.className="admin-table-catalog-product";b.disabled=Number(product.quantity)<=0;b.innerHTML='<strong>'+esc(product.name)+'</strong><small>'+money(cents(product.price))+' · Stock '+esc(product.quantity)+'</small>';b.onclick=()=>addProduct(s.id,product.id,1);grid.appendChild(b);});wrap.appendChild(grid);}
 return wrap;
}
function addProduct(id,productId,quantity){const {p,session}=current();if(!session||String(session.id)!==String(id))return;const product=(p.stockProducts||[]).find(x=>String(x.id)===String(productId)),n=Math.floor(Number(quantity));if(!product||!Number.isInteger(n)||n<1){alert("Choisis un produit et une quantité valide.");return;}if((Number(product.quantity)||0)<n){alert("Stock insuffisant pour "+product.name+".");return;}product.quantity=Number(((Number(product.quantity)||0)-n).toFixed(3));product.updatedAt=new Date().toISOString();const updatedStockProducts=p.stockProducts;session.items=Array.isArray(session.items)?session.items:[];const existing=session.items.find(x=>String(x.productId)===String(product.id)&&!x.cuisson&&!(x.options||[]).length);if(existing){existing.quantity=(Number(existing.quantity)||0)+n;existing.stockDeducted=true;}else session.items.push({productId:String(product.id),name:product.name,price:Number(product.price)||0,quantity:n,unit:product.unit||"unité",cuisson:"",options:[],stockDeducted:true,optionStockDeductedQuantity:0});if(persist(session,p=>{p.stockProducts=updatedStockProducts;}))render();}
function removeDraft(id,index){const {p,session}=current();if(!session||!session.items?.[index])return;const line=session.items[index];if(line.stockDeducted===true){const product=(p.stockProducts||[]).find(x=>String(x.id)===String(line.productId));if(product)product.quantity=Number(((Number(product.quantity)||0)+(Number(line.quantity)||0)).toFixed(3));}(line.options||[]).forEach(o=>{if(!o.stockProductId)return;const product=(p.stockProducts||[]).find(x=>String(x.id)===String(o.stockProductId));if(product)product.quantity=Number(((Number(product.quantity)||0)+(Number(o.stockQuantity)||0)*(Number(line.optionStockDeductedQuantity)||0)).toFixed(3));});session.items.splice(index,1);const updatedStockProducts=p.stockProducts;if(persist(session,p=>{p.stockProducts=updatedStockProducts;}))render();}
function recordPayment(id,method,raw){if(busy)return;const {p,session}=current();if(!session)return;const data=paymentData(session),t=totals(session,p);let tender=raw.trim()?Math.round(Number(raw.replace(/\s/g,"").replace(",","."))*100):t.dueCents;if(!Number.isFinite(tender)||tender<=0||t.dueCents<=0){alert("Montant invalide ou aucun solde à encaisser.");return;}let amount=tender,change=0,tip=0;if(method==="cash"){amount=Math.min(tender,t.dueCents);change=Math.max(0,tender-t.dueCents);}else if(method==="card"){amount=Math.min(tender,t.dueCents);tip=Math.max(0,tender-t.dueCents);}else if(method==="ancv"||method==="meal_ticket")amount=Math.min(tender,t.dueCents);if(amount<=0||amount>t.dueCents){alert("Le paiement dépasse le reste à payer.");return;}
 const allocations=[],creditUses=[];if(amount===t.dueCents){let credit=data.transactions.filter(x=>!x.voidedAt).reduce((n,x)=>n+Math.max(0,Number(x.creditRemainingCents??x.amountCents)||0),0);for(const tx of data.transactions.filter(x=>!x.voidedAt&&Number(x.creditRemainingCents??x.amountCents)>0)){if(!credit)break;const use=Math.min(credit,t.dueCents);tx.creditRemainingCents=Math.max(0,Number(tx.creditRemainingCents??tx.amountCents)-use);creditUses.push({transactionId:tx.id,amountCents:use});credit-=use;}t.lines.forEach(line=>{let qty=line.remainingQuantity;line.sources.forEach(src=>{const available=Math.max(0,src.quantity-src.paidQuantity),take=Math.min(qty,available);if(take>0){allocations.push({orderId:src.orderId,lineIndex:src.lineIndex,quantity:take,unitCents:src.unitCents});qty-=take;}});});}
 const now=new Date().toISOString(),labels={card:"Carte bancaire",cash:"Espèces",check:"Chèque",ancv:"ANCV",meal_ticket:"Chèque restaurant",meal_card:"Carte restaurant",other:"Autre"};data.transactions.push({id:"pay-"+Date.now().toString(36)+Math.random().toString(36).slice(2,7),method,methodLabel:labels[method]||method,amountCents:amount,tenderedCents:tender,changeCents:change,tipCents:tip,allocations,creditUses,createdAt:now,employeeName:"Administration",creditRemainingCents:allocations.length?0:amount});session.paymentUpdatedAt=now;busy=true;const ok=persist(session);busy=false;if(!ok)return;if(change)alert("Monnaie à rendre : "+money(change));if(tip)alert("Pourboire CB enregistré : "+money(tip));render();}
function applyDiscount(id,type="remise"){const {p,session}=current();if(!session)return;const data=paymentData(session),t=totals(session,p);if(data.transactions.some(x=>!x.voidedAt)){alert("Les remises et offres doivent être appliquées avant le premier encaissement.");return;}const raw=prompt(type==="offert"?"Montant offert en euros :":"Montant de la remise en euros :","0,00");if(raw===null)return;const amount=Math.round(Number(raw.replace(",","."))*100);if(!Number.isInteger(amount)||amount<=0||amount>t.subtotalCents-data.discountCents){alert("Montant invalide.");return;}data.discountCents=(Number(data.discountCents)||0)+amount;data.notes.push({type,amountCents:amount,createdAt:new Date().toISOString(),by:"Administration"});if(persist(session))render();}
function addPaymentNote(id){const {session}=current();if(!session)return;const note=prompt("Note interne sur l’encaissement :");if(!note?.trim())return;paymentData(session).notes.push({type:"note",text:note.trim(),createdAt:new Date().toISOString(),by:"Administration"});if(persist(session))render();}
function voidPayment(id,txId){const {p,session}=current();if(!session)return;const data=paymentData(session),tx=data.transactions.find(x=>x.id===txId);if(!tx||tx.voidedAt)return;if(data.transactions.some(x=>!x.voidedAt&&(x.creditUses||[]).some(u=>u.transactionId===txId))){alert("Ce paiement a déjà servi à couvrir des articles. Annule d'abord le paiement qui l'utilise.");return;}if(!confirm("Annuler ce paiement de "+money(tx.amountCents)+" ? L'opération restera dans l'historique."))return;(tx.creditUses||[]).forEach(u=>{const credit=data.transactions.find(x=>x.id===u.transactionId);if(credit)credit.creditRemainingCents=(Number(credit.creditRemainingCents)||0)+Number(u.amountCents||0);});tx.voidedAt=new Date().toISOString();tx.voidedBy="Administration";if(persist(session))render();}
function closeTable(id){const {p,session}=current();if(!session||String(session.id)!==String(id))return;const t=totals(session,p);if(t.dueCents>0){alert("Impossible de clôturer : il reste "+money(t.dueCents)+" à encaisser.");return;}if(!confirm("Clôturer la table "+session.tableName+" ?"))return;const map=p.employeePadSessionsByEmployee||{},owner=String(session.ownerInviteId||"");const entry=map[owner];if(!entry)return;entry.activeTables=(entry.activeTables||[]).filter(x=>String(x.id)!==String(session.id));entry.completedOrders=Array.isArray(entry.completedOrders)?entry.completedOrders:[];entry.completedOrders.unshift({...session,closedAt:new Date().toISOString(),revenue:t.totalCents/100});entry.updatedAt=new Date().toISOString();if(session.floorTableId&&p.floorPlanTableStates)p.floorPlanTableStates[session.floorTableId]=false;p.employeePadSessionsByEmployee=map;write(p);selectedId="";render();}
function openAdminTable(){const raw=prompt("Numéro ou nom de la table à ouvrir :");if(raw===null||!raw.trim())return;const tableName=raw.trim();const {p,all}=current();if(all.some(s=>String(s.tableName||"").toLocaleLowerCase("fr-FR")===tableName.toLocaleLowerCase("fr-FR"))){alert("Cette table est déjà ouverte.");return;}const guestsRaw=prompt("Nombre de couverts :", "2");if(guestsRaw===null)return;const guests=Math.floor(Number(guestsRaw));if(!Number.isInteger(guests)||guests<1){alert("Nombre de couverts invalide.");return;}const owner="atlas-admin";p.employeePadSessionsByEmployee=p.employeePadSessionsByEmployee||{};const entry=p.employeePadSessionsByEmployee[owner]||{employee:{firstName:"Administration",lastName:""},activeTables:[],completedOrders:[]};entry.employee=entry.employee||{firstName:"Administration",lastName:""};entry.activeTables=Array.isArray(entry.activeTables)?entry.activeTables:[];entry.activeTables.unshift({id:"session-admin-"+Date.now().toString(36)+Math.random().toString(36).slice(2,7),tableName,guests,openedAt:new Date().toISOString(),items:[],employeeName:"Administration",ownerInviteId:owner});p.employeePadSessionsByEmployee[owner]=entry;write(p);selectedId=entry.activeTables[0].id;render();}
function init(){const root=$("adminTablesRoot");if(!root)return;render();$("adminOpenTableButton")?.addEventListener("click",openAdminTable);$("adminRefreshTablesButton")?.addEventListener("click",render);window.addEventListener("storage",e=>{if(e.key===KEY&&$("tablesSection")?.classList.contains("active"))render();});window.addEventListener("atlascloud:saved",()=>{if($("tablesSection")?.classList.contains("active"))render();});window.addEventListener("atlascloud:state",()=>{if($("tablesSection")?.classList.contains("active"))render();});window.addEventListener("atlasadmin:tables-updated",()=>{if($("tablesSection")?.classList.contains("active"))render();});window.AtlasAdminTables={render,open:id=>{selectedId=String(id);render();}};}
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",init);else init();
})()
function adjustDraft(id,index,delta){const {p,session}=current();const line=session?.items?.[index];if(!session||!line||![-1,1].includes(delta))return;const product=(p.stockProducts||[]).find(x=>String(x.id)===String(line.productId));if(!product)return;if(delta>0){if(Number(product.quantity||0)<1){alert("Stock insuffisant.");return;}product.quantity=Number(((Number(product.quantity)||0)-1).toFixed(3));line.quantity=Number(line.quantity||0)+1;}else{product.quantity=Number(((Number(product.quantity)||0)+1).toFixed(3));if(Number(line.quantity)<=1)session.items.splice(index,1);else line.quantity=Number(line.quantity)-1;}if(persist(session,payload=>payload.stockProducts=p.stockProducts))render();}
function openAdminPayment(id){const {p,session}=current();if(!session||String(session.id)!==String(id))return;const t=totals(session,p);const overlay=document.createElement("div");overlay.className="admin-table-window-overlay admin-payment-window-overlay";const modal=document.createElement("section");modal.className="admin-table-payment-window";modal.innerHTML='<header><div><span class="eyebrow">ATLAS · ENCAISSEMENT</span><h2>Paiement — Table '+esc(session.tableName)+'</h2><p>Reste à payer : <strong>'+money(t.dueCents)+'</strong></p></div></header>';const form=document.createElement("div");form.className="admin-table-payment-form";const amount=document.createElement("input");amount.inputMode="decimal";amount.placeholder="Montant (vide = solde complet)";const method=document.createElement("select");method.innerHTML='<option value="card">Carte bleue</option><option value="cash">Espèces</option><option value="check">Chèque</option><option value="ancv">ANCV</option><option value="meal_ticket">Chèque restaurant</option><option value="meal_card">Carte restaurant</option><option value="other">Autre</option>';const buttons=document.createElement("div");buttons.className="admin-table-payment-buttons";const cancel=document.createElement("button");cancel.type="button";cancel.className="small-button";cancel.textContent="Retour à la table";cancel.onclick=()=>overlay.remove();const pay=document.createElement("button");pay.type="button";pay.className="primary";pay.textContent="Valider le paiement";pay.disabled=t.dueCents<=0;pay.onclick=()=>{recordPayment(session.id,method.value,amount.value);overlay.remove();};buttons.append(cancel,pay);form.append(amount,method,buttons);modal.appendChild(form);const history=document.createElement("div");history.className="admin-table-payment-history";history.innerHTML="<h3>Historique des paiements</h3>";paymentData(session).transactions.slice().reverse().forEach(tx=>{const row=document.createElement("p");row.textContent=(tx.methodLabel||tx.method)+" · "+money(tx.amountCents)+(tx.voidedAt?" · annulé":"");history.appendChild(row);});modal.appendChild(history);overlay.appendChild(modal);overlay.addEventListener("click",e=>{if(e.target===overlay)overlay.remove();});document.body.appendChild(overlay);}
;