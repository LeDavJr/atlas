const EMPLOYEE_DEMO_KEY = "atlasEmployeeDemoV1";
let employeeState = null;
let employeeView = "home";
let selectedRoomId = null;
let selectedCategoryId = null;
let selectedStockArea = null;
let activeSessionId = null;
let employeeWasHidden = false;

function byId(id){return document.getElementById(id);}
function makeNode(tag,cls,text){
  const item=document.createElement(tag);
  if(cls)item.className=cls;
  if(text!==undefined&&text!==null)item.textContent=String(text);
  return item;
}
function makeButton(text,fn,cls){
  const b=makeNode("button",cls||"button",text);
  b.type="button";
  b.addEventListener("click",fn);
  return b;
}
function escapeHtml(value){
  return String(value??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#039;"}[c]));
}
function clone(value){return JSON.parse(JSON.stringify(value));}
function saveEmployeeState(){
  if(!employeeState)return;
  try{localStorage.setItem(EMPLOYEE_DEMO_KEY,JSON.stringify(employeeState));}
  catch(error){showToast("Impossible de sauvegarder cette simulation sur l'appareil.");}
}
function parseInvite(){
  try{
    const token=new URLSearchParams(location.hash.slice(1)).get("invite");
    if(!token)return null;
    let base64=token.replace(/-/g,"+").replace(/_/g,"/");
    while(base64.length%4)base64+="=";
    const binary=atob(base64);
    const bytes=Uint8Array.from(binary,c=>c.charCodeAt(0));
    const payload=JSON.parse(new TextDecoder().decode(bytes));
    if(payload.type!=="atlas-employee-demo"||payload.version!==1||!payload.employee||!payload.snapshot)return null;
    return payload;
  }catch(error){return null;}
}
function importInvitation(payload){
  try{
    const previous=JSON.parse(localStorage.getItem(EMPLOYEE_DEMO_KEY)||"null");
    if(previous&&previous.inviteId===payload.inviteId){
      employeeState=previous;
      return;
    }
  }catch(error){}
  const snap=payload.snapshot||{};
  employeeState={
    inviteId:payload.inviteId||"",
    employee:payload.employee,
    restaurantName:payload.restaurantName||"Le restaurant",
    createdAt:payload.createdAt||new Date().toISOString(),
    stockCategories:Array.isArray(snap.stockCategories)?clone(snap.stockCategories):[],
    stockProducts:Array.isArray(snap.stockProducts)?clone(snap.stockProducts):[],
    floorPlans:snap.floorPlans&&typeof snap.floorPlans==="object"?clone(snap.floorPlans):{},
    floorPlanRooms:Array.isArray(snap.floorPlanRooms)?clone(snap.floorPlanRooms):[],
    floorPlanConfigured:Boolean(snap.floorPlanConfigured),
    reservations:Array.isArray(snap.reservations)?clone(snap.reservations):[],
    requests:Array.isArray(snap.requests)?clone(snap.requests):[],
    restaurantPhone:snap.restaurantPhone||"",
    activeTables:[],
    completedOrders:[],
    pinHash:"",
    isLocked:false
  };
  saveEmployeeState();
  try{history.replaceState(null,"",location.pathname+location.search);}catch(error){}
}
async function hashPin(pin){
  const data=new TextEncoder().encode(pin);
  if(window.crypto&&crypto.subtle){
    const digest=await crypto.subtle.digest("SHA-256",data);
    return Array.from(new Uint8Array(digest)).map(x=>x.toString(16).padStart(2,"0")).join("");
  }
  let hash=2166136261;
  for(let i=0;i<pin.length;i++){hash^=pin.charCodeAt(i);hash=Math.imul(hash,16777619);}
  return "demo-"+(hash>>>0).toString(16);
}
function showAuthScreen(which){
  byId("invalidInvite").hidden=which!=="invalid";
  byId("setupScreen").hidden=which!=="setup";
  byId("lockScreen").hidden=which!=="lock";
  byId("employeeApp").hidden=which!=="app";
}
function initializeEmployee(){
  const payload=parseInvite();
  if(payload)importInvitation(payload);
  if(!employeeState){
    try{employeeState=JSON.parse(localStorage.getItem(EMPLOYEE_DEMO_KEY)||"null");}catch(error){employeeState=null;}
  }
  if(!employeeState){showAuthScreen("invalid");return;}
  if(employeeState.pinHash){
    byId("lockWelcome").textContent="Bonjour "+employeeState.employee.firstName+" !";
    byId("unlockPin").value="";
    showAuthScreen("lock");
  }else{
    byId("setupWelcome").textContent="Bienvenue "+employeeState.employee.firstName+" !";
    byId("setupRestaurant").textContent="Bienvenue dans l'équipe de "+employeeState.restaurantName+".";
    showAuthScreen("setup");
  }
  byId("pinSetupForm").addEventListener("submit",createEmployeePin);
  byId("pinUnlockForm").addEventListener("submit",unlockEmployee);
  byId("lockButton").addEventListener("click",lockEmployee);
  document.querySelectorAll(".employee-nav button").forEach(button=>{
    button.addEventListener("click",()=>showEmployeeView(button.dataset.view));
  });
}
async function createEmployeePin(event){
  event.preventDefault();
  const pin=byId("newPin").value;
  const confirmPin=byId("confirmPin").value;
  const error=byId("pinSetupError");
  if(!/^\d{4}$/.test(pin)){error.textContent="Le code doit contenir exactement 4 chiffres.";return;}
  if(pin!==confirmPin){error.textContent="Les deux codes ne correspondent pas.";return;}
  employeeState.pinHash=await hashPin(pin);
  employeeState.isLocked=false;
  saveEmployeeState();
  showEmployeeApp();
}
async function unlockEmployee(event){
  event.preventDefault();
  const pin=byId("unlockPin").value;
  const error=byId("pinUnlockError");
  if(!/^\d{4}$/.test(pin)){error.textContent="Saisis ton code à 4 chiffres.";return;}
  const candidate=await hashPin(pin);
  if(candidate!==employeeState.pinHash){error.textContent="Code incorrect. Réessaie.";byId("unlockPin").value="";return;}
  employeeState.isLocked=false;
  saveEmployeeState();
  showEmployeeApp();
}
function lockEmployee(){
  if(!employeeState||!employeeState.pinHash)return;
  employeeState.isLocked=true;
  saveEmployeeState();
  byId("unlockPin").value="";
  byId("pinUnlockError").textContent="";
  byId("lockWelcome").textContent="Bonjour "+employeeState.employee.firstName+" !";
  showAuthScreen("lock");
}
function showEmployeeApp(){
  showAuthScreen("app");
  byId("headerEmployeeName").textContent=employeeState.employee.firstName+" "+employeeState.employee.lastName;
  byId("headerEmployeeRole").textContent=employeeState.employee.role;
  showEmployeeView("home");
}
function showToast(message){
  const old=document.querySelector(".toast");
  if(old)old.remove();
  const toast=makeNode("div","toast",message);
  document.body.appendChild(toast);
  setTimeout(()=>toast.remove(),2600);
}
function showEmployeeView(view){
  employeeView=view;
  document.querySelectorAll(".employee-nav button").forEach(button=>{
    button.classList.toggle("active",button.dataset.view===view);
  });
  const pending=employeeState.requests.filter(r=>r.status==="pending"||r.status==="later").length;
  const badge=byId("requestBadge");
  badge.hidden=!pending;
  badge.textContent=String(pending);
  renderEmployeeView();
}
function renderEmployeeView(){
  const host=byId("employeeContent");
  host.innerHTML="";
  if(employeeView==="home")renderHome(host);
  else if(employeeView==="reservations")renderReservations(host);
  else if(employeeView==="requests")renderRequests(host);
  else if(employeeView==="plan")renderPlan(host);
  else if(employeeView==="service")renderService(host);
}
function formatEmployeeDate(value){
  const date=new Date(value);
  if(Number.isNaN(date.getTime()))return value||"Date non précisée";
  return new Intl.DateTimeFormat("fr-FR",{weekday:"short",day:"2-digit",month:"2-digit",year:"numeric",hour:"2-digit",minute:"2-digit"}).format(date);
}
function pageHeading(kicker,title,subtitle){
  const wrap=makeNode("div","page-heading");
  const inner=makeNode("div");
  inner.append(makeNode("p","kicker",kicker),makeNode("h1","",title),makeNode("p","",subtitle));
  wrap.appendChild(inner);
  return wrap;
}
function getConfiguredEmployeeTables(){
  const rooms=employeeState.floorPlanRooms||[];
  const result=[];
  rooms.forEach(room=>{
    (employeeState.floorPlans[room.id]||[]).forEach(item=>{
      if(item.type!=="table")return;
      result.push({
        id:item.id||room.id+"-"+item.name,
        name:String(item.name||"Table"),
        seats:Math.max(1,Number(item.seats)||2),
        roomId:room.id,
        roomName:room.name||"Salle"
      });
    });
  });
  const collator=new Intl.Collator("fr",{numeric:true,sensitivity:"base"});
  result.sort((a,b)=>collator.compare(a.name,b.name)||collator.compare(a.roomName,b.roomName));
  return result;
}
function renderHome(host){
  const tables=getConfiguredEmployeeTables();
  host.append(pageHeading("ATLAS COLLABORATEUR","Tables","Sélectionne une table pour commencer ou reprendre le service."));
  if(!employeeState.floorPlanConfigured||!tables.length){
    const empty=makeNode("div","empty-state","Aucune table n'a été trouvée dans le plan transmis avec cette invitation.");
    host.appendChild(empty);
    host.appendChild(makeButton("Ouvrir une table manuellement",()=>{activeSessionId=null;showEmployeeView("service");},"button button-primary"));
    return;
  }
  const grid=makeNode("div","employee-table-grid");
  tables.forEach(table=>{
    const active=employeeState.activeTables.find(session=>session.tableName===table.name&&(!session.roomId||session.roomId===table.roomId));
    const button=makeButton("",()=>openConfiguredEmployeeTable(table),"employee-table-button"+(active?" is-open":""));
    button.setAttribute("aria-label","Table "+table.name+", "+table.seats+" couverts"+(active?", déjà ouverte":""));
    const top=makeNode("div","employee-table-top");
    top.append(makeNode("strong","employee-table-number",table.name),makeNode("span","employee-table-status",active?"Ouverte":"Disponible"));
    button.append(top,makeNode("small","employee-table-room",table.roomName),makeNode("span","employee-table-seats",(active?active.guests:table.seats)+" couverts"));
    grid.appendChild(button);
  });
  host.appendChild(grid);
  const manual=makeNode("div","employee-table-footer");
  manual.append(makeNode("p","","Une table temporaire peut aussi être ouverte depuis le service."),makeButton("Ouvrir une table manuellement",()=>{activeSessionId=null;showEmployeeView("service");},"small-button"));
  host.appendChild(manual);
}
function openConfiguredEmployeeTable(table){
  let session=employeeState.activeTables.find(item=>item.tableName===table.name&&(!item.roomId||item.roomId===table.roomId));
  if(!session){
    session={
      id:"session-"+Date.now().toString(36)+Math.random().toString(36).slice(2,6),
      tableName:table.name,guests:table.seats,roomId:table.roomId,roomName:table.roomName,
      floorTableId:table.id,openedAt:new Date().toISOString(),items:[]
    };
    employeeState.activeTables.unshift(session);
    saveEmployeeState();
  }
  activeSessionId=session.id;
  selectedStockArea=null;
  selectedCategoryId=null;
  showEmployeeView("service");
}
function inputField(label,name,value,type,placeholder){
  const wrap=makeNode("label","field");
  wrap.appendChild(makeNode("span","",label));
  const input=makeNode("input");
  input.name=name;input.type=type||"text";input.value=value??"";input.placeholder=placeholder||"";
  if(name==="guests"){input.min="1";input.step="1";}
  if(type==="datetime-local")input.required=true;
  wrap.appendChild(input);
  return wrap;
}
function renderReservations(host){
  host.append(pageHeading("CLIENTS","Réservations","Consulte, ajoute, modifie ou supprime les réservations de la copie de démonstration."));
  const formCard=makeNode("section","card");
  formCard.append(makeNode("h2","","Nouvelle réservation"));
  const form=makeNode("form","form-grid");
  form.id="employeeReservationForm";
  form.append(
    inputField("Nom du client","name","","text","Nom du client"),
    inputField("Téléphone","phone","","tel","Téléphone"),
    inputField("E-mail","email","","email","Adresse e-mail"),
    inputField("Nombre de personnes","guests","2","number","Couverts"),
    inputField("Date et heure","date",nextDateTime(),"datetime-local",""),
    inputField("Table (facultatif)","table","","text","Ex. 1.1 ou Banquette A")
  );
  const notes=inputField("Informations complémentaires","notes","","text","Notes pour l'équipe");
  notes.classList.add("field-wide");
  form.appendChild(notes);
  const submit=makeNode("button","button button-primary","Enregistrer la réservation");
  submit.type="submit";submit.style.gridColumn="1/-1";
  form.appendChild(submit);
  form.addEventListener("submit",saveReservationFromForm);
  formCard.appendChild(form);
  host.appendChild(formCard);
  host.appendChild(makeNode("h2","","Réservations enregistrées"));
  if(!employeeState.reservations.length){host.appendChild(makeNode("div","empty-state","Aucune réservation dans cette invitation."));return;}
  employeeState.reservations.slice().sort((a,b)=>new Date(a.date)-new Date(b.date)).forEach(reservation=>{
    const card=makeNode("article","card list-card");
    const main=makeNode("div","list-main");
    main.append(makeNode("strong","",reservation.name+" · "+(reservation.guests||0)+" personne(s)"),makeNode("p","",formatEmployeeDate(reservation.date)+" · "+(reservation.table?"Table "+reservation.table:"Table à attribuer")),makeNode("p","",reservation.phone||"Téléphone non renseigné"));
    const status=makeNode("span","status-pill "+(reservation.status==="confirmed"?"accepted":"pending"),reservation.status==="confirmed"?"Confirmée":reservation.status==="cancelled"?"Annulée":"À attribuer");
    main.appendChild(status);
    const actions=makeNode("div","list-actions");
    actions.append(
      makeButton("Modifier",()=>editReservation(reservation.id),"small-button"),
      makeButton("Supprimer",()=>deleteReservation(reservation.id),"small-button danger")
    );
    card.append(main,actions);
    host.appendChild(card);
  });
}
function nextDateTime(){
  const date=new Date(Date.now()+60*60*1000);
  date.setMinutes(Math.ceil(date.getMinutes()/15)*15,0,0);
  const pad=n=>String(n).padStart(2,"0");
  return date.getFullYear()+"-"+pad(date.getMonth()+1)+"-"+pad(date.getDate())+"T"+pad(date.getHours())+":"+pad(date.getMinutes());
}
function saveReservationFromForm(event){
  event.preventDefault();
  const form=event.currentTarget;
  const get=name=>form.querySelector('[name="'+name+'"]').value.trim();
  const name=get("name"),guests=Number(get("guests")),date=get("date");
  if(!name||!Number.isInteger(guests)||guests<1||!date){showToast("Vérifie le nom, les couverts et la date.");return;}
  employeeState.reservations.unshift({
    id:"emp-res-"+Date.now().toString(36)+Math.random().toString(36).slice(2,7),
    name,phone:get("phone"),email:get("email"),guests,date,table:get("table"),notes:get("notes"),
    status:"confirmed",source:"employee-demo"
  });
  saveEmployeeState();showEmployeeView("reservations");showToast("Réservation ajoutée à la simulation.");
}
function editReservation(id){
  const item=employeeState.reservations.find(r=>r.id===id);if(!item)return;
  const name=prompt("Nom du client :",item.name);if(name===null)return;
  const phone=prompt("Téléphone :",item.phone||"");if(phone===null)return;
  const email=prompt("E-mail :",item.email||"");if(email===null)return;
  const guestsAnswer=prompt("Nombre de personnes :",String(item.guests));if(guestsAnswer===null)return;
  const guests=Number(guestsAnswer);if(!name.trim()||!Number.isInteger(guests)||guests<1){showToast("Informations invalides.");return;}
  const date=prompt("Date et heure (format ISO ou AAAA-MM-JJTHH:MM) :",item.date);if(date===null)return;
  const table=prompt("Numéro de table (laisser vide pour aucune) :",item.table||"");if(table===null)return;
  const notes=prompt("Informations complémentaires :",item.notes||"");if(notes===null)return;
  item.name=name.trim();item.phone=phone.trim();item.email=email.trim();item.guests=guests;item.date=date;item.table=table.trim();item.notes=notes.trim();
  saveEmployeeState();showEmployeeView("reservations");
}
function deleteReservation(id){
  const item=employeeState.reservations.find(r=>r.id===id);if(!item)return;
  if(!confirm("Supprimer la réservation de "+item.name+" dans cette simulation ?"))return;
  employeeState.reservations=employeeState.reservations.filter(r=>r.id!==id);
  saveEmployeeState();showEmployeeView("reservations");
}
function renderRequests(host){
  const pending=employeeState.requests.filter(r=>r.status==="pending"||r.status==="later").length;
  host.append(pageHeading("RÉSERVATIONS ENTRANTES","Demandes clients",pending+" demande(s) à traiter dans les données reçues avec l'invitation."));
  if(!employeeState.requests.length){host.appendChild(makeNode("div","empty-state","Aucune demande client n'était présente lors de la création de cette invitation."));return;}
  employeeState.requests.forEach(request=>{
    const card=makeNode("article","card list-card");
    const main=makeNode("div","list-main");
    main.append(
      makeNode("strong","",request.name+" · "+request.guests+" personne(s)"),
      makeNode("p","",formatEmployeeDate(request.date)),
      makeNode("p","",(request.phone||"Téléphone non renseigné")+" · "+(request.email||"E-mail non renseigné")),
      makeNode("p","",request.notes||"Aucun message")
    );
    main.appendChild(makeNode("span","status-pill "+(request.status==="pending"||request.status==="later"?"pending":"accepted"),request.status==="pending"?"En attente":request.status==="later"?"À traiter":request.status==="rejected"?"Refusée":"Acceptée"));
    const actions=makeNode("div","list-actions");
    if(request.status==="pending"||request.status==="later"){
      actions.append(
        makeButton("Accepter",()=>acceptEmployeeRequest(request.id),"small-button"),
        makeButton("Plus tard",()=>updateEmployeeRequest(request.id,"later"),"small-button"),
        makeButton("Refuser",()=>updateEmployeeRequest(request.id,"rejected"),"small-button danger")
      );
    }
    card.append(main,actions);host.appendChild(card);
  });
}
function updateEmployeeRequest(id,status){
  const request=employeeState.requests.find(r=>r.id===id);if(!request)return;
  request.status=status;saveEmployeeState();showEmployeeView("requests");
}
function acceptEmployeeRequest(id){
  const request=employeeState.requests.find(r=>r.id===id);if(!request)return;
  request.status="accepted";
  employeeState.reservations.unshift({
    id:"emp-from-request-"+Date.now().toString(36),
    name:request.name,phone:request.phone||"",email:request.email||"",
    guests:request.guests,date:request.date,table:"",notes:request.notes||"",
    status:"unassigned",source:"employee-request"
  });
  saveEmployeeState();showEmployeeView("requests");showToast("Demande acceptée et ajoutée aux réservations.");
}
function renderPlan(host){
  host.append(pageHeading("CONSULTATION","Plan de salle","Visualisation uniquement : le plan ne peut pas être modifié depuis l'espace employé."));
  const rooms=employeeState.floorPlanRooms||[];
  if(!employeeState.floorPlanConfigured){host.appendChild(makeNode("div","empty-state","Aucun plan personnalisé n'était enregistré lors de la création de cette invitation."));return;}
  if(!rooms.length){host.appendChild(makeNode("div","empty-state","Aucune salle configurée."));return;}
  const tabs=makeNode("div","room-tabs");
  if(!selectedRoomId||!rooms.some(r=>r.id===selectedRoomId))selectedRoomId=rooms[0].id;
  rooms.forEach(room=>{
    const tab=makeButton(room.name,()=>{selectedRoomId=room.id;showEmployeeView("plan");},"room-tab"+(room.id===selectedRoomId?" active":""));
    tabs.appendChild(tab);
  });
  host.appendChild(tabs);
  const room=rooms.find(r=>r.id===selectedRoomId);
  const items=employeeState.floorPlans[selectedRoomId]||[];
  const svg=makeNode("div","plan-frame");
  let markup='<svg viewBox="0 0 1000 640" role="img" aria-label="Plan de la salle '+escapeHtml(room.name)+'"><defs><pattern id="grid" width="25" height="25" patternUnits="userSpaceOnUse"><path d="M25 0 L0 0 0 25" class="floor-grid" fill="none"/></pattern></defs><rect width="1000" height="640" fill="#f7f8fb"/><rect width="1000" height="640" fill="url(#grid)"/>';
  items.forEach(item=>{
    const x=Number(item.x)||0,y=Number(item.y)||0,w=Math.max(12,Number(item.w)||60),h=Math.max(12,Number(item.h)||60);
    if(item.type==="table"){
      if(item.shape==="circle")markup+='<ellipse cx="'+(x+w/2)+'" cy="'+(y+h/2)+'" rx="'+(w/2)+'" ry="'+(h/2)+'" class="floor-table-shape"/>';
      else markup+='<rect x="'+x+'" y="'+y+'" width="'+w+'" height="'+h+'" rx="'+(item.shape==="square"?7:12)+'" class="floor-table-shape"/>';
      markup+='<text x="'+(x+w/2)+'" y="'+(y+h/2-4)+'" class="floor-table-name">'+escapeHtml(item.name)+'</text><text x="'+(x+w/2)+'" y="'+(y+h/2+14)+'" class="floor-table-seats">'+Number(item.seats||0)+' places</text>';
    }else if(item.type==="path"){
      markup+='<path d="'+escapeHtml(item.d||"")+'" transform="translate('+(Number(item.offsetX)||0)+' '+(Number(item.offsetY)||0)+')" class="floor-pen-path"/>';
    }else if(item.type==="circle"){
      markup+='<ellipse cx="'+(x+w/2)+'" cy="'+(y+h/2)+'" rx="'+(w/2)+'" ry="'+(h/2)+'" class="floor-room-shape"/>';
    }else{
      markup+='<rect x="'+x+'" y="'+y+'" width="'+w+'" height="'+h+'" rx="4" class="floor-room-shape"/>';
    }
  });
  markup+="</svg>";
  svg.innerHTML=markup;
  host.appendChild(svg);
  host.appendChild(makeNode("p","product-help","Les tables affichées sont celles du plan initial. Pendant le service, tu peux aussi ouvrir une table temporaire qui n'apparaît pas sur le plan."));
}
function renderService(host){
  host.append(pageHeading("SERVICE","Tables et commandes","Ouvre une table depuis l'accueil ou crée une table temporaire."));
  const active=employeeState.activeTables||[];
  const selected=active.find(item=>item.id===activeSessionId);
  if(selected){renderActiveService(host,selected);return;}
  const list=makeNode("section","card");
  list.append(makeNode("h2","","Tables actuellement ouvertes"));
  if(!active.length)list.appendChild(makeNode("p","","Aucune table ouverte."));
  active.forEach(session=>{
    const row=makeNode("div","cart-line");
    const label=makeNode("div");
    label.append(makeNode("strong","", "Table "+session.tableName+" · "+session.guests+" couverts"),makeNode("small","",session.items.length+" ligne(s) de commande"));
    row.append(label,makeButton("Reprendre",()=>{activeSessionId=session.id;selectedStockArea=null;selectedCategoryId=null;showEmployeeView("service");},"small-button"));
    list.appendChild(row);
  });
  const form=makeNode("form","form-grid card");
  form.id="openTableForm";
  form.append(makeNode("h2","field-wide","＋ Ouvrir une table temporaire"));
  form.append(inputField("N° de table","tableName","","text","Ex. 1, 1.1, 1.23, VIP"));
  form.append(inputField("Nombre de couverts","guests","2","number","Nombre de personnes"));
  const submit=makeNode("button","button button-primary","Ouvrir la table");
  submit.type="submit";submit.style.gridColumn="1/-1";
  form.appendChild(submit);
  form.addEventListener("submit",openEmployeeTable);
  host.appendChild(list);
  host.appendChild(form);
}
function openEmployeeTable(event){
  event.preventDefault();
  const form=event.currentTarget;
  const tableName=form.querySelector('[name="tableName"]').value.trim();
  const guests=Number(form.querySelector('[name="guests"]').value);
  if(!tableName||!Number.isInteger(guests)||guests<1){showToast("Renseigne un numéro de table et un nombre de couverts valide.");return;}
  const session={
    id:"session-"+Date.now().toString(36)+Math.random().toString(36).slice(2,6),
    tableName,guests,openedAt:new Date().toISOString(),items:[]
  };
  employeeState.activeTables.unshift(session);
  activeSessionId=session.id;selectedStockArea=null;selectedCategoryId=null;
  saveEmployeeState();showEmployeeView("service");showToast("Table "+tableName+" ouverte.");
}
function renderActiveService(host,session){
  const section=makeNode("section","card service-session-heading");
  const heading=makeNode("div");
  heading.append(makeNode("h2","","Table "+session.tableName+" · "+session.guests+" couverts"));
  if(session.roomName)heading.appendChild(makeNode("p","",session.roomName));
  section.append(heading,makeButton("← Retour aux tables",()=>{activeSessionId=null;selectedStockArea=null;selectedCategoryId=null;showEmployeeView("home");},"small-button"));
  host.appendChild(section);

  const cats=employeeState.stockCategories||[];
  const barCategories=cats.filter(category=>category.area==="salle");
  const kitchenCategories=cats.filter(category=>category.area==="cuisine");
  const areaSection=makeNode("section","card service-catalogue");
  areaSection.append(makeNode("p","kicker","CATALOGUE"),makeNode("h2","",selectedStockArea?(selectedStockArea==="salle"?"Bar":"Cuisine"):"Choisir un espace"));
  if(!selectedStockArea){
    const choices=makeNode("div","service-choice-grid");
    [
      {area:"salle",label:"Bar",count:barCategories.length,description:"Softs, alcools, bières, cafés…"},
      {area:"cuisine",label:"Cuisine",count:kitchenCategories.length,description:"Produits frais, épicerie, desserts…"}
    ].forEach(choice=>{
      const button=makeButton("",()=>{
        selectedStockArea=choice.area;selectedCategoryId=null;showEmployeeView("service");
      },"service-choice-button");
      button.append(makeNode("strong","",choice.label),makeNode("small","",choice.description),makeNode("span","",choice.count+" sous-catégorie(s)"));
      choices.appendChild(button);
    });
    areaSection.appendChild(choices);
  }else if(!selectedCategoryId){
    const back=makeButton("← Bar et Cuisine",()=>{selectedStockArea=null;showEmployeeView("service");},"small-button");
    areaSection.appendChild(back);
    const categories=cats.filter(category=>category.area===selectedStockArea);
    if(!categories.length)areaSection.appendChild(makeNode("div","empty-state","Aucune sous-catégorie dans cet espace."));
    else{
      const grid=makeNode("div","service-subcategory-grid");
      categories.forEach(category=>{
        const count=employeeState.stockProducts.filter(product=>product.categoryId===category.id).length;
        const button=makeButton("",()=>{selectedCategoryId=category.id;showEmployeeView("service");},"service-subcategory-button");
        button.append(makeNode("strong","",category.name),makeNode("small","",count+" produit(s)"));
        grid.appendChild(button);
      });
      areaSection.appendChild(grid);
    }
  }else{
    const category=cats.find(item=>item.id===selectedCategoryId);
    areaSection.appendChild(makeButton("← Sous-catégories",()=>{selectedCategoryId=null;showEmployeeView("service");},"small-button"));
    if(category)areaSection.appendChild(makeNode("h3","",""+category.name));
    const products=employeeState.stockProducts.filter(product=>product.categoryId===selectedCategoryId);
    const grid=makeNode("div","product-grid");
    if(!products.length)grid.appendChild(makeNode("div","empty-state","Aucun produit dans cette catégorie."));
    products.forEach(product=>{
      const qty=Number(product.quantity)||0;
      const cls=qty>=15?"product-rose":qty>=10?"product-violet":qty>0?"product-red":"product-black product-unavailable";
      const label=qty===0?"Victime de son succès":"Restant : "+qty+" "+(product.unit||"unité");
      const button=makeButton("",()=>addProductToEmployeeOrder(product.id),"product-button "+cls);
      button.append(makeNode("strong","",product.name),makeNode("small","",label),makeNode("small","",Number(product.price||0).toFixed(2)+" €"));
      grid.appendChild(button);
    });
    areaSection.appendChild(grid);
  }
  host.appendChild(areaSection);

  const cart=makeNode("section","card");
  cart.append(makeNode("h2","","Commande de la table"));
  let total=0;
  if(!session.items.length)cart.appendChild(makeNode("p","","Aucun produit sélectionné."));
  session.items.forEach((line,index)=>{
    const row=makeNode("div","cart-line");
    const info=makeNode("div");
    info.append(makeNode("strong","",line.name+" × "+line.quantity),makeNode("small","",(Number(line.price)||0).toFixed(2)+" € / unité"));
    const subtotal=(Number(line.price)||0)*line.quantity;total+=subtotal;
    row.append(info,makeNode("strong","",subtotal.toFixed(2)+" €"),makeButton("Retirer",()=>removeEmployeeOrderLine(session.id,index),"small-button danger"));
    cart.appendChild(row);
  });
  const totalRow=makeNode("div","cart-total");
  totalRow.append(makeNode("span","","Total simulé"),makeNode("strong","",total.toFixed(2)+" €"));
  cart.appendChild(totalRow);
  const actions=makeNode("div","button-row");
  actions.append(
    makeButton("Retour aux tables",()=>{activeSessionId=null;selectedStockArea=null;selectedCategoryId=null;showEmployeeView("home");},"button button-secondary"),
    makeButton("Clôturer la table",()=>closeEmployeeTable(session.id),"button button-danger")
  );
  cart.append(actions);
}
function addProductToEmployeeOrder(productId){
  const session=employeeState.activeTables.find(s=>s.id===activeSessionId);
  const product=employeeState.stockProducts.find(p=>p.id===productId);
  if(!session||!product)return;
  const available=Number(product.quantity)||0;
  if(available<=0){alert(product.name+" : victime de son succès, stock épuisé.");return;}
  let quantity=1;
  if(available<5){
    const answer=prompt("Attention : il ne reste que "+available+" "+(product.unit||"unité")+" de "+product.name+". Quelle quantité veux-tu ajouter ?", "1");
    if(answer===null)return;
    quantity=Number(answer);
    if(!Number.isFinite(quantity)||quantity<=0||quantity>available){alert("Quantité invalide. Il reste "+available+" "+(product.unit||"unité")+".");return;}
  }
  product.quantity=Number((available-quantity).toFixed(3));
  const existing=session.items.find(item=>item.productId===productId);
  if(existing)existing.quantity=Number((existing.quantity+quantity).toFixed(3));
  else session.items.push({productId,name:product.name,price:Number(product.price)||0,quantity,unit:product.unit||"unité"});
  saveEmployeeState();showEmployeeView("service");
  showToast(product.name+" ajouté à la commande.");
}
function removeEmployeeOrderLine(sessionId,index){
  const session=employeeState.activeTables.find(s=>s.id===sessionId);
  if(!session||!session.items[index])return;
  const line=session.items[index];
  const product=employeeState.stockProducts.find(p=>p.id===line.productId);
  if(product)product.quantity=Number(((Number(product.quantity)||0)+line.quantity).toFixed(3));
  session.items.splice(index,1);
  saveEmployeeState();showEmployeeView("service");
}
function closeEmployeeTable(sessionId){
  const index=employeeState.activeTables.findIndex(s=>s.id===sessionId);
  if(index<0)return;
  const session=employeeState.activeTables[index];
  if(!confirm("Clôturer la table "+session.tableName+" ? La commande sera archivée dans cette simulation."))return;
  employeeState.completedOrders.unshift({...session,closedAt:new Date().toISOString()});
  employeeState.activeTables.splice(index,1);
  activeSessionId=null;
  saveEmployeeState();showEmployeeView("service");showToast("Table clôturée. Stock simulé conservé.");
}
document.addEventListener("DOMContentLoaded",initializeEmployee);
document.addEventListener("visibilitychange",()=>{
  if(document.visibilityState==="hidden"&&employeeState&&employeeState.pinHash){
    employeeWasHidden=true;
    employeeState.isLocked=true;
    saveEmployeeState();
  }else if(document.visibilityState==="visible"&&employeeWasHidden&&employeeState&&employeeState.pinHash){
    employeeWasHidden=false;
    lockEmployee();
  }
});
window.addEventListener("pagehide",()=>{
  if(employeeState&&employeeState.pinHash){employeeState.isLocked=true;saveEmployeeState();}
});
