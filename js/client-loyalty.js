(function(){
"use strict";
const URL="https://tlvnwsttxpqevxuhjtlm.supabase.co";
const KEY="sb_publishable_eOtXEoW3qa0M0wniO_wkHg_cKiJjDPV";
const params=new URLSearchParams(location.search),slug=(params.get("restaurant")||"").toLowerCase();
const $=id=>document.getElementById(id);
const client=window.supabase?.createClient(URL,KEY,{auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:false}});
let restaurant=null;
function message(text,error=false){const el=$("authMessage");el.textContent=text;el.classList.remove("hidden","error","success");el.classList.add(error?"error":"success");}
function clearMessage(){$("authMessage").classList.add("hidden");}
async function call(action,payload={},withAuth=false){
 const options={body:{action,restaurant:slug,...payload}};
 if(withAuth){const {data}=await client.auth.getSession();if(!data.session)throw new Error("Session expirée. Reconnecte-toi.");}
 const {data,error}=await client.functions.invoke("atlas-loyalty-portal",options);
 if(error){let detail="";try{detail=(await error.context.clone().json()).error||"";}catch(e){}throw new Error(detail||error.message||"Service momentanément indisponible.");}
 if(!data?.ok)throw new Error(data?.error||"Une erreur est survenue.");
 return data;
}
function toggle(mode){
 const register=mode==="register";
 $("registerForm").classList.toggle("hidden",!register);$("loginForm").classList.toggle("hidden",register);
 $("showRegister").classList.toggle("active",register);$("showLogin").classList.toggle("active",!register);clearMessage();
}
function setBusy(form,busy,label){const b=form.querySelector('button[type="submit"]');b.disabled=busy;b.textContent=busy?"Patiente…":label;}
async function acceptSession(session){
 const {error}=await client.auth.setSession({access_token:session.access_token,refresh_token:session.refresh_token});
 if(error)throw error;
 await loadProfile();
}
async function loadProfile(){
 const data=await call("profile",{},true),c=data.customer;
 $("authView").classList.add("hidden");$("accountView").classList.remove("hidden");
 $("helloName").textContent="Bonjour "+c.first_name;
 $("points").textContent=String(data.points||0);
 $("pointsRule").textContent=(Number(data.settings.points_per_euro||1)).toLocaleString("fr-FR")+" point(s) par euro dépensé.";
 $("qrCode").innerHTML="";
 if(window.QRCode)new QRCode($("qrCode"),{text:data.qr,width:220,height:220,colorDark:"#111827",colorLight:"#ffffff",correctLevel:QRCode.CorrectLevel.M});
 else $("qrCode").textContent="QR code indisponible.";
 const tiers=Array.isArray(data.settings.reward_tiers)?data.settings.reward_tiers:[];
 $("tiers").innerHTML=tiers.length?tiers.map(t=>'<div class="entry"><strong>'+Number(t.points)+' points</strong><small> · Récompense de '+(Number(t.reward_cents||0)/100).toLocaleString("fr-FR",{style:"currency",currency:"EUR"})+'</small></div>').join(""):'<p class="muted">Les récompenses seront bientôt disponibles.</p>';
 const rewards=data.rewards||[];
 $("rewards").innerHTML=rewards.length?rewards.map(r=>'<div class="entry"><strong>'+(Number(r.reward_cents||0)/100).toLocaleString("fr-FR",{style:"currency",currency:"EUR"})+'</strong><small> · '+(r.status==="available"?"Disponible":r.status==="redeemed"?"Utilisée":r.status)+'</small></div>').join(""):'<p class="muted">Aucune récompense pour le moment.</p>';
 const ledger=data.ledger||[];
 $("history").innerHTML=ledger.length?ledger.map(e=>'<div class="entry"><strong>'+(e.points>0?"+":"")+Number(e.points)+' pts</strong><div>'+escapeHtml(e.description||e.entry_type||"Opération")+'</div><small>'+new Date(e.created_at).toLocaleDateString("fr-FR")+'</small></div>').join(""):'<p class="muted">Tes opérations fidélité apparaîtront ici.</p>';
}
function escapeHtml(v){return String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
$("showRegister").addEventListener("click",()=>toggle("register"));
$("showLogin").addEventListener("click",()=>toggle("login"));
$("registerForm").addEventListener("submit",async e=>{
 e.preventDefault();clearMessage();const f=e.currentTarget,values=Object.fromEntries(new FormData(f).entries());
 if(values.password!==values.password_confirm){message("Les deux mots de passe ne correspondent pas.",true);return;}
 if(values.password.length<8){message("Le mot de passe doit contenir au moins 8 caractères.",true);return;}
 setBusy(f,true,"Créer mon compte");
 try{
  const result=await call("register",{first_name:values.first_name,last_name:values.last_name,birth_date:values.birth_date,phone:values.phone,email:values.email,password:values.password,consent_loyalty:values.consent_loyalty==="on",marketing:values.marketing==="on"});
  await acceptSession(result.session);
 }catch(err){message(err.message,true);setBusy(f,false,"Créer mon compte");}
});
$("loginForm").addEventListener("submit",async e=>{
 e.preventDefault();clearMessage();const f=e.currentTarget,values=Object.fromEntries(new FormData(f).entries());setBusy(f,true,"Me connecter");
 try{const result=await call("login",{identifier:values.identifier,password:values.password});await acceptSession(result.session);}
 catch(err){message(err.message,true);setBusy(f,false,"Me connecter");}
});
$("logout").addEventListener("click",async()=>{await client.auth.signOut();$("accountView").classList.add("hidden");$("authView").classList.remove("hidden");toggle("login");});
async function init(){
 if(!slug){message("Le lien de ce restaurant est incomplet.",true);$("showRegister").disabled=true;$("showLogin").disabled=true;return;}
 try{
  const info=await call("info");restaurant=info.restaurant;
  $("restaurantName").textContent=restaurant.name;$("restaurantEyebrow").textContent=info.brandName||"PROGRAMME FIDÉLITÉ";
  const {data}=await client.auth.getSession();
  if(data.session){try{await loadProfile();}catch(e){await client.auth.signOut();message("Reconnecte-toi pour accéder à ton compte.",true);}}
 }catch(e){message(e.message,true);}
}
client?.auth.onAuthStateChange((event,session)=>{if(event==="SIGNED_OUT"){$("accountView").classList.add("hidden");$("authView").classList.remove("hidden");}});
init();
})();