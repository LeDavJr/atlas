import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS","Content-Type":"application/json"};
const reply=(body:Record<string,unknown>,status=200)=>new Response(JSON.stringify(body),{status,headers:cors});
const uuid=(v:unknown)=>typeof v==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
const clean=(v:unknown,n:number)=>String(v??"").trim().slice(0,n);
async function rateLimitKey(scope:string,ip:string,secret:string){
 const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
 const sig=await crypto.subtle.sign("HMAC",key,new TextEncoder().encode(scope+":"+ip));
 return Array.from(new Uint8Array(sig)).map(x=>x.toString(16).padStart(2,"0")).join("");
}
async function allowPublicRequest(db:ReturnType<typeof createClient>,scope:string,ip:string,secret:string,maxAttempts:number){
 const attemptKey=await rateLimitKey(scope,ip,secret);
 const {data,error}=await db.rpc("atlas_update_employee_pad_pin_rate_limit",{
  p_attempt_key:attemptKey,p_action:"failure",p_max_attempts:maxAttempts,p_window_seconds:900
 });
 if(error)throw error;
 return data?.allowed===true;
}
Deno.serve(async(req:Request)=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers:cors});
 if(req.method!=="POST")return reply({ok:false,error:"Méthode non autorisée."},405);
 try{
  const body=await req.json(),restaurantId=body?.restaurantId;
  if(!uuid(restaurantId))return reply({ok:false,error:"Lien de réservation invalide."},400);
  const url=Deno.env.get("SUPABASE_URL")!,key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  if(!url||!key)throw new Error("Configuration serveur indisponible.");
  const db=createClient(url,key,{auth:{persistSession:false}});
  const ip=String(req.headers.get("cf-connecting-ip")||req.headers.get("x-forwarded-for")||"unknown").split(",")[0].trim().slice(0,100);
  const action=body.action==="submit"?"submit":"info";
  const allowed=await allowPublicRequest(db,"public-reservation:"+action+":"+restaurantId,ip,key,action==="submit"?5:60);
  if(!allowed)return reply({ok:false,error:"Trop de demandes. Réessayez dans 15 minutes."},429);
  const {data:restaurant,error:re}=await db.from("restaurants").select("id,name,phone").eq("id",restaurantId).maybeSingle();
  if(re||!restaurant)return reply({ok:false,error:"Restaurant introuvable."},404);
  if(body.action==="info"){
   const {data:state,error}=await db.from("restaurant_app_state").select("payload").eq("restaurant_id",restaurantId).maybeSingle();
   if(error)throw error;
   const p=state?.payload||{};
   return reply({ok:true,restaurant:{name:restaurant.name,phone:restaurant.phone||p.restaurantPhone||"",weekly:p.weekly||{},exceptions:p.exceptions||{}}});
  }
  if(body.action!=="submit")return reply({ok:false,error:"Action inconnue."},400);
  const name=clean(body.name,100),phone=clean(body.phone,30),email=clean(body.email,160),notes=clean(body.notes,1000);
  const guests=Number(body.guests),date=clean(body.date,10),time=clean(body.time,5),bookingAt=new Date(clean(body.bookingAt,40));
  if(!name||!phone||!Number.isInteger(guests)||guests<1||guests>20||!/^\d{4}-\d{2}-\d{2}$/.test(date)||!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)||!Number.isFinite(bookingAt.getTime())){
   return reply({ok:false,error:"Vérifiez les champs obligatoires du formulaire."},400);
  }
  if(email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return reply({ok:false,error:"Adresse e-mail invalide."},400);
  if(bookingAt.getTime()<=Date.now())return reply({ok:false,error:"La date et l'heure doivent être dans le futur."},400);
  let saved=false;
  for(let attempt=0;attempt<5&&!saved;attempt++){
   const {data:current,error:readError}=await db.from("restaurant_app_state").select("payload,revision").eq("restaurant_id",restaurantId).maybeSingle();
   if(readError)throw readError;if(!current)throw new Error("État du restaurant introuvable.");
   const payload=current.payload&&typeof current.payload==="object"?current.payload:{};
   const requests=Array.isArray(payload.requests)?payload.requests:[];
   const request={id:crypto.randomUUID().replaceAll("-",""),name,phone,email,guests,date:bookingAt.toISOString(),notes,status:"pending",source:"website",createdAt:new Date().toISOString(),history:[]};
   const {data:result,error:saveError}=await db.rpc("save_restaurant_app_state",{p_restaurant_id:restaurantId,p_payload:{...payload,requests:[request,...requests]},p_expected_revision:Number(current.revision)||0,p_source_client_id:crypto.randomUUID()});
   if(saveError)throw saveError;saved=result?.saved===true;
  }
  if(!saved)return reply({ok:false,error:"Le restaurant est occupé. Réessayez dans quelques instants."},409);
  return reply({ok:true});
 }catch(error){console.error("public-reservation:",error);return reply({ok:false,error:"Impossible d'envoyer la demande pour le moment. Réessayez plus tard."},500);}
});