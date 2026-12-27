/* Alia — conversation and cloud history */
(function(){
  "use strict";
  const $ = (id) => document.getElementById(id);
  const MAX_MESSAGES = 20;
  let client = null, context = null, userId = "", conversationId = null, browserToken = "";
  let messages = [], busy = false;
  let voiceRecognition=null,voiceEnabled=false,voiceAwaitingCommand=false,voiceProcessing=false,voiceRestartTimer=null;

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
    if(message.proposal?.type==="wine_pairings_batch"){
      const p=message.proposal;const panel=document.createElement("div");panel.className="intelligence-action-proposal";
      const heading=document.createElement("strong");heading.textContent="Accords mets-vins proposés · "+p.proposals.length+" vin(s)";panel.appendChild(heading);
      (p.proposals||[]).forEach(item=>{const line=document.createElement("div");line.className="intelligence-proposal-day";const name=document.createElement("b");name.textContent=item.productName;const values=document.createElement("span");values.textContent=(item.pairings||[]).map(id=>({aperitif:"🥂 Apéritif",seafood:"🦪 Fruits de mer",fish:"🐟 Poissons",white_meat:"🍗 Viandes blanches",red_meat:"🥩 Viandes rouges",charcuterie:"🥓 Charcuterie",cheese:"🧀 Fromages",vegetables:"🥗 Légumes",dessert:"🍰 Desserts",spicy:"🌶️ Plats épicés"}[id]||id)).join(" · ");line.append(name,values);panel.appendChild(line);});
      if(p.failures?.length){const warning=document.createElement("small");warning.className="intelligence-delivery-warning";warning.textContent="Non analysés : "+p.failures.map(x=>x.productName).join(", ");panel.appendChild(warning);}
      const warning=document.createElement("small");warning.textContent="Aucun accord n’est encore enregistré. Vérifie les propositions avant de les appliquer. Les accords définis manuellement sont protégés.";panel.appendChild(warning);
      const button=document.createElement("button");button.type="button";button.className="primary intelligence-confirm-action";button.textContent="Valider les accords pour ces "+p.proposals.length+" vins";button.addEventListener("click",()=>confirmWineBatchProposal(p,button));panel.appendChild(button);
      const cancel=document.createElement("button");cancel.type="button";cancel.className="secondary-button";cancel.textContent="Annuler";cancel.addEventListener("click",()=>{const m=messages.find(item=>item.proposal===p);if(m)m.proposal=null;renderMessages();persistConversation();});panel.appendChild(cancel);body.appendChild(panel);
    } else if(message.proposal?.type==="employee_schedule"){
      const proposal=message.proposal; const names=["Lundi","Mardi","Mercredi","Jeudi","Vendredi","Samedi","Dimanche"];
      const panel=document.createElement("div");panel.className="intelligence-action-proposal";
      const heading=document.createElement("strong");heading.textContent="Planning proposé · "+proposal.employeeName;panel.appendChild(heading);
      proposal.days.forEach((day,index)=>{const line=document.createElement("div");line.className="intelligence-proposal-day";const label=document.createElement("b");label.textContent=names[index];const value=document.createElement("span");const slots=(day.slots||[]).filter(slot=>slot.start&&slot.end);value.textContent=slots.length?slots.map(slot=>slot.start+"–"+slot.end).join(" / "):"Repos";line.append(label,value);panel.appendChild(line);});
      const button=document.createElement("button");button.type="button";button.className="primary intelligence-confirm-action";button.textContent="Valider et enregistrer dans ATLAS";button.addEventListener("click",()=>confirmScheduleProposal(proposal,button));panel.appendChild(button);body.appendChild(panel);
    } else if(message.proposal?.type==="stock_adjustment"){
      const p=message.proposal;const panel=document.createElement("div");panel.className="intelligence-action-proposal";
      const heading=document.createElement("strong");heading.textContent=(p.operation==="add"?"Ajout de stock":"Retrait de stock")+" · "+p.productName;panel.appendChild(heading);
      const details=document.createElement("div");details.className="intelligence-proposal-day";details.textContent="Stock : "+p.currentQuantity+" → "+p.nextQuantity+" "+p.unit+" ( "+(p.operation==="add"?"+":"−")+p.quantity+" )";panel.appendChild(details);
      if(p.reason){const reason=document.createElement("small");reason.textContent="Motif : "+p.reason;panel.appendChild(reason);}
      const button=document.createElement("button");button.type="button";button.className="primary intelligence-confirm-action";button.textContent="Confirmer la modification du stock";button.addEventListener("click",()=>confirmStockProposal(p,button));panel.appendChild(button);body.appendChild(panel);
    } else if(message.proposal?.type==="stock_product_creation"){
      const p=message.proposal;const panel=document.createElement("div");panel.className="intelligence-action-proposal";
      const heading=document.createElement("strong");heading.textContent="Nouveaux produits · "+p.categoryName;panel.appendChild(heading);
      (p.products||[]).forEach(item=>{const line=document.createElement("div");line.className="intelligence-proposal-day";line.textContent=item.name+" · Stock initial : "+item.quantity+" "+item.unit;panel.appendChild(line);});
      const button=document.createElement("button");button.type="button";button.className="primary intelligence-confirm-action";button.textContent="Créer ces produits dans ATLAS";button.addEventListener("click",()=>confirmProductProposal(p,button));panel.appendChild(button);body.appendChild(panel);
    } else if(message.proposal?.type==="stock_delivery"){
      const p=message.proposal;const panel=document.createElement("div");panel.className="intelligence-action-proposal intelligence-delivery-proposal";
      const heading=document.createElement("strong");heading.textContent="Bon de livraison à vérifier";panel.appendChild(heading);
      const meta=document.createElement("small");meta.textContent=[p.supplier,p.deliveryNumber?"BL n° "+p.deliveryNumber:"",p.deliveryDate,p.fileName].filter(Boolean).join(" · ");panel.appendChild(meta);
      const products=window.AtlasIntelligenceActions?.getStockDeliveryProducts?.()||[];
      const lineUis=[];
      const button=document.createElement("button");button.type="button";button.className="primary intelligence-confirm-action";button.textContent="Valider la livraison et ajouter au stock";button.disabled=true;
      const refreshValidation=()=>{
        (p.lines||[]).forEach((line,index)=>{
          const ui=lineUis[index];if(!ui)return;
          const selected=products.find(item=>String(item.id)===String(line.stockProductId));
          const packages=Number(line.packages),units=Number(line.unitsPerPackage),total=packages*units;
          line.stockProductName=selected?.name||"";line.currentQuantity=selected?.quantity??null;
          line.unit=selected?.unit||line.unit||"unité";line.totalUnits=Number.isInteger(packages)&&packages>0&&Number.isInteger(units)&&units>0&&Number.isFinite(total)&&total>0?total:0;
          line.needsReview=!selected||!line.totalUnits||line.unit.toLocaleLowerCase("fr-FR")!==(selected?.unit||"unité").toLocaleLowerCase("fr-FR");
          ui.calc.textContent=(line.packages||0)+" conditionnement(s) × "+(line.unitsPerPackage||0)+" unités = "+line.totalUnits+" "+line.unit;
          ui.status.textContent=selected?"Stock ATLAS : "+selected.name+" · actuel "+selected.quantity+" "+selected.unit:"⚠ Choisis le produit correspondant dans le stock";
          ui.status.className=line.needsReview?"intelligence-delivery-warning":"intelligence-delivery-status";
        });
        button.disabled=!(p.lines||[]).length||p.lines.some(line=>line.needsReview||!line.stockProductId||!line.totalUnits);
      };
      (p.lines||[]).forEach((line,index)=>{
        const card=document.createElement("div");card.className="intelligence-delivery-line";
        const title=document.createElement("strong");title.textContent=line.productName||"Produit "+(index+1);card.appendChild(title);
        const productLabel=document.createElement("label");productLabel.textContent="Produit dans le stock ATLAS";
        const select=document.createElement("select");select.className="intelligence-delivery-select";
        const empty=document.createElement("option");empty.value="";empty.textContent="— Sélectionner un produit —";select.appendChild(empty);
        products.forEach(product=>{const option=document.createElement("option");option.value=String(product.id);option.textContent=product.name+" · "+product.quantity+" "+product.unit;select.appendChild(option);});
        select.value=line.stockProductId||"";
        const fields=document.createElement("div");fields.className="intelligence-delivery-fields";
        const packageLabel=document.createElement("label");packageLabel.textContent="Nombre de cartons";
        const packageInput=document.createElement("input");packageInput.type="number";packageInput.min="1";packageInput.step="1";packageInput.value=String(line.packages||"");packageInput.setAttribute("aria-label","Nombre de cartons");
        const unitsLabel=document.createElement("label");unitsLabel.textContent="Unités par carton";
        const unitsInput=document.createElement("input");unitsInput.type="number";unitsInput.min="1";unitsInput.step="1";unitsInput.value=String(line.unitsPerPackage||"");unitsInput.setAttribute("aria-label","Unités par carton");
        fields.append(packageLabel,packageInput,unitsLabel,unitsInput);
        const calc=document.createElement("div");calc.className="intelligence-delivery-calculation";
        const status=document.createElement("small");
        lineUis[index]={calc,status};
        const edit=()=>{line.packages=Number(packageInput.value);line.unitsPerPackage=Number(unitsInput.value);refreshValidation();};
        select.addEventListener("change",()=>{line.stockProductId=select.value;const chosen=products.find(item=>item.id===select.value);if(chosen){line.unit=chosen.unit||"unité";line.notes="";}refreshValidation();});
        packageInput.addEventListener("input",edit);unitsInput.addEventListener("input",edit);
        card.append(productLabel,select,fields,calc,status);
        if(line.notes){const note=document.createElement("small");note.className="intelligence-delivery-warning";note.textContent="Note de lecture : "+line.notes;card.appendChild(note);}
        panel.appendChild(card);
      });
      const warning=document.createElement("small");warning.textContent="Vérifie chaque produit et chaque conditionnement. Les stocks ne seront modifiés qu’après ta validation.";panel.appendChild(warning);
      button.addEventListener("click",()=>confirmDeliveryProposal(p,button));panel.appendChild(button);
      const cancel=document.createElement("button");cancel.type="button";cancel.className="secondary-button";cancel.textContent="Annuler";cancel.addEventListener("click",()=>{const m=messages.find(item=>item.proposal===p);if(m)m.proposal=null;renderMessages();persistConversation();});panel.appendChild(cancel);body.appendChild(panel);
      refreshValidation();
    } else if(message.proposal?.type==="menu_creation"){
      const p=message.proposal;const panel=document.createElement("div");panel.className="intelligence-action-proposal";
      const heading=document.createElement("strong");heading.textContent="Nouveau menu · "+p.name;panel.appendChild(heading);
      const price=document.createElement("div");price.textContent="Prix : "+Number(p.price).toFixed(2).replace(".",",")+" €";panel.appendChild(price);
      if(p.description){const desc=document.createElement("small");desc.textContent=p.description;panel.appendChild(desc);}
      const availability=document.createElement("small");availability.textContent=p.availability?.enabled?"Disponibilités : "+(p.availability.days||[]).filter(day=>(day.ranges||[]).length).map(day=>["Lun","Mar","Mer","Jeu","Ven","Sam","Dim"][day.day]+" "+day.ranges.map(range=>range.start+"–"+range.end).join(" / ")).join(" · "):"Disponibilité : toute la semaine, sans restriction horaire";panel.appendChild(availability);
      (p.steps||[]).forEach(step=>{const line=document.createElement("div");line.className="intelligence-proposal-day";const label=document.createElement("b");label.textContent=step.name+" ("+step.min+" à "+step.max+")";const value=document.createElement("span");value.textContent=(step.products||[]).map(x=>x.productName||x.categoryName||"Choix").join(", ");line.append(label,value);panel.appendChild(line);});
      const button=document.createElement("button");button.type="button";button.className="primary intelligence-confirm-action";button.textContent="Créer ce menu dans ATLAS";button.addEventListener("click",()=>confirmMenuProposal(p,button));panel.appendChild(button);body.appendChild(panel);
    }
    const meta=document.createElement("span");
    meta.className="intelligence-message-meta";
    meta.textContent=message.role==="user"?"Vous":"Alia";
    body.appendChild(meta);row.append(avatar,body);return row;
  }
  async function confirmScheduleProposal(proposal,button){
    if(busy)return;
    if(!window.confirm("Enregistrer le planning proposé pour "+proposal.employeeName+" dans ATLAS ?"))return;
    button.disabled=true;button.textContent="Enregistrement…";
    try{
      const result=await window.AtlasIntelligenceActions?.applyEmployeeSchedule?.(proposal.employeeId,proposal.days);
      if(!result)throw new Error("Le module de planning ATLAS n’est pas disponible. Recharge Admin.");
      const message=messages.find(item=>item.proposal===proposal);if(message)message.proposal=null;
      messages.push({role:"assistant",content:"Planning enregistré dans ATLAS pour "+result.employeeName+". Total hebdomadaire : "+Math.floor(result.totalMinutes/60)+" h"+(result.totalMinutes%60?" "+String(result.totalMinutes%60).padStart(2,"0"):"")+".",created_at:new Date().toISOString()});
      messages=messages.slice(-MAX_MESSAGES);renderMessages();await persistConversation();
      if(speakReply)speakVoice(data.reply);
      return data.reply;
    }catch(error){button.disabled=false;button.textContent="Réessayer l’enregistrement";messages.push({role:"assistant",content:"Échec de l’enregistrement : "+(error.message||"erreur inconnue")+". Le planning n’est pas considéré comme enregistré.",created_at:new Date().toISOString()});messages=messages.slice(-MAX_MESSAGES);renderMessages();}
  }
  async function finishActionProposal(proposal,button,action,successText,confirmText){
    if(busy)return;if(!window.confirm(confirmText))return;button.disabled=true;button.textContent="Enregistrement…";
    try{const result=await action();if(!result)throw new Error("ATLAS n’a pas confirmé la sauvegarde cloud.");const message=messages.find(item=>item.proposal===proposal);if(message)message.proposal=null;messages.push({role:"assistant",content:successText(result),created_at:new Date().toISOString()});messages=messages.slice(-MAX_MESSAGES);renderMessages();await persistConversation();}
    catch(error){button.disabled=false;button.textContent="Réessayer";messages.push({role:"assistant",content:"Échec de l’opération : "+(error.message||"erreur inconnue")+". La modification n’est pas considérée comme enregistrée.",created_at:new Date().toISOString()});messages=messages.slice(-MAX_MESSAGES);renderMessages();}
  }
  async function confirmStockProposal(p,button){return finishActionProposal(p,button,()=>window.AtlasIntelligenceActions?.applyStockAdjustment?.(p.productId,p.nextQuantity,p.currentQuantity),r=>"Stock mis à jour pour "+r.productName+" : "+r.quantity+" "+r.unit+".","Confirmer le stock de "+p.productName+" à "+p.nextQuantity+" "+p.unit+" ?");}
  async function confirmWineBatchProposal(p,button){return finishActionProposal(p,button,()=>window.AtlasWinePairings?.apply?.(p),r=>"Accords mets-vins enregistrés pour "+r.count+" vins : "+r.names.join(", ")+". Les catalogues Admin et Pad seront synchronisés.","Appliquer les accords proposés pour "+p.proposals.length+" vins ? Les accords manuels seront conservés.");}
  function receiveWineBatchProposal(batch,content){messages.push({role:"assistant",content:content||"Voici les accords proposés pour les vins disponibles. Vérifie-les avant validation.",proposal:batch,created_at:new Date().toISOString()});messages=messages.slice(-MAX_MESSAGES);renderMessages();persistConversation();}
  window.addEventListener("atlas-wine-batch-proposal",event=>receiveWineBatchProposal(event.detail));
  async function confirmProductProposal(p,button){return finishActionProposal(p,button,()=>window.AtlasIntelligenceActions?.createStockProducts?.(p),r=>r.products.length+" produit(s) créé(s) dans "+r.categoryName+" : "+r.products.map(item=>item.name+" ("+item.quantity+" "+item.unit+")").join(", ")+".","Créer "+p.products.length+" produit(s) dans « "+p.categoryName+" » ?");}
  async function confirmMenuProposal(p,button){return finishActionProposal(p,button,()=>window.AtlasIntelligenceActions?.createStockMenu?.(p),r=>"Menu « "+r.name+" » créé dans le catalogue ATLAS à "+Number(r.price).toFixed(2).replace(".",",")+" € avec "+r.steps+" catégorie(s) de choix.","Créer le menu « "+p.name+" » à "+Number(p.price).toFixed(2).replace(".",",")+" € dans ATLAS ?");}
  async function confirmDeliveryProposal(p,button){
    return finishActionProposal(p,button,()=>window.AtlasIntelligenceActions?.applyStockDelivery?.(p),r=>"Livraison enregistrée : "+r.lines.map(x=>x.name+" +"+x.added+" "+x.unit).join(", ")+". Les stocks cloud ont été synchronisés.","Confirmer l’ajout au stock des "+p.lines.reduce((sum,line)=>sum+Number(line.totalUnits||0),0)+" unités reconnues sur ce bon de livraison ?");
  }
  async function analyzeDeliveryFile(file){
    if(busy||!file)return;
    const allowed=["application/pdf","image/jpeg","image/png","image/webp"];
    if(!allowed.includes(file.type)||file.size>8*1024*1024){messages.push({role:"assistant",content:"Fichier refusé : choisis un PDF, JPG, PNG ou WEBP de 8 Mo maximum.",created_at:new Date().toISOString()});renderMessages();return;}
    const input=$("intelligenceDeliveryFile");if(input)input.value="";
    const reader=new FileReader();
    reader.onload=async()=>{
      try{
        const dataUrl=String(reader.result||"");const fileData=dataUrl.split(",")[1]||"";
        messages.push({role:"user",content:"📎 Bon de livraison envoyé : "+file.name,created_at:new Date().toISOString()});messages=messages.slice(-MAX_MESSAGES);renderMessages();setBusy(true);await persistConversation();
        const {data,error}=await client.functions.invoke("atlas-intelligence",{body:{action:"analyze_delivery",restaurantId:context.restaurantId,command:"Analyse ce bon de livraison et prépare le récapitulatif.",messages:[{role:"user",content:"Analyse ce bon de livraison et prépare le récapitulatif."}],fileName:file.name,mimeType:file.type,fileData}});
        if(error){let detail="";try{detail=(await error.context.clone().json()).error||"";}catch(e){}throw new Error(detail||error.message||"Analyse impossible.");}
        if(!data?.ok||!data.proposal)throw new Error(data?.error||"Le bon de livraison n’a pas pu être lu.");
        messages.push({role:"assistant",content:data.reply||"Voici le récapitulatif du bon de livraison.",proposal:data.proposal,created_at:new Date().toISOString()});messages=messages.slice(-MAX_MESSAGES);renderMessages();await persistConversation();
      }catch(error){messages.push({role:"assistant",content:"Je n’ai pas pu analyser ce bon de livraison : "+(error.message||"erreur inconnue")+". Aucun stock n’a été modifié.",created_at:new Date().toISOString()});messages=messages.slice(-MAX_MESSAGES);renderMessages();try{await persistConversation();}catch(e){}}
      finally{setBusy(false);}
    };
    reader.onerror=()=>{messages.push({role:"assistant",content:"Lecture du fichier impossible. Aucun stock n’a été modifié.",created_at:new Date().toISOString()});renderMessages();};
    reader.readAsDataURL(file);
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
    if(value){const typing=document.createElement("div");typing.className="intelligence-typing";typing.innerHTML="<i></i> Alia réfléchit…";root.appendChild(typing);root.scrollTop=root.scrollHeight;}
  }
  async function sendMessage(raw,speakReply=false){
    const content=String(raw||"").trim();if(!content||busy)return;
    if(!$("intelligenceInput").disabled)$("intelligenceInput").value="";
    messages.push({role:"user",content,created_at:new Date().toISOString()});
    messages=messages.slice(-MAX_MESSAGES);renderMessages();setBusy(true);
    try{
      await persistConversation();
      if(/\b(tous|toutes|l’ensemble|ensemble)\b/i.test(content)&&/\b(vins?|vin\s+disponibles?)\b/i.test(content)&&/\b(accords?|pictogrammes?|associer|attribuer|analyser|checker|vérifier|verifier)\b/i.test(content)){
        const batch=await window.AtlasWinePairings?.analyzeAvailable?.();
        if(!batch)throw new Error("Le module d’analyse groupée des vins n’est pas disponible.");
        receiveWineBatchProposal(batch,"J’ai analysé les vins actuellement disponibles. Voici mes propositions d’accords et de pictogrammes. Vérifie-les avant de les appliquer.");
        setBusy(false);if(speakReply)speakVoice("J’ai terminé l’analyse des vins disponibles. Les propositions attendent ta validation.");return "Propositions d’accords prêtes à vérifier."; 
      }
      const requestBody={restaurantId:context.restaurantId,command:content,messages:messages.slice(-6).map(item=>({role:item.role,content:item.content.slice(0,1200)}))};
      let {data,error}=await client.functions.invoke("atlas-intelligence",{body:requestBody});
      if(error){
        let detail="";try{detail=(await error.context.clone().json()).error||"";}catch(e){}
        throw new Error(detail||error.message||"Impossible de contacter Alia.");
      }
      if(data?.browserRequest){
        if(!browserToken){browserToken=window.prompt("Colle le jeton affiché dans le terminal du compagnon Alia Browser. Il reste uniquement en mémoire jusqu'au rechargement de cette page.")||"";}
        if(!browserToken)throw new Error("Connexion au navigateur annulée : jeton manquant.");
        const browserHistory=[];
        let browserSteps=0;
        while(data?.browserRequest && browserSteps<5){
          const request=data.browserRequest;
          const isCartClick=request.action==="click"&&/\b(ajouter au panier|ajout(?:er)? au panier|add to cart|add to basket)\b/i.test(String(request.target||""));
          if(["click","fill"].includes(request.action)&&!isCartClick&&!window.confirm("Alia demande à agir dans Chrome : "+request.action+(request.target?" · "+request.target:"")+(request.selector?" · "+request.selector:"")+". Vérifie que cette action est souhaitée."))throw new Error("Action navigateur annulée.");
          let browserResponse;
          try{
            browserResponse=await fetch("http://127.0.0.1:3210/action",{method:"POST",headers:{"Content-Type":"application/json","X-Alia-Token":browserToken},body:JSON.stringify(request)});
          }catch(e){throw new Error("Compagnon Alia Browser introuvable. Lance start.bat sur ton PC et laisse le terminal ouvert.");}
          const browserData=await browserResponse.json();
          if(!browserResponse.ok||!browserData.ok)throw new Error(browserData.error||"Le navigateur a refusé la demande.");
          browserHistory.push({action:request.action,result:browserData.result});
          browserSteps++;
          const {data:continued,error:continueError}=await client.functions.invoke("atlas-intelligence",{body:{...requestBody,browserHistory,browserFinal:browserSteps>=5}});
          if(continueError){let detail="";try{detail=(await continueError.context.clone().json()).error||"";}catch(e){}throw new Error(detail||continueError.message||"Impossible de poursuivre la navigation.");}
          data=continued;
        }
        if(data?.browserRequest)throw new Error("Alia a atteint la limite de cinq actions navigateur pour cette demande. Le panier n'a pas été validé.");
      }
      if(!data||data.ok!==true||typeof data.reply!=="string")throw new Error(data?.error||"Réponse invalide du service IA.");
      messages.push({role:"assistant",content:data.reply,proposal:data.proposal||null,created_at:new Date().toISOString()});
      messages=messages.slice(-MAX_MESSAGES);renderMessages();await persistConversation();
      if(speakReply)speakVoice(data.reply);
      return data.reply;
    }catch(error){
      messages.push({role:"assistant",content:"Je n'ai pas pu traiter ta demande : "+(error.message||"erreur inconnue")+". Vérifie la configuration du service IA et réessaie.",created_at:new Date().toISOString()});
      messages=messages.slice(-MAX_MESSAGES);renderMessages();
      try{await persistConversation();}catch(saveError){console.error("Historique Alia non sauvegardé :",saveError);}
      if(speakReply)speakVoice("Je n’ai pas réussi à traiter ta demande. Réessaie.");
      return null;
    }finally{setBusy(false);if(!voiceEnabled)$("intelligenceInput").focus();}
  }
  function newConversation(){
    conversationId=null;messages=[];renderMessages();renderHistory([]);
    $("intelligenceChatSubtitle").textContent="Nouvelle conversation";
    $("intelligenceInput").focus();
  }

  function voiceStatus(message,active=false){
    const status=$("intelligenceVoiceStatus"),button=$("intelligenceMic");
    if(status)status.textContent=message;
    if(button){button.classList.toggle("is-listening",active);button.setAttribute("aria-pressed",String(active));button.title=active?"Désactiver Hey Atlas":"Activer Hey Atlas";}
  }
  function speakVoice(text,onEnd){
    if(!("speechSynthesis" in window)){if(onEnd)onEnd();return;}
    window.speechSynthesis.cancel();
    const utterance=new SpeechSynthesisUtterance(String(text||""));
    utterance.lang="fr-FR";utterance.rate=1;
    utterance.onend=()=>{if(onEnd)onEnd();};
    utterance.onerror=()=>{if(onEnd)onEnd();};
    window.speechSynthesis.speak(utterance);
  }
  function stopVoice(){
    voiceEnabled=false;voiceAwaitingCommand=false;voiceProcessing=false;
    if(voiceRestartTimer)clearTimeout(voiceRestartTimer);
    voiceRestartTimer=null;
    if(voiceRecognition){try{voiceRecognition.onend=null;voiceRecognition.stop();}catch(error){}voiceRecognition=null;}
    if("speechSynthesis" in window)window.speechSynthesis.cancel();
    voiceStatus("Commande vocale désactivée.",false);
  }
  function startRecognition(){
    if(!voiceEnabled||!voiceRecognition||voiceProcessing)return;
    try{voiceRecognition.start();}catch(error){if(error.name!=="InvalidStateError")voiceStatus("Impossible de démarrer le microphone : "+error.message,false);}
  }
  function startVoice(){
    const Recognition=window.SpeechRecognition||window.webkitSpeechRecognition;
    if(!Recognition){
      voiceStatus("La reconnaissance vocale n’est pas disponible dans cette version de Safari. Tu peux utiliser la dictée du clavier iPhone dans le champ de message.",false);
      return;
    }
    stopVoice();
    voiceEnabled=true;voiceAwaitingCommand=false;voiceProcessing=false;
    const recognition=new Recognition();voiceRecognition=recognition;
    recognition.lang="fr-FR";recognition.continuous=true;recognition.interimResults=true;recognition.maxAlternatives=1;
    recognition.onstart=()=>voiceStatus("J’écoute « Hey Atlas »… Garde cette page ouverte au premier plan.",true);
    recognition.onerror=(event)=>{
      if(!voiceEnabled)return;
      if(event.error==="not-allowed"||event.error==="service-not-allowed"){
        voiceStatus("Microphone refusé. Autorise le microphone pour Safari dans les réglages de l’iPhone.",false);stopVoice();
      }else if(event.error==="audio-capture"){voiceStatus("Microphone introuvable.",false);stopVoice();}
    };
    recognition.onresult=(event)=>{
      if(!voiceEnabled||voiceProcessing)return;
      for(let index=event.resultIndex;index<event.results.length;index++){
        const result=event.results[index],transcript=String(result[0]?.transcript||"").trim();
        if(!transcript)continue;
        if(!voiceAwaitingCommand){
          const match=transcript.match(/(?:hey|hé|et)\s+atlas\b[,.!;:]?\s*(.*)$/i);
          if(match){
            const remainder=String(match[1]||"").trim();
            voiceAwaitingCommand=true;
            try{recognition.stop();}catch(error){}
            if(remainder){
              voiceAwaitingCommand=false;voiceProcessing=true;voiceStatus("Commande détectée, Alia traite ta demande…",true);
              sendMessage(remainder,true).finally(()=>{
                voiceProcessing=false;
                if(voiceEnabled){voiceStatus("Je reste à l’écoute de « Hey Atlas »…",true);voiceRestartTimer=setTimeout(startRecognition,800);}
              });
            }else{
              voiceStatus("Alia t’écoute. Parle après le « Oui ? ».",true);
              speakVoice("Oui ?",()=>{
                if(voiceEnabled){voiceAwaitingCommand=true;voiceRestartTimer=setTimeout(startRecognition,250);}
              });
              voiceRestartTimer=setTimeout(()=>{
                if(voiceEnabled&&voiceAwaitingCommand&&!voiceProcessing){
                  voiceAwaitingCommand=false;voiceStatus("Je n’ai pas entendu de commande. Je reste à l’écoute de « Hey Atlas »…",true);startRecognition();
                }
              },12000);
            }
            return;
          }
        }else if(result.isFinal){
          voiceAwaitingCommand=false;voiceProcessing=true;
          if(voiceRestartTimer)clearTimeout(voiceRestartTimer);
          voiceStatus("Commande reçue, Alia réfléchit…",true);
          try{recognition.stop();}catch(error){}
          sendMessage(transcript,true).finally(()=>{
            voiceProcessing=false;
            if(voiceEnabled){voiceStatus("Je reste à l’écoute de « Hey Atlas »…",true);voiceRestartTimer=setTimeout(startRecognition,900);}
          });
          return;
        }
      }
    };
    recognition.onend=()=>{
      if(!voiceEnabled||voiceProcessing||voiceAwaitingCommand)return;
      voiceRestartTimer=setTimeout(startRecognition,450);
    };
    startRecognition();
  }
  function toggleVoice(){
    if(voiceEnabled){stopVoice();return;}
    if(!$("intelligenceSection")?.classList.contains("active")){
      voiceStatus("Ouvre Alia avant d’activer le microphone.",false);return;
    }
    startVoice();
  }

  function tokenLabel(n){return new Intl.NumberFormat("fr-FR").format(Number(n)||0)+" tokens";}
  async function refreshUsage(){
    const btn=$("intelligenceUsageRefresh"),root=$("intelligenceUsageRecent");if(btn){btn.disabled=true;btn.textContent="Chargement…";}
    try{
      const {data,error}=await client.functions.invoke("atlas-intelligence",{body:{restaurantId:context.restaurantId,action:"usage_summary"}});
      if(error)throw new Error(error.message||"Suivi indisponible.");if(!data?.ok)throw new Error(data?.error||"Suivi indisponible.");
      $("intelligenceUsageToday").textContent=tokenLabel(data.today.tokens);$("intelligenceRequestsToday").textContent=data.today.requests+" requêtes";
      $("intelligenceUsageMonth").textContent=tokenLabel(data.month.tokens);$("intelligenceRequestsMonth").textContent=data.month.requests+" requêtes";
      $("intelligenceUsage30Days").textContent=tokenLabel(data.last30Days.tokens);$("intelligenceRequests30Days").textContent=data.last30Days.requests+" requêtes";
      $("intelligenceUsageNote").textContent="Entrée : "+tokenLabel(data.month.inputTokens)+" · Sortie : "+tokenLabel(data.month.outputTokens)+". Actualisé à la demande.";
      root.replaceChildren();if(!data.recent.length){const p=document.createElement("p");p.textContent="Aucune requête enregistrée.";root.appendChild(p);}
      data.recent.forEach(item=>{const line=document.createElement("div");line.className="intelligence-usage-line";line.textContent=new Date(item.created_at).toLocaleString("fr-FR")+" · "+tokenLabel(item.total_tokens)+" · "+(item.provider==="restaurant"?"Clé restaurant":"Clé ATLAS");root.appendChild(line);});
    }catch(error){$("intelligenceUsageNote").textContent="Suivi indisponible : "+error.message;}
    finally{if(btn){btn.disabled=false;btn.textContent="↻ Actualiser";}}
  }
  function toggleUsage(){const panel=$("intelligenceUsagePanel");if(panel){panel.hidden=!panel.hidden;if(!panel.hidden)refreshUsage();}}
  async function callKeyAction(action,apiKey){
    const {data,error}=await client.functions.invoke("atlas-intelligence",{body:{restaurantId:context.restaurantId,action,apiKey}});
    if(error){let detail="";try{detail=(await error.context.clone().json()).error||"";}catch(e){}throw new Error(detail||error.message||"Impossible de modifier la configuration IA.");}
    if(!data?.ok)throw new Error(data?.error||"Réponse invalide du service IA.");return data;
  }
  async function refreshKeyStatus(){
    const status=$("intelligenceKeyStatus");if(!status)return;
    try{const data=await callKeyAction("key_status");status.textContent=data.configured?"Clé propre à cet établissement activée.":"Clé ATLAS utilisée par défaut.";}
    catch(error){status.textContent="Configuration indisponible : "+error.message;}
  }
  async function saveRestaurantKey(){
    const input=$("intelligenceApiKey"),button=$("intelligenceSaveKey"),value=input.value.trim();
    if(!value){$("intelligenceKeyStatus").textContent="Saisis une clé OpenAI avant de l’enregistrer.";return;}
    button.disabled=true;button.textContent="Vérification…";
    try{await callKeyAction("save_key",value);input.value="";$("intelligenceKeyStatus").textContent="Clé du restaurant vérifiée et enregistrée. Alia l’utilisera pour cet établissement.";}
    catch(error){$("intelligenceKeyStatus").textContent="Échec : "+error.message;}
    finally{button.disabled=false;button.textContent="Enregistrer ma clé";}
  }
  async function removeRestaurantKey(){
    const button=$("intelligenceRemoveKey");if(!window.confirm("Supprimer la clé propre à ce restaurant et revenir à la clé ATLAS ?"))return;
    button.disabled=true;try{await callKeyAction("delete_key");$("intelligenceKeyStatus").textContent="Clé ATLAS utilisée par défaut.";}
    catch(error){$("intelligenceKeyStatus").textContent="Échec : "+error.message;}finally{button.disabled=false;}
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
      $("intelligenceMessages").textContent="Alia est actuellement réservé au propriétaire du restaurant.";
      $("intelligenceSend").disabled=true;$("intelligenceInput").disabled=true;$("intelligenceMic").disabled=true;voiceStatus("Alia est réservé au propriétaire du restaurant.",false);return;
    }
    $("intelligenceSaveKey")?.addEventListener("click",saveRestaurantKey);
    $("intelligenceRemoveKey")?.addEventListener("click",removeRestaurantKey);
    await refreshKeyStatus();
    await loadHistory();
  }
  document.addEventListener("DOMContentLoaded",()=>{
    // Le panneau doit pouvoir s’ouvrir indépendamment du chargement asynchrone du profil propriétaire.
    $("intelligenceUsageToggle")?.addEventListener("click",toggleUsage);
    $("intelligenceUsageRefresh")?.addEventListener("click",refreshUsage);
    $("intelligenceComposer")?.addEventListener("submit",event=>{event.preventDefault();sendMessage($("intelligenceInput").value);});
    $("intelligenceDeliveryAttach")?.addEventListener("click",()=> $("intelligenceDeliveryFile")?.click());
    $("intelligenceDeliveryFile")?.addEventListener("change",event=>{const file=event.target.files?.[0];if(file)analyzeDeliveryFile(file);});
    $("intelligenceInput")?.addEventListener("keydown",event=>{
      if(event.key==="Enter"&&!event.shiftKey){event.preventDefault();sendMessage($("intelligenceInput").value);}
    });
    $("intelligenceNewChat")?.addEventListener("click",newConversation);
    $("intelligenceMic")?.addEventListener("click",toggleVoice);
    document.addEventListener("visibilitychange",()=>{if(document.hidden&&voiceEnabled)stopVoice();});
    window.addEventListener("pagehide",stopVoice);
    document.addEventListener("click",event=>{if(event.target.closest("nav button")&&!event.target.closest(".intelligence-nav-button")&&voiceEnabled)stopVoice();},true);
    document.querySelectorAll("[data-intelligence-prompt]").forEach(button=>button.addEventListener("click",()=>sendMessage(button.dataset.intelligencePrompt)));
    initialize().catch(error=>{
      console.error("Initialisation Alia :",error);
      const root=$("intelligenceMessages");if(root){root.replaceChildren();const p=document.createElement("p");p.className="muted";p.textContent=error.message||"Impossible de charger Alia.";root.appendChild(p);}
    });
  });
})();