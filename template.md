---
title: "Everyday Masterpiece"
description: "Collage a daily paint-by-numbers picture with torn scraps of open-licence museum art, and keep each day as a postcard."
thumbnail: "template.svg"
version: v1
format: v2
---

# Everyday Masterpiece

This file is the manifest for the **Everyday Masterpiece** template (slug:
`everyday-masterpiece`). It is the one document a future agent reads to understand,
present, and adapt this template. If you are an agent in a workspace that was
created from this template, this file is your script: read all of it, then
follow "How to adapt it" below.

## What it is

Collage a daily paint-by-numbers picture with torn scraps of open-licence museum art, and keep each day as a postcard.

Everyday Masterpiece is a small daily art ritual. Each day everyone gets the same
blocky paint-by-numbers outline (a cat on a cushion, a teapot, a sailboat, a vase of
flowers, a face in profile, a slice of cake, chosen from the date). The user fills its
numbered spaces by dragging in pictures from a 100-picture gallery of open-licence
museum art, colour-matched to the outline and filterable by kind (landscapes, people,
animals, flowers, objects, textiles, patterns), then drags from a piece's edge to tear
it past the lines. When they are happy they make a postcard: the front is the collage,
the back lists only the artworks still visible in it, each linked to its museum page
and full museum record, with a stamp and a postmark. Every postcard lands in a month
calendar on the home screen, and can be saved as a PNG or shared. The whole thing has a
warm-white, hand-drawn look with self-hosted fonts (Besley, Atkinson Hyperlegible), and
a library of 668 museum pictures ships with it, so it works the moment it boots, with
no accounts, keys or internet needed.

## How it works

The snapshot includes these paths (each is a repo-root-relative path copied
from the original agent onto a clean default-workspace-template base):

- `system/apps/collage_table/`
- `system/supervisord.conf.d/collage-table.conf`
- `data/.apps/collage-table/images` (data, explicitly opted in)
- `data/.apps/collage-table/pool.json` (data, explicitly opted in)
- `data/.apps/collage-table/scores.json` (data, explicitly opted in)
- `data/.apps/collage-table/searches.json` (data, explicitly opted in)

