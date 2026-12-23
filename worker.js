const json=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{"Content-Type":"application/json","Cache-Control":"no-store"}});
const enc=new TextEncoder();
const hex=b=>[...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,"0")).join("");
const sha=async v=>hex(await crypto.subtle.digest("SHA-256",enc.encode(String(v))));
const same=async(a,b)=>(await sha(a))===(await sha(b));
async function pinHash(pin,salt){
  const k=await crypto.subtle.importKey("raw",enc.encode(pin),"PBKDF2",false,["deriveBits"]);
  return hex(await crypto.subtle.deriveBits({name:"PBKDF2",hash:"SHA-256",salt:enc.encode(salt),iterations:20000},k,256));
}
const str=(v,n)=>String(v??"").slice(0,n);
const phone10=v=>String(v??"").replace(/\D/g,"").slice(-10);
const isAdmin=(p,env)=>p===phone10(env.ADMIN_PHONE);
// 5 wrong PINs lock that number for 15 minutes
const locked=async(env,p)=>Number(await env.SHOP.get("fail:"+p))>=5;
const fail=async(env,p)=>env.SHOP.put("fail:"+p,String(Number(await env.SHOP.get("fail:"+p))+1),{expirationTtl:900});

function clean(d){
  if(!d||!Array.isArray(d.products)||d.products.length>200)return null;
  const products=d.products.map(p=>({id:str(p.id,40),name:str(p.name,120),price:Math.max(0,Number(p.price)||0),emoji:str(p.emoji,8),desc:str(p.desc,1000),cat:str(p.cat,30),
    img:typeof p.img==="string"&&/^data:image\/(jpeg|png|webp|gif);base64,/.test(p.img)&&p.img.length<600000?p.img:""}));
  return{shop:str(d.shop,80),tagline:str(d.tagline,160),currency:str(d.currency,4),contact:str(d.contact,200),whatsapp:str(d.whatsapp,20),upi:str(d.upi,80),
    cardLink:/^https:\/\//i.test(d.cardLink||"")?str(d.cardLink,500):"",products};
}
const profile=u=>({name:u.name||"",line1:u.line1||"",area:u.area||"",city:u.city||"",state:u.state||"",pin:u.zip||""});

async function handle(request,env,path){
  if(!env.SHOP)return json({ok:false,error:"Storage is not connected yet."},500);
  if(path==="/api/shop"&&request.method==="GET")return json((await env.SHOP.get("data",{type:"json"}))||{});
  if(request.method!=="POST")return json({ok:false},405);
  if(!env.ADMIN_PIN||!env.ADMIN_PHONE)return json({ok:false,error:"Admin phone or PIN is not set on the server."},500);
  let b;try{b=await request.json()}catch{return json({ok:false},400)}
  const phone=phone10(b.phone),pin=String(b.pin??"");
  if(phone.length!==10)return json({ok:false,error:"Enter a 10-digit phone number."},400);
  if(await locked(env,phone))return json({ok:false,error:"Too many tries. Wait 15 minutes."},429);
  const wrong=async()=>{await fail(env,phone);return json({ok:false,error:"Wrong phone number or PIN."},401)};

  if(path==="/api/shop"){
    if(!isAdmin(phone,env)||!(await same(pin,env.ADMIN_PIN)))return wrong();
    const data=clean(b.data);
    if(b.action!=="save"||!data)return json({ok:false,error:"Invalid data."},400);
    await env.SHOP.put("data",JSON.stringify(data));
    return json({ok:true});
  }
  if(isAdmin(phone,env))return(await same(pin,env.ADMIN_PIN))?json({ok:true,admin:true}):wrong();
  if(!/^\d{4,6}$/.test(pin))return json({ok:false,error:"PIN must be 4 to 6 digits."},400);
  const key="user:"+phone;
  let u=await env.SHOP.get(key,{type:"json"});
  if(!u){
    if(b.action!=="signup")return json({ok:false,error:"No account yet. Tap Create account."},404);
    const salt=crypto.randomUUID();
    u={salt,hash:await pinHash(pin,salt)};
    await env.SHOP.put(key,JSON.stringify(u));
  }else if(!(await same(await pinHash(pin,u.salt),u.hash)))return wrong();
  if(b.action==="save"){
    const d=b.profile||{};
    Object.assign(u,{name:str(d.name,80),line1:str(d.line1,200),area:str(d.area,100),city:str(d.city,60),state:str(d.state,60),zip:str(d.pin,6)});
    await env.SHOP.put(key,JSON.stringify(u));
  }
  return json({ok:true,profile:profile(u)});
}

export default{
  async fetch(request,env){
    const path=new URL(request.url).pathname;
    if(path==="/api/shop"||path==="/api/account"){
      try{return await handle(request,env,path)}catch{return json({ok:false,error:"Server error. Please try again."},500)}
    }
    return env.ASSETS.fetch(request);
  },
};
