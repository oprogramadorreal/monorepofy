# Change this plugin

There's no build step and nothing to install. Orca runs these files as they are.

## Set it up

1. Clone this repository.
2. In Orca, open **Settings → Plugins → ⋯ → Development folders…**, add the folder, then review and enable the plugin.

From now on Orca runs your folder, and what you save is live. If you also installed the plugin from GitHub, disable that one, so you don't have two.

## Make a change

| To change | Edit |
| --- | --- |
| What the panel looks like | [src/panel.tsx](src/panel.tsx), [src/repositories.tsx](src/repositories.tsx) for its second tab, [src/reviews.tsx](src/reviews.tsx) for its third, and [src/group.tsx](src/group.tsx) for what it says about a group |
| When repositories in a group belong together | [src/groups.mjs](src/groups.mjs) |
| What the panel, the review and the agents' tools say about the work | [src/view.mjs](src/view.mjs) |
| What counts as one change, and what's in the way of a merge | [src/changes.mjs](src/changes.mjs) |
| What the second tab says about each repository | [src/rows.mjs](src/rows.mjs) |
| What its buttons do, and when they leave a repository alone | [src/actions.mjs](src/actions.mjs) and [src/standing.mjs](src/standing.mjs) |
| What an agent is asked to say about a pull | [src/summary.mjs](src/summary.mjs) |
| What waits for somebody's review, what's one change there, and what the panel and the notification say about it | [src/requests.mjs](src/requests.mjs) |
| What an agent is asked to do in a review | [src/reviewing.mjs](src/reviewing.mjs) |
| The review tab | [src/review](src/review) for the page, and [src/review.mjs](src/review.mjs) for what's in it |
| What agents are told, and their tools | [src/server.mjs](src/server.mjs), and [src/report.mjs](src/report.mjs) for the answers |

A few rules hold it together:

- **Only look, until a person presses a button.** Fetching, pulling, going to another branch and getting the commits of a pull request are in [src/actions.mjs](src/actions.mjs), and nothing else in here changes a repository. Agents have no tool for it. Commits, pushes and pull requests are Orca's job and the agents', and nothing in here changes GitHub.
- **Only start an agent when a person asks for one.** It costs them money, and it sends their code to the company behind it. So the button says what it does, and nobody else decides which agent that is.
- **Only interrupt somebody when it's for them.** One change is one notification, however many pull requests it has, and nobody hears about the same request twice.
- **Never lose anything.** No merges, rebases, stashes or force, and nothing gets deleted, whatever somebody's Git settings say. When there's a doubt, a repository stays as it is, and the panel says why.
- **Never sound more certain than you are.** A guess says that it is one. When GitHub doesn't answer, the panel says that too, and nothing looks ready to merge.
- **Treat what's in a repository as somebody else's.** File names, titles and branches can say anything, so they only ever travel as values and show up as text.
- **Starting Git is slow on Windows.** One look at a project with 30 repositories has to stay fast, so ask Git once for many things, and only again for what changed.

## Test it

```
orca plugin test .
orca plugin check .
```

The first runs all the tests. They use a stand-in for Orca, temporary Git repositories, and made-up answers from GitHub. The second draws every state of the panel and reports anything that Orca would refuse. On Linux the command is `orca-ide`. `node --test` runs everything that doesn't need Orca.

To see the review tab with made-up work in it, run `node demo/serve.mjs` and open the address that it prints.

Some things only show in Orca itself, like task folders, what's left of one after Orca deletes it, and what somebody hears about a review while the panel is closed. This tries them in the newest Orca, on GitHub's computers, and takes pictures. It also tries the plugin together with the newest Adversarial Collab. Do it before a release:

```
gh workflow run orca.yml
```

If you have Adversarial Collab next to this folder, you can try the two together on your own computer:

```
node demo/together.mjs ../adversarial-collab
```

## Draw the pictures again

The README has all of the pictures, and **Settings → Plugins** as many as it can show. The panel in them is really Orca's, with six of the states from [src/panel.check.ts](src/panel.check.ts). The review shows the demo, and the cover is [demo/cover.html](demo/cover.html). When something looks different, let one of GitHub's computers draw all of them again:

```
gh workflow run pictures.yml
gh run download --name pictures --dir images
```

