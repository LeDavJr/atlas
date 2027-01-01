import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS","Content-Type":"application/json"};
const reply=(body:Record<string,unknown>,status=200)=>new Response(JSON.stringify(body),{status,headers:cors});
const uuid=(v:unknown)=>typeof v==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
const clean=(v:unknown,n:number)=>String(v??"").trim().slice(0,n);
function matchesParisDateTime(instant:Date,date:string,time:string):boolean{
 const parts=new Intl.DateTimeFormat("en-CA",{timeZone:"Europe/Paris",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(instant);
 const get=(type:string)=>parts.find(x=>x.type===type)?.value||"";
 return get("year")+"-"+get("month")+"-"+get("day")===date&&get("hour")+":"+get("minute")===time;
}
function isConfiguredServiceSlot(payload:any,date:string,time:string):boolean{
 const day=(new Date(date+"T12:00:00Z").getUTCDay()+6)%7;
 const exception=payload?.exceptions?.[date];
 const value=exception?.services||payload?.weekly?.[day]||{};
 const minute=Number(time.slice(0,2))*60+Number(time.slice(3,5));
 return [value.lunch,value.dinner].some((service:any)=>{
  if(!service?.enabled||typeof service.start!=="string"||typeof service.end!=="string")return false;
  const [sh,sm]=service.start.split(":").map(Number),[eh,em]=service.end.split(":").map(Number);
  const start=sh*60+sm,end=eh*60+em;
  return Number.isInteger(start)&&Number.isInteger(end)&&minute>=start&&minute<end&&(minute-start)%15===0;
 });
}
const submitAttempts=new Map<string,{count:number;resetAt:number}>();
function allowSubmit(ip:string):boolean{
 const now=Date.now();
 for(const [key,value] of submitAttempts)if(value.resetAt<=now)submitAttempts.delete(key);
 const current=submitAttempts.get(ip);
 if(current&&current.resetAt>now&&current.count>=8)return false;
 if(!current||current.resetAt<=now)submitAttempts.set(ip,{count:1,resetAt:now+900000});
 else current.count++;
 return true;
}
Deno.serve(async(req:Request)=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers:cors});
 if(req.method!=="POST")return reply({ok:false,error:"Méthode non autorisée."},405);
 try{
  const length=Number(req.headers.get("content-length")||"0");
  if(length>20000)return reply({ok:false,error:"Requête trop volumineuse."},413);
  const raw=await req.text();
  if(new TextEncoder().encode(raw).byteLength>20000)return reply({ok:false,error:"Requête trop volumineuse."},413);
  let body: any;
  try{body=JSON.parse(raw);}catch{return reply({ok:false,error:"Requête invalide."},400);}
  const restaurantId=body?.restaurantId;
  if(!uuid(restaurantId))return reply({ok:false,error:"Lien de réservation invalide."},400);
  const url=Deno.env.get("SUPABASE_URL")!,key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  if(!url||!key)throw new Error("Configuration serveur indisponible.");
  const db=createClient(url,key,{auth:{persistSession:false}});
  const {data:restaurant,error:re}=await db.from("restaurants").select("id,name,phone").eq("id",restaurantId).maybeSingle();
  if(re||!restaurant)return reply({ok:false,error:"Restaurant introuvable."},404);
  if(body.action==="info"){
   const {data:state,error}=await db.from("restaurant_app_state").select("payload").eq("restaurant_id",restaurantId).maybeSingle();
   if(error)throw error;
   const p=state?.payload||{};
   return reply({ok:true,restaurant:{name:restaurant.name,phone:restaurant.phone||p.restaurantPhone||"",weekly:p.weekly||{},exceptions:p.exceptions||{}}});
  }
  if(body.action!=="submit")return reply({ok:false,error:"Action inconnue."},400);
  const ip=clean(req.headers.get("cf-connecting-ip")||req.headers.get("x-forwarded-for")?.split(",")[0]||"unknown",100);
  if(!allowSubmit(ip))return reply({ok:false,error:"Trop de demandes depuis cette connexion. Réessayez dans 15 minutes."},429);
  const name=clean(body.name,100),phone=clean(body.phone,30),email=clean(body.email,160),notes=clean(body.notes,1000);
  const guests=Number(body.guests),date=clean(body.date,10),time=clean(body.time,5),bookingAt=new Date(clean(body.bookingAt,40));
  if(!name||!phone||!Number.isInteger(guests)||guests<1||guests>20||!/^\d{4}-\d{2}-\d{2}$/.test(date)||!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)||!Number.isFinite(bookingAt.getTime())){
   return reply({ok:false,error:"Vérifiez les champs obligatoires du formulaire."},400);
  }
  if(email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return reply({ok:false,error:"Adresse e-mail invalide."},400);
  if(bookingAt.getTime()<=Date.now())return reply({ok:false,error:"La date et l'heure doivent être dans le futur."},400);
  if(!matchesParisDateTime(bookingAt,date,time))return reply({ok:false,error:"La date et l'heure sélectionnées sont incohérentes."},400);
  let saved=false;
  for(let attempt=0;attempt<5&&!saved;attempt++){
   const {data:current,error:readError}=await db.from("restaurant_app_state").select("payload,revision").eq("restaurant_id",restaurantId).maybeSingle();
   if(readError)throw readError;if(!current)throw new Error("État du restaurant introuvable.");
   const payload=current.payload&&typeof current.payload==="object"?current.payload:{};
   if(!isConfiguredServiceSlot(payload,date,time))return reply({ok:false,error:"Ce créneau n’est pas proposé par le restaurant. Choisissez un horaire disponible."},400);
   const requests=Array.isArray(payload.requests)?payload.requests:[];
   const request={id:crypto.randomUUID().replaceAll("-",""),name,phone,email,guests,date:bookingAt.toISOString(),notes,status:"pending",source:"website",createdAt:new Date().toISOString(),history:[]};
   const {data:result,error:saveError}=await db.rpc("save_restaurant_app_state",{p_restaurant_id:restaurantId,p_payload:{...payload,requests:[request,...requests]},p_expected_revision:Number(current.revision)||0,p_source_client_id:crypto.randomUUID()});
   if(saveError)throw saveError;saved=result?.saved===true;
  }
  if(!saved)return reply({ok:false,error:"Le restaurant est occupé. Réessayez dans quelques instants."},409);
  return reply({ok:true});
 }catch(error){console.error("public-reservation:",error);return reply({ok:false,error:"Impossible d'envoyer la demande pour le moment. Réessayez plus tard."},500);}
});