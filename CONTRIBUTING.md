# Contributing to the company brain

This guide is for everyone who writes or owns a page in `kb/`. It is short on purpose. The workflows in this repo enforce most of it automatically.

## 1. Where a page goes

| Folder | What belongs there |
|---|---|
| `handbook/` | How the company works, for everyone |
| `finance/`, `sales/`, `support/`, `product/`, `people/`, `legal/`, `it/` | One folder per team. The team owns what is in it. |
| `decisions/` | One page per decision: what was decided, why, and what was rejected |

One topic, one page. If a page already covers it, improve that page instead of writing a new one.

## 2. Every page starts with this header

```yaml
---
title: Expense policy              # what people search for
team: Finance                      # one of the folders above
owner_role: Finance Operations Lead  # a role, not a person, so it survives people changing jobs
owner_contact: finance-owner@example.com
sensitivity: internal              # public | internal | restricted
doc_type: policy                   # policy | how-to | reference | decision
last_reviewed: 2026-04-02          # the owner updates this when they confirm the page is correct
review_every_days: 90              # policy 90, how-to 90, reference 180, decision 365
tags: [expenses, travel]
---
```

A page without `owner_role`, `owner_contact` or `sensitivity` is **not indexed**. The ingestion workflow lists it as "needs an owner" instead, and the weekly report asks for an owner.

Two fields are added by the workflows, not by you: `source` (where a page captured from Slack came from) and `needs_update` with `review_note` (when an owner or a Slack thread has flagged the page).

## 3. Sensitivity decides who can read it

| Level | People | AI agents |
|---|---|---|
| `public` | Everyone, also outside the company | Yes |
| `internal` | Everyone in the company | Yes |
| `restricted` | Only the owning team and leadership | **Never the content.** Only the title and owner are indexed, so agents can say who to ask. Questions about a restricted page are answered by the workflow with the owner's name and never reach the model. |

When in doubt, choose `restricted` and ask the owner of the team.

## 4. Writing rules

- Start with the answer. The first lines should answer the question most people come with.
- Use lists for rules and numbered steps for processes.
- Write dates as YYYY-MM-DD and amounts with the currency.
- Link to the source of truth instead of copying it (for example the public pricing page).
- Never write secrets (passwords, API keys) or customer personal data in `kb/`.

## 5. Keeping it fresh

The freshness workflow runs every Monday. When a page is older than its `review_every_days`, the owner gets a review request with an AI-written summary of what may be outdated. The owner answers in a short form:

- **Still correct**: `last_reviewed` is set to today.
- **Needs an update**: the page is marked `needs_update: true` with the owner's note, and stays in the index with a warning until it is fixed.

Every answer is written to `review-log/`.

## 6. Knowledge from Slack

Answers given in a team channel (`#ask-finance`, `#ask-it`, `#ask-people`) are picked up by the Slack capture workflow. The channel purpose says which team answers there ("Answered by Finance"). The owning team gets a draft page and decides:

- **Publish as a new page**: the page gets the normal header, `sensitivity: internal` and a `source` line pointing to the thread.
- **Flag the existing page for an update**: when the thread contradicts a page, that page is marked `needs_update` with a note.
- **Discard**: nothing changes.

Nothing from Slack reaches the knowledge base without the owning team saying yes.

## 7. Questions nobody could answer

When the chat or an agent cannot find an answer, or a question in Slack gets no reply, it is logged with the team that probably owns the topic. The weekly report lists them per team. Writing that page is usually the most useful thing an owner can do that week.
