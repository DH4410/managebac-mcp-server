<p align="center">
  <img src="./ManageBac.png" alt="ManageBac MCP Logo" width="160" />
</p>

# ManageBac MCP Server

A local MCP server that lets AI agents (Claude Code, Claude Desktop, OpenCode, etc.) read your [ManageBac](https://www.managebac.com/) deadlines, grades, and GPA.

It logs in through a real browser window (you sign in once), saves the session locally, and reuses it — your password is never stored or sent anywhere.

## Tools

- `managebac_get_classes` — list your classes
- `managebac_get_all_deadlines` / `managebac_get_class_deadlines` — upcoming, past, and overdue tasks
- `managebac_get_grades` / `managebac_get_class_grades` / `managebac_get_recent_class_grades` — grade entries
- `managebac_get_gpa` / `managebac_get_class_gpa` — GPA as shown on the page (never estimated)
- `managebac_get_class_grade_weights` — category weighting for a class
- `managebac_check_session` / `managebac_runtime_info` — session health and process diagnostics
- `managebac_list_links` / `managebac_debug_snapshot` — debugging helpers for finding page paths

## Install

Requires Node.js 20+.

```bash
git clone https://github.com/DH4410/managebac-mcp.git
cd managebac-mcp
npm install
npm run build
npm run install-browser   # first time only, installs Chromium for Playwright
```

Copy the env file and set your school's ManageBac URL:

```bash
cp .env.example .env
```

```env
MANAGEBAC_BASE_URL=https://your-school.managebac.com
```

Log in once (opens a real browser window, saves the session, then closes):

```bash
npm run login
```

## Connect it to your AI agent

Most MCP clients (Claude Code, Claude Desktop, OpenCode, Cursor) run MCP servers as a local process. Add something like this to their MCP config:

```json
{
  "mcpServers": {
    "managebac": {
      "command": "node",
      "args": ["/absolute/path/to/managebac-mcp/dist/index.js"],
      "env": {
        "MANAGEBAC_BASE_URL": "https://your-school.managebac.com",
        "MANAGEBAC_STORAGE_STATE": "/absolute/path/to/managebac-mcp/.managebac/storage-state.json"
      }
    }
  }
}
```

For Claude Code specifically, put this in `.mcp.json` at the repo root, then run `/mcp` and approve the server.

## Connect it to ChatGPT

ChatGPT only connects to MCP servers over a URL (not a local process), so you need to give your local server a temporary public URL and a secret token to protect it. Your ManageBac login still never leaves your machine — only the tool responses cross the tunnel, and only while you're using it.

**1. Turn on HTTP mode.** Add to your `.env`:

```env
MCP_TRANSPORT=http
MCP_HTTP_PORT=3939
MCP_HTTP_TOKEN=replace-with-a-long-random-secret
```

Generate a random token instead of typing one, e.g. `node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"`.

Start the server:

```bash
npm start
```

**2. Expose it with a tunnel.** Any tool that gives you an HTTPS URL pointing at `localhost:3939` works. Using [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/do-more-with-tunnels/trycloudflare/) (no account needed for a quick test):

```bash
cloudflared tunnel --url http://localhost:3939
```

It prints a URL like `https://random-words.trycloudflare.com`. Your MCP endpoint is that URL plus `/mcp`.

**3. Add it as a connector in ChatGPT.** In ChatGPT, go to Settings → Connectors → Advanced/Developer mode, add a new connector, and set:

- **URL:** `https://random-words.trycloudflare.com/mcp`
- **Authentication:** Bearer token, using the `MCP_HTTP_TOKEN` value from step 1

The tunnel URL changes every time you restart `cloudflared` (unless you set up a named tunnel), so you'll need to update it in ChatGPT after a restart. Keep the terminal running both `npm start` and `cloudflared` open while you want ChatGPT to have access; close them when you're done.

## Notes

- `.env` and `.managebac/` (your saved session) are git-ignored — never commit them.
- If you edit the code or re-login, restart your MCP client so it picks up the new process.
- If ManageBac locks your account, stop retrying automatic login and use `npm run login` (manual) instead.

## Troubleshooting

If deadlines or GPA look wrong, use the debug tools to see what the scraper is finding:

```text
managebac_list_links({ "match": "task" })
managebac_debug_snapshot({ "path": "/student/tasks_and_deadlines?view=upcoming" })
```

## Optional: automatic password login

Off by default (manual login is safer). To enable, set in `.env`:

```env
MANAGEBAC_LOGIN_MODE=password
MANAGEBAC_EMAIL=your.email@example.com
MANAGEBAC_PASSWORD=your-password
```
