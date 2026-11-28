# SinaStack

SinaStack is a Telegram bot for a competitive clinical reasoning game: medical students answer a staged clinical case in private DMs while announcements, stage results and leaderboards are posted in the group. A match runs one case from `cases/` through presentation/differential (stage 1), initial management (2a), investigation selection (2b, where shared results are posted) and a final single-choice diagnosis (3), with a configurable rest gap between stages.

The bot is locked to one group (`GROUP_CHAT_ID`): updates from any other group, supergroup or channel are ignored, and inside that group **every member** can start, pause and end matches as well as use the admin commands.

## Requirements

- Node.js 20 or newer (`node -v`)
- A bot token from [@BotFather](https://t.me/BotFather)
- Your numeric Telegram user id, for the private/admin identity (`ADMIN_ID`). `@userinfobot` will tell you.
- The group chat id of the play group (a negative number, e.g. `-1001234567890`)

## Setup

```bash
npm install
cp .env.example .env      # then fill in BOT_TOKEN, ADMIN_ID, GROUP_CHAT_ID
```

Get the group chat id:

1. Add the bot to your group and send one message there.
2. With `BOT_TOKEN` filled in, run:
   ```bash
   node -e "require('dotenv').config();fetch('https://api.telegram.org/bot'+process.env.BOT_TOKEN+'/getUpdates').then(r=>r.json()).then(d=>console.log(JSON.stringify(d.result?.[0]?.message?.chat,null,2)))"
   ```
3. Copy the `id` field into `GROUP_CHAT_ID`.

Every player must also open a private chat with the bot and press **Start** once, otherwise Telegram does not let the bot send them stage questions.

Run the bot:

```bash
npm run dev     # nodemon, restarts on file changes
npm start       # plain node
```

The SQLite database is created on first run at `DB_PATH` (default `data/sinastack.db`). `data/` is created automatically and gitignored.

## Running a test match

With the admin account and one or more player accounts in the test group:

1. `/newgame` — anyone, in the group. The match starts with the **language picker** (radio buttons: 🔘 پارسی / ⚪ English, confirmed with ✅ شروع بازی / Start). The chosen language is remembered for this chat. After that the bot picks a random case not played in this chat in the last 24 hours (falling back to any case), logs `Selected random case <id>` and posts the case header, a Join button, a **▶️ Start Stage 1** button and a **🛑 End Match** button. `/newgame test-001` still loads that specific case.
2. Each player taps **Join** (or sends `/join`). The bot confirms in a DM, which also proves the player has pressed Start in the bot's private chat; if that DM cannot be delivered the join is refused and the group gets a prompt (with a button that opens the bot) telling them to press Start first. A successful tap answers with "You're in" only.
3. The admin taps **▶️ Start Stage 1**. Each player receives the stage 1 question in DM.
4. Players tap options to toggle ✅/⬜ (up to the case's selection limit), then **Submit**. The option order is shuffled per player and per stage, so the strongest answers are never the first buttons and the order does not change while that player is answering.
5. When every player has submitted — or `STAGE_DURATION_SECONDS` runs out — the group gets the stage results with the leaderboard, and the rest gap starts. That post carries a **▶️ Start Stage {next}** button so the admin can begin the next stage right away (plus a **🛑 End Match** button); if nobody taps it, the stage still starts on its own after `REST_GAP_SECONDS`.
6. Repeat for 2a and 2b. The 2b reveal includes the shared lab/imaging results in the group.
7. Stage 3 is single-select; after it locks the bot posts the final diagnosis, clinical explanation, source attribution and the final leaderboard.

Every member of the group can run the match: the buttons are always rendered, and a tap from outside the group (or from a private chat that is not `ADMIN_ID`) is answered with "Admin only." Typed `/start_stage 1|2a|2b|3` still works as a fallback and applies the same transition rules, so it is only valid from the state right before that stage.

Every group message about the match — the lobby post, each "stage started" post and each stage reveal — carries a **🛑 End Match** button for the admin; it ends the match exactly like `/endgame` and the button is removed once the match is cancelled. The button (and `/endgame`) only acts on a match that is still joining, running or paused, so tapping the button on an old message after stage 3 has revealed the final result does nothing but answer "No active match in this chat." and strip the stale keyboard.

Admin commands, available to every member of the group (and to `ADMIN_ID` in DM), during a match: `/status`, `/leaderboard`, `/pause`, `/resume`, `/endgame`.

Notes:

- If the timer expires, unsubmitted players keep whatever they had selected; with nothing selected they score 0 for that stage and get the "Time expired" DM.
- Once a player submits, their answers for that stage are locked and further taps only show "Stage already locked."
- `/pause` freezes the running timer (and any rest gap). Players cannot toggle while paused; `/resume` continues from the remaining time.
- Only `GROUP_CHAT_ID` is served: updates from any other group, supergroup or channel are dropped (logged once per foreign chat), so the bot stays silent if someone adds it elsewhere. Startup refuses to run without `GROUP_CHAT_ID`.
- An abandoned match is cancelled automatically: if nobody taps a button (Join, Start Stage, an option, Submit, End Match) for `INACTIVITY_TIMEOUT_MINUTES` (default 20), the bot stops the stage/gap timers, marks the match cancelled and posts “⌛ Match cancelled” in the group. Every tap restarts the countdown, and it applies to a lobby nobody joins and to a paused match; `0` disables it.

## Languages

Each match is played in the language chosen on its picker at `/newgame`: **پارسی** (Persian, the default) or **English**. The choice is stored twice:

- per chat, in `chat_settings`, so the next picker already has the last choice filled in;
- per match, in `matches.language`, so every later post — stage DMs, reveals, `/status`, cancellation — uses that match's own language.

Persian deliberately keeps clinical vocabulary in English (`Vitals`, `Exam`, `Chief complaint`, `Final diagnosis`, `Clinical explanation`, `Update`) and never translates the case files themselves: the questions, options and case data stay exactly as written in `cases/`. Only the bot's own labels, buttons and instructions are translated. All strings, in both languages, live in `bot/i18n.js`.

Databases created before this feature are migrated in place on startup (the `language` column is added if missing), so an existing deployment keeps its matches.

## Case files

Cases live in `cases/*.json` and are never modified by the bot. The loader validates structure at startup and refuses a malformed file with the file path and offending field.

The loader also enforces two option-length rules on every stage of every case:

- `correct_not_longest` — a correct option's text may not be the longest option in that question.
- `option_length_parity` — every option's length must sit within ±30% of the median option length for that question.

Both checks always run — there is no opt-in switch. A case that breaks either rule is refused at load time with its `case_id` and the offending stage, and `/newgame` for it answers "Case not found.".

Cases with `"generated": true` are synthetic/test-only. They log a prominent warning when loaded and must not be mixed into a production game.

## Deploying to Render

1. Push the repository to GitHub (`.env` and `data/` are gitignored).
2. Create a Render **Background Worker** (long polling needs no inbound port):
   - Build command: `npm install`
   - Start command: `npm start`
3. Add the environment variables from `.env` in the Render dashboard. Use an absolute `DB_PATH` such as `/var/data/sinastack.db` and attach a persistent disk mounted at `/var/data` if you want the database to survive deploys.

Render's disk is ephemeral unless a disk is attached, and timers live in process memory: a redeploy or restart mid-match loses that match. On startup the bot marks any `running`/`paused` match as `cancelled` and logs it. That is acceptable for the test phase; a durable migration would store stage deadlines and selection state in the database and rebuild timers on boot.

Keep the worker awake with Uptime Robot by pointing an HTTP monitor at your Render URL (or a health endpoint you add later); a sleeping worker answers no updates.

## Layout

```
cases/                 case JSON files (read-only input)
bot/main.js            bootstrap: db, loader, handlers, launch
bot/config.js          .env config
bot/db.js              SQLite schema + queries
bot/caseLoader.js      case loading/validation
bot/gameEngine.js      state machine, timers, scoring
bot/keyboards.js       inline keyboards
bot/i18n.js            every user-facing string, Persian + English
bot/messages.js        message rendering (MarkdownV2) in the chosen language
bot/adminCommands.js   admin-only commands
bot/playerHandlers.js  /join, toggles, submit
data/                  runtime database (gitignored)
index.js               entry point
```
