## Presets

| Preset | When to use it |
|---|---|
| **Relaxed** | Prototypes and scripts. Only clearly tangled code is flagged. |
| **Balanced** | The default. Cognitive complexity over 25 needs a refactor, over 15 a review. |
| **Strict** | Libraries and shared code. Smaller functions, fewer parameters, less nesting. |
| **From config** | Whatever the project's `.maintainable.toml` says, so the whole team gets the same verdicts. |

## Silence one function

Put a comment with a reason right above it. The function still shows, but it no longer counts in the verdicts.

```ts
// maintainable-ignore: generated parser, rewritten upstream
function parseTable(input: string) {
```

The lightbulb on any MaintAInable warning adds this comment for you.
