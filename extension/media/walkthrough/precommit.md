## The pre-commit check

When you commit, MaintAInable looks at the functions the commit changes. If one needs a refactor, the commit stops and the terminal says which function and why.

- **Skip it once:** `git commit --no-verify`, or set `MAINTAINABLE_SKIP=1`.
- **Remove it:** run **MaintAInable: Remove Pre-commit Check** from the Command Palette.
- **Never in the way:** if the analyzer can't be found, the commit goes through.

It only touches a hook it installed itself, never one you or another tool already have.
