import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.120.1";
const SUPABASE_URL=Deno.env.get("SUPABASE_URL")||"";
const SERVICE_KEY=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||"";
const CLIENT_ID=Deno.env.get("ALEXA_CLIENT_ID")||"";
const CLIENT_SECRET=Deno.env.get("ALEXA_CLIENT_SECRET")||"";
const ENC_KEY=Deno.env.get("ALEXA_TOKEN_ENCRYPTION_KEY")||"";
const PUBLIC_KEY="sb_publishable_eOtXEoW3qa0M0wniO_wkHg_cKiJjDPV";
const admin=createClient(SUPABASE_URL,SERVICE_KEY,{auth:{persistSession:false}});
const headers={"content-type":"application/json; charset=utf-8","access-control-allow-origin":"*","access-control-allow-headers":"authorization,content-type,apikey","access-control-allow-methods":"GET,POST,OPTIONS"};
const json=(v:unknown,s=200)=>new Response(JSON.stringify(v),{status:s,headers});
function token(n=32){const b=crypto.getRandomValues(new Uint8Array(n));return btoa(String.fromCharCode(...b)).replace(/[+/=]/g,"");}
async function hash(v:string){const b=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(v));return Array.from(new Uint8Array(b)).map(x=>x.toString(16).padStart(2,"0")).join("");}
function validRedirect(raw:string){try{const u=new URL(raw);return u.protocol==="https:"&&(/(^|\.)(amazon\.com|amazon\.co\.uk|amazon\.co\.jp)$/.test(u.hostname))&&u.pathname.startsWith("/api/skill/link/");}catch{return false;}}
function basic(req:Request){const h=req.headers.get("authorization")||"";if(!h.startsWith("Basic "))return "";try{return atob(h.slice(6));}catch{return "";}}
function b64u(s:string){return s.replace(/-/g,"+").replace(/_/g,"/")+"=".repeat((4-s.length%4)%4);}
function b64url(bytes:Uint8Array){return btoa(String.fromCharCode(...bytes)).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/g,"");}
async function pkceS256(verifier:string){const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(verifier));return b64url(new Uint8Array(digest));}
async function crypt(value:string,mode:"encrypt"|"decrypt",stored=""){
 const raw=Uint8Array.from(atob(b64u(ENC_KEY)),c=>c.charCodeAt(0));
 const key=await crypto.subtle.importKey("raw",raw,"AES-GCM",false,[mode]);
 if(mode==="encrypt"){const iv=crypto.getRandomValues(new Uint8Array(12));const out=await crypto.subtle.encrypt({name:"AES-GCM",iv},key,new TextEncoder().encode(value));return btoa(String.fromCharCode(...iv))+"."+btoa(String.fromCharCode(...new Uint8Array(out)));}
 const [iv,cipher]=stored.split(".");const plain=await crypto.subtle.decrypt({name:"AES-GCM",iv:Uint8Array.from(atob(iv),c=>c.charCodeAt(0))},key,Uint8Array.from(atob(cipher),c=>c.charCodeAt(0)));return new TextDecoder().decode(plain);
}
async function getUser(req:Request){const t=(req.headers.get("authorization")||"").replace(/^Bearer\s+/i,"");if(!t)return null;const {data,error}=await admin.auth.getUser(t);return error?null:data.user;}
function html(redirect:string,state:string){
 const config=JSON.stringify(SUPABASE_URL),pub=JSON.stringify(PUBLIC_KEY),r=JSON.stringify(redirect),st=JSON.stringify(state);
 return ['<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Relier Alexa à ATLAS</title>',
 '<style>body{margin:0;background:#101522;color:#f5f7fb;font:16px system-ui;display:grid;place-items:center;min-height:100vh;padding:20px;box-sizing:border-box}.card{width:min(440px,100%);background:#1b2435;border:1px solid #35415a;border-radius:18px;padding:24px;box-sizing:border-box}h1{font-size:24px}p{color:#b9c3d5;line-height:1.5}label{display:block;margin:16px 0 6px}input,select,button{width:100%;box-sizing:border-box;border-radius:10px;padding:13px;font:inherit}input,select{background:#101522;border:1px solid #4a5872;color:white}button{margin-top:18px;background:#31b78b;border:0;color:#081b17;font-weight:700}#msg{white-space:pre-wrap;color:#ffd28a}</style>',
 '<main class="card"><h1>Relier Alexa à ATLAS</h1><p>Connecte-toi avec ton compte ATLAS. Ton mot de passe n’est pas transmis à Amazon.</p><section id="login"><label>Email ATLAS</label><input id="email" type="email" autocomplete="username"><label>Mot de passe</label><input id="password" type="password" autocomplete="current-password"><button id="loginBtn">Se connecter</button></section><section id="choose" hidden><label>Établissement</label><select id="restaurant"></select><button id="linkBtn">Autoriser Alexa</button></section><p id="msg"></p></main>',
 '<script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2"></script><script>const client=supabase.createClient('+config+','+pub+');const redirectUri='+r+',state='+st+';let accessToken="";const msg=t=>document.getElementById("msg").textContent=t;',
 'document.getElementById("loginBtn").onclick=async()=>{msg("Connexion…");const {data,error}=await client.auth.signInWithPassword({email:document.getElementById("email").value,password:document.getElementById("password").value});if(error){msg(error.message);return;}accessToken=data.session.access_token;const res=await fetch(location.pathname.replace(/\\/authorize$/,"/restaurants"),{method:"POST",headers:{authorization:"Bearer "+accessToken}});const body=await res.json();if(!res.ok){msg(body.error||"Impossible de charger les établissements.");return;}const sel=document.getElementById("restaurant");body.restaurants.forEach(x=>{const o=document.createElement("option");o.value=x.id;o.textContent=x.name;sel.appendChild(o)});document.getElementById("login").hidden=true;document.getElementById("choose").hidden=false;msg("Choisis ton établissement.");};',
 'document.getElementById("linkBtn").onclick=async()=>{msg("Autorisation…");const res=await fetch(location.pathname.replace(/\\/authorize$/,"/complete"),{method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+accessToken},body:JSON.stringify({restaurant_id:document.getElementById("restaurant").value,redirect_uri:redirectUri,state})});const body=await res.json();if(!res.ok){msg(body.error||"Échec de liaison.");return;}location.href=redirectUri+"?code="+encodeURIComponent(body.code)+"&state="+encodeURIComponent(state);};</script></html>'
 ].join("");
}
Deno.serve(async(req:Request)=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers});
 const u=new URL(req.url),path=u.pathname.split("/").pop()||"";
 if(!SUPABASE_URL||!SERVICE_KEY||!CLIENT_ID||!CLIENT_SECRET||!ENC_KEY)return json({error:"Configuration Alexa incomplète."},503);
 try{
  if(req.method==="GET"&&path==="authorize"){
   const cid=u.searchParams.get("client_id")||"",redirect=u.searchParams.get("redirect_uri")||"",state=u.searchParams.get("state")||"",challenge=u.searchParams.get("code_challenge")||"",challengeMethod=u.searchParams.get("code_challenge_method")||"";
   if(cid!==CLIENT_ID||u.searchParams.get("response_type")!=="code"||!state||!validRedirect(redirect))return json({error:"Requête OAuth invalide."},400);
   if(challenge && (challengeMethod!=="S256" || !/^[A-Za-z0-9_-]{43}$/.test(challenge)))return json({error:"Paramètres PKCE invalides."},400);
   const {error:stateError}=await admin.from("alexa_oauth_states").upsert({state_hash:await hash(state),redirect_uri:redirect,code_challenge:challenge||null,code_challenge_method:challenge?challengeMethod:null,expires_at:new Date(Date.now()+600000).toISOString()},{onConflict:"state_hash"});if(stateError)throw stateError;
   const hosted=new URL("https://ledavjr.github.io/atlas/alexa-link/");hosted.searchParams.set("redirect_uri",redirect);hosted.searchParams.set("state",state);return Response.redirect(hosted.toString(),302);
  }
  if(req.method==="POST"&&path==="restaurants"){
   const user=await getUser(req);if(!user)return json({error:"Session ATLAS invalide."},401);
   const {data,error}=await admin.from("restaurant_members").select("restaurant_id,roles,restaurants(name)").eq("user_id",user.id).eq("status","active");if(error)throw error;
   const restaurants=(data||[]).filter((m:any)=>Array.isArray(m.roles)&&m.roles.includes("owner")).map((m:any)=>({id:m.restaurant_id,name:m.restaurants?.name||"Établissement"}));
   if(!restaurants.length)return json({error:"Aucun établissement dont tu es propriétaire."},403);return json({restaurants});
  }
  if(req.method==="POST"&&path==="complete"){
   const user=await getUser(req);if(!user)return json({error:"Session ATLAS invalide."},401);
   const b=await req.json(),rid=String(b.restaurant_id||""),redirect=String(b.redirect_uri||""),state=String(b.state||"");
   if(!rid||!state||!validRedirect(redirect))return json({error:"Paramètres invalides."},400);
   const stateHash=await hash(state);
   const {data:stateRow,error:stateConsumeError}=await admin.from("alexa_oauth_states")
    .delete().eq("state_hash",stateHash).eq("redirect_uri",redirect).gt("expires_at",new Date().toISOString())
    .select("redirect_uri,expires_at,code_challenge,code_challenge_method").maybeSingle();
   if(stateConsumeError)throw stateConsumeError;
   if(!stateRow)return json({error:"Session OAuth expirée, déjà utilisée ou invalide."},400);
   const {data:m,error:me}=await admin.from("restaurant_members").select("roles,status").eq("restaurant_id",rid).eq("user_id",user.id).maybeSingle();if(me)throw me;
   if(!m||m.status!=="active"||!Array.isArray(m.roles)||!m.roles.includes("owner"))return json({error:"Accès propriétaire requis."},403);
   const access=token(),refresh=token(48);const {data:old,error:oe}=await admin.from("alexa_account_links").select("id").eq("user_id",user.id).eq("restaurant_id",rid).maybeSingle();if(oe)throw oe;
   const values={user_id:user.id,restaurant_id:rid,encrypted_access_token:await crypt(access,"encrypt"),encrypted_refresh_token:await crypt(refresh,"encrypt"),refresh_token_hash:await hash(refresh),access_expires_at:new Date(Date.now()+3600000).toISOString(),updated_at:new Date().toISOString()};
   let linkId=old?.id;if(linkId){const {error}=await admin.from("alexa_account_links").update(values).eq("id",linkId);if(error)throw error;}else{const {data,error}=await admin.from("alexa_account_links").insert(values).select("id").single();if(error)throw error;linkId=data.id;}
   const code=token();const {error}=await admin.from("alexa_oauth_codes").insert({code_hash:await hash(code),link_id:linkId,redirect_uri:redirect,code_challenge:stateRow.code_challenge||null,code_challenge_method:stateRow.code_challenge_method||null,expires_at:new Date(Date.now()+300000).toISOString()});if(error)throw error;return json({code});
  }
  if(req.method==="POST"&&path==="token"){
   if(basic(req)!==CLIENT_ID+":"+CLIENT_SECRET)return json({error:"invalid_client"},401);
   const f=await req.formData(),grant=String(f.get("grant_type")||"");
   if(grant==="authorization_code"){
    const code=String(f.get("code")||""),redirect=String(f.get("redirect_uri")||"");if(!code||!validRedirect(redirect))return json({error:"invalid_grant"},400);
    const h=await hash(code);const {data:row,error}=await admin.from("alexa_oauth_codes").select("link_id,redirect_uri,expires_at,code_challenge,code_challenge_method").eq("code_hash",h).maybeSingle();if(error)throw error;
    if(!row||row.redirect_uri!==redirect||Date.parse(row.expires_at)<Date.now())return json({error:"invalid_grant"},400);
    if(row.code_challenge){const verifier=String(f.get("code_verifier")||"");if(!verifier||verifier.length<43||verifier.length>128||row.code_challenge_method!=="S256"||await pkceS256(verifier)!==row.code_challenge)return json({error:"invalid_grant"},400);}
    const {data:consumed,error:consumeError}=await admin.from("alexa_oauth_codes").delete()
     .eq("code_hash",h).eq("redirect_uri",redirect).gt("expires_at",new Date().toISOString())
     .select("link_id").maybeSingle();
    if(consumeError)throw consumeError;
    if(!consumed)return json({error:"invalid_grant"},400);
    const {data:l,error:le}=await admin.from("alexa_account_links").select("encrypted_access_token,encrypted_refresh_token").eq("id",consumed.link_id).single();if(le)throw le;
    const access=await crypt("", "decrypt",l.encrypted_access_token),refresh=await crypt("","decrypt",l.encrypted_refresh_token);const {error:tokenError}=await admin.from("alexa_oauth_tokens").insert({token_hash:await hash(access),link_id:row.link_id,expires_at:new Date(Date.now()+3600000).toISOString()});if(tokenError)throw tokenError;return json({access_token:access,refresh_token:refresh,token_type:"bearer",expires_in:3600});
   }
   if(grant==="refresh_token"){
    const refresh=String(f.get("refresh_token")||"");if(!refresh)return json({error:"invalid_grant"},400);
    const oldHash=await hash(refresh);
    const {data:indexed,error:indexError}=await admin.from("alexa_account_links").select("id").eq("refresh_token_hash",oldHash).maybeSingle();
    if(indexError)throw indexError;
    let match=indexed;
    if(!match){
     // Compatibilité avec les liaisons créées avant l'index de hachage.
     const {data:legacy,error:legacyError}=await admin.from("alexa_account_links").select("id,encrypted_refresh_token").is("refresh_token_hash",null).limit(500);
     if(legacyError)throw legacyError;
     for(const x of legacy||[]){if(await crypt("","decrypt",x.encrypted_refresh_token)===refresh){match=x;break;}}
    }
    if(!match)return json({error:"invalid_grant"},400);const a=token(),r=token(48),nextHash=await hash(r);
    let update=admin.from("alexa_account_links").update({encrypted_access_token:await crypt(a,"encrypt"),encrypted_refresh_token:await crypt(r,"encrypt"),refresh_token_hash:nextHash,access_expires_at:new Date(Date.now()+3600000).toISOString(),updated_at:new Date().toISOString()}).eq("id",match.id);
    update= indexed ? update.eq("refresh_token_hash",oldHash) : update.is("refresh_token_hash",null);
    const {data:rotated,error:up}=await update.select("id").maybeSingle();
    if(up)throw up;if(!rotated)return json({error:"invalid_grant"},400);
    const {error:del}=await admin.from("alexa_oauth_tokens").delete().eq("link_id",match.id);if(del)throw del;const {error:ins}=await admin.from("alexa_oauth_tokens").insert({token_hash:await hash(a),link_id:match.id,expires_at:new Date(Date.now()+3600000).toISOString()});if(ins)throw ins;return json({access_token:a,refresh_token:r,token_type:"bearer",expires_in:3600});
   }
   return json({error:"unsupported_grant_type"},400);
  }
  if(req.method==="GET"&&path==="health")return json({ok:true,service:"alexa-alia-oauth"});
  return json({error:"Not found"},404);
 }catch(e){console.error("alexa-alia",e);return json({error:"Erreur interne de liaison Alexa."},500);}
});