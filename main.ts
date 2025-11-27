import { serve } from "https://deno.land/std@0.177.0/http/server.ts";

const kv = await Deno.openKv();
const ADMIN_PASSWORD = Deno.env.get("ADMIN_PASSWORD") || "123456";

// Helper to fetch MediaFire Direct Link
async function getDirectLink(targetUrl: string, id: string): Promise<string | null> {
    // 1. Check Cache first (Database ထဲမှာ Direct Link ရှိမရှိ အရင်စစ်မယ်)
    const cache = await kv.get(["cache", id]);
    if (cache.value) {
        return cache.value as string;
    }

    // 2. If not in cache, Scrape it (မရှိမှ MediaFire ဆီသွားရှာမယ်)
    const userAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/115.0.0.0 Safari/537.36";
    try {
        const pageResp = await fetch(targetUrl, { headers: { "User-Agent": userAgent } });
        const pageHtml = await pageResp.text();
        const match = pageHtml.match(/aria-label="Download file"\s+href="([^"]+)"/);
        
        if (match) {
            const dLink = match[1];
            // Save to Cache for 1 Hour (Direct Link ကို ၁ နာရီ မှတ်ထားမယ်)
            await kv.set(["cache", id], dLink, { expireIn: 3600 * 1000 }); 
            return dLink;
        }
    } catch (e) {
        console.error("Scrape Error:", e);
    }
    return null;
}

serve(async (req: Request) => {
  const url = new URL(req.url);
  const path = url.pathname;

  // ---------------------------------------------------------
  // (၁) Video Streaming Logic (Optimized)
  // ---------------------------------------------------------
  if (path.startsWith("/v/")) {
    const id = path.split("/")[2];
    
    // Get Link Data
    const entry = await kv.get(["videos", id]);
    if (!entry.value) return new Response("Link Not Found", { status: 404 });

    const { targetUrl, customName } = entry.value as any;
    
    // 🔥 FAST LOAD: Cache စနစ်ဖြင့် Direct Link ယူခြင်း
    let directLink = await getDirectLink(targetUrl, id);

    if (!directLink) return new Response("Source File Missing on MediaFire", { status: 404 });

    // Player Headers Setup
    const userAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0 Safari/537.36";
    const range = req.headers.get("range");
    
    // Prepare headers for upstream fetch
    const fetchHeaders = new Headers({ "User-Agent": userAgent });
    if (range) fetchHeaders.set("Range", range);

    try {
        let videoResponse = await fetch(directLink, { headers: fetchHeaders });

        // အကယ်၍ Cache လုပ်ထားတဲ့ Link က သက်တမ်းကုန်သွားရင် (403/404)
        // အသစ်ပြန်ရှာပြီး ပြန်ခေါ်မယ် (Auto Repair)
        if (!videoResponse.ok) {
            console.log("Cached link expired, refreshing...");
            await kv.delete(["cache", id]); // Delete bad cache
            directLink = await getDirectLink(targetUrl, id); // Re-scrape
            if(directLink) {
                videoResponse = await fetch(directLink, { headers: fetchHeaders });
            } else {
                return new Response("File Unavailable", { status: 404 });
            }
        }

        // Response Headers Construction
        const responseHeaders = new Headers(videoResponse.headers);
        responseHeaders.set("Access-Control-Allow-Origin", "*");
        responseHeaders.set("Cache-Control", "public, max-age=3600"); // Browser Cache

        // Filename Logic
        let finalName = "video.mp4";
        if (customName) finalName = customName.endsWith(".mp4") || customName.endsWith(".mkv") ? customName : `${customName}.mp4`;
        
        // attachment = Auto Download (Stream also works with this)
        responseHeaders.set("Content-Disposition", `attachment; filename="${finalName}"`);

        // 🔥 SUPPORT HEAD REQUESTS (For faster player loading) 🔥
        if (req.method === "HEAD") {
            return new Response(null, { 
                status: 200, 
                headers: responseHeaders 
            });
        }

        return new Response(videoResponse.body, {
            status: videoResponse.status,
            headers: responseHeaders,
        });

    } catch (e) {
        return new Response("Stream Error", { status: 500 });
    }
  }

  // ---------------------------------------------------------
  // (၂) Admin Panel
  // ---------------------------------------------------------
  if (path === "/admin") {
      const pass = url.searchParams.get("pass");
      if (pass !== ADMIN_PASSWORD) return new Response("Wrong Password", { status: 403 });
      return new Response(renderAdminUI(url.origin, ADMIN_PASSWORD), { headers: { "content-type": "text/html" } });
  }

  // ---------------------------------------------------------
  // (၃) API: Create Link
  // ---------------------------------------------------------
  if (path === "/api/create") {
      const pass = url.searchParams.get("pass");
      if (pass !== ADMIN_PASSWORD) return new Response("Unauthorized", { status: 403 });

      try {
          const body = await req.json();
          const id = crypto.randomUUID().split('-')[0]; 
          await kv.set(["videos", id], { targetUrl: body.url, customName: body.name, createdAt: Date.now() });
          return new Response(JSON.stringify({ id: id, shortLink: `${url.origin}/v/${id}` }), { headers: { "content-type": "application/json" } });
      } catch (e) {
          return new Response("Error", { status: 500 });
      }
  }

  return new Response("Not Found", { status: 404 });
});

// Admin UI (Same as before)
function renderAdminUI(origin: string, pass: string) {
  return `
    <!DOCTYPE html>
    <html lang="en">
    <head>
      <meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>Super Fast Link Generator</title>
      <style>
        body { font-family: sans-serif; background: #121212; color: #fff; padding: 20px; display: flex; justify-content: center; }
        .box { background: #2d2d2d; padding: 20px; border-radius: 10px; width: 100%; max-width: 500px; }
        input { width: 100%; padding: 10px; margin: 5px 0 15px; background: #404040; border: 1px solid #555; color: #fff; box-sizing: border-box; border-radius: 5px; }
        button { width: 100%; padding: 10px; background: #00c853; color: white; border: none; border-radius: 5px; cursor: pointer; font-weight: bold; }
        .result { margin-top: 20px; padding: 10px; background: #000; border: 1px solid #444; border-radius: 5px; display: none; }
        #finalLink { color: #69f0ae; word-break: break-all; }
      </style>
    </head>
    <body>
      <div class="box">
        <h3 style="text-align:center">⚡ Fast MediaFire Proxy ⚡</h3>
        <label>MediaFire URL:</label>
        <input type="text" id="url" placeholder="Paste link here...">
        <label>Custom Filename:</label>
        <input type="text" id="name" placeholder="MovieName.mp4">
        <button onclick="create()">Generate Fast Link</button>
        <div class="result" id="resBox">
          <p style="margin:0 0 5px; color:#aaa">Your Link:</p>
          <div id="finalLink"></div>
          <button onclick="copy()" style="margin-top:10px; background:#444">Copy</button>
        </div>
      </div>
      <script>
        async function create() {
            const url = document.getElementById('url').value;
            const name = document.getElementById('name').value;
            if(!url) return alert("URL required");
            const btn = document.querySelector('button');
            btn.innerText = "Processing...";
            const res = await fetch('/api/create?pass=${pass}', { method: 'POST', body: JSON.stringify({ url, name }) });
            const data = await res.json();
            document.getElementById('finalLink').innerText = data.shortLink;
            document.getElementById('resBox').style.display = 'block';
            btn.innerText = "Generate Fast Link";
        }
        function copy() {
            const txt = document.getElementById('finalLink').innerText;
            navigator.clipboard.writeText(txt);
            alert("Copied!");
        }
      </script>
    </body>
    </html>
  `;
}
