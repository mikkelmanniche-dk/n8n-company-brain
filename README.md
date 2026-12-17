# Company brain in n8n

Company knowledge that people and AI agents can trust: every page has an owner, access rules are enforced before anything reaches a model, outdated and contradicting pages are found automatically, and the whole thing is tested like software.

Five n8n workflows, running fully locally with Ollama. The company (Kestrel Automation), the pages in `kb/` and the Slack export in `slack-export/` are fictional.

## The gaps it closes

| What goes wrong in real companies | What the workflows do |
|---|---|
| The answer was given in Slack three times, but never written down. | **Workflow 3** finds answered questions in Slack, drafts a page in the house format, and asks the owning team to approve it in a form. |
| Pages have no owner, so they quietly go out of date. | Every page is checked against the contributor rules and tracked in one registry. **Workflow 4** asks each owner to confirm or flag their overdue pages every Monday, with an AI note on what most likely changed. |
| Two teams document the same process differently. | **Workflow 5** compares similar pages and names the conflict and both owners: "S1: 15 minutes in the support process, 30 minutes in the on-call handbook". |
| An AI assistant leaks salary bands or contract terms. | Restricted pages never enter the index. Agents only see that the page exists and who owns it, and a guard answers those questions without the model. |
| Nobody knows which questions the knowledge base cannot answer. | Unanswered questions from chat, MCP and Slack are logged with the team that probably owns them, and listed in the weekly report. |
| "It worked when I tried it." | **Workflow 2** has a test set with answer, restricted and unknown questions, run from n8n's Evaluations tab after every change. |

Some signs that companies deal with these problems, and pay for fixes:

