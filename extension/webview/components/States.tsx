import type { ComponentChildren } from "preact";
import { vscode } from "../vscode.ts";
import { Button } from "./common.tsx";

export function Loading({ message }: { message: string }) {
  return (
    <div class="state" role="status">
      <div class="skeleton">
        <span class="sk sk-ring" />
        <span class="sk sk-line" />
        <span class="sk sk-line short" />
      </div>
      <p class="state-text">
        <span class="spinner" aria-hidden="true" />
        {message}
      </p>
    </div>
  );
}

export function Empty() {
  return (
    <Prompt title="See which code will be hard to maintain" action="Analyze project">
      MaintAInable measures every function, weighs it by how often it changes, and gives new code a Pass, Review or Refactor verdict.
    </Prompt>
  );
}

export function ErrorState({ message }: { message: string }) {
  return (
    <Prompt title="The analysis didn't finish" action="Try again" error>
      {message}
    </Prompt>
  );
}

/** A centred message with one button that starts an analysis. */
function Prompt({ title, action, error, children }: { title: string; action: string; error?: boolean; children: ComponentChildren }) {
  return (
    <div class="state">
      <MapMark />
      <h1 class="state-title">{title}</h1>
      <p class={error ? "state-text error-text" : "state-text"}>{children}</p>
      <Button kind="primary" onClick={() => vscode.postMessage({ type: "analyze" })}>
        {action}
      </Button>
    </div>
  );
}

function MapMark() {
  return (
    <svg class="mark" width="56" height="56" viewBox="0 0 24 24" aria-hidden="true">
      <rect x="3" y="3" width="10" height="10" rx="1.5" class="mark-a" />
      <rect x="15" y="3" width="6" height="6" rx="1.5" class="mark-b" />
      <rect x="15" y="11" width="6" height="10" rx="1.5" class="mark-c" />
      <rect x="3" y="15" width="10" height="6" rx="1.5" class="mark-d" />
    </svg>
  );
}
