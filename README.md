<!--- SPDX-FileCopyrightText: 2025 Tim Hegemann <hegemann@informatik.uni-wuerzburg.de>
      SPDX-License-Identifier: CC-BY-SA-4.0
--->
NarratiViz ILP
==============

> This is a copy of NarratiViz extended with **exact crossing minimization**: every
> `.master` file is first reordered with the Gurobi ILP solver from
> `revisiting_ilps_code` (`storyline_sl`) and only then passed to the wiggle
> optimization and drawn.  `server/bin/storyline_sl` is a compiled copy of that solver;
> its source code is not part of this folder.
>
> **Run it**
>
> ```
> npm run build      # once, or after changing src/
> npm run serve      # http://127.0.0.1:8771/
> ```
>
> `npm run serve` starts `server/ilp-server.js`, which serves `build/` and the
> `/api/optimize` endpoint.  On Windows it runs the Linux solver binary through WSL
> (Gurobi and its license must be set up inside WSL); on Linux it runs it directly.
> Environment variables: `PORT` (default 8771), `SOLVER_PATH` (default
> `server/bin/storyline_sl`), `WSL_DISTRO`,
> `WORK_DIR` (default OS temp dir), `KEEP_TMP=1` (keep the solver's working files),
> `GUROBI_HOME` (default `/opt/gurobi1303/linux64`, used for `gurobi_cl`, see below).
>
> For development use `npm start` (webpack dev server) together with `npm run serve`;
> `/api` requests are proxied to the backend.
>
> **Pipeline** (`server/masterSl.js`): `.master` → `.sl` (same rules as `master2sl.js`:
> layers with < 2 characters and repeated layers are not sent to the solver) →
> `storyline_sl <file>.sl --result-to-sl <options>` → optimized orderings written back
> into the original `.master` text (comments, titles and active lists are kept) →
> parsed and drawn as usual.  Solver options (formulation, symmetry breaking,
> rounding, start heuristic, time limit, seed) are chosen on the start page and
> remembered in the browser.
>
> **While the solver runs**: a loaded storyline is shown immediately in its input order,
> and crossings are minimized in the background.  Above the drawing there is one bar and
> a slider position per solution found so far (input order first).  The drawing follows
> the best solution until you pick one yourself or start selecting a region; the solver
> can be stopped at any time and keeps what it has found.  All drawing settings can be
> changed meanwhile; the start page's "wiggle minimization" choice is only the initial
> one.  Layouts are computed in a web worker (`src/layout.worker.ts`), so the page stays
> responsive; a layout that takes long is abandoned when you ask for a different one.
>
> Each run is a job (`POST /api/jobs`, poll `GET /api/jobs/<id>?from=<n>`, stop with
> `DELETE /api/jobs/<id>`; jobs that are not polled for 90 s are stopped).  A `gurobi.env`
> with `SolFiles inter` in the job directory makes Gurobi write every new incumbent
> to `inter_<n>.sol`; the server decodes the `ord_t_a_b` variables of each into a
> `.master` file (same rule as `storylines::getResult`).
> Crossing counts shown are recounted from the orderings: for some heuristic
> incumbents Gurobi's objective overstates the true count by one or two.
>
> **Optimize a selection** (`server/window.js`, `POST /api/selection-jobs`): select
> characters/interactions with the box or lasso; the layers under the drawn regions form
> the selection's *span* (shown as a light band).  Once the solver has finished or was
> stopped, "optimize selection" re-solves only the span plus a margin of layers on each
> side of the solution being shown, keeping every other layer fixed, with crossings that
> involve a selected character inside the span weighted 1×/3×/10× or *strict* (a weight
> larger than all other crossing terms together, i.e. first the fewest selected
> crossings, then the fewest other ones).  Consecutive layers with the same groups are
> solved as one layer only if they are ordered equally, so the solver starts from exactly
> the layout being shown.
> The window is a separate linear-ordering ILP written as an LP file and solved with
> Gurobi's `gurobi_cl`, starting from the current layout (60 s limit); `storyline_sl`
> is not involved.  It is a job like the one above: every solution that improves the
> weighted objective can be browsed while it runs.  The bars then show the crossings the
> window can change, with those of the selection in orange.  Using an improvement adds
> it to the storyline's solutions; discarding returns to the layout it started from.
>
> **Change the order by hand** (`src/model/Reorder.ts`): drag a selected line or
> interaction up or down; the whole selection moves.  Lines can be grabbed where they
> move, i.e. inside the light band.  Pressing anywhere else, or with shift/alt/ctrl,
> changes the selection as usual.  A click selects the line (on the layers next to the
> pointer) or interaction under the pointer, unless it is part of the selection already.
> Clicking a line also opens a popup with the character's name, where the color of its
> line can be changed (kept until another file is loaded).  Selected characters move on all layers of the span, selected
> interactions on their own layer.  On the layer where the drag started, the selection goes
> where it is dropped.  On the other layers that take part it takes the places with the
> fewest crossings, but never moves against the drag; among equally good places it passes
> the same characters.  This is a dynamic program over these layers in the browser (no
> solver), exact unless parts of several groups move on the same layer.  Groups
> stay contiguous, so a character whose group is not selected completely only moves
> within its group.  While dragging, a preview and the change in crossings are shown;
> dropping adds a "manual edit" to the solutions and lays it out again.  Available when no
> solver is running.
>
> **Change positions by hand** (`src/model/Position.ts`): with "dragging changes" set to
> *position*, dragging the selection moves it up or down without changing the order.
> Groups move as a whole on all layers that take part and push their neighbours along,
> keeping the minimum gaps; everything else keeps its y-coordinate.  Close to a position
> that makes the grabbed line straight, or to the automatic one, it snaps to it.  The
> distances from the automatic positions are kept per layer and order: they apply to every
> solution in which the layer is ordered like this, and a layer with a new order is
> placed automatically.  "reset positions" undoes all of them.

NarratiViz
----------

Storyline visualizations show interactions between a given set of characters over time.
Each character is represented by an x-monotone curve.  A meeting among characters requires
the corresponding curves to form a continuous block.  Therefore, character curves may
have to cross each other.

NarratiViz is a tool designed to visualize storyline instances with fixed layer ordering.
See [this document](https://osf.io/ncasz) for details regarding the file format.
Our algorithms perform wiggle minimization, that is, finding y-coordinates for each
character line at each layer such that several quality metrics are optimized, and
create a visually pleasing geometric represantionen for layer transitions.


Host Your Own Instance
----------------------

NarratiViz is a React webapp written in TypeScript and provides a webpack build
script.  When building it yourself the only prerequisite is npm.

Download the repository and run

```
npm install
```

in order to download the required dependencies.

Then run
```
npm run build
```

to create a production build.

The resulting artifacts can be found in the `./build` directory.  You may host
these locally for testing for example using the python webserver:

```
cd ./build
python3 -m http.server
```


Publication
-----------

Most of the algorithms are described in

Alexander Dobler, Tim Hegemann, Martin Nöllenburg, and Alexander Wolff.  [Optimizing Wiggle in Storylines.](https://drops.dagstuhl.de/entities/document/10.4230/LIPIcs.GD.2025.39)  In International Symposium on Graph Drawing and Network Visualization (GD), Volume 357 of LIPIcs, pp. 39:1--39:17, 2025.


Contributors
------------

This library has been developed by the [algorithms and complexity group](https://www.informatik.uni-wuerzburg.de/algo/team/),
University of Würzburg, Germany.

For contact, you can write an email to ``hegemann *at* informatik *dot* uni-wuerzburg *dot* de``.