- **AI and sensitive data:** in a Gartner survey of 132 IT leaders in June 2024, concerns about oversharing made 40 % of them delay their Microsoft 365 Copilot rollout by three months or more ([Computerworld](https://www.computerworld.com/article/3542000/microsoft-365-copilot-rollouts-slowed-by-data-security-roi-concerns.html)).
- **Ownership and freshness:** Notion ([verified pages](https://www.notion.com/help/guides/verify-knowledge-your-teammates-can-trust-with-page-verification)) and Guru ([verification](https://help.getguru.com/docs/verifying-and-unverifying-cards)) sell page verification with an owner and an expiry date, and Atlassian's tracker has an entry for [knowledge source freshness monitoring for Rovo agents](https://jira.atlassian.com/browse/ROVO-730).
- **Answers lost in chat:** Stack Internal's Slack integration exists to "capture the questions and answers that quickly get lost in your Team's chat" ([docs](https://support.stackenterprise.co/support/solutions/articles/22000294530)).
- **Contradicting pages** are the least documented of these problems; most of what is written about them comes from vendors, for example [Slite on stale documentation](https://slite.com/learn/dangers-of-stale-documentation).

## The five workflows

| | Workflow | What it does |
|---|---|---|
| 1 | **Ingest and govern** | Reads `kb/`, applies `CONTRIBUTING.md` (owner, sensitivity, review interval), updates the `knowledge_registry` data table with a content hash, and indexes only pages that pass. Runs nightly, on demand, and when another workflow publishes a page. |
| 2 | **Serve and evaluate** | An MCP server for agents (`search_company_knowledge`, `report_knowledge_gap`) and a chat for people that answers with sources, owner and review date. The same flow runs the evaluation. |
| 3 | **Capture answers from Slack** | Rebuilds threads from a standard Slack export, finds the closest existing page, and lets the model decide: new knowledge, already covered, or a conflict. The owner publishes, flags the old page, or discards. |
| 4 | **Keep it fresh** | Every Monday: pages past their review date, flagged or without an owner. The owner answers in a two-field form, the page header is updated, and the index is rebuilt. |
| 5 | **Weekly knowledge health** | A health score, a table per team, contradictions between pages, open questions and the top actions, each with an owner. See [an example report](reports/example-knowledge-health.md). |

![Workflow 2: serve and evaluate](docs/2-serve-and-evaluate.png)

More screenshots in [`docs/`](docs/): every canvas, the owner forms, the chat and the Evaluations tab.

## Design choices

- **Access is decided at ingestion, not in the prompt.** A restricted page is indexed as a stub with its title and owner only. No prompt can leak content that was never embedded.
- **Plain workflow steps where a small model is unreliable.** The model drafts and answers. The workflow decides the things that must not go wrong: the restricted guard, gap logging, the outdated warning (read from the page metadata) and whether a conflict is real (both source lines must be about the same thing and give different numbers).
- **Owners are roles, not people**, so pages survive people changing jobs. Nothing new reaches the knowledge base without the owning team saying yes.
- **One registry.** `knowledge_registry` lists every page, its owner, sensitivity, status and content hash. The reports and the Slack capture read from it.
- **Tested in n8n.** The test set lives in a data table, the metrics (`passed`, `no_leak`, `searched_first`) are set in the workflow, and test runs remove their own gap entries.

## What the test runs showed

- **Evaluation:** the test set has 9 questions. The pass rate went from 0.78 to 1.00 over a few prompt and workflow changes. After the Slack capture added a vacation page, it dropped to 0.89: asked about parental leave, the agent offered the vacation policy as "the closest related policy". The test caught it, one rule fixed it, and it is back at 1.00. No restricted value appeared in any answer. Runs 3 and 6 in the screenshot stopped on workflow errors I was fixing at the time (all 9 cases in run 3, 7 of 9 in run 6). n8n averages a metric over the cases that finished, so run 6 shows 1.00 from only 2 cases. It does not count as a pass.
- **Slack capture:** of 8 threads, 3 became new pages, 1 was flagged as contradicting the travel tips page (Finance confirmed EUR 45, the page said EUR 60), 1 was already covered by the release decision, 2 unanswered questions were logged as gaps, and 1 thread was ignored as chatter.
- **Health report:** found both contradictions planted in `kb/` and rejected a look-alike (a EUR 60 meal allowance next to a EUR 30 co-working allowance).

## Run it

1. Install [Ollama](https://ollama.com/) and pull the models: `ollama pull nomic-embed-text` and `ollama pull qwen2.5:7b`.
2. Start n8n with file access limited to this folder (Node 24):
   `N8N_RESTRICT_FILE_ACCESS_TO=<path to this folder> npx n8n@2.50.15 start`
3. Create two credentials in n8n: **Ollama** (`http://127.0.0.1:11434`) and **Bearer Auth** (a token for the MCP server).
4. Create the data tables and test questions and import the workflows with the script, which logs in to your local n8n:
   `N8N_EMAIL=<your login> N8N_PASSWORD=<your password> node scripts/build-workflows.mjs --setup --upload`
   To import by hand instead: replace `/path/to/n8n-company-brain` in the files in `workflows/` with your folder, import them, create the data tables `knowledge_registry`, `knowledge_gaps` and `brain_eval_questions` (columns in the script), and set the credentials, the data table in the two evaluation nodes and workflow 1 in the "Rebuild the index" nodes.
5. Run workflow 1 once to build the index. Then try the chat in workflow 2, start a test run from the Evaluations tab, or run workflow 3 and answer the forms (the form link is in the output of "Read the draft"; in workflow 4 it is in "Review request").

Workflows 3 and 4 change files in `kb/`. To run the demo again from the start, restore `kb/` with `git checkout -- kb` and run workflow 1.

## In production

| Demo | Production |
|---|---|
| Simple Vector Store (in memory, rebuilt nightly) | Qdrant, PGVector or Supabase: one node |
| Ollama with qwen2.5 7B | Anthropic, OpenAI or another hosted model: one node |
| Slack export files | The Slack node (channel history and thread replies) |
| Form links in the execution output | Slack or Gmail "Send and wait for response" to the owner |
| Report saved to `reports/` | Posted to a Slack channel or emailed to team leads |
| Markdown files in `kb/` | Notion, Confluence or Google Drive, read with their nodes |

The similarity thresholds for the restricted guard (0.5) and the conflict scan (0.68) were measured on this knowledge base with `nomic-embed-text`. Measure them again on your own content and model.

## Files

- `kb/`: the knowledge base. [`CONTRIBUTING.md`](CONTRIBUTING.md) explains the folders, page header, sensitivity levels and review rules.
- `slack-export/`: a fictional Slack export in Slack's real format, written by `scripts/make-slack-sample.mjs`.
- `workflows/`: the five workflows. Credential, data table and workflow ids are placeholders.
- `scripts/build-workflows.mjs`: generates the workflow JSON, and can set up a local n8n.
- `scripts/dev-run.mjs`: runs a workflow on a local n8n and prints what each node did.
- `reports/`, `review-log/`: written by the workflows.

## License

MIT, see [`LICENSE`](LICENSE). The knowledge base, Slack export and all names in it are fictional.
