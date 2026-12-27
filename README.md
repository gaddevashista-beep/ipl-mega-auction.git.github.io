# IPL Mega Auction — Play with AI or Friends

A zero-dependency Python web app for running an IPL Mega Auction with:
- **10 IPL teams:** GT, CSK, RCB, MI, KKR, RR, LSG, DC, PBKS, SRH
- **215 players** shuffled in Smart IPL Sets or Full Random order
- **20-second timer** per player (resets back to 20s whenever any team bids)
- **Live purse deduction** (`₹120 Cr` starting purse, max 25 squad, max 8 overseas)
- **Hidden next player names** (stripped server-side until reveal)
- **Two modes:** Play with AI & Play with Friends (private room code + invite link)

## Run Locally
```bash
python server.py
```
Or double-click `start.bat` on Windows. Open `http://localhost:8000`.

## Deploy Free 24/7 (Permanent URL for Phones & Google)
This project includes `render.yaml`, `Procfile`, `Dockerfile`, and `requirements.txt` (zero external dependencies).

### Render (Recommended — Free HTTPS URL)
1. Upload this folder to a GitHub repository.
2. Go to https://render.com → **New** → **Web Service** (or **Blueprint**).
3. Connect your GitHub repo. Render auto-detects `render.yaml`:
   - **Build Command:** *(leave blank)*
   - **Start Command:** `python server.py`
   - **Health Check Path:** `/api/health`
4. Click **Deploy**. You'll get a permanent public link like `https://ipl-mega-auction.onrender.com` that opens on any phone or computer worldwide!
5. *(Optional)* Submit that URL in **Google Search Console** (`https://search.google.com/search-console`) so Google indexes your site.
