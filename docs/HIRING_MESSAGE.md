# Message to the TensorPass hiring team

**Subject:** Relay, a support-desk prototype built on AI Connect (Support Specialist application)

Hello,

Thank you for shortlisting me for the Support Specialist role. Since the job is about reproducing a problem step by step before it goes to engineers, I built a small prototype around that workflow using AI Connect.

**Relay** is an independent project, not a TensorPass product and not a contribution to your repository. It uses the `<aiconnect-chat>` Web Component and its own MCP server with five tools: knowledge-base search, issue categorisation, report structuring, ticket creation and recurring-issue summaries. A vague message such as "the app keeps crashing" leads to focused follow-up questions, a knowledge-base search, one safe troubleshooting step at a time, and a report that separates expected from actual behaviour, lists the environment and numbered steps, and labels every detail as customer-reported and unverified. A ticket is created only when the customer asks for one.

What it shows about how I work:
- **Customer support:** one or two questions at a time, no promises of fixes, and billing questions that ask for invoice details instead of device details.
- **Troubleshooting and investigation:** KB-first guidance, results taken from the customer and never assumed, and an extra question for intermittent problems (what differs when it works versus fails).
- **Documentation:** a sample help centre of 14 articles, each with safe steps, what to collect and when to escalate.
- **Engineering escalation:** a concise engineer summary and a ticket reference, plus category and recurring-issue tracking that mirrors the monthly "what users ask most" report in the job description.
- **Privacy:** passwords, codes, keys, tokens, card numbers and security codes are detected and rejected. I describe this as best-effort pattern matching, not complete protection.

Verification, stated plainly: 45 automated tests pass (one more is skipped), and 60 browser checks pass in headless Chromium. Both ran in a build environment that could not reach the npm registry or the jsDelivr CDN. So the official MCP SDK client test is written but has not been run, and I have not yet run the live chat with AI Wallet. The MCP endpoint is a small hand-written implementation covering the 2025 protocol revisions; the README lists exactly what is and is not supported. The project was built with AI assistance (Perplexity), which the README discloses.

Repository: <add your repository link here>

I work from <your time zone>. I would be glad to walk you through it.

Best regards,
Akhil
GitHub: akhilnh
