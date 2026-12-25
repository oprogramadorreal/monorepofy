Read [CONTRIBUTING.md](CONTRIBUTING.md) before you change anything. It says what each file does, which rules hold it together, and how to test.

- Raise `version` in `orca-plugin.json` with every change that people who use the plugin would notice, in the same pull request: the last number for a fix, the middle one for something new. Changes to only the docs or the tests don't need it. Tell the user that they have to review the plugin again in Orca, because this file changed.
- Keep it simple: no build step, no packages, and plain words in everything that people or agents read.
- It has to work on Windows, macOS and Linux with Node.js 22.
- It only looks at repositories and at GitHub. The one exception is `src/actions.mjs`: it fetches, pulls and goes to other branches when a person presses a button. Agents never get a tool for that, and nothing ever changes GitHub.
- It only starts an agent when a person presses a button for that, because agents cost money and read the code.
- Approving the plugin in Orca is up to the user. Never do it for them.