Look at them before you commit them: now and then, Orca draws its own window instead of the panel, and the script only sees that at the edge of a picture. That's also why nobody should do this on their own computer. The names of their projects would be in the picture.

The sign in Orca's sidebar is the `path` of the panel in [orca-plugin.json](orca-plugin.json). If you change it, change [images/sign.svg](images/sign.svg) too, which the README shows.

## Release it

1. Raise `version` in [orca-plugin.json](orca-plugin.json), in the same pull request as every change that people would notice: the last number for a fix, the middle one for something new.
2. Merge the pull request into `main`.

GitHub tests it on Windows, macOS and Linux. If everything passes, it publishes that commit as the new version, with the commit messages as the release notes. If something fails, push a fix. You don't have to raise the version again.

What gets merged without a new version stays unpublished until the next one. Only people who installed the plugin from `/tree/main` get it before that.

People get the new version with `orca plugin update oprogramadorreal.monorepofy`. Orca doesn't tell them about it, because it only looks for updates of plugins from a catalog.

An update that needs new access has to be approved again by everyone who uses the plugin. New access means a new panel, editor, command, shortcut, event, server or capability in `orca-plugin.json`, so only add one when it's worth that.

## How it's built

| File | What it does |
| --- | --- |
| `orca-plugin.json` | Tells Orca about the panel, the review tab, the shortcut, the number in the status bar, the agents' server and the access it needs |
| `src/panel.tsx`, `src/repositories.tsx`, `src/reviews.tsx`, `src/group.tsx`, `src/pieces.tsx` | What the panel draws: its three tabs, what they say about a group, and what the tabs have in common |
| `src/live.ts`, `src/worker.mjs` | What the panel knows and asks for, and its half that runs in Node. `src/protocol.ts` is what they say to each other |
| `src/panel.check.ts` | The states of the panel that `orca plugin check .` draws |
| `src/review/`, `src/review.mjs` | The page in the review tab, and what it shows. `src/tab.mjs` writes the file behind the tab |
| `src/mcp.mjs`, `src/server.mjs`, `src/report.mjs` | The server that every agent gets, and what it answers |
| `src/session.mjs` | Everything known about one project. It only looks again at what changed |
| `src/project.mjs` | Which repositories belong to a project, and where people work on them |
| `src/groups.mjs` | Which of Orca's groups are a project too, and what somebody said about that |
| `src/repository.mjs`, `src/work.mjs` | The branches and checkouts of one repository, and what each one adds |
| `src/changes.mjs`, `src/view.mjs` | Puts the work of all repositories together into changes, and says it in words |
| `src/standing.mjs`, `src/rows.mjs` | Where each repository stands and whether it can move, and that in words |
| `src/actions.mjs` | Fetches, pulls, goes to other branches and gets the commits of pull requests. Nothing else changes a repository |
| `src/inbox.mjs`, `src/requests.mjs` | Asks GitHub again and again what waits for the person's review and says what's new once, and puts that together into changes and words |
| `src/where.mjs`, `src/reviewing.mjs` | Finds the workspace where an agent can read all of such a change, and what the agent is asked there |
| `src/summary.mjs` | What an agent is asked after a pull, with the exact commits that came in |
| `src/git.mjs`, `src/github.mjs`, `src/orca.mjs` | Every call to Git, to GitHub's command line and to Orca's. If an update of one of them breaks something, look here first |
| `src/lfs.mjs`, `src/disk.mjs` | Large files that Git keeps somewhere else, and reading files without following links out of a repository |
| `src/run.mjs`, `src/paths.mjs`, `src/problem.mjs` | Small helpers: starting a program, comparing paths, and problems that a person should read about |
| `src/collab.mjs` | Reads what Adversarial Collab writes down about its tasks |
| `src/descriptions.mjs`, `src/related.mjs` | What agents say about their changes, and the text that links their pull requests |
| `src/viewed.mjs`, `src/home.mjs` | Which files somebody has read, and the `~/.monorepofy` folder |
| `src/watch.mjs` | Notices changes on Windows and macOS. On Linux the panel looks again every few seconds |
| `demo/` | A made-up shop for the tests and the pictures, what talks to a browser, to Orca, to the agents' server and to Adversarial Collab, and stand-ins for GitHub and for agents |
