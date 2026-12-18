// @maintainable in VS Code's chat. /health, /changes and /why answer from the
// local report, with no language model. A free-form question goes to the
// chat model the person picked in the Chat view, with a short summary of the
// report and no code, and only when maintainable.chat.useModel is on.
//
// The chat API arrived in VS Code 1.90 and this extension supports 1.85, so
// it is looked up at run time and skipped where it isn't there.

import * as vscode from "vscode";
import { changesAnswer, healthAnswer, modelContext, whyAnswer } from "./chatAnswers.ts";
import type { Store } from "./store.ts";

interface ChatRequest {
  prompt: string;
  command?: string;
  model?: { sendRequest(messages: unknown[], options: object, token: vscode.CancellationToken): Thenable<{ text: AsyncIterable<string> }> };
}
interface ChatStream {
  markdown(value: string): void;
  button?(command: vscode.Command): void;
}
interface ChatApi {
  createChatParticipant(
    id: string,
    handler: (request: ChatRequest, context: unknown, stream: ChatStream, token: vscode.CancellationToken) => Promise<unknown>,
  ): vscode.Disposable & { iconPath?: vscode.Uri };
}
interface LmApi {
  LanguageModelChatMessage?: { User(text: string): unknown };
}

const NO_REPORT = "There's no report yet. Run **MaintAInable: Analyze Workspace**, then ask again.";

export function registerChat(context: vscode.ExtensionContext, store: Store): vscode.Disposable | undefined {
  const api = (vscode as unknown as { chat?: ChatApi }).chat;
  if (!api?.createChatParticipant) return undefined;
  const participant = api.createChatParticipant("maintainable.chat", async (request, _ctx, stream, token) => {
    const index = store.index;
    if (!index) {
      stream.markdown(NO_REPORT);
      stream.button?.({ command: "maintainable.analyze", title: "Analyze Workspace" });
      return {};
    }
    const local: Record<string, () => string> = { health: () => healthAnswer(index), changes: () => changesAnswer(index), why: () => whyAnswer(index, request.prompt) };
    const answer = request.command ? local[request.command] : undefined;
    if (answer) {
      stream.markdown(answer());
      return {};
    }
    const useModel = vscode.workspace.getConfiguration("maintainable").get("chat.useModel", true);
    const make = (vscode as unknown as LmApi).LanguageModelChatMessage;
    if (!useModel || !request.model || !make) {
      stream.markdown(`${healthAnswer(index)}\n\nAsk with **/health**, **/changes** or **/why** followed by a function name for answers from the local report.`);
      return {};
    }
    const reply = await request.model.sendRequest([make.User(modelContext(index)), make.User(request.prompt)], {}, token);
    for await (const part of reply.text) stream.markdown(part);
    return {};
  });
  participant.iconPath = vscode.Uri.joinPath(context.extensionUri, "media", "icon.png");
  return participant;
}
