<img src="images/icon.png" width="80" alt="">

# Monorepofy

A plugin for [Orca](https://orca.dev) that makes several Git repositories feel like one.

One change often needs more than one repository: a type in the first, an endpoint in the second, a button in the third. Monorepofy shows it as the one change that it is. You see what your agents changed in each repository, how it fits together, what's still missing, and which pull request goes first. Your repositories stay as they are.

<table>
  <tr>
    <th>Everything that's going on</th>
    <th>One change, in the order to merge it</th>
  </tr>
  <tr>
    <td valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="images/list-dark.png">
        <img src="images/list-light.png" width="360" alt="The panel in Orca's sidebar: each change with its repositories, its size and what has to happen next, for example “Merge shared #41 first”.">
      </picture>
    </td>
    <td valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="images/change-dark.png">
        <img src="images/change-light.png" width="360" alt="One change: why somebody wants it, what comes next, who approved it, and for each of its three repositories what it adds, its pull request and what it waits for.">
      </picture>
    </td>
  </tr>
</table>

You can read all of it in one tab, with the files from every repository:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/review-dark.png">
  <img src="images/review-light.png" alt="The review: the repositories in merge order at the top, all files of the change on the left, and what changed in each one on the right.">
</picture>

## Install

You need Orca 1.4.316 or newer, Git, and [Node.js](https://nodejs.org) 22 or newer. To see pull requests from GitHub, also the [GitHub CLI](https://cli.github.com), signed in. Your project has to be on the same computer, not on a server or in WSL.

1. In Orca, open **Settings → Plugins** and choose **Add plugin → From a Git URL…**
2. Paste `https://github.com/oprogramadorreal/monorepofy/tree/main`, then press **Continue** and **Install**.
3. Look at what the plugin can access and press **Enable plugin**.

Your project can be any folder with several Git repositories in it. It works best as one of Orca's [multi-repo projects](https://orca.dev/docs/model/multi-repo-projects): then Orca gives every task a folder of its own, with the same branch in each repository.

## Use

1. Open your project in Orca and press **Ctrl+Alt+K**, or **Cmd+Option+K** on a Mac. It's also in the right sidebar.
2. The list has every change in the project, from all of its workspaces, and says what each one needs next. Press one to see what each repository adds to it.
3. Press **Review all changes** to read it. Press **V** when you're done with a file. If somebody changes that file later, it asks for your attention again.
4. To commit, push or open pull requests, press **Open Source Control**. That's Orca's own, and it does all of these.

### What your agents get

Agents that you start in your project know that it holds several repositories. They can look at the work in all of them, and they tell you about their own: what the change is for, what each repository adds, and what has to be merged first. You don't have to do anything for it. If one forgets, ask it to describe its change for Monorepofy.

When the pull requests are open, an agent can also add a few lines to each one that lead to the others. In a public pull request, these lines never name a private repository.

### Together with Adversarial Collab

[Adversarial Collab](https://github.com/oprogramadorreal/adversarial-collab) makes Claude Code and Codex check each other's work, also across repositories. Start a task there as always. Monorepofy then shows you what they change in each repository, from the first file on, and which round of the review they're in. What you had already changed before the task isn't part of it. An approval is for exact commits, so when something changes afterwards, it says that too.

## What it adds to Orca

Orca already creates the workspaces, commits, pushes and opens pull requests, also in a project with several repositories. Monorepofy leaves all that to Orca and adds what you need to follow a change:

| | Orca | With Monorepofy |
| --- | --- | --- |
| **You see** | The workspace that's open | All work in the project: every workspace, every branch, and your pull requests that aren't on this computer |
| **You review** | One repository after the other | All files of the change in one place, with marks for what you've read |
| **You merge** | Each pull request by itself | In the right order, and you know what each one still waits for |
| **Agents** | See a folder with other folders in it | Know how the repositories belong together, and explain their change |

## What counts as one change

It never guesses in silence. Each change says why these repositories are in it. The best reason wins:

1. An agent said that they belong together.
2. They're in the same Orca workspace.
3. They're from the same task of Adversarial Collab.
4. Their branches have the same name. That's only a guess, and it says so.

Work on a main branch isn't a change yet. It's in the list under **Not on a branch yet**. There's one exception: when you let a task of Adversarial Collab stay on your main branch, its work is a change of its own, apart from everything else there.

## Good to know

- **It only looks at your repositories.** It never commits, pushes or merges, and it writes nothing to GitHub. The only thing it adds to a workspace is a small file for the review tab, in an `.orca/monorepofy` folder. Git ignores that folder, and when you delete a task, it goes away too.
- **“Merge this first” isn't a promise.** It means that nothing is in the way as far as GitHub and the agents say. Whether the change is right is still up to you.
- **Pull requests only come from GitHub.** Everything else also works with repositories from somewhere else, or without a remote.
- **Why it runs with your account's access:** it runs Git, GitHub's command line and Orca's command line.
- **Where your data goes:** it asks GitHub about the branches in your project, with your own sign-in, and nobody else. What it saves stays on your computer, in the `.monorepofy` folder in your home folder. There's no tracking. What an agent looks up goes to the company behind that agent, like everything else it reads.

## Update

Run this in a terminal. On Linux, the command is `orca-ide`.

```
orca plugin update oprogramadorreal.monorepofy
```

If it says that the plugin is pinned to a commit, install it again as above. The `/tree/main` in the address is what makes it follow new versions.

## Remove

Remove the plugin in **Settings → Plugins**.

What it saved stays in the `.monorepofy` folder in your home folder. In the workspaces where you opened a review, there's also an `.orca/monorepofy` folder. In a task folder, it's inside the first repository. Delete them if you don't need them any more.

## Questions and changes

Something doesn't work, or you miss something? [Open an issue](https://github.com/oprogramadorreal/monorepofy/issues).

You can also change the plugin itself. [CONTRIBUTING.md](CONTRIBUTING.md) shows how.

[MIT license](LICENSE)
