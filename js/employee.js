const EMPLOYEE_DEMO_KEY = "atlasEmployeeDemoV1";
let employeeState = null;
let employeeView = "home";
let selectedRoomId = null;
let selectedCategoryId = null;
let selectedStockArea = null;
let activeSessionId = null;
let pendingEmployeeAreaDeleteId = null;
let pendingEmployeeCategoryDeleteId = null;
let editingEmployeeTableField = null;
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
    managerPinHash:typeof snap.managerPinHash==="string"?snap.managerPinHash:"",
    stockAreas:Array.isArray(snap.stockAreas)?clone(snap.stockAreas):[],
    stockCategories:Array.isArray(snap.stockCategories)?clone(snap.stockCategories):[],
    stockProducts:Array.isArray(snap.stockProducts)?clone(snap.stockProducts):[],
    floorPlans:snap.floorPlans&&typeof snap.floorPlans==="object"?clone(snap.floorPlans):{},
    floorPlanRooms:Array.isArray(snap.floorPlanRooms)?clone(snap.floorPlanRooms):[],
    floorPlanConfigured:Boolean(snap.floorPlanConfigured),
    floorPlanTableStates:snap.floorPlanTableStates&&typeof snap.floorPlanTableStates==="object"?clone(snap.floorPlanTableStates):{},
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
  if(!employeeState.floorPlanTableStates||typeof employeeState.floorPlanTableStates!=="object")employeeState.floorPlanTableStates={};
  if(!Array.isArray(employeeState.stockAreas)||!employeeState.stockAreas.length){
    const labels={salle:"Bar",cuisine:"Cuisine",dessert:"Dessert","mini-moi":"Mini Moi"};
    const ids=[...new Set((employeeState.stockCategories||[]).map(category=>category.area))];
    employeeState.stockAreas=ids.map(id=>({id,name:labels[id]||id}));
    ["salle","cuisine","dessert","mini-moi"].forEach(id=>{
      if(!employeeState.stockAreas.some(area=>area.id===id))employeeState.stockAreas.push({id,name:labels[id]});
    });
    saveEmployeeState();
  }
  if(employeeState.pinHash){
    byId("lockWelcome").textContent="Bonjour "+employeeState.employee.firstName+" !";
    byId("unlockPin").value="";
    showAuthScreen("lock");
  }else{
    byId("setupWelcome").textContent="Bienvenue "+employeeState.employee.firstName+" !";
    byId("setupRestaurant").textContent="Tu rejoins l'équipe de "+employeeState.restaurantName+" en tant que "+employeeState.employee.role+".";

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
function requestManagerAuthorization(onAuthorized){
  if(!employeeState.managerPinHash){
    showToast("Aucun code responsable dans cette invitation. Le responsable doit configurer le code et créer un nouveau lien.");
    return;
  }
  document.querySelector(".manager-auth-overlay")?.remove();
  const overlay=makeNode("div","manager-auth-overlay");
  const form=makeNode("form","manager-auth-card");
  form.append(makeNode("p","kicker","AUTORISATION REQUISE"),makeNode("h2","","Accès responsable"));
  form.appendChild(makeNode("p","product-help","Saisis le code administrateur pour modifier les espaces et les sous-catégories."));
  const label=makeNode("label","","Code responsable");
  label.htmlFor="managerAuthorizationPin";
  const input=makeNode("input");
  input.id="managerAuthorizationPin";
  input.type="password";
  input.inputMode="numeric";
  input.autocomplete="off";
  input.maxLength=6;
  input.pattern="[0-9]{6}";
  input.placeholder="••••••";
  input.required=true;
  const error=makeNode("p","manager-auth-error","");
  error.setAttribute("aria-live","polite");
  const actions=makeNode("div","manager-auth-actions");
  const cancel=makeButton("Annuler",()=>overlay.remove(),"small-button");
  const submit=makeNode("button","button button-primary","Valider");
  submit.type="submit";
  actions.append(cancel,submit);
  form.append(label,input,error,actions);
  form.addEventListener("submit",async event=>{
    event.preventDefault();
    const pin=input.value.trim();
    if(!/^\\d{6}$/.test(pin)){
      error.textContent="Le code doit contenir exactement 6 chiffres.";
      return;
    }
    submit.disabled=true;
    const candidate=await hashPin(pin);
    if(candidate!==employeeState.managerPinHash){
      error.textContent="Code administrateur incorrect.";
      input.value="";
      submit.disabled=false;
      input.focus();
      return;
    }
    overlay.remove();
    onAuthorized();
  });
  overlay.appendChild(form);
  overlay.addEventListener("click",event=>{if(event.target===overlay)overlay.remove();});
  document.body.appendChild(overlay);
  input.focus();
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
  const active=employeeState.activeTables||[];
  const entries=tables.map(table=>{
    const session=active.find(item=>item.floorTableId===table.id||
      (!item.floorTableId&&item.tableName===table.name&&(!item.roomId||item.roomId===table.roomId)));
    return {...table,session:session||null,isManual:false,
      displayName:session?session.tableName:table.name,
      occupied:Boolean(session||employeeState.floorPlanTableStates[table.id])};
  });
  active.forEach(session=>{
    if(entries.some(entry=>entry.session&&entry.session.id===session.id))return;
    entries.push({id:session.id,name:session.tableName,displayName:session.tableName,
      seats:session.guests,roomName:"Table temporaire",session,isManual:true,occupied:true});
  });
  const collator=new Intl.Collator("fr",{numeric:true,sensitivity:"base"});
  entries.sort((a,b)=>collator.compare(a.displayName,b.displayName));
  host.append(pageHeading("ATLAS COLLABORATEUR","Tables","Sélectionne une table pour commencer ou reprendre le service."));
  if(!entries.length)host.appendChild(makeNode("div","empty-state","Aucune table n'est configurée. Tu peux tout de même ouvrir une table manuellement."));
  const grid=makeNode("div","employee-table-grid");
  entries.forEach(entry=>{
    const button=makeButton("",()=>{
      if(entry.session){
        activeSessionId=entry.session.id;selectedStockArea=null;selectedCategoryId=null;
        showEmployeeView("service");
      }else openConfiguredEmployeeTable(entry);
    },"employee-table-button"+(entry.occupied?" is-open":""));
    button.setAttribute("aria-label","Table "+entry.displayName+", "+entry.seats+" couverts"+(entry.occupied?", occupée":""));
    const top=makeNode("div","employee-table-top");
    top.append(makeNode("strong","employee-table-number",entry.displayName),
      makeNode("span","employee-table-status",entry.session?"Ouverte":entry.occupied?"Occupée":"Disponible"));
    button.append(top,makeNode("small","employee-table-room",entry.roomName||"Table temporaire"),
      makeNode("span","employee-table-seats",(entry.session?entry.session.guests:entry.seats)+" couverts"));
    grid.appendChild(button);
  });
  host.appendChild(grid);
  const manual=makeNode("div","employee-table-footer");
  manual.append(makeNode("p","","Tu peux également ouvrir une table temporaire qui sera ajoutée ici automatiquement."),
    makeButton("＋ Ouvrir une table manuellement",()=>{activeSessionId=null;showEmployeeView("service");},"small-button"));
  host.appendChild(manual);
}

function openConfiguredEmployeeTable(table){
  let session=employeeState.activeTables.find(item=>item.floorTableId===table.id||
    (item.tableName===table.name&&(!item.roomId||item.roomId===table.roomId)));
  if(!session){
    session={
      id:"session-"+Date.now().toString(36)+Math.random().toString(36).slice(2,6),
      tableName:table.name,guests:table.seats,roomId:table.roomId,roomName:table.roomName,
      floorTableId:table.id,openedAt:new Date().toISOString(),items:[]
    };
    employeeState.activeTables.unshift(session);
  }else{
    session.floorTableId=table.id;
    session.roomId=table.roomId;
    session.roomName=table.roomName;
  }
  activeSessionId=session.id;
  employeeState.floorPlanTableStates[table.id]=true;
  selectedStockArea=null;selectedCategoryId=null;
  saveEmployeeState();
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
    main.append(makeNode("strong","",reservation.name+" · "+(reservation.guests||0)+" personne(s)"),
      makeNode("p","",formatEmployeeDate(reservation.date)+" · "+(reservation.table?"Table "+reservation.table:"Table à attribuer")),
      makeNode("p","",reservation.phone||"Téléphone non renseigné"));
    if(reservation.notes)main.appendChild(makeNode("p","reservation-note","Note : "+reservation.notes));
    main.appendChild(makeNode("span","status-pill "+(reservation.status==="confirmed"?"accepted":"pending"),reservation.status==="confirmed"?"Confirmée":reservation.status==="cancelled"?"Annulée":"À attribuer"));
    const actions=makeNode("div","list-actions");
    actions.append(makeButton("Réservation arrivée",()=>markEmployeeReservationArrived(reservation.id),"small-button arrival-button"),
      makeButton("Modifier",()=>editReservation(reservation.id),"small-button"),
      makeButton("Supprimer",()=>deleteReservation(reservation.id),"small-button danger"));
    card.append(main,actions);
    host.appendChild(card);
  });
}
function markEmployeeReservationArrived(id){
  const index=employeeState.reservations.findIndex(item=>item.id===id);
  if(index<0)return;
  const reservation=employeeState.reservations[index];
  if(!confirm("Marquer la réservation de "+reservation.name+" comme arrivée ? Elle sera retirée de la liste et sa table restera occupée."))return;
  if(reservation.table){
    const table=getConfiguredEmployeeTables().find(item=>item.name.toLocaleLowerCase("fr-FR")===String(reservation.table).toLocaleLowerCase("fr-FR"));
    if(table){
      employeeState.floorPlanTableStates[table.id]=true;
    }else{
      const normalized=String(reservation.table).toLocaleLowerCase("fr-FR");
      let session=employeeState.activeTables.find(item=>item.tableName.toLocaleLowerCase("fr-FR")===normalized);
      if(!session){
        session={
          id:"session-arrival-"+Date.now().toString(36)+Math.random().toString(36).slice(2,6),
          tableName:String(reservation.table),guests:Math.max(1,Number(reservation.guests)||1),
          openedAt:new Date().toISOString(),items:[],arrivedReservation:true
        };
        employeeState.activeTables.unshift(session);
      }
    }
  }
  employeeState.reservations.splice(index,1);
  saveEmployeeState();
  showEmployeeView("reservations");
  showToast("Réservation retirée. La table reste occupée.");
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
  host.append(pageHeading("CONSULTATION","Plan de salle","Appuie sur une table du plan pour ouvrir sa commande. Le plan reste non modifiable."));
  const rooms=employeeState.floorPlanRooms||[];
  if(!employeeState.floorPlanConfigured){host.appendChild(makeNode("div","empty-state","Aucun plan personnalisé n'était enregistré lors de la création de cette invitation."));return;}
  if(!rooms.length){host.appendChild(makeNode("div","empty-state","Aucune salle configurée."));return;}
  const tabs=makeNode("div","room-tabs");
  if(!selectedRoomId||!rooms.some(r=>r.id===selectedRoomId))selectedRoomId=rooms[0].id;
  rooms.forEach(room=>tabs.appendChild(makeButton(room.name,()=>{selectedRoomId=room.id;showEmployeeView("plan");},"room-tab"+(room.id===selectedRoomId?" active":""))));
  host.appendChild(tabs);
  const room=rooms.find(r=>r.id===selectedRoomId);
  const items=employeeState.floorPlans[selectedRoomId]||[];
  const svg=makeNode("div","plan-frame");
  const tableDescriptors=[];
  let markup='<svg viewBox="0 0 1000 640" role="img" aria-label="Plan interactif de la salle '+escapeHtml(room.name)+'"><defs><pattern id="grid" width="25" height="25" patternUnits="userSpaceOnUse"><path d="M25 0 L0 0 0 25" class="floor-grid" fill="none"/></pattern></defs><rect width="1000" height="640" fill="#f7f8fb"/><rect width="1000" height="640" fill="url(#grid)"/>';
  items.forEach(item=>{
    const x=Number(item.x)||0,y=Number(item.y)||0,w=Math.max(12,Number(item.w)||60),h=Math.max(12,Number(item.h)||60);
    if(item.type==="table"){
      const table={id:item.id||room.id+"-"+item.name,name:String(item.name||"Table"),
        seats:Math.max(1,Number(item.seats)||2),roomId:room.id,roomName:room.name};
      const session=employeeState.activeTables.find(active=>active.floorTableId===table.id||
        (!active.floorTableId&&active.tableName===table.name&&(!active.roomId||active.roomId===room.id)));
      const occupied=Boolean(session||employeeState.floorPlanTableStates[table.id]);
      const tableIndex=tableDescriptors.push(table)-1;
      const shapeClass="floor-table-shape"+(occupied?" floor-table-open":"");
      markup+='<g class="floor-plan-table-button" data-table-index="'+tableIndex+'" role="button" tabindex="0" aria-label="Ouvrir table '+escapeHtml(table.name)+'">';
      if(item.shape==="circle")markup+='<ellipse cx="'+(x+w/2)+'" cy="'+(y+h/2)+'" rx="'+(w/2)+'" ry="'+(h/2)+'" class="'+shapeClass+'"/>';
      else markup+='<rect x="'+x+'" y="'+y+'" width="'+w+'" height="'+h+'" rx="'+(item.shape==="square"?7:12)+'" class="'+shapeClass+'"/>';
      markup+='<text x="'+(x+w/2)+'" y="'+(y+h/2-4)+'" class="floor-table-name">'+escapeHtml(session?session.tableName:table.name)+'</text>';
      markup+='<text x="'+(x+w/2)+'" y="'+(y+h/2+14)+'" class="floor-table-seats">'+(session?session.guests:table.seats)+' places</text></g>';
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
  svg.querySelectorAll("[data-table-index]").forEach(node=>{
    const open=()=>openConfiguredEmployeeTable(tableDescriptors[Number(node.dataset.tableIndex)]);
    node.addEventListener("click",open);
    node.addEventListener("keydown",event=>{if(event.key==="Enter"||event.key===" "){event.preventDefault();open();}});
  });
  host.appendChild(svg);
  host.appendChild(makeNode("p","product-help","Les tables du plan sont interactives : sélectionne une table pour ouvrir ou reprendre son service."));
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
  const heading=makeNode("div","service-session-title");
  const title=makeNode("h2");
  title.append(document.createTextNode("Table "));
  appendEditableTableField(title,session,"tableName",session.tableName);
  title.append(document.createTextNode(" · "));
  appendEditableTableField(title,session,"guests",String(session.guests));
  title.append(document.createTextNode(" couverts"));
  heading.appendChild(title);
  heading.appendChild(makeNode("p","service-edit-hint","Appuie sur le numéro de table ou le nombre de couverts pour le modifier."));
  if(session.roomName)heading.appendChild(makeNode("p","",session.roomName));
  const tableActions=makeNode("div","button-row");
  tableActions.append(
    makeButton("← Tables",()=>{activeSessionId=null;selectedStockArea=null;selectedCategoryId=null;editingEmployeeTableField=null;showEmployeeView("home");},"small-button"),
    makeButton("Clôturer la table",()=>closeEmployeeTable(session.id),"button button-danger")
  );
  section.append(heading,tableActions);
  host.appendChild(section);

  // The order panel is displayed before the catalogue so items are immediately visible.
  const cart=makeNode("section","card employee-order-card");
  const cartHeading=makeNode("div","employee-order-heading");
  cartHeading.append(makeNode("h2","","Commande en cours"),makeNode("span","employee-order-count",session.items.length+" article(s)"));
  cart.appendChild(cartHeading);
  let total=0;
  if(!session.items.length)cart.appendChild(makeNode("p","employee-order-empty","Aucun article sélectionné. Les produits ajoutés apparaîtront ici."));
  session.items.forEach((line,lineIndex)=>{
    const row=makeNode("div","cart-line employee-order-line");
    const info=makeNode("div","employee-order-info");
    info.append(makeNode("strong","",line.name+" × "+line.quantity),
      makeNode("small","",(Number(line.price)||0).toFixed(2)+" € / unité"));
    const subtotal=(Number(line.price)||0)*line.quantity;
    total+=subtotal;
    row.append(info,makeNode("strong","employee-order-subtotal",subtotal.toFixed(2)+" €"),
      makeButton("Retirer",()=>removeEmployeeOrderLine(session.id,lineIndex),"small-button danger"));
    cart.appendChild(row);
  });
  const totalRow=makeNode("div","cart-total");
  totalRow.append(makeNode("span","","Total simulé"),makeNode("strong","",total.toFixed(2)+" €"));
  cart.appendChild(totalRow);
  host.appendChild(cart);

  const cats=employeeState.stockCategories||[];
  const areas=employeeState.stockAreas||[];
  const selectedArea=areas.find(item=>item.id===selectedStockArea);
  const areaSection=makeNode("section","card service-catalogue");
  areaSection.append(makeNode("p","kicker","CATALOGUE"),
    makeNode("h2","",selectedArea?selectedArea.name:"Choisir un espace"));
  if(!selectedStockArea){
    const choices=makeNode("div","service-choice-grid");
    areas.forEach(area=>{
      const categoryCount=cats.filter(category=>category.area===area.id).length;
      const wrapper=makeNode("div","employee-area-card");
      const button=makeButton("",()=>{selectedStockArea=area.id;selectedCategoryId=null;pendingEmployeeAreaDeleteId=null;showEmployeeView("service");},"service-choice-button");
      button.append(makeNode("strong","",area.name),makeNode("span","",categoryCount+" sous-catégorie(s)"));
      const remove=makeButton(pendingEmployeeAreaDeleteId===area.id?"Confirmer le retrait":"Retirer l'espace",
        ()=>deleteEmployeeStockArea(area.id),"small-button danger employee-remove-area");
      wrapper.append(button,remove);
      choices.appendChild(wrapper);
    });
    if(!areas.length)areaSection.appendChild(makeNode("div","empty-state","Aucun espace de catalogue. Ajoute-en un ci-dessous."));
    areaSection.appendChild(choices);
    const addForm=makeNode("form","employee-area-create");
    const input=makeNode("input");
    input.id="newEmployeeStockArea";input.name="areaName";input.placeholder="Ex. Terrasse, Petit-déjeuner…";input.required=true;
    const add=makeNode("button","button button-primary","＋ Ajouter un espace");
    add.type="submit";
    addForm.append(input,add);
    addForm.addEventListener("submit",addEmployeeStockArea);
    areaSection.appendChild(addForm);
    areaSection.appendChild(makeNode("p","product-help","Ces espaces sont enregistrés sur ce pad uniquement. Les stocks de l'administration ne sont pas modifiés."));
  }else if(!selectedCategoryId){
    areaSection.appendChild(makeButton("← Catalogue",()=>{selectedStockArea=null;pendingEmployeeAreaDeleteId=null;showEmployeeView("service");},"small-button"));
    const categories=cats.filter(category=>category.area===selectedStockArea);
    const subcategoryHeading=makeNode("div","employee-subcategory-heading");
    subcategoryHeading.appendChild(makeNode("h3","","Sous-catégories"));
    areaSection.appendChild(subcategoryHeading);
    const addSubcategoryForm=makeNode("form","employee-area-create");
    const subcategoryInput=makeNode("input");
    subcategoryInput.id="newEmployeeSubcategory";
    subcategoryInput.placeholder="Nom de la sous-catégorie (ex. Softs)";
    subcategoryInput.required=true;
    const addSubcategoryButton=makeNode("button","button button-primary","＋ Ajouter");
    addSubcategoryButton.type="submit";
    addSubcategoryForm.append(subcategoryInput,addSubcategoryButton);
    addSubcategoryForm.addEventListener("submit",event=>addEmployeeSubcategory(event,selectedStockArea));
    areaSection.appendChild(addSubcategoryForm);
    const grid=makeNode("div","service-subcategory-grid");
    if(!categories.length)grid.appendChild(makeNode("div","empty-state","Aucune sous-catégorie dans cet espace."));
    categories.forEach(category=>{
      const count=employeeState.stockProducts.filter(product=>product.categoryId===category.id).length;
      const wrapper=makeNode("div","employee-subcategory-card");
      const button=makeButton("",()=>{selectedCategoryId=category.id;showEmployeeView("service");},"service-subcategory-button");
      button.append(makeNode("strong","",category.name),makeNode("small","",count+" produit(s)"));
      wrapper.append(button,makeButton(pendingEmployeeCategoryDeleteId===category.id?"Confirmer le retrait":"Retirer",
        ()=>deleteEmployeeSubcategory(category.id),"small-button danger"));
      grid.appendChild(wrapper);
    });
    areaSection.appendChild(grid);
  }else{
    const category=cats.find(item=>item.id===selectedCategoryId);
    areaSection.appendChild(makeButton("← Sous-catégories",()=>{selectedCategoryId=null;showEmployeeView("service");},"small-button"));
    if(category)areaSection.appendChild(makeNode("h3","",category.name));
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

}
function appendEditableTableField(host,session,field,value){
  if(editingEmployeeTableField&&editingEmployeeTableField.sessionId===session.id&&editingEmployeeTableField.field===field){
    const form=makeNode("form","inline-table-edit");
    const input=makeNode("input");
    input.name="value";input.value=value;input.type=field==="guests"?"number":"text";
    if(field==="guests"){input.min="1";input.step="1";input.inputMode="numeric";}
    input.required=true;input.setAttribute("aria-label",field==="guests"?"Nombre de couverts":"Numéro de table");
    const save=makeNode("button","small-button","OK");save.type="submit";
    const cancel=makeButton("×",()=>{editingEmployeeTableField=null;showEmployeeView("service");},"small-button");
    form.append(input,save,cancel);
    form.addEventListener("submit",saveEmployeeTableField);
    host.appendChild(form);
  }else{
    host.appendChild(makeButton(value,()=>{editingEmployeeTableField={sessionId:session.id,field};showEmployeeView("service");},"table-inline-edit"));
  }
}
function editEmployeeTableField(sessionId,field){
  editingEmployeeTableField={sessionId,field};
  showEmployeeView("service");
}
function saveEmployeeTableField(event){
  event.preventDefault();
  const sessionId=editingEmployeeTableField?.sessionId;
  const field=editingEmployeeTableField?.field;
  const session=employeeState.activeTables.find(item=>item.id===sessionId);
  const value=event.currentTarget.elements.value.value.trim();
  if(!session)return;
  if(field==="tableName"){
    if(!value){showToast("Le numéro de table ne peut pas être vide.");return;}
    const duplicate=employeeState.activeTables.some(item=>item.id!==sessionId&&item.tableName.toLocaleLowerCase("fr-FR")===value.toLocaleLowerCase("fr-FR"));
    if(duplicate){showToast("Une autre table porte déjà ce numéro.");return;}
    session.tableName=value;
  }else if(field==="guests"){
    const guests=Number(value);
    if(!Number.isInteger(guests)||guests<1){showToast("Le nombre de couverts doit être un entier positif.");return;}
    session.guests=guests;
  }
  editingEmployeeTableField=null;
  saveEmployeeState();showEmployeeView("service");showToast("Table mise à jour.");
}

function addEmployeeStockArea(event){
  event.preventDefault();
  const input=byId("newEmployeeStockArea");
  const name=input?.value.trim()||"";
  if(!name){showToast("Saisis un nom d'espace.");return;}
  if(employeeState.stockAreas.some(area=>area.name.toLocaleLowerCase("fr-FR")===name.toLocaleLowerCase("fr-FR"))){
    showToast("Un espace porte déjà ce nom.");return;
  }
  requestManagerAuthorization(()=>{
    if(employeeState.stockAreas.some(area=>area.name.toLocaleLowerCase("fr-FR")===name.toLocaleLowerCase("fr-FR"))){
      showToast("Un espace porte déjà ce nom.");return;
    }
    const id="employee-area-"+Date.now().toString(36)+Math.random().toString(36).slice(2,6);
    employeeState.stockAreas.push({id,name});
    saveEmployeeState();selectedStockArea=null;showEmployeeView("service");showToast("Espace ajouté au pad.");
  });
}
function deleteEmployeeStockArea(areaId){
  const area=employeeState.stockAreas.find(item=>item.id===areaId);
  if(!area)return;
  if(employeeState.stockAreas.length<=1){showToast("Conserve au moins un espace.");return;}
  if(pendingEmployeeAreaDeleteId!==areaId){
    pendingEmployeeAreaDeleteId=areaId;showEmployeeView("service");
    showToast("Appuie une seconde fois pour demander l’autorisation de retrait de "+area.name+".");return;
  }
  requestManagerAuthorization(()=>{
    const currentArea=employeeState.stockAreas.find(item=>item.id===areaId);
    if(!currentArea)return;
    const categoryIds=employeeState.stockCategories.filter(item=>item.area===areaId).map(item=>item.id);
    employeeState.stockAreas=employeeState.stockAreas.filter(item=>item.id!==areaId);
    employeeState.stockCategories=employeeState.stockCategories.filter(item=>item.area!==areaId);
    employeeState.stockProducts=employeeState.stockProducts.filter(item=>!categoryIds.includes(item.categoryId));
    if(selectedStockArea===areaId)selectedStockArea=null;
    selectedCategoryId=null;pendingEmployeeAreaDeleteId=null;
    saveEmployeeState();showEmployeeView("service");showToast("Espace et produits associés retirés de ce pad.");
  });
}
function addEmployeeSubcategory(event,areaId){
  event.preventDefault();
  const input=byId("newEmployeeSubcategory");
  const name=input?.value.trim()||"";
  if(!name){showToast("Saisis un nom de sous-catégorie.");return;}
  if(employeeState.stockCategories.some(item=>item.area===areaId&&item.name.toLocaleLowerCase("fr-FR")===name.toLocaleLowerCase("fr-FR"))){
    showToast("Cette sous-catégorie existe déjà.");return;
  }
  requestManagerAuthorization(()=>{
    if(employeeState.stockCategories.some(item=>item.area===areaId&&item.name.toLocaleLowerCase("fr-FR")===name.toLocaleLowerCase("fr-FR"))){
      showToast("Cette sous-catégorie existe déjà.");return;
    }
    employeeState.stockCategories.push({
      id:"employee-category-"+Date.now().toString(36)+Math.random().toString(36).slice(2,6),
      area:areaId,name
    });
    saveEmployeeState();showEmployeeView("service");showToast("Sous-catégorie ajoutée.");
  });
}
function deleteEmployeeSubcategory(categoryId){
  const category=employeeState.stockCategories.find(item=>item.id===categoryId);
  if(!category)return;
  if(pendingEmployeeCategoryDeleteId!==categoryId){
    pendingEmployeeCategoryDeleteId=categoryId;
    showEmployeeView("service");
    showToast("Appuie une seconde fois pour demander l’autorisation de retrait de "+category.name+".");
    return;
  }
  requestManagerAuthorization(()=>{
    const currentCategory=employeeState.stockCategories.find(item=>item.id===categoryId);
    if(!currentCategory)return;
    employeeState.stockCategories=employeeState.stockCategories.filter(item=>item.id!==categoryId);
    employeeState.stockProducts=employeeState.stockProducts.filter(item=>item.categoryId!==categoryId);
    if(selectedCategoryId===categoryId)selectedCategoryId=null;
    pendingEmployeeCategoryDeleteId=null;
    saveEmployeeState();showEmployeeView("service");showToast("Sous-catégorie et produits associés retirés.");
  });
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

function editEmployeeTable(sessionId){
  const session=employeeState.activeTables.find(item=>item.id===sessionId);
  if(!session)return;
  const tableNameAnswer=prompt("Numéro ou nom de la table :",session.tableName);
  if(tableNameAnswer===null)return;
  const tableName=tableNameAnswer.trim();
  if(!tableName){showToast("Le numéro de table ne peut pas être vide.");return;}
  const duplicate=employeeState.activeTables.some(item=>item.id!==sessionId&&item.tableName.toLocaleLowerCase("fr-FR")===tableName.toLocaleLowerCase("fr-FR"));
  if(duplicate){showToast("Une autre table porte déjà ce numéro.");return;}
  const guestsAnswer=prompt("Nombre de couverts :",String(session.guests));
  if(guestsAnswer===null)return;
  const guests=Number(guestsAnswer);
  if(!Number.isInteger(guests)||guests<1){showToast("Le nombre de couverts doit être un nombre entier positif.");return;}
  session.tableName=tableName;session.guests=guests;
  saveEmployeeState();showEmployeeView("service");showToast("Table mise à jour.");
}
function closeEmployeeTable(sessionId){
  const index=employeeState.activeTables.findIndex(item=>item.id===sessionId);
  if(index<0){showToast("Cette table n'est plus ouverte.");return;}
  const session=employeeState.activeTables[index];
  employeeState.completedOrders.unshift({...session,closedAt:new Date().toISOString()});
  employeeState.activeTables.splice(index,1);
  if(session.floorTableId)employeeState.floorPlanTableStates[session.floorTableId]=false;
  activeSessionId=null;selectedStockArea=null;selectedCategoryId=null;editingEmployeeTableField=null;
  saveEmployeeState();showEmployeeView("home");showToast("Table clôturée et commande archivée.");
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
