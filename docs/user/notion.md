# Notion

Connect Notion to attach page contents as context for an agent.

## Connect

Notion signs in through an OAuth connection you create. At [notion.so/profile/integrations](https://www.notion.so/profile/integrations), make a new connection, choose **OAuth**, and register `http://localhost:47833/callback` as its redirect URI.

In **Settings > Integrations > Notion** on web or desktop, enter the connection's client ID and client secret, choose **Connect Notion**, open the sign-in link, and select the workspace and pages to share. The environment saves the credentials once sign-in succeeds, so reconnecting later needs only **Connect Notion**. The secret stays on the environment. Every client connected to that environment can attach those pages. Mobile uses the environment's existing connection.

To use a different connection, disconnect and enter its client ID and secret. A headless server can instead set `T3CODE_NOTION_CLIENT_ID` and `T3CODE_NOTION_CLIENT_SECRET`; credentials saved from Settings take precedence.

If you approve from another device, Notion redirects to a page that may not load. Copy its full address into **Approving from another device?** in the Notion settings to finish sign-in.

## Approve from another device

The server can receive approval directly from a browser on another device when it has a stable HTTPS address reachable from that device. Register `https://YOUR-SERVER/oauth/notion/callback` on your Notion OAuth app, set `T3CODE_NOTION_REDIRECT_URI` to that exact URL on the server, and restart it. The browser must reach this callback on the environment itself, without a proxy login prompt; a client-only URL such as app.t3.codes or a relay address that does not forward the callback will not work. T3 Code does not register URLs or create a tunnel automatically.

Without this setting, approval uses the existing local callback. If that page cannot load on another device, copy its full address back into the sign-in settings.

## Attach pages

- Paste a `notion.so`, `notion.com`, or `notion.site` page link into the composer on web or desktop. A readable page becomes a chip. A page that isn't shared with your connection becomes a broken-link chip, and a notice offers **Open in Notion**: add the connection from the page's **•••** menu → **Connections**, then choose **Retry** on the notice or the chip.
- A link to a comment (**Copy link to comment** in Notion) also brings the comment thread it points at, as long as the thread is unresolved and your connection has the **Read comments** capability. Without it, you get the page alone.
- A database link copied while a row is open in a side peek attaches that row, not the database.
- Choose **Notion page** from the paperclip picker, then search by title or paste a page link.
- Type `#` and choose the **Notion** tab, which appears once connected.
- Run **Attach Notion page** from the command palette on web or desktop.
- On mobile, choose **Notion page** from the composer's **+** menu.

A database link (one ending in `?v=…`) attaches the database's title and its 100 most recently edited rows, each with its link and select, status, and multi-select values. Attach a row's link to give the agent that row's page.

T3 Code captures the title, source link, and page Markdown when you attach it. Later edits in Notion do not change sent messages. Large or inaccessible portions of pages can be incomplete; the captured content says when Notion reports truncation or the snapshot reaches its size limit. Embedded media stays as links. Remove a chip to remove it from your draft, or open it to inspect the captured contents.

## Link a page to a thread

A linked page stays with the thread and all of its chat tabs, so you can see which page the work is for. A thread links one page at a time.

- On web and desktop, choose **Link > Notion page…** from the thread's menu (the sidebar row or the chat header title), or run **Link Notion page** from the command palette, or use **+** on the thread details panel's **Links** section.
- On mobile, choose **Link > Link Notion page** from the chat tab menu, or from **Link** beside **New tab** when the thread has one tab.

On web and desktop, the thread details panel's **Links** section shows the page's title; on mobile a chip sits beside the tab switcher. Tap or click it to open the page in Notion, change it, or unlink it. The title is copied when you link and doesn't follow later renames. Connections without permission to change threads see the link but can only open it.

### Wake the agent when it changes

Choose **Watch for changes** from the linked page's menu, or ask the agent to watch it. T3 Code reads it every five minutes and sends the agent a message saying what changed: that the page was edited. Changes that land while the agent is working arrive together when it finishes. An eye marks a watched link. The server does the watching, so it continues with every client closed. Watching stops when you choose **Stop watching**, unlink or change the link, or archive the thread, and after 20 updates.

## Turn off or disconnect

To stop Notion setup prompts and automatic link attachments, turn off **Enable Notion integration** under **Settings > Integrations > Notion**. Notion links stay as links, and Notion attachment actions are hidden on web, desktop, and mobile for that environment. Your connected account and pages already attached are kept. Turn the setting back on to use Notion again without reconnecting.

Choose **Disconnect** in the Notion settings to revoke and remove the environment's credential. Previously attached snapshots remain in their messages.
