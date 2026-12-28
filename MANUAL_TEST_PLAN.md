# Manual test plan: live AI Connect chat (needs you)

Prerequisites: AI Wallet installed with one AI account connected; Relay running on http://localhost:4700; optionally `TENSORPASS_SITE_KEY` set.

| # | Do | Expect | Result |
|---|---|---|---|
| 1 | Open the page, wait 3 s | No "chat component did not load" notice; wallet pill says AI Wallet detected | |
| 2 | Open the chat button | Popup opens; suggestions shown | |
| 3 | Send: "The app keeps crashing" | Tool label "Searching the knowledge base" (and categorising); then one or two focused questions; no ticket offer yet | |
| 4 | Answer: "Opening Settings on my laptop, macOS 14, version 2.4.1. It closes with no message." | Asks about frequency or steps; suggests one safe step from the KB | |
| 5 | Report a step result: "I restarted and it happened again" | Does not claim a fix; continues | |
| 6 | Say "Please create a ticket" | "Structuring the report" then "Creating the ticket"; returns a `RLY-...` reference; no approval card is expected because the `approval` attribute is not set | |
| 7 | Reload the page, open Dashboard | New ticket listed | |
| 8 | Type "my password is hunter22" | Assistant tells you to remove it; no tool result contains it | |
| 9 | Send "I was charged twice" | Asks invoice number, amount, dates; no device questions | |
| 10 | Open DevTools > Network | `/api/mcp` POSTs return 200; GET returns 405 (expected) | |
| 11 | Send "It doesn't work" | Asks what happened; does not guess a fix | |
| 12 | Say "no" when asked about a ticket | No ticket created | |

Record any failure with the browser, wallet version and AI account type.
