const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });

const enc = new TextEncoder();
async function same(a, b) {
  const [x, y] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(String(a))),
    crypto.subtle.digest("SHA-256", enc.encode(String(b))),
  ]);
  const u = new Uint8Array(x), v = new Uint8Array(y);
  let d = 0;
  for (let i = 0; i < u.length; i++) d |= u[i] ^ v[i];
  return d === 0;
}

const str = (v, n) => String(v ?? "").slice(0, n);

function clean(d) {
  if (!d || !Array.isArray(d.products) || d.products.length > 200) return null;
  const products = d.products.map((p) => ({
    id: str(p.id, 40),
    name: str(p.name, 120),
    price: Math.max(0, Number(p.price) || 0),
    emoji: str(p.emoji, 8),
    desc: str(p.desc, 1000),
    img: typeof p.img === "string" && /^data:image\/(jpeg|png|webp|gif);base64,/.test(p.img) && p.img.length < 600000 ? p.img : "",
  }));
  return {
    shop: str(d.shop, 80), tagline: str(d.tagline, 160), currency: str(d.currency, 4),
    contact: str(d.contact, 200), whatsapp: str(d.whatsapp, 20), upi: str(d.upi, 80),
    cardLink: /^https:\/\//i.test(d.cardLink || "") ? str(d.cardLink, 500) : "",
    products,
  };
}

async function handle(request, env) {
  try {
    if (!env.SHOP) return json({ ok: false, error: "Storage is not connected yet." }, 500);
    if (request.method === "GET") return json((await env.SHOP.get("data", { type: "json" })) || {});
    if (request.method !== "POST") return json({ ok: false }, 405);
    if (!env.ADMIN_PIN) return json({ ok: false, error: "Admin PIN is not set up on the server yet." }, 500);

    let body;
    try { body = await request.json(); } catch { return json({ ok: false }, 400); }

    if (!(await same(body.pin ?? "", env.ADMIN_PIN))) {
      await new Promise((r) => setTimeout(r, 800));
      return json({ ok: false }, 401);
    }
    if (body.action === "login") return json({ ok: true });
    if (body.action === "save") {
      const data = clean(body.data);
      if (!data) return json({ ok: false, error: "Invalid data." }, 400);
      await env.SHOP.put("data", JSON.stringify(data));
      return json({ ok: true });
    }
    return json({ ok: false }, 400);
  } catch (e) {
    return json({ ok: false, error: "Server error. Please try again." }, 500);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/shop") return handle(request, env);
    return env.ASSETS.fetch(request);
  },
};