- `system/apps/collage_table/` is the app (internal name `collage-table`, shown as
  "Everyday Masterpiece"): a Flask backend (`runner.py`) that serves the page, the
  gallery, drafts and postcards; the frontend (`assets/`: `app.js` for the home,
  calendar and collage table, `postcard.js` for both sides of the postcard,
  `templates.js` for the six hand-drawn outlines, `daily.js` for the eight drawn scenes and picking the day's outline from all 14);
  the self-hosted font files; the app icon; and the museum picture gatherer
  `collage-table-curate` (`curate.py`). Its tests sit beside the code.
- `system/supervisord.conf.d/collage-table.conf` is its supervisord program,
  `collage-table`: it syncs the app's own venv, registers the app with
  `forward_port.py` at `http://localhost:8081`, and runs the server on port 8081
  (`COLLAGE_TABLE_PORT` overrides it). The shell stops it a minute after its last
  window closes and starts it again on the next visit.
- `data/.apps/collage-table/images` is the shipped picture library: 668 open-licence
  museum pictures, each a 1600px JPEG next to the museum's own record JSON, from six
  open archives (the Met, the Art Institute of Chicago, the Cleveland Museum of Art,
  SMK, the Rijksmuseum and the Wellcome Collection).
- `data/.apps/collage-table/pool.json` is the curated pool the gallery draws its 100
  pictures from (each picture's kind, colours and source link).
- `data/.apps/collage-table/scores.json` and `searches.json` are the gatherer's
  memory -- each picture's sharpness verdict and each museum search made -- so a rerun
  of `collage-table-curate` skips work already done.

At runtime the browser asks the backend for a gallery, places and tears pictures on
the outline client-side, and saves each day's draft as it goes
(`data/.apps/collage-table/drafts/`). Making a postcard renders both sides in the
browser and stores them with their artwork list under
`data/.apps/collage-table/postcards/`. All state lives under `DATA_DIR`
(`COLLAGE_TABLE_DATA_DIR`, default `data/.apps/collage-table`).
`collage-table-curate [--source met|aic|cma|smk|rijks|wellcome ...] [--per-kind N]`,
run from the app's venv, searches the archives for more pictures, keeps only sharp
enough ones and rewrites `pool.json`; it needs internet but no keys.

Left out on purpose: the original user's postcards, drafts and gallery trays
(`data/.apps/collage-table/postcards`, `drafts`, `trays`), which are personal. A new
workspace starts with an empty calendar that fills as postcards are made.

## Recipe

This template is version `v1`. It is not a fork of the
workspace it came from -- it is DERIVED from it by a recipe: include these
paths, leave these out, apply these published-version rules. An update re-runs
the recipe against the current workspace and publishes the result as the next
version, so anything excluded stays excluded even though it still exists in the
source workspace.

The recipe is machine-read, so it lives in the sibling
[`template.toml`](template.toml) -- its `[recipe]` table -- along with
the structured requirements and the environment this template needs
installed. That file is authoritative for all of it; this one holds the prose.

## Requirements

Everything the adopting agent must deal with before this template is really
theirs. Two kinds of entry, handled at different times:

- **Activation** -- what must be SET UP before anything runs, in the
  machine-readable `requires_` forms below. The adopting agent acts on these
  ITSELF, first, before asking anything.
- **Adaptation** -- what must be DECIDED or REWIRED, in prose. Worked through
  interactively with the user, after activation.


No requirements -- runs as published, with no external permissions or secrets.

## Environment

What this template needs INSTALLED, beyond what the template already has.
Declared in `template.toml`'s `[environment]` table; an adopting agent
converges it at ITS OWN pinned apt snapshot timestamp, so package versions come
out consistent with the rest of that agent's environment rather than frozen to
whatever this publisher happened to have.

Nothing extra -- runs on the stock workspace environment.

## How to adapt it

Instructions for the NEXT agent -- the one adapting this template into a
new agent. This is the `use-template` skill's template path; in short:

1. Read this entire file first, especially "Requirements" below. It holds two
   kinds of entry and they are handled at different times: the machine-readable
   `requires_` lines are ACTIVATION (set them up before anything runs), and
   the prose bullets are ADAPTATION (decide or rewire them afterwards).
2. Present the template to the user in plain, non-technical language: what
   it is, what it does, and what it needs from them (name the activation
   requirements).
3. Ask whether they want to use the same connectors (e.g. their own Slack).
   If YES: ACTIVATE FIRST -- initiate every `requires_permission` line NOW
   via a latchkey permission request (see the `connect-external-service` skill; the request
   opens the approval/login flow in the Imbue Studio app), wire up any
   `requires_secret` values, start the services, and get the app showing
   THE USER'S OWN DATA. Done for a data-backed app means the user can open it
   and see their own data -- NOT that a service starts or an endpoint returns
   200. Then tell them it is live and to take a look.
4. Only AFTER that (or immediately, if they chose different connectors -- the
   swap is then the first adaptation) ask: "How do you want to adapt it?"
5. Work through each requirement interactively, one at a time. Translate each
   into plain language, ask for a decision only when you genuinely need one,
   and resolve the obvious ones yourself.
6. When done, append a dated entry to "Adaptation history" below (never
   rewrite earlier entries) and commit.

## Publication history

This template's changelog: what each published version changed. The PUBLISHER
appends one entry per version (newest last); earlier entries are never rewritten.
This is distinct from "Adaptation history" below, which is the ADOPTERS' log.

### v1 (2026-12-12) -- first version: the Everyday Masterpiece app with its 668-picture open-licence museum library

## Adaptation history

Each agent that adapts this template appends one dated entry below. Earlier
entries are never rewritten.
