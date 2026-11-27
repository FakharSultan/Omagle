# Deploy (free)
1. Upload this folder to a GitHub repo.
2. render.com -> New Web Service -> connect repo. Build: `npm install`  Start: `npm start`
3. Cloudflare Turnstile (free): create a widget, then in Render set env vars:
   TURNSTILE_SITE_KEY and TURNSTILE_SECRET
4. Add a TURN server (Metered Open Relay) in index.html `ICE` for users behind strict NAT.
Local test: `npm install && npm start` -> http://localhost:3000 (open in 2 tabs)
