---
title: Connect an AI app over MCP
summary: Let an AI app you choose use your tabs, pages and notes, with the access you grant, or add MCP servers to Lima.
---
Lima has no built-in AI. If you use an AI app such as Claude or Cursor, you can let it work with your browser over MCP (the Model Context Protocol). Nothing connects until you turn it on, and the app gets only what you allow.

## Let an app connect to Lima
1. Open Settings → **Integrations**.
2. Turn on **Let apps connect to Lima**.
3. Open **Connect an app** and choose **Copy Configuration**.
4. Paste that configuration into the AI app's MCP settings, then restart the app if it asks.

The app appears in the list once it connects, with **Connected now** or when it was last used.

## Allow what it asks for
The first time an app wants a new kind of access, Lima asks you in a small sheet, for example to read the page you're on. Choose:
- **Allow Once** for just this request;
- **Allow for This Site** (or this note folder) to cover the same kind of request there;
- **Don't Allow** to refuse. Closing the sheet refuses too.

Built-in utilities, like the calculator, are allowed without asking. Closing more than a few tabs or editing several notes at once always shows a preview first.

Some things no app can ever have, whatever it asks: your **passwords**, **cookies**, **private windows**, **shell commands**, Lima's **settings** and **updates**.

## See what it did, and undo it
Open the app in Settings → Integrations and expand **Activity** to see each call from the last 30 days: when, which tool, on what, and whether it worked. Choose **Undo** next to a change that can be reversed, such as tabs it moved or a note it edited.

## Take access away
- **Revoke one grant:** Settings → Privacy & Security → **App access** lists every grant, each with **Revoke**.
- **Turn an app off:** switch it off in Settings → Integrations. Its live sessions end at once and its grants are removed.
- **Turn it all off:** switch off **Let apps connect to Lima**.

## Add an MCP server to Lima
Lima can also use tools from MCP servers, such as a service's official server.

1. Open Settings → Integrations → **MCP Connections** → **Add MCP Connection**.
2. Paste the server's address (Remote HTTP), or choose **Local program** for a server that runs on your Mac.
3. Choose **Add Connection**, then **Connect**.

Each of the server's tools then appears in ⌘K as a plain form. Fill it in and press Return; the result offers Copy and Save to Notebook. The server receives only what you put in the form. Add only servers you trust.
