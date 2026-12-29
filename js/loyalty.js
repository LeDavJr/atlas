(function(){
"use strict";
const $=id=>document.getElementById(id);
let client=null, restaurantId="", brandId="", customers=[], settings=null;
const status=(message,error=false)=>{const el=$("atlasLoyaltyStatus");if(el){el.textContent=message;el.style.borderLeft=error?"4px solid #dc2626":"4px solid #16a34a";}};
const escapeHtml=value=>String(value??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
async function sha256(value){const bytes=new TextEncoder().encode(value);const digest=await crypto.subtle.digest("SHA-256",bytes);return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");}
function renderTiers(tiers){
 const root=$("loyaltyTiers");if(!root)return;
 root.innerHTML="";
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
 if(!window.AtlasCloud?.isReady?.())throw new Error("Connecte-toi à ATLAS Admin avant d'ouvrir la fidélité.");
 client=window.AtlasCloud.getClient();const context=window.AtlasCloud.getContext();restaurantId=context?.restaurantId;
 if(!restaurantId)throw new Error("Restaurant actif introuvable.");
 const {data:brandLink,error:brandError}=await client.from("atlas_brand_restaurants").select("brand_id,atlas_brands(id,name)").eq("restaurant_id",restaurantId).single();
 if(brandError)throw brandError;brandId=brandLink.brand_id;
 const {data:cfg,error:cfgError}=await client.from("atlas_loyalty_settings").select("*").eq("restaurant_id",restaurantId).maybeSingle();
 if(cfgError)throw cfgError;
 settings=cfg||{restaurant_id:restaurantId,points_per_euro:1,reward_tiers:[{points:100,reward_cents:500}],birthday_enabled:true,birthday_discount_percent:15,allow_birthday_reward_stack:false,allow_points_reward_stack:false};
 $("loyaltyPointsPerEuro").value=settings.points_per_euro;
 $("loyaltyBirthdayPercent").value=settings.birthday_discount_percent;
 $("loyaltyBirthdayEnabled").checked=settings.birthday_enabled;
 $("loyaltyBirthdayStack").checked=settings.allow_birthday_reward_stack;
 $("loyaltyPointsStack").checked=settings.allow_points_reward_stack;
 renderTiers(settings.reward_tiers);
 await loadCustomers();
 status("Enseigne : "+brandLink.atlas_brands.name+" · Programme fidélité connecté.");
}
async function loadCustomers(){
 const {data,error}=await client.from("atlas_loyalty_customers").select("id,first_name,last_name,phone,birth_date,email,created_at,consent_loyalty").eq("brand_id",brandId).is("deleted_at",null).order("created_at",{ascending:false}).limit(500);
 if(error)throw error;customers=data||[];
 const ids=customers.map(c=>c.id);let totals={};
 if(ids.length){const {data:ledger,error:ledgerError}=await client.from("atlas_loyalty_ledger").select("customer_id,points").in("customer_id",ids);if(ledgerError)throw ledgerError;(ledger||[]).forEach(e=>totals[e.customer_id]=(totals[e.customer_id]||0)+Number(e.points||0));}
 customers.forEach(c=>c.points=totals[c.id]||0);renderCustomers();
}
function renderCustomers(){
 const query=($("loyaltySearch").value||"").trim().toLowerCase();
 const filtered=customers.filter(c=>(c.first_name+" "+c.last_name+" "+c.phone).toLowerCase().includes(query));
 const root=$("loyaltyCustomerList");if(!filtered.length){root.innerHTML='<p class="muted">Aucun client correspondant. Ajoute un client pour commencer.</p>';return;}
 root.innerHTML=filtered.map(c=>'<div class="data-list-item" style="display:flex;justify-content:space-between;align-items:center;gap:12px;padding:12px 0;border-bottom:1px solid var(--border-color,#ddd)"><div><strong>'+escapeHtml((c.first_name+" "+c.last_name).trim()||"Client")+'</strong><div class="muted">'+escapeHtml(c.phone)+(c.birth_date?" · Anniversaire : "+escapeHtml(c.birth_date):"")+'</div></div><div style="text-align:right"><strong>'+c.points+' pts</strong><div class="muted">'+(c.consent_loyalty?"Fidélité active":"Fidélité non activée")+'</div></div></div>').join("");
}
async function saveSettings(){
 const tiers=readTiers();if(!tiers.length)throw new Error("Ajoute au moins un palier de récompense valide.");
 const points=Number($("loyaltyPointsPerEuro").value),birthday=Number($("loyaltyBirthdayPercent").value);
 if(!(points>0&&points<=100)||!(birthday>=0&&birthday<=100))throw new Error("Vérifie les valeurs de conversion et d'anniversaire.");
 const payload={restaurant_id:restaurantId,points_per_euro:points,reward_tiers:tiers,points_expire:false,birthday_enabled:$("loyaltyBirthdayEnabled").checked,birthday_discount_percent:birthday,birthday_validity:"until_next_birthday",allow_birthday_reward_stack:$("loyaltyBirthdayStack").checked,allow_points_reward_stack:$("loyaltyPointsStack").checked,updated_at:new Date().toISOString()};
 const {error}=await client.from("atlas_loyalty_settings").upsert(payload,{onConflict:"restaurant_id"});if(error)throw error;settings=payload;status("Paramètres de fidélité enregistrés.");
}
async function addCustomer(){
 const first=prompt("Prénom du client :");if(first===null)return;
 const last=prompt("Nom du client :");if(last===null)return;
 const phone=prompt("Numéro de téléphone du compte :");if(phone===null)return;
 const normalized=phone.replace(/[^0-9+]/g,"");if(normalized.replace(/\D/g,"").length<8)throw new Error("Numéro de téléphone invalide.");
 const birth=prompt("Date de naissance (AAAA-MM-JJ), facultative :")||"";
 if(birth&&!/^\d{4}-\d{2}-\d{2}$/.test(birth))throw new Error("Date de naissance invalide.");
 const email=prompt("Adresse e-mail, facultative :")||"";
 const consent=confirm("Le client confirme-t-il son inscription au programme de fidélité et l'utilisation de ses données pour gérer ses avantages ?");
 const token=Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,"0")).join("");
 const payload={brand_id:brandId,first_name:first.trim(),last_name:last.trim(),phone:phone.trim(),phone_normalized:normalized,email:email||null,birth_date:birth||null,qr_token_hash:await sha256(token),consent_loyalty:consent,activated_at:consent?new Date().toISOString():null};
 const {data,error}=await client.from("atlas_loyalty_customers").insert(payload).select("id").single();if(error)throw error;
 await loadCustomers();
 if(window.QRCode){
  const modal=document.createElement("div");modal.className="edit-overlay";modal.style.display="flex";modal.innerHTML='<section class="panel-card" style="max-width:420px;width:calc(100% - 32px);text-align:center"><h2>Compte client créé</h2><p>Voici son QR code personnel. Le client devra l'enregistrer ou l'ajouter à son espace web lorsqu'il sera activé.</p><div id="loyaltyNewQr" style="display:flex;justify-content:center;padding:20px"></div><p class="muted">Ce QR code est affiché une seule fois. Ne le partage qu'avec le client concerné.</p><button type="button" class="primary" id="loyaltyQrClose">Fermer</button></section>';
  document.body.appendChild(modal);new QRCode(modal.querySelector("#loyaltyNewQr"),{text:"ATLAS-LOYALTY:"+token,width:220,height:220});modal.querySelector("#loyaltyQrClose").onclick=()=>modal.remove();
 }else alert("Compte créé. Le module QR n'est pas chargé sur cette page.");
 status("Compte client créé.");
}
function bind(){
 $("loyaltyAddTier")?.addEventListener("click",()=>{settings.reward_tiers=[...(settings.reward_tiers||[]),{points:100,reward_cents:500}];renderTiers(settings.reward_tiers);});
 $("loyaltySaveSettings")?.addEventListener("click",()=>saveSettings().catch(e=>status(e.message,true)));
 $("loyaltyAddCustomer")?.addEventListener("click",()=>addCustomer().catch(e=>status(e.message,true)));
 $("loyaltySearch")?.addEventListener("input",renderCustomers);
}
document.addEventListener("DOMContentLoaded",()=>{bind();const nav=[...document.querySelectorAll("nav button")].find(b=>b.getAttribute("onclick")?.includes("loyaltySection"));if(nav){const original=window.showSection; if(typeof original==="function"){const observer=new MutationObserver(()=>{const section=$("loyaltySection");if(section&&!section.hidden&&section.dataset.loaded!=="1"){section.dataset.loaded="1";load().catch(e=>status(e.message,true));}});observer.observe($("loyaltySection"),{attributes:true,attributeFilter:["hidden","class"]});}}});
window.AtlasLoyaltyAdmin={reload:()=>load()};
})();