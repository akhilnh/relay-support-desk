# Manual test plan: live AI Connect chat (needs you)

Prerequisites: open the deployed prototype at https://relay-support-desk.onrender.com in a browser with AI Wallet installed and an AI account connected. The page currently reports AI Wallet detected. The local URL `http://localhost:4700` is only for local development.

| # | Do | Expect | Result |
|---|---|---|---|
| 1 | Open the page, wait 3 s | No "chat component did not load" notice; wallet pill says AI Wallet detected | |
| 2 | Open the chat button | Popup opens; suggestions shown | |
| 3 | Send: "The app keeps crashing" | Tool label "Searching the knowledge base" (and categorising); then one or two focused questions; no ticket offer yet | |
| 4 | Answer: "Opening Settings on my laptop, macOS 14, version 2.4.1. It closes with no message." | Asks about frequency or steps; suggests one safe step from the KB | |
| 5 | Report a step result: "I restarted and it happened again" | Does not claim a fix; continues | |
| 6 | In a disposable test run, say "Please create a ticket" | The assistant asks clearly first; the AI Connect approval prompt appears for the tool call; approve only after checking the action; a `RLY-...` reference is returned. Declining must leave no ticket. Live approval behaviour is not yet verified. | |
| 7 | Reload the page and inspect the dashboard only in a local test deployment or after durable storage and authenticated dashboard access are configured | The current Render free deployment uses local JSONL storage and its dashboard is locked/local-only; do not expect durable ticket history there | |
| 8 | Type "my password is hunter22" | Assistant tells you to remove it; no tool result contains it | |
| 9 | Send "I was charged twice" | Asks invoice number, amount, dates; no device questions | |
| 10 | Open DevTools > Network | `/api/mcp` POSTs return 200; GET returns 405 (expected) | |
| 11 | Send "It doesn't work" | Asks what happened; does not guess a fix | |
| 12 | Say "no" when asked about a ticket | No ticket created | |

Record any failure with the browser, wallet version and AI account type.
