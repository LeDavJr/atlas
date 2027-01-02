(function(){
"use strict";
const $=id=>document.getElementById(id);
let client=null,restaurantId="",brandId="",customers=[],settings=null,customerPageUrl="";
const status=(message,error=false)=>{const el=$("atlasLoyaltyStatus");if(el){el.textContent=message;el.style.borderLeft=error?"4px solid #dc2626":"4px solid #16a34a";}};
const escapeHtml=value=>String(value??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
async function sha256(value){const bytes=new TextEncoder().encode(value);const digest=await crypto.subtle.digest("SHA-256",bytes);return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");}
function normalizePhone(value){
 let digits=String(value||"").replace(/\D/g,"");
 if(digits.startsWith("0033"))digits="0"+digits.slice(4);
 else if(digits.startsWith("33")&&digits.length===11)digits="0"+digits.slice(2);
 return digits;
}
function friendlyError(error){
 const code=error?.code||"";
 if(code==="23505")return "Ce numéro possède déjà un compte fidélité dans cette enseigne. Recherche le client dans la liste.";
 if(code==="42501"||code==="PGRST301")return "Accès refusé par Supabase. Vérifie que ton compte possède les droits nécessaires sur ce restaurant.";
 if(code==="23503")return "Le restaurant ou l'enseigne n'est plus correctement associé. Recharge le module fidélité.";
 if(code==="23514")return "Certaines informations ne respectent pas les règles de la base. Vérifie le numéro et la date de naissance.";
 return error?.message||"Une erreur inattendue est survenue.";
}
function renderTiers(tiers){
 const root=$("loyaltyTiers");if(!root)return;root.innerHTML="";
 (tiers||[]).forEach((tier,index)=>{
  const row=document.createElement("div");row.className="stock-inline-form";
  row.innerHTML='<label>Points nécessaires<input type="number" min="1" step="1" data-tier-points="'+index+'" value="'+Number(tier.points||100)+'"></label><label>Récompense (€)<input type="number" min="0.01" step="0.01" data-tier-euros="'+index+'" value="'+(Number(tier.reward_cents||500)/100).toFixed(2)+'"></label><button type="button" class="danger-button" data-tier-remove="'+index+'">Supprimer</button>';
  row.querySelector("[data-tier-remove]").addEventListener("click",()=>{settings.reward_tiers.splice(index,1);renderTiers(settings.reward_tiers);});
  root.appendChild(row);
 });
}
function readTiers(){
 const root=$("loyaltyTiers"),rows=[...root.querySelectorAll("[data-tier-points]")];
 return rows.map(el=>{const i=Number(el.dataset.tierPoints);return {points:Math.floor(Number(el.value)),reward_cents:Math.round(Number(root.querySelector('[data-tier-euros="'+i+'"]').value)*100)};})
 .filter(t=>t.points>0&&t.reward_cents>0).sort((a,b)=>a.points-b.points);
}
async function load(){
 if(!window.AtlasCloud)throw new Error("Le module de connexion cloud ATLAS n'a pas été chargé.");
 if(!window.AtlasCloud.isReady?.()){
  const connection=await window.AtlasCloud.initialize();
  if(!connection?.ready||!window.AtlasCloud.isReady?.())throw new Error("La connexion cloud ATLAS n'a pas pu être initialisée. Vérifie ta session administrateur puis réessaie.");
 }
 client=window.AtlasCloud.getClient();const context=window.AtlasCloud.getContext();restaurantId=context?.restaurantId;
 if(!restaurantId)throw new Error("Restaurant actif introuvable.");
 const {data:restaurant,error:restaurantError}=await client.from("restaurants").select("id,name,slug").eq("id",restaurantId).single();
 if(restaurantError)throw restaurantError;
 if(!restaurant?.slug)throw new Error("Identifiant public du restaurant introuvable.");
 customerPageUrl=new URL("client.html",location.href).href+"?restaurant="+encodeURIComponent(restaurant.slug);
 const linkEl=$("loyaltyCustomerLink");if(linkEl)linkEl.textContent=customerPageUrl;
 const copyButton=$("loyaltyCopyCustomerLink");if(copyButton)copyButton.disabled=false;
 const {data:brandLink,error:brandError}=await client.from("atlas_brand_restaurants").select("brand_id,atlas_brands(id,name)").eq("restaurant_id",restaurantId).single();
 if(brandError)throw brandError;if(!brandLink?.brand_id)throw new Error("Aucune enseigne n'est associée à ce restaurant.");
 brandId=brandLink.brand_id;
 const {data:cfg,error:cfgError}=await client.from("atlas_loyalty_settings").select("*").eq("restaurant_id",restaurantId).maybeSingle();
 if(cfgError)throw cfgError;
 settings=cfg||{restaurant_id:restaurantId,points_per_euro:1,reward_tiers:[{points:100,reward_cents:500}],birthday_enabled:true,birthday_discount_percent:15,allow_birthday_reward_stack:false,allow_points_reward_stack:false};
 $("loyaltyPointsPerEuro").value=settings.points_per_euro;
 $("loyaltyBirthdayPercent").value=settings.birthday_discount_percent;
 $("loyaltyBirthdayEnabled").checked=settings.birthday_enabled;
 $("loyaltyBirthdayStack").checked=settings.allow_birthday_reward_stack;
 $("loyaltyPointsStack").checked=settings.allow_points_reward_stack;
 renderTiers(settings.reward_tiers);await loadCustomers();
 status("Enseigne : "+(brandLink.atlas_brands?.name||"connectée")+" · Programme fidélité connecté.");
}
async function loadCustomers(){
 const {data,error}=await client.from("atlas_loyalty_customers").select("id,first_name,last_name,phone,phone_normalized,birth_date,email,created_at,consent_loyalty").eq("brand_id",brandId).is("deleted_at",null).order("created_at",{ascending:false}).limit(500);
 if(error)throw error;customers=data||[];
 const ids=customers.map(c=>c.id);let totals={};
 if(ids.length){const pageSize=1000;for(let from=0;;from+=pageSize){const {data:ledger,error:ledgerError}=await client.from("atlas_loyalty_ledger").select("id,customer_id,points").in("customer_id",ids).order("id",{ascending:true}).range(from,from+pageSize-1);if(ledgerError)throw ledgerError;for(const entry of ledger||[])totals[entry.customer_id]=(totals[entry.customer_id]||0)+Number(entry.points||0);if(!ledger||ledger.length<pageSize)break;}}
 customers.forEach(c=>c.points=totals[c.id]||0);renderCustomers();
}
function renderCustomers(){
 const query=($("loyaltySearch")?.value||"").trim().toLowerCase();
 const filtered=customers.filter(c=>(c.first_name+" "+c.last_name+" "+c.phone).toLowerCase().includes(query));
 const root=$("loyaltyCustomerList");if(!root)return;
 if(!filtered.length){root.innerHTML='<p class="muted">Aucun client correspondant. Ajoute un client pour commencer.</p>';return;}
 root.innerHTML=filtered.map(c=>'<div class="data-list-item" style="display:flex;justify-content:space-between;align-items:center;gap:12px;padding:12px 0;border-bottom:1px solid var(--border-color,#ddd)"><div><strong>'+escapeHtml((c.first_name+" "+c.last_name).trim()||"Client")+'</strong><div class="muted">'+escapeHtml(c.phone)+(c.birth_date?" · Anniversaire : "+escapeHtml(c.birth_date):"")+'</div></div><div style="text-align:right"><strong>'+c.points+' pts</strong><div class="muted">'+(c.consent_loyalty?"Fidélité active":"Fidélité non activée")+'</div></div></div>').join("");
}
async function saveSettings(){
 const tiers=readTiers();if(!tiers.length)throw new Error("Ajoute au moins un palier de récompense valide.");
 const points=Number($("loyaltyPointsPerEuro").value),birthday=Number($("loyaltyBirthdayPercent").value);
 if(!(points>0&&points<=100)||!(birthday>=0&&birthday<=100))throw new Error("Vérifie les valeurs de conversion et d'anniversaire.");
 const payload={restaurant_id:restaurantId,points_per_euro:points,reward_tiers:tiers,points_expire:false,birthday_enabled:$("loyaltyBirthdayEnabled").checked,birthday_discount_percent:birthday,birthday_validity:"until_next_birthday",allow_birthday_reward_stack:$("loyaltyBirthdayStack").checked,allow_points_reward_stack:$("loyaltyPointsStack").checked,updated_at:new Date().toISOString()};
 const {error}=await client.from("atlas_loyalty_settings").upsert(payload,{onConflict:"restaurant_id"});if(error)throw error;settings=payload;status("Paramètres de fidélité enregistrés.");
}
function openCustomerModal(){
 if(!client||!brandId)throw new Error("Le programme fidélité n'est pas encore connecté.");
 const modal=document.createElement("div");modal.className="edit-overlay";modal.style.display="flex";modal.style.zIndex="10050";
 modal.innerHTML='<section class="panel-card" style="max-width:520px;width:calc(100% - 28px);max-height:90vh;overflow:auto"><div style="display:flex;justify-content:space-between;align-items:center;gap:12px"><h2 style="margin:0">Ajouter un client</h2><button type="button" class="secondary" data-close aria-label="Fermer">✕</button></div><p class="muted">Le compte sera partagé dans les restaurants de la même enseigne.</p><form id="loyaltyCustomerForm" style="display:grid;gap:12px"><label>Prénom *<input name="first_name" autocomplete="given-name" required maxlength="80"></label><label>Nom *<input name="last_name" autocomplete="family-name" required maxlength="80"></label><label>Téléphone *<input name="phone" type="tel" autocomplete="tel" inputmode="tel" placeholder="06 12 34 56 78" required></label><label>Date de naissance<input name="birth_date" type="date"></label><label>E-mail<input name="email" type="email" autocomplete="email"></label><label style="display:flex;align-items:flex-start;gap:9px"><input name="consent_loyalty" type="checkbox" style="width:auto;margin-top:3px">Le client accepte son inscription au programme fidélité et le traitement des données nécessaires à sa gestion.</label><label style="display:flex;align-items:flex-start;gap:9px"><input name="consent_marketing" type="checkbox" style="width:auto;margin-top:3px">Le client accepte séparément de recevoir des communications marketing.</label><p class="muted" data-form-error style="display:none;color:#dc2626"></p><div style="display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap"><button type="button" class="secondary" data-close>Annuler</button><button type="submit" class="primary">Enregistrer le client</button></div></form></section>';
 document.body.appendChild(modal);
 const close=()=>modal.remove();modal.querySelectorAll("[data-close]").forEach(b=>b.addEventListener("click",close));
 modal.addEventListener("click",e=>{if(e.target===modal)close();});
 modal.querySelector("input[name=first_name]").focus();
 modal.querySelector("#loyaltyCustomerForm").addEventListener("submit",async e=>{
  e.preventDefault();const form=e.currentTarget,button=form.querySelector('button[type="submit"]'),err=form.querySelector("[data-form-error]");err.style.display="none";
  const values=Object.fromEntries(new FormData(form).entries());
  const first=String(values.first_name||"").trim(),last=String(values.last_name||"").trim(),phone=String(values.phone||"").trim(),normalized=normalizePhone(phone),birth=String(values.birth_date||""),email=String(values.email||"").trim();
  if(!first||!last) {err.textContent="Le prénom et le nom sont obligatoires.";err.style.display="block";return;}
  if(normalized.length<8||normalized.length>16){err.textContent="Numéro de téléphone invalide. Saisis un numéro de 8 à 16 chiffres.";err.style.display="block";return;}
  if(birth&&!/^\d{4}-\d{2}-\d{2}$/.test(birth)){err.textContent="Date de naissance invalide.";err.style.display="block";return;}
  if(birth&&new Date(birth+"T00:00:00")>new Date()){err.textContent="La date de naissance ne peut pas être dans le futur.";err.style.display="block";return;}
  button.disabled=true;button.textContent="Enregistrement…";
  try{
   const {data:existing,error:lookupError}=await client.from("atlas_loyalty_customers").select("id,first_name,last_name,phone").eq("brand_id",brandId).eq("phone_normalized",normalized).is("deleted_at",null).maybeSingle();
   if(lookupError)throw lookupError;
   if(existing){throw Object.assign(new Error("Un compte existe déjà pour ce numéro : "+(existing.first_name+" "+existing.last_name).trim()+". Retrouve-le dans la liste."),{code:"ATLAS_DUPLICATE"});}
   const token=Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,"0")).join("");
   const consent=values.consent_loyalty==="on",marketing=values.consent_marketing==="on";
   const payload={brand_id:brandId,first_name:first,last_name:last,phone,phone_normalized:normalized,email:email||null,birth_date:birth||null,qr_token_hash:await sha256(token),consent_loyalty:consent,consent_marketing:marketing,activated_at:consent?new Date().toISOString():null};
   const {data,error}=await client.from("atlas_loyalty_customers").insert(payload).select("id").single();
   if(error)throw error;
   close();
   try{await loadCustomers();status("Client enregistré avec succès.");}
   catch(refreshError){status("Client enregistré, mais la liste n'a pas pu être actualisée : "+friendlyError(refreshError),true);}
   showCustomerQr(token,first+" "+last);
  }catch(error){
   err.textContent=error.code==="ATLAS_DUPLICATE"?error.message:friendlyError(error);err.style.display="block";button.disabled=false;button.textContent="Réessayer l'enregistrement";
  }
 });
}
function showCustomerQr(token,name){
 const modal=document.createElement("div");modal.className="edit-overlay";modal.style.display="flex";modal.style.zIndex="10060";
 modal.innerHTML='<section class="panel-card" style="max-width:420px;width:calc(100% - 28px);text-align:center"><h2>Compte créé</h2><p>'+escapeHtml(name)+'</p><div id="loyaltyNewQr" style="display:flex;justify-content:center;padding:20px"></div><p class="muted">Ce QR code est personnel. Il ne sera plus affiché après fermeture.</p><button type="button" class="primary" id="loyaltyQrClose">Fermer</button></section>';
 document.body.appendChild(modal);
 if(window.QRCode){new QRCode(modal.querySelector("#loyaltyNewQr"),{text:"ATLAS-LOYALTY:"+token,width:220,height:220});}
 else{modal.querySelector("#loyaltyNewQr").textContent="Module QR indisponible sur cette page.";}
 modal.querySelector("#loyaltyQrClose").onclick=()=>modal.remove();
}
function bind(){
 $("loyaltyAddTier")?.addEventListener("click",()=>{settings.reward_tiers=[...(settings.reward_tiers||[]),{points:100,reward_cents:500}];renderTiers(settings.reward_tiers);});
 $("loyaltySaveSettings")?.addEventListener("click",()=>saveSettings().catch(e=>status(friendlyError(e),true)));
 $("loyaltyAddCustomer")?.addEventListener("click",async()=>{const button=$("loyaltyAddCustomer");if(button){button.disabled=true;button.textContent="Connexion…";}try{if(!client||!brandId){await load();}if(!client||!brandId)throw new Error("Impossible d'initialiser la connexion fidélité. Recharge la page puis réessaie.");openCustomerModal();}catch(e){status(friendlyError(e),true);}finally{if(button){button.disabled=false;button.textContent="+ Ajouter un client";}}});
 $("loyaltySearch")?.addEventListener("input",renderCustomers);
 $("loyaltyCopyCustomerLink")?.addEventListener("click",async()=>{if(!customerPageUrl)return;try{await navigator.clipboard.writeText(customerPageUrl);status("Lien client copié. Partage-le sur Instagram ou affiche-le en QR code.");}catch(e){const input=document.createElement("textarea");input.value=customerPageUrl;document.body.appendChild(input);input.select();document.execCommand("copy");input.remove();status("Lien client copié.");}});
}
document.addEventListener("DOMContentLoaded",()=>{
 bind();
 const section=$("loyaltySection");
 if(section){
  const observer=new MutationObserver(()=>{
   if(!section.hidden&&!section.classList.contains("hidden")&&section.dataset.loaded!=="1"){
    section.dataset.loaded="1";load().catch(e=>status(friendlyError(e),true));
   }
  });
  observer.observe(section,{attributes:true,attributeFilter:["hidden","class"]});
  if(!section.hidden&&!section.classList.contains("hidden")){section.dataset.loaded="1";load().catch(e=>status(friendlyError(e),true));}
 }
});
window.AtlasLoyaltyAdmin={reload:()=>load()};
})();