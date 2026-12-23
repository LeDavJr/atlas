/* ATLAS Intelligence — conversation and cloud history */
(function(){
  "use strict";
  const $ = (id) => document.getElementById(id);
  const MAX_MESSAGES = 20;
  let client = null, context = null, userId = "", conversationId = null;
  let messages = [], busy = false;

  function escapeText(value){return String(value == null ? "" : value);}
  function makeMessageNode(message){
    const row=document.createElement("div");
    row.className="intelligence-message "+(message.role==="user"?"user":"assistant");
    const avatar=document.createElement("div");
    avatar.className="intelligence-message-avatar";
    avatar.textContent=message.role==="user"?"Vous":"✦";
    const body=document.createElement("div");
    body.className="intelligence-message-body";
    body.textContent=escapeText(message.content);
    const meta=document.createElement("span");
    meta.className="intelligence-message-meta";
    meta.textContent=message.role==="user"?"Vous":"ATLAS Intelligence";
    body.appendChild(meta);row.append(avatar,body);return row;
  }
  function renderMessages(){
    const root=$("intelligenceMessages");if(!root)return;
    root.replaceChildren();
    if(!messages.length){
      const welcome=document.createElement("div");welcome.className="intelligence-welcome";
      const mark=document.createElement("div");mark.className="intelligence-welcome-mark";mark.textContent="✦";
      const title=document.createElement("h2");title.textContent="Bonjour ! Comment puis-je t'aider ?";
      const desc=document.createElement("p");desc.textContent="Je peux répondre à tes questions en m'appuyant sur les données réelles de ton restaurant.";
      const suggestions=document.createElement("div");suggestions.className="intelligence-suggestions";
      ["Fais-moi un résumé de l'activité du restaurant.","Quelles réservations avons-nous prochainement ?","Fais un état des stocks et signale les quantités faibles.","Quels employés et quels plannings sont enregistrés ?"].forEach(prompt=>{
        const button=document.createElement("button");button.type="button";button.textContent=prompt;
        button.addEventListener("click",()=>sendMessage(prompt));suggestions.appendChild(button);
      });
      welcome.append(mark,title,desc,suggestions);root.appendChild(welcome);return;
    }
    messages.forEach(message=>root.appendChild(makeMessageNode(message)));
    root.scrollTop=root.scrollHeight;
  }
  function renderHistory(rows){
    const root=$("intelligenceConversationList");if(!root)return;root.replaceChildren();
    if(!rows.length){const p=document.createElement("p");p.className="muted";p.textContent="Aucune conversation pour le moment.";root.appendChild(p);return;}
    rows.forEach(row=>{
      const button=document.createElement("button");button.type="button";
      button.className="intelligence-conversation-item"+(row.id===conversationId?" active":"");
      const icon=document.createElement("b");icon.textContent="◌";
      const title=document.createElement("span");title.textContent=row.title||"Conversation";
      button.append(icon,title);button.addEventListener("click",()=>loadConversation(row.id));root.appendChild(button);
    });
  }
  async function loadHistory(){
    const {data,error}=await client.from("atlas_intelligence_conversations")
      .select("id,title,messages,updated_at").eq("restaurant_id",context.restaurantId)
      .eq("user_id",userId).order("updated_at",{ascending:false}).limit(30);
    if(error)throw error;
    renderHistory(data||[]);
    if(data&&data.length)await loadConversation(data[0].id,data);
    else renderMessages();
  }
  async function loadConversation(id,knownRows){
    const rows=knownRows|| (await client.from("atlas_intelligence_conversations").select("id,title,messages").eq("id",id).eq("restaurant_id",context.restaurantId).eq("user_id",userId).maybeSingle()).data;
    const row=Array.isArray(rows)?rows.find(item=>item.id===id):rows;
    if(!row)return;
    conversationId=row.id;
    messages=Array.isArray(row.messages)?row.messages.filter(item=>item&&["user","assistant"].includes(item.role)&&typeof item.content==="string").slice(-MAX_MESSAGES):[];
    renderMessages();if(knownRows)renderHistory(knownRows);else await refreshHistoryList();
  }
  async function refreshHistoryList(){
    const {data,error}=await client.from("atlas_intelligence_conversations").select("id,title,messages,updated_at")
      .eq("restaurant_id",context.restaurantId).eq("user_id",userId).order("updated_at",{ascending:false}).limit(30);
    if(error)throw error;renderHistory(data||[]);
  }
  async function persistConversation(){
    const title=(messages.find(item=>item.role==="user")?.content||"Nouvelle conversation").slice(0,80);
    const payload={restaurant_id:context.restaurantId,user_id:userId,title,messages:messages.slice(-MAX_MESSAGES),updated_at:new Date().toISOString()};
    if(conversationId){
      const {error}=await client.from("atlas_intelligence_conversations").update(payload).eq("id",conversationId).eq("restaurant_id",context.restaurantId);
      if(error)throw error;
    }else{
      const {data,error}=await client.from("atlas_intelligence_conversations").insert(payload).select("id").single();
      if(error)throw error;conversationId=data.id;
    }
    await refreshHistoryList();
  }
  function setBusy(value){
    busy=value;$("intelligenceSend").disabled=value;$("intelligenceInput").disabled=value;
    $("intelligenceSend").textContent=value?"…":"↑";
    const root=$("intelligenceMessages");
    const existing=root.querySelector(".intelligence-typing");if(existing)existing.remove();
    if(value){const typing=document.createElement("div");typing.className="intelligence-typing";typing.innerHTML="<i></i> ATLAS Intelligence réfléchit…";root.appendChild(typing);root.scrollTop=root.scrollHeight;}
  }
  async function sendMessage(raw){
    const content=String(raw||"").trim();if(!content||busy)return;
    if(!$("intelligenceInput").disabled)$("intelligenceInput").value="";
    messages.push({role:"user",content,created_at:new Date().toISOString()});
    messages=messages.slice(-MAX_MESSAGES);renderMessages();setBusy(true);
    try{
      await persistConversation();
      const {data,error}=await client.functions.invoke("atlas-intelligence",{
        body:{restaurantId:context.restaurantId,messages:messages.map(item=>({role:item.role,content:item.content}))}
      });
      if(error){
        let detail="";try{detail=(await error.context.clone().json()).error||"";}catch(e){}
        throw new Error(detail||error.message||"Impossible de contacter ATLAS Intelligence.");
      }
      if(!data||data.ok!==true||typeof data.reply!=="string")throw new Error(data?.error||"Réponse invalide du service IA.");
      messages.push({role:"assistant",content:data.reply,created_at:new Date().toISOString()});
      messages=messages.slice(-MAX_MESSAGES);renderMessages();await persistConversation();
    }catch(error){
      messages.push({role:"assistant",content:"Je n'ai pas pu traiter ta demande : "+(error.message||"erreur inconnue")+". Vérifie la configuration du service IA et réessaie.",created_at:new Date().toISOString()});
      messages=messages.slice(-MAX_MESSAGES);renderMessages();
      try{await persistConversation();}catch(saveError){console.error("Historique ATLAS Intelligence non sauvegardé :",saveError);}
    }finally{setBusy(false);$("intelligenceInput").focus();}
  }
  function newConversation(){
    conversationId=null;messages=[];renderMessages();renderHistory([]);
    $("intelligenceChatSubtitle").textContent="Nouvelle conversation";
    $("intelligenceInput").focus();
  }
  async function initialize(){
    const start=Date.now();
    while(!window.AtlasCloud?.isReady?.()&&Date.now()-start<25000)await new Promise(resolve=>setTimeout(resolve,250));
    if(!window.AtlasCloud?.isReady?.())throw new Error("La session ATLAS n'est pas encore prête. Recharge Admin après connexion.");
    client=window.AtlasCloud.getClient();context=window.AtlasCloud.getContext();
    if(!client||!context?.restaurantId)throw new Error("Impossible d'identifier le restaurant connecté.");
    const {data:sessionData,error:sessionError}=await client.auth.getSession();
    if(sessionError)throw sessionError;userId=sessionData.session?.user?.id||context.userId;
    if(!userId)throw new Error("Session utilisateur introuvable.");
    const {data:membership,error}=await client.from("restaurant_members").select("roles,status")
      .eq("restaurant_id",context.restaurantId).eq("user_id",userId).eq("status","active").maybeSingle();
    if(error)throw error;
    if(!membership||!Array.isArray(membership.roles)||!membership.roles.includes("owner")){
      $("intelligenceMessages").textContent="ATLAS Intelligence est actuellement réservé au propriétaire du restaurant.";
      $("intelligenceSend").disabled=true;$("intelligenceInput").disabled=true;return;
    }
    await loadHistory();
  }
  document.addEventListener("DOMContentLoaded",()=>{
    $("intelligenceComposer")?.addEventListener("submit",event=>{event.preventDefault();sendMessage($("intelligenceInput").value);});
    $("intelligenceInput")?.addEventListener("keydown",event=>{
      if(event.key==="Enter"&&!event.shiftKey){event.preventDefault();sendMessage($("intelligenceInput").value);}
    });
    $("intelligenceNewChat")?.addEventListener("click",newConversation);
    document.querySelectorAll("[data-intelligence-prompt]").forEach(button=>button.addEventListener("click",()=>sendMessage(button.dataset.intelligencePrompt)));
    initialize().catch(error=>{
      console.error("Initialisation ATLAS Intelligence :",error);
      const root=$("intelligenceMessages");if(root){root.replaceChildren();const p=document.createElement("p");p.className="muted";p.textContent=error.message||"Impossible de charger ATLAS Intelligence.";root.appendChild(p);}
    });
  });
})();