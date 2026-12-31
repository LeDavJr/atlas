const EMPLOYEE_DEMO_KEY = "atlasEmployeeDemoV1";
const ATLAS_SHARED_STORAGE_KEY = "atlasDataV1";
const adminEmbedParams=new URLSearchParams(location.hash.slice(1));
const adminEmbedCandidate=adminEmbedParams.get("adminTable")||"";
const adminPadHomeCandidate=adminEmbedParams.get("adminPadHome")==="1";
const adminEmbedToken=adminEmbedParams.get("adminEmbedToken")||"";
let adminEmbedOwnerCandidate="";
let adminTableMode="";
let adminPadHomeMode=false;
try{
  let validAdminEmbed=false;
  if((adminEmbedCandidate||adminPadHomeCandidate)&&adminEmbedToken){
    validAdminEmbed=sessionStorage.getItem("atlasAdminPadEmbedToken")===adminEmbedToken;
    // Safari/iOS peut isoler le sessionStorage du document intégré. Le jeton est
    // aussi accepté depuis le parent uniquement si celui-ci est de même origine.
    if(!validAdminEmbed&&window.parent!==window){
      try{validAdminEmbed=window.parent.location.origin===location.origin;}catch(error){validAdminEmbed=false;}
    }
  }
  if(validAdminEmbed){
    adminTableMode=adminEmbedCandidate;
    adminPadHomeMode=adminPadHomeCandidate&&!adminEmbedCandidate;
    adminEmbedOwnerCandidate=String(adminEmbedParams.get("adminOwnerId")||"");
    sessionStorage.removeItem("atlasAdminPadEmbedToken");
    document.body.classList.add("admin-embedded-pad");
  }
}catch(error){}
let employeeState = null;
let sharedActiveTables = [];
let homeTableFilter = "mine";
let employeeCloudPinConfigured = false;
let employeeKioskRestaurantId = "";
let kioskPinAuthInProgress = false;
let employeeView = "home";
let selectedRoomId = null;
let selectedCategoryId = null;
let selectedStockArea = null;
let activeSessionId = null;
let activeSessionOwnerId = null;
let activeSharedTable = null;
let tablePaymentSaveLocks=new Set();
let sharedTableSaveQueue = Promise.resolve();
let pendingEmployeeAreaDeleteId = null;
let pendingEmployeeCategoryDeleteId = null;
let managerAdminMode = false;
let adminSelectedAreaId = null;
let adminSelectedCategoryId = null;
let editingAdminProductId = null;
let adminPendingDelete = null;
let editingEmployeeTableField = null;
let employeeWasHidden = false;
const PAD_READY_ALERT_DELAY_MS = 60 * 1000;
let padAlertedOrderStations = new Set();
let padAudioContext = null;
let padBellPending = false;
let employeeOrderRefreshTimer = null;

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
function unlockPadAudio(){
  const AudioContextClass=window.AudioContext||window.webkitAudioContext;
  if(!AudioContextClass)return;
  try{
    if(!padAudioContext||padAudioContext.state==="closed")padAudioContext=new AudioContextClass();
    if(padAudioContext.state==="running"){
      if(padBellPending)playPadAlertBell();
      return;
    }
    padAudioContext.resume().then(()=>{
      if(padAudioContext?.state==="running"){
        if(padBellPending)playPadAlertBell();
        if(typeof updatePadOrderTimers==="function")updatePadOrderTimers();
      }
    }).catch(()=>{});
  }catch(error){}
}
function playPadAlertBell(){
  const context=padAudioContext;
  if(!context||context.state!=="running"){
    padBellPending=true;
    return false;
  }
  try{
    const now=context.currentTime;
    const envelope=context.createGain();
    envelope.gain.setValueAtTime(0.0001,now);
    envelope.gain.exponentialRampToValueAtTime(0.16,now+0.018);
    envelope.gain.exponentialRampToValueAtTime(0.0001,now+0.95);
    envelope.connect(context.destination);

    // Trois harmoniques courtes pour un petit son de cloche doux.
    [[880,0.72],[1320,0.27],[1760,0.12]].forEach(([frequency,volume])=>{
      const oscillator=context.createOscillator();
      const partial=context.createGain();
      oscillator.type="sine";
      oscillator.frequency.setValueAtTime(frequency,now);
      partial.gain.setValueAtTime(volume,now);
      oscillator.connect(partial);
      partial.connect(envelope);
      oscillator.start(now);
      oscillator.stop(now+1);
    });
    padBellPending=false;
    return true;
  }catch(error){
    padBellPending=true;
    return false;
  }
}
function escapeHtml(value){
  return String(value??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#039;"}[c]));
}
function clone(value){return JSON.parse(JSON.stringify(value));}
function mergeSharedRecords(existing,incoming){
  const previous=new Map((Array.isArray(existing)?existing:[]).filter(item=>item&&item.id).map(item=>[String(item.id),item]));
  return (Array.isArray(incoming)?incoming:[]).map(item=>({
    ...(previous.get(String(item.id))||{}),
    ...clone(item)
  }));
}
function writeEmployeeSharedToAtlas(options={}){
  if(!employeeState)return;
  if(employeeState.accessEnabled===false&&!adminTableMode&&!adminPadHomeMode){
    const shared={
      employeeInvitations:{
        [employeeState.inviteId]:{
          type:"atlas-employee-demo",
          version:1,
          inviteId:employeeState.inviteId,
          employee:{
            firstName:employeeState.employee?.firstName||"",
            lastName:employeeState.employee?.lastName||"",
            role:employeeState.employee?.role||"équipe"
          },
          restaurantName:employeeState.restaurantName||"Le restaurant",
          accessEnabled:false
        }
      },
      reservations:clone(employeeState.reservations||[]),
      restaurantPhone:employeeState.restaurantPhone||""
    };
    localStorage.setItem(ATLAS_SHARED_STORAGE_KEY,JSON.stringify(shared));
    if(window.AtlasCloud?.isReady())window.AtlasCloud.queueSave(shared);
    return;
  }
  let shared={};
  try{shared=JSON.parse(localStorage.getItem(ATLAS_SHARED_STORAGE_KEY)||"{}")||{};}catch(error){shared={};}
  shared.stockAreas=mergeSharedRecords(shared.stockAreas,employeeState.stockAreas);
  shared.stockCategories=mergeSharedRecords(shared.stockCategories,employeeState.stockCategories);
  shared.stockProducts=mergeSharedRecords(shared.stockProducts,employeeState.stockProducts);
  shared.stockMovements=mergeSharedRecords(shared.stockMovements,employeeState.stockMovements||[]);
  shared.stockMenus=clone(employeeState.stockMenus||[]);
  shared.floorPlans=clone(employeeState.floorPlans||{});
  shared.floorPlanRooms=clone(employeeState.floorPlanRooms||[]);
  shared.floorPlanConfigured=Boolean(employeeState.floorPlanConfigured);
  shared.floorPlanTableStates=clone(employeeState.floorPlanTableStates||{});
  shared.reservations=mergeSharedRecords(shared.reservations,employeeState.reservations);
  shared.requests=mergeSharedRecords(shared.requests,employeeState.requests);
  shared.restaurantPhone=employeeState.restaurantPhone||"";
  const avatarKey=getEmployeeAvatarKey();
  if(!shared.employeeAvatars||typeof shared.employeeAvatars!=="object"||Array.isArray(shared.employeeAvatars))shared.employeeAvatars={};
  if(avatarKey&&employeeState.avatarDataUrl){
    // Never let an incompletely loaded local session erase a cloud avatar.
    shared.employeeAvatars[avatarKey]=employeeState.avatarDataUrl;
  }else if(avatarKey&&options.avatarRemoved===true){
    // Only an explicit user deletion may clear the shared avatar.
    shared.employeeAvatars[avatarKey]="";
  }

  if(options.serviceOrder){
    if(!Array.isArray(shared.serviceOrders))shared.serviceOrders=[];
    if(!shared.serviceOrders.some(order=>order.id===options.serviceOrder.id)){
      shared.serviceOrders.unshift(clone(options.serviceOrder));
    }
  }

  // Keep each employee's pad session separate so several pads can be active at once.
  if(!shared.employeePadSessionsByEmployee||typeof shared.employeePadSessionsByEmployee!=="object"||Array.isArray(shared.employeePadSessionsByEmployee)){
    shared.employeePadSessionsByEmployee={};
  }
  const sessionKey=getEmployeeSessionStorageKey();
  const employeeSnapshot=clone(employeeState.employee||{});
  const employeeName=[employeeSnapshot.firstName,employeeSnapshot.lastName].filter(Boolean).join(" ").trim();
  const padSessionUpdatedAt=new Date().toISOString();
  employeeState.padSessionUpdatedAt=padSessionUpdatedAt;
  shared.employeePadSessionsByEmployee[sessionKey]={
    inviteId:sessionKey,
    employee:employeeSnapshot,
    activeTables:(employeeState.activeTables||[]).map(session=>({...clone(session),employeeName})),
    completedOrders:(employeeState.completedOrders||[]).map(session=>({...clone(session),employeeName})),
    preferences:{
      scheduleViewMode:employeeState.scheduleViewMode==="team"?"team":"self",
      view:["home","reservations","schedule","requests","plan","service","more"].includes(employeeView)?employeeView:"home",
      selectedRoomId:String(selectedRoomId||"").slice(0,160),
      selectedCategoryId:String(selectedCategoryId||"").slice(0,160),
      selectedStockArea:String(selectedStockArea||"").slice(0,160),
      activeTableId:String(isForeignEmployeeSession()?"":activeSessionId||"").slice(0,160)
    },
    updatedAt:padSessionUpdatedAt
  };
  const employeeEntries=Object.values(shared.employeePadSessionsByEmployee).filter(entry=>entry&&typeof entry==="object");
  shared.employeePadSessions={
    employee:employeeEntries.length===1?clone(employeeEntries[0].employee||{}):null,
    activeTables:employeeEntries.flatMap(entry=>Array.isArray(entry.activeTables)?entry.activeTables:[]),
    completedOrders:employeeEntries.flatMap(entry=>Array.isArray(entry.completedOrders)?entry.completedOrders:[]),
    updatedAt:new Date().toISOString()
  };
  sharedActiveTables=Object.entries(shared.employeePadSessionsByEmployee).flatMap(([ownerId,entry])=>{
    if(!entry||typeof entry!=="object")return [];
    const owner=entry.employee||{};
    const ownerName=[owner.firstName,owner.lastName].filter(Boolean).join(" ").trim()||"Employé";
    return (Array.isArray(entry.activeTables)?entry.activeTables:[]).filter(session=>session&&session.id)
      .map(session=>({...clone(session),ownerInviteId:ownerId,employeeName:session.employeeName||ownerName}));
  });

  const serialized=JSON.stringify(shared);
  if(localStorage.getItem(ATLAS_SHARED_STORAGE_KEY)!==serialized){
    localStorage.setItem(ATLAS_SHARED_STORAGE_KEY,serialized);
  }
  if(window.AtlasCloud?.isReady())window.AtlasCloud.queueSave(shared);
}
function syncEmployeeSharedFromAtlas(seedIfMissing=true){
  if(!employeeState)return false;
  const viewingForeignTable=isForeignEmployeeSession();
  const foreignTableId=viewingForeignTable?activeSessionId:null;
  const foreignOwnerId=viewingForeignTable?activeSessionOwnerId:null;
  const foreignView=viewingForeignTable?employeeView:null;
  let shared=null;
  try{shared=JSON.parse(localStorage.getItem(ATLAS_SHARED_STORAGE_KEY)||"null");}catch(error){shared=null;}
  // Une remise à zéro du service change la génération cloud. Les tables encore
  // présentes dans sessionStorage appartiennent alors à l'ancien service et ne
  // doivent surtout pas être republiées quand l'entrée PAD est absente du cloud.
  const cloudServiceResetAt=String(shared?.serviceResetAt||"");
  let serviceGenerationChanged=false;
  if(cloudServiceResetAt&&employeeState.serviceResetAt!==cloudServiceResetAt){
    serviceGenerationChanged=true;
    employeeState.serviceResetAt=cloudServiceResetAt;
    employeeState.activeTables=[];
    employeeState.completedOrders=[];
    employeeState.padSessionUpdatedAt="";
    sharedActiveTables=[];
    activeSessionId=null;
    activeSessionOwnerId=null;
    activeSharedTable=null;
    if(foreignView)employeeView="home";
  }
  const fields=["stockAreas","stockCategories","stockProducts","stockMovements","productionScreens","stockMenus","optionGroups","floorPlans","floorPlanRooms","floorPlanConfigured","floorPlanTableStates","reservations","requests","restaurantPhone","employees","employeeSchedules","employeeTimeEntries"];
  sharedActiveTables=[];
  const sharedSessionMap=shared?.employeePadSessionsByEmployee;
  if(sharedSessionMap&&typeof sharedSessionMap==="object"&&!Array.isArray(sharedSessionMap)){
    Object.entries(sharedSessionMap).forEach(([ownerId,entry])=>{
      if(!entry||typeof entry!=="object")return;
      const owner=entry.employee||{};
      const ownerName=[owner.firstName,owner.lastName].filter(Boolean).join(" ").trim()||"Employé";
      (Array.isArray(entry.activeTables)?entry.activeTables:[]).forEach(session=>{
        if(!session||!session.id)return;
        sharedActiveTables.push({...clone(session),ownerInviteId:ownerId,employeeName:session.employeeName||ownerName});
      });
    });
  }
  if(activeSharedTable&&activeSessionOwnerId&&activeSessionOwnerId!==getEmployeeSessionStorageKey()){
    const latest=sharedActiveTables.find(table=>String(table.id)===String(activeSharedTable.id)&&String(table.ownerInviteId)===String(activeSessionOwnerId));
    if(latest)activeSharedTable=clone(latest);
    else{activeSharedTable=null;activeSessionOwnerId=null;activeSessionId=null;}
  }
  const ownInvitation=shared?.employeeInvitations?.[employeeState.inviteId];
  if(ownInvitation&&ownInvitation.type==="atlas-employee-demo"){
    employeeState.accessEnabled=ownInvitation.accessEnabled!==false;
    employeeState.accessGrantedBy=String(ownInvitation.accessUpdatedBy||"");
  }
  const hasShared=Boolean(shared&&fields.some(field=>Object.prototype.hasOwnProperty.call(shared,field)));
  const avatarKey=getEmployeeAvatarKey();
  if(avatarKey&&shared.employeeAvatars&&Object.prototype.hasOwnProperty.call(shared.employeeAvatars,avatarKey)){
    const remoteAvatar=shared.employeeAvatars[avatarKey];
    employeeState.avatarDataUrl=typeof remoteAvatar==="string"&&remoteAvatar.startsWith("data:image/")?remoteAvatar:"";
  }
  if(employeeState.accessEnabled===false&&!adminTableMode&&!adminPadHomeMode){
    employeeState.stockAreas=[];
    employeeState.stockCategories=[];
    employeeState.stockProducts=[];
    employeeState.productionScreens=[];
    employeeState.stockMenus=[];
    employeeState.optionGroups=[];
    employeeState.floorPlans={};
    employeeState.floorPlanRooms=[];
    employeeState.floorPlanConfigured=false;
    employeeState.floorPlanTableStates={};
    employeeState.requests=[];
    employeeState.activeTables=[];
    sharedActiveTables=[];
    employeeState.completedOrders=[];
    if(Array.isArray(shared?.reservations))employeeState.reservations=clone(shared.reservations);
    if(typeof shared?.restaurantPhone==="string")employeeState.restaurantPhone=shared.restaurantPhone;
    if(Array.isArray(shared?.employees))employeeState.teamEmployees=clone(shared.employees);
    if(shared?.employeeSchedules&&typeof shared.employeeSchedules==="object"&&!Array.isArray(shared.employeeSchedules))employeeState.employeeSchedules=clone(shared.employeeSchedules);
    if(Array.isArray(shared?.employeeTimeEntries))employeeState.employeeTimeEntries=padOwnTimeEntries(shared.employeeTimeEntries);
    activeSessionId=null;
    return true;
  }
  if(!hasShared){
    if(seedIfMissing)writeEmployeeSharedToAtlas();
    return false;
  }
  if(Array.isArray(shared.stockAreas))employeeState.stockAreas=clone(shared.stockAreas);
  if(Array.isArray(shared.stockCategories))employeeState.stockCategories=clone(shared.stockCategories);
  if(Array.isArray(shared.productionScreens))employeeState.productionScreens=clone(shared.productionScreens);
  if(Array.isArray(shared.stockMenus))employeeState.stockMenus=clone(shared.stockMenus);
  if(Array.isArray(shared.optionGroups))employeeState.optionGroups=clone(shared.optionGroups);
  else employeeState.optionGroups=[];
  if(Array.isArray(shared.stockMovements))employeeState.stockMovements=clone(shared.stockMovements);
  if(Array.isArray(shared.stockProducts)){
    const localProducts=Array.isArray(employeeState.stockProducts)?employeeState.stockProducts:[];
    const localById=new Map(localProducts.filter(item=>item&&item.id).map(item=>[String(item.id),item]));
    employeeState.stockProducts=shared.stockProducts.map(remote=>{
      const local=localById.get(String(remote?.id||""));
      const localAt=Date.parse(local?.updatedAt||"");
      const remoteAt=Date.parse(remote?.updatedAt||"");
      return local&&Number.isFinite(localAt)&&(!Number.isFinite(remoteAt)||localAt>remoteAt)?{...remote,...local}:clone(remote);
    });
  }
  if(shared.floorPlans&&typeof shared.floorPlans==="object")employeeState.floorPlans=clone(shared.floorPlans);
  if(Array.isArray(shared.floorPlanRooms))employeeState.floorPlanRooms=clone(shared.floorPlanRooms);
  if(Object.prototype.hasOwnProperty.call(shared,"floorPlanConfigured"))employeeState.floorPlanConfigured=Boolean(shared.floorPlanConfigured);
  if(shared.floorPlanTableStates&&typeof shared.floorPlanTableStates==="object")employeeState.floorPlanTableStates=clone(shared.floorPlanTableStates);
  if(Array.isArray(shared.reservations))employeeState.reservations=clone(shared.reservations);
  if(Array.isArray(shared.requests))employeeState.requests=clone(shared.requests);
  if(typeof shared.restaurantPhone==="string")employeeState.restaurantPhone=shared.restaurantPhone;
  if(Array.isArray(shared.employees))employeeState.teamEmployees=clone(shared.employees);
  if(shared.employeeSchedules&&typeof shared.employeeSchedules==="object"&&!Array.isArray(shared.employeeSchedules))employeeState.employeeSchedules=clone(shared.employeeSchedules);
  if(Array.isArray(shared.employeeTimeEntries))employeeState.employeeTimeEntries=padOwnTimeEntries(shared.employeeTimeEntries);
  const ownPadSession=shared.employeePadSessionsByEmployee?.[getEmployeeSessionStorageKey()];
  if(shared.employeePadSessionsByEmployee&&typeof shared.employeePadSessionsByEmployee==="object"){
    if(ownPadSession&&typeof ownPadSession==="object"){
      // PIN/lock metadata updates employeeState.updatedAt too; compare only
      // timestamps that represent actual Pad-session changes.
      const localUpdatedAt=Date.parse(employeeState.padSessionUpdatedAt||"");
      const remoteUpdatedAt=Date.parse(ownPadSession.updatedAt||"");
      const localIsNewer=Number.isFinite(localUpdatedAt)&&(!Number.isFinite(remoteUpdatedAt)||localUpdatedAt>remoteUpdatedAt);
      if(!localIsNewer){
        if(Array.isArray(ownPadSession.activeTables))employeeState.activeTables=clone(ownPadSession.activeTables);
        if(Array.isArray(ownPadSession.completedOrders))employeeState.completedOrders=clone(ownPadSession.completedOrders);
        if(ownPadSession.preferences&&typeof ownPadSession.preferences==="object"){
          const preferences=ownPadSession.preferences;
          employeeState.scheduleViewMode=preferences.scheduleViewMode==="team"?"team":"self";
          if(["home","reservations","schedule","requests","plan","service","more"].includes(preferences.view))employeeView=preferences.view;
          selectedRoomId=String(preferences.selectedRoomId||"");
          selectedCategoryId=String(preferences.selectedCategoryId||"");
          selectedStockArea=String(preferences.selectedStockArea||"");
          activeSessionId=String(preferences.activeTableId||"")||null;
        }
        employeeState.padSessionUpdatedAt=ownPadSession.updatedAt||"";
        employeeState.updatedAt=ownPadSession.updatedAt||employeeState.updatedAt||"";
      }else{
        // A cloud snapshot can arrive while a local order send is still being saved.
        // Keep the newer local table/cart state and re-publish it instead of restoring an old draft.
        writeEmployeeSharedToAtlas();
      }
    }else if(employeeState.padSessionUpdatedAt&&((employeeState.activeTables||[]).length||(employeeState.completedOrders||[]).length)){
      // Preserve a locally created session only when it has its own explicit
      // session timestamp and has not yet reached the cloud.
      writeEmployeeSharedToAtlas();
    }else{
      employeeState.activeTables=[];
      employeeState.completedOrders=[];
      employeeState.padSessionUpdatedAt="";
    }
  }else if(shared.employeePadSessions&&typeof shared.employeePadSessions==="object"){
    // Compatibility with the original single-pad local data format.
    if(Array.isArray(shared.employeePadSessions.activeTables))employeeState.activeTables=clone(shared.employeePadSessions.activeTables);
    if(Array.isArray(shared.employeePadSessions.completedOrders))employeeState.completedOrders=clone(shared.employeePadSessions.completedOrders);
  }
  if(viewingForeignTable&&activeSharedTable){
    activeSessionId=foreignTableId;activeSessionOwnerId=foreignOwnerId;
    if(foreignView)employeeView=foreignView;
  }
  if(activeSessionId&&!employeeState.activeTables.some(session=>session.id===activeSessionId)&&!isForeignEmployeeSession())activeSessionId=null;
  if(serviceGenerationChanged){
    try{sessionStorage.setItem(EMPLOYEE_DEMO_KEY,JSON.stringify(employeeState));}
    catch(error){console.warn("Impossible de mémoriser la remise à zéro du service sur ce PAD :",error);}
  }
  return true;
}
function migrateLegacyDraftStockFlags(){
  if(!employeeState||!Array.isArray(employeeState.activeTables))return false;
  let changed=false;
  employeeState.activeTables.forEach(session=>{
    (session.items||[]).forEach(line=>{
      // Before explicit sending was introduced, adding an item already deducted it.
      if(typeof line.stockDeducted!=="boolean"){
        line.stockDeducted=true;
        changed=true;
      }
      if(!Number.isFinite(Number(line.optionStockDeductedQuantity))){
        line.optionStockDeductedQuantity=line.stockDeducted===true&&(line.options||[]).some(option=>option.stockProductId)
          ?Math.max(0,Number(line.quantity)||0):0;
        changed=true;
      }
    });
  });
  return changed;
}
function isForeignEmployeeSession(session=activeSharedTable){
  const isActive=Boolean(session&&String(session.id)===String(activeSessionId));
  if(adminTableMode&&isActive&&String(session.id)===String(adminTableMode))return true;
  return Boolean(isActive&&session&&activeSessionOwnerId&&activeSessionOwnerId!==getEmployeeSessionStorageKey());
}
function getEmployeeSessionById(sessionId){
  if(activeSharedTable&&String(activeSharedTable.id)===String(sessionId)&&(isForeignEmployeeSession(activeSharedTable)||(adminTableMode&&String(sessionId)===String(adminTableMode))))return activeSharedTable;
  return (employeeState?.activeTables||[]).find(session=>String(session.id)===String(sessionId))||null;
}
function getCurrentEmployeeSession(){
  return getEmployeeSessionById(activeSessionId);
}
function queueSharedEmployeeTableSave(mode="save",tableSnapshot=activeSharedTable){
  if(!tableSnapshot||!activeSessionOwnerId||(!adminTableMode&&activeSessionOwnerId===getEmployeeSessionStorageKey()))return Promise.resolve(true);
  const ownerId=String(activeSessionOwnerId);
  const snapshot=clone(tableSnapshot);
  const task=sharedTableSaveQueue.catch(()=>{}).then(async()=>{
    if(!window.AtlasCloud?.isReady()||!window.AtlasCloud?.updateEmployeeTable)throw new Error("La synchronisation des tables partagées n'est pas disponible.");
    if(adminTableMode){
      const sharedKey=ATLAS_SHARED_STORAGE_KEY;
      let sharedState={};
      try{sharedState=JSON.parse(localStorage.getItem(sharedKey)||"{}")||{};}catch(error){sharedState={};}
      if(!sharedState.employeePadSessionsByEmployee||typeof sharedState.employeePadSessionsByEmployee!=="object"||Array.isArray(sharedState.employeePadSessionsByEmployee)){
        sharedState.employeePadSessionsByEmployee={};
      }
      const ownerEntry=sharedState.employeePadSessionsByEmployee[ownerId];
      if(!ownerEntry||!Array.isArray(ownerEntry.activeTables))throw new Error("La table n'existe plus dans les tables ouvertes du propriétaire. Actualise Admin.");
      const tableIndex=ownerEntry.activeTables.findIndex(item=>String(item.id)===String(snapshot.id));
      if(tableIndex<0)throw new Error("La table a déjà été clôturée ou modifiée ailleurs. Actualise Admin.");
      if(mode==="close"){
        const closed={...clone(snapshot),closedAt:new Date().toISOString(),revenue:Number(snapshot.revenue)||0};
        ownerEntry.activeTables.splice(tableIndex,1);
        ownerEntry.completedOrders=Array.isArray(ownerEntry.completedOrders)?ownerEntry.completedOrders:[];
        ownerEntry.completedOrders.unshift(closed);
      }else if(mode==="dismiss"){
        ownerEntry.activeTables.splice(tableIndex,1);
      }else{
        ownerEntry.activeTables[tableIndex]=clone(snapshot);
      }
      if(mode!=="save"&&sharedState.activeTableLocks&&typeof sharedState.activeTableLocks==="object"){
        Object.entries(sharedState.activeTableLocks).forEach(([key,lock])=>{
          if(!lock||typeof lock!=="object")return;
          const sameOwner=String(lock.ownerInviteId||"")===ownerId;
          const sameSession=String(lock.sessionId||"")===String(snapshot.id);
          const sameFloor=Boolean(snapshot.floorTableId)&&String(lock.floorTableId||"")===String(snapshot.floorTableId);
          const sameName=String(lock.tableName||"").trim().toLocaleLowerCase("fr-FR")===String(snapshot.tableName||"").trim().toLocaleLowerCase("fr-FR");
          if(sameSession||sameFloor||sameName)delete sharedState.activeTableLocks[key];
        });
      }
      ownerEntry.updatedAt=new Date().toISOString();
      sharedState.employeePadSessionsByEmployee[ownerId]=ownerEntry;
      const entries=Object.values(sharedState.employeePadSessionsByEmployee).filter(entry=>entry&&typeof entry==="object");
      sharedState.employeePadSessions={
        employee:entries.length===1?clone(entries[0].employee||{}):null,
        activeTables:entries.flatMap(entry=>Array.isArray(entry.activeTables)?entry.activeTables:[]),
        completedOrders:entries.flatMap(entry=>Array.isArray(entry.completedOrders)?entry.completedOrders:[]),
        updatedAt:new Date().toISOString()
      };
      localStorage.setItem(sharedKey,JSON.stringify(sharedState));
      window.AtlasCloud.queueSave(sharedState);
      const adminSaved=await window.AtlasCloud.flush();
      if(!adminSaved)throw new Error("La clôture de la table n'a pas été confirmée par le cloud administrateur.");
      syncEmployeeSharedFromAtlas(false);
      return true;
    }
    const pendingSaved=await window.AtlasCloud.flush();
    if(!pendingSaved)throw new Error("La dernière modification n'a pas été confirmée par le cloud. Réessaie.");
    const result=await window.AtlasCloud.updateEmployeeTable(ownerId,snapshot,mode);
    if(!result.saved)throw new Error("La modification de la table n'a pas été confirmée par le cloud.");
    if(result.payload)syncEmployeeSharedFromAtlas(false);
    if(mode==="save"&&activeSharedTable&&String(activeSharedTable.id)===String(snapshot.id)){
      const refreshed=sharedActiveTables.find(table=>String(table.id)===String(snapshot.id)&&String(table.ownerInviteId)===ownerId);
      if(refreshed)activeSharedTable=clone(refreshed);
      else activeSharedTable=snapshot;
    }
    return true;
  }).catch(error=>{
    console.error("Modification de table partagée impossible:",error);
    showToast(error.message||"Impossible d'enregistrer la table partagée.");
    return false;
  });
  sharedTableSaveQueue=task;
  return task;
}
function saveEmployeeState(options={}){
  if(!employeeState)return false;
  try{
    employeeState.updatedAt=new Date().toISOString();
    if(activeSessionId){
      const activeSession=getCurrentEmployeeSession();
      if(activeSession)activeSession.updatedAt=employeeState.updatedAt;
    }
    if(options.syncShared!==false)writeEmployeeSharedToAtlas({serviceOrder:options.serviceOrder});
    sessionStorage.setItem(EMPLOYEE_DEMO_KEY,JSON.stringify(employeeState));
    if(isForeignEmployeeSession()&&options.syncShared!==false&&options.syncForeignTable!==false){
      queueSharedEmployeeTableSave(options.sharedTableMode||"save",activeSharedTable);
    }
    if(options.flush&&window.AtlasCloud?.isReady()){
      window.AtlasCloud.flush().catch(error=>console.warn("Sauvegarde immédiate du PAD impossible :",error));
    }
    return true;
  }catch(error){
    showToast("Impossible de sauvegarder les données sur cet appareil.");
    return false;
  }
}
async function saveEmployeeStateAndFlush(options={}){
  const saved=saveEmployeeState({...options,flush:false});
  if(!saved)return false;
  if(!window.AtlasCloud?.isReady())return true;
  try{return (await window.AtlasCloud.flush())===true;}
  catch(error){console.warn("Confirmation de sauvegarde PAD impossible :",error);return false;}
}
async function persistEmployeeSessionMutation(session,mutate){
  if(!session||typeof mutate!=="function"||!employeeState)return false;
  const foreign=isForeignEmployeeSession(session);
  const previousState=clone(employeeState);
  const previousSession=clone(session);
  let previousSharedRaw=null;
  try{previousSharedRaw=localStorage.getItem(ATLAS_SHARED_STORAGE_KEY);}catch(error){}
  const persist=async()=>{
    if(!saveEmployeeState({flush:false,syncForeignTable:false}))return false;
    if(foreign)return await queueSharedEmployeeTableSave("save",activeSharedTable||session);
    if(!window.AtlasCloud?.isReady())return true;
    return (await window.AtlasCloud.flush())===true;
  };
  try{
    mutate();
    if(await persist())return true;
    throw new Error("La synchronisation n'a pas été confirmée.");
  }catch(error){
    employeeState=previousState;
    if(foreign){
      try{Object.keys(session).forEach(key=>delete session[key]);Object.assign(session,previousSession);activeSharedTable=session;}catch(rollbackError){}
    }
    try{if(previousSharedRaw===null)localStorage.removeItem(ATLAS_SHARED_STORAGE_KEY);else localStorage.setItem(ATLAS_SHARED_STORAGE_KEY,previousSharedRaw);}catch(rollbackError){}
    try{await persist();}catch(rollbackError){console.warn("Restauration de la modification PAD non confirmée :",rollbackError);}
    console.warn("Modification PAD non enregistrée :",error);
    return false;
  }
}
function parseInvite(){
  try{
    const parameters=new URLSearchParams(location.hash.slice(1));
    const shortInviteId=parameters.get("i");
    if(shortInviteId){
      if(!/^[A-Za-z0-9_-]{20,32}$/.test(shortInviteId))return null;
      return {shortInviteId};
    }
    const token=parameters.get("invite");
    if(!token)return null;
    let base64=token.replace(/-/g,"+").replace(/_/g,"/");
    while(base64.length%4)base64+="=";
    const binary=atob(base64);
    const bytes=Uint8Array.from(binary,c=>c.charCodeAt(0));
    const payload=JSON.parse(new TextDecoder().decode(bytes));
    if(payload.type!=="atlas-employee-demo"||payload.version!==1||!payload.employee||!payload.inviteId)return null;
    return payload;
  }catch(error){return null;}
}
function importInvitation(payload){
  try{
    const previous=JSON.parse(sessionStorage.getItem(EMPLOYEE_DEMO_KEY)||"null");
    if(previous&&previous.inviteId===payload.inviteId){
      employeeState=previous;
      return;
    }
  }catch(error){}
  const snap=payload.snapshot||{};
  employeeState={
    inviteId:payload.inviteId||"",
    employee:payload.employee,
    accessEnabled:payload.accessEnabled!==false,
    accessGrantedBy:String(payload.accessUpdatedBy||""),
    avatarDataUrl:"",
    restaurantName:payload.restaurantName||"Le restaurant",
    createdAt:payload.createdAt||new Date().toISOString(),
    managerPinHash:typeof snap.managerPinHash==="string"?snap.managerPinHash:"",
    stockAreas:Array.isArray(snap.stockAreas)?clone(snap.stockAreas):[],
    stockCategories:Array.isArray(snap.stockCategories)?clone(snap.stockCategories):[],
    stockProducts:Array.isArray(snap.stockProducts)?clone(snap.stockProducts):[],
    stockMovements:Array.isArray(snap.stockMovements)?clone(snap.stockMovements):[],
    productionScreens:Array.isArray(snap.productionScreens)?clone(snap.productionScreens):[],
    stockMenus:Array.isArray(snap.stockMenus)?clone(snap.stockMenus):[],
    floorPlans:snap.floorPlans&&typeof snap.floorPlans==="object"?clone(snap.floorPlans):{},
    floorPlanRooms:Array.isArray(snap.floorPlanRooms)?clone(snap.floorPlanRooms):[],
    floorPlanConfigured:Boolean(snap.floorPlanConfigured),
    floorPlanTableStates:snap.floorPlanTableStates&&typeof snap.floorPlanTableStates==="object"?clone(snap.floorPlanTableStates):{},
    reservations:Array.isArray(snap.reservations)?clone(snap.reservations):[],
    requests:Array.isArray(snap.requests)?clone(snap.requests):[],
    restaurantPhone:snap.restaurantPhone||"",
    teamEmployees:Array.isArray(snap.employees)?clone(snap.employees):[],
    employeeSchedules:snap.employeeSchedules&&typeof snap.employeeSchedules==="object"?clone(snap.employeeSchedules):{},
    employeeTimeEntries:padOwnTimeEntries(snap.employeeTimeEntries),
    scheduleViewMode:"self",
    activeTables:[],
    completedOrders:[],
    pinHash:"",
    isLocked:false,
    padSessionUpdatedAt:""
  };
  saveEmployeeState({syncShared:false});
  // Ne pas effacer le lien d'invitation ici : AtlasCloud doit encore lire
  // son identifiant avant de charger le PIN et les données de cet employé.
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
function getEmployeeAvatarKey(){
  const name=[employeeState?.employee?.firstName,employeeState?.employee?.lastName].filter(Boolean).join(" ").trim();
  return name.toLocaleLowerCase("fr-FR").normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/\s+/g," ");
}
function getEmployeeSessionStorageKey(){
  return String(employeeState?.inviteId||getEmployeeAvatarKey()||"employee");
}
function getEmployeeInitials(){
  const first=String(employeeState?.employee?.firstName||"").trim();
  const last=String(employeeState?.employee?.lastName||"").trim();
  return ((first[0]||"")+(last[0]||"")).toLocaleUpperCase("fr-FR")||"A";
}
function applyEmployeeAvatar(element){
  if(!element)return;
  const photo=employeeState?.avatarDataUrl||"";
  element.textContent=photo?"":getEmployeeInitials();
  element.style.backgroundImage=photo?'url("'+photo+'")':"";
  element.classList.toggle("has-photo",Boolean(photo));
  element.setAttribute("aria-label","Photo de profil de "+getEmployeeInitials());
}
function refreshEmployeeAvatars(){
  ["setupAvatar","lockAvatar","offDutyAvatar","headerEmployeeAvatar","profileAvatarPreview"].forEach(id=>applyEmployeeAvatar(byId(id)));
}
function showAuthScreen(which){
  byId("invalidInvite").hidden=which!=="invalid";
  if(byId("kioskScreen"))byId("kioskScreen").hidden=which!=="kiosk";
  byId("setupScreen").hidden=which!=="setup";
  byId("lockScreen").hidden=which!=="lock";
  if(byId("offDutyScreen"))byId("offDutyScreen").hidden=which!=="offDuty";
  byId("employeeApp").hidden=which!=="app";
  if(which==="offDuty"&&employeeState){
    const firstName=String(employeeState.employee?.firstName||"").trim();
    const fullName=[firstName,employeeState.employee?.lastName||""].filter(Boolean).join(" ").trim();
    const role=String(employeeState.employee?.role||"").trim();
    const welcome=byId("offDutyWelcome");
    const identity=byId("offDutyIdentity");
    if(welcome)welcome.textContent=firstName?"Bonjour "+firstName+" !":"Bonjour !";
    if(identity)identity.textContent=[fullName,role].filter(Boolean).join(" · ");
  }
  refreshEmployeeAvatars();
}
function bindKioskPinForm(){
  const form=byId("kioskPinForm");
  if(!form||form.dataset.bound)return;
  form.dataset.bound="true";
  form.addEventListener("submit",handleKioskPinSubmit);
  const oldSubmit=form.querySelector('button[type="submit"]');
  if(oldSubmit)oldSubmit.remove();
  const pinInput=byId("kioskPin");
  if(pinInput){
    pinInput.setAttribute("inputmode","numeric");
    pinInput.setAttribute("autocomplete","off");
    pinInput.addEventListener("input",handleKioskPinSubmit);
  }
}
function showEmployeePinGate(){
  if(employeeKioskRestaurantId){
    const pinInput=byId("kioskPin");
    if(pinInput){pinInput.value="";pinInput.disabled=false;}
    showAuthScreen("kiosk");
    bindKioskPinForm();
  }else{
    showAuthScreen("lock");
  }
}
function handleProfilePhotoChange(event){
  const input=event.currentTarget;
  const file=input.files&&input.files[0];
  if(!file)return;
  input.value="";
  if(!file.type.startsWith("image/")){showToast("Choisis un fichier image.");return;}
  if(file.size>15*1024*1024){showToast("La photo est trop lourde. Choisis une image de moins de 15 Mo.");return;}

  const reader=new FileReader();
  reader.onerror=()=>showToast("Impossible de lire cette photo.");
  reader.onload=()=>{
    const image=new Image();
    image.onerror=()=>showToast("Format non pris en charge. Essaie une photo JPG ou PNG.");
    image.onload=()=>{
      const maxSize=640;
      const scale=Math.min(1,maxSize/Math.max(image.naturalWidth,image.naturalHeight));
      const canvas=document.createElement("canvas");
      canvas.width=Math.max(1,Math.round(image.naturalWidth*scale));
      canvas.height=Math.max(1,Math.round(image.naturalHeight*scale));
      const context=canvas.getContext("2d");
      if(!context){showToast("Impossible de préparer cette photo.");return;}
      context.drawImage(image,0,0,canvas.width,canvas.height);
      const photo=canvas.toDataURL("image/jpeg",0.78);
      if(photo.length>650000){showToast("Cette photo reste trop lourde. Essaie une image plus petite.");return;}
      const previous=employeeState.avatarDataUrl||"";
      employeeState.avatarDataUrl=photo;
      if(!saveEmployeeState()){
        employeeState.avatarDataUrl=previous;
        return;
      }
      refreshEmployeeAvatars();
      if(employeeView==="more"&&!byId("employeeApp").hidden)showEmployeeView("more");
      showToast("Photo de profil mise à jour.");
    };
    image.src=String(reader.result||"");
  };
  reader.readAsDataURL(file);
}
function removeProfilePhoto(){
  if(!employeeState?.avatarDataUrl)return;
  if(!confirm("Supprimer la photo de profil ?"))return;
  const previous=employeeState.avatarDataUrl;
  employeeState.avatarDataUrl="";
  if(!saveEmployeeState({avatarRemoved:true})){
    employeeState.avatarDataUrl=previous;
    return;
  }
  refreshEmployeeAvatars();
  showEmployeeView("more");
  showToast("Photo de profil supprimée.");
}
async function initializeEmployee(){
  // Le lien commun ouvre toujours le sas PIN, sans reprendre l'identité du dernier compte utilisé.
  const routeParams=new URLSearchParams(location.hash.slice(1));
  const kioskId=routeParams.get("kiosk")||"";
  if(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(kioskId)){
    employeeKioskRestaurantId=kioskId;
    // Le lien PAD partagé doit afficher immédiatement son écran PIN collaborateur.
    // Ne jamais laisser apparaître l'ancien écran personnel « Espace sécurisé »
    // pendant l'initialisation asynchrone du cloud.
    showAuthScreen("kiosk");
    let verified={};try{verified=JSON.parse(sessionStorage.getItem("atlasKioskVerifiedInviteIdV1")||"{}")||{};}catch(error){}
    const storedInviteId=sessionStorage.getItem("atlasEmployeeAccessTokenV1")||"";
    if(verified.inviteId!==storedInviteId||verified.restaurantId!==kioskId){
      try{
        const kioskResult=await window.AtlasCloud?.initialize();
        if(kioskResult?.employeeKiosk){
          showAuthScreen("kiosk");
          bindKioskPinForm();
          return;
        }
        if(kioskResult?.redirecting)return;
      }catch(error){
        showAuthScreen("kiosk");
        const message=byId("kioskPinError");
        if(message)message.textContent=error.message||"Connexion impossible. Réessaie.";
        return;
      }
    }
  }
  // Chaque compte est chargé après validation du PIN dans le cloud.
  const invitation=parseInvite();
  const shortInviteId=invitation?.shortInviteId||"";
  if(invitation&&!shortInviteId)importInvitation(invitation);

  if(shortInviteId){
    try{
      const previous=JSON.parse(sessionStorage.getItem(EMPLOYEE_DEMO_KEY)||"null");
      if(previous&&previous.inviteId===shortInviteId)employeeState=previous;
    }catch(error){employeeState=null;}
  }else if(!employeeState){
    try{employeeState=JSON.parse(sessionStorage.getItem(EMPLOYEE_DEMO_KEY)||"null");}catch(error){employeeState=null;}
  }

  if(window.AtlasCloud){
    try{
      const cloudResult=await window.AtlasCloud.initialize();
      if(cloudResult?.revoked){showAuthScreen("invalid");return;}
      if(!cloudResult?.ready){
        if(adminTableMode||adminPadHomeMode)showAdminEmbedDiagnostic("initialisation cloud",JSON.stringify({ready:cloudResult?.ready,revoked:cloudResult?.revoked,employeePad:cloudResult?.employeePad,employeeKiosk:cloudResult?.employeeKiosk,redirecting:cloudResult?.redirecting,inviteId:cloudResult?.inviteId,restaurantId:cloudResult?.restaurantId}));
        return;
      }
      if(cloudResult.employeePad){
        employeeCloudPinConfigured=cloudResult.hasPin===true;
        employeeKioskRestaurantId=String(cloudResult.restaurantId||employeeKioskRestaurantId||"");
        const activeInviteId=shortInviteId||cloudResult.inviteId||"";
        const sharedState=window.AtlasCloud.getState?.()||{};
        const cloudInvitation=sharedState.employeeInvitations?.[activeInviteId];
        if(!cloudInvitation||cloudInvitation.type!=="atlas-employee-demo"||cloudInvitation.version!==1||cloudInvitation.inviteId!==activeInviteId||!cloudInvitation.employee){
          showAuthScreen("invalid");
          return;
        }
        const currentRouteParams=new URLSearchParams(location.hash.slice(1));
        if(cloudResult.hasPin&&employeeKioskRestaurantId&&!currentRouteParams.has("kiosk")){
          // Tous les accès employés déjà configurés doivent passer par le lien PAD
          // commun : le PIN d'équipe (écran collaborateur) remplace l'ancien
          // verrou personnel « Espace sécurisé », y compris quand Safari restaure
          // un ancien ticket d'employé depuis sessionStorage.
          try{
            sessionStorage.removeItem("atlasEmployeeAccessTokenV1");
            sessionStorage.removeItem("atlasKioskVerifiedInviteIdV1");
            sessionStorage.removeItem("atlasKioskUnlockV1");
          }catch(storageError){}
          const kioskMarker=Date.now().toString(36);
          location.replace(location.pathname+"?pad=145&kioskEntry="+kioskMarker+"#kiosk="+encodeURIComponent(employeeKioskRestaurantId));
          return;
        }
        const resetAt=String(cloudInvitation.pinResetAt||"");
        if(resetAt&&employeeState?.pinResetAt!==resetAt){
          employeeState=employeeState||{};
          employeeState.pinHash="";
          employeeState.isLocked=false;
          employeeCloudPinConfigured=false;
          employeeState.pinResetAt=resetAt;
          try{sessionStorage.removeItem("atlasKioskUnlockV1");}catch(storageError){}
          try{sessionStorage.removeItem("atlasKioskUnlockV1");}catch(storageError){}
          saveEmployeeState({syncShared:false});
        }
        if(!employeeState||employeeState.inviteId!==activeInviteId)importInvitation(cloudInvitation);
        try{sessionStorage.removeItem("atlasKioskUnlockV1");}catch(error){}
        employeeState.managerPinHash="";
        if(employeeState.pinHash&&window.AtlasCloud.registerEmployeePinHash){
          try{await window.AtlasCloud.registerEmployeePinHash(employeeState.pinHash);}
          catch(error){console.warn("Enregistrement du code de pointage impossible :",error);}
        }
        saveEmployeeState({syncShared:false});
        try{const kioskHash=new URLSearchParams(location.hash.slice(1)).get("kiosk");history.replaceState(null,"",location.pathname+location.search+(kioskHash?"#kiosk="+encodeURIComponent(kioskHash):""));}catch(error){}
      }
      window.AtlasCloud.onState((cloudPayload,meta={})=>{
        // A successful echo of our own save can contain an older in-flight
        // table snapshot than the latest local cart. Keep the local session;
        // genuine remote updates and conflicts are still applied below.
        if(meta.source==="saved")return;
        const wasEnabled=employeeState?.accessEnabled!==false;
        // Utiliser directement l'état reçu du cloud : le PAD peut être resté
        // sur l'écran hors service après un pointage départ.
        const cloudInvitation=cloudPayload?.employeeInvitations?.[employeeState?.inviteId];
        if(cloudInvitation&&cloudInvitation.type==="atlas-employee-demo"){
          employeeState.accessEnabled=cloudInvitation.accessEnabled!==false;
          employeeState.accessGrantedBy=String(cloudInvitation.accessUpdatedBy||"");
        }
        const resetAt=String(cloudInvitation?.pinResetAt||"");
        if(resetAt&&employeeState?.pinResetAt!==resetAt){
          employeeState.pinHash="";
          employeeState.isLocked=false;
          employeeCloudPinConfigured=false;
          employeeState.pinResetAt=resetAt;
          managerAdminMode=false;
          saveEmployeeState({syncShared:false});
          byId("newPin").value="";byId("confirmPin").value="";byId("pinSetupError").textContent="";
          byId("setupWelcome").textContent="Bonjour "+employeeState.employee.firstName+" !";
          byId("setupRestaurant").textContent="Ton responsable a réinitialisé ton code. Crée un nouveau PIN à 4 chiffres.";
          showAuthScreen("setup");
          return;
        }
        syncEmployeeSharedFromAtlas(false);
        const isEnabled=employeeState?.accessEnabled!==false;
        if(wasEnabled&&!isEnabled){
          managerAdminMode=false;
          saveEmployeeState({syncShared:false});
          showAuthScreen("offDuty");
          return;
        }
        if(!wasEnabled&&isEnabled){
          managerAdminMode=false;
          if(employeeState.pinHash){
            employeeState.isLocked=true;
            saveEmployeeState({syncShared:false});
            byId("lockWelcome").textContent="Bonjour "+employeeState.employee.firstName+" !";
            byId("unlockPin").value="";
            showEmployeePinGate();
          }else{
            byId("setupWelcome").textContent="Bienvenue "+employeeState.employee.firstName+" !";
            byId("setupRestaurant").textContent="Tu rejoins l'équipe de "+employeeState.restaurantName+" en tant que "+employeeState.employee.role+".";
            showAuthScreen("setup");
          }
          return;
        }
        if(employeeState?.accessEnabled===false){
          if(!byId("employeeApp").hidden)showEmployeeView("reservations");
          return;
        }
        if(!byId("employeeApp").hidden&&!employeeState.isLocked){
          if(activeSessionId&&!employeeState.activeTables.some(session=>session.id===activeSessionId)&&!isForeignEmployeeSession())activeSessionId=null;
          showEmployeeView(employeeView);
        }
      });
      window.addEventListener("atlascloud:revoked",()=>{
        managerAdminMode=false;
        showAuthScreen("invalid");
      });
      window.AtlasCloud.onConflict(detail=>{
        console.warn("Conflit de synchronisation du pad :",detail);
        showToast(detail?.message||"Les données du cloud ont changé. Vérifie la table avant de continuer.");
      });
    }catch(error){
      console.error("Connexion cloud du pad impossible :",error);
      if(adminTableMode||adminPadHomeMode){showAdminEmbedDiagnostic("connexion cloud",error);return;}
      alert("Connexion cloud Atlas impossible : "+(error.message||"Erreur inconnue")+". Réactualise la page.");
      return;
    }
  }else if(shortInviteId){
    showAuthScreen("invalid");
    return;
  }
  if(!employeeState){
    try{employeeState=JSON.parse(sessionStorage.getItem(EMPLOYEE_DEMO_KEY)||"null");}catch(error){employeeState=null;}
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
    saveEmployeeState({syncShared:false});
  }
  // Les données de gestion présentes dans Atlas priment sur la copie initiale du lien.
  // L'accueil Admin doit toujours pouvoir consulter les tables, même si le compte
  // employé servant de contexte est momentanément hors service.
  if(adminPadHomeMode)employeeState.accessEnabled=true;
  syncEmployeeSharedFromAtlas(true);
  if(adminPadHomeMode){
    // Admin affiche le même accueil que le PAD, en mode "Toutes les tables".
    employeeState.accessEnabled=true;
    employeeState.isLocked=false;
    activeSessionId=null;activeSessionOwnerId="";activeSharedTable=null;
    homeTableFilter="all";
    showEmployeeApp();
    homeTableFilter="all";
    showEmployeeView("home");
    return;
  }
  if(adminTableMode){
    employeeState.accessEnabled=true;
    employeeState.isLocked=false;
    const adminSession=sharedActiveTables.find(session=>String(session.id)===adminTableMode)
      ||(employeeState.activeTables||[]).find(session=>String(session.id)===adminTableMode);
    if(!adminSession){showAdminEmbedDiagnostic("récupération de la table",JSON.stringify({requestedTableId:adminTableMode,ownerCandidate:adminEmbedOwnerCandidate,loadedTableIds:sharedActiveTables.map(session=>({id:session.id,ownerInviteId:session.ownerInviteId})),ownTableIds:(employeeState.activeTables||[]).map(session=>session.id)}));return;}
    const resolvedAdminOwnerId=String(adminSession.ownerInviteId||adminSession.employeeSessionKey||adminEmbedOwnerCandidate||getEmployeeSessionStorageKey());
    activeSessionOwnerId=resolvedAdminOwnerId;
    activeSharedTable=clone({...adminSession,ownerInviteId:resolvedAdminOwnerId});
    activeSessionId=adminSession.id;
    selectedStockArea=null;selectedCategoryId=null;employeeView="service";
    showEmployeeApp();showEmployeeView("service");
    return;
  }
  if(employeeState.accessEnabled!==false)writeEmployeeSharedToAtlas();
  else saveEmployeeState({syncShared:false});
  if(employeeState.accessEnabled!==false&&migrateLegacyDraftStockFlags())saveEmployeeState();
  // À chaque ouverture/rechargement : revenir à l'accueil, filtre « Mes tables »,
  // et demander le PIN si un code existe déjà.
  employeeView="home";
  homeTableFilter="mine";
  let kioskVerification={};try{kioskVerification=JSON.parse(sessionStorage.getItem("atlasKioskVerifiedInviteIdV1")||"{}")||{};}catch(error){}
  const kioskAuthenticated=kioskVerification.inviteId===employeeState.inviteId&&kioskVerification.restaurantId===employeeKioskRestaurantId;
  if(kioskAuthenticated){
    sessionStorage.removeItem("atlasKioskVerifiedInviteIdV1");
  }
  if(employeeState.accessEnabled===false){
    showAuthScreen("offDuty");
  }else if(kioskAuthenticated){
    showEmployeeApp();
    showToast("Bonjour "+(employeeState.employee?.firstName||"")+" !");
  }else if(employeeKioskRestaurantId&&!shortInviteId){
    // Sur le lien commun, le seul sas autorisé est l'écran collaborateur (photo 2).
    // L'écran personnel « Espace sécurisé » ne doit jamais être utilisé ici.
    showAuthScreen("kiosk");
    bindKioskPinForm();
  }else if(employeeCloudPinConfigured||employeeState.pinHash){
    byId("lockWelcome").textContent="Bonjour "+employeeState.employee.firstName+" !";
    byId("unlockPin").value="";
    showEmployeePinGate();
  }else{
    byId("setupWelcome").textContent="Bienvenue "+employeeState.employee.firstName+" !";
    byId("setupRestaurant").textContent="Tu rejoins l'équipe de "+employeeState.restaurantName+" en tant que "+employeeState.employee.role+".";

    showAuthScreen("setup");
  }
  byId("offDutyReservationsButton")?.addEventListener("click",()=>{
    if(employeeState?.accessEnabled===false){
      showEmployeeApp();
      showEmployeeView("reservations");
    }
  });
  byId("offDutyScheduleButton")?.addEventListener("click",()=>{
    if(employeeState?.accessEnabled===false){
      showEmployeeApp();
      showEmployeeView("schedule");
    }
  });
  byId("pinSetupForm").addEventListener("submit",createEmployeePin);
  byId("pinUnlockForm").addEventListener("submit",event=>event.preventDefault());
  byId("unlockPin").addEventListener("input",handleAutomaticUnlockInput);
  byId("lockButton")?.addEventListener("click",lockEmployee);
  byId("setupPhotoButton").addEventListener("click",()=>byId("setupPhotoInput").click());
  byId("setupPhotoInput").addEventListener("change",handleProfilePhotoChange);
  document.querySelectorAll(".employee-nav button").forEach(button=>{
    button.addEventListener("click",()=>{
      showEmployeeView(button.dataset.view);
      saveEmployeeState();
    });
  });
}
let employeePinSetupInProgress=false;
async function createEmployeePin(event){
  event.preventDefault();
  if(employeePinSetupInProgress)return;
  const pin=String(byId("newPin")?.value||"").replace(/[^0-9]/g,"").slice(0,4);
  const confirmPin=String(byId("confirmPin")?.value||"").replace(/[^0-9]/g,"").slice(0,4);
  const error=byId("pinSetupError");
  const submitButton=byId("pinSetupForm")?.querySelector('button[type="submit"]');
  if(error)error.textContent="";
  if(pin.length!==4){if(error)error.textContent="Le code doit contenir exactement 4 chiffres.";byId("newPin")?.focus();return;}
  if(confirmPin.length!==4){if(error)error.textContent="Confirme ton code avec 4 chiffres.";byId("confirmPin")?.focus();return;}
  if(pin!==confirmPin){if(error)error.textContent="Les deux codes ne correspondent pas.";byId("confirmPin")?.focus();return;}
  employeePinSetupInProgress=true;
  if(submitButton){submitButton.disabled=true;submitButton.textContent="Enregistrement du code…";}
  try{
    const pinHash=await hashPin(pin);
    if(!/^[a-f0-9]{64}$/i.test(pinHash))throw new Error("Impossible de sécuriser le code sur cet appareil. Mets Safari à jour puis réessaie.");
    if(!window.AtlasCloud?.registerEmployeePinHash)throw new Error("La connexion sécurisée au cloud n'est pas disponible. Actualise la page puis réessaie.");
    const result=await window.AtlasCloud.registerEmployeePinHash(pinHash);
    if(!result?.saved)throw new Error("Le cloud n'a pas confirmé l'enregistrement du code. Réessaie.");
    employeeCloudPinConfigured=true;
    employeeState.pinHash=pinHash;
    employeeState.isLocked=true;
    saveEmployeeState({syncShared:false});
    employeeKioskRestaurantId=employeeKioskRestaurantId||window.AtlasCloud?.getEmployeeRestaurantId?.()||"";
    const setupScreen=byId("setupScreen");
    const setupForm=byId("pinSetupForm");
    let successCard=byId("pinSetupSuccess");
    if(!successCard&&setupScreen){
      successCard=document.createElement("div");
      successCard.id="pinSetupSuccess";successCard.className="auth-card";
      const logo=document.createElement("div");logo.className="employee-logo";logo.textContent="A";
      const eyebrow=document.createElement("p");eyebrow.className="eyebrow";eyebrow.textContent="ATLAS · PREMIÈRE CONNEXION";
      const title=document.createElement("h1");title.textContent="Ton code est créé !";
      const description=document.createElement("p");description.className="auth-subtitle";description.textContent="Ton code personnel a bien été enregistré. Tu peux maintenant accéder à ton PAD.";
      const status=document.createElement("p");status.id="pinSetupSuccessError";status.className="auth-error";status.setAttribute("aria-live","polite");
      const button=document.createElement("button");button.id="pinSetupSuccessButton";button.type="button";button.className="button button-primary";button.textContent="Accéder au PAD";
      successCard.append(logo,eyebrow,title,description,status,button);setupScreen.appendChild(successCard);
    }
    if(setupForm)setupForm.hidden=true;
    if(successCard)successCard.hidden=false;
    const successButton=byId("pinSetupSuccessButton");
    successButton?.addEventListener("click",()=>{
      const status=byId("pinSetupSuccessError")||byId("pinSetupError");
      employeeKioskRestaurantId=employeeKioskRestaurantId||window.AtlasCloud?.getEmployeeRestaurantId?.()||"";
      if(!employeeKioskRestaurantId){if(status)status.textContent="Le lien commun PAD n'a pas été récupéré. Actualise la page puis réessaie.";return;}
      try{sessionStorage.removeItem("atlasEmployeeAccessTokenV1");sessionStorage.removeItem("atlasKioskVerifiedInviteIdV1");}catch(storageError){}
      location.href=location.pathname+"?pad=140#kiosk="+encodeURIComponent(employeeKioskRestaurantId);
    },{once:true});
  }catch(failure){
    console.error("Création du PIN employé impossible :",failure);
    if(error)error.textContent=failure?.message||"Impossible d'enregistrer le code. Vérifie ta connexion puis réessaie.";
  }finally{
    employeePinSetupInProgress=false;
    if(submitButton){submitButton.disabled=false;submitButton.textContent="Créer mon code et continuer";}
  }
}
async function handleKioskPinSubmit(event){
  event?.preventDefault();
  const input=byId("kioskPin"),error=byId("kioskPinError");
  const pin=String(input?.value||"").replace(/[^0-9]/g,"").slice(0,4);
  if(input&&input.value!==pin)input.value=pin;
  if(pin.length!==4||kioskPinAuthInProgress)return;
  kioskPinAuthInProgress=true;
  input.disabled=true;
  if(error)error.textContent="";
  try{
    employeeKioskRestaurantId=employeeKioskRestaurantId||new URLSearchParams(location.hash.slice(1)).get("kiosk")||"";
    const authenticated=await window.AtlasCloud.authenticateEmployeeKioskPin(pin,employeeKioskRestaurantId);
    if(!authenticated?.inviteId)throw new Error("Authentification incomplète. Réessaie.");
    // Le lien commun et le ticket de session forment un seul parcours :
    // on conserve #kiosk et on laisse le ticket vérifié en sessionStorage.
    // AtlasCloud détecte alors le ticket, charge le bon employé et le PAD s'ouvre.
    // Le changement du hash seul ne recharge pas le document sur Safari iOS.
    // Un paramètre de requête unique force un vrai chargement, en conservant
    // le ticket de session validé pendant le départ de cette page.
    const unlockMarker=Date.now().toString(36);
    kioskNavigationInProgress=true;
    location.replace(location.pathname+"?pad=145&unlock="+unlockMarker+"#kiosk="+encodeURIComponent(employeeKioskRestaurantId));
  }catch(err){
    if(error)error.textContent=err.message||"Code incorrect. Réessaie.";
    if(input){input.value="";input.disabled=false;input.focus();}
    kioskPinAuthInProgress=false;
  }
}
let automaticUnlockInProgress=false;
let kioskNavigationInProgress=false;
async function handleAutomaticUnlockInput(){
  const input=byId("unlockPin");
  const error=byId("pinUnlockError");
  if(!input||automaticUnlockInProgress)return;
  const clean=input.value.replace(/[^0-9]/g,"").slice(0,4);
  if(input.value!==clean)input.value=clean;
  error.textContent="";
  error.classList.remove("pin-unlock-error-invalid","pin-unlock-error-success");
  if(clean.length!==4)return;
  automaticUnlockInProgress=true;
  input.disabled=true;
  try{
    // Le cloud est la source de vérité : le même PIN fonctionne sur chaque appareil.
    const valid=await window.AtlasCloud.verifyEmployeePin(clean);
    if(!valid){
      error.textContent="✕ Code incorrect. Réessaie.";
      error.classList.add("pin-unlock-error-invalid");
      input.value="";
      input.disabled=false;
      input.focus();
      return;
    }
    employeeState.pinHash=await hashPin(clean);
    employeeState.isLocked=false;
    error.textContent="✓ Code correct";
    error.classList.add("pin-unlock-error-success");
    saveEmployeeState({syncShared:false});
    showEmployeeApp();
  }catch(err){
    error.textContent=err?.message||"Impossible de vérifier le code dans le cloud. Réessaie.";
    input.value="";
    input.disabled=false;
    input.focus();
  }finally{
    automaticUnlockInProgress=false;
  }
}
async function unlockEmployee(event){
  event?.preventDefault();
  await handleAutomaticUnlockInput();
}
function returnToSharedPadLink(){
  if(!employeeKioskRestaurantId){
    employeeKioskRestaurantId=new URLSearchParams(location.hash.slice(1)).get("kiosk")||"";
  }
  if(!employeeKioskRestaurantId)return;
  managerAdminMode=false;
  employeeWasHidden=false;
  if(employeeState)employeeState.isLocked=true;
  try{
    sessionStorage.removeItem("atlasEmployeeAccessTokenV1");
    sessionStorage.removeItem("atlasKioskVerifiedInviteIdV1");
    sessionStorage.removeItem("atlasKioskUnlockV1");
  }catch(error){}
  const pinInput=byId("kioskPin");
  if(pinInput){pinInput.value="";pinInput.disabled=false;}
  // Recharger réellement le lien commun avec une URL distincte pour Safari iOS.
  const relock=Date.now().toString(36);
  // Même principe pour le bouton Verrouiller : vrai rechargement du sas PIN.
  kioskNavigationInProgress=true;
  location.replace(location.pathname+"?pad=145&relock="+relock+"#kiosk="+encodeURIComponent(employeeKioskRestaurantId));
}
function lockEmployee(){
  if(!employeeKioskRestaurantId){
    employeeKioskRestaurantId=new URLSearchParams(location.hash.slice(1)).get("kiosk")||"";
  }
  if(!employeeKioskRestaurantId){
    showToast("Lien commun du PAD introuvable. Rouvre le lien commun pour verrouiller.");
    return;
  }
  adminSelectedAreaId=null;adminSelectedCategoryId=null;editingAdminProductId=null;adminPendingDelete=null;
  returnToSharedPadLink();
}
function showEmployeeApp(){
  managerAdminMode=false;
  employeeView="home";
  homeTableFilter="mine";
  showAuthScreen("app");
  if(byId("headerEmployeeName"))byId("headerEmployeeName").textContent=employeeState.employee.firstName+" "+employeeState.employee.lastName;
  if(byId("headerEmployeeRole"))byId("headerEmployeeRole").textContent=employeeState.employee.role;
  showEmployeeView(employeeState.accessEnabled===false?"reservations":(["home","reservations","schedule","requests","plan","service","more"].includes(employeeView)?employeeView:"home"));
}
async function requestManagerAuthorization(onAuthorized){
  document.querySelector(".manager-auth-overlay")?.remove();
  const overlay=makeNode("div","manager-auth-overlay");
  const form=makeNode("form","manager-auth-card");
  form.append(makeNode("p","kicker","PARAMÈTRES ADMIN"),makeNode("h2","","Accès au mode admin"));
  form.appendChild(makeNode("p","product-help","Saisis le code responsable pour déverrouiller les outils de gestion du stock sur ce pad."));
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
    if(!/^\d{6}$/.test(pin)){
      error.textContent="Le code doit contenir exactement 6 chiffres.";
      return;
    }
    submit.disabled=true;
    try{
      const candidate=await hashPin(pin);
      const valid=await window.AtlasCloud.verifyManagerPin(candidate);
      if(!valid){
        error.textContent="Code administrateur incorrect.";
        input.value="";
        submit.disabled=false;
        input.focus();
        return;
      }
      overlay.remove();
      onAuthorized();
    }catch(err){
      error.textContent=err.message||"Impossible de vérifier le code dans le cloud.";
      submit.disabled=false;
    }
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
  if(!employeeState||typeof employeeState!=="object")return;
  // Les anciennes sessions locales et les instantanés PAD filtrés peuvent ne pas
  // contenir tous les tableaux ajoutés au fil des versions. Toujours normaliser
  // l'état avant de calculer les badges ou de rendre une vue.
  if(!Array.isArray(employeeState.requests))employeeState.requests=[];
  if(!Array.isArray(employeeState.activeTables))employeeState.activeTables=[];
  if(!Array.isArray(employeeState.completedOrders))employeeState.completedOrders=[];
  if(!Array.isArray(employeeState.stockAreas))employeeState.stockAreas=[];
  if(!Array.isArray(employeeState.stockCategories))employeeState.stockCategories=[];
  if(!Array.isArray(employeeState.stockProducts))employeeState.stockProducts=[];
  if(!Array.isArray(employeeState.stockMovements))employeeState.stockMovements=[];
  if(!Array.isArray(employeeState.reservations))employeeState.reservations=[];
  if(!employeeState.employee||typeof employeeState.employee!=="object")employeeState.employee={firstName:"",lastName:"",role:"équipe"};
  const offDuty=employeeState.accessEnabled===false;
  if(offDuty&&!["reservations","schedule"].includes(view))view="reservations";
  if(view==="adminStocks"&&!managerAdminMode)view="more";
  employeeView=view;
  const tableIsOpen=view==="service"&&!!getCurrentEmployeeSession();
  const bottomNav=document.querySelector(".employee-nav");
  if(bottomNav)bottomNav.hidden=tableIsOpen;
  const employeeApp=byId("employeeApp");
  if(employeeApp)employeeApp.classList.toggle("employee-table-open",tableIsOpen);
  const demoStrip=document.querySelector(".demo-strip");
  if(demoStrip)demoStrip.hidden=tableIsOpen;
  const navView=view==="adminStocks"?"more":view;
  document.querySelectorAll(".employee-nav button").forEach(button=>{
    button.hidden=offDuty&&!["reservations","schedule"].includes(button.dataset.view);
    button.classList.toggle("active",button.dataset.view===navView);
  });
  const offDutyBanner=byId("offDutyBanner");
  if(offDutyBanner)offDutyBanner.hidden=!offDuty;
  const lockButton=byId("lockButton");
  if(lockButton)lockButton.hidden=offDuty;
  const pending=employeeState.requests.filter(r=>r&& (r.status==="pending"||r.status==="later")).length;
  const badge=byId("requestBadge");
  if(badge){badge.hidden=!pending;badge.textContent=String(pending);}
  renderEmployeeView();
}
function padEmployeeShiftMinutes(slot){
  const start=String(slot?.start||"");
  const end=String(slot?.end||"");
  if(!start||!end||!/^([01]\d|2[0-3]):[0-5]\d$/.test(start)||!/^([01]\d|2[0-3]):[0-5]\d$/.test(end))return 0;
  const startMinutes=Number(start.slice(0,2))*60+Number(start.slice(3,5));
  const endMinutes=Number(end.slice(0,2))*60+Number(end.slice(3,5));
  let duration=endMinutes-startMinutes;
  if(duration<=0)duration+=24*60;
  return duration;
}
function padEmployeeScheduleMinutes(schedule){
  const days=Array.isArray(schedule?.days)?schedule.days:[];
  return days.reduce((total,day)=>total+(Array.isArray(day?.slots)?day.slots:[]).reduce((sum,slot)=>sum+padEmployeeShiftMinutes(slot),0),0);
}
function formatPadScheduleDuration(minutes){
  const value=Math.max(0,Math.round(Number(minutes)||0));
  const hours=Math.floor(value/60);
  const rest=value%60;
  return rest?hours+" h "+String(rest).padStart(2,"0"):hours+" h";
}
function formatPadScheduleTime(value){
  const time=String(value||"");
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(time)?time.replace(":", "h"):"";
}
function padOwnTimeEntries(entries){
  const ownId=String(employeeState?.inviteId||"");
  return (Array.isArray(entries)?entries:[]).filter(entry=>entry&&String(entry.employeeId)===ownId);
}
function padEmployeeTimeWeekMinutes(entries,employeeId){
  const now=new Date();
  const start=new Date(now.getFullYear(),now.getMonth(),now.getDate());
  const day=(start.getDay()+6)%7;
  start.setDate(start.getDate()-day);
  const end=new Date(start);end.setDate(end.getDate()+7);
  const nowMs=Date.now();
  return (Array.isArray(entries)?entries:[]).reduce((total,entry)=>{
    if(!entry||!entry.startedAt||String(entry.employeeId)!==String(employeeId))return total;
    const rawStart=new Date(entry.startedAt).getTime();
    const rawEnd=entry.endedAt?new Date(entry.endedAt).getTime():nowMs;
    if(!Number.isFinite(rawStart)||!Number.isFinite(rawEnd)||rawEnd<=rawStart)return total;
    const clippedStart=Math.max(rawStart,start.getTime());
    const clippedEnd=Math.min(rawEnd,end.getTime(),nowMs);
    return total+Math.max(0,Math.floor((clippedEnd-clippedStart)/60000));
  },0);
}
function downloadEmployeeSchedulePdf(mode){
  const roster=Array.isArray(employeeState.teamEmployees)?employeeState.teamEmployees.filter(person=>person&&person.id):[];
  const current={id:employeeState.inviteId,firstName:employeeState.employee?.firstName||"",lastName:employeeState.employee?.lastName||"",role:employeeState.employee?.role||"équipe"};
  if(!roster.some(person=>String(person.id)===String(current.id)))roster.unshift(current);
  const collator=new Intl.Collator("fr",{sensitivity:"base"});
  roster.sort((a,b)=>collator.compare(String(a.lastName||""),String(b.lastName||""))||collator.compare(String(a.firstName||""),String(b.firstName||"")));
  const team=mode==="team",shown=team?roster:roster.filter(person=>String(person.id)===String(current.id));
  const schedules=employeeState.employeeSchedules&&typeof employeeState.employeeSchedules==="object"?employeeState.employeeSchedules:{};
  const dayNames=["Lundi","Mardi","Mercredi","Jeudi","Vendredi","Samedi","Dimanche"];
  const escape=value=>String(value??"").replace(/[&<>"']/g,ch=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[ch]));
  const duration=minutes=>{const n=Math.max(0,Number(minutes)||0);return Math.floor(n/60)+" h "+String(n%60).padStart(2,"0");};
  const data=shown.map(person=>{
    const days=Array.isArray(schedules[person.id]?.days)?schedules[person.id].days:[];
    const week=dayNames.map((day,index)=>{
      const slots=Array.isArray(days[index]?.slots)?days[index].slots.filter(slot=>slot&&slot.start&&slot.end):[];
      return {day,shifts:slots.map(slot=>({start:formatPadScheduleTime(slot.start),end:formatPadScheduleTime(slot.end),overnight:slot.end<=slot.start})),minutes:slots.reduce((sum,slot)=>sum+padEmployeeShiftMinutes(slot),0)};
    });
    return {...person,name:[person.firstName,person.lastName].filter(Boolean).join(" ")||"Employé",days:week,total:week.reduce((sum,day)=>sum+day.minutes,0)};
  });
  const title=team?"Planning de l'équipe":"Mon planning";
  const dateLabel=new Date().toLocaleDateString("fr-FR",{day:"2-digit",month:"long",year:"numeric"});
  const initials=name=>name.split(/\s+/).filter(Boolean).slice(0,2).map(part=>part[0]).join("").toUpperCase()||"A";
  const shiftsHtml=shifts=>shifts.length?shifts.map((shift,index)=>"<div class='shift'><span>"+(index===0?"☀":"☾")+"</span><strong>"+escape(shift.start)+" – "+escape(shift.end)+(shift.overnight?" <small>(+1 j)</small>":"")+"</strong></div>").join(""):"<div class='rest'>⌁ &nbsp; Repos</div>";
  let content="";
  if(!team){
    const person=data[0]||{name:"Employé",role:"Équipe",days:[],total:0},worked=person.days.filter(day=>day.shifts.length).length;
    const photo=String(employeeState.avatarDataUrl||"");
    const avatar=photo.startsWith("data:image/")?"<img class='avatar-photo' src='"+escape(photo)+"' alt='Photo de profil'>":"<div class='avatar'>"+escape(initials(person.name))+"</div>";
    content="<section class='profile'>"+avatar+"<div class='identity'><h2>"+escape(person.name)+"</h2><p>"+escape(person.role||"Équipe")+"</p></div><div class='weekly-total'><span>◷</span><div><small>Total hebdomadaire</small><strong>"+duration(person.total)+"</strong></div></div></section><section class='days-grid'>"+person.days.map((day,index)=>"<article class='day-card "+(!day.shifts.length?"day-rest":"")+"'><div class='day-top'><div><span class='day-number'>0"+(index+1)+"</span><h3>"+day.day+"</h3></div><b>"+(day.shifts.length?duration(day.minutes):"—")+"</b></div>"+shiftsHtml(day.shifts)+"</article>").join("")+"</section><section class='summary'><div><small>Jours travaillés</small><strong>"+worked+" jours</strong></div><div><small>Total heures</small><strong>"+duration(person.total)+"</strong></div><div><small>Jours de repos</small><strong>"+(7-worked)+" jours</strong></div></section>";
  }else{
    content="<div class='team-intro'><div><h2>Vue hebdomadaire</h2><p>Répartition des horaires par collaborateur et par jour.</p></div><b>"+data.length+" salarié"+(data.length>1?"s":"")+"</b></div><table class='team-table'><thead><tr><th>Collaborateur</th>"+dayNames.map(day=>"<th>"+day.slice(0,3)+"</th>").join("")+"<th>Total</th></tr></thead><tbody>"+data.map(person=>"<tr><th><strong>"+escape(person.name)+"</strong><small>"+escape(person.role||"Équipe")+"</small></th>"+person.days.map(day=>"<td>"+(day.shifts.length?day.shifts.map(shift=>"<span class='team-shift'>"+escape(shift.start)+"<br>– "+escape(shift.end)+(shift.overnight?"*":"")+"</span>").join(""):"<span class='team-rest'>Repos</span>")+"</td>").join("")+"<td class='team-total'>"+duration(person.total)+"</td></tr>").join("")+"</tbody></table><p class='footnote'>* Fin de service le lendemain.</p>";
  }
  const styles="@page{size:A4 "+(team?"landscape":"portrait")+";margin:11mm}*{box-sizing:border-box}body{margin:0;color:#14203b;font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;-webkit-print-color-adjust:exact;print-color-adjust:exact}.topbar{background:#17233f;color:#fff;border-radius:13px;padding:17px 20px;display:flex;justify-content:space-between;align-items:center}.brand{display:flex;align-items:center;gap:11px}.mark{width:39px;height:39px;border-radius:10px;background:#5274d8;display:grid;place-items:center;font-size:25px;font-weight:800}.brand-name{font-size:21px;font-weight:800;letter-spacing:2px}.brand small{display:block;color:#9bd8e4;font-size:8px;letter-spacing:2px}.doc-title{text-align:right;font-size:16px;font-weight:750}.doc-title small{display:block;color:#d4dcef;font-size:9px;margin-top:4px}.eyebrow{font-size:8px;letter-spacing:1.6px;color:#71809b;font-weight:800;margin:20px 0 6px}.page-title{font-size:23px;margin:0}.subtitle{font-size:10px;color:#71809b;margin:5px 0 15px}.profile{display:flex;align-items:center;gap:13px;background:#f1f4fc;border:1px solid #dce3f4;border-radius:12px;padding:13px 15px;margin:16px 0}.avatar{width:48px;height:48px;border-radius:50%;background:#dce6ff;color:#3155a2;display:grid;place-items:center;font-weight:800}.avatar-photo{width:48px;height:48px;border-radius:50%;object-fit:cover;border:2px solid #fff;display:block}.identity{flex:1}.identity h2{font-size:16px;margin:0 0 4px}.identity p{font-size:10px;color:#64738b;margin:0}.weekly-total{display:flex;align-items:center;gap:9px;background:#fff;border:1px solid #e1e7f3;border-radius:10px;padding:9px 13px}.weekly-total>span{font-size:24px;color:#4564b3}.weekly-total small,.summary small{display:block;font-size:9px;color:#71809b}.weekly-total strong{display:block;font-size:18px;margin-top:2px}.days-grid{display:grid;grid-template-columns:1fr 1fr;gap:9px}.day-card{border:1px solid #e0e6f1;border-radius:10px;padding:10px 11px;min-height:88px;break-inside:avoid}.day-top{display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid #edf0f6;padding-bottom:7px;margin-bottom:7px}.day-top>div{display:flex;align-items:center;gap:8px}.day-number{font-size:9px;color:#8a98b3;font-weight:800}.day-top h3{font-size:12px;margin:0}.day-top>b{font-size:10px;color:#3155a2}.shift{display:flex;align-items:center;gap:7px;background:#edf2ff;border-radius:7px;padding:6px 8px;margin:4px 0;font-size:10px;color:#1c2a4b}.shift>span{color:#4b6fc6;font-size:14px}.shift small{font-weight:500;color:#71809b}.day-rest{background:#f3f5f8}.rest{background:#f0f2f6;border-radius:7px;padding:7px;text-align:center;color:#68758b;font-size:10px}.summary{display:grid;grid-template-columns:repeat(3,1fr);gap:9px;margin-top:15px;padding:10px;border:1px solid #e0e6f1;border-radius:11px}.summary>div{background:#f0f3fb;border-radius:8px;padding:10px;text-align:center}.summary strong{display:block;font-size:15px;margin-top:4px}.team-intro{display:flex;align-items:end;justify-content:space-between;margin:19px 0 12px}.team-intro h2{font-size:16px;margin:0 0 4px}.team-intro p{font-size:9px;color:#71809b;margin:0}.team-intro>b{font-size:10px;color:#4564b3;background:#edf2ff;padding:7px 10px;border-radius:20px}.team-table{width:100%;border-collapse:separate;border-spacing:0;font-size:9px;table-layout:fixed}.team-table th,.team-table td{border-right:1px solid #e1e6f0;border-bottom:1px solid #e1e6f0;padding:8px 4px;text-align:center;vertical-align:middle}.team-table thead th{background:#192642;color:#fff;font-size:9px;padding:10px 3px}.team-table thead th:first-child{border-radius:8px 0 0 0;width:19%;text-align:left;padding-left:9px}.team-table thead th:last-child{border-radius:0 8px 0 0;width:9%}.team-table tbody th{background:#f4f6fb;text-align:left;padding-left:9px}.team-table tbody th strong,.team-table tbody th small{display:block}.team-table tbody th strong{font-size:9px}.team-table tbody th small{font-size:8px;color:#71809b;font-weight:400;margin-top:3px}.team-shift{display:inline-block;background:#edf2ff;color:#243b70;border-radius:5px;padding:4px 3px;margin:2px 0;font-size:8px;line-height:1.4}.team-rest{color:#929caf;font-style:italic}.team-total{font-weight:800;color:#2e4e9a;background:#f7f9fd}.footnote{font-size:8px;color:#71809b;margin-top:8px}.footer{display:flex;justify-content:space-between;border-top:1px solid #e6eaf2;padding-top:8px;margin-top:17px;color:#8792a6;font-size:8px}@media print{body{padding:0}}";
  const html="<!doctype html><html lang='fr'><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><title>"+title+"</title><style>"+styles+"</style><style>.pdf-toolbar{display:flex;justify-content:center;gap:10px;padding:14px;background:#f4f6fb;margin-bottom:16px;border-radius:12px}.pdf-toolbar button{border:0;border-radius:9px;padding:12px 18px;background:#3155a2;color:#fff;font-size:14px;font-weight:700}.pdf-toolbar button:disabled{opacity:.6}.pdf-help{text-align:center;color:#71809b;font:12px Arial,sans-serif;margin:0 0 12px}@media print{.pdf-toolbar,.pdf-help{display:none!important}}</style></head><body><div class='pdf-toolbar'><button id='savePdf' type='button'>↓ Télécharger le PDF</button></div><p class='pdf-help'>Tu pourras ensuite choisir « Enregistrer dans Fichiers » sur ton iPhone.</p><main id='pdfContent'><header class='topbar'><div class='brand'><div class='mark'>A</div><div><div class='brand-name'>ATLAS</div><small>GESTION RESTAURANT</small></div></div><div class='doc-title'>"+title+"<small>Planning hebdomadaire · Équipe & organisation</small></div></header><div class='eyebrow'>ORGANISATION DU PERSONNEL</div><h1 class='page-title'>"+title+"</h1><p class='subtitle'>Document généré le "+dateLabel+" · Horaires prévus dans ATLAS</p>"+content+"<footer class='footer'><span>ATLAS · Gestion restaurant</span><span>Document interne · Planning hebdomadaire</span></footer></main><script src='https://cdnjs.cloudflare.com/ajax/libs/html2pdf.js/0.10.1/html2pdf.bundle.min.js'><\/script><script>document.getElementById('savePdf').addEventListener('click',async function(){const button=this;if(typeof html2pdf!=='function'){button.textContent='Bibliothèque PDF indisponible';return;}button.disabled=true;button.textContent='Création du PDF…';try{const target=document.getElementById('pdfContent');const isTeam=document.title.includes('équipe');const filename='ATLAS-'+(isTeam?'planning-equipe':'planning-personnel')+'-'+new Date().toISOString().slice(0,10)+'.pdf';const blob=await html2pdf().set({margin:[8,8,8,8],image:{type:'jpeg',quality:0.96},html2canvas:{scale:2,useCORS:true,backgroundColor:'#ffffff',logging:false},jsPDF:{unit:'mm',format:'a4',orientation:isTeam?'landscape':'portrait'},pagebreak:{mode:['css','legacy']}}).from(target).outputPdf('blob');const file=new File([blob],filename,{type:'application/pdf'});if(navigator.canShare&&navigator.canShare({files:[file]})){await navigator.share({files:[file],title:'Planning ATLAS',text:'Planning hebdomadaire ATLAS'});button.textContent='PDF prêt à enregistrer';}else{const url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download=filename;link.style.display='none';document.body.appendChild(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);button.textContent='PDF téléchargé';}}catch(error){if(error&&error.name==='AbortError'){button.textContent='Téléchargement annulé';}else{console.error('Erreur création PDF',error);button.textContent='Réessayer le téléchargement';}}finally{button.disabled=false;}});<\/script></body></html>";
  const popup=window.open("","_blank");
  if(!popup){showToast("Autorise les fenêtres pop-up pour créer le PDF.");return;}
  popup.document.open();popup.document.write(html);popup.document.close();
}
function renderEmployeeSchedule(host){
  host.appendChild(pageHeading("ORGANISATION DE L'ÉQUIPE","Planning","Consulte les horaires hebdomadaires. Le planning est mis à jour par l'administration et ne peut pas être modifié depuis le PAD."));

  const roster=Array.isArray(employeeState.teamEmployees)?employeeState.teamEmployees.filter(person=>person&&person.id):[];
  const current={
    id:employeeState.inviteId,
    firstName:employeeState.employee?.firstName||"",
    lastName:employeeState.employee?.lastName||"",
    role:employeeState.employee?.role||"équipe"
  };
  if(!roster.some(person=>String(person.id)===String(current.id)))roster.unshift(current);
  const collator=new Intl.Collator("fr",{sensitivity:"base"});
  roster.sort((left,right)=>collator.compare(String(left.lastName||""),String(right.lastName||""))||collator.compare(String(left.firstName||""),String(right.firstName||"")));
  const mode=employeeState.scheduleViewMode==="team"&&roster.length>1?"team":"self";
  if(employeeState.scheduleViewMode!==mode)employeeState.scheduleViewMode=mode;

  const switchCard=makeNode("section","card pad-schedule-switch-card");
  switchCard.append(makeNode("p","kicker","AFFICHAGE"),makeNode("h2","","Quel planning consulter ?"));
  const switchRow=makeNode("div","pad-schedule-view-tabs");
  const ownButton=makeButton("Mon planning",()=>{
    employeeState.scheduleViewMode="self";
    saveEmployeeState({syncShared:false});
    renderEmployeeView();
  },mode==="self"?"active":"");
  const teamButton=makeButton("Planning de l'équipe",()=>{
    employeeState.scheduleViewMode="team";
    saveEmployeeState({syncShared:false});
    renderEmployeeView();
  },mode==="team"?"active":"");
  ownButton.classList.add("pad-schedule-tab");
  teamButton.classList.add("pad-schedule-tab");
  if(roster.length<=1)teamButton.disabled=true;
  switchRow.append(ownButton,teamButton);
  switchCard.appendChild(switchRow);
  host.appendChild(switchCard);
  const pdfAction=makeNode("div","pad-schedule-pdf-action");
  pdfAction.appendChild(makeButton("↓ Télécharger mon planning en PDF",()=>downloadEmployeeSchedulePdf(mode),"button button-primary"));
  host.appendChild(pdfAction);
  host.appendChild(makeNode("p","pad-schedule-hours-legend","Heures prévues pour l’équipe · Tes heures pointées sont visibles uniquement sur ton planning."));

  const shown=mode==="team"?roster:roster.filter(person=>String(person.id)===String(current.id));
  const schedules=employeeState.employeeSchedules&&typeof employeeState.employeeSchedules==="object"?employeeState.employeeSchedules:{};
  const dayNames=["Lundi","Mardi","Mercredi","Jeudi","Vendredi","Samedi","Dimanche"];
  shown.forEach(person=>{
    const schedule=schedules[person.id]||null;
    const days=Array.isArray(schedule?.days)?schedule.days:[];
    const total=padEmployeeScheduleMinutes(schedule);
    const isOwnSchedule=String(person.id)===String(current.id);
    const actualTotal=isOwnSchedule?padEmployeeTimeWeekMinutes(employeeState.employeeTimeEntries,current.id):null;
    const card=makeNode("section","card pad-employee-week-card");
    const cardHeading=makeNode("div","pad-employee-week-heading");
    const identity=makeNode("div","pad-employee-week-identity");
    const fullName=[person.firstName,person.lastName].filter(Boolean).join(" ")||"Employé";
    identity.append(makeNode("h2","",fullName),makeNode("p","",person.role||"Équipe"));
    const totals=makeNode("div","pad-employee-week-totals");
    totals.append(makeNode("strong","pad-employee-week-total",formatPadScheduleDuration(total)));
    if(isOwnSchedule){
      totals.append(makeNode("strong","pad-employee-week-actual",formatPadScheduleDuration(actualTotal)));
    }
    cardHeading.append(identity,totals);
    totals.children[0].setAttribute("aria-label","Heures théoriques cette semaine");
    if(isOwnSchedule)totals.children[1].setAttribute("aria-label","Heures réellement pointées cette semaine");
    card.appendChild(cardHeading);
    if(!schedule)card.appendChild(makeNode("p","pad-schedule-notice","Aucun horaire n'a encore été renseigné dans l'administration."));
    const daysGrid=makeNode("div","pad-schedule-days");
    dayNames.forEach((dayName,index)=>{
      const day=days[index]||{};
      const slots=(Array.isArray(day.slots)?day.slots:[]).filter(slot=>slot&&slot.start&&slot.end);
      const dayCard=makeNode("div","pad-schedule-day");
      const dayHeader=makeNode("div","pad-schedule-day-heading");
      const dayTotal=slots.reduce((sum,slot)=>sum+padEmployeeShiftMinutes(slot),0);
      dayHeader.append(makeNode("strong","",dayName),makeNode("span","",formatPadScheduleDuration(dayTotal)));
      dayCard.appendChild(dayHeader);
      if(!slots.length){
        dayCard.appendChild(makeNode("p","pad-schedule-rest","Repos"));
      }else{
        const shifts=makeNode("div","pad-schedule-shifts");
        slots.forEach(slot=>{
          const start=formatPadScheduleTime(slot.start);
          const end=formatPadScheduleTime(slot.end);
          const overnight=slot.end<=slot.start?" (+1 j)":"";
          shifts.appendChild(makeNode("p","",start+" – "+end+overnight));
        });
        dayCard.appendChild(shifts);
      }
      daysGrid.appendChild(dayCard);
    });
    card.appendChild(daysGrid);
    host.appendChild(card);
  });
}
function renderChangePin(host){
  host.append(makeButton("← Retour aux paramètres",()=>showEmployeeView("more"),"small-button employee-back-button"));
  host.append(pageHeading("SÉCURITÉ DU COMPTE","Changer mon PIN","Les trois vérifications se font automatiquement pendant ta saisie."));
  const card=makeNode("section","card pin-change-page-card");
  const form=makeNode("form","pin-change-form");
  form.id="employeePinChangeForm";
  const fields=[
    ["employeeCurrentPin","Ancien PIN","Vérifie ton code actuel."],
    ["employeeNewPin","Nouveau PIN","Vérifie que ce code est disponible."],
    ["employeeConfirmPin","Confirmer le nouveau PIN","Vérifie que les deux codes correspondent."]
  ];
  fields.forEach(([id,title,help],index)=>{
    const row=makeNode("div","pin-change-field");
    const top=makeNode("div","pin-change-field-top");
    const label=makeNode("label","",title);label.htmlFor=id;
    const status=makeNode("span","pin-validation neutral","—");status.id=id+"Status";status.setAttribute("aria-live","polite");
    top.append(label,status);
    const input=makeNode("input","pin-change-input");
    input.id=id;input.type="password";input.inputMode="numeric";input.pattern="[0-9]{4}";input.maxLength=4;input.autocomplete="off";input.placeholder="••••";input.required=true;
    input.setAttribute("enterkeyhint",index===2?"done":"next");
    row.append(top,input,makeNode("small","pin-change-help",help));
    form.appendChild(row);
  });
  const error=makeNode("p","auth-error","");error.id="employeePinChangeError";error.setAttribute("aria-live","polite");
  const submit=makeNode("button","button button-primary","Enregistrer le nouveau PIN");submit.type="submit";submit.disabled=true;submit.id="employeePinChangeSubmit";
  form.append(error,submit);
  form.addEventListener("submit",changeEmployeePinFromSettings);
  card.appendChild(form);
  host.appendChild(card);
  setupLivePinValidation();
}
function showAdminEmbedDiagnostic(stage,error){
  if(!adminTableMode&&!adminPadHomeMode)return;
  const message=String(error?.stack||error?.message||error||"Erreur inconnue");
  console.error("[Atlas Admin PAD] "+stage+":",error);
  const app=byId("employeeApp");if(app)app.hidden=false;
  const host=byId("employeeContent");if(!host)return;
  host.innerHTML="";
  const panel=makeNode("section","card");
  panel.append(makeNode("h2","","Diagnostic du PAD intégré"),makeNode("p","","Étape : "+stage),makeNode("p","",adminTableMode?"Table demandée : "+adminTableMode:"Accueil des tables Admin"),makeNode("pre","",message));
  host.appendChild(panel);
}
function renderEmployeeView(){
  const host=byId("employeeContent");
  host.innerHTML="";
  try{
    if(employeeView==="home")renderHome(host);
    else if(employeeView==="reservations")renderReservations(host);
    else if(employeeView==="schedule")renderEmployeeSchedule(host);
    else if(employeeView==="requests")renderRequests(host);
    else if(employeeView==="plan")renderPlan(host);
    else if(employeeView==="service")renderService(host);
    else if(employeeView==="more")renderMore(host);
    else if(employeeView==="changePin")renderChangePin(host);
    else if(employeeView==="adminStocks")renderAdminStocks(host);
  }catch(error){
    if(!adminTableMode&&!adminPadHomeMode)throw error;
    showAdminEmbedDiagnostic("rendu de la vue "+employeeView,error);
  }
}

function openEmployeeStockLossModal(preselectedProductId=""){
  if(!employeeState)return;
  const products=Array.isArray(employeeState.stockProducts)?employeeState.stockProducts.filter(item=>item&&item.id&&item.name):[];
  if(!products.length){showToast("Aucun article de stock disponible.");return;}
  const overlay=makeNode("div","edit-overlay stock-loss-overlay");
  const modal=makeNode("section","panel-card edit-modal stock-loss-modal");
  modal.setAttribute("role","dialog");modal.setAttribute("aria-modal","true");modal.setAttribute("aria-labelledby","employeeStockLossTitle");
  const heading=makeNode("div","stock-loss-heading");
  const title=makeNode("h2","","Déclarer une perte");title.id="employeeStockLossTitle";
  const close=makeButton("×",()=>overlay.remove(),"stock-loss-close");close.setAttribute("aria-label","Fermer");
  heading.append(title,close);
  const help=makeNode("p","product-help","Le stock sera ajusté et la déclaration sera associée à ton compte.");
  const field=(caption,control)=>{const label=makeNode("label","stock-loss-field");label.append(makeNode("span","",caption),control);return label;};
  const productSelect=makeNode("select");
  products.forEach(product=>{
    const category=(employeeState.stockCategories||[]).find(item=>String(item.id)===String(product.categoryId));
    productSelect.appendChild(new Option((category?.name?category.name+" · ":"")+product.name+" · stock "+Number(product.quantity||0)+" "+(product.unit||"unité"),String(product.id)));
  });
  if(preselectedProductId&&products.some(item=>String(item.id)===String(preselectedProductId)))productSelect.value=String(preselectedProductId);
  const quantity=makeNode("input");quantity.type="number";quantity.min="0.001";quantity.step="0.001";quantity.value="1";quantity.inputMode="decimal";
  const reason=makeNode("select");
  [["casse","Casse"],["peremption","Produit périmé"],["produit_endommage","Produit abîmé / inutilisable"],["erreur_preparation","Erreur de préparation"],["perte_disparition","Perte / disparition"],["gaspillage","Gaspillage"],["autre","Autre"]].forEach(([value,label])=>reason.appendChild(new Option(label,value)));
  const comment=makeNode("textarea");comment.rows=2;comment.maxLength=500;comment.placeholder="Précision facultative…";
  const estimate=makeNode("div","stock-loss-estimate");
  const actions=makeNode("div","stock-loss-actions");
  const cancel=makeButton("Annuler",()=>overlay.remove(),"small-button");
  const confirmButton=makeButton("Confirmer la perte",async()=>{},"button button-primary");
  actions.append(cancel,confirmButton);
  modal.append(heading,help,field("Article concerné",productSelect),field("Quantité perdue",quantity),field("Motif",reason),field("Commentaire (facultatif)",comment),estimate,actions);
  overlay.appendChild(modal);document.body.appendChild(overlay);
  overlay.addEventListener("click",event=>{if(event.target===overlay)overlay.remove();});
  const getSelection=()=>{
    const product=products.find(item=>String(item.id)===String(productSelect.value));
    const amount=Number(quantity.value);
    if(!product||!Number.isFinite(amount)||amount<=0)return null;
    let needs;
    if(Array.isArray(product.recipeIngredients)&&product.recipeIngredients.length)needs=getEmployeeRecipeNeeds(product,amount);
    else {const req=getEmployeeStockRequirement(product,amount);needs=req?.product&&Number.isFinite(req.quantity)?new Map([[String(req.product.id),req.quantity]]):null;}
    if(!needs||!needs.size)return {product,amount,needs:null,error:"Impossible de calculer le stock associé. Vérifie la recette et les liaisons de stock."};
    let total=0,costKnown=true;const costsByProductId={};
    for(const [id,needed] of needs){
      const stock=(employeeState.stockProducts||[]).find(item=>String(item.id)===id);
      if(!stock||!Number.isFinite(Number(stock.quantity))||Number(stock.quantity)+1e-8<needed)return {product,amount,needs,error:"Stock insuffisant pour "+(stock?.name||"un ingrédient")+". Disponible : "+Number(stock?.quantity||0)+" "+(stock?.unit||"unité")+"."};
      const price=Number(stock.purchasePriceHT);
      if(stock.purchasePriceHT===null||stock.purchasePriceHT===undefined||stock.purchasePriceHT===""||!Number.isFinite(price)){costKnown=false;costsByProductId[id]=null;}
      else {const cents=Math.round(price*needed*100);costsByProductId[id]=cents;total+=cents;}
    }
    return {product,amount,needs,costKnown,costsByProductId,totalCents:costKnown?total:null};
  };
  const refresh=()=>{
    const selection=getSelection();
    if(!selection){estimate.textContent="Sélectionne un article et une quantité valide.";confirmButton.disabled=true;return;}
    if(selection.error){estimate.textContent=selection.error;estimate.classList.add("is-error");confirmButton.disabled=true;return;}
    estimate.classList.remove("is-error");
    estimate.textContent=selection.costKnown?"Coût d'achat estimé : "+(selection.totalCents/100).toLocaleString("fr-FR",{style:"currency",currency:"EUR"}):"Coût non calculable : renseigne le prix d'achat HT des articles concernés.";
    confirmButton.disabled=false;
  };
  productSelect.addEventListener("change",refresh);quantity.addEventListener("input",refresh);refresh();
  confirmButton.onclick=async()=>{
    const selection=getSelection();
    if(!selection||selection.error){refresh();return;}
    if(!window.AtlasCloud?.isReady()){showToast("Connexion cloud indisponible. Reconnecte le PAD avant de déclarer une perte.");return;}
    const name=[employeeState.employee?.firstName,employeeState.employee?.lastName].filter(Boolean).join(" ").trim()||"Employé";
    const now=new Date().toISOString();
    selection.needs.forEach((needed,id)=>{
      const stock=employeeState.stockProducts.find(item=>String(item.id)===id);
      stock.quantity=Number((Number(stock.quantity||0)-needed).toFixed(6));stock.updatedAt=now;
      employeeState.stockMovements.push({
        id:"stock-movement-loss-"+(crypto.randomUUID?.()||Date.now().toString(36)+Math.random().toString(36).slice(2,8)),
        productId:String(stock.id),productName:String(stock.name||"Article"),quantityChange:Number((-needed).toFixed(6)),
        unit:String(stock.unit||"unité"),reason:"perte:"+reason.value,createdAt:now,employeeName:name,source:"pad",
        amountCents:selection.costsByProductId[String(id)]??null,lossComment:comment.value.trim(),
        declaredProductId:String(selection.product.id),declaredProductName:String(selection.product.name),lossReason:reason.value
      });
    });
    employeeState.stockMovements=employeeState.stockMovements.slice(-5000);
    saveEmployeeState({flush:true});
    confirmButton.disabled=true;confirmButton.textContent="Synchronisation…";
    try{
      const synced=await window.AtlasCloud.flush();
      if(!synced)throw new Error("La synchronisation cloud n'a pas été confirmée.");
      overlay.remove();showToast("Perte enregistrée. Le stock a été mis à jour.");
    }catch(error){
      overlay.remove();
      showToast("Perte enregistrée sur ce PAD, synchronisation cloud en attente. Vérifie la connexion avant une nouvelle déclaration.");
    }
  };
  close.focus();
}

function renderMore(host){
  host.append(pageHeading("ESPACE COLLABORATEUR","Plus","Paramètres et outils complémentaires."));

  const photoCard=makeNode("section","card profile-photo-card");
  photoCard.append(makeNode("p","kicker","PROFIL COLLABORATEUR"),makeNode("h2","","Photo de profil"));
  photoCard.appendChild(makeNode("p","product-help","Cette photo s’affiche sur l’écran de connexion et dans l’en-tête du pad."));
  const photoRow=makeNode("div","profile-photo-row");
  const preview=makeNode("div","employee-login-avatar profile-avatar-preview");
  preview.id="profileAvatarPreview";
  applyEmployeeAvatar(preview);
  const controls=makeNode("div","profile-photo-controls");
  const photoInput=makeNode("input","profile-photo-input");
  photoInput.id="profilePhotoInput";
  photoInput.type="file";
  photoInput.accept="image/*";
  photoInput.hidden=true;
  photoInput.addEventListener("change",handleProfilePhotoChange);
  controls.appendChild(makeButton(employeeState.avatarDataUrl?"Modifier la photo":"Ajouter une photo",()=>photoInput.click(),"button button-primary"));
  if(employeeState.avatarDataUrl){
    controls.appendChild(makeButton("Supprimer la photo",removeProfilePhoto,"small-button danger"));
  }
  controls.appendChild(makeNode("small","profile-photo-help","JPG, PNG ou autre image compatible · photo compressée automatiquement."));
  controls.appendChild(photoInput);
  photoRow.append(preview,controls);
  photoCard.appendChild(photoRow);
  host.appendChild(photoCard);

  const pinCard=makeNode("section","card employee-pin-settings-card");
  pinCard.append(makeNode("p","kicker","SÉCURITÉ DU COMPTE"),makeNode("h2","","Code personnel"));
  pinCard.appendChild(makeNode("p","product-help","Protège ton compte avec un code personnel à 4 chiffres."));
  pinCard.appendChild(makeButton("Changer mon PIN",()=>showEmployeeView("changePin"),"button button-primary"));
  host.appendChild(pinCard);

  const card=makeNode("section","card admin-settings-card");
  card.append(makeNode("p","kicker","PARAMÈTRES ADMIN"),makeNode("h2","","Gestion du restaurant"));
  card.appendChild(makeNode("p","","L’accès administrateur permet de modifier le catalogue et les stocks directement depuis ce pad."));
  if(managerAdminMode){
    card.appendChild(makeNode("div","admin-mode-status","Mode administrateur activé"));
    card.appendChild(makeButton("Gérer les stocks",()=>showEmployeeView("adminStocks"),"button button-primary"));
    card.appendChild(makeButton("Quitter le mode admin",leaveManagerAdminMode,"small-button"));
  }else{
    card.appendChild(makeNode("p","product-help",employeeState.managerPinHash
      ?"L’accès est protégé par le code responsable configuré dans l’administration."
      :"Aucun code responsable configuré. Le responsable doit le configurer dans les paramètres Atlas pour cet établissement."));
    card.appendChild(makeButton("Accéder au mode admin",()=>{
      requestManagerAuthorization(()=>{
        managerAdminMode=true;
        adminSelectedAreaId=null;adminSelectedCategoryId=null;editingAdminProductId=null;adminPendingDelete=null;
        showEmployeeView("adminStocks");
        showToast("Mode administrateur activé.");
      });
    },"button button-primary"));
  }
  host.appendChild(card);
  const lossCard=makeNode("section","card employee-stock-loss-card");
  lossCard.append(makeNode("p","kicker","STOCKS"),makeNode("h2","","Pertes & casses"));
  lossCard.appendChild(makeNode("p","product-help","Déclare un article cassé, périmé ou gaspillé. Le stock est ajusté et la déclaration est enregistrée avec ton nom."));
  lossCard.appendChild(makeButton("− Déclarer une perte",()=>openEmployeeStockLossModal(),"button button-primary"));
  host.appendChild(lossCard);
  const info=makeNode("section","card");
  info.append(makeNode("h2","","Espace collaborateur"),makeNode("p","","Les fonctions habituelles de service restent disponibles dans les autres onglets. Le mode administrateur est temporaire et se désactive lorsque l’espace est verrouillé ou lorsque tu le quittes."));
  host.appendChild(info);
}
let pinValidationState={current:false,next:false,confirm:false};
let pinValidationRun={current:0,next:0};
function setPinValidationStatus(id,state){
  const element=byId(id+"Status");
  if(!element)return;
  element.className="pin-validation "+(state===true?"valid":state===false?"invalid":"neutral");
  element.textContent=state===true?"✓":state===false?"✕":"—";
}
function updatePinChangeSubmit(){
  const button=byId("employeePinChangeSubmit");
  if(button)button.disabled=!(pinValidationState.current&&pinValidationState.next&&pinValidationState.confirm);
}
function setupLivePinValidation(){
  pinValidationState={current:false,next:false,confirm:false};
  pinValidationRun={current:0,next:0};
  const current=byId("employeeCurrentPin"),next=byId("employeeNewPin"),confirm=byId("employeeConfirmPin");
  if(!current||!next||!confirm)return;
  const sanitize=input=>{const clean=input.value.replace(/[^0-9]/g,"").slice(0,4);if(input.value!==clean)input.value=clean;};
  current.addEventListener("input",async()=>{
    sanitize(current);pinValidationState.current=false;setPinValidationStatus("employeeCurrentPin",null);updatePinChangeSubmit();
    validatePinConfirmation();
    const run=++pinValidationRun.current;
    if(current.value.length!==4)return;
    try{
      const hash=await hashPin(current.value);
      const result=await window.AtlasCloud.validateEmployeePinChange(hash,"");
      if(run!==pinValidationRun.current)return;
      pinValidationState.current=result.currentValid===true;
      setPinValidationStatus("employeeCurrentPin",pinValidationState.current);
    }catch(error){if(run===pinValidationRun.current)setPinValidationStatus("employeeCurrentPin",false);}
    updatePinChangeSubmit();
  });
  next.addEventListener("input",async()=>{
    sanitize(next);pinValidationState.next=false;setPinValidationStatus("employeeNewPin",null);updatePinChangeSubmit();
    const run=++pinValidationRun.next;
    if(next.value.length===4){
      try{
        const hash=await hashPin(next.value);
        const result=await window.AtlasCloud.validateEmployeePinChange("",hash);
        if(run!==pinValidationRun.next)return;
        pinValidationState.next=result.newAvailable===true&&next.value!==current.value;
        setPinValidationStatus("employeeNewPin",pinValidationState.next);
      }catch(error){if(run===pinValidationRun.next)setPinValidationStatus("employeeNewPin",false);}
    }
    validatePinConfirmation();updatePinChangeSubmit();
  });
  confirm.addEventListener("input",()=>{sanitize(confirm);validatePinConfirmation();});
}
function validatePinConfirmation(){
  const current=byId("employeeCurrentPin"),next=byId("employeeNewPin"),confirm=byId("employeeConfirmPin");
  if(!current||!next||!confirm)return;
  pinValidationState.confirm=confirm.value.length===4&&confirm.value===next.value&&pinValidationState.next&&confirm.value!==current.value;
  setPinValidationStatus("employeeConfirmPin",confirm.value.length===4?pinValidationState.confirm:null);
  updatePinChangeSubmit();
}
async function changeEmployeePinFromSettings(event){
  event.preventDefault();
  const currentPin=byId("employeeCurrentPin").value.trim(),nextPin=byId("employeeNewPin").value.trim();
  const error=byId("employeePinChangeError"),submit=byId("employeePinChangeSubmit");
  error.textContent="";
  if(!pinValidationState.current||!pinValidationState.next||!pinValidationState.confirm){error.textContent="Les trois lignes doivent afficher une coche verte.";return;}
  submit.disabled=true;
  try{
    const currentHash=await hashPin(currentPin),nextHash=await hashPin(nextPin);
    await window.AtlasCloud.changeEmployeePin(currentHash,nextHash);
    employeeCloudPinConfigured=true;
    employeeState.pinHash=nextHash;employeeState.isLocked=false;saveEmployeeState({syncShared:false});
    showToast("Ton nouveau PIN est enregistré. L'ancien code ne fonctionne plus.");
    showEmployeeView("more");
  }catch(err){error.textContent=err.message||"Impossible de modifier le code PIN.";submit.disabled=false;}
}
function leaveManagerAdminMode(){
  managerAdminMode=false;
  adminSelectedAreaId=null;adminSelectedCategoryId=null;editingAdminProductId=null;adminPendingDelete=null;
  showEmployeeView("more");
  showToast("Mode administrateur fermé.");
}
function isEmployeeKegCategory(category){return /f[uû]ts?/i.test(String(category?.name||""));}
function isEmployeeBarCategory(category){const area=(employeeState.stockAreas||[]).find(item=>String(item.id)===String(category?.area));return /bar/i.test(String(area?.name||area?.id||category?.area||""));}
function appendEmployeeKegLinkFields(form,category,product=null){
 if(isEmployeeKegCategory(category)){
  const label=makeNode("label","admin-stock-keg-volume","Quantité en L/fût");const input=makeNode("input");input.name="kegVolumeL";input.type="number";input.min="0.1";input.step="0.1";input.placeholder="Ex. 20";input.value=product?.kegVolumeL?String(product.kegVolumeL):"";label.appendChild(input);form.appendChild(label);return;
 }
 if(!isEmployeeBarCategory(category))return;
 const label=makeNode("label","admin-stock-keg-link","Fût associé · facultatif");
 const select=makeNode("select");select.name="stockSourceKegProductId";select.appendChild(new Option("Aucun fût associé",""));
 (employeeState.stockProducts||[]).filter(item=>isEmployeeKegCategory((employeeState.stockCategories||[]).find(c=>String(c.id)===String(item.categoryId)))).forEach(keg=>select.appendChild(new Option(keg.name+" · "+Number(keg.quantity||0)+" "+(keg.unit||"L"),String(keg.id))));
 select.value=String(product?.stockSourceKegProductId||"");label.appendChild(select);form.appendChild(label);
 const volume=makeNode("input");volume.name="servingVolumeCl";volume.type="number";volume.min="0.1";volume.step="0.1";volume.placeholder="Volume servi par bière (cl) · ex. 25 / 33 / 50";volume.value=product?.stockSourceKegProductId?String(product.servingVolumeCl||""):"";form.appendChild(volume);
}
function renderAdminStocks(host){
  if(!managerAdminMode){showEmployeeView("more");return;}
  host.append(pageHeading("PARAMÈTRES ADMIN","Gestion des stocks","Ajoute, retire et modifie les espaces, catégories et produits du catalogue."));
  const top=makeNode("div","admin-stock-toolbar");
  top.append(makeButton("← Paramètres admin",()=>showEmployeeView("more"),"small-button"),
    makeButton("Quitter le mode admin",leaveManagerAdminMode,"small-button"));
  host.appendChild(top);
  const areas=employeeState.stockAreas||[];
  const categories=employeeState.stockCategories||[];
  const products=employeeState.stockProducts||[];
  const panel=makeNode("section","card admin-stock-panel");
  if(!adminSelectedAreaId){
    panel.append(makeNode("h2","","Espaces de stock"));
    panel.appendChild(makeNode("p","product-help","Choisis un espace pour gérer ses sous-catégories et ses produits."));
    const grid=makeNode("div","service-choice-grid admin-stock-grid");
    areas.forEach(area=>{
      const categoryCount=categories.filter(item=>item.area===area.id).length;
      const card=makeNode("div","admin-stock-item");
      card.append(makeButton(area.name+" · "+categoryCount+" catégorie(s)",()=>{
        adminSelectedAreaId=area.id;adminSelectedCategoryId=null;adminPendingDelete=null;showEmployeeView("adminStocks");
      },"service-choice-button"));
      const removeLabel=adminPendingDelete?.type==="area"&&adminPendingDelete.id===area.id?"Confirmer la suppression":"Supprimer l’espace";
      card.appendChild(makeButton(removeLabel,()=>removeAdminStockArea(area.id),"small-button danger"));
      grid.appendChild(card);
    });
    if(!areas.length)grid.appendChild(makeNode("div","empty-state","Aucun espace de stock."));
    panel.appendChild(grid);
    const form=makeNode("form","admin-stock-form");
    form.append(makeNode("h3","","Ajouter un espace"));
    const input=makeNode("input");input.name="name";input.placeholder="Ex. Terrasse, Petit-déjeuner";input.required=true;
    const submit=makeNode("button","button button-primary","Ajouter l’espace");submit.type="submit";
    form.append(input,submit);form.addEventListener("submit",addAdminStockArea);
    panel.appendChild(form);
  }else{
    const area=areas.find(item=>item.id===adminSelectedAreaId);
    if(!area){adminSelectedAreaId=null;adminSelectedCategoryId=null;showEmployeeView("adminStocks");return;}
    panel.append(makeButton("← Espaces",()=>{adminSelectedAreaId=null;adminSelectedCategoryId=null;adminPendingDelete=null;showEmployeeView("adminStocks");},"small-button"));
    if(!adminSelectedCategoryId){
      panel.append(makeNode("h2","admin-stock-heading",area.name),makeNode("p","product-help","Gère les sous-catégories de cet espace."));
      const grid=makeNode("div","admin-stock-list");
      categories.filter(item=>item.area===area.id).forEach(category=>{
        const row=makeNode("div","admin-stock-row");
        row.append(makeButton(category.name+" · "+products.filter(p=>p.categoryId===category.id).length+" produit(s)",()=>{
          adminSelectedCategoryId=category.id;editingAdminProductId=null;adminPendingDelete=null;showEmployeeView("adminStocks");
        },"admin-stock-select"));
        const removeLabel=adminPendingDelete?.type==="category"&&adminPendingDelete.id===category.id?"Confirmer":"Supprimer";
        row.appendChild(makeButton(removeLabel,()=>removeAdminSubcategory(category.id),"small-button danger"));
        grid.appendChild(row);
      });
      if(!grid.children.length)grid.appendChild(makeNode("div","empty-state","Aucune sous-catégorie dans cet espace."));
      panel.appendChild(grid);
      const form=makeNode("form","admin-stock-form");
      form.append(makeNode("h3","","Ajouter une sous-catégorie"));
      const input=makeNode("input");input.name="name";input.placeholder="Ex. Softs, Alcools, Eaux";input.required=true;
      const submit=makeNode("button","button button-primary","Ajouter");submit.type="submit";
      form.append(input,submit);form.addEventListener("submit",event=>addAdminSubcategory(event,area.id));
      panel.appendChild(form);
    }else{
      const category=categories.find(item=>item.id===adminSelectedCategoryId&&item.area===area.id);
      if(!category){adminSelectedCategoryId=null;showEmployeeView("adminStocks");return;}
      panel.append(makeButton("← Sous-catégories",()=>{adminSelectedCategoryId=null;editingAdminProductId=null;adminPendingDelete=null;showEmployeeView("adminStocks");},"small-button"));
      panel.append(makeNode("h2","admin-stock-heading",category.name),makeNode("p","product-help","Modifie les prix, les quantités et les informations des produits."));
      const form=makeNode("form","admin-stock-form admin-product-create");
      form.append(makeNode("h3","","Ajouter un produit"));
      const name=makeNode("input");name.name="name";name.placeholder="Nom du produit";name.required=true;
      const purchase=makeNode("input");purchase.name="purchasePriceHT";purchase.type="number";purchase.min="0";purchase.step="0.01";purchase.placeholder="Prix d’achat HT (€) · facultatif";
      const price=makeNode("input");price.name="price";price.type="number";price.min="0";price.step="0.01";price.placeholder="Prix de vente (€) · facultatif";
      const isKeg=isEmployeeKegCategory(category);
      const quantity=makeNode("input");quantity.name="quantity";quantity.type="number";quantity.min="0";quantity.step=isKeg?"1":"0.001";quantity.placeholder=isKeg?"Nombre de fûts":"Quantité";quantity.required=true;
      const unit=makeNode("input");unit.name="unit";unit.placeholder="Unité (ex. bouteille)";unit.value=isKeg?"fût":"unité";unit.required=true;if(isKeg)unit.disabled=true;
      const submit=makeNode("button","button button-primary","Ajouter le produit");submit.type="submit";
      form.append(name,purchase,price,quantity,unit);appendEmployeeKegLinkFields(form,category);form.appendChild(submit);form.addEventListener("submit",event=>addAdminProduct(event,category.id));
      panel.appendChild(form);
      const list=makeNode("div","admin-stock-list");
      products.filter(item=>item.categoryId===category.id).forEach(product=>{
        const row=makeNode("div","admin-stock-product");
        if(editingAdminProductId===product.id){
          const edit=makeNode("form","admin-stock-edit-form");
          const n=makeNode("input");n.name="name";n.value=product.name;n.required=true;n.setAttribute("aria-label","Nom du produit");
          const purchase=makeNode("input");purchase.name="purchasePriceHT";purchase.type="number";purchase.min="0";purchase.step="0.01";purchase.value=product.purchasePriceHT==null?"":String(product.purchasePriceHT);purchase.setAttribute("aria-label","Prix d’achat HT");
          const p=makeNode("input");p.name="price";p.type="number";p.min="0";p.step="0.01";p.value=product.price==null?"":String(product.price);p.setAttribute("aria-label","Prix de vente");
          const isKeg=isEmployeeKegCategory(category);
          const q=makeNode("input");q.name="quantity";q.type="number";q.min="0";q.step=isKeg?"1":"0.001";q.value=String(isKeg?Math.ceil(Math.max(0,Number(product.quantity)||0)-1e-9):Number(product.quantity)||0);q.required=true;q.setAttribute("aria-label",isKeg?"Nombre de fûts":"Quantité");
          const u=makeNode("input");u.name="unit";u.value=isKeg?"fût":product.unit||"unité";u.required=true;u.setAttribute("aria-label","Unité");if(isKeg)u.disabled=true;
          const save=makeNode("button","button button-primary","Enregistrer");save.type="submit";
          edit.append(n,purchase,p,q,u);appendEmployeeKegLinkFields(edit,category,product);edit.appendChild(save);edit.addEventListener("submit",event=>saveAdminProduct(event,product.id));
          row.appendChild(edit);
        }else{
          const info=makeNode("div","admin-stock-product-info");
          const priceInfo=[isEmployeeKegCategory(category)?Math.ceil(Math.max(0,Number(product.quantity)||0)-1e-9)+" fût(s) · "+(Number(product.quantity||0)*Number(product.kegVolumeL||0)).toFixed(2)+" L restants ("+Number(product.kegVolumeL||0)+" L/fût)":(Number(product.quantity)||0)+" "+(product.unit||"unité")];if(product.purchasePriceHT!=null&&product.purchasePriceHT!=="")priceInfo.push("Achat HT "+Number(product.purchasePriceHT).toFixed(2)+" €");if(product.price!=null&&product.price!=="")priceInfo.push("Vente "+Number(product.price).toFixed(2)+" €");
          info.append(makeNode("strong","",product.name),makeNode("small","",priceInfo.join(" · ")));
          row.append(info,makeButton("Modifier",()=>{editingAdminProductId=product.id;showEmployeeView("adminStocks");},"small-button"),
            makeButton(adminPendingDelete?.type==="product"&&adminPendingDelete.id===product.id?"Confirmer":"Supprimer",()=>removeAdminProduct(product.id),"small-button danger"));
        }
        list.appendChild(row);
      });
      if(!list.children.length)list.appendChild(makeNode("div","empty-state","Aucun produit dans cette catégorie."));
      panel.appendChild(list);
    }
  }
  host.appendChild(panel);
}
function requireAdminMode(){
  if(managerAdminMode)return true;
  showToast("Active d’abord le mode administrateur dans Plus.");
  showEmployeeView("more");
  return false;
}
function addAdminStockArea(event){
  event.preventDefault();if(!requireAdminMode())return;
  const name=event.currentTarget.elements.name.value.trim();if(!name)return;
  if(employeeState.stockAreas.some(item=>item.name.toLocaleLowerCase("fr-FR")===name.toLocaleLowerCase("fr-FR"))){showToast("Cet espace existe déjà.");return;}
  employeeState.stockAreas.push({id:"employee-area-"+Date.now().toString(36)+Math.random().toString(36).slice(2,6),name});
  saveEmployeeState();showEmployeeView("adminStocks");showToast("Espace ajouté.");
}
function removeAdminStockArea(areaId){
  if(!requireAdminMode())return;
  const area=employeeState.stockAreas.find(item=>item.id===areaId);if(!area)return;
  if(employeeState.stockAreas.length<=1){showToast("Conserve au moins un espace.");return;}
  if(adminPendingDelete?.type!=="area"||adminPendingDelete.id!==areaId){
    adminPendingDelete={type:"area",id:areaId};showEmployeeView("adminStocks");showToast("Appuie une seconde fois pour confirmer.");return;
  }
  const ids=employeeState.stockCategories.filter(item=>item.area===areaId).map(item=>item.id);
  employeeState.stockAreas=employeeState.stockAreas.filter(item=>item.id!==areaId);
  employeeState.stockCategories=employeeState.stockCategories.filter(item=>item.area!==areaId);
  employeeState.stockProducts=employeeState.stockProducts.filter(item=>!ids.includes(item.categoryId));
  adminPendingDelete=null;adminSelectedAreaId=null;adminSelectedCategoryId=null;
  saveEmployeeState();showEmployeeView("adminStocks");showToast("Espace et produits associés supprimés.");
}
function addAdminSubcategory(event,areaId){
  event.preventDefault();if(!requireAdminMode())return;
  const name=event.currentTarget.elements.name.value.trim();if(!name)return;
  if(employeeState.stockCategories.some(item=>item.area===areaId&&item.name.toLocaleLowerCase("fr-FR")===name.toLocaleLowerCase("fr-FR"))){showToast("Cette sous-catégorie existe déjà.");return;}
  employeeState.stockCategories.push({id:"employee-category-"+Date.now().toString(36)+Math.random().toString(36).slice(2,6),area:areaId,name});
  saveEmployeeState();showEmployeeView("adminStocks");showToast("Sous-catégorie ajoutée.");
}
function removeAdminSubcategory(categoryId){
  if(!requireAdminMode())return;
  if(!employeeState.stockCategories.some(item=>item.id===categoryId))return;
  if(adminPendingDelete?.type!=="category"||adminPendingDelete.id!==categoryId){
    adminPendingDelete={type:"category",id:categoryId};showEmployeeView("adminStocks");showToast("Appuie une seconde fois pour confirmer.");return;
  }
  employeeState.stockCategories=employeeState.stockCategories.filter(item=>item.id!==categoryId);
  employeeState.stockProducts=employeeState.stockProducts.filter(item=>item.categoryId!==categoryId);
  adminPendingDelete=null;adminSelectedCategoryId=null;
  saveEmployeeState();showEmployeeView("adminStocks");showToast("Sous-catégorie et produits associés supprimés.");
}
function addAdminProduct(event,categoryId){
  event.preventDefault();if(!requireAdminMode())return;
  const form=event.currentTarget;
  const name=form.elements.name.value.trim(),priceRaw=form.elements.price.value.trim(),purchaseRaw=form.elements.purchasePriceHT.value.trim(),price=priceRaw===""?null:Number(priceRaw),purchasePriceHT=purchaseRaw===""?null:Number(purchaseRaw),quantity=Number(form.elements.quantity.value),isKeg=isEmployeeKegCategory((employeeState.stockCategories||[]).find(c=>String(c.id)===String(categoryId))),kegVolumeL=Number(form.elements.kegVolumeL?.value),unit=isKeg?"fût":form.elements.unit.value.trim(),stockSourceKegProductId=String(form.elements.stockSourceKegProductId?.value||""),servingVolumeCl=Number(form.elements.servingVolumeCl?.value);
  if(!name||!unit||(isKeg&&(!Number.isInteger(quantity)||!Number.isFinite(kegVolumeL)||kegVolumeL<=0))||(priceRaw!==""&&(!Number.isFinite(price)||price<0))||(purchaseRaw!==""&&(!Number.isFinite(purchasePriceHT)||purchasePriceHT<0))||!Number.isFinite(quantity)||quantity<0){showToast("Vérifie le nom, le nombre de fûts et la contenance en L/fût. Les prix sont facultatifs.");return;}
  if(employeeState.stockProducts.some(item=>item.categoryId===categoryId&&item.name.toLocaleLowerCase("fr-FR")===name.toLocaleLowerCase("fr-FR"))){showToast("Ce produit existe déjà dans cette sous-catégorie.");return;}
  const keg=employeeState.stockProducts.find(item=>String(item.id)===stockSourceKegProductId&&isEmployeeKegCategory((employeeState.stockCategories||[]).find(c=>String(c.id)===String(item.categoryId))));if(stockSourceKegProductId&&(!keg||!Number.isFinite(servingVolumeCl)||servingVolumeCl<=0)){showToast("Choisis un fût valide et indique le volume servi en cl.");return;}
  employeeState.stockProducts.push({id:"employee-product-"+Date.now().toString(36)+Math.random().toString(36).slice(2,6),categoryId,name,price,purchasePriceHT,quantity,unit,kegVolumeL:isKeg?kegVolumeL:null,stockSourceKegProductId:stockSourceKegProductId||null,servingVolumeCl:stockSourceKegProductId?servingVolumeCl:null,updatedAt:new Date().toISOString()});
  saveEmployeeState();showEmployeeView("adminStocks");showToast("Produit ajouté au stock.");
}
function saveAdminProduct(event,productId){
  event.preventDefault();if(!requireAdminMode())return;
  const product=employeeState.stockProducts.find(item=>item.id===productId);if(!product)return;
  const form=event.currentTarget;
  const name=form.elements.name.value.trim(),priceRaw=form.elements.price.value.trim(),purchaseRaw=form.elements.purchasePriceHT.value.trim(),price=priceRaw===""?null:Number(priceRaw),purchasePriceHT=purchaseRaw===""?null:Number(purchaseRaw),quantity=Number(form.elements.quantity.value),isKeg=isEmployeeKegCategory((employeeState.stockCategories||[]).find(c=>String(c.id)===String(product.categoryId))),kegVolumeL=Number(form.elements.kegVolumeL?.value),unit=isKeg?"fût":form.elements.unit.value.trim(),stockSourceKegProductId=String(form.elements.stockSourceKegProductId?.value||""),servingVolumeCl=Number(form.elements.servingVolumeCl?.value);
  if(!name||!unit||(isKeg&&(!Number.isInteger(quantity)||!Number.isFinite(kegVolumeL)||kegVolumeL<=0))||(priceRaw!==""&&(!Number.isFinite(price)||price<0))||(purchaseRaw!==""&&(!Number.isFinite(purchasePriceHT)||purchasePriceHT<0))||!Number.isFinite(quantity)||quantity<0){showToast("Vérifie le nom, le nombre de fûts et la contenance en L/fût. Les prix sont facultatifs.");return;}
  if(employeeState.stockProducts.some(item=>item.id!==productId&&item.categoryId===product.categoryId&&item.name.toLocaleLowerCase("fr-FR")===name.toLocaleLowerCase("fr-FR"))){showToast("Un produit porte déjà ce nom dans cette sous-catégorie.");return;}
  const keg=employeeState.stockProducts.find(item=>String(item.id)===stockSourceKegProductId&&isEmployeeKegCategory((employeeState.stockCategories||[]).find(c=>String(c.id)===String(item.categoryId))));if(stockSourceKegProductId&&(!keg||!Number.isFinite(servingVolumeCl)||servingVolumeCl<=0)){showToast("Choisis un fût valide et indique le volume servi en cl.");return;}
  const quantityToSave=isKeg&&Math.ceil(Math.max(0,Number(product.quantity)||0)-1e-9)===quantity?Number(product.quantity)||0:quantity;
  if(isKeg&&(!Number.isInteger(quantity)||!Number.isFinite(kegVolumeL)||kegVolumeL<=0)){showToast("Vérifie le nombre de fûts et la contenance en L/fût.");return;}
  product.name=name;product.price=price;product.purchasePriceHT=purchasePriceHT;product.quantity=quantityToSave;product.unit=unit;product.kegVolumeL=isKeg?kegVolumeL:null;product.stockSourceKegProductId=stockSourceKegProductId||null;product.servingVolumeCl=stockSourceKegProductId?servingVolumeCl:null;product.updatedAt=new Date().toISOString();
  editingAdminProductId=null;saveEmployeeState();showEmployeeView("adminStocks");showToast("Stock mis à jour.");
}
function removeAdminProduct(productId){
  if(!requireAdminMode())return;
  if(!employeeState.stockProducts.some(item=>item.id===productId))return;
  if(adminPendingDelete?.type!=="product"||adminPendingDelete.id!==productId){
    adminPendingDelete={type:"product",id:productId};showEmployeeView("adminStocks");showToast("Appuie une seconde fois pour confirmer.");return;
  }
  employeeState.stockProducts=employeeState.stockProducts.filter(item=>item.id!==productId);
  adminPendingDelete=null;saveEmployeeState();showEmployeeView("adminStocks");showToast("Produit retiré du stock.");
}
function formatEmployeeDate(value){
  const date=new Date(value);
  if(Number.isNaN(date.getTime()))return value||"Date non précisée";
  return new Intl.DateTimeFormat("fr-FR",{weekday:"short",day:"2-digit",month:"2-digit",year:"numeric",hour:"2-digit",minute:"2-digit"}).format(date);
}
function readPadSharedOrders(){
  try{
    const shared=JSON.parse(localStorage.getItem(ATLAS_SHARED_STORAGE_KEY)||"{}");
    return Array.isArray(shared.serviceOrders)?shared.serviceOrders:[];
  }catch(error){return [];}
}
function isPadOrderFullyAcknowledged(order){
  const stations=[...new Set((order?.items||[])
    .flatMap(item=>Array.isArray(item?.stationIds)&&item.stationIds.length?item.stationIds:(item?.station&&item.station!=="none"?[item.station]:[]))
    .map(String))];
  return stations.length>0&&stations.every(station=>
    order.stationStatus?.[station]==="done"&&Boolean(order.stationAcknowledgedAt?.[station])
  );
}
function getPadOrdersForSession(session,sharedOrders=readPadSharedOrders()){
  if(!session)return [];
  const tableName=String(session.tableName||"").toLocaleLowerCase("fr-FR");
  const sessionOrders=Array.isArray(session.sentOrders)?session.sentOrders:[];
  const merged=new Map();
  sessionOrders.forEach(order=>{
    if(!order||order.source!=="employee-pad")return;
    const matchesSession=order.employeeSessionId===session.id;
    const matchesLegacy=!order.employeeSessionId&&String(order.tableName||"").toLocaleLowerCase("fr-FR")===tableName;
    if(matchesSession||matchesLegacy)merged.set(String(order.id),order);
  });
  // Le statut du poste est la source de vérité dans serviceOrders (écrans bar/cuisine).
  // On garde les articles de la copie de session, mais on ne laisse pas son ancien statut écraser le statut cloud.
  sharedOrders.forEach(order=>{
    if(!order||order.source!=="employee-pad")return;
    const matchesSession=order.employeeSessionId===session.id;
    const matchesLegacy=!order.employeeSessionId&&String(order.tableName||"").toLocaleLowerCase("fr-FR")===tableName;
    if(!matchesSession&&!matchesLegacy)return;
    const previous=merged.get(String(order.id))||{};
    merged.set(String(order.id),{...previous,...order,items:previous.items||order.items,stationStatus:order.stationStatus||previous.stationStatus||{},stationReceivedAt:order.stationReceivedAt||previous.stationReceivedAt||{},stationCompletedAt:order.stationCompletedAt||previous.stationCompletedAt||{},stationAcknowledgedAt:order.stationAcknowledgedAt||previous.stationAcknowledgedAt||{}});
  });
  return [...merged.values()]
    .sort((a,b)=>new Date(a.serverSentAt||a.createdAt)-new Date(b.serverSentAt||b.createdAt));
}
function getPadReadyStations(order){
  return getPadOrderStationKeys(order).filter(station=>
    order?.stationStatus?.[station]==="done"&&!order?.stationAcknowledgedAt?.[station]
  );
}
function getPadOverdueStations(order,now=Date.now()){
  return getPadOrderStationKeys(order).filter(station=>{
    if(order?.stationStatus?.[station]!=="done"||order?.stationAcknowledgedAt?.[station])return false;
    const completedValue=order.stationCompletedAt?.[station]||order.updatedAt||order.createdAt;
    const completedAt=Date.parse(completedValue);
    return Number.isFinite(completedAt)&&now-completedAt>=PAD_READY_ALERT_DELAY_MS;
  });
}
function getPadReadyStationsForSession(session,sharedOrders=readPadSharedOrders()){
  return [...new Set(getPadOrdersForSession(session,sharedOrders).flatMap(getPadReadyStations))];
}
function getPadOverdueStationsForSession(session,sharedOrders=readPadSharedOrders(),now=Date.now()){
  return [...new Set(getPadOrdersForSession(session,sharedOrders).flatMap(order=>getPadOverdueStations(order,now)))];
}
function formatPadElapsed(milliseconds){
  const total=Math.max(0,Math.floor(milliseconds/1000));
  const pad=value=>String(value).padStart(2,"0");
  const hours=Math.floor(total/3600);
  const minutes=Math.floor(total/60)%60;
  const seconds=total%60;
  return hours>0?hours+":"+pad(minutes)+":"+pad(seconds):pad(Math.floor(total/60))+":"+pad(seconds);
}
function getPadStationTimerData(order,station){
  const status=order.stationStatus?.[station]||"none";
  const sentValue=order.stationReceivedAt?.[station]||order.serverSentAt||order.createdAt;
  const sentAt=Date.parse(sentValue);
  const completedValue=order.stationCompletedAt?.[station]||order.updatedAt||sentValue;
  const completedAt=Date.parse(completedValue);
  const acknowledgedAt=Date.parse(order.stationAcknowledgedAt?.[station]||"");
  const preparingStart=Number.isFinite(sentAt)?sentAt:Date.now();
  if(status==="done"){
    const readyStart=Number.isFinite(completedAt)?completedAt:preparingStart;
    const acknowledged=Number.isFinite(acknowledgedAt);
    return {
      start:readyStart,
      stop:acknowledged?acknowledgedAt:Date.now(),
      finished:acknowledged,
      label:acknowledged?"Délai avant envoi":"Prête depuis",
      phase:acknowledged?"sent":"ready"
    };
  }
  return {
    start:preparingStart,
    stop:Date.now(),
    finished:false,
    label:"Temps de préparation",
    phase:"preparing"
  };
}
function createPadStationTimer(order,station,compact=false){
  const data=getPadStationTimerData(order,station);
  const row=makeNode(compact?"span":"div","pad-station-timer-row pad-station-timer-"+station+(compact?" compact":""));
  const label=getPadStationName(station);
  row.appendChild(makeNode("span","pad-station-timer-label",label+" · "+data.label));
  const timer=makeNode("strong","pad-order-elapsed pad-order-elapsed-"+station,formatPadElapsed(data.stop-data.start));
  timer.dataset.padOrderTimer="true";
  timer.dataset.startTime=String(data.start);
  timer.dataset.stopTime=String(data.stop);
  timer.dataset.finished=String(data.finished);
  timer.dataset.readyUnacknowledged=String(data.phase==="ready"&&!data.finished);
  timer.dataset.station=station;
  timer.dataset.orderId=String(order.id||"");
  row.appendChild(timer);
  return row;
}
function acknowledgePadOrderStation(orderId,station){
  let shared;
  try{shared=JSON.parse(localStorage.getItem(ATLAS_SHARED_STORAGE_KEY)||"{}");}
  catch(error){showToast("Impossible de lire la commande partagée.");return;}
  const order=(Array.isArray(shared.serviceOrders)?shared.serviceOrders:[]).find(item=>item.id===orderId);
  if(!order||order.stationStatus?.[station]!=="done")return;
  if(!order.stationAcknowledgedAt)order.stationAcknowledgedAt={};
  if(order.stationAcknowledgedAt[station])return;
  order.stationAcknowledgedAt[station]=new Date().toISOString();
  order.updatedAt=order.stationAcknowledgedAt[station];
  try{
    const session=(employeeState?.activeTables||[]).find(item=>item.id===order.employeeSessionId);
    if(session&&Array.isArray(session.sentOrders)){
      const sessionOrder=session.sentOrders.find(item=>item.id===orderId);
      if(sessionOrder){
        if(!sessionOrder.stationAcknowledgedAt)sessionOrder.stationAcknowledgedAt={};
        sessionOrder.stationAcknowledgedAt[station]=order.stationAcknowledgedAt[station];
        sessionOrder.updatedAt=order.updatedAt;
      }
    }
    localStorage.setItem(ATLAS_SHARED_STORAGE_KEY,JSON.stringify(shared));
    if(!saveEmployeeState({syncShared:true})){
      showToast("Confirmation enregistrée localement, mais synchronisation à vérifier.");
      return;
    }
    showEmployeeView(employeeView);
    showToast("Commande de "+getPadStationName(station)+" envoyée à la table.");
  }catch(error){showToast("Impossible d’enregistrer la confirmation d’envoi.");}
}
function updatePadOrderTimers(){
  const now=Date.now();
  const liveAlertKeys=new Set();
  const sharedOrders=readPadSharedOrders();
  const app=byId("employeeApp");
  const canNotify=document.visibilityState==="visible"&&app&&!app.hidden&&!employeeState?.isLocked;
  let hasNewAlert=false;

  // Le chronomètre et le poste passent en rouge après 60 secondes sans acquittement.
  document.querySelectorAll("[data-pad-order-timer]").forEach(timer=>{
    const start=Number(timer.dataset.startTime);
    const stop=timer.dataset.finished==="true"?Number(timer.dataset.stopTime):now;
    if(Number.isFinite(start)&&Number.isFinite(stop)){
      timer.textContent=formatPadElapsed(stop-start);
    }
    const overdue=timer.dataset.readyUnacknowledged==="true"&&Number.isFinite(start)&&now-start>=PAD_READY_ALERT_DELAY_MS;
    timer.classList.toggle("pad-overdue",overdue);
    const timerRow=timer.closest(".pad-station-timer-row");
    if(timerRow)timerRow.classList.toggle("pad-overdue",overdue);
    const stationCard=timer.closest(".pad-order-station-card");
    if(stationCard){
      stationCard.classList.toggle("pad-overdue",overdue);
      const label=stationCard.querySelector(".pad-ready-label");
      if(label&&overdue)label.textContent=getPadStationName(timer.dataset.station)+" · À RÉCUPÉRER";
      else if(label&&timer.dataset.readyUnacknowledged==="true")label.textContent=getPadStationName(timer.dataset.station)+" prêt · en attente d’envoi";
    }
  });

  // L'alerte est calculée sur toutes les tables de l'équipe, pas uniquement celles du propriétaire connecté.
  getAllEmployeeActiveTables().forEach(session=>{
    const sessionOrders=getPadOrdersForSession(session,sharedOrders);
    const overdueOrders=sessionOrders.map(order=>({order,stations:getPadOverdueStations(order,now)}))
      .filter(entry=>entry.stations.length);
    const overdueStations=[...new Set(overdueOrders.flatMap(entry=>entry.stations))];
    const readyStations=[...new Set(sessionOrders.flatMap(getPadReadyStations))];

    overdueOrders.forEach(({order,stations})=>stations.forEach(station=>{
      const alertKey=order.id+"::"+station;
      liveAlertKeys.add(alertKey);
      if(canNotify&&!padAlertedOrderStations.has(alertKey)){
        padAlertedOrderStations.add(alertKey);
        hasNewAlert=true;
      }
    }));

    document.querySelectorAll("[data-pad-table-session]").forEach(element=>{
      if(element.dataset.padTableSession!==String(session.id))return;
      element.classList.toggle("pad-table-overdue",overdueStations.length>0);
      element.setAttribute("aria-label","Reprendre la table "+session.tableName+", "+session.guests+" couverts"+(overdueStations.length?", commande en attente depuis plus d’une minute":""));
      const statusLabel=element.querySelector("[data-pad-table-alert-label]");
      if(statusLabel){
        statusLabel.textContent=overdueStations.length
          ?"À RÉCUPÉRER · "+overdueStations.map(station=>getPadStationName(station).toLocaleUpperCase("fr-FR")).join(" · ")
          :readyStations.map(station=>getPadStationName(station).toLocaleUpperCase("fr-FR")+" PRÊT").join(" · ");
      }
    });
    document.querySelectorAll("[data-pad-session-heading]").forEach(element=>{
      if(element.dataset.padSessionHeading===String(session.id)){
        element.classList.toggle("pad-table-overdue",overdueStations.length>0);
      }
    });
  });

  // Les rappels sont réarmés quand un poste est acquitté ou que le ticket n'est plus en retard.
  for(const key of padAlertedOrderStations){
    if(!liveAlertKeys.has(key))padAlertedOrderStations.delete(key);
  }

  // Une cloche et une vibration Android au déclenchement, une seule fois par bon + poste.
  if(hasNewAlert&&canNotify){
    playPadAlertBell();
    try{
      if(typeof navigator!=="undefined"&&typeof navigator.vibrate==="function"){
        navigator.vibrate([240,120,240]);
      }
    }catch(error){}
  }
}
function renderPadSentOrders(host,session){
  const orders=getPadOrdersForSession(session);
  if(!orders.length)return [];
  const readyStations=[];
  const section=makeNode("section","card pad-sent-orders");
  section.appendChild(makeNode("p","kicker","SUIVI DES COMMANDES"));
  const heading=makeNode("div","pad-sent-orders-heading");
  heading.appendChild(makeNode("h2","","Articles sur la table"));
  const tableTotal=makeNode("strong","pad-sent-orders-total","0,00 €");
  heading.appendChild(tableTotal);
  section.appendChild(heading);

  // Les menus restent une seule ligne tarifée ; leurs composants sont affichés dessous.
  const groupedItems=new Map();
  orders.forEach(order=>{
    (order.items||[]).filter(item=>!item.menuChild).forEach(item=>{
      const key=String(item.productId||"")+"|"+String(item.name||"").trim().toLocaleLowerCase("fr-FR")+"|"+String(item.unit||"unité")+"|"+String(item.cuisson||"")+"|"+(item.options||[]).map(option=>String(option.id)).sort().join(",")+"|"+String(item.note||"");
      const current=groupedItems.get(key)||{...item,quantity:0};
      current.quantity+=Number(item.quantity)||0;
      groupedItems.set(key,current);
    });
  });
  const lines=makeNode("div","pad-sent-order-lines");
  let tableAmount=0;
  groupedItems.forEach(item=>{
    const optionPrice=(item.options||[]).reduce((sum,option)=>sum+(Number(option.price)||0),0);
    tableAmount+=((Number(item.price)||0)+optionPrice)*(Number(item.quantity)||0);
    const row=makeNode("div",item.menuParent?"pad-sent-menu-line":"pad-sent-order-item");
    row.appendChild(makeNode("p",item.menuParent?"pad-sent-menu-title":"",item.quantity+" × "+(item.name||"Article")+(item.cuisson?" · "+item.cuisson:"")+((item.options||[]).length?" · "+item.options.map(option=>option.name).join(", "):"")+(item.note&&!item.menuParent?" · NOTE : "+item.note:"")));
    if(item.menuParent){
      (item.menuSelections||[]).slice().sort((a,b)=>(Number(a.stepIndex)||0)-(Number(b.stepIndex)||0)).forEach(selection=>{
        const optionLabel=(selection.options||[]).map(option=>option.name+(Number(option.price)>0?" (+"+Number(option.price).toFixed(2)+" €)":"")).join(", ");row.appendChild(makeNode("small","pad-sent-menu-component","- "+selection.name+(Number(selection.supplement)>0?" · "+Number(selection.supplement).toFixed(2)+" €":"")+(optionLabel?" · "+optionLabel:"")));
      });
    }
    lines.appendChild(row);
  });
  tableTotal.textContent=tableAmount.toLocaleString("fr-FR",{style:"currency",currency:"EUR"});
  section.appendChild(lines);

  // Les délais et actions ne restent visibles que tant que le poste n'a pas remis la commande.
  const pendingOrders=orders.filter(order=>
    getPadOrderStationKeys(order).some(station=>
      (order.stationStatus?.[station]||"none")!=="none"&&!order.stationAcknowledgedAt?.[station]
    )
  );
  pendingOrders.forEach(order=>{
    const stationWrap=makeNode("div","pad-order-stations");
    getPadOrderStationKeys(order).forEach(station=>{
      const status=order.stationStatus?.[station]||"none";
      if(status==="none"||order.stationAcknowledgedAt?.[station])return;
      const stationLabel=getPadStationName(station);
      const stationOverdue=status==="done"&&getPadOverdueStations(order).includes(station);
      const row=makeNode("div","pad-order-station-card pad-station-card-"+station+(status==="done"?" pad-ready-"+station:"")+(stationOverdue?" pad-overdue":""));
      const stateLabel=status==="done"
        ?(stationOverdue?stationLabel+" · À RÉCUPÉRER":stationLabel+" prêt · en attente d’envoi")
        :stationLabel+" · en préparation";
      row.appendChild(makeNode("strong","pad-ready-label",stateLabel));
      row.appendChild(createPadStationTimer(order,station));
      if(status==="done"){
        readyStations.push(station);
        row.appendChild(makeButton("Commande envoyée",()=>acknowledgePadOrderStation(order.id,station),"pad-acknowledge-button"));
      }
      stationWrap.appendChild(row);
    });
    if(stationWrap.childNodes.length) section.appendChild(stationWrap);
  });
  host.appendChild(section);
  return [...new Set(readyStations)];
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

function employeeTableLockKey(table){
  const tableName=String(table?.tableName||table?.name||"").trim();
  if(!tableName)throw new Error("Nom de table manquant : verrouillage impossible.");
  const normalized=tableName.toLocaleLowerCase("fr-FR").normalize("NFD")
    .replace(/[\u0300-\u036f]/g,"").replace(/[^a-z0-9 _.-]/g," ").replace(/\s+/g," ").trim();
  if(!normalized)throw new Error("Nom de table invalide : verrouillage impossible.");
  return "name:"+normalized;
}
let padTableLockTimer=null,padTableLockBusy=false,padHeldTableLock=null;
async function claimPadTableAccess(session){
 if(adminTableMode||adminPadHomeMode)return true;
 const key=employeeTableLockKey(session);
 try{
  const result=await window.AtlasCloud?.claimEmployeeTable?.(key,session.id,session.tableName,session.floorTableId||"");
  if(!result?.claimed){
   alert("Cette table est déjà utilisée par : "+(result?.ownerName||"un autre appareil")+".");
   return false;
  }
  padHeldTableLock={key,sessionId:String(session.id),tableName:String(session.tableName||""),floorTableId:String(session.floorTableId||"")};
  if(padTableLockTimer)clearInterval(padTableLockTimer);
  padTableLockTimer=setInterval(async()=>{
   if(padTableLockBusy||!padHeldTableLock||String(activeSessionId||"")!==padHeldTableLock.sessionId)return;
   padTableLockBusy=true;
   try{
    const renewed=await window.AtlasCloud?.claimEmployeeTable?.(padHeldTableLock.key,padHeldTableLock.sessionId,padHeldTableLock.tableName,padHeldTableLock.floorTableId);
    if(!renewed?.claimed){
     clearInterval(padTableLockTimer);padTableLockTimer=null;padHeldTableLock=null;
     activeSessionId=null;activeSessionOwnerId=null;activeSharedTable=null;
     showEmployeeView("home");
     alert("Cette table a été reprise par "+(renewed?.ownerName||"un autre appareil")+".");
    }
   }catch(error){console.warn("Renouvellement du verrou PAD impossible :",error);}
   finally{padTableLockBusy=false;}
  },10000);
  return true;
 }catch(error){showToast(error?.message||"Impossible de réserver cette table dans le cloud.");return false;}
}
async function releasePadTableAccess(){
 const lock=padHeldTableLock;padHeldTableLock=null;
 if(padTableLockTimer)clearInterval(padTableLockTimer);padTableLockTimer=null;
 if(!lock)return;
 try{await window.AtlasCloud?.releaseEmployeeTable?.(lock.key,lock.sessionId,lock.tableName,lock.floorTableId);}
 catch(error){console.warn("Libération du verrou PAD impossible :",error);}
}
function getAllEmployeeActiveTables(){
  // Le PAD intégré peut recevoir un instantané cloud incomplet ou de forme ancienne.
  // Normaliser les collections avant toute itération évite de faire planter l'écran entier.
  if(!employeeState||typeof employeeState!=="object")return [];
  const all=new Map();
  const sharedTables=Array.isArray(sharedActiveTables)?sharedActiveTables:[];
  const ownTables=Array.isArray(employeeState.activeTables)?employeeState.activeTables:[];
  sharedTables.forEach(session=>{
    if(!session||typeof session!=="object"||!session.id)return;
    const ownerId=String(session.ownerInviteId||session.employeeSessionKey||"");
    all.set(ownerId+"|"+String(session.id),{...session,ownerInviteId:ownerId});
  });
  const ownName=[employeeState.employee?.firstName,employeeState.employee?.lastName].filter(Boolean).join(" ").trim();
  const ownerId=getEmployeeSessionStorageKey();
  ownTables.forEach(session=>{
    if(!session||typeof session!=="object"||!session.id)return;
    all.set(ownerId+"|"+String(session.id),{...session,ownerInviteId:ownerId,employeeName:ownName});
  });
  return [...all.values()].sort((a,b)=>String(a.tableName||"").localeCompare(String(b.tableName||""),"fr",{numeric:true,sensitivity:"base"}));
}
function renderHome(host){
  const mine=(employeeState.activeTables||[]).map(session=>({...session,ownerInviteId:getEmployeeSessionStorageKey(),employeeName:[employeeState.employee?.firstName,employeeState.employee?.lastName].filter(Boolean).join(" ")}))
    .sort((a,b)=>String(a.tableName||"").localeCompare(String(b.tableName||""),"fr",{numeric:true,sensitivity:"base"}));
  const all=getAllEmployeeActiveTables();
  if(adminPadHomeMode)homeTableFilter="all";
  const active=adminPadHomeMode?all:(homeTableFilter==="all"?all:mine);
  const myOwnerId=getEmployeeSessionStorageKey();
  const foreignReadyStations=[...new Set(all
    .filter(session=>String(session.ownerInviteId||"")!==myOwnerId)
    .flatMap(session=>getPadReadyStationsForSession(session)))];
  host.append(pageHeading("ATLAS COLLABORATEUR","Tables ouvertes","Retrouve tes tables ou consulte celles de toute l'équipe."));
  if(!adminPadHomeMode){
    const filters=makeNode("div","button-row home-table-filter");
    const mineButton=makeButton("Mes tables",()=>{homeTableFilter="mine";showEmployeeView("home");},homeTableFilter==="mine"?"button button-primary":"small-button");
    const allButton=makeButton("Toutes les tables",()=>{homeTableFilter="all";showEmployeeView("home");},homeTableFilter==="all"?"button button-primary":"small-button");
    if(foreignReadyStations.length){
      allButton.className+=" home-table-filter-alert pad-table-ready "+foreignReadyStations.map(station=>"pad-ready-"+station).join(" ");
      allButton.setAttribute("aria-label","Toutes les tables : une commande d'un autre employé est prête");
    }
    filters.append(mineButton,allButton);
    host.appendChild(filters);
  }
  if(!active.length){
    const empty=makeNode("div","home-open-empty");
    empty.appendChild(makeNode("p","empty-state",homeTableFilter==="mine"?"Tu n'as pas encore ouvert de table.":"Aucune table n'est actuellement ouverte."));
    if(homeTableFilter==="mine")empty.appendChild(makeButton("＋ Ouvrir une table",()=>{
      activeSessionId=null;selectedStockArea=null;selectedCategoryId=null;showEmployeeView("service");
      const numberInput=byId("openTableForm")?.querySelector('[name="tableName"]');if(numberInput){numberInput.focus();numberInput.select();}
    },"button button-primary home-open-table-button"));
    host.appendChild(empty);
    return;
  }
  const grid=makeNode("div","employee-table-grid home-open-table-grid");
  active.forEach(session=>{
    const isMine=String(session.ownerInviteId||"")===getEmployeeSessionStorageKey();
    // Les états de préparation sont communs à toute l'équipe, quel que soit le propriétaire.
    const readyStations=getPadReadyStationsForSession(session);
    const overdueStations=getPadOverdueStationsForSession(session);
    const readyClass=readyStations.length?" pad-table-ready "+readyStations.map(station=>"pad-ready-"+station).join(" "):"";
    const overdueClass=overdueStations.length?" pad-table-overdue":"";
    const button=makeButton("",async()=>{
      if(!await claimPadTableAccess(session))return;
      activeSessionId=session.id;
      activeSessionOwnerId=isMine?getEmployeeSessionStorageKey():String(session.ownerInviteId||"");
      activeSharedTable=isMine?null:clone(session);
      selectedStockArea=null;selectedCategoryId=null;editingEmployeeTableField=null;
      showEmployeeView("service");
    },"employee-table-button is-open"+readyClass+overdueClass+(isMine?"":" is-other-open"));
    button.disabled=false;
    button.dataset.padTableSession=session.id;
    button.setAttribute("aria-label",isMine?"Reprendre la table "+session.tableName+", "+session.guests+" couverts":"Table "+session.tableName+" ouverte par "+(session.employeeName||"un autre employé"));
    const top=makeNode("div","employee-table-top");
    top.append(makeNode("strong","employee-table-number",session.tableName||"Table"),
      makeNode("span","employee-table-status","Ouverte"));
    const homeOrders=getPadOrdersForSession(session);
    const visibleItemCount=(session.items||[]).reduce((sum,item)=>sum+(Number(item.quantity)||1),0)
      +homeOrders.reduce((sum,order)=>sum+(order.items||[]).reduce((orderSum,item)=>orderSum+(Number(item.quantity)||1),0),0);
    button.append(top,
      makeNode("small","employee-table-room",session.roomName||"Service en cours"),
      makeNode("span","employee-table-seats",(Number(session.guests)||0)+" couverts"),
      makeNode("span","home-open-table-items",visibleItemCount+" article(s) sur la table"));
    if(!isMine){
      button.appendChild(makeNode("small","home-open-table-owner","Ouverte par "+(session.employeeName||"un autre employé")));
    }
    if(readyStations.length){
      const statusLabel=makeNode("span","pad-table-ready-label",overdueStations.length
        ?"À RÉCUPÉRER · "+overdueStations.map(station=>getPadStationName(station).toLocaleUpperCase("fr-FR")).join(" · ")
        :readyStations.map(station=>getPadStationName(station).toLocaleUpperCase("fr-FR")+" PRÊT").join(" · "));
      statusLabel.dataset.padTableAlertLabel="true";button.appendChild(statusLabel);
    }
    {
      const timers=makeNode("div","pad-home-order-timers");
      [...new Set(homeOrders.flatMap(getPadOrderStationKeys))].forEach(station=>{
        const stationOrder=[...homeOrders].reverse().find(order=>
          (order.stationStatus?.[station]||"none")!=="none"&&!order.stationAcknowledgedAt?.[station]
        );
        if(stationOrder)timers.appendChild(createPadStationTimer(stationOrder,station,true));
      });
      if(timers.childNodes.length)button.appendChild(timers);
    }
    grid.appendChild(button);
  });
  host.appendChild(grid);
  if(homeTableFilter==="mine"){
    const footer=makeNode("div","employee-table-footer home-open-table-footer");
    footer.appendChild(makeButton("＋ Ouvrir une nouvelle table",()=>{
      activeSessionId=null;selectedStockArea=null;selectedCategoryId=null;showEmployeeView("service");
    },"button button-primary"));
    host.appendChild(footer);
  }
}
function padReservationForCurrentService(tableName){
 const now=new Date(),today=reservationDateKey(now),current=String(now.getHours()).padStart(2,"0")+":"+String(now.getMinutes()).padStart(2,"0");
 let shared={};
 try{shared=window.AtlasCloud?.getState?.()||{};}catch(error){}
 const exception=shared.exceptions?.[today],dayIndex=(now.getDay()+6)%7,day=shared.weekly?.[dayIndex]||{};
 const services=exception?.type==="closed"?[]:
   exception?.type==="custom"?Object.entries(exception.services||{}).filter(([,v])=>v?.enabled).map(([key,v])=>({key,...v})):
   ["lunch","dinner"].filter(key=>day[key]?.enabled).map(key=>({key,...day[key]}));
 const activeServices=services.filter(service=>{
   const start=String(service.start||"").slice(0,5),end=String(service.end||"").slice(0,5);
   return start&&end&&current>=start&&current<end;
 });
 if(!activeServices.length)return null;
 const byId=new Map();
 [...(Array.isArray(employeeState.reservations)?employeeState.reservations:[]),
   ...(Array.isArray(shared.reservations)?shared.reservations:[])].forEach(item=>{if(item?.id)byId.set(String(item.id),item);});
 const wanted=String(tableName).trim().toLocaleLowerCase("fr-FR");
 return [...byId.values()].find(r=>{
   if(!r||!r.table||["cancelled","arrived","no_show"].includes(String(r.status||"").toLowerCase()))return false;
   if(String(r.table).trim().toLocaleLowerCase("fr-FR")!==wanted)return false;
   const d=reservationLocalDate(r.date);
   if(!d||reservationDateKey(d)!==today)return false;
   const time=String(d.getHours()).padStart(2,"0")+":"+String(d.getMinutes()).padStart(2,"0");
   return services.some(service=>{
     const start=String(service.start||"").slice(0,5),end=String(service.end||"").slice(0,5);
     return start&&end&&time>=start&&time<end;
   });
 })||null;
}
function confirmPadReservedTable(reservation,tableName){
 return new Promise(resolve=>{
  const overlay=makeNode("div","pad-action-confirm-overlay reserved-table-warning-overlay");
  const panel=makeNode("section","pad-action-confirm-dialog reserved-table-warning-dialog");
  panel.setAttribute("role","dialog");panel.setAttribute("aria-modal","true");
  panel.append(makeNode("p","reserved-table-warning-kicker","RÉSERVATION"),makeNode("h2","reserved-table-warning-title","Attention, la table est réservée"),makeNode("p","reserved-table-warning-detail","La table "+tableName+" est réservée pour "+reservation.name+" à "+new Date(reservation.date).toLocaleTimeString("fr-FR",{hour:"2-digit",minute:"2-digit"})+"."));
  const actions=makeNode("div","reserved-table-warning-actions");
  const finish=value=>{overlay.remove();resolve(value);};
  actions.append(makeButton("Annuler",()=>finish("cancel"),"reserved-table-warning-secondary"),makeButton("Ouvrir la table",()=>finish("open"),"reserved-table-warning-secondary"),makeButton("Réservation",()=>finish("reservation"),"reserved-table-warning-primary"));
  panel.appendChild(actions);overlay.appendChild(panel);overlay.addEventListener("click",event=>{if(event.target===overlay)finish("cancel");});document.body.appendChild(overlay);
 });
}
async function openConfiguredEmployeeTable(table){
  const existingShared=getAllEmployeeActiveTables().find(item=>item.floorTableId===table.id||
    (item.tableName===table.name&&(!item.roomId||item.roomId===table.roomId)));
  if(existingShared&&String(existingShared.ownerInviteId)!==getEmployeeSessionStorageKey()){
    if(!await claimPadTableAccess(existingShared))return;
    activeSessionOwnerId=String(existingShared.ownerInviteId||"");
    activeSharedTable=clone(existingShared);activeSessionId=existingShared.id;
    selectedStockArea=null;selectedCategoryId=null;showEmployeeView("service");return;
  }
  const reserved=padReservationForCurrentService(table.name);let reservedMode="open";if(reserved){reservedMode=await confirmPadReservedTable(reserved,table.name);if(reservedMode==="cancel")return;if(reservedMode==="reservation"){reserved.status="arrived";reserved.arrivedAt=new Date().toISOString();}}
  let session=employeeState.activeTables.find(item=>item.floorTableId===table.id||
    (item.tableName===table.name&&(!item.roomId||item.roomId===table.roomId)));
  const isNew=!session;
  if(!session){
    session={
      id:"session-"+Date.now().toString(36)+Math.random().toString(36).slice(2,6),
      tableName:table.name,guests:reservedMode==="reservation"?Math.max(1,Number(reserved?.guests)||1):table.seats,roomId:table.roomId,roomName:table.roomName,
      floorTableId:table.id,openedAt:new Date().toISOString(),items:[]
    };
  }
  if(!await claimPadTableAccess(session))return;
  if(reservedMode==="reservation")employeeState.reservations=employeeState.reservations.filter(item=>String(item.id)!==String(reserved.id));
  if(isNew)employeeState.activeTables.unshift(session);
  else{session.floorTableId=table.id;session.roomId=table.roomId;session.roomName=table.roomName;}
  activeSessionOwnerId=getEmployeeSessionStorageKey();activeSharedTable=null;
  activeSessionId=session.id;employeeState.floorPlanTableStates[table.id]=true;
  selectedStockArea=null;selectedCategoryId=null;showEmployeeView("service");saveEmployeeState({flush:true});
}
function inputField(label,name,value,type,placeholder){
  const wrap=makeNode("label","field");
  wrap.appendChild(makeNode("span","",label));
  const input=makeNode("input");
  input.name=name;input.type=type||"text";input.value=value??"";input.placeholder=placeholder||"";
  if(name==="guests"){input.min="1";input.step="1";input.inputMode="numeric";input.pattern="[0-9]*";}
  if(name==="table"){input.inputMode="numeric";input.pattern="[0-9]*";input.autocomplete="off";}
  if(type==="datetime-local")input.required=true;
  wrap.appendChild(input);
  return wrap;
}

let reservationCalendarDate=new Date();
let reservationCalendarOpen=false;
let reservationCalendarSlot=null;
function reservationLocalDate(value){
  const d=new Date(value);
  if(Number.isNaN(d.getTime()))return null;
  return d;
}
function reservationDateKey(date){
  const y=date.getFullYear(),m=String(date.getMonth()+1).padStart(2,"0"),d=String(date.getDate()).padStart(2,"0");
  return y+"-"+m+"-"+d;
}
function reservationDateTime(date,hour){
  const d=new Date(date);d.setHours(hour,0,0,0);
  return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0")+"T"+String(hour).padStart(2,"0")+":00";
}
function reservationWeekStart(value){
  const d=new Date(value);d.setHours(0,0,0,0);
  d.setDate(d.getDate()-((d.getDay()+6)%7));
  return d;
}
function reservationOpenForm(host,dateValue){
  const card=makeNode("section","card reservation-editor-card");
  card.append(makeNode("h2","","Nouvelle réservation"));
  const form=makeNode("form","form-grid");
  form.append(
    inputField("Nom du client","name","","text","Nom du client"),
    inputField("Téléphone","phone","","tel","Téléphone"),
    inputField("E-mail","email","","email","Adresse e-mail"),
    inputField("Nombre de personnes","guests","","number",""),
    inputField("Date et heure","date",dateValue||nextDateTime(),"datetime-local",""),
    inputField("Table (facultatif)","table","","text","")
  );
  const notes=inputField("Informations complémentaires","notes","","text","Notes pour l'équipe");
  notes.classList.add("field-wide");form.appendChild(notes);
  const submit=makeNode("button","button button-primary","Enregistrer la réservation");
  submit.type="submit";submit.style.gridColumn="1/-1";
  form.appendChild(submit);form.addEventListener("submit",saveReservationFromForm);
  card.appendChild(form);
  const cancel=makeButton("Annuler",()=>showEmployeeView("reservations"),"small-button");
  card.appendChild(cancel);host.appendChild(card);
  card.scrollIntoView({behavior:"smooth",block:"start"});
}
function showReservationDetails(reservation){
  const overlay=makeNode("div","pad-action-confirm-overlay reservation-detail-overlay");
  const panel=makeNode("section","pad-action-confirm-dialog reservation-detail-panel");
  panel.setAttribute("role","dialog");panel.setAttribute("aria-modal","true");
  const render=()=>{
    panel.replaceChildren();
    panel.append(makeNode("p","kicker","FICHE CLIENT"),makeNode("h2","",reservation.name+" · "+(reservation.guests||0)+" personne(s)"),
      makeNode("p","","Date et heure : "+formatEmployeeDate(reservation.date)),
      makeNode("p","","Téléphone : "+(reservation.phone||"Non renseigné")),
      makeNode("p","","E-mail : "+(reservation.email||"Non renseigné")),
      makeNode("p","","Table : "+(reservation.table||"À attribuer")),
      makeNode("p","","Note : "+(reservation.notes||"Aucune note")));
    const actions=makeNode("div","pad-action-confirm-buttons");
    actions.append(makeButton("Fermer",()=>overlay.remove(),"small-button"),
      makeButton("Modifier",()=>{renderEdit();},"button button-primary"),
      makeButton("Supprimer",()=>{overlay.remove();deleteReservation(reservation.id);},"small-button danger"));
    panel.appendChild(actions);
  };
  const renderEdit=()=>{
    panel.replaceChildren(makeNode("p","kicker","MODIFIER LA RÉSERVATION"),makeNode("h2","","Informations du client"));
    const form=makeNode("form","reservation-edit-form");
    const addField=(label,name,value,type="text")=>{
      const wrap=makeNode("label","reservation-edit-field");
      wrap.append(makeNode("span","",label));
      const input=document.createElement("input");input.name=name;input.type=type;input.value=value??"";
      if(name==="guests"){input.min="1";input.step="1";input.inputMode="numeric";input.pattern="[0-9]*";}
      if(name==="phone"){input.type="tel";input.inputMode="numeric";input.autocomplete="tel";}
      if(name==="table"){input.inputMode="numeric";input.pattern="[0-9]*";input.autocomplete="off";}
      wrap.appendChild(input);form.appendChild(wrap);
    };
    addField("Nom du client","name",reservation.name);
    addField("Nombre de personnes","guests",reservation.guests,"number");
    addField("Date et heure","date",String(reservation.date||"").slice(0,16),"datetime-local");
    addField("Téléphone","phone",reservation.phone);
    addField("E-mail","email",reservation.email,"email");
    addField("Table","table",reservation.table);
    addField("Note / informations complémentaires","notes",reservation.notes);
    const actions=makeNode("div","pad-action-confirm-buttons");
    const cancel=makeButton("Retour",render,"small-button");
    const save=makeNode("button","button button-primary","Enregistrer les modifications");save.type="submit";
    actions.append(cancel,save);form.appendChild(actions);
    form.addEventListener("submit",event=>{
      event.preventDefault();
      const data=new FormData(form);
      const name=String(data.get("name")||"").trim(),guests=Number(data.get("guests"));
      const date=String(data.get("date")||"");
      if(!name||!Number.isInteger(guests)||guests<1||!date){showToast("Vérifie le nom, les couverts et la date.");return;}
      Object.assign(reservation,{name,guests,date,phone:String(data.get("phone")||"").trim(),email:String(data.get("email")||"").trim(),table:String(data.get("table")||"").trim(),notes:String(data.get("notes")||"").trim()});
      saveEmployeeState();overlay.remove();showEmployeeView("reservations");showToast("Réservation modifiée.");
    });
    panel.appendChild(form);
  };
  render();overlay.appendChild(panel);
  overlay.addEventListener("click",event=>{if(event.target===overlay)overlay.remove();});
  document.body.appendChild(overlay);
}
function showReservationDatePicker(){
  const selected=new Date(reservationCalendarDate);selected.setHours(0,0,0,0);
  let month=new Date(selected.getFullYear(),selected.getMonth(),1);
  const overlay=makeNode("div","pad-action-confirm-overlay reservation-date-overlay");
  const panel=makeNode("section","pad-action-confirm-dialog reservation-date-dialog");
  panel.setAttribute("role","dialog");panel.setAttribute("aria-modal","true");
  const render=()=>{
    panel.replaceChildren();
    const header=makeNode("div","reservation-date-header");
    header.append(makeButton("‹",()=>{month.setMonth(month.getMonth()-1);render();},"small-button"),
      makeNode("strong","",new Intl.DateTimeFormat("fr-FR",{month:"long",year:"numeric"}).format(month)),
      makeButton("›",()=>{month.setMonth(month.getMonth()+1);render();},"small-button"));
    panel.append(makeNode("p","kicker","CHOISIR UNE DATE"),header);
    const grid=makeNode("div","reservation-date-grid");
    ["Lun","Mar","Mer","Jeu","Ven","Sam","Dim"].forEach(label=>grid.appendChild(makeNode("div","reservation-date-weekday",label)));
    const firstOffset=(month.getDay()+6)%7;
    const daysInMonth=new Date(month.getFullYear(),month.getMonth()+1,0).getDate();
    for(let i=0;i<firstOffset;i++)grid.appendChild(makeNode("div","reservation-date-empty",""));
    for(let n=1;n<=daysInMonth;n++){
      const d=new Date(month.getFullYear(),month.getMonth(),n,12);
      const isSelected=reservationDateKey(d)===reservationDateKey(selected);
      const isToday=reservationDateKey(d)===reservationDateKey(new Date());
      const btn=makeButton(String(n),()=>{
        reservationCalendarDate=d;overlay.remove();showEmployeeView("reservations");
      },"reservation-date-day"+(isSelected?" selected":"")+(isToday?" today":""));
      grid.appendChild(btn);
    }
    panel.appendChild(grid);
    panel.append(makeButton("Aujourd'hui",()=>{reservationCalendarDate=new Date();overlay.remove();showEmployeeView("reservations");},"small-button"),
      makeButton("Fermer",()=>overlay.remove(),"small-button"));
  };
  render();overlay.appendChild(panel);
  overlay.addEventListener("click",event=>{if(event.target===overlay)overlay.remove();});
  document.body.appendChild(overlay);
}
function renderReservationCalendar(host){
  const card=makeNode("section","card reservation-calendar-card");
  const day=new Date(reservationCalendarDate);day.setHours(0,0,0,0);
  const dateLabel=new Intl.DateTimeFormat("fr-FR",{weekday:"long",day:"numeric",month:"long",year:"numeric"}).format(day);
  const top=makeNode("div","reservation-calendar-top");
  const previousDay=makeButton("‹",()=>{reservationCalendarDate.setDate(reservationCalendarDate.getDate()-1);showEmployeeView("reservations");},"small-button");
  const datePickerWrap=makeNode("div","reservation-calendar-date-picker-wrap");
  const dateButton=makeButton(dateLabel+"  ▾",()=>showReservationDatePicker(),"reservation-calendar-date-button");
  datePickerWrap.appendChild(dateButton);
  const nextDay=makeButton("›",()=>{reservationCalendarDate.setDate(reservationCalendarDate.getDate()+1);showEmployeeView("reservations");},"small-button");
  top.append(previousDay,datePickerWrap,nextDay);
  card.append(makeNode("p","kicker","CALENDRIER DES RÉSERVATIONS"),makeNode("h2","","Planning journalier"),top);
  const grid=makeNode("div","reservation-calendar-grid reservation-calendar-daily");
  const head=makeNode("div","reservation-calendar-row reservation-calendar-head");
  head.append(makeNode("div","reservation-calendar-time","Heure"),
    makeNode("div","reservation-calendar-day",dateLabel));
  grid.appendChild(head);
  const key=reservationDateKey(day);
  for(let hour=10;hour<=22;hour++){
    const row=makeNode("div","reservation-calendar-row");
    row.appendChild(makeNode("div","reservation-calendar-time",String(hour).padStart(2,"0")+":00"));
    const matches=employeeState.reservations.filter(item=>{
      const d=reservationLocalDate(item.date);return d&&reservationDateKey(d)===key&&d.getHours()===hour;
    }).sort((a,b)=>new Date(a.date)-new Date(b.date));
    const slot=makeButton(matches.length?matches.length+" réservation(s)":"+",
      ()=>{reservationCalendarSlot={date:key,hour,reservations:matches};showReservationSlot(host,day,hour,matches);},
      "reservation-calendar-slot"+(matches.length?" has-reservations":""));
    slot.title=matches.length?matches.map(item=>item.name).join(", "):"Ajouter une réservation à "+hour+"h";
    row.appendChild(slot);
    grid.appendChild(row);
  }
  card.appendChild(grid);
  card.appendChild(makeButton("Aujourd'hui",()=>{reservationCalendarDate=new Date();showEmployeeView("reservations");},"small-button"));
  card.appendChild(makeButton("Fermer le calendrier",()=>{reservationCalendarOpen=false;showEmployeeView("reservations");},"small-button"));
  host.appendChild(card);
}
function showReservationSlot(host,day,hour,matches){
  const overlay=makeNode("div","pad-action-confirm-overlay reservation-slot-overlay");
  const panel=makeNode("section","pad-action-confirm-dialog reservation-slot-panel");
  panel.setAttribute("role","dialog");panel.setAttribute("aria-modal","true");
  const dateText=new Intl.DateTimeFormat("fr-FR",{weekday:"long",day:"numeric",month:"long",year:"numeric"}).format(day);
  panel.append(makeNode("p","kicker","RÉSERVATIONS DU CRÉNEAU"),makeNode("h2","",dateText+" · "+String(hour).padStart(2,"0")+"h"));
  if(matches.length){
    matches.forEach(item=>{
      panel.appendChild(makeButton(item.name+" · "+(item.guests||0)+" pers. · "+new Date(item.date).toLocaleTimeString("fr-FR",{hour:"2-digit",minute:"2-digit"}),
        ()=>{overlay.remove();showReservationDetails(item);},"reservation-slot-item"));
    });
  }else{
    panel.appendChild(makeNode("p","muted","Aucune réservation sur ce créneau."));
  }
  panel.appendChild(makeButton("Ajouter une réservation",()=>{overlay.remove();reservationOpenForm(host,reservationDateTime(day,hour));},"button button-primary"));
  panel.appendChild(makeButton("Fermer",()=>overlay.remove(),"small-button"));
  overlay.appendChild(panel);
  overlay.addEventListener("click",event=>{if(event.target===overlay)overlay.remove();});
  document.body.appendChild(overlay);
}
function renderReservations(host){
  host.append(pageHeading("CLIENTS","Réservations","Réservations du service en cours et calendrier complet partagé avec l'administration."));
  if(reservationCalendarOpen){renderReservationCalendar(host);return;}
  const now=new Date(),today=reservationDateKey(now);
  // Lire directement le dernier état partagé géré par Atlas Cloud.
  // La copie locale du Pad peut être plus ancienne que le planning ou les réservations Admin.
  let sharedSchedule={};
  try{sharedSchedule=window.AtlasCloud?.getState?.()||JSON.parse(localStorage.getItem(ATLAS_SHARED_STORAGE_KEY)||"{}")||{};}catch(error){}
  const exception=sharedSchedule.exceptions?.[today];
  const dayIndex=(now.getDay()+6)%7;
  const daySchedule=sharedSchedule.weekly?.[dayIndex]||{};
  const configuredServices=exception?.type==="closed"?[]:
    exception?.type==="custom"?Object.entries(exception.services||{}).filter(([,service])=>service?.enabled).map(([key,service])=>({key,...service})):
    ["lunch","dinner"].filter(key=>daySchedule[key]?.enabled).map(key=>({key,...daySchedule[key]}));
  const currentService=configuredServices.find(service=>{
    const start=String(service.start||"").slice(0,5),end=String(service.end||"").slice(0,5);
    const current=String(now.getHours()).padStart(2,"0")+":"+String(now.getMinutes()).padStart(2,"0");
    return start&&end&&current>=start&&current<end;
  });
  const serviceStart=currentService?.start||"",serviceEnd=currentService?.end||"";
  // Fusionner l'état cloud et la copie employé par identifiant : une copie locale
  // momentanément ancienne ne doit pas faire disparaître une réservation récente.
  const reservationMap=new Map();
  [...(Array.isArray(employeeState.reservations)?employeeState.reservations:[]),
    ...(Array.isArray(sharedSchedule.reservations)?sharedSchedule.reservations:[])].forEach(item=>{
      if(item&&item.id)reservationMap.set(String(item.id),item);
    });
  const reservationsSource=[...reservationMap.values()];
  const currentReservations=reservationsSource.filter(item=>{
    if(["cancelled","arrived","no_show"].includes(String(item.status||"").toLowerCase()))return false;
    const d=reservationLocalDate(item.date);
    if(!d||reservationDateKey(d)!==today)return false;
    const time=String(d.getHours()).padStart(2,"0")+":"+String(d.getMinutes()).padStart(2,"0");
    return configuredServices.some(service=>{
      const start=String(service.start||"").slice(0,5),end=String(service.end||"").slice(0,5);
      return start&&end&&time>=start&&time<end;
    });
  }).sort((a,b)=>new Date(a.date)-new Date(b.date));
  const serviceCard=makeNode("section","card reservation-service-card");
  const serviceLabel=currentService?(currentService.key==="lunch"?"Service du midi":currentService.key==="dinner"?"Service du soir":"Service en cours"):"Aucun service en cours";
  serviceCard.append(makeNode("p","kicker","SERVICE EN COURS"),makeNode("h2","",serviceLabel));
  if(currentReservations.length){
    currentReservations.forEach(item=>{
      const row=makeNode("article","reservation-service-item");
      row.append(makeNode("strong","",item.name+" · "+(item.guests||0)+" pers. · "+new Date(item.date).toLocaleTimeString("fr-FR",{hour:"2-digit",minute:"2-digit"})),
        makeNode("p","reservation-service-meta","Table - "+(item.table||"À attribuer")),
        makeNode("p","reservation-service-meta","Note - "+(item.notes||"Aucune note")));
      const actions=makeNode("div","reservation-service-actions");
      actions.append(makeButton("Arrivé",()=>markEmployeeReservationArrived(item.id),"button button-primary"),
        makeButton("Détails",()=>showReservationDetails(item),"small-button"));
      row.appendChild(actions);serviceCard.appendChild(row);
    });
  }else serviceCard.appendChild(makeNode("p","muted",currentService?"Aucune réservation pour ce service.":"Aucune réservation pour les services configurés aujourd’hui."));
  serviceCard.appendChild(makeButton("+ de réservations",()=>{reservationCalendarOpen=true;reservationCalendarDate=new Date();showEmployeeView("reservations");},"button button-primary"));
  serviceCard.appendChild(makeButton("＋ Ajouter une réservation",()=>reservationOpenForm(host,nextDateTime()),"small-button"));
  host.appendChild(serviceCard);
}

function showPadTableNumberDialog(reservationName){
  return new Promise(resolve=>{
    const overlay=makeNode("div","pad-action-confirm-overlay pad-table-number-overlay");
    const dialog=makeNode("section","pad-action-confirm-dialog pad-table-number-dialog");
    dialog.setAttribute("role","dialog");
    dialog.setAttribute("aria-modal","true");
    const kicker=makeNode("p","kicker","ARRIVÉE RÉSERVATION");
    const heading=makeNode("h2","","Attribuer une table");
    const description=makeNode("p","muted","La réservation de "+reservationName+" n'a pas encore de table. Saisis son numéro pour ouvrir directement la table sur le PAD.");
    const input=document.createElement("input");
    input.type="text";
    input.inputMode="numeric";
    input.pattern="[0-9]*";
    input.autocomplete="off";
    input.placeholder="N° de table";
    input.className="pad-table-number-input";
    input.setAttribute("aria-label","Numéro de table");
    const actions=makeNode("div","pad-action-confirm-buttons");
    let finished=false;
    const finish=value=>{
      if(finished)return;
      finished=true;
      overlay.remove();
      resolve(value);
    };
    const cancel=makeButton("Annuler",()=>finish(null),"small-button");
    const confirmButton=makeButton("Ouvrir la table",()=>finish(input.value.trim()),"button button-primary");
    input.addEventListener("keydown",event=>{
      if(event.key==="Enter"){event.preventDefault();confirmButton.click();}
      if(event.key==="Escape")finish(null);
    });
    overlay.addEventListener("click",event=>{if(event.target===overlay)finish(null);});
    dialog.append(kicker,heading,description,input,actions);
    actions.append(cancel,confirmButton);
    overlay.appendChild(dialog);
    document.body.appendChild(overlay);
    requestAnimationFrame(()=>{input.focus();input.click();});
  });
}

function showReservationTableChoice(reservation,currentTable,otherTable){
  return new Promise(resolve=>{
    const overlay=makeNode("div","pad-action-confirm-overlay reservation-table-choice-overlay");
    const panel=makeNode("section","pad-action-confirm-dialog reservation-table-choice-panel");
    panel.setAttribute("role","dialog");panel.setAttribute("aria-modal","true");
    panel.append(makeNode("p","kicker","TABLE DÉJÀ OUVERTE"),makeNode("h2","","Choisir comment installer "+reservation.name),
      makeNode("p","muted","La table "+currentTable+" est déjà ouverte. Tu peux y associer cette réservation ou choisir une autre table."));
    const actions=makeNode("div","reservation-table-choice-actions");
    const finish=value=>{overlay.remove();resolve(value);};
    actions.append(
      makeButton("Fusionner avec la table "+currentTable,()=>finish({mode:"merge",table:currentTable}),"button button-primary"),
      makeButton("Choisir une autre table",()=>finish({mode:"other"}),"small-button"),
      makeButton("Annuler",()=>finish(null),"small-button")
    );
    panel.appendChild(actions);overlay.appendChild(panel);
    overlay.addEventListener("click",event=>{if(event.target===overlay)finish(null);});
    document.body.appendChild(overlay);
  });
}
function choosePadReservationOwner(reservation){
  return new Promise(resolve=>{
    document.querySelector(".reservation-owner-overlay")?.remove();
    const overlay=makeNode("div","pad-action-confirm-overlay reservation-owner-overlay");
    const panel=makeNode("section","pad-action-confirm-dialog reservation-owner-dialog");
    panel.setAttribute("role","dialog");panel.setAttribute("aria-modal","true");
    panel.append(makeNode("p","kicker","ARRIVÉE RÉSERVATION"),makeNode("h2","","Choisir le propriétaire"),makeNode("p","muted","Qui sera responsable de la table de "+reservation.name+" ?"));
    const select=document.createElement("select");select.className="reservation-owner-select";select.add(new Option("Sélectionner un employé",""));
    (employeeState.teamEmployees||[]).forEach(item=>{const name=[item.firstName,item.lastName].filter(Boolean).join(" ").trim();if(item.id&&name)select.add(new Option(name,item.id));});
    const actions=makeNode("div","pad-action-confirm-buttons");
    const finish=value=>{overlay.remove();resolve(value);};
    actions.append(makeButton("Annuler",()=>finish(null),"small-button"),makeButton("Continuer",()=>{if(!select.value){showToast("Choisis un propriétaire.");return;}finish(select.value);},"button button-primary"));
    panel.append(select,actions);overlay.appendChild(panel);overlay.addEventListener("click",event=>{if(event.target===overlay)finish(null);});document.body.appendChild(overlay);select.focus();
  });
}
async function markEmployeeReservationArrived(id){
  const index=employeeState.reservations.findIndex(item=>item.id===id);if(index<0)return;
  const reservation=employeeState.reservations[index];
  const ownerId=await choosePadReservationOwner(reservation);if(!ownerId)return;
  const owner=(employeeState.teamEmployees||[]).find(item=>String(item.id)===String(ownerId));if(!owner)return;
  let tableName=String(reservation.table||"").trim();
  if(!tableName){tableName=await showPadTableNumberDialog(reservation.name);if(tableName===null)return;if(!tableName){showToast("Saisis un numéro de table.");return;}}
  const normalized=tableName.toLocaleLowerCase("fr-FR");
  const isCurrentOwner=String(ownerId)===getEmployeeSessionStorageKey();
  let existingSession=isCurrentOwner?employeeState.activeTables.find(item=>String(item.tableName||"").toLocaleLowerCase("fr-FR")===normalized):sharedActiveTables.find(item=>String(item.tableName||"").toLocaleLowerCase("fr-FR")===normalized);
  if(existingSession){const choice=await showReservationTableChoice(reservation,tableName);if(!choice)return;if(choice.mode!=="merge"){const alternative=await showPadTableNumberDialog(reservation.name);if(alternative===null)return;if(!alternative)return;tableName=alternative.trim();}}
  const configuredTable=getConfiguredEmployeeTables().find(item=>item.name.toLocaleLowerCase("fr-FR")===tableName.toLocaleLowerCase("fr-FR"));
  if(configuredTable)employeeState.floorPlanTableStates[configuredTable.id]=true;
  const ownerName=[owner.firstName,owner.lastName].filter(Boolean).join(" ").trim();
  if(isCurrentOwner){
    if(existingSession){existingSession.guests=(Number(existingSession.guests)||0)+(Number(reservation.guests)||0);existingSession.reservationIds=[...(existingSession.reservationIds||[]),reservation.id];existingSession.reservationNames=[...(existingSession.reservationNames||[]),reservation.name];}
    else employeeState.activeTables.unshift({id:"session-arrival-"+Date.now().toString(36)+Math.random().toString(36).slice(2,7),tableName,guests:Math.max(1,Number(reservation.guests)||1),openedAt:new Date().toISOString(),employeeName:ownerName,employeeSessionKey:String(ownerId),ownerInviteId:String(ownerId),floorTableId:configuredTable?.id||"",items:[],arrivedReservation:true,reservationId:reservation.id,reservationName:reservation.name});
    activeSessionOwnerId=String(ownerId);activeSharedTable=null;activeSessionId=employeeState.activeTables[0].id;
    saveEmployeeState({flush:true});
  }else{
    const session={id:"session-arrival-"+Date.now().toString(36)+Math.random().toString(36).slice(2,7),tableName,guests:Math.max(1,Number(reservation.guests)||1),openedAt:new Date().toISOString(),employeeName:ownerName,employeeSessionKey:String(ownerId),ownerInviteId:String(ownerId),floorTableId:configuredTable?.id||"",items:[],arrivedReservation:true,reservationId:reservation.id,reservationName:reservation.name};
    try{const result=await window.AtlasCloud.updateEmployeeTable(String(ownerId),session,"save");if(!result?.saved){showToast("Impossible d'attribuer la table à cet employé dans le cloud.");return;}syncEmployeeSharedFromAtlas(false);activeSessionOwnerId=String(ownerId);activeSharedTable=clone(session);activeSessionId=session.id;}
    catch(error){showToast(error?.message||"Impossible d'ouvrir la table pour cet employé.");return;}
  }
  employeeState.reservations.splice(index,1);saveEmployeeState({flush:true,syncForeignTable:false});showEmployeeView("service");showToast("Réservation arrivée. Table "+tableName+" attribuée à "+ownerName+".");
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
  saveEmployeeState();showEmployeeView("reservations");showToast("Réservation enregistrée.");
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
function isEmployeeRequestCompleted(request){
  return ["accepted","accepted-unassigned","rejected"].includes(request?.status);
}
function openEmployeeRequestHistory(filter="all"){
  renderEmployeeRequestHistory(filter);
}
function renderEmployeeRequestHistory(filter="all",showFilters=false){
  document.querySelector(".pad-request-history-overlay")?.remove();
  const overlay=makeNode("div","pad-request-history-overlay");
  const modal=makeNode("section","pad-request-history-modal");
  const header=makeNode("div","pad-request-history-header");
  const heading=makeNode("div","");
  heading.append(makeNode("span","eyebrow","DEMANDES TRAITÉES"),makeNode("h2","","Historique des demandes"));
  header.append(heading,makeButton("Fermer",()=>overlay.remove(),"small-button"));
  modal.appendChild(header);
  const filters=makeNode("div","pad-request-history-filters");
  [["all","Toutes"],["accepted","Acceptées"],["rejected","Refusées"]].forEach(([value,label])=>{
    filters.appendChild(makeButton(label,()=>renderEmployeeRequestHistory(value,true),"small-button"+(filter===value?" active":"")));
  });
  modal.appendChild(makeButton("Filtrer",()=>renderEmployeeRequestHistory(filter,!showFilters),"small-button"));
  if(showFilters)modal.appendChild(filters);
  const list=makeNode("div","pad-request-history-list");
  const records=employeeState.requests
    .filter(isEmployeeRequestCompleted)
    .filter(request=>filter==="all"||(filter==="accepted"?["accepted","accepted-unassigned"].includes(request.status):request.status==="rejected"))
    .sort((a,b)=>new Date(b.resolvedAt||b.createdAt||0)-new Date(a.resolvedAt||a.createdAt||0));
  if(!records.length)list.appendChild(makeNode("p","empty-state","Aucune demande dans cette catégorie."));
  records.forEach(request=>{
    const card=makeNode("article","card list-card");
    const main=makeNode("div","list-main");
    main.append(
      makeNode("strong","",request.name+" · "+request.guests+" personne(s)"),
      makeNode("p","",formatEmployeeDate(request.date)),
      makeNode("p","",(request.phone||"Téléphone non renseigné")+" · "+(request.email||"E-mail non renseigné"))
    );
    main.appendChild(makeNode("span","status-pill "+(request.status==="rejected"?"rejected":"accepted"),request.status==="rejected"?"Refusée":request.status==="accepted-unassigned"?"Acceptée · table à attribuer":"Acceptée"));
    if(request.notes)main.appendChild(makeNode("p","",request.notes));
    card.appendChild(main);
    if(request.status==="accepted-unassigned"){
      card.appendChild(makeButton("Attribuer une table",()=>{overlay.remove();showToast("Cette demande a été acceptée. Attribue la table depuis Atlas Admin.");},"small-button"));
    }
    list.appendChild(card);
  });
  modal.appendChild(list);overlay.appendChild(modal);
  overlay.addEventListener("click",event=>{if(event.target===overlay)overlay.remove();});
  document.body.appendChild(overlay);
}
function renderRequests(host){
  const pendingRequests=employeeState.requests
    .filter(r=>r.status==="pending"||r.status==="later")
    .sort((a,b)=>new Date(b.createdAt||0)-new Date(a.createdAt||0));
  const completedCount=employeeState.requests.filter(isEmployeeRequestCompleted).length;
  host.append(pageHeading("RÉSERVATIONS ENTRANTES","Demandes clients",pendingRequests.length+" demande(s) à traiter · synchronisation avec Atlas Admin."));
  const toolbar=makeNode("div","pad-request-toolbar");
  toolbar.append(makeNode("strong","","Demandes en attente : "+pendingRequests.length),
    makeButton("Historique ("+completedCount+")",()=>openEmployeeRequestHistory("all"),"small-button"));
  host.appendChild(toolbar);
  if(!pendingRequests.length){
    host.appendChild(makeNode("div","empty-state",employeeState.requests.length?"Toutes les demandes ont été traitées. Consulte l'historique.":"Aucune demande client pour le moment."));
    return;
  }
  pendingRequests.forEach(request=>{
    const card=makeNode("article","card list-card");
    const main=makeNode("div","list-main");
    main.append(
      makeNode("strong","",request.name+" · "+request.guests+" personne(s)"),
      makeNode("p","",formatEmployeeDate(request.date)),
      makeNode("p","",(request.phone||"Téléphone non renseigné")+" · "+(request.email||"E-mail non renseigné")),
      makeNode("p","",request.notes||"Aucun message")
    );
    main.appendChild(makeNode("span","status-pill pending",request.status==="pending"?"En attente":"À traiter"));
    const actions=makeNode("div","list-actions");
    actions.append(
      makeButton("Accepter",()=>acceptEmployeeRequest(request.id),"small-button"),
      makeButton("Plus tard",()=>updateEmployeeRequest(request.id,"later"),"small-button"),
      makeButton("Refuser",()=>updateEmployeeRequest(request.id,"rejected"),"small-button danger")
    );
    card.append(main,actions);host.appendChild(card);
  });
}
function updateEmployeeRequest(id,status){
  const request=employeeState.requests.find(r=>r.id===id);if(!request)return;
  request.status=status;
  if(status==="rejected"){request.resolvedAt=new Date().toISOString();request.history=Array.isArray(request.history)?request.history:[];request.history.unshift({action:"Demande refusée.",date:request.resolvedAt});}
  saveEmployeeState();showEmployeeView("requests");
}
function acceptEmployeeRequest(id){
  const request=employeeState.requests.find(r=>r.id===id);if(!request)return;
  request.status="accepted";request.resolvedAt=new Date().toISOString();
  request.history=Array.isArray(request.history)?request.history:[];
  request.history.unshift({action:"Demande acceptée.",date:request.resolvedAt});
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
  if(!employeeState.floorPlanConfigured){host.appendChild(makeNode("div","empty-state","Aucun plan personnalisé configuré pour le moment."));return;}
  if(!rooms.length){host.appendChild(makeNode("div","empty-state","Aucune salle configurée."));return;}
  const tabs=makeNode("div","room-tabs");
  if(!selectedRoomId||!rooms.some(r=>r.id===selectedRoomId))selectedRoomId=rooms[0].id;
  rooms.forEach(room=>tabs.appendChild(makeButton(room.name,()=>{selectedRoomId=room.id;showEmployeeView("plan");saveEmployeeState();},"room-tab"+(room.id===selectedRoomId?" active":""))));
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
      const session=getAllEmployeeActiveTables().find(active=>active.floorTableId===table.id||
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
  const active=employeeState.activeTables||[];
  const selected=getCurrentEmployeeSession();
  if(selected){renderActiveService(host,selected);return;}
  host.append(pageHeading("SERVICE","Tables et commandes","Ouvre une table depuis l'accueil ou crée une table temporaire."));
  const list=makeNode("section","card");
  list.append(makeNode("h2","","Tables actuellement ouvertes"));
  if(!active.length)list.appendChild(makeNode("p","","Aucune table ouverte."));
  active.forEach(session=>{
    const row=makeNode("div","cart-line");
    const label=makeNode("div");
    label.append(makeNode("strong","", "Table "+session.tableName+" · "+session.guests+" couverts"),makeNode("small","",session.items.length+" ligne(s) de commande"));
    row.append(label,makeButton("Reprendre",()=>{activeSessionOwnerId=getEmployeeSessionStorageKey();activeSharedTable=null;activeSessionId=session.id;selectedStockArea=null;selectedCategoryId=null;showEmployeeView("service");saveEmployeeState();},"small-button"));
    list.appendChild(row);
  });
  const form=makeNode("form","form-grid card");
  form.id="openTableForm";
  form.append(inputField("Numéro de table","tableName","","text",""));
  form.append(inputField("Nombre de couverts","guests","","number",""));
  const tableNumberInput=form.querySelector('[name="tableName"]');
  const coversInput=form.querySelector('[name="guests"]');
  tableNumberInput.inputMode="numeric";tableNumberInput.pattern="[0-9]*";tableNumberInput.autocomplete="off";
  coversInput.inputMode="numeric";
  const submit=makeNode("button","button button-primary","Ouvrir la table");
  submit.type="submit";submit.style.gridColumn="1/-1";
  form.appendChild(submit);
  form.addEventListener("submit",openEmployeeTable);
  host.appendChild(list);
  host.appendChild(form);
}
async function openEmployeeTable(event){
  event.preventDefault();
  const form=event.currentTarget;
  const submit=form.querySelector('button[type="submit"]');
  if(submit?.disabled)return;
  const tableName=String(form.querySelector('[name="tableName"]')?.value||"").trim();
  const guests=Number(form.querySelector('[name="guests"]')?.value);
  if(!tableName||!Number.isInteger(guests)||guests<1){showToast("Renseigne un numéro de table et un nombre de couverts valide.");return;}
  if(submit){submit.disabled=true;submit.textContent="Ouverture…";}
  try{
    const reserved=padReservationForCurrentService(tableName);let reservedMode="open";
    if(reserved){reservedMode=await confirmPadReservedTable(reserved,tableName);if(reservedMode==="cancel")return;if(reservedMode==="reservation"){reserved.status="arrived";reserved.arrivedAt=new Date().toISOString();}}
    const finalGuests=reservedMode==="reservation"?Math.max(1,Number(reserved?.guests)||1):guests;
    const existing=(sharedActiveTables||[]).find(table=>String(table.tableName||"").toLocaleLowerCase("fr-FR")===tableName.toLocaleLowerCase("fr-FR"));
    if(existing){
      const confirmed=await showPadActionConfirmation("La table "+tableName+" est déjà ouverte par "+(existing.employeeName||"un autre employé")+". Veux-tu l'ouvrir ?");
      if(!confirmed)return;
      activeSessionId=String(existing.id);activeSessionOwnerId=String(existing.ownerInviteId||"");
      activeSharedTable=clone(existing);selectedStockArea=null;selectedCategoryId=null;
      showEmployeeView("service");return;
    }
    const configured=getConfiguredEmployeeTables().find(table=>String(table.name||"").toLocaleLowerCase("fr-FR")===tableName.toLocaleLowerCase("fr-FR"));
    const session={
      id:"session-"+Date.now().toString(36)+Math.random().toString(36).slice(2,6),
      tableName,guests:finalGuests,openedAt:new Date().toISOString(),
      roomId:configured?.roomId||"",roomName:configured?.roomName||"",
      floorTableId:configured?.id||"",
      employeeName:[employeeState.employee?.firstName,employeeState.employee?.lastName].filter(Boolean).join(" "),
      employeeSessionKey:getEmployeeSessionStorageKey(),items:[]
    };
    if(!await claimPadTableAccess(session))throw new Error("Cette table est déjà utilisée par un autre appareil. Actualise les tables.");
    if(!Array.isArray(employeeState.activeTables))employeeState.activeTables=[];
    if(reservedMode==="reservation")employeeState.reservations=employeeState.reservations.filter(item=>String(item.id)!==String(reserved.id));
    employeeState.activeTables.unshift(session);
    activeSessionOwnerId=getEmployeeSessionStorageKey();activeSharedTable=null;activeSessionId=session.id;
    selectedStockArea=null;selectedCategoryId=null;
    if(!saveEmployeeState({flush:true})){
      employeeState.activeTables=employeeState.activeTables.filter(item=>String(item.id)!==String(session.id));
      activeSessionId=null;
      try{await window.AtlasCloud.releaseEmployeeTable(employeeTableLockKey(session),session.id,tableName,session.floorTableId||"");}catch(error){}
      throw new Error("La table n'a pas pu être enregistrée. Réessaie.");
    }
    showEmployeeView("service");
    showToast("Table "+tableName+" ouverte.");
  }catch(error){
    console.error("Ouverture de table PAD impossible :",error);
    showToast(error?.message||"Impossible d'ouvrir la table. Réessaie.");
  }finally{
    if(submit&&submit.isConnected){submit.disabled=false;submit.textContent="Ouvrir la table";}
  }
}

function adjustEmployeeOrderLine(sessionId,index,delta){
  if(!isForeignEmployeeSession())syncEmployeeSharedFromAtlas(false);
  const session=getEmployeeSessionById(sessionId);
  const line=session?.items?.[index];
  if(!session||!line||![-1,1].includes(delta))return;
  const product=employeeState.stockProducts.find(item=>item.id===line.productId);
  if(!product){alert("Produit introuvable dans le stock.");return;}
  const current=Number(line.quantity)||0;
  const trackedOptionQuantity=Math.min(current,Math.max(0,Number(line.optionStockDeductedQuantity)||0));
  const optionStockDeltas=new Map();
  if(delta>0||trackedOptionQuantity>0){
    (line.options||[]).forEach(option=>{
      const stockId=String(option.stockProductId||"");
      const amount=Number(option.stockQuantity)||0;
      if(stockId&&amount>0)optionStockDeltas.set(stockId,(optionStockDeltas.get(stockId)||0)+amount);
    });
  }
  if(delta>0){
    const stockDeltas=new Map([[String(product.id),1]]);
    for(const [stockId,needed] of optionStockDeltas)stockDeltas.set(stockId,(stockDeltas.get(stockId)||0)+needed);
    for(const [stockId,needed] of stockDeltas){
      const linked=employeeState.stockProducts.find(p=>String(p.id)===stockId);
      if(!linked||Number(linked.quantity||0)<needed){
        alert("Stock insuffisant pour "+(linked?.name||"un produit ou supplément lié")+".");
        return;
      }
    }
    for(const [stockId,needed] of stockDeltas){
      const linked=employeeState.stockProducts.find(p=>String(p.id)===stockId);
      linked.quantity=Number(((Number(linked.quantity)||0)-needed).toFixed(3));
    }
    line.quantity=Number((current+1).toFixed(3));
    if(optionStockDeltas.size)line.optionStockDeductedQuantity=trackedOptionQuantity+1;
  }else{
    product.quantity=Number(((Number(product.quantity)||0)+1).toFixed(3));
    if(trackedOptionQuantity>0){
      for(const [stockId,needed] of optionStockDeltas){
        const linked=employeeState.stockProducts.find(p=>String(p.id)===stockId);
        if(linked)linked.quantity=Number(((Number(linked.quantity)||0)+needed).toFixed(3));
      }
      line.optionStockDeductedQuantity=trackedOptionQuantity-1;
    }
    if(current<=1)session.items.splice(index,1);
    else line.quantity=Number((current-1).toFixed(3));
  }
  const now=new Date().toISOString();
  product.updatedAt=now;
  session.updatedAt=now;
  saveEmployeeState({flush:true});
  showEmployeeView("service");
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

function isEmployeeMenuAvailableNow(menu, now=new Date()){
  const availability=menu?.availability;
  if(!availability||availability.enabled!==true)return true;
  const days=Array.isArray(availability.days)?availability.days:[];
  const day=(now.getDay()+6)%7,previousDay=(day+6)%7;
  const time=String(now.getHours()).padStart(2,"0")+":"+String(now.getMinutes()).padStart(2,"0");
  const validTime=value=>/^([01]\d|2[0-3]):[0-5]\d$/.test(String(value||""));
  const today=days.find(item=>Number(item.day)===day);
  const previous=days.find(item=>Number(item.day)===previousDay);
  const activeToday=Array.isArray(today?.ranges)&&today.ranges.some(range=>{
    const start=String(range?.start||""),end=String(range?.end||"");
    return validTime(start)&&validTime(end)&&start!==end&&(start<end?time>=start&&time<end:time>=start);
  });
  if(activeToday)return true;
  // A range that crosses midnight belongs to the day on which it starts.
  return Array.isArray(previous?.ranges)&&previous.ranges.some(range=>{
    const start=String(range?.start||""),end=String(range?.end||"");
    return validTime(start)&&validTime(end)&&start>end&&time<end;
  });
}
function openEmployeeMenuSelection(menuId){
  const menu=(employeeState.stockMenus||[]).find(item=>String(item.id)===String(menuId)&&item.active!==false&&isEmployeeMenuAvailableNow(item));
  if(!menu)return;
  const overlay=makeNode("div","product-options-overlay");
  const modal=makeNode("section","product-options-modal employee-menu-selection-modal");
  modal.setAttribute("role","dialog");modal.setAttribute("aria-modal","true");
  modal.append(makeNode("p","kicker","COMPOSITION DU MENU"),makeNode("h2","",menu.name),makeNode("p","",Number(menu.price||0).toFixed(2)+" € · "+(menu.description||"Composez votre menu")));
  const choices=new Map();
  const stepHosts=[];
  (menu.steps||[]).forEach((step,index)=>{
    const field=makeNode("fieldset","product-option-group employee-menu-step");
    const min=Math.max(0,Number(step.min)||0),max=Math.max(1,Number(step.max)||1);
    field.appendChild(makeNode("legend","",step.name+" · "+(min===max?min+" choix":min+" à "+max+" choix")));
    const host=makeNode("div","employee-menu-choice-list");
    (step.products||[]).forEach(entry=>{
      const expandedProducts=entry.categoryId
        ? (employeeState.stockProducts||[]).filter(item=>String(item.categoryId)===String(entry.categoryId))
        : [(employeeState.stockProducts||[]).find(item=>String(item.id)===String(entry.productId))].filter(Boolean);
      expandedProducts.forEach(product=>{
      const label=makeNode("label","product-option-choice employee-menu-choice");
      const input=makeNode("input");input.type="checkbox";input.value=String(product.id);const unavailable=Number(product.quantity||0)<=0;input.disabled=unavailable;
      const extra=entry.included===false?Math.max(0,Number(entry.supplement)||0):0;
      const text=makeNode("span","",product.name);
      const price=makeNode("strong","",extra>0?"+"+extra.toFixed(2)+" €":"Inclus");const stockStatus=unavailable?makeNode("small","menu-choice-out-of-stock","RUPTURE DE STOCK"):null;if(unavailable)label.classList.add("menu-choice-disabled");
      const addChoice=details=>{const selected=choices.get(index)||[];if(selected.length>=max){input.checked=false;showToast("Maximum : "+max+" choix pour "+step.name+".");return;}selected.push({productId:String(product.id),name:product.name,unit:product.unit||"unité",station:getEmployeeOrderStation(product),supplement:extra,stepName:step.name,stepIndex:index,options:details?.options||[],cuisson:details?.cuisson||"",note:details?.note||""});choices.set(index,selected);input.checked=true;updateTotal();};
      input.addEventListener("change",()=>{const selected=choices.get(index)||[];if(input.checked){if(selected.length>=max){input.checked=false;showToast("Maximum : "+max+" choix pour "+step.name+".");return;}const assigned=getEmployeeProductOptionGroupIds(product),groups=(employeeState.optionGroups||[]).filter(g=>assigned.includes(g.id)&&Array.isArray(g.options)&&g.options.length),category=employeeState.stockCategories.find(c=>String(c.id)===String(product.categoryId)),legacy=String(category?.name||"").toLocaleLowerCase("fr-FR").includes("viande")&&!groups.some(g=>String(g.name||"").toLocaleLowerCase("fr-FR").includes("cuisson"));if(groups.some(g=>g.required)||legacy){input.checked=false;openMenuProductCustomization(product,null,addChoice);return;}addChoice(null);}else{const pos=selected.findIndex(x=>x.productId===String(product.id));if(pos>=0)selected.splice(pos,1);choices.set(index,selected);updateTotal();}});
      let pressTimer=null,longPressed=false;label.addEventListener("pointerdown",event=>{if(unavailable||(event.button!==undefined&&event.button!==0))return;longPressed=false;pressTimer=setTimeout(()=>{longPressed=true;const selected=choices.get(index)||[],current=selected.find(x=>x.productId===String(product.id));openMenuProductCustomization(product,current,details=>{if(current){Object.assign(current,details);choices.set(index,selected);updateTotal();}else addChoice(details);});},650);});const clearPress=()=>{clearTimeout(pressTimer);pressTimer=null;};label.addEventListener("pointerup",clearPress);label.addEventListener("pointercancel",clearPress);label.addEventListener("pointerleave",clearPress);label.addEventListener("click",event=>{if(longPressed){event.preventDefault();event.stopPropagation();longPressed=false;}});
            label.append(input,text,price);if(stockStatus)label.append(stockStatus);host.appendChild(label);
      });
    });
    field.appendChild(host);modal.appendChild(field);stepHosts.push({step,index,min,max,field});
  });
  const total=makeNode("div","cart-total employee-menu-total");
  const updateTotal=()=>{const supplement=[...choices.values()].flat().reduce((sum,item)=>sum+item.supplement+(item.options||[]).reduce((n,option)=>n+(Number(option.price)||0),0),0);total.replaceChildren(makeNode("span","","Total menu"),makeNode("strong","",(Number(menu.price||0)+supplement).toFixed(2)+" €"));};
  updateTotal();modal.appendChild(total);
  const actions=makeNode("div","modal-actions");
  const cancel=makeButton("Annuler",()=>overlay.remove(),"small-button");
  const confirmButton=makeButton("Ajouter au panier",async()=>{
    for(const entry of stepHosts){const count=(choices.get(entry.index)||[]).length;if(count<entry.min||count>entry.max){showToast("Choisis entre "+entry.min+" et "+entry.max+" article(s) pour "+entry.step.name+".");return;}}
    const selected=[...choices.entries()].sort((a,b)=>a[0]-b[0]).flatMap(([,items])=>items);if(!selected.length){showToast("Sélectionne les articles du menu.");return;}
    const session=getCurrentEmployeeSession();if(!session){showToast("Aucune table active.");return;}
    const deductions=new Map();selected.forEach(item=>{deductions.set(item.productId,(deductions.get(item.productId)||0)+1);(item.options||[]).forEach(o=>{if(o.stockProductId){const id=String(o.stockProductId);deductions.set(id,(deductions.get(id)||0)+(Number(o.stockQuantity)||1));}});});
    const previousQuantities=new Map();
    for(const [id,qty] of deductions){const product=employeeState.stockProducts.find(item=>String(item.id)===id);if(!product||Number(product.quantity||0)<qty){showToast("Stock insuffisant pour "+(product?.name||"un article du menu")+".");return;}previousQuantities.set(id,Number(product.quantity)||0);}
    const supplement=selected.reduce((sum,item)=>sum+item.supplement+(item.options||[]).reduce((n,option)=>n+(Number(option.price)||0),0),0);
    session.items=Array.isArray(session.items)?session.items:[];
    const menuLine={type:"menu",productId:"menu:"+menu.id,menuId:menu.id,name:menu.name,price:Number(menu.price||0)+supplement,menuBasePrice:Number(menu.price||0),menuSupplementTotal:supplement,quantity:1,menuSelections:selected,stockDeducted:true,options:[],cuisson:"",note:"",personId:String(session.activePersonId||"")};
    deductions.forEach((qty,id)=>{const product=employeeState.stockProducts.find(item=>String(item.id)===id);product.quantity=Number(((Number(product.quantity)||0)-qty).toFixed(3));product.updatedAt=new Date().toISOString();});
    session.items.push(menuLine);
    confirmButton.disabled=true;confirmButton.textContent="Synchronisation…";
    const saved=await saveEmployeeStateAndFlush();
    if(!saved){
      previousQuantities.forEach((quantity,id)=>{const product=employeeState.stockProducts.find(item=>String(item.id)===id);if(product)product.quantity=quantity;});
      session.items=session.items.filter(item=>item!==menuLine);
      saveEmployeeState();
      if(window.AtlasCloud?.isReady())try{await window.AtlasCloud.flush();}catch(error){console.warn("Restauration du menu non confirmée :",error);}
      confirmButton.disabled=false;confirmButton.textContent="Ajouter au panier";
      showToast("La synchronisation du menu a échoué. Les quantités précédentes ont été restaurées.");
      return;
    }
    overlay.remove();showEmployeeView("service");
  },"button button-primary");
  actions.append(cancel,confirmButton);modal.appendChild(actions);overlay.appendChild(modal);overlay.addEventListener("click",event=>{if(event.target===overlay)overlay.remove();});document.body.appendChild(overlay);
}
async function removeEmployeeMenuLine(sessionId,lineIndex){
  const session=getEmployeeSessionById(sessionId),line=session?.items?.[lineIndex];
  if(!session||line?.type!=="menu")return;
  const previousItems=clone(session.items);
  const stockBefore=new Map();
  const rememberStock=id=>{
    const product=employeeState.stockProducts.find(item=>String(item.id)===String(id));
    if(product&&!stockBefore.has(String(id)))stockBefore.set(String(id),Number(product.quantity)||0);
    return product;
  };
  (line.menuSelections||[]).forEach(selection=>{
    const product=rememberStock(selection.productId);
    if(product)product.quantity=Number(((Number(product.quantity)||0)+1).toFixed(3));
    (selection.options||[]).forEach(option=>{
      const stock=rememberStock(option.stockProductId);
      if(stock)stock.quantity=Number(((Number(stock.quantity)||0)+(Number(option.stockQuantity)||1)).toFixed(3));
    });
  });
  session.items.splice(lineIndex,1);
  const foreign=isForeignEmployeeSession(session);
  const localSaved=foreign?saveEmployeeState():true;
  const cloudSaved=localSaved&&(foreign?await sharedTableSaveQueue:await saveEmployeeStateAndFlush());
  if(!cloudSaved){
    stockBefore.forEach((quantity,id)=>{
      const product=employeeState.stockProducts.find(item=>String(item.id)===id);
      if(product)product.quantity=quantity;
    });
    session.items=previousItems;
    const rollbackQueued=saveEmployeeState();
    if(rollbackQueued){
      try{
        if(foreign)await sharedTableSaveQueue;
        else if(window.AtlasCloud?.isReady())await window.AtlasCloud.flush();
      }catch(error){console.warn("Rollback de suppression de menu non confirmé :",error);}
    }
    showToast("La suppression du menu n’a pas été synchronisée. Les articles et le stock ont été restaurés.");
    return;
  }
  showEmployeeView("service");
}

async function persistEmployeePaymentAssignment(session,mutate){
  if(!session||typeof mutate!=="function")return false;
  const previousSentOrders=Array.isArray(session.sentOrders)?clone(session.sentOrders):[];
  let previousSharedRaw=null;
  try{previousSharedRaw=localStorage.getItem(ATLAS_SHARED_STORAGE_KEY);}catch(error){}
  try{
    mutate();
    const saved=isForeignEmployeeSession(session)
      ?await queueSharedEmployeeTableSave("save",session)
      :await saveEmployeeStateAndFlush();
    if(saved)return true;
    throw new Error("Le cloud n'a pas confirmé la répartition.");
  }catch(error){
    session.sentOrders=previousSentOrders;
    try{if(previousSharedRaw===null)localStorage.removeItem(ATLAS_SHARED_STORAGE_KEY);else localStorage.setItem(ATLAS_SHARED_STORAGE_KEY,previousSharedRaw);}catch(rollbackError){}
    try{
      if(isForeignEmployeeSession(session))await queueSharedEmployeeTableSave("save",session);
      else await saveEmployeeStateAndFlush();
    }catch(rollbackError){console.warn("Rollback de répartition non confirmé :",rollbackError);}
    showToast("La répartition n'a pas été enregistrée. Les données précédentes ont été restaurées.");
    return false;
  }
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
function openEmployeeSharePicker(session,line,onSave){const people=tablePeople(session),selected=new Set((line.sharePersonIds||[]).map(String)),overlay=makeNode("div","product-options-overlay"),modal=makeNode("section","product-options-modal");modal.setAttribute("role","dialog");modal.setAttribute("aria-modal","true");modal.append(makeNode("p","kicker","PARTAGE DE L’ARTICLE"),makeNode("h2","","Partager « "+line.name+" »"),makeNode("p","product-help","Sélectionne les personnes entre lesquelles répartir le prix. Chaque part sera ajoutée à leur note personnelle."));const list=makeNode("div","product-option-choices-list");people.forEach(person=>{const label=makeNode("label","product-option-choice"),input=document.createElement("input");input.type="checkbox";input.checked=selected.has(String(person.id));input.onchange=()=>input.checked?selected.add(String(person.id)):selected.delete(String(person.id));label.append(input,makeNode("span","",person.name));list.appendChild(label);});modal.appendChild(list);const actions=makeNode("div","product-options-actions"),all=makeButton("Non attribué",()=>{people.forEach(person=>selected.add(String(person.id)));list.querySelectorAll("input").forEach(input=>input.checked=true);},"small-button"),cancel=makeButton("Annuler",()=>overlay.remove(),"small-button"),ok=makeButton("Valider le partage",()=>{if(selected.size<2){alert("Sélectionne au moins deux personnes pour partager cet article.");return;}onSave([...selected]);overlay.remove();},"button button-primary");actions.append(all,cancel,ok);modal.appendChild(actions);overlay.appendChild(modal);overlay.onclick=e=>{if(e.target===overlay)overlay.remove();};document.body.appendChild(overlay);}
function openEmployeeWaitingSendPicker(session){
 const overlay=makeNode("div","product-options-overlay"),modal=makeNode("section","product-options-modal");modal.setAttribute("role","dialog");modal.setAttribute("aria-modal","true");
 modal.append(makeNode("p","kicker","ENVOYER LA SUITE"),makeNode("h2","","Articles en attente"),makeNode("p","product-help","Indique la quantité à envoyer pour chaque produit. Le reste restera en attente."));
 const choices=makeNode("div","product-option-choices-list"),selection={lines:[],quantities:{}};
 (session.items||[]).forEach((line,index)=>{if(line.dispatchStatus!=="waiting"||line.type==="menu")return;const total=Math.max(0,Number(line.quantity)||0),row=makeNode("div","product-option-choice"),label=makeNode("span","",total+" × "+(line.name||"Article")+((line.options||[]).length?" · Option : "+line.options.map(option=>option.name).join(", "):" · Sans option"));row.style.cssText="display:flex;align-items:center;justify-content:space-between;gap:14px;";label.style.cssText="flex:1;min-width:0;";const stepper=createEmployeeQuantityStepper(0,0,total,value=>{selection.quantities[index]=value;selection.lines=Object.keys(selection.quantities).filter(key=>selection.quantities[key]>0).map(Number);});stepper.element.setAttribute("aria-label","Quantité à envoyer pour "+(line.name||"Article"));row.append(label,stepper.element);choices.appendChild(row);});
 const actions=makeNode("div","product-options-actions");actions.append(makeButton("Annuler",()=>overlay.remove(),"small-button"),makeButton("Envoyer les quantités",()=>{if(!selection.lines.length){alert("Indique au moins une quantité à envoyer.");return;}overlay.remove();sendEmployeeOrder(session.id,selection);},"button button-primary"));
 modal.append(choices,actions);overlay.appendChild(modal);overlay.onclick=event=>{if(event.target===overlay)overlay.remove();};document.body.appendChild(overlay);
}
function openEmployeeWaitingPicker(session){
 const overlay=makeNode("div","product-options-overlay"),modal=makeNode("section","product-options-modal");modal.setAttribute("role","dialog");modal.setAttribute("aria-modal","true");
 modal.append(makeNode("p","kicker","MISE EN ATTENTE"),makeNode("h2","","Choisir les quantités à mettre en attente"),makeNode("p","product-help","Indique combien d’unités de chaque produit doivent rester en attente. Le reste pourra être envoyé normalement."));
 const choices=makeNode("div","product-option-choices-list"),selected={};
 (session.items||[]).forEach((line,index)=>{if(line.dispatchStatus==="waiting"||line.type==="menu")return;const total=Math.max(0,Number(line.quantity)||0),row=makeNode("div","product-option-choice"),label=makeNode("span","",total+" × "+(line.name||"Article")+((line.options||[]).length?" · Option : "+line.options.map(option=>option.name).join(", "):" · Sans option"));row.style.cssText="display:flex;align-items:center;justify-content:space-between;gap:14px;";label.style.cssText="flex:1;min-width:0;";const stepper=createEmployeeQuantityStepper(0,0,total,value=>{selected[index]=value;});stepper.element.setAttribute("aria-label","Quantité à mettre en attente pour "+(line.name||"Article"));row.append(label,stepper.element);choices.appendChild(row);});
 const actions=makeNode("div","product-options-actions");actions.append(makeButton("Annuler",()=>overlay.remove(),"small-button"),makeButton("Mettre en attente",async()=>{const entries=Object.entries(selected).filter(([,qty])=>qty>0);if(!entries.length){alert("Indique au moins une quantité à mettre en attente.");return;}const now=new Date().toISOString();const saved=await persistEmployeeSessionMutation(session,()=>{entries.map(([index,qty])=>({index:Number(index),qty})).sort((a,b)=>b.index-a.index).forEach(({index,qty})=>{const line=session.items[index];if(!line)return;const total=Number(line.quantity)||0;if(qty>=total){line.dispatchStatus="waiting";line.dispatchUpdatedAt=now;}else{const waitingLine=clone(line),tracked=Math.max(0,Number(line.optionStockDeductedQuantity)||0),waitingTracked=Math.min(qty,tracked);line.quantity=total-qty;line.optionStockDeductedQuantity=Math.max(0,tracked-waitingTracked);waitingLine.quantity=qty;waitingLine.optionStockDeductedQuantity=waitingTracked;waitingLine.dispatchStatus="waiting";waitingLine.dispatchUpdatedAt=now;session.items.splice(index+1,0,waitingLine);}});});if(!saved){showToast("La mise en attente n'a pas été confirmée. Les quantités précédentes ont été restaurées.");return;}overlay.remove();showEmployeeView("service");},"button button-primary"));
 modal.append(choices,actions);overlay.appendChild(modal);overlay.onclick=event=>{if(event.target===overlay)overlay.remove();};document.body.appendChild(overlay);
}
function createEmployeeQuantityStepper(initial,min,max,onChange){let value=Math.max(min,Math.min(max,Number(initial)||0));const wrap=makeNode("div","atlas-quantity-stepper");wrap.style.cssText="display:inline-flex;align-items:center;gap:10px;flex-shrink:0;padding:4px;border:1px solid #354158;border-radius:14px;background:#111827;";const make=(label,delta)=>{const button=makeButton(label,()=>{value=Math.max(min,Math.min(max,value+delta));render();onChange(value);},"small-button");button.setAttribute("aria-label",delta<0?"Diminuer la quantité":"Augmenter la quantité");button.style.cssText="width:42px;height:42px;min-width:42px;padding:0;border:0;border-radius:10px;background:#263247;color:#fff;font-size:25px;font-weight:700;line-height:1;touch-action:manipulation;";return button;};const number=makeNode("strong","","");number.style.cssText="min-width:30px;text-align:center;font-size:19px;font-variant-numeric:tabular-nums;color:#fff;";const minus=make("−",-1),plus=make("+",1);function render(){number.textContent=String(value);minus.disabled=value<=min;plus.disabled=value>=max;minus.style.opacity=minus.disabled?".35":"1";plus.style.opacity=plus.disabled?".35":"1";}wrap.append(minus,number,plus);render();return {element:wrap,getValue:()=>value};}
function openEmployeeWaitingQuantity(sessionId,index){
 const session=getEmployeeSessionById(sessionId),line=session?.items?.[index];if(!session||!line||line.type==="menu")return;
 const total=Math.max(0,Number(line.quantity)||0),overlay=makeNode("div","product-options-overlay"),modal=makeNode("section","product-options-modal");
 modal.setAttribute("role","dialog");modal.setAttribute("aria-modal","true");
 modal.append(makeNode("p","kicker","MISE EN ATTENTE"),makeNode("h2","",line.name),makeNode("p","product-help","Quelle quantité veux-tu mettre en attente ?"));
 const label=makeNode("div","product-option-choice");label.style.cssText="display:flex;align-items:center;justify-content:space-between;gap:14px;";label.append(makeNode("span","","Quantité à mettre en attente"));const stepper=createEmployeeQuantityStepper(total,1,total,()=>{});label.appendChild(stepper.element);modal.append(label,makeNode("small","product-help","Sur "+total+" · le reste restera envoyable normalement."));
 const actions=makeNode("div","product-options-actions");
 actions.append(makeButton("Annuler",()=>overlay.remove(),"small-button"),makeButton("Mettre en attente",async()=>{
  const qty=stepper.getValue();if(!Number.isInteger(qty)||qty<1||qty>total){alert("Choisis une quantité comprise entre 1 et "+total+".");return;}
  const now=new Date().toISOString(),remaining=total-qty,tracked=Math.min(total,Math.max(0,Number(line.optionStockDeductedQuantity)||0)),untracked=Math.max(0,qty-tracked),deltas=new Map();
  if(line.stockDeducted!==true){const source=employeeState.stockProducts.find(x=>String(x.id)===String(line.productId));const recipeNeeds=getEmployeeRecipeNeeds(source,qty);if(Array.isArray(source?.recipeIngredients)&&source.recipeIngredients.length){if(!recipeNeeds){showToast("Vérifie la recette et les unités du cocktail.");return;}for(const [sid,amount] of recipeNeeds)deltas.set(sid,(deltas.get(sid)||0)+amount);}else{const req=getEmployeeStockRequirement(source,qty);if(!req.product||!Number.isFinite(req.quantity)){showToast("Vérifie le stock de "+(source?.name||"cet article")+".");return;}if(req.quantity>0)deltas.set(String(req.product.id),req.quantity);}}
  (line.options||[]).forEach(o=>{const sid=String(o.stockProductId||""),amount=(Number(o.stockQuantity)||0)*untracked;if(sid&&amount>0)deltas.set(sid,(deltas.get(sid)||0)+amount);});
  for(const [sid,amount] of deltas){const stock=employeeState.stockProducts.find(x=>String(x.id)===sid);if(!stock||Number(stock.quantity||0)<amount){showToast("Stock insuffisant pour "+(stock?.name||line.name)+". Mise en attente annulée.");return;}}
  const saved=await persistEmployeeSessionMutation(session,()=>{
    deltas.forEach((amount,sid)=>{const stock=employeeState.stockProducts.find(x=>String(x.id)===sid);stock.quantity=Number(((Number(stock.quantity)||0)-amount).toFixed(3));stock.updatedAt=now;});
    if(remaining>0){const waitingLine=clone(line);line.quantity=remaining;waitingLine.quantity=qty;const source=employeeState.stockProducts.find(x=>String(x.id)===String(line.productId));const recipeNeeds=getEmployeeRecipeNeeds(source,qty);waitingLine.recipeStockDeductions=recipeNeeds?Array.from(recipeNeeds,([stockProductId,quantity])=>({stockProductId,quantity})):[];waitingLine.stockDeducted=true;waitingLine.optionStockDeductedQuantity=qty;waitingLine.dispatchStatus="waiting";waitingLine.dispatchUpdatedAt=now;session.items.splice(index+1,0,waitingLine);}
    else{const source=employeeState.stockProducts.find(x=>String(x.id)===String(line.productId));const recipeNeeds=getEmployeeRecipeNeeds(source,qty);line.recipeStockDeductions=recipeNeeds?Array.from(recipeNeeds,([stockProductId,quantity])=>({stockProductId,quantity})):[];line.stockDeducted=true;line.optionStockDeductedQuantity=qty;line.dispatchStatus="waiting";line.dispatchUpdatedAt=now;}
  });
  if(!saved){showToast("La mise en attente n'a pas été confirmée. Le panier et le stock ont été restaurés.");return;}
  showEmployeeView("service");overlay.remove();
 },"button button-primary"));
 modal.appendChild(actions);overlay.appendChild(modal);overlay.onclick=event=>{if(event.target===overlay)overlay.remove();};document.body.appendChild(overlay);
}
async function setEmployeeDraftWaiting(sessionId,index,waiting){
 const session=getEmployeeSessionById(sessionId),line=session?.items?.[index];if(!session||!line)return;
 if(waiting){openEmployeeWaitingQuantity(sessionId,index);return;}
 const saved=await persistEmployeeSessionMutation(session,()=>{line.dispatchStatus="ready";line.dispatchUpdatedAt=new Date().toISOString();});
 if(!saved){showToast("La sortie de mise en attente n'a pas été confirmée. L'état précédent a été restauré.");return;}
 showEmployeeView("service");
}
async function sendEmployeeOrder(sessionId,selection=null){
  // Les derniers ajouts au panier peuvent encore être dans la file de sauvegarde.
  // On attend leur enregistrement, sans recharger un ancien panier depuis le cloud.
  if(window.AtlasCloud?.isReady()){
    const synced=await window.AtlasCloud.flush();
    if(!synced){showToast("La synchronisation du panier n’est pas confirmée. Réessaie dans un instant.");return;}
  }
  const session=getEmployeeSessionById(sessionId);
  if(!session){showToast("Cette table n’est plus ouverte.");return;}
  if(!Array.isArray(session.items)||!session.items.length){showToast("Ajoute au moins un article avant d’envoyer.");return;}
  const previousDraft=clone(session.items),selected=new Set(selection?(selection.lines||[]):session.items.map((x,i)=>x.dispatchStatus==="waiting"?-1:i).filter(i=>i>=0)),steps=selection?.menuSteps||{},remainingDraft=[],dispatchItems=[];
  session.items.forEach((line,index)=>{if(line.type==="menu"&&(line.menuSelections||[]).length){const chosen=new Set((steps[index]||[]).map(Number)),all=line.menuSelections||[];if(!chosen.size){if(!selection&&line.dispatchStatus!=="waiting")dispatchItems.push(clone(line));else remainingDraft.push(clone(line));return;}const picked=all.filter((x,i)=>chosen.has(i)),left=all.filter((x,i)=>!chosen.has(i));if(picked.length){const part=clone(line);part._dispatchSelections=clone(picked);dispatchItems.push(part);if(left.length){const rest=clone(line);rest.menuSelections=clone(left);rest.menuParentSent=true;remainingDraft.push(rest);}}else remainingDraft.push(clone(line));}else if(selected.has(index)){const total=Number(line.quantity)||0,requested=selection?.quantities?.[index]??total,qty=Math.min(total,Math.max(0,Number(requested)||0));if(qty>0){const part=clone(line);part.quantity=qty;part.optionStockDeductedQuantity=Math.min(qty,Math.max(0,Number(line.optionStockDeductedQuantity)||0));dispatchItems.push(part);}if(total>qty){const rest=clone(line),tracked=Math.max(0,Number(line.optionStockDeductedQuantity)||0),sentTracked=Math.min(qty,tracked);rest.quantity=total-qty;rest.optionStockDeductedQuantity=Math.max(0,tracked-sentTracked);remainingDraft.push(rest);}}else remainingDraft.push(clone(line));});
  if(!dispatchItems.length){showToast("Sélectionne au moins un article à envoyer.");return;}

  const orderLines=new Map();
  const pendingDeductions=new Map();
  dispatchItems.forEach(line=>{
    if(line.type==="menu")return;
    const id=String(line.productId||"");
    const quantity=Number(line.quantity)||0;
    const cuisson=String(line.cuisson||"");
    const options=Array.isArray(line.options)?line.options:[];
    const optionKey=options.map(option=>String(option.id)).sort().join(",");
    const note=String(line.note||"").trim();
    const personId=String(line.personId||""),sharePersonIds=Array.isArray(line.sharePersonIds)?line.sharePersonIds.map(String).sort():[];const key=id+"|"+cuisson+"|"+optionKey+"|"+note+"|"+personId+"|"+sharePersonIds.join(",");
    const current=orderLines.get(key)||{productId:id,quantity:0,optionStockDeductedQuantity:0,cuisson,options,note,personId,sharePersonIds};
    current.quantity+=quantity;
    current.optionStockDeductedQuantity+=Math.min(quantity,Math.max(0,Number(line.optionStockDeductedQuantity)||0));
    orderLines.set(key,current);
    if(line.stockDeducted!==true){
      const source=employeeState.stockProducts.find(item=>String(item.id)===id),req=getEmployeeStockRequirement(source,quantity);
      if(!req.product||!Number.isFinite(req.quantity)){alert("La bouteille liée à "+(source?.name||"cet article")+" doit avoir une contenance valide.");return;}
      if(req.quantity>0){const stockId=String(req.product.id);pendingDeductions.set(stockId,(pendingDeductions.get(stockId)||0)+req.quantity);}
      const recipeNeeds=getEmployeeRecipeNeeds(source,quantity);if(Array.isArray(source?.recipeIngredients)&&source.recipeIngredients.length&&!recipeNeeds){alert("La recette de "+(source?.name||"ce cocktail")+" contient une unité ou une quantité invalide.");return;}if(recipeNeeds)for(const [stockId,amount] of recipeNeeds)pendingDeductions.set(stockId,(pendingDeductions.get(stockId)||0)+amount);
    }
    const trackedOptionQuantity=Math.min(quantity,Math.max(0,Number(line.optionStockDeductedQuantity)||0));
    const untrackedOptionQuantity=Math.max(0,quantity-trackedOptionQuantity);
    if(untrackedOptionQuantity>0){
      options.forEach(option=>{
        const stockId=String(option.stockProductId||"");
        const needed=(Number(option.stockQuantity)||0)*untrackedOptionQuantity;
        if(stockId&&needed>0)pendingDeductions.set(stockId,(pendingDeductions.get(stockId)||0)+needed);
      });
    }
  });

  const productsToDeduct=[];
  for(const [productId,quantity] of pendingDeductions){
    const product=employeeState.stockProducts.find(item=>item.id===productId);
    if(!product){alert("Un produit du panier n’existe plus dans le catalogue. Retire-le puis recommence.");return;}
    const available=Number(product.quantity)||0;
    if(!Number.isFinite(quantity)||quantity<=0||quantity>available){
      alert("Stock insuffisant pour "+product.name+". Disponible : "+available+" "+(product.unit||"unité")+". Le panier n’a pas été envoyé.");
      return;
    }
    productsToDeduct.push({product,quantity});
  }

  const orderItems=[];
  for(const line of orderLines.values()){
    line.optionStockDeductedQuantity=(line.options||[]).some(option=>option.stockProductId)?line.quantity:0;
    const product=employeeState.stockProducts.find(item=>item.id===line.productId);
    if(!product){alert("Un produit du panier n’existe plus dans le catalogue. Retire-le puis recommence.");return;}
    const category=employeeState.stockCategories.find(item=>item.id===product.categoryId);
    const area=category?employeeState.stockAreas.find(item=>item.id===category.area):null;
    orderItems.push({
      productId:product.id,
      name:product.name,
      cuisson:line.cuisson,
      options:clone(line.options||[]),
      note:String(line.note||"").trim(),
      optionStockDeductedQuantity:Number(line.optionStockDeductedQuantity)||0,
      recipeStockDeductions:(getEmployeeRecipeNeeds(product,line.quantity)?Array.from(getEmployeeRecipeNeeds(product,line.quantity),([stockProductId,quantity])=>({stockProductId,quantity})):[]),
      quantity:line.quantity,
      unit:product.unit||"unité",
      price:Number(product.price)||0,
      categoryName:category?.name||"",
      areaId:area?.id||category?.area||"",
      areaName:area?.name||"",
      station:getEmployeeOrderStation(product),stationIds:getEmployeeOrderStations(product),personId:line.personId||"",sharePersonIds:Array.isArray(line.sharePersonIds)?line.sharePersonIds.slice():[]
    });
  }

  const menuOrderItems=[];
  dispatchItems.filter(line=>line.type==="menu").forEach(line=>{
    if(!line.menuParentSent)menuOrderItems.push({productId:String(line.productId||""),name:String(line.name||"Menu"),quantity:Number(line.quantity)||1,price:Number(line.price)||0,menuParent:true,menuId:String(line.menuId||""),menuBasePrice:Number(line.menuBasePrice)||0,menuSupplementTotal:Number(line.menuSupplementTotal)||0,menuSelections:clone(line.menuSelections||[]),station:"none",options:[],note:"",personId:line.personId||session.activePersonId||"",sharePersonIds:Array.isArray(line.sharePersonIds)?line.sharePersonIds.slice():[]});
    (line._dispatchSelections||line.menuSelections||[]).forEach(selection=>{
      const product=employeeState.stockProducts.find(item=>String(item.id)===String(selection.productId));
      if(!product)return;
      const category=employeeState.stockCategories.find(item=>String(item.id)===String(product.categoryId));
      const area=category?employeeState.stockAreas.find(item=>item.id===category.area):null;
      menuOrderItems.push({productId:product.id,name:product.name,quantity:1,price:0,menuChild:true,menuName:line.name,menuStep:selection.stepName||"",menuStepIndex:Number(selection.stepIndex)||0,menuSupplement:Number(selection.supplement)||0,categoryName:category?.name||"",areaId:area?.id||category?.area||"",areaName:area?.name||"",station:getEmployeeOrderStation(product),stationIds:getEmployeeOrderStations(product),options:clone(selection.options||[]),cuisson:selection.cuisson||"",note:["Menu : "+line.name,selection.note||""].filter(Boolean).join(" · ")});
    });
  });
  orderItems.push(...menuOrderItems);
  const now=new Date().toISOString();
  const order={
    id:"ticket-"+Date.now().toString(36)+Math.random().toString(36).slice(2,8),
    tableName:String(session.tableName||"Table"),
    guests:Math.max(1,Number(session.guests)||1),
    roomName:session.roomName||"",
    createdAt:now,
    serverSentAt:now,
    employeeSessionId:session.id,
    items:orderItems,
    stationStatus:Object.fromEntries((employeeState.productionScreens||[{id:"bar"},{id:"cuisine"}]).map(screen=>[screen.id,orderItems.some(item=>(item.stationIds||[item.station]).includes(screen.id))?"pending":"none"])),
    stationReceivedAt:Object.fromEntries((employeeState.productionScreens||[{id:"bar"},{id:"cuisine"}]).map(screen=>[screen.id,orderItems.some(item=>(item.stationIds||[item.station]).includes(screen.id))?now:null])),
    stationCompletedAt:{},
    closed:false,
    source:"employee-pad",
    employeeName:[employeeState.employee?.firstName,employeeState.employee?.lastName].filter(Boolean).join(" ")
  };

  productsToDeduct.forEach(({product,quantity})=>{
    product.quantity=Number(((Number(product.quantity)||0)-quantity).toFixed(3));
    product.updatedAt=now;
  });
  const previousSentOrders=Array.isArray(session.sentOrders)?clone(session.sentOrders):[];
  if(!Array.isArray(session.sentOrders))session.sentOrders=[];
  session.sentOrders.push(clone(order));
  session.items=remainingDraft;
  const foreignTable=isForeignEmployeeSession(session);
  const saved=foreignTable
    ?saveEmployeeState({serviceOrder:order,flush:true,syncForeignTable:false})
    :await saveEmployeeStateAndFlush({serviceOrder:order});
  if(!saved){
    productsToDeduct.forEach(({product,quantity})=>{product.quantity=Number(((Number(product.quantity)||0)+quantity).toFixed(3));});
    session.items=previousDraft;
    session.sentOrders=previousSentOrders;
    if(!foreignTable){
      try{
        const shared=JSON.parse(localStorage.getItem(ATLAS_SHARED_STORAGE_KEY)||"{}");
        if(Array.isArray(shared.serviceOrders))shared.serviceOrders=shared.serviceOrders.filter(item=>String(item.id)!==String(order.id));
        localStorage.setItem(ATLAS_SHARED_STORAGE_KEY,JSON.stringify(shared));
        window.AtlasCloud?.queueSave(shared);
        await window.AtlasCloud?.flush();
      }catch(error){console.warn("Rollback de commande non confirmé :",error);}
      saveEmployeeState({syncShared:false});
    }
    showToast("L’envoi n’a pas été confirmé par le cloud. Le panier a été restauré.");
    return;
  }
  if(foreignTable){
    const cloudSaved=await queueSharedEmployeeTableSave("save",session);
    if(!cloudSaved){
      productsToDeduct.forEach(({product,quantity})=>{product.quantity=Number(((Number(product.quantity)||0)+quantity).toFixed(3));});
      session.items=previousDraft;
      session.sentOrders=previousSentOrders;
      try{
        const shared=JSON.parse(localStorage.getItem(ATLAS_SHARED_STORAGE_KEY)||"{}");
        if(Array.isArray(shared.serviceOrders))shared.serviceOrders=shared.serviceOrders.filter(item=>String(item.id)!==String(order.id));
        localStorage.setItem(ATLAS_SHARED_STORAGE_KEY,JSON.stringify(shared));
        window.AtlasCloud?.queueSave(shared);
        await window.AtlasCloud?.flush();
      }catch(error){console.warn("Rollback commande partagée impossible:",error);}
      saveEmployeeState({syncShared:false});
      showEmployeeView("service");
      return;
    }
  }
  showEmployeeView("service");
  showToast("Commande envoyée ! Stock déduit et tickets transmis aux écrans.");
}


async function editEmployeeTable(sessionId){
  const session=getEmployeeSessionById(sessionId);
  if(!session)return;
  const sourceOwnerId=isForeignEmployeeSession(session)?String(activeSessionOwnerId||""):getEmployeeSessionStorageKey();
  const tableNameAnswer=prompt("Numéro ou nom de la table :",session.tableName);
  if(tableNameAnswer===null)return;
  const tableName=tableNameAnswer.trim();
  if(!tableName){showToast("Le numéro de table ne peut pas être vide.");return;}
  const duplicate=(sharedActiveTables||[]).find(item=>String(item.id)!==String(sessionId)&&String(item.tableName||"").toLocaleLowerCase("fr-FR")===tableName.toLocaleLowerCase("fr-FR"));
  if(duplicate){
    const confirm=await showPadActionConfirmation("Fusionner cette table dans "+duplicate.tableName+" ? Les paiements déjà encaissés resteront dans l'historique et ne seront pas recomptés.");
    if(!confirm)return;
    try{
      if(!window.AtlasCloud?.mergeEmployeeTables)throw new Error("La fusion cloud n'est pas disponible. Actualise le PAD.");
      await window.AtlasCloud.mergeEmployeeTables(sourceOwnerId,session.id,String(duplicate.ownerInviteId||""),String(duplicate.id));
      syncEmployeeSharedFromAtlas(false);
      activeSessionId=String(duplicate.id);
      activeSessionOwnerId=String(duplicate.ownerInviteId||"");
      activeSharedTable=clone((sharedActiveTables||[]).find(t=>String(t.id)===String(duplicate.id)&&String(t.ownerInviteId)===activeSessionOwnerId)||duplicate);
      showEmployeeView("service");
      showToast("Fusion effectuée dans la table "+duplicate.tableName+".");
    }catch(error){showToast(error.message||"Impossible de fusionner les tables.");}
    return;
  }
  const guestsAnswer=prompt("Nombre de couverts :",String(session.guests));
  if(guestsAnswer===null)return;
  const guests=Number(guestsAnswer);
  if(!Number.isInteger(guests)||guests<1){showToast("Le nombre de couverts doit être un nombre entier positif.");return;}
  session.tableName=tableName;session.guests=guests;
  saveEmployeeState();showEmployeeView("service");showToast("Table mise à jour.");
}

function showPadActionConfirmation(title){
  return new Promise(resolve=>{
    const overlay=makeNode("div","pad-action-confirm-overlay");
    const dialog=makeNode("section","pad-action-confirm-dialog");
    dialog.setAttribute("role","dialog");
    dialog.setAttribute("aria-modal","true");
    const heading=makeNode("h2","",title);
    const actions=makeNode("div","pad-action-confirm-buttons");
    const cancel=makeButton("Annuler",()=>finish(false),"small-button");
    const yes=makeButton("Oui",()=>finish(true),"button button-primary");
    let finished=false;
    const finish=value=>{
      if(finished)return;
      finished=true;
      overlay.remove();
      resolve(value);
    };
    overlay.addEventListener("click",event=>{if(event.target===overlay)finish(false);});
    dialog.append(heading,actions);
    actions.append(cancel,yes);
    overlay.appendChild(dialog);
    document.body.appendChild(overlay);
    yes.focus();
  });
}
async function dismissEmptyEmployeeTable(sessionId){
  const session=getEmployeeSessionById(sessionId);
  const foreign=isForeignEmployeeSession(session);
  const index=foreign?-1:employeeState.activeTables.findIndex(item=>item.id===sessionId);
  if(!session){showToast("Cette table n'est plus ouverte.");return;}
  if((session.paymentData?.transactions||[]).some(tx=>!tx.voidedAt)){alert("Cette table possède déjà des encaissements. Utilise Paiement puis Clôturer la table pour conserver la traçabilité.");return;}
  const sentOrders=getPadOrdersForSession(session);
  const draftItems=Array.isArray(session.items)?session.items:[];
  const hasArticles=sentOrders.some(order=>!order.cancelledAt&&!order.stockReturnedAt)||draftItems.length>0;
  const promptText=hasArticles
    ?"Fermer cette table et annuler toutes ses commandes ? Les articles envoyés et ceux du panier seront remis dans les stocks. Les commandes ne seront plus visibles en préparation."
    :"Fermer cette table ? Aucun couvert ne sera comptabilisé.";
  if(!(await showPadActionConfirmation(promptText)))return;

  const now=new Date().toISOString();
  const returnedByProduct=new Map();
  const addReturn=(productId,quantity)=>{
    const id=String(productId||"");const amount=Number(quantity)||0;
    if(id&&amount>0)returnedByProduct.set(id,(returnedByProduct.get(id)||0)+amount);
  };
  draftItems.forEach(line=>{
    if(line.stockDeducted===true)addReturn(line.productId,line.quantity);
    const trackedOptionQuantity=Math.min(Number(line.quantity)||0,Math.max(0,Number(line.optionStockDeductedQuantity)||0));
    (line.options||[]).forEach(option=>addReturn(option.stockProductId,(Number(option.stockQuantity)||0)*trackedOptionQuantity));
  });
  const previousState=foreign?null:clone(employeeState);
  const previousSharedRaw=localStorage.getItem(ATLAS_SHARED_STORAGE_KEY);
  let shared={};
  try{shared=JSON.parse(previousSharedRaw||"{}")||{};}catch(error){}
  if(!Array.isArray(shared.serviceOrders))shared.serviceOrders=[];
  const orderIds=new Set(sentOrders.map(order=>String(order.id)));
  const cancelOrder=order=>{
    if(!order||!orderIds.has(String(order.id))||order.cancelledAt||order.stockReturnedAt)return order;
    (order.items||[]).forEach(item=>{
      addReturn(item.productId,item.quantity);
      const trackedOptionQuantity=Number.isFinite(Number(item.optionStockDeductedQuantity))
        ?Math.min(Number(item.quantity)||0,Math.max(0,Number(item.optionStockDeductedQuantity)||0))
        :(item.options||[]).some(option=>option.stockProductId)?Math.max(0,Number(item.quantity)||0):0;
      (item.options||[]).forEach(option=>addReturn(option.stockProductId,(Number(option.stockQuantity)||0)*trackedOptionQuantity));
    });
    return {...order,closed:true,cancelled:true,cancelledAt:now,stockReturnedAt:now,updatedAt:now};
  };
  shared.serviceOrders=shared.serviceOrders.map(cancelOrder);
  if(Array.isArray(session.sentOrders))session.sentOrders=session.sentOrders.map(cancelOrder);
  returnedByProduct.forEach((quantity,productId)=>{
    const product=employeeState.stockProducts.find(item=>String(item.id)===productId);
    if(product){product.quantity=Number(((Number(product.quantity)||0)+quantity).toFixed(3));product.updatedAt=now;}
  });
  session.items=[];
  if(!foreign){
    if(index>=0)employeeState.activeTables.splice(index,1);
    if(session.floorTableId)employeeState.floorPlanTableStates[session.floorTableId]=false;
  }
  activeSessionId=null;activeSessionOwnerId=null;activeSharedTable=null;
  selectedStockArea=null;selectedCategoryId=null;editingEmployeeTableField=null;
  localStorage.setItem(ATLAS_SHARED_STORAGE_KEY,JSON.stringify(shared));
  if(foreign){
    // Reattach the owner context while the queued cloud mutation is committed.
    activeSessionId=session.id;activeSessionOwnerId=String(session.ownerInviteId||session.employeeSessionKey||"");activeSharedTable=session;
    saveEmployeeState({flush:true,sharedTableMode:"dismiss"});
    const committed=await sharedTableSaveQueue;
    if(!committed){
      showToast("La fermeture n'a pas été confirmée par le cloud. Vérifie la table avant de recommencer.");
      return;
    }
    await releasePadTableAccess();
    activeSessionId=null;activeSessionOwnerId=null;activeSharedTable=null;
  }else{
    const saved=await saveEmployeeStateAndFlush();
    if(!saved){
      employeeState=previousState;
      try{if(previousSharedRaw===null)localStorage.removeItem(ATLAS_SHARED_STORAGE_KEY);else localStorage.setItem(ATLAS_SHARED_STORAGE_KEY,previousSharedRaw);}catch(error){}
      saveEmployeeState({syncShared:false,flush:false});
      showEmployeeView("service");
      showToast("La fermeture n'a pas été confirmée par le cloud. La table reste ouverte et le stock a été restauré.");
      return;
    }
    await releasePadTableAccess();
  }
  showEmployeeView("home");
  const returnedCount=[...returnedByProduct.values()].reduce((sum,value)=>sum+value,0);
  showToast(hasArticles
    ?"Table fermée. "+returnedCount+" article(s) remis en stock et commandes annulées."
    :"Table fermée. Aucun couvert ne sera comptabilisé.");
}
async function closeEmployeeTable(sessionId){
  const session=getEmployeeSessionById(sessionId);
  const foreign=isForeignEmployeeSession(session);
  const index=foreign?-1:employeeState.activeTables.findIndex(item=>item.id===sessionId);
  if(!session){showToast("Cette table n'est plus ouverte.");return;}
  const paymentTotals=getTablePaymentTotals(session);
  if(paymentTotals.dueCents>0){
    alert("Impossible de clôturer cette table : il reste "+paymentEuro(paymentTotals.dueCents)+" à encaisser. Ouvre Paiement pour terminer l'encaissement.");
    openTablePayment(session.id);return;
  }
  if(!(await showPadActionConfirmation("Clôturer la table")))return;
  const tableRevenue=Number((getTablePaymentTotals(session).totalCents/100).toFixed(2));
  if(foreign){
    session.revenue=tableRevenue;
    activeSessionId=session.id;
    saveEmployeeState({flush:true,sharedTableMode:"close"});
    const committed=await sharedTableSaveQueue;
    if(!committed){showToast("La clôture n'a pas été confirmée par le cloud. La table reste ouverte.");return;}
    await releasePadTableAccess();
    activeSessionId=null;activeSessionOwnerId=null;activeSharedTable=null;
    selectedStockArea=null;selectedCategoryId=null;editingEmployeeTableField=null;
  }else{
    const previousState=clone(employeeState);
    const previousSessionId=activeSessionId;
    const previousOwnerId=activeSessionOwnerId;
    const previousSharedTable=activeSharedTable?clone(activeSharedTable):null;
    employeeState.completedOrders.unshift({...session,revenue:tableRevenue,closedAt:new Date().toISOString()});
    if(index>=0)employeeState.activeTables.splice(index,1);
    if(session.floorTableId)employeeState.floorPlanTableStates[session.floorTableId]=false;
    activeSessionId=null;activeSessionOwnerId=null;activeSharedTable=null;
    selectedStockArea=null;selectedCategoryId=null;editingEmployeeTableField=null;
    const saved=await saveEmployeeStateAndFlush();
    if(!saved){
      employeeState=previousState;
      activeSessionId=previousSessionId;activeSessionOwnerId=previousOwnerId;activeSharedTable=previousSharedTable;
      saveEmployeeState({flush:false});
      showEmployeeView("service");
      showToast("La clôture n'a pas été confirmée par le cloud. La table reste ouverte.");
      return;
    }
    try{await window.AtlasCloud?.releaseEmployeeTable(employeeTableLockKey(session),session.id,session.tableName,session.floorTableId||"");}
    catch(error){console.warn("Libération du verrou de table impossible:",error);}
  }
  showEmployeeView("home");
  showToast("Table clôturée et commande archivée.");
}
window.addEventListener("pagehide",()=>{releasePadTableAccess();});
window.addEventListener("storage",event=>{
  if(event.key===ATLAS_SHARED_STORAGE_KEY&&employeeState){
    syncEmployeeSharedFromAtlas(false);
    if(!byId("employeeApp").hidden&&!employeeState.isLocked)showEmployeeView(employeeView);
    return;
  }
  if(event.key===EMPLOYEE_DEMO_KEY&&event.newValue&&employeeState){
    try{
      const latest=JSON.parse(event.newValue);
      if(!latest||latest.inviteId!==employeeState.inviteId)return;
      employeeState=latest;
      if(employeeState.isLocked&&employeeState.pinHash){
        managerAdminMode=false;
        byId("lockWelcome").textContent="Bonjour "+employeeState.employee.firstName+" !";
        showEmployeePinGate();
      }else if(!byId("employeeApp").hidden){
        showEmployeeView(employeeView);
      }
    }catch(error){}
  }
});
window.setInterval(updatePadOrderTimers,1000);
document.addEventListener("pointerdown",unlockPadAudio,{passive:true});
document.addEventListener("touchstart",unlockPadAudio,{passive:true});
document.addEventListener("keydown",unlockPadAudio);
window.addEventListener("error",event=>showAdminEmbedDiagnostic("erreur JavaScript",event.error||event.message));
window.addEventListener("unhandledrejection",event=>showAdminEmbedDiagnostic("promesse rejetée",event.reason));
document.addEventListener("DOMContentLoaded",initializeEmployee);
function lockPadWhenLeaving(){
  // Ne pas effacer le ticket lors d'une navigation volontaire PIN -> PAD.
  // La page suivante en a besoin pour reconnaître l'employé déjà authentifié.
  if(kioskNavigationInProgress)return;
  // En mode lien commun, le PIN est vérifié côté cloud : employeeState.pinHash
  // peut donc être vide même si un PIN existe bien.
  if(!employeeState||(!employeeState.pinHash&&!employeeCloudPinConfigured)||employeeState.accessEnabled===false)return;
  employeeWasHidden=true;
  employeeState.isLocked=true;
  managerAdminMode=false;
  if(employeeKioskRestaurantId){
    // Retirer immédiatement le ticket de session : le retour dans l'onglet
    // doit repasser par le sas PIN commun, même si Safari restaure la page.
    try{
      sessionStorage.removeItem("atlasEmployeeAccessTokenV1");
      sessionStorage.removeItem("atlasKioskVerifiedInviteIdV1");
    }catch(error){}
    const pinInput=byId("kioskPin");
    if(pinInput){pinInput.value="";pinInput.disabled=false;}
    showAuthScreen("kiosk");
  }else{
    const input=byId("unlockPin");
    if(input)input.value="";
    showAuthScreen("lock");
  }
  saveEmployeeState({flush:true});
}
document.addEventListener("visibilitychange",()=>{
  if(document.visibilityState==="hidden"){
    lockPadWhenLeaving();
  }else if(document.visibilityState==="visible"&&employeeWasHidden&&employeeState&&(employeeState.pinHash||employeeCloudPinConfigured)&&employeeState.accessEnabled!==false){
    if(employeeKioskRestaurantId){
      // Repasser par l'URL commune force Safari à reconstruire le sas PIN,
      // au lieu de simplement masquer/afficher une page restaurée en mémoire.
      returnToSharedPadLink();
      return;
    }
    employeeWasHidden=false;
    employeeState.isLocked=true;
    byId("lockWelcome").textContent="Bonjour "+employeeState.employee.firstName+" !";
    showAuthScreen("lock");
    reactivatePadPinInput(true);
    saveEmployeeState({flush:true});
  }
});
window.addEventListener("pagehide",lockPadWhenLeaving);
function reactivatePadPinInput(clearValue=false){
  if(!employeeState||!employeeState.pinHash||employeeState.accessEnabled===false)return;
  const lockScreen=byId("lockScreen");
  if(!lockScreen||lockScreen.hidden)return;
  const pinInput=byId("unlockPin");
  if(!pinInput)return;
  pinInput.disabled=false;
  pinInput.readOnly=false;
  pinInput.removeAttribute("disabled");
  pinInput.removeAttribute("readonly");
  pinInput.style.pointerEvents="auto";
  pinInput.style.touchAction="manipulation";
  if(clearValue)pinInput.value="";
  // Force Safari/iOS to rebuild the hit-testing layer after restoring the page from its cache.
  void lockScreen.offsetHeight;
}
window.addEventListener("pageshow",event=>{
  if(!employeeState||(!employeeState.pinHash&&!employeeCloudPinConfigured)||employeeState.accessEnabled===false)return;
  if(event.persisted||employeeWasHidden||employeeState.isLocked){
    if(employeeKioskRestaurantId&&(event.persisted||employeeWasHidden)){
      returnToSharedPadLink();
      return;
    }
    employeeWasHidden=false;
    employeeState.isLocked=true;
    byId("lockWelcome").textContent="Bonjour "+employeeState.employee.firstName+" !";
    showAuthScreen("lock");
    reactivatePadPinInput(true);
    saveEmployeeState({flush:true});
  }
});
window.addEventListener("focus",()=>reactivatePadPinInput(false));
document.addEventListener("visibilitychange",()=>{
  if(document.visibilityState==="visible")reactivatePadPinInput(false);
});
document.addEventListener("pointerdown",event=>{
  const pinInput=byId("unlockPin");
  if(pinInput&&event.target===pinInput){
    pinInput.disabled=false;
    pinInput.readOnly=false;
    pinInput.focus();
  }
},true);
