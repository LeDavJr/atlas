/* Atlas Cloud bridge — temporary compatibility layer for the existing local state model. */
(function(global){
  "use strict";

  const SUPABASE_URL="https://tlvnwsttxpqevxuhjtlm.supabase.co";
  const SUPABASE_PUBLISHABLE_KEY="sb_publishable_eOtXEoW3qa0M0wniO_wkHg_cKiJjDPV";
  const APP_STATE_KEY="atlasDataV1";
  const CONTEXT_KEY="atlasCloudContext";
  const CLIENT_KEY="atlasCloudClientId";
  let client=null;
  let context=null;
  let user=null;
  let revision=0;
  let ready=false;
  let pendingPayload=null;
  let saveTimer=null;
  let sending=false;
  let subscription=null;
  const listeners=new Set();
  const conflictListeners=new Set();

  function parseJson(value,fallback){
    try{return value?JSON.parse(value):fallback;}catch(error){return fallback;}
  }
  function clone(value){return JSON.parse(JSON.stringify(value));}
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
    // Keep the low-entropy manager PIN hash device-local; never publish it in shared cloud state.
    delete safe.managerPinHash;
    return safe;
  }
  function persistPayload(payload){
    const local=localState();
    const next=payload&&typeof payload==="object"?clone(payload):{};
    if(local.managerPinHash&&!next.managerPinHash)next.managerPinHash=local.managerPinHash;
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
  function setContext(next,userId){
    context={
      restaurantId:next.restaurantId,
      restaurantName:next.restaurantName||"",
      userId:userId||next.userId||"",
      selectedAt:new Date().toISOString()
    };
    localStorage.setItem(CONTEXT_KEY,JSON.stringify(context));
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
    return persistPayload(remote.payload||{});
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
        if(saveTimer||pendingPayload||sending){
          clearTimeout(saveTimer);
          saveTimer=null;
          pendingPayload=null;
          emitConflict({message:"Une autre session a modifié Atlas en même temps. Les dernières données du cloud ont été rechargées.",revision:Number(row.revision)||0});
        }
        revision=Number(row.revision)||revision;
        const payload=persistPayload(row.payload);
        emit(payload,{revision,source:"remote"});
      })
      .subscribe(status=>{
        global.dispatchEvent(new CustomEvent("atlascloud:connection",{detail:{status}}));
      });
  }
  async function initialize(){
    if(ready)return {ready:true,context,revision};
    if(!global.supabase||typeof global.supabase.createClient!=="function"){
      throw new Error("La bibliothèque Supabase n'a pas été chargée.");
    }
    if(!client){
      client=global.supabase.createClient(SUPABASE_URL,SUPABASE_PUBLISHABLE_KEY,{
        auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:true}
      });
    }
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
    ready=true;
    subscribeToState();
    return {ready:true,context,revision,payload:clone(payload),userId:user.id};
  }
  async function flushSave(){
    if(sending||!ready||!pendingPayload)return false;
    sending=true;
    const payload=pendingPayload;
    pendingPayload=null;
    clearTimeout(saveTimer);
    saveTimer=null;
    let saved=false;
    try{
      const {data,error}=await client.rpc("save_restaurant_app_state",{
        p_restaurant_id:context.restaurantId,
        p_payload:sanitizePayload(payload),
        p_expected_revision:revision,
        p_source_client_id:clientId()
      });
      if(error)throw error;
      if(data?.saved){
        revision=Number(data.revision)||revision+1;
        saved=true;
        global.dispatchEvent(new CustomEvent("atlascloud:saved",{detail:{revision}}));
      }else if(data?.conflict){
        revision=Number(data.revision)||revision;
        const remote=persistPayload(data.payload||{});
        emit(remote,{revision,source:"conflict"});
        emitConflict({message:"Conflit de synchronisation : les données du cloud ont été conservées. Recharge la page avant de continuer.",revision});
      }
    }catch(error){
      console.error("Erreur de synchronisation Atlas:",error);
      global.dispatchEvent(new CustomEvent("atlascloud:error",{detail:{message:error.message||"Erreur de synchronisation"}}));
    }finally{
      sending=false;
      if(pendingPayload&&!saveTimer)saveTimer=setTimeout(flushSave,100);
    }
    return saved;
  }
  function queueSave(payload){
    if(!ready)return false;
    pendingPayload=clone(payload||{});
    clearTimeout(saveTimer);
    saveTimer=setTimeout(flushSave,300);
    return true;
  }
  function onState(callback){if(typeof callback==="function")listeners.add(callback);return()=>listeners.delete(callback);}
  function onConflict(callback){if(typeof callback==="function")conflictListeners.add(callback);return()=>conflictListeners.delete(callback);}
  global.AtlasCloud={
    initialize,
    queueSave,
    onState,
    onConflict,
    getClient:()=>client,
    getContext:()=>context?clone(context):null,
    getRevision:()=>revision,
    getState:()=>clone(localState()),
    isReady:()=>ready,
    flush:flushSave,
    async signOut(){
      if(subscription&&client)await client.removeChannel(subscription);
      subscription=null;ready=false;context=null;user=null;revision=0;
      if(client)await client.auth.signOut();
      localStorage.removeItem(CONTEXT_KEY);
    }
  };
})(window);
