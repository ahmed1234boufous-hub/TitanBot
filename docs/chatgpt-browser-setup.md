# ChatGPT browser integration - Phase 0 (local proof of concept)

First step of "Option B": answering users' questions by driving chatgpt.com in a
real browser instead of calling an API. Two scripts, both run on YOUR machine
(never on Railway):

| Script | What it does | When |
| --- | --- | --- |
| `scripts/chatgpt-login.mjs` | Opens a real Chrome window, you log in manually, saves cookies to `chatgpt-session.json` | Once, and again when the session expires (1-3 weeks) |
| `scripts/chatgpt-poc.mjs` | Headless Chromium: loads chatgpt.com with the saved session, asks questions, waits for full answers | Now, to prove the approach works |

> **Account safety:** automating chatgpt.com is against OpenAI's terms of use.
> Use the DEDICATED bot account only (already agreed), never your main account.
> If OpenAI ever blocks it, only the bot account is lost.

## 1. One-time local setup

Node 18+ required. From the repo root (after `git pull`):

```bash
npm i --no-save playwright          # local only; package.json stays untouched
npx playwright install chromium
```

## 2. Log in (manual, once)

```bash
node scripts/chatgpt-login.mjs
```

- A real Chrome window opens on chatgpt.com.
- Log in with the dedicated bot account; solve any Cloudflare check by hand.
- When you can see the message box, press **Enter** in the terminal.
- The script saves `chatgpt-session.json` in the repo root (a few KB of cookies).
- The file is git-ignored. Never commit it or share it.

## 3. Run the proof of concept

```bash
node scripts/chatgpt-poc.mjs            # 1 short question
node scripts/chatgpt-poc.mjs --long     # 1 long (~2000-word) answer
node scripts/chatgpt-poc.mjs --loop 5   # the Phase 0 exit test
node scripts/chatgpt-poc.mjs "your own question"
```

**Phase 0 exit criteria:** `--loop 5` prints `5/5 runs succeeded`
(it runs 4 short questions + 1 long one). If the long run times out, raise the
limit: `POC_TIMEOUT_MS=300000 node scripts/chatgpt-poc.mjs --long`.

## 4. If something fails

| Error | Meaning | Fix |
| --- | --- | --- |
| `CLOUDFLARE_BLOCKED` | Challenge page shown in headless mode | Re-run login from your home IP, then retry; if it keeps failing, report it - we add a stealth layer or a residential proxy |
| `SESSION_EXPIRED` | Cookies no longer valid | Re-run `scripts/chatgpt-login.mjs` |
| `NO_COMPOSER` | Page loaded but message box not found | Usually an expired session; otherwise the UI changed - report it |
| `SEND_FAILED` | The prompt never left the composer | Retry once; if persistent, report it |
| `TIMEOUT` | Answer did not finish in time | Raise `POC_TIMEOUT_MS` |

## 5. What happens next (after 5/5)

| Phase | Deliverable |
| --- | --- |
| 1 | `src/services/chatgptBrowserService.js` - singleton browser, serial queue, session warming, never-throw |
| 2 | Railway: Dockerfile (Chromium + system deps), `/data` volume, session bootstrap |
| 3 | Discord wiring: `/ask` and mentions prefer ChatGPT, Gemini stays as fallback, "Powered by ChatGPT" footer |
| 4 | Hardening: selector constants, one retry, queue cap, owner DM on repeated failures |

Phase 2 still needs three decisions (recommended defaults shown): Dockerfile
migration (yes), Gemini fallback (yes), Shamela prepending (yes), plus a check
that your Railway plan has >= 1 GB RAM (Chromium needs ~300-500 MB extra).

## 6. Deploying the session (later - do not do this yet)

After Phase 0 passes, the session ships to Railway as the env var
`AI_CHATGPT_SESSION_JSON_B64` and is written to `/data/chatgpt-session.json` at
boot. Generate the value with:

- Linux: `base64 -w0 chatgpt-session.json`
- macOS: `base64 -i chatgpt-session.json | tr -d '\n'`
- Windows PowerShell: `[Convert]::ToBase64String([IO.File]::ReadAllBytes("chatgpt-session.json"))`
