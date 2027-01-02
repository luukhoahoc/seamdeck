# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Developers and reviewers who hand tracker items to coding agents and follow them in a browser or an editor side panel. The maintainer is the first user; open-source users come second.

## Product Purpose

Keep the reason behind the code next to the files and issues it belongs to, so a later task reads the right few lines instead of searching the whole repository. It also shows the tracker's issues, merge requests and pipelines in the same place.

Success: an agent can find the right evidence before reading a large part of the repository. It can propose a record without interrupting the user; only evidence checked by a maintainer belongs in verified context.

## Positioning

A memory of "why", tied to files and issues and built partly from git history. An agent asks about a file or a route between two places and gets a bounded answer.

The published 0.10.1 release uses the legacy ledger; the preview is not yet accepted for installation.

## Operating Context

- Work starts from a tracker item and ends in a merge request. The tracker owns issue state.
- Surfaces: a command line, an MCP server, and panels inside editor and agent hosts, some of them read-only.
- People find the right view and inspect what was recorded without losing their place.

## Capabilities and Constraints

- Agent answers have a size limit and say how to see more.
- Recording nothing after a task is a normal result.
- A failed read is shown as a failure.
- Read-only hosts stay read-only.
- The same workflow works without a mouse.

## Evidence on Hand

- `test/cochange.py`: replay of one repository's merge history.
- `fixtures/insight-demo/`: demo data in the 0.10.1 format.
- No testimonials, user counts or adoption figures exist. Do not invent them.

## Product Principles

1. The person is never asked to review bookkeeping.
2. An agent reads little and reads the right part.
3. Record only what the code cannot say for itself. Recording nothing is normal.
4. A failed read never looks like an empty list, and a read-only host never writes.
