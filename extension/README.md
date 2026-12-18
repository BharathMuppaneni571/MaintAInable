# MaintAInable

**Will this code be easy to change next month?** MaintAInable answers that for every function in your project, and gives code you or your AI assistant just wrote a plain verdict: **Pass**, **Review** or **Refactor**, with the reasons.

Everything runs on your computer. Your code is never uploaded. See [Privacy](#privacy).

![Code in the editor with a Refactor verdict above a function, a hover card listing why, and the function in the Problems panel](media/editor.png)

<sub>Illustrations on this page show what the extension draws, with sample code.</sub>

![A tour of the dashboard: the verdicts on changed functions, the heatmap zooming into a folder, then the function list filtered by name](media/demo.gif)

## What you get

- **A verdict on new code.** Every function you added or changed since your last commit (or since a branch like `main`) gets Pass, Review or Refactor, with before-and-after numbers. Code that copies a function you already have is called out.
- **Underlines and the Problems panel.** Functions that are hard to follow are underlined and listed in the Problems panel. Expand one to see which lines add the most.
- **A hover card** that leads with the verdict and why, shows a bar for each measure against its limit, then offers **Fix with AI**, **Explain** and **Ignore**.
- **In the editor:** the verdict and risk above each function, a risk score beside its name, colored gutter marks, and small hints on the lines that add complexity.
- **A dashboard** with the project's health, how it moved over time, a heatmap of every file, a sortable list, and the 10 riskiest functions.
- **Nine extra checks** for problems AI-written code often has, like made-up package names, keys written into the code, swallowed errors and placeholder code that was never finished. See [Other checks](#other-checks).
- **A sidebar and status bar** that show what to look at first. **Next up** at the top of the sidebar names the one function to fix first, with a Fix with AI button beside it, and the health line shows a small trend of your recent scans.

Works with TypeScript, JavaScript (including JSX and TSX), Python, Rust, Go, Java, C#, PHP, Ruby, Kotlin, Swift, C and C++.

## Getting started

1. Open a project folder. MaintAInable analyzes it in the background; `Health N` appears in the status bar when it's done.
2. Click the MaintAInable icon in the activity bar to see **Changes**, **Riskiest functions**, **Other checks** and **Project**.
3. Write or paste some code and save. The verdict updates on save.
4. Right-click inside any function and choose **Check Maintainability** (`Ctrl+Alt+M`, or `Cmd+Alt+M` on a Mac) for its numbers and verdict.

Git history makes the results better, because code that changes often and is also complex is the riskiest. Without git you still get every measure except recent changes.

## The dashboard

Open it with **MaintAInable: Open Dashboard**, or from the menu that opens when you click `Health N` in the status bar. That menu also lists the open file's three worst problems and has Pause.

![The dashboard: a health ring of 72, a health-over-time line, a heatmap of files colored by risk, and the details of the riskiest file](media/dashboard.png)

- **The first line** says what to look at in one sentence, such as "2 changed functions need a look. Health 72, up 3." Your changes come right under it.
- **Health** is a score from 0 to 100 for the whole project. The line beside it shows how it moved; each analysis adds a point, kept on your computer for up to a year.
- **Heatmap:** each tile is a file, sized by length and colored by risk, from blue (fine) to red (fix first). Files you changed are outlined, and a legend under the map says what the sizes, colors and outlines mean. Click a folder to zoom in, or a tile for its functions.
- **List:** every function, sortable by risk, complexity, length or recent changes.
- **Worst 10:** the ten functions to fix first, with the reason for each.
- **Details:** click any function for its numbers, **how its complexity moved across the commits that changed it** (read from your local git history), the lines that add the most, and the files that are **usually changed with** it. A changed function also shows **why it got its verdict**: each measure before and now, next to the limits. If you changed one of those files but not its usual partner, the Changes panel says so.

Before your first analysis, the dashboard offers **See a sample**, a made-up project that shows every part, and **Take the tour**. Use the arrow keys to move between tabs. Animations follow your reduced motion setting.

![The Changes panel with a verdict for each changed function, and the Other checks panel listing a key in the code, an import that isn't installed and untested functions](media/changes.png)

## How the verdict works

A new or changed function gets **Refactor** when any of these is true: cognitive complexity over 25, nested more than 4 levels deep, longer than 80 lines, more than 6 parameters, or 85% or more the same as another function of at least 10 lines.

It gets **Review** for the softer versions of those: cognitive complexity of 15 to 25, nesting of 4, 50 to 80 lines, 5 or 6 parameters, 70 to 85% the same as another function, complexity that rose by more than half, or a place among the project's most complex 10%.

Everything else is a **Pass**. Very short functions are never called copies, and a function that was already over a limit and got no worse gets Review, not Refactor.

**Presets** move these limits. `relaxed` allows a bit more, `strict` allows less, and `balanced` is the default. Pick one with **MaintAInable: Choose How Strict Verdicts Are**, or set it per project in `.maintainable.toml`.

## Outcomes

The **Outcomes** panel shows what happened to your code after it was written, read from your local git history on this computer. Each measure appears only when there is enough history for it.

| Measure | What it tells you |
| --- | --- |
| **Rewritten soon after** | The share of new lines that were changed or deleted again within 14 days. A high share means code often had to be redone. |
| **Line half-life** | How many days half of the lines last before they are changed or deleted. Needs at least two weeks of history. |
| **AI-marked commits** | Commits whose message names an AI assistant (for example an `Assisted-by:` or `Co-authored-by:` line), next to all the others: how much of each was rewritten, and how many of their functions are over a limit. The others are called **unmarked**, never human, because nothing says who wrote them. |
| **Changed without a test** | Changed functions whose test didn't change too, or that no test mentions. |
| **Review time** | A rough estimate of the minutes to review your changes, from their size and the complexity they add. It is labelled as an estimate. |
| **Complexity cost** | Cognitive complexity times recent commits, summed. Complex code that keeps changing costs most, and the costliest functions are listed. |
| **Known by one person** | How many risky functions only one person changed in the last two years. Counts only: nobody is named or ranked. |
| **Copies that drifted** | Near-copies where you changed one and not its twin. If it was a fix, the twin may need it too. |
| **Hidden coupling** | Files that keep changing together though neither imports or names the other. Their partners are tagged **hidden** in the file details. |

A function's details also show **about how long it takes to read** (an estimate, from its length, complexity, nesting, short names and unexplained numbers) and how many people changed it lately.

## Other checks

These run across the project with the rest of the analysis and appear in the **Other checks** panel, the dashboard and the Problems panel. Each can be turned off in Settings or in `.maintainable.toml`.

| Check (setting name) | What it finds |
| --- | --- |
| **Security** (`security`) | Keys or passwords written into the code, `eval`, turned-off certificate checks, and SQL built by joining strings. |
| **Imports** (`imports`) | Imports of packages that aren't declared or installed, and local files that don't exist. Often a sign of an AI making up a package name. |
| **Swallowed errors** (`errors`) | `catch`, `except` and `rescue` blocks that do nothing with the error, empty `if err != nil` blocks in Go, `Err(_) => {}` in Rust and promise `.catch(() => {})`. A comment inside the block counts as a decision and isn't flagged. Test files are skipped. |
| **Unfinished code** (`unfinished`) | Comments that stand in for code that was never written, like `// ... rest of the code` or "in a real app you would ...", stubs that only throw "not implemented", and `TODO` or `FIXME` notes left in new code. Python's abstract methods are left alone. |
| **Dead code** (`deadCode`) | Private functions nothing calls, lines after a `return`, and breakpoints or debug output left in new code. |
| **Comments** (`comments`) | Doc comments that list parameters the function doesn't have, or miss ones it does. |
| **Untested** (`untested`) | New or changed functions that no test mentions, or that `coverage/lcov.info` shows never ran. |
| **Dependencies** (`dependencies`) | Packages added since the comparison point, with the licence and size of the copy installed on your computer. |
| **Design** (`design`) | Conditions that join too many checks with `&&` and `||` (5 or more on Balanced), classes with too many methods or lines (over 30 methods or 600 lines), files over 1,000 lines of code, and JavaScript or TypeScript files that import each other in a loop. Strict and Relaxed move these limits. |

## Fixing what it finds

- **Fix with AI** sends a short prompt (what to fix, where, and why) to the AI chat in your editor, such as GitHub Copilot Chat. If there's no AI chat, the prompt goes on your clipboard instead. Save after the edit and MaintAInable checks the function again.
- **Explain This Function** says in plain words why a function scored the way it did. This runs on your computer.
- **Focus mode** (**MaintAInable: Toggle Focus Mode**) dims everything except flagged functions and the lines that make them hard to follow.
- **Copy Fix Prompt for AI** puts the same prompt on your clipboard to paste anywhere.
- **Where to split it**: for a long or deeply nested function, the drawer names the block that holds most of its complexity, worked out from the syntax tree with no AI. **Show these lines** selects it, ready for VS Code's Extract Method. The fix prompt names it too.

## Working with AI agents

- **A note after a big edit.** When one save changes three or more functions at once, as an agent does, you get one line on how they fared: "That edit changed 6 functions: 1 Refactor, 2 Review." Turn it off with `maintainable.editSummary`.
- **Commit check in Source Control.** A small view under Source Control shows the verdicts for the functions in your staged files, before you commit. Click one to open it.
- **`@maintainable` in the chat.** Ask `@maintainable /health`, `/changes` or `/why discountFor`. These answer from the local report, with no model. Other questions go to the chat model you picked, as `maintainable.chat.useModel` explains. Needs VS Code 1.90 or later.
- **MCP server for agents.** Run `maintainable mcp /path/to/project` from your agent's MCP settings, and the agent can check its own work with `check_changes`, `check_file` and `project_health`. It runs on your computer and sends nothing anywhere. The analyzer is inside the extension's `bin` folder, or install it with `cargo install`.

## Ignoring code on purpose

Add a comment with a reason, in the comment style of the language:

```ts
// maintainable-ignore: generated parser, never edited by hand
function parseExpression(tokens: Token[]) { ... }
```

A `maintainable-ignore` comment covers its own line and the line below it, so above a function it covers that function: it still shows in the dashboard with your reason, but it no longer counts against the verdict or the health score. `maintainable-ignore-file` anywhere in a file covers the whole file.

## Settings for a project: `.maintainable.toml`

Put this file in the project root to share settings with everyone who works on the project. Every line is optional.

```toml
exclude = ["generated/**", "legacy/**"]   # on top of .gitignore and the defaults
include = ["src/**"]                      # when set, only these files are analyzed
window-days = 90                          # days of history that count as recent
max-file-kb = 1024                        # skip files larger than this
blame-limit = 1000                        # files that get per-function history
preset = "balanced"                       # relaxed, balanced or strict

[checks]                                  # security, imports, errors, unfinished, dead-code, comments, untested, dependencies, design
dependencies = false                      # turn a check off for the whole project

[[folder]]                                # different rules for one folder
path = "scripts"                          # a folder, or a glob like "src/**/gen"
preset = "relaxed"
checks = { untested = false }

[[folder]]
path = "src/payments"
preset = "strict"
```

When several `[[folder]]` rules match a file, the later one wins. Vendored, build and generated files (`node_modules`, `dist`, `target`, `*.min.js`, files marked "Code generated" and so on) are always skipped.

## Commands

All commands are under **MaintAInable** in the Command Palette.

| Command | What it does |
| --- | --- |
| Check Maintainability (`Ctrl+Alt+M`) | Numbers and verdict for the function under the cursor. Also on the right-click menu. |
| Fix with AI | Asks your AI chat to fix the function under the cursor. |
| Explain This Function | Why the function got its score, in plain words. |
| Open Dashboard | Health, heatmap, list, worst 10 and history. |
| Show This File's Top Problems | The open file's worst problems, the dashboard and Pause, in one list. Also opens when you click `Health N`. |
| Fix Next Up with AI | Asks your AI chat to fix the function shown as Next up. |
| Analyze Project / Scan Workspace | Analyze again now. Scan also tells you what it found. |
| Analyze Current File | Analyze just the open file. |
| Toggle Focus Mode | Dim everything except what needs attention. |
| Toggle Gutter Markers | Show or hide the gutter marks. |
| Choose How Strict Verdicts Are | Pick relaxed, balanced or strict. |
| Export Report (HTML or JSON) | Save a report. The HTML one is a single page you can share or print to PDF. |
| Add Pre-commit Check / Remove Pre-commit Check | Stop commits that add code needing a refactor. Skip once with `git commit --no-verify`. |
| Copy Fix Prompt for AI | Copy the fix prompt to the clipboard. |
| Cancel Analysis / Show Log | Stop a running analysis, or see what the analyzer did. |
| Pause / Resume | Pause for the open file, for an hour, or until you resume. While paused nothing is analyzed, highlighted or listed. Click the status bar or the sidebar to resume. |
| Weekly Recap | A Markdown page with the last seven days: health, functions that got easier or harder to maintain, and outcomes. Made from the history kept on your computer. |
| Save Health Badge for README | Saves an SVG badge with your health score and gives you the Markdown to add it. No badge service is used. |

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `maintainable.compareTo` | empty | Branch or commit that Changes compares against, like `main`. Empty means your last commit. |
| `maintainable.preset` | `fromConfig` | How strict verdicts are: `relaxed`, `balanced`, `strict`, or whatever `.maintainable.toml` says. |
| `maintainable.problems` | `all` | What the Problems panel lists: `all`, `changes` (only new or changed code) or `off`. |
| `maintainable.maxCognitive` | `15` | Underline functions above this cognitive complexity. |
| `maintainable.historyDays` | `90` | Days of git history that count as recent changes. |
| `maintainable.paused` | off | Pause everything until you turn it off again. The Pause command sets it for you. |
| `maintainable.analyzeOnSave` | on | Analyze again after you save. |
| `maintainable.showCodeLens` | on | A line above functions that need a review or a refactor, and above critical or newly riskier code. |
| `maintainable.scoreChips` | `all` | The risk score beside function names: `all`, `risky` or `off`. |
| `maintainable.showInlineHints` | on | Hints on the lines that add complexity, inside the function under the cursor. |
| `maintainable.gutter` | on | Gutter marks on risky functions. |
| `maintainable.checks.security` and the other eight | on | Turn one of the [other checks](#other-checks) on or off. |
| `maintainable.highlightProblems` / `maintainable.crawler` | `full` / `ladybug` | Problem lines in the editor, and the creature that finds them the first time a file opens each session. With `workbench.reduceMotion` on, or set to auto with screen reader mode on, lines just appear. |
| `maintainable.editSummary` | on | One line after an edit changes three or more functions at once. |
| `maintainable.chat.useModel` | on | Let `@maintainable` pass free-form questions to your chat model. Slash commands never use a model. |
| `maintainable.binaryPath` | empty | Use your own build of the analyzer. Empty uses the one inside the extension. |

## Pull requests on GitHub

The same verdicts can run on every pull request and post one comment that stays up to date. Add this to `.github/workflows/maintainable.yml`:

```yaml
on: pull_request
permissions:
  contents: read
  pull-requests: write
jobs:
  maintainable:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: BharathMuppaneni571/MaintAInable@main
        with:
          fail-on: refactor   # or review, or none
```

### Only new problems, budgets and code scanning

In CI you can fail only on problems that weren't there before. Save a baseline once with `maintainable baseline . --out .maintainable-baseline.json`, commit it, and run `maintainable check . --base main --baseline .maintainable-baseline.json`. Caps per folder go in `.maintainable.toml` as `[[budget]]` entries, and `--sarif results.sarif` writes the findings for GitHub code scanning.

## Privacy

MaintAInable works offline. The analyzer ships inside the extension and runs on your computer; it reads your files and your local git history, and makes no network connections. There is no account, no telemetry and no usage tracking.

Results stay on your computer: the cache and the health history are kept in VS Code's storage for this extension.

Two things send code out, and only when you start them:

- **Fix with AI** gives a prompt with the function's code to the AI chat you use in VS Code. That chat's own privacy terms apply.
- **The GitHub Action** runs on GitHub, on a repository you already keep there, and posts a comment to your pull request.

One more sends text out, only when you ask: a free-form question to `@maintainable` goes to the chat model you picked, with a short summary of the report and no code. Turn that off with `maintainable.chat.useModel`. The slash commands, the weekly recap, the badge, the commit check and the MCP server all stay on your computer.

## Requirements

VS Code 1.85 or newer. Git is optional but recommended. The extension includes the analyzer for Windows, macOS and Linux (x64 and Arm), so there is nothing else to install.

## Feedback

Report a problem or suggest an idea at [github.com/BharathMuppaneni571/MaintAInable/issues](https://github.com/BharathMuppaneni571/MaintAInable/issues). To build it yourself, see [CONTRIBUTING.md](https://github.com/BharathMuppaneni571/MaintAInable/blob/main/CONTRIBUTING.md).

## License

MIT
