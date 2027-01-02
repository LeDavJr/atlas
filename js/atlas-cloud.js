/* Atlas Cloud bridge — manager sessions + restricted employee-pad access. */
(function(global){
  "use strict";

  const SUPABASE_URL="https://tlvnwsttxpqevxuhjtlm.supabase.co";
  const SUPABASE_PUBLISHABLE_KEY="sb_publishable_eOtXEoW3qa0M0wniO_wkHg_cKiJjDPV";
  const APP_STATE_KEY="atlasDataV1";
  const CONTEXT_KEY="atlasCloudContext";
  const CLIENT_KEY="atlasCloudClientId";
  const TABLE_LOCK_TAB_KEY="atlasTableLockTabIdV1";
  function tableLockTabId(){
    let id="";
    try{id=sessionStorage.getItem(TABLE_LOCK_TAB_KEY)||"";}catch(error){}
    if(!id){id="tab-"+Math.random().toString(36).slice(2)+Date.now().toString(36);try{sessionStorage.setItem(TABLE_LOCK_TAB_KEY,id);}catch(error){}}
    return id;
  }
  const EMPLOYEE_ACCESS_KEY="atlasEmployeeAccessTokenV1";
  const EMPLOYEE_PENDING_INVITE_KEY="atlasEmployeePendingInviteIdV1";
  const KIOSK_VERIFIED_KEY="atlasKioskVerifiedInviteIdV1";
  let client=null;
  let context=null;
  let user=null;
  let revision=0;
  let lastSyncedPayload={};
  let ready=false;
  let pendingPayload=null;
  let saveTimer=null;
  let sending=false;
  let cashClosureInFlight=false;
  let cashClosureWaiters=[];
  let employeeSaveWaiters=[];
  let saveFlushWaiters=[];
  let lastSaveSucceeded=false;
  let deferredRemoteRow=null;

  let subscription=null;
  let employeeInviteId="";
  let employeeSessionToken="";
  let managerSessionToken="";
  let employeeRestaurantId="";
  let employeeAccessEnabled=true;
  let employeePollTimer=null;
  let employeePolling=false;
  const listeners=new Set();
  const conflictListeners=new Set();

  function parseJson(value,fallback){
    try{return value?JSON.parse(value):fallback;}catch(error){return fallback;}
  }
  function clone(value){return JSON.parse(JSON.stringify(value));}
  function sameValue(left,right){
    if(left===undefined||right===undefined)return left===right;
    try{return JSON.stringify(left)===JSON.stringify(right);}catch(error){return false;}
  }
  function mergeConcurrentValue(base,local,remote){
    if(sameValue(local,base))return remote===undefined?undefined:clone(remote);
    if(sameValue(remote,base))return local===undefined?undefined:clone(local);
    if(Array.isArray(local)&&Array.isArray(remote)){
      const all=[...local,...remote,...(Array.isArray(base)?base:[])];
      if(all.every(item=>item&&typeof item==="object"&&!Array.isArray(item)&&item.id!=null)){
        const baseMap=new Map((Array.isArray(base)?base:[]).map(item=>[String(item.id),item]));
        const localMap=new Map(local.map(item=>[String(item.id),item]));
        const remoteMap=new Map(remote.map(item=>[String(item.id),item]));
        const ids=[...new Set([...remoteMap.keys(),...localMap.keys(),...baseMap.keys()])];
        const merged=[];
        ids.forEach(id=>{
          const b=baseMap.get(id),l=localMap.get(id),r=remoteMap.get(id);
          const lc=!sameValue(l,b),rc=!sameValue(r,b);
          let value;
          if(!lc)value=r;
          else if(!rc)value=l;
          else if(l===undefined)value=undefined;
          else if(r===undefined)value=l;
          else{
            const lt=Date.parse(l.updatedAt||l.modifiedAt||l.createdAt||"");
            const rt=Date.parse(r.updatedAt||r.modifiedAt||r.createdAt||"");
            value=Number.isFinite(lt)&&Number.isFinite(rt)&&rt>lt?r:l;
          }
          if(value!==undefined)merged.push(clone(value));
        });
        return merged;
      }
      return clone(local);
    }
    if(local&&remote&&typeof local==="object"&&typeof remote==="object"&&!Array.isArray(local)&&!Array.isArray(remote)){
      const baseObject=base&&typeof base==="object"&&!Array.isArray(base)?base:{};
      const result={};
      const keys=new Set([...Object.keys(baseObject),...Object.keys(local),...Object.keys(remote)]);
      keys.forEach(key=>{
        const value=mergeConcurrentValue(baseObject[key],local[key],remote[key]);
        if(value!==undefined)result[key]=value;
      });
      return result;
    }
    return local===undefined?undefined:clone(local);
  }
  function mergeConcurrentPayload(base,local,remote){
    return mergeConcurrentValue(base||{},local||{},remote||{})||{};
  }
  function localState(){
    return parseJson(localStorage.getItem(APP_STATE_KEY)||"{}",{});
  }
  function clientId(){
    let id=sessionStorage.getItem(CLIENT_KEY)||"";
    if(!id){
      if(global.crypto?.randomUUID){
        id=global.crypto.randomUUID();
      }else{
        const bytes=new Uint8Array(16);
        if(global.crypto?.getRandomValues)global.crypto.getRandomValues(bytes);
        else for(let i=0;i<bytes.length;i++)bytes[i]=Math.floor(Math.random()*256);
        bytes[6]=(bytes[6]&0x0f)|0x40;
        bytes[8]=(bytes[8]&0x3f)|0x80;
        const hex=Array.from(bytes,value=>value.toString(16).padStart(2,"0")).join("");
        id=hex.slice(0,8)+"-"+hex.slice(8,12)+"-"+hex.slice(12,16)+"-"+hex.slice(16,20)+"-"+hex.slice(20);
      }
      sessionStorage.setItem(CLIENT_KEY,id);
    }
    return id;
  }
  function ensureClient(){
    if(!global.supabase||typeof global.supabase.createClient!=="function"){
      throw new Error("La bibliothèque Supabase n'a pas été chargée.");
    }
    if(!client){
      client=global.supabase.createClient(SUPABASE_URL,SUPABASE_PUBLISHABLE_KEY,{
        auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:true}
      });
    }
    return client;
  }
  function detectEmployeeInviteId(){
    if(!location.pathname.endsWith("/employee.html"))return "";
    employeeSessionToken=sessionStorage.getItem(EMPLOYEE_ACCESS_KEY)||"";
    const parameters=new URLSearchParams(location.hash.slice(1));
    if(parameters.has("kiosk")){
      let verified={};try{verified=JSON.parse(sessionStorage.getItem(KIOSK_VERIFIED_KEY)||"{}")||{};}catch(error){}
      return verified.inviteId&&verified.restaurantId===parameters.get("kiosk")&&employeeSessionToken?String(verified.inviteId):"";
    }
    const fromUrl=parameters.get("i")||"";
    if(/^[A-Za-z0-9_-]{20,32}$/.test(fromUrl)){
      try{sessionStorage.setItem(EMPLOYEE_PENDING_INVITE_KEY,fromUrl);}catch(error){}
      return fromUrl;
    }
    const legacyToken=parameters.get("invite")||"";
    if(legacyToken){
      try{
        let base64=legacyToken.replace(/-/g,"+").replace(/_/g,"/");
        while(base64.length%4)base64+="=";
        const binary=atob(base64);
        const bytes=Uint8Array.from(binary,character=>character.charCodeAt(0));
        const legacyPayload=JSON.parse(new TextDecoder().decode(bytes));
        const legacyId=String(legacyPayload?.inviteId||"");
        if(legacyPayload?.type==="atlas-employee-demo"&&legacyPayload?.version===1&&/^[A-Za-z0-9_-]{20,32}$/.test(legacyId)){
          try{sessionStorage.setItem(EMPLOYEE_PENDING_INVITE_KEY,legacyId);}catch(error){}
          return legacyId;
        }
      }catch(error){}
    }
    const stored=sessionStorage.getItem(EMPLOYEE_PENDING_INVITE_KEY)||"";
    return /^[A-Za-z0-9_-]{20,32}$/.test(stored)?stored:"";
  }
  function detectKioskRestaurantId(){
    if(!location.pathname.endsWith("/employee.html"))return "";
    const value=new URLSearchParams(location.hash.slice(1)).get("kiosk")||"";
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)?value:"";
  }
  async function authenticateEmployeeKioskPin(pin,restaurantId){
    if(!/^\d{4}$/.test(String(pin||"")))throw new Error("Saisis un code PIN à 4 chiffres.");
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(restaurantId||"")))throw new Error("Lien PAD invalide. Demande le lien commun à ton responsable.");
    const activeClient=ensureClient();
    const {data,error}=await activeClient.functions.invoke("employee-pad-sync",{body:{action:"authenticate-pin",pin:String(pin),restaurantId:String(restaurantId)}});
    if(error){
      let detail="";
      try{const response=error.context;if(response&&typeof response.clone==="function"){const body=await response.clone().json();detail=String(body?.error||body?.message||"");}}catch(parseError){}
      throw new Error(detail||error.message||"Impossible de vérifier le code PIN.");
    }
    if(!data||data.ok!==true||!data.inviteId||!data.sessionToken)throw new Error(data?.error||"Code incorrect ou non configuré.");
    employeeInviteId=String(data.inviteId);
    employeeSessionToken=String(data.sessionToken);
    sessionStorage.setItem(EMPLOYEE_ACCESS_KEY,employeeSessionToken);
    sessionStorage.setItem(KIOSK_VERIFIED_KEY,JSON.stringify({inviteId:employeeInviteId,restaurantId:String(restaurantId)}));
    return {inviteId:employeeInviteId};
  }
  async function invokeEmployeeSync(action,extra={}){
    const activeClient=ensureClient();
    const {data,error}=await activeClient.functions.invoke("employee-pad-sync",{
      body:{action,inviteId:employeeInviteId,sessionToken:employeeSessionToken,...extra}
    });
    if(error){
      let detail="";
      try{
        const response=error.context;
        if(response&&typeof response.clone==="function"){
          const body=await response.clone().json();
          detail=String(body?.error||body?.message||"");
        }
      }catch(parseError){}
      throw new Error(detail||error.message||"Impossible de joindre le service sécurisé du PAD.");
    }
    if(!data||data.ok!==true)throw new Error(data?.error||"La réponse du service PAD est invalide.");
    return data;
  }
  function persistPayload(payload){
    const next=payload&&typeof payload==="object"?clone(payload):{};
    localStorage.setItem(APP_STATE_KEY,JSON.stringify(next));
    return next;
  }
  function emit(payload,meta){
    listeners.forEach(callback=>{
      try{callback(clone(payload),meta||{});}catch(error){console.error("Atlas Cloud listener:",error);}
    });
    global.dispatchEvent(new CustomEvent("atlascloud:state",{detail:{payload:clone(payload),...(meta||{})}}));
  }
  function emitConflict(details){
    conflictListeners.forEach(callback=>{
      try{callback(details);}catch(error){console.error("Atlas Cloud conflict listener:",error);}
    });
    global.dispatchEvent(new CustomEvent("atlascloud:conflict",{detail:details}));
  }
  async function invokeAdminSecurity(action,extra={}){
    if(!client||!context?.restaurantId)throw new Error("La connexion Admin au cloud n'est pas disponible.");
    const {data,error}=await client.functions.invoke("admin-security",{
      body:{action,restaurantId:context.restaurantId,...extra}
    });
    if(error){
      let detail="";
      try{
        const response=error.context;
        if(response&&typeof response.clone==="function"){
          const body=await response.clone().json();
          detail=String(body?.error||body?.message||"");
        }
      }catch(parseError){}
      throw new Error(detail||error.message||"Impossible de joindre le service de sécurité Admin.");
    }
    if(!data||data.ok!==true)throw new Error(data?.error||"La réponse du service de sécurité Admin est invalide.");
    return data;
  }
  async function loadManagerPinConfigured(){
    const result=await invokeAdminSecurity("has-pin");
    return result.configured===true;
  }
  async function hasManagerPinConfigured(){
    return await loadManagerPinConfigured();
  }
  async function setManagerPinHash(hash){
    if(!context||!client||!/^[a-f0-9]{64}$/i.test(String(hash||"")))return false;
    const result=await invokeAdminSecurity("set-pin",{pinHash:String(hash).toLowerCase()});
    return result.configured===true;
  }
  async function verifyAdminManagerPin(pinHash){
    if(!context||!client||!/^[a-f0-9]{64}$/i.test(String(pinHash||"")))throw new Error("Code administrateur invalide.");
    const result=await invokeAdminSecurity("verify-pin",{pinHash:String(pinHash).toLowerCase()});
    return result.valid===true;
  }
  function setContext(next,userId){
    context={
      restaurantId:next.restaurantId,
      restaurantName:next.restaurantName||"",
      userId:userId||next.userId||"",
      selectedAt:new Date().toISOString()
    };
    localStorage.setItem(CONTEXT_KEY,JSON.stringify(context));
  }
  function projectBasePath(){
    const parts=location.pathname.split("/").filter(Boolean);
    return parts.length?"/"+parts[0]:"";
  }
  function redirectToLogin(){
    const next=location.pathname+location.search+location.hash;
    const target=projectBasePath()+"/cloud-setup.html?next="+encodeURIComponent(next);
    location.replace(target);
  }
  function sanitizePayload(payload){
    const safe=payload&&typeof payload==="object"&&!Array.isArray(payload)?clone(payload):{};
    delete safe.managerPinHash;
    return safe;
  }
  async function resolveContext(){
    const stored=parseJson(localStorage.getItem(CONTEXT_KEY)||"null",null);
    const {data:memberships,error}=await client
      .from("restaurant_members")
      .select("restaurant_id,roles,restaurants(id,name)")
      .eq("user_id",user.id)
      .eq("status","active");
    if(error)throw error;
    if(!Array.isArray(memberships)||!memberships.length){
      redirectToLogin();
      return false;
    }
    let membership=stored&&memberships.find(item=>item.restaurant_id===stored.restaurantId);
    if(!membership&&memberships.length===1)membership=memberships[0];
    if(!membership){
      localStorage.removeItem(CONTEXT_KEY);
      redirectToLogin();
      return false;
    }
    setContext({
      restaurantId:membership.restaurant_id,
      restaurantName:membership.restaurants?.name||stored?.restaurantName||""
    },user.id);
    return true;
  }
  async function readRemoteState(){
    const {data,error}=await client
      .from("restaurant_app_state")
      .select("payload,revision")
      .eq("restaurant_id",context.restaurantId)
      .maybeSingle();
    if(error)throw error;
    return data||null;
  }
  async function seedOrLoadState(){
    let remote=await readRemoteState();
    if(!remote){
      const seed=sanitizePayload(localState());
      const {data,error}=await client.rpc("save_restaurant_app_state",{
        p_restaurant_id:context.restaurantId,
        p_payload:seed,
        p_expected_revision:0,
        p_source_client_id:clientId()
      });
      if(error)throw error;
      if(data?.saved){
        remote={payload:data.payload,revision:data.revision};
      }else if(data?.conflict){
        remote={payload:data.payload,revision:data.revision};
      }else{
        throw new Error("Supabase n'a pas confirmé l'initialisation de l'état du restaurant.");
      }
    }
    revision=Number(remote.revision)||0;
    const payload=persistPayload(remote.payload||{});
    lastSyncedPayload=clone(payload);
    return payload;
  }
  function applyRemoteStateRow(row){
    if(!row?.payload)return;
    const hasPendingLocalSave=Boolean(saveTimer||pendingPayload);
    const pendingLocal=hasPendingLocalSave&&pendingPayload?clone(pendingPayload):null;
    if(pendingLocal){
      clearTimeout(saveTimer);
      saveTimer=null;
      pendingPayload=null;
    }
    revision=Number(row.revision)||revision;
    const previousBase=clone(lastSyncedPayload||{});
    const remotePayload=clone(row.payload||{});
    lastSyncedPayload=clone(remotePayload);
    let payload=persistPayload(remotePayload);
    if(pendingLocal){
      // Fusion à trois voies : garder les champs réellement modifiés localement,
      // récupérer les changements distants et fusionner les collections par identifiant.
      payload=mergeConcurrentPayload(previousBase,pendingLocal,remotePayload);
      payload=persistPayload(payload);
      queueSave(payload);
    }
    emit(payload,{revision,source:pendingLocal?"remote-merged":"remote"});
  }
  function subscribeToState(){
    if(subscription)client.removeChannel(subscription);
    subscription=client.channel("atlas-state-"+context.restaurantId)
      .on("postgres_changes",{
        event:"*",
        schema:"public",
        table:"restaurant_app_state",
        filter:"restaurant_id=eq."+context.restaurantId
      },event=>{
        const row=event.new||{};
        if(!row.payload||row.source_client_id===clientId())return;
        // Ne pas remplacer le localStorage pendant qu'une sauvegarde utilise
        // précisément son snapshot. Le RPC CAS arbitre d'abord le conflit ;
        // l'événement distant sera appliqué ensuite si sa révision est plus récente.
        if(sending){
          if(!deferredRemoteRow||Number(row.revision)>Number(deferredRemoteRow.revision)){
            deferredRemoteRow=clone(row);
          }
          return;
        }
        applyRemoteStateRow(row);
      })
      .subscribe(status=>{
        global.dispatchEvent(new CustomEvent("atlascloud:connection",{detail:{status}}));
      });
  }
  async function initializeEmployeeAccess(){
    const data=await invokeEmployeeSync("load");
    if(data.authenticated===false&&employeeSessionToken){
      employeeSessionToken="";
      try{sessionStorage.removeItem(EMPLOYEE_ACCESS_KEY);sessionStorage.removeItem(KIOSK_VERIFIED_KEY);}catch(error){}
    }
    if(data.revoked){
      ready=false;
      return {ready:false,revoked:true,employeePad:true,inviteId:employeeInviteId};
    }
    revision=Number(data.revision)||0;
    employeeRestaurantId=String(data.restaurantId||"");
    employeeAccessEnabled=data.accessEnabled!==false;
    const payload=persistPayload(data.payload||{});
    ready=true;
    if(employeePollTimer)global.clearInterval(employeePollTimer);
    employeePollTimer=global.setInterval(pollEmployeeState,5000);
    return {ready:true,context:null,revision,payload:clone(payload),userId:null,employeePad:true,inviteId:employeeInviteId,restaurantId:String(data.restaurantId||""),accessEnabled:employeeAccessEnabled,hasPin:data.hasPin===true};
  }
  async function pollEmployeeState(){
    if(!ready||!employeeInviteId||employeePolling)return;
    employeePolling=true;
    try{
      const data=await invokeEmployeeSync("load");
      if(data.authenticated===false&&employeeSessionToken){
        employeeSessionToken="";
        try{sessionStorage.removeItem(EMPLOYEE_ACCESS_KEY);}catch(error){}
        global.dispatchEvent(new CustomEvent("atlascloud:auth-expired"));
        return;
      }
      if(data.revoked){
        ready=false;
        if(employeePollTimer)global.clearInterval(employeePollTimer);
        employeePollTimer=null;
        global.dispatchEvent(new CustomEvent("atlascloud:revoked",{detail:{inviteId:employeeInviteId}}));
        return;
      }
      const nextRevision=Number(data.revision)||revision;
      const nextAccessEnabled=data.accessEnabled!==false;
      if(nextRevision>revision||nextAccessEnabled!==employeeAccessEnabled){
        const hasPendingLocal=Boolean(saveTimer||pendingPayload||sending);
        revision=nextRevision;
        employeeAccessEnabled=nextAccessEnabled;
        if(hasPendingLocal){
          // Une autre interface a écrit pendant que le PAD préparait sa sauvegarde.
          // On conserve la modification locale : l'Edge Function fusionne les champs PAD
          // autorisés avec la dernière version cloud lors de la sauvegarde suivante.
          if(pendingPayload&&!saveTimer)saveTimer=global.setTimeout(flushSave,150);
          return;
        }
        const payload=persistPayload(data.payload||{});
        emit(payload,{revision,source:"remote",accessEnabled:employeeAccessEnabled});
      }
    }catch(error){
      console.warn("Synchronisation du PAD momentanément indisponible:",error);
      global.dispatchEvent(new CustomEvent("atlascloud:error",{detail:{message:error.message||"Erreur de synchronisation"}}));
    }finally{
      employeePolling=false;
    }
  }
  async function flushEmployeeSave(){
    if(!ready||!employeeInviteId)return false;
    // Aucun payload en attente signifie que le dernier état a déjà été sauvegardé.
    // Un flush sans travail à faire est donc un succès, pas un échec.
    if(!pendingPayload&&!sending)return true;
    if(sending){
      global.clearTimeout(saveTimer);
      saveTimer=null;
      const previousSaved=await new Promise(resolve=>employeeSaveWaiters.push(resolve));
      if(pendingPayload)return flushEmployeeSave();
      return previousSaved;
    }
    if(!pendingPayload)return false;
    sending=true;
    let payload=pendingPayload;
    pendingPayload=null;
    global.clearTimeout(saveTimer);
    saveTimer=null;
    let saved=false,rebased=false;
    try{
      for(let attempt=0;attempt<3;attempt++){
        const data=await invokeEmployeeSync("save",{
          payload,
          expectedRevision:revision,
          sourceClientId:clientId(),
          managerSessionToken
        });
        if(data.saved){
          revision=Number(data.revision)||revision+1;
          const next=persistPayload(data.payload||payload);
          emit(next,{revision,source:rebased?"saved-merged":"saved"});
          global.dispatchEvent(new CustomEvent("atlascloud:saved",{detail:{revision,merged:rebased}}));
          saved=true;
          break;
        }
        if(data.conflict){
          revision=Number(data.revision)||revision;
          rebased=true;
          if(attempt<2)continue;
          const remote=persistPayload(data.payload||{});
          emit(remote,{revision,source:"conflict"});
          emitConflict({message:"Les modifications ont changé plusieurs fois pendant la sauvegarde. Réessaie.",revision});
          break;
        }
        break;
      }
    }catch(error){
      // Keep the failed employee snapshot queued so the next explicit flush
      // cannot mistake a failed write for an idle, synchronized queue.
      if(!saved&&!pendingPayload)pendingPayload=clone(payload);
      console.error("Erreur de synchronisation du PAD:",error);
      global.dispatchEvent(new CustomEvent("atlascloud:error",{detail:{message:error.message||"Erreur de synchronisation"}}));
    }finally{
      sending=false;
      if(pendingPayload&&!saveTimer)saveTimer=global.setTimeout(flushSave,250);
      const waiters=employeeSaveWaiters.splice(0);
      waiters.forEach(resolve=>resolve(saved));
    }
    return saved;
  }
  async function flushSave(){
    if(cashClosureInFlight){
      await new Promise(resolve=>cashClosureWaiters.push(resolve));
      return flushSave();
    }
    if(employeeInviteId)return flushEmployeeSave();
    if(!ready)return false;
    if(!pendingPayload&&!sending)return true;
    if(sending){
      // A caller may explicitly await a save that was already started by a
      // background queueSave(). Join it, then flush any newer queued snapshot.
      await new Promise(resolve=>saveFlushWaiters.push(resolve));
      if(pendingPayload)return flushSave();
      return lastSaveSucceeded;
    }
    if(!ready||!pendingPayload)return false;
    sending=true;
    let payload=pendingPayload;
    pendingPayload=null;
    clearTimeout(saveTimer);
    saveTimer=null;
    let saved=false;
    let basePayload=clone(lastSyncedPayload||{});
    try{
      for(let attempt=0;attempt<6;attempt++){
        const {data,error}=await client.rpc("save_restaurant_app_state",{
          p_restaurant_id:context.restaurantId,
          p_payload:sanitizePayload(payload),
          p_expected_revision:revision,
          p_source_client_id:clientId()
        });
        if(error)throw error;
        if(data?.saved){
          revision=Number(data.revision)||revision+1;
          lastSyncedPayload=clone(data.payload||payload);
          saved=true;
          global.dispatchEvent(new CustomEvent("atlascloud:saved",{detail:{revision,merged:attempt>0}}));
          break;
        }
        if(data?.conflict){
          revision=Number(data.revision)||revision;
          const remotePayload=clone(data.payload||{});
          payload=mergeConcurrentPayload(basePayload,payload,remotePayload);
          basePayload=clone(remotePayload);
          lastSyncedPayload=clone(remotePayload);
          persistPayload(payload);
          if(attempt===5){
            pendingPayload=clone(payload);
            persistPayload(payload);
            emit(payload,{revision,source:"local-retry"});
            emitConflict({message:"Atlas n'a pas réussi à finaliser la synchronisation après plusieurs tentatives. Tes modifications sont conservées et seront réessayées automatiquement.",revision});
          }
          continue;
        }
        throw new Error("Supabase n'a pas confirmé la sauvegarde d'Atlas.");
      }
    }catch(error){
      // Never discard a failed snapshot. A later explicit flush (for example
      // before closing a table) must retry it instead of reporting an idle queue.
      if(!saved&&!pendingPayload)pendingPayload=clone(payload);
      console.error("Erreur de synchronisation Atlas:",error);
      global.dispatchEvent(new CustomEvent("atlascloud:error",{detail:{message:error.message||"Erreur de synchronisation"}}));
    }finally{
      lastSaveSucceeded=saved;
      sending=false;
      if(deferredRemoteRow){
        const row=deferredRemoteRow;
        deferredRemoteRow=null;
        if(Number(row.revision)>revision)applyRemoteStateRow(row);
      }
      const waiters=saveFlushWaiters.splice(0);
      waiters.forEach(resolve=>resolve());
      if(pendingPayload&&!saveTimer)saveTimer=setTimeout(flushSave,100);
    }
    return saved;
  }
  function queueSave(payload){
    if(!ready)return false;
    pendingPayload=clone(payload||{});
    clearTimeout(saveTimer);
    saveTimer=null;
    if(!cashClosureInFlight)saveTimer=setTimeout(flushSave,300);
    return true;
  }
  const employeeTableHolderId=()=>String(employeeInviteId||"pad")+":"+tableLockTabId();
  async function claimEmployeeTable(tableKey,sessionId,tableName,floorTableId=""){
    if(!employeeInviteId)throw new Error("Cette opération est réservée au PAD employé.");
    await flushEmployeeSave();
    const result=await invokeEmployeeSync("claim-table",{
      tableKey:String(tableKey||""),
      sessionId:String(sessionId||""),
      tableName:String(tableName||""),
      floorTableId:String(floorTableId||""),
      holderId:employeeTableHolderId()
    });
    if(Number.isFinite(Number(result.revision)))revision=Number(result.revision);
    return {claimed:result.claimed===true,conflict:result.conflict===true,ownerName:String(result.ownerName||result.holderName||"")};
  }
  async function releaseEmployeeTable(tableKey,sessionId,tableName,floorTableId=""){
    if(!employeeInviteId)throw new Error("Cette opération est réservée au PAD employé.");
    await flushEmployeeSave();
    const result=await invokeEmployeeSync("release-table",{
      tableKey:String(tableKey||""),
      sessionId:String(sessionId||""),
      tableName:String(tableName||""),
      floorTableId:String(floorTableId||""),
      holderId:employeeTableHolderId()
    });
    if(Number.isFinite(Number(result.revision)))revision=Number(result.revision);
    return result.released===true;
  }
  async function updateEmployeeTable(ownerInviteId,table,mode="save"){
    if(!employeeInviteId)throw new Error("Cette opération est réservée au PAD employé.");
    if(!table||!table.id)throw new Error("Table invalide.");
    await flushEmployeeSave();
    const action=mode==="close"?"close-table":"update-table";
    const result=await invokeEmployeeSync(action,{
      ownerInviteId:String(ownerInviteId||""),
      sessionId:String(table.id),
      table:clone(table),
      mode:mode==="close"?"close":"save"
    });
    if(Number.isFinite(Number(result.revision)))revision=Number(result.revision);
    if(result.payload)persistPayload(result.payload);
    return {saved:result.saved===true,mode:result.mode||mode,payload:result.payload||null};
  }

  async function commitEmployeeOrder(ownerInviteId,sessionId,order,remainingItems,movements,options={}){
    if(!employeeInviteId)throw new Error("Cette opération est réservée au PAD employé.");
    if(!/^session-[A-Za-z0-9_-]{4,100}$/.test(String(sessionId||""))||!order||typeof order!=="object"||!Array.isArray(remainingItems)||!Array.isArray(movements)||movements.length>200)throw new Error("Commande PAD invalide.");
    if(options.skipFlush!==true)await flushEmployeeSave();
    const result=await invokeEmployeeSync("commit-order",{
      ownerInviteId:String(ownerInviteId||""),
      sessionId:String(sessionId),
      order:clone(order),
      remainingItems:clone(remainingItems),
      movements:clone(movements)
    });
    if(result.ok!==true||!result.result?.ok||!result.payload)throw new Error(result.error||"La commande n'a pas été confirmée par le cloud.");
    if(Number.isFinite(Number(result.revision)))revision=Number(result.revision);
    const payload=persistPayload(result.payload);
    emit(payload,{revision,source:"atomic-order"});
    return {result:clone(result.result),payload:clone(payload),revision};
  }

  async function dismissEmployeeTable(ownerInviteId,sessionId,movements){
    if(!employeeInviteId)throw new Error("Cette opération est réservée au PAD employé.");
    if(!/^session-[A-Za-z0-9_-]{4,100}$/.test(String(sessionId||""))||!Array.isArray(movements)||movements.length>200)throw new Error("Annulation de table invalide.");
    await flushEmployeeSave();
    const result=await invokeEmployeeSync("dismiss-table",{
      ownerInviteId:String(ownerInviteId||""),
      sessionId:String(sessionId),
      movements:clone(movements)
    });
    if(result.ok!==true||!result.result?.ok||!result.payload)throw new Error(result.error||"L'annulation de la table n'a pas été confirmée par le cloud.");
    if(Number.isFinite(Number(result.revision)))revision=Number(result.revision);
    const payload=persistPayload(result.payload);
    emit(payload,{revision,source:"atomic-table-dismiss"});
    return {result:clone(result.result),payload:clone(payload),revision};
  }

  async function mergeEmployeeTables(sourceOwnerId,sourceSessionId,targetOwnerId,targetSessionId){
    if(!employeeInviteId)throw new Error("Cette opération est réservée au PAD employé.");
    await flushEmployeeSave();
    const result=await invokeEmployeeSync("merge-table",{
      sourceOwnerId:String(sourceOwnerId||""),sourceSessionId:String(sourceSessionId||""),
      targetOwnerId:String(targetOwnerId||""),targetSessionId:String(targetSessionId||"")
    });
    if(result.saved!==true||!result.payload||typeof result.payload!=="object"){
      throw new Error(result.error||"La fusion des tables n’a pas été confirmée par le serveur.");
    }
    if(Number.isFinite(Number(result.revision)))revision=Number(result.revision);
    const payload=persistPayload(result.payload);
    emit(payload,{revision,source:"atomic-table-merge"});
    return {saved:true,payload:clone(payload)};
  }
  async function registerEmployeePinHash(pinHash){
    if(!employeeInviteId)throw new Error("Cette opération est réservée au PAD employé.");
    if(!/^[a-f0-9]{64}$/i.test(String(pinHash||"")))throw new Error("Code personnel invalide.");
    const result=await invokeEmployeeSync("register-pin",{pinHash:String(pinHash)});
    if(result.sessionToken){
      employeeSessionToken=String(result.sessionToken);
      sessionStorage.setItem(EMPLOYEE_ACCESS_KEY,employeeSessionToken);
      const loaded=await invokeEmployeeSync("load");
      revision=Number(loaded.revision)||revision;
      employeeRestaurantId=String(loaded.restaurantId||employeeRestaurantId);
      employeeAccessEnabled=loaded.accessEnabled!==false;
      emit(persistPayload(loaded.payload||{}),{revision,source:"authenticated"});
    }
    if(result.saved){
      revision=Number(result.revision)||revision;
      if(!result.sessionToken)throw new Error("Le serveur n'a pas renouvelé la session après le changement de PIN.");
      employeeSessionToken=String(result.sessionToken);
    }
    return result;
  }
  async function verifyEmployeePin(pin){
    if(!employeeInviteId)throw new Error("Cette opération est réservée au PAD employé.");
    const result=await invokeEmployeeSync("verify-pin",{pin:String(pin||"")});
    if(result.valid===true&&result.sessionToken){
      employeeSessionToken=String(result.sessionToken);
      sessionStorage.setItem(EMPLOYEE_ACCESS_KEY,employeeSessionToken);
      const loaded=await invokeEmployeeSync("load");
      revision=Number(loaded.revision)||revision;
      employeeRestaurantId=String(loaded.restaurantId||employeeRestaurantId);
      employeeAccessEnabled=loaded.accessEnabled!==false;
      const payload=persistPayload(loaded.payload||{});
      emit(payload,{revision,source:"authenticated"});
    }
    return result.valid===true;
  }
  async function validateEmployeePinChange(currentPinHash,pinHash){
    if(!employeeInviteId)throw new Error("Cette opération est réservée au PAD employé.");
    return await invokeEmployeeSync("validate-pin-change",{currentPinHash:String(currentPinHash||""),pinHash:String(pinHash||"")});
  }
  async function changeEmployeePin(currentPinHash,pinHash){
    if(!employeeInviteId)throw new Error("Cette opération est réservée au PAD employé.");
    const result=await invokeEmployeeSync("change-pin",{currentPinHash:String(currentPinHash||""),pinHash:String(pinHash||"")});
    if(result.saved)revision=Number(result.revision)||revision;
    return result;
  }
  async function verifyManagerPin(pinHash){
    if(!employeeInviteId)throw new Error("Cette vérification est réservée au PAD employé.");
    if(!/^[a-f0-9]{64}$/i.test(String(pinHash||"")))throw new Error("Code administrateur invalide.");
    const result=await invokeEmployeeSync("verify-manager-pin",{pinHash:String(pinHash)});
    managerSessionToken=result.valid===true?String(result.managerSessionToken||""):"";
    if(result.valid===true&&!managerSessionToken)throw new Error("Le serveur n'a pas délivré la session administrateur.");
    return result.valid===true;
  }
  function clearManagerAuthorization(){
    managerSessionToken="";
  }
  async function requestEmployeePinReset(inviteId,adminPinHash){
    if(employeeInviteId)throw new Error("La réinitialisation doit être lancée depuis Atlas Admin.");
    const result=await invokeEmployeeSync("reset-pin",{inviteId:String(inviteId||""),adminPinHash:String(adminPinHash||"")});
    if(result.reset)revision=Number(result.revision)||revision;
    return result;
  }
  function onState(callback){if(typeof callback==="function")listeners.add(callback);return()=>listeners.delete(callback);}
  function onConflict(callback){if(typeof callback==="function")conflictListeners.add(callback);return()=>conflictListeners.delete(callback);}
  async function initialize(){
    if(ready)return {ready:true,context,revision,employeePad:Boolean(employeeInviteId)};
    const inviteId=detectEmployeeInviteId();
    if(inviteId){
      employeeInviteId=inviteId;
      return initializeEmployeeAccess();
    }
    const kioskRestaurantId=detectKioskRestaurantId();
    if(kioskRestaurantId){
      ensureClient();
      return {ready:false,employeeKiosk:true,restaurantId:kioskRestaurantId};
    }
    ensureClient();
    const {data:sessionData,error:sessionError}=await client.auth.getSession();
    if(sessionError)throw sessionError;
    if(!sessionData.session){
      redirectToLogin();
      return {ready:false,redirecting:true};
    }
    user=sessionData.session.user;
    const hasContext=await resolveContext();
    if(!hasContext)return {ready:false,redirecting:true};
    const payload=await seedOrLoadState();
    const managerPinConfigured=await loadManagerPinConfigured();
    ready=true;
    subscribeToState();
    return {ready:true,context,revision,payload:clone(payload),userId:user.id,managerPinConfigured};
  }
  async function claimRestaurantTableViewLock(tableKey,holderName="Administration"){
    if(!client||!context?.restaurantId)throw new Error("La connexion administrateur au cloud n'est pas disponible.");
    const result=await client.rpc("claim_restaurant_table_view_lock",{
      p_restaurant_id:context.restaurantId,
      p_table_key:String(tableKey||""),
      p_holder_id:"admin:"+tableLockTabId(),
      p_holder_name:String(holderName||"Administration"),
      p_lease_seconds:30
    });
    if(result.error)throw result.error;
    return {claimed:result.data?.claimed===true,holderName:String(result.data?.holderName||"")};
  }
  async function releaseRestaurantTableViewLock(tableKey){
    if(!client||!context?.restaurantId)return false;
    const result=await client.rpc("release_restaurant_table_view_lock",{
      p_restaurant_id:context.restaurantId,
      p_table_key:String(tableKey||""),
      p_holder_id:"admin:"+tableLockTabId()
    });
    if(result.error)throw result.error;
    return result.data===true;
  }
  async function closeCashCycle(cycleId,record){
    if(employeeInviteId||!client||!context?.restaurantId)throw new Error("La clôture de caisse nécessite une session administrateur authentifiée.");
    if(cashClosureInFlight)throw new Error("Une clôture de caisse est déjà en cours sur cet appareil.");
    if(!(await flushSave()))throw new Error("Les dernières modifications cloud ne sont pas enregistrées. Réessaie avant de clôturer.");
    cashClosureInFlight=true;
    const basePayload=clone(lastSyncedPayload||{});
    try{
      const {data,error}=await client.rpc("atlas_close_cash_cycle",{
        p_restaurant_id:context.restaurantId,
        p_cycle_id:String(cycleId||""),
        p_record:record
      });
      if(error)throw error;
      if(!data||data.ok!==true)throw new Error(data?.error||"La clôture atomique n'a pas été confirmée.");
      if(data.payload){
        const pendingLocal=pendingPayload?clone(pendingPayload):null;
        clearTimeout(saveTimer);
        saveTimer=null;
        pendingPayload=null;
        revision=Number(data.revision)||revision;
        lastSyncedPayload=clone(data.payload);
        const next=pendingLocal?mergeConcurrentPayload(basePayload,pendingLocal,data.payload):clone(data.payload);
        const persisted=persistPayload(next);
        emit(persisted,{revision,source:data.closed===true?"cash-closed":"cash-closure-replay"});
        if(data.closed===true)global.dispatchEvent(new CustomEvent("atlascloud:saved",{detail:{revision,atomicCashClosure:true}}));
        if(pendingLocal)queueSave(persisted);
      }
      return data;
    }finally{
      cashClosureInFlight=false;
      const waiters=cashClosureWaiters.splice(0);
      waiters.forEach(resolve=>resolve());
      if(pendingPayload&&!saveTimer)saveTimer=setTimeout(flushSave,100);
    }
  }
  global.AtlasCloud={
    initialize,
    queueSave,
    claimRestaurantTableViewLock,
    releaseRestaurantTableViewLock,
    registerEmployeePinHash,
    claimEmployeeTable,
    releaseEmployeeTable,
    updateEmployeeTable,
    commitEmployeeOrder,
    mergeEmployeeTables,
    verifyEmployeePin,
    authenticateEmployeeKioskPin,
    getEmployeeRestaurantId:()=>employeeRestaurantId,
    changeEmployeePin,
    validateEmployeePinChange,
    requestEmployeePinReset,
    verifyManagerPin,
    clearManagerAuthorization,
    onState,
    onConflict,
    getClient:()=>client,
    getContext:()=>context?clone(context):null,
    setManagerPinHash,
    verifyAdminManagerPin,
    hasManagerPinConfigured,
    getRevision:()=>revision,
    getState:()=>clone(localState()),
    isReady:()=>ready,
    flush:flushSave,
    async signOut(){
      if(employeePollTimer)global.clearInterval(employeePollTimer);
      employeePollTimer=null;
      if(subscription&&client)await client.removeChannel(subscription);
      subscription=null;ready=false;context=null;user=null;revision=0;employeeInviteId="";employeeSessionToken="";employeeAccessEnabled=true;
      try{sessionStorage.removeItem(EMPLOYEE_ACCESS_KEY);sessionStorage.removeItem(KIOSK_VERIFIED_KEY);sessionStorage.removeItem(EMPLOYEE_PENDING_INVITE_KEY);}catch(error){}
      if(employeePollTimer)global.clearInterval(employeePollTimer);
      employeePollTimer=null;
      if(client)await client.auth.signOut();
      localStorage.removeItem(CONTEXT_KEY);
    }
  };
})(window);
