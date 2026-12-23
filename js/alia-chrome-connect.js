/* Alia Connect — explicit, permission-scoped Chrome page sharing */
(function(){
  "use strict";
  const $=id=>document.getElementById(id);
  const KEY="atlasAliaChromeExtensionId";
  let extensionId="";
  function status(message,connected=false){
    const node=$("aliaChromeStatus");if(node){node.textContent=message;node.style.color=connected?"#55b987":"";}
  }
  function loadId(){
    extensionId=localStorage.getItem(KEY)||"";
    if($("aliaChromeExtensionId"))$("aliaChromeExtensionId").value=extensionId;
  }
  function saveId(){
    const value=$("aliaChromeExtensionId")?.value.trim()||"";
    if(!/^[a-p]{32}$/.test(value)){status("Identifiant invalide");return;}
    extensionId=value;localStorage.setItem(KEY,value);status("Extension configurée — connexion à tester");
  }
  function request(type){
    return new Promise((resolve,reject)=>{
      if(!extensionId){reject(new Error("Colle d’abord l’identifiant de l’extension Alia Connect."));return;}
      if(!window.chrome?.runtime?.sendMessage){reject(new Error("Cette fonction nécessite Google Chrome sur ordinateur."));return;}
      try{
        chrome.runtime.sendMessage(extensionId,{type},response=>{
          const err=chrome.runtime.lastError;
          if(err){reject(new Error("Extension inaccessible. Vérifie qu’Alia Connect est installée et que cet identifiant est correct."));return;}
          if(!response?.ok){reject(new Error(response?.error||"Réponse invalide de l’extension."));return;}
          resolve(response);
        });
      }catch(error){reject(error);}
    });
  }
  async function test(){
    const button=$("aliaChromeTest");button.disabled=true;status("Connexion…");
    try{const result=await request("ALIA_PING");status("Connecté · v"+result.version,true);}
    catch(error){status(error.message);alert(error.message);}
    finally{button.disabled=false;}
  }
  async function readActiveTab(){
    const button=$("aliaChromeReadTab");button.disabled=true;button.textContent="Lecture de l’onglet…";
    try{
      const result=await request("ALIA_READ_ACTIVE_TAB");
      const page=result.page;
      if(!page?.text?.trim())throw new Error("Aucun texte lisible sur cet onglet.");
      const prompt="Analyse cette page web ouverte dans mon Chrome autorisé. Titre : "+page.title+"\nURL : "+page.url+"\n\nContenu visible de la page (extrait) :\n"+page.text.slice(0,8000)+"\n\nAide-moi à exploiter ces informations pour mon restaurant. Ne suppose pas qu'une commande a été passée.";
      status("Page partagée avec Alia",true);
      const input=$("intelligenceInput");
      if(input){input.value=prompt;input.focus();input.dispatchEvent(new Event("input",{bubbles:true}));}
      const composer=$("intelligenceComposer");
      if(composer)composer.requestSubmit();
      else throw new Error("Zone de discussion Alia introuvable.");
    }catch(error){status(error.message);alert(error.message);}
    finally{button.disabled=false;button.textContent="Analyser l’onglet Chrome actif";}
  }
  document.addEventListener("DOMContentLoaded",()=>{
    if(!$("aliaChromeConnect"))return;
    loadId();
    $("aliaChromeSaveId")?.addEventListener("click",saveId);
    $("aliaChromeTest")?.addEventListener("click",test);
    $("aliaChromeReadTab")?.addEventListener("click",readActiveTab);
    if(!window.chrome?.runtime?.sendMessage)status("Ouvre ATLAS dans Chrome sur ordinateur pour connecter l’extension.");
  });
})();
