# MaintAInable

Check whether code, especially AI-written code, will be easy to maintain.

MaintAInable measures every function, weighs it by how often it changes, and
gives new or edited code a plain verdict: **Pass**, **Review** or **Refactor**,
with the reasons.

It comes as a **VS Code extension** with a dashboard, underlines, hover cards and
a verdict on every change, and as a **command-line tool** for scripts, CI and the
GitHub Action. Both run entirely on your computer.

- Using the extension: [extension/README.md](extension/README.md)
- Building and testing: [CONTRIBUTING.md](CONTRIBUTING.md)

## What it looks at

- **Cognitive complexity**: how hard the code is to follow (nesting makes it worse).
- **Branches** (cyclomatic complexity), **nesting depth**, **length** and **parameters**.
- **Recent changes** from git history: busy code that is also complex is the riskiest.
- **Near-copies**: new code that duplicates a function already in the project.
- **Outcomes** from git history: how much new code was rewritten within two
  weeks, how long lines last, commits marked as AI-assisted next to unmarked
  ones (never called human), changed functions whose test didn't change,
  review and reading time (estimates), complexity cost, how many risky
  functions only one person changed (counts only), near-copies that drifted
  apart and files that change together with no link in the code. They are in
  the `insights` part of the JSON report.

Languages: TypeScript, JavaScript (including JSX and TSX), Python, Rust, Go, Java, C#, PHP, Ruby, Kotlin, Swift, C and C++. Header files (`.h`) are read as C++, which also covers plain C headers.

## How to test

You need git and the Rust toolchain. Install Rust from https://rustup.rs if
`cargo --version` doesn't work yet.

```sh
git clone https://github.com/BharathMuppaneni571/MaintAInable.git
cd MaintAInable
cargo test
```

All tests should pass. They check hand-counted metrics in `fixtures/metrics`,
scoring, git history, verdicts and duplicate detection against throwaway git
repositories.

Then point it at any project of yours:

```sh
# Score the whole project and list the riskiest functions
cargo run --release -- analyze /path/to/your/project

# Verdicts for code you changed but haven't committed
cargo run --release -- changes /path/to/your/project

# Verdicts for a whole branch, like a pull request
cargo run --release -- changes /path/to/your/project --base main

# One file
cargo run --release -- file /path/to/your/project/src/app.ts

# CI gate: exits with code 3 when new code needs a refactor
cargo run --release -- check /path/to/your/project --base main

# One function's complexity across the commits that changed it, as JSON
cargo run --release -- history /path/to/your/project --id 'src/app.ts#App.render#0'
```

To have a `maintainable` command on your PATH instead:

```sh
cargo install --path crates/maintainable-cli
maintainable analyze .
```

Useful options: `--json report.json` writes the full report, `--no-git`
ignores history, `--window 30` changes how many days of history count,
`--all` lists functions that pass too, and `--sarif report.sarif` writes the
findings for GitHub code scanning and other SARIF tools.

More commands, all offline:

```sh
# Save what is already wrong, so CI fails only on new problems
maintainable baseline . --out .maintainable-baseline.json
maintainable check . --base main --baseline .maintainable-baseline.json

# A README badge with the project's health, made on your computer
maintainable badge . --out maintainable-badge.svg

# Let an AI agent check its own work (Model Context Protocol, over stdio)
maintainable mcp .
```

For the MCP server, add it to your agent's MCP settings as a command:
`maintainable mcp /path/to/project`. It offers three tools: `check_changes`,
`check_file` and `project_health`. It reads only the project and sends
nothing anywhere.

### The VS Code extension

How to build, run and package it is in [CONTRIBUTING.md](CONTRIBUTING.md), and
how to use it is in [extension/README.md](extension/README.md).

## Settings

Put an optional `.maintainable.toml` in the project root:

```toml
exclude = ["generated/**", "legacy/**"]  # on top of .gitignore and the defaults
window-days = 90                          # days of history that count as recent
max-file-kb = 1024                        # skip files larger than this
blame-limit = 1000                        # files that get per-function history

# Optional caps on new problems per folder, for `maintainable check`
[[budget]]
path = "src/payments"
refactor = 0      # no new Refactor here
review = 2        # at most two new Review
warnings = 0      # no new warnings from the extra checks
```

Presets, per-folder rules and the extra checks are covered in the
[extension README](extension/README.md#settings-for-a-project-maintainabletoml).

Vendored, build and generated files (`node_modules`, `dist`, `target`,
`*.min.js`, files marked "Code generated", and so on) are skipped automatically.

## How the verdict works

A new or changed function gets **Refactor** when any of these is true:
cognitive complexity over 25, nested more than 4 levels, longer than 80 lines,
more than 6 parameters, or 85% or more the same as another function of at
least 10 lines.

It gets **Review** when cognitive complexity is 15 to 25, nesting is 4,
length is 50 to 80 lines, it has 5 or 6 parameters, it is 70 to 85% the same
as another function (or more, under 10 lines), its complexity rose by more
than half, or it ranks among the project's most complex 10%.

Two softer rules keep the verdict fair to the change itself:

- Functions under 6 lines are never called copies, since short code looks alike.
- A function that was already over a limit before the change, and got no worse,
  gets **Review** rather than **Refactor**.

Everything else is a **Pass**.

## Exit codes

`0` ok, `1` analysis error, `2` bad arguments, `3` `check` failed.

## License

MIT
