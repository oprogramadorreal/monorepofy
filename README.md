<img src="images/icon.png" width="80" alt="">

# Monorepofy

A plugin for [Orca](https://orca.dev) that makes several Git repositories feel like one.

One change often needs more than one repository. Monorepofy shows it as the one change that it is: what your agents did in each repository, what's still missing, and which pull request to merge first. It pulls all of your repositories, or takes them back to their main branch, with one button. And when a colleague asks for your review, it tells you, and one press has your own agent review the whole change.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/panel-dark.png">
  <img src="images/panel-light.png" alt="The panel in Orca. On the left, every change in the project with its repositories and what it needs next, for example “Merge shared #41 first”. On the right, one of these changes with its repositories and pull requests, in the order to merge them.">
</picture>

## Install

1. In Orca, open **Settings → Plugins** and choose **Add plugin → From a Git URL…**
2. Paste this address, then press **Continue** and **Install**:

   ```
   https://github.com/oprogramadorreal/monorepofy
   ```

3. Look at what the plugin can access, then press **Enable plugin**.

You need Orca 1.4.316 or newer, Git, and [Node.js](https://nodejs.org) 22 or newer. To see pull requests from GitHub and what waits for your review, also the [GitHub CLI](https://cli.github.com), signed in with `gh auth login`.

## Use

1. **Open your project in Orca.** That's the folder with your repositories in it. It works best as a [multi-repo project](https://orca.dev/docs/model/multi-repo-projects): then Orca gives every task a folder of its own, with the same branch in each repository. Is each repository a project of its own in your Orca? [That works too](#when-each-repository-is-a-project-of-its-own).
2. **Open the panel** with <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>K</kbd>, or <kbd>Cmd</kbd>+<kbd>Option</kbd>+<kbd>K</kbd> on a Mac. You can also press <img src="images/sign.svg" width="16" height="16" alt="the icon with three lines that end in one circle"> in the right sidebar. It lists every change in the project and says what each one needs next.
3. **Press a change** to see what each repository adds to it, where its pull request stands, and what has to be merged first. The files that you or an agent didn't commit yet are under **Not committed**, and the others under **Committed**. Press one to see what's different in it. When somebody commits a file and then changes it again, it's in both, and under **Not committed** you only see what's new since that commit.
4. **Press Review all changes** to read the files from all repositories in one tab, or **Only uncommitted** for the ones that nobody committed yet. Press <kbd>V</kbd> when you're done with a file. If somebody changes it later, it asks for your attention again.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/review-dark.png">
  <img src="images/review-light.png" alt="The review: the repositories in merge order at the top, all files of the change on the left, and what changed in each one on the right.">
</picture>

To commit, push or open pull requests, press **Open Source Control**. That's Orca's own, and it does all of these.

### All repositories at once

The **Repositories** tab of the panel shows which branch each repository is on, and what's new on its remote.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/repositories-dark.png">
  <img src="images/repositories-light.png" alt="The Repositories tab. On the left, all repositories with the buttons Pull all, Fetch all and Switch to main, first the ones that aren't on main. On the right, one repository with its branches.">
</picture>

- **Pull all** gets what's new for the branch that each repository is on. **Fetch all** only looks what's there.
- **Summarize changes** shows up when a pull brought something. Your default agent reads all of it, from every repository, and tells you in a new tab what's different now and what belongs together. For that, choose a default agent in **Settings → Agents**. **Auto** isn't enough.
- **Switch to main** takes every repository back to its main branch, whatever that's called. In a task folder it's **Back to** the branch of the task. You see what will happen before it does.
- **Press a repository** to do the same only there, or to go to another of its branches.

When something is in the way, a repository stays as it is, and the panel says why. That's so for files that aren't committed, for commits on both sides, and while an agent is at work in it. It also never replaces a file that Git ignores.

### When each repository is a project of its own

Some people add every repository to Orca on its own, and put the ones that belong together in one group in the sidebar. Then there's nothing to change. Open any of them, and the panel shows the work in all of them. Everything on this page works from there, also for your agents.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/group-dark.png">
  <img src="images/group-light.png" alt="The panel in one repository of a group. On the left, the Repositories tab with the buttons Pull all 7 and Fetch all 7, first the repository that's open, then the one on the same branch, then the others. On the right, the question whether the repositories of a group belong together.">
</picture>

- **You always see which ones belong together.** The panel says which repository you're in, and the **Repositories** tab lists all of them, yours first. The buttons say how many they're for, like **Pull all 7**. To pull only one, press it in the list.
- **When it isn't sure, it asks you once.** It knows that a group is one project when its repositories have a folder for themselves. When other projects are in that folder too, the group can be anything, so the panel asks whether they belong together. Until you say yes, everything stays as it was. If you say no, it doesn't ask again.
- **You can always change that.** Press **Show separately** at the top of the panel, and each repository is on its own again. Press **Show them together** to go back. To add a repository or take one out, move it in Orca's sidebar. A group inside of another one counts on its own.
- **The same branch name makes one change.** When a change needs a second repository, make a workspace with the same name there. You can go from each part of a change to its workspace.

An agent starts in one repository and knows where the others are. Whether it can also write there is up to your settings for that agent, so it can ask you first.

### Reviews

A change in four repositories is four pull requests, and somebody has to review all of them. The **Reviews** tab shows what waits for you, and it's the same in every workspace.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/reviews-dark.png">
  <img src="images/reviews-light.png" alt="The Reviews tab. On the left, a change that waits for a review, with its three pull requests in merge order and the button Review with Claude. On the right, the same change after a review, with what changed since then and the button Review again with Claude.">
</picture>

1. **Whoever wants your review asks for it on GitHub**, as always: they add you as a reviewer of each pull request, or tell their agents to do that. You don't need a message about it.
2. **Orca tells you**, once for each change, also while the panel is closed. The number in the status bar says how many wait. Press it to see them.
3. **Press Review with Claude**, or with another agent. It gets the newest commits and opens the agent in a new tab, in the project that has these repositories. The agent reads all pull requests of the change together, also how they fit together, and tells you what it found.
4. **Tell the agent what to post.** It writes nothing on GitHub before that.

Press **Change** to choose the agent and how much effort it puts in. It stays like that for the next time. You can also leave out pull requests that you don't want in a review.

Pull requests are one change when their author linked them, which agents with Monorepofy do. Otherwise it goes by the author and the name of the branch, and says that this is a guess. Pull requests that are only assigned to you are here too, until you reviewed their newest commit. When a whole team is asked, they're in the list, but Orca doesn't tell you about them.

### What your agents get

There's nothing to set up. Agents that you start in Orca can look at the work in all repositories, and they describe their own: what the change is for, what each repository adds, and what has to be merged first. If one forgets, ask it to describe its change for Monorepofy.

They can also link the pull requests of a change to each other. In a public pull request, that never names a private repository.

### Together with Adversarial Collab

[Adversarial Collab](https://github.com/oprogramadorreal/adversarial-collab) makes Claude Code and Codex check each other's work, also across repositories. Start a task there as always. Monorepofy shows what they change in each repository, which round of the review they're in, and whether an approval is still for the newest version.

## Good to know

- **It only looks, until you press a button.** Fetching, pulling, going to another branch and getting the commits of a pull request are all that it can change. It never merges, rebases, stashes, forces or deletes anything, and your agents can't press these buttons. It changes nothing on GitHub. For the review tab, it adds a small folder to your workspace, `.orca/monorepofy`, and Git ignores it.
- **It says why repositories belong together.** An agent said so, they're in the same workspace, or they're from the same task of Adversarial Collab. When only their branches have the same name, it says that this is a guess.
- **“Merge this first” isn't a promise.** It means that nothing is in the way, as far as GitHub and the agents say. Whether the change is right is still up to you.
- **A summary or a review comes from an agent**, so it can be wrong. The plugin asks it to only read. What it's allowed to do is up to your settings for that agent, as in every other tab. A pull request can be from anybody, and what's in it can try to tell your agent what to do. So look at who it's from before you press.
- **Getting a pull request leaves no trace.** There's no new branch, no tag and no other file in your folders. Git throws the commits away again after some weeks.
- **It needs your project on this computer**, not on a server or in WSL. Pull requests only come from github.com. Everything else also works with repositories from somewhere else, or without a remote.
- **It runs with your account's access**, because it starts Git, GitHub's command line and Orca's. It asks GitHub about the branches in your project, and every two minutes what waits for your review, with your own sign-in, and nobody else. What it saves stays on your computer, in the `.monorepofy` folder in your home folder. What an agent looks up, sums up or reviews goes to the company behind that agent, like everything else it reads.

## Update

Run this in a terminal. On Linux, the command is `orca-ide`.

```
orca plugin update oprogramadorreal.monorepofy
```

This gets the newest version, and you only have to approve it again when it needs new access. If it says that the plugin is pinned to a commit, install it again as above.

## Remove

In **Settings → Plugins**, press **⋯** next to Monorepofy and choose **Remove…**

What it saved stays in the `.monorepofy` folder in your home folder, and in the `.orca/monorepofy` folders of the workspaces where you opened a review. Delete them if you don't need them any more.

## Questions and changes

Something doesn't work, or you miss something? [Open an issue](https://github.com/oprogramadorreal/monorepofy/issues). To change the plugin itself, see [CONTRIBUTING.md](CONTRIBUTING.md).

[MIT license](LICENSE)
