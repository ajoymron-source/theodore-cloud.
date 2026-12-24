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

// Save a new order. Prices come from the shop data, not from the customer.
async function newOrder(b,env,ctx){
  const shop=(await env.SHOP.get("data",{type:"json"}))||{};
  const items=(Array.isArray(b.items)?b.items:[]).slice(0,50).map(i=>{
    const p=(shop.products||[]).find(x=>x.id===i.id),q=Math.min(99,Math.max(0,Math.floor(Number(i.q)||0)));
    return p&&q?{name:p.name,price:p.price,q}:null}).filter(Boolean);
  const c=b.customer||{};
  const customer={name:str(c.name,80),phone:str(c.phone,15),line1:str(c.line1,200),area:str(c.area,100),city:str(c.city,60),state:str(c.state,60),pin:str(c.pin,6)};
  if(!items.length||!customer.name||phone10(customer.phone).length!==10||!customer.line1)return json({ok:false,error:"Order details are incomplete."},400);
  const now=Date.now();
  const order={id:"TC-"+new Date(now).toISOString().slice(2,10).replace(/-/g,"")+"-"+crypto.randomUUID().slice(0,4).toUpperCase(),
    time:now,items,total:items.reduce((a,i)=>a+i.price*i.q,0),currency:shop.currency||"₹",customer,utr:str(b.utr,30),status:"Payment to verify"};
  const key="order:"+String(1e13-now)+":"+order.id; // newest first
  await env.SHOP.put(key,JSON.stringify(order));
  // link the order to the customer's account, only if their PIN checks out
  const ap=phone10(b.account?.phone);
  if(ap.length===10&&!(await locked(env,ap))){
    const u=await env.SHOP.get("user:"+ap,{type:"json"});
    if(u){
      if(await same(await pinHash(String(b.account.pin??""),u.salt),u.hash)){u.orders=[key,...(u.orders||[])].slice(0,20);await env.SHOP.put("user:"+ap,JSON.stringify(u))}
      else await fail(env,ap);
    }
  }
  if(env.TG_TOKEN&&env.TG_CHAT){
    const text="New order "+order.id+"\n"+items.map(i=>i.q+" x "+i.name).join("\n")+"\nTotal: "+order.currency+order.total.toFixed(2)+"\n"+customer.name+", "+customer.phone+"\n"+[customer.line1,customer.area,customer.city,customer.state,customer.pin].filter(Boolean).join(", ");
    ctx.waitUntil(fetch("https://api.telegram.org/bot"+env.TG_TOKEN+"/sendMessage",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({chat_id:env.TG_CHAT,text})}).catch(()=>{}));
  }
  return json({ok:true,order});
}

async function handle(request,env,path,ctx){
  if(!env.SHOP)return json({ok:false,error:"Storage is not connected yet."},500);
  if(path==="/api/shop"&&request.method==="GET")return json((await env.SHOP.get("data",{type:"json"}))||{});
  if(request.method!=="POST")return json({ok:false},405);
  let b;try{b=await request.json()}catch{return json({ok:false},400)}
  if(path==="/api/order")return newOrder(b,env,ctx);
  if(!env.ADMIN_PIN||!env.ADMIN_PHONE)return json({ok:false,error:"Admin phone or PIN is not set on the server."},500);
  const phone=phone10(b.phone),pin=String(b.pin??"");
  if(phone.length!==10)return json({ok:false,error:"Enter a 10-digit phone number."},400);
  if(await locked(env,phone))return json({ok:false,error:"Too many tries. Wait 15 minutes."},429);
  const wrong=async()=>{await fail(env,phone);return json({ok:false,error:"Wrong phone number or PIN."},401)};
  const adminOk=async()=>isAdmin(phone,env)&&(await same(pin,env.ADMIN_PIN));

  if(path==="/api/shop"){
    if(!(await adminOk()))return wrong();
    const data=clean(b.data);
    if(b.action!=="save"||!data)return json({ok:false,error:"Invalid data."},400);
    await env.SHOP.put("data",JSON.stringify(data));
    return json({ok:true});
  }
  if(path==="/api/orders"){
    if(!(await adminOk()))return wrong();
    const {keys}=await env.SHOP.list({prefix:"order:",limit:50});
    if(b.action==="status"){
      const k=keys.find(x=>x.name.endsWith(":"+b.id));
      const o=k&&(await env.SHOP.get(k.name,{type:"json"}));
      if(!o)return json({ok:false,error:"Order not found."},404);
      o.status=str(b.status,30);
      await env.SHOP.put(k.name,JSON.stringify(o));
      return json({ok:true,order:o});
    }
    const orders=(await Promise.all(keys.map(k=>env.SHOP.get(k.name,{type:"json"})))).filter(Boolean);
    return json({ok:true,orders});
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
  if(b.action==="orders"){
    const orders=(await Promise.all((u.orders||[]).map(k=>env.SHOP.get(k,{type:"json"})))).filter(Boolean);
    return json({ok:true,orders});
  }
  if(b.action==="save"){
    const d=b.profile||{};
    Object.assign(u,{name:str(d.name,80),line1:str(d.line1,200),area:str(d.area,100),city:str(d.city,60),state:str(d.state,60),zip:str(d.pin,6)});
    await env.SHOP.put(key,JSON.stringify(u));
  }
  return json({ok:true,profile:profile(u)});
}

export default{
  async fetch(request,env,ctx){
    const path=new URL(request.url).pathname;
    if(["/api/shop","/api/account","/api/order","/api/orders"].includes(path)){
      try{return await handle(request,env,path,ctx)}catch{return json({ok:false,error:"Server error. Please try again."},500)}
    }
    return env.ASSETS.fetch(request);
  },
};
