/* Atlas cloud bootstrap. Uses only the Supabase publishable key; RLS protects tenant data. */
(function(){
  "use strict";
  const SUPABASE_URL="https://tlvnwsttxpqevxuhjtlm.supabase.co";
  const SUPABASE_PUBLISHABLE_KEY="sb_publishable_eOtXEoW3qa0M0wniO_wkHg_cKiJjDPV";
  const STORAGE_CONTEXT_KEY="atlasCloudContext";
  let client=null;
  let authMode="signin";
  let selectedRestaurant=null;

  function byId(id){return document.getElementById(id);}
  function showMessage(id,message,type){
    const target=byId(id);
    target.textContent=message;
    target.classList.remove("hidden","error","success");
    if(type)target.classList.add(type);
  }
  function hideMessage(id){byId(id).classList.add("hidden");}
  function setBusy(button,busy,label){
    button.disabled=busy;
    if(busy)button.dataset.previousLabel=button.textContent;
    button.textContent=busy?"Connexion en cours…":(label||button.dataset.previousLabel||button.textContent);
  }
  function setAuthMode(mode){
    authMode=mode;
    byId("signInTab").setAttribute("aria-pressed",String(mode==="signin"));
    byId("signUpTab").setAttribute("aria-pressed",String(mode==="signup"));
    byId("confirmWrap").classList.toggle("hidden",mode!=="signup");
    byId("password").autocomplete=mode==="signup"?"new-password":"current-password";
    byId("authSubmit").textContent=mode==="signup"?"Créer mon compte":"Se connecter";
    hideMessage("authMessage");
  }
  function friendlyError(error){
    const message=String(error?.message||"Une erreur inconnue est survenue.");
    if(/Invalid login credentials/i.test(message))return "Adresse e-mail ou mot de passe incorrect.";
    if(/Email not confirmed/i.test(message))return "Ton adresse e-mail n'est pas encore confirmée. Ouvre le lien reçu par e-mail puis reconnecte-toi.";
    if(/already registered/i.test(message))return "Cette adresse possède déjà un compte. Utilise l'onglet Connexion.";
    if(/redirect.*not allowed|redirect.*allow/i.test(message))return "L'adresse de redirection n'est pas autorisée dans Supabase Auth. Ajoute l'URL de cette page dans Authentication → URL Configuration → Redirect URLs.";
    return message;
  }
  async function handleAuth(event){
    event.preventDefault();
    hideMessage("authMessage");
    const email=byId("email").value.trim().toLowerCase();
    const password=byId("password").value;
    const button=byId("authSubmit");
    if(authMode==="signup"&&password!==byId("passwordConfirm").value){
      showMessage("authMessage","Les deux mots de passe ne correspondent pas.","error");
      return;
    }
    setBusy(button,true);
    try{
      if(authMode==="signup"){
        const {data,error}=await client.auth.signUp({
          email,password,
          options:{emailRedirectTo:window.location.origin+window.location.pathname}
        });
        if(error)throw error;
        if(data.session&&data.user){
          await loadAccount(data.user);
        }else{
          showMessage("authMessage","Compte créé. Confirme ton adresse e-mail avec le lien reçu, puis reviens ici pour te connecter.","success");
          setAuthMode("signin");
        }
      }else{
        const {data,error}=await client.auth.signInWithPassword({email,password});
        if(error)throw error;
        await loadAccount(data.user);
      }
    }catch(error){
      showMessage("authMessage",friendlyError(error),"error");
    }finally{
      setBusy(button,false,authMode==="signup"?"Créer mon compte":"Se connecter");
    }
  }
  async function loadAccount(user){
    byId("authView").classList.add("hidden");
    byId("restaurantView").classList.remove("hidden");
    byId("accountLabel").textContent=user.email||"Compte Atlas";
    hideMessage("restaurantMessage");
    byId("restaurantList").textContent="Chargement des restaurants…";
    byId("createRestaurantWrap").classList.add("hidden");
    try{
      const {data,error}=await client
        .from("restaurant_members")
        .select("id,restaurant_id,roles,restaurants(id,name,slug)")
        .eq("user_id",user.id)
        .eq("status","active");
      if(error)throw error;
      byId("restaurantList").replaceChildren();
      if(!data||!data.length){
        byId("createRestaurantWrap").classList.remove("hidden");
        byId("selectedRestaurantLabel").textContent="Aucun restaurant associé";
        return;
      }
      data.forEach(membership=>{
        const restaurant=membership.restaurants;
        if(!restaurant)return;
        const row=document.createElement("div");
        row.className="restaurant";
        const text=document.createElement("div");
        const title=document.createElement("strong");
        title.textContent=restaurant.name;
        const sub=document.createElement("small");
        sub.textContent=(membership.roles||[]).join(" · ")+" · "+restaurant.slug;
        text.append(title,sub);
        const choose=document.createElement("button");
        choose.type="button";
        choose.textContent="Sélectionner";
        choose.addEventListener("click",()=>selectRestaurant(restaurant,user));
        row.append(text,choose);
        byId("restaurantList").appendChild(row);
      });
      if(data.length===1&&data[0].restaurants)selectRestaurant(data[0].restaurants,user);
    }catch(error){
      byId("restaurantList").textContent="";
      showMessage("restaurantMessage","Impossible de charger tes restaurants : "+friendlyError(error),"error");
    }
  }
  function continueToRequestedPage(){
    const next=new URLSearchParams(location.search).get("next");
    if(!next)return false;
    const base=location.pathname.split("/").filter(Boolean)[0];
    const allowedPrefix="/"+(base||"")+"/";
    if(!next.startsWith(allowedPrefix)||next.startsWith("//"))return false;
    location.replace(next);
    return true;
  }
  function selectRestaurant(restaurant,user){
    selectedRestaurant=restaurant;
    try{
      localStorage.setItem(STORAGE_CONTEXT_KEY,JSON.stringify({
        restaurantId:restaurant.id,
        restaurantName:restaurant.name,
        userId:user.id,
        selectedAt:new Date().toISOString()
      }));
    }catch(error){}
    byId("selectedRestaurantLabel").textContent="Sélectionné : "+restaurant.name;
    showMessage("restaurantMessage","Ton compte est connecté à « "+restaurant.name+" ». Tu peux maintenant ouvrir l'interface demandée.","success");
    continueToRequestedPage();
  }
  async function createRestaurant(){
    const name=byId("restaurantName").value.trim();
    if(name.length<2){showMessage("restaurantMessage","Saisis un nom d'établissement d'au moins deux caractères.","error");return;}
    const button=byId("createRestaurantButton");
    button.disabled=true;
    button.textContent="Création…";
    try{
      const {data,error}=await client.rpc("create_restaurant",{p_name:name,p_timezone:"Europe/Paris"});
      if(error)throw error;
      const {data:userData,error:userError}=await client.auth.getUser();
      if(userError)throw userError;
      const {data:restaurant,error:restaurantError}=await client
        .from("restaurants").select("id,name,slug").eq("id",data).single();
      if(restaurantError)throw restaurantError;
      selectRestaurant(restaurant,userData.user);
      await loadAccount(userData.user);
    }catch(error){
      showMessage("restaurantMessage","Impossible de créer le restaurant : "+friendlyError(error),"error");
    }finally{
      button.disabled=false;
      button.textContent="Créer le restaurant";
    }
  }
  async function init(){
    if(!window.supabase||typeof window.supabase.createClient!=="function"){
      showMessage("authMessage","La bibliothèque Supabase n'a pas pu être chargée. Vérifie la connexion Internet puis actualise.","error");
      return;
    }
    client=window.supabase.createClient(SUPABASE_URL,SUPABASE_PUBLISHABLE_KEY,{
      auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:true}
    });
    byId("authForm").addEventListener("submit",handleAuth);
    byId("signInTab").addEventListener("click",()=>setAuthMode("signin"));
    byId("signUpTab").addEventListener("click",()=>setAuthMode("signup"));
    byId("createRestaurantButton").addEventListener("click",createRestaurant);
    byId("signOutButton").addEventListener("click",async()=>{
      await client.auth.signOut();
      selectedRestaurant=null;
      localStorage.removeItem(STORAGE_CONTEXT_KEY);
      byId("restaurantView").classList.add("hidden");
      byId("authView").classList.remove("hidden");
      setAuthMode("signin");
    });
    const {data,error}=await client.auth.getSession();
    if(!error&&data.session)await loadAccount(data.session.user);
    client.auth.onAuthStateChange((event,session)=>{
      if(event==="SIGNED_OUT"){
        selectedRestaurant=null;
        localStorage.removeItem(STORAGE_CONTEXT_KEY);
        byId("restaurantView").classList.add("hidden");
        byId("authView").classList.remove("hidden");
      }else if(session){
        Promise.resolve().then(()=>loadAccount(session.user));
      }
    });
  }
  document.addEventListener("DOMContentLoaded",init);
})();
