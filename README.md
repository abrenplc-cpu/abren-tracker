# Abren Project Tracker (Telegram Mini App)

The tracker opens inside Telegram, from a link pinned in the Abren group. It tracks:

- **Schedule:** the work items for each project, with start and end dates, % done, a timeline bar and late warnings.
- **Expenses:** each project's costs plus **Abren office** costs (rent, salary, utilities, tax and so on). Every expense records **who added it** and can carry a **receipt screenshot or photo**.
- **Profit health:**
  - **Expected profit** is the contract value minus the budget.
  - **Forecast profit** is the contract value minus (money spent so far + the budget still needed for the work not done).
  - 🟢 **Green:** the forecast is at or above the expected profit.
  - 🟡 **Yellow:** the forecast is up to 25% below expected.
  - 🔴 **Red:** the forecast is more than 25% below expected, or the project is making a loss.
- **Telegram group messages:** the bot posts to the Abren group every time an expense is added (with the receipt photo) and every time a project changes colour.

## Who sees what

| Role | Can do |
|---|---|
| **Partner** | Everything: money, profit, Abren office expenses, projects, schedule, approving people, CSV export |
| **Staff** (site supervisors, foremen) | Add expenses with receipts to projects, update schedule progress, see their own expenses. They never see contract values or profit. |
| **Pending** | Anyone who opens the app for the first time. They wait until a partner approves them in **Team**. |

Partners are set by their Telegram ID in `ADMIN_IDS`. A partner can also promote someone to partner in **Team**.

---

## Setup (about 30 minutes)

### 1. Create the bot
1. In Telegram, open **@BotFather** and send `/newbot`. Name it, for example, *Abren Tracker*, with the username `AbrenTrackerBot`. Copy the **token**.
2. Deploy the server (step 3) so that you have an **HTTPS address**, for example `https://tracker.abrengroup.com`.
3. In @BotFather, send `/newapp`. Choose the bot, give a title and description, upload `public/icon.png` (640×360 if it asks for a photo), and enter your HTTPS address as the Web App URL. Set the short name to `tracker`.
   You get a link like **`https://t.me/AbrenTrackerBot/tracker`**. This is the link you pin.

### 2. Collect the IDs
- **Partner IDs:** each partner opens **@userinfobot** and sends any message. It replies with their numeric ID. Put all three IDs in `ADMIN_IDS`, separated by commas.
- **Group ID:** add the bot to the Abren Telegram group and make it an admin (it needs permission to send messages). Send `/chatid` in the group, and the bot replies with the ID (it starts with `-100`). Put it in `GROUP_CHAT_ID`.
  The bot only answers `/chatid` once the server is running. You can set the group ID afterwards and restart the server.

### 3. Deploy the server
The app is a single Node.js program. It needs:
- HTTPS, because Telegram won't open a mini app over plain HTTP
- a **persistent disk** for `data/`, which holds the database and the receipt images

**Option A: Railway / Render / Fly.io (easiest)**
1. Put this folder in a private GitHub repo.
2. Create a new service from the repo. It builds automatically with the included `Dockerfile`.
3. Add a **volume/disk mounted at `/app/data`**. Without it, all data is lost on every redeploy.
4. Add the environment variables from `.env.example`.
5. Generate a public domain, or attach `tracker.abrengroup.com`.

**Option B: your own VPS (Ubuntu)**
```bash
sudo apt install -y docker.io caddy
docker build -t abren-tracker .
docker run -d --name abren-tracker --restart=always -p 3000:3000 \
  -v /srv/abren-data:/app/data --env-file .env abren-tracker
# /etc/caddy/Caddyfile  (Caddy gets the HTTPS certificate automatically)
#   tracker.abrengroup.com {
#     reverse_proxy localhost:3000
#   }
sudo systemctl reload caddy
```
Point a DNS **A record** for `tracker.abrengroup.com` to the VPS IP.

### 4. Pin it in the group
Post `https://t.me/AbrenTrackerBot/tracker` in the Abren group and **pin** it. Tapping it opens the tracker inside Telegram.
In a private chat with the bot, `/start` and the **Tracker** menu button also open the app.

### 5. First use
1. A partner opens the app and creates the projects (**+ New**), with the contract value, budget and dates.
2. Open a project and add **schedule items**. The project's % done follows the average of its items.
3. Staff open the link. They appear in **Team** as *pending*. Set them to **staff**.
4. Everyone adds expenses with the orange **+** button: pick the project, the category and the amount, then attach the receipt.

---

## Backups
Everything lives in the `data/` folder: `abren.db` plus `receipts/`. Copy that folder somewhere safe every week.
Partners can also download all expenses as a CSV from **Expenses**, which opens in Excel.

## Running locally (for a developer)
```bash
npm install
cp .env.example .env      # fill in values
npm start                 # http://localhost:3000
```
Opening `http://localhost:3000` in a normal browser shows **demo mode** with sample data. The live data only loads when the app is opened from Telegram, because every request is checked against Telegram's signature using your bot token.

## Files
- `server.js`: the API, Telegram login check, database, receipt uploads and bot
- `public/index.html`: the app screens
- `public/demo.js`: the sample data used only in demo mode
- `public/logo-white.png`, `public/icon.png`: Abren branding
