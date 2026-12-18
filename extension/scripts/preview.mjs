// Builds dist/preview.html: the dashboard in a plain browser, with a report you made
// with `maintainable analyze <project> --changes --json report.json`.
// Usage: npm run build && npm run preview -- path/to/report.json
import { readFileSync, writeFileSync } from "node:fs";

const reportPath = process.argv[2];
if (!reportPath) {
  console.error("Usage: npm run preview -- path/to/report.json");
  process.exit(1);
}
const strip = (s, marker) => s.split(marker)[0];
const css = strip(readFileSync("dist/webview.css", "utf8"), "/*# sourceMappingURL");
const js = strip(readFileSync("dist/webview.js", "utf8"), "//# sourceMappingURL").replaceAll("</script", "<\\/script");
const data = JSON.stringify(JSON.parse(readFileSync(reportPath, "utf8"))).replaceAll("</", "<\\/");

// VS Code's Dark Modern, Light Modern and High Contrast colors, so the page looks like it does in the editor.
const themes = `
:root, :root[data-theme=dark] {
  --vscode-editor-background:#1f1f1f; --vscode-foreground:#cccccc; --vscode-descriptionForeground:#9d9d9d;
  --vscode-panel-border:#2b2b2b; --vscode-focusBorder:#0078d4; --vscode-list-hoverBackground:#2a2d2e;
  --vscode-charts-blue:#3794ff; --vscode-charts-yellow:#cca700; --vscode-charts-orange:#d18616; --vscode-charts-red:#f14c4c; --vscode-charts-green:#89d185;
  --vscode-button-background:#0078d4; --vscode-button-foreground:#ffffff; --vscode-button-hoverBackground:#026ec1;
  --vscode-button-secondaryBackground:#313131; --vscode-button-secondaryForeground:#cccccc; --vscode-input-background:#313131; --vscode-input-foreground:#cccccc; --vscode-input-border:#3c3c3c;
  --vscode-sideBar-background:#181818; --vscode-editorHoverWidget-background:#202020; --vscode-editorHoverWidget-border:#454545; --vscode-textLink-foreground:#4daafc;
  --vscode-list-inactiveSelectionBackground:#37373d; --vscode-font-family: -apple-system, "Segoe UI", system-ui, sans-serif; --vscode-editor-font-family: Menlo, Consolas, "Droid Sans Mono", monospace;
  color-scheme: dark;
}
@media (prefers-color-scheme: light) { :root:not([data-theme=dark]):not(.hc) { --vscode-editor-background:#ffffff; --vscode-foreground:#3b3b3b; --vscode-descriptionForeground:#717171; --vscode-panel-border:#e5e5e5;
  --vscode-focusBorder:#005fb8; --vscode-list-hoverBackground:#f2f2f2; --vscode-charts-blue:#1a85ff; --vscode-charts-yellow:#bf8803; --vscode-charts-orange:#d18616; --vscode-charts-red:#e51400; --vscode-charts-green:#388a34;
  --vscode-button-background:#005fb8; --vscode-button-foreground:#ffffff; --vscode-button-hoverBackground:#0258a8; --vscode-button-secondaryBackground:#e5e5e5; --vscode-button-secondaryForeground:#3b3b3b;
  --vscode-input-background:#ffffff; --vscode-input-foreground:#3b3b3b; --vscode-input-border:#cecece; --vscode-sideBar-background:#f8f8f8; --vscode-editorHoverWidget-background:#f8f8f8; --vscode-editorHoverWidget-border:#c8c8c8;
  --vscode-textLink-foreground:#005fb8; --vscode-list-inactiveSelectionBackground:#e4e6f1; color-scheme: light; } }
:root[data-theme=light]:not(.hc) { --vscode-editor-background:#ffffff; --vscode-foreground:#3b3b3b; --vscode-descriptionForeground:#717171; --vscode-panel-border:#e5e5e5;
  --vscode-focusBorder:#005fb8; --vscode-list-hoverBackground:#f2f2f2; --vscode-charts-blue:#1a85ff; --vscode-charts-yellow:#bf8803; --vscode-charts-orange:#d18616; --vscode-charts-red:#e51400; --vscode-charts-green:#388a34;
  --vscode-button-background:#005fb8; --vscode-button-foreground:#ffffff; --vscode-button-hoverBackground:#0258a8; --vscode-button-secondaryBackground:#e5e5e5; --vscode-button-secondaryForeground:#3b3b3b;
  --vscode-input-background:#ffffff; --vscode-input-foreground:#3b3b3b; --vscode-input-border:#cecece; --vscode-sideBar-background:#f8f8f8; --vscode-editorHoverWidget-background:#f8f8f8; --vscode-editorHoverWidget-border:#c8c8c8;
  --vscode-textLink-foreground:#005fb8; --vscode-list-inactiveSelectionBackground:#e4e6f1; color-scheme: light; }
:root.hc {
  --vscode-editor-background:#000000; --vscode-foreground:#ffffff; --vscode-descriptionForeground:#ffffffb3; --vscode-panel-border:#6fc3df; --vscode-contrastBorder:#6fc3df;
  --vscode-focusBorder:#f38518; --vscode-list-hoverBackground:transparent; --vscode-charts-blue:#3794ff; --vscode-charts-yellow:#ffd700; --vscode-charts-orange:#ff8c00; --vscode-charts-red:#ff4f4f; --vscode-charts-green:#89d185;
  --vscode-button-background:#000000; --vscode-button-foreground:#ffffff; --vscode-sideBar-background:#000000; --vscode-input-background:#000000; --vscode-input-border:#6fc3df; color-scheme: dark;
}
`;

const shim = `
(() => {
  const report = JSON.parse(document.getElementById('sample').textContent);
  const send = (m) => window.postMessage(m, '*');
  const note = (t) => { const n = document.getElementById('note'); n.textContent = t; n.classList.add('show'); clearTimeout(n._t); n._t = setTimeout(() => n.classList.remove('show'), 2200); };
  window.acquireVsCodeApi = () => ({
    getState: () => undefined, setState: () => {},
    postMessage: (m) => {
      if (m.type === 'ready') send({ type: 'report', report, status: { kind: 'idle' } });
      if (m.type === 'analyze') {
        send({ type: 'report', report, status: { kind: 'running', message: 'Measuring 31 of 48 files' } });
        setTimeout(() => send({ type: 'report', report: { ...report, generatedAt: new Date().toISOString() }, status: { kind: 'idle' } }), 1400);
      }
      if (m.type === 'open') note('In VS Code this opens ' + m.path + ' at line ' + (m.range.startLine + 1) + '.');
      if (m.type === 'export') note('In VS Code this saves the report as JSON.');
      if (m.type === 'copyPrompt') note('In VS Code this copies a fix prompt for your AI assistant.');
    },
  });
  document.getElementById('hc').addEventListener('change', (e) => document.documentElement.classList.toggle('hc', e.target.checked));
  document.getElementById('light').addEventListener('change', (e) => (document.documentElement.dataset.theme = e.target.checked ? 'light' : 'dark'));
})();
`;

const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>MaintAInable dashboard preview</title>
<style>${themes}
.pv { display:flex; align-items:center; gap:14px; flex-wrap:wrap; justify-content:center; padding:8px 16px; font:12px/1.4 var(--vscode-font-family); color:var(--vscode-descriptionForeground); border-bottom:1px solid var(--vscode-panel-border); background:var(--vscode-sideBar-background); }
.pv label { display:inline-flex; align-items:center; gap:6px; cursor:pointer; min-height:28px; }
#note { position:fixed; left:50%; bottom:20px; transform:translate(-50%, 12px); opacity:0; transition:opacity 180ms ease, transform 180ms cubic-bezier(0.23,1,0.32,1); background:var(--vscode-editorHoverWidget-background,#252526); color:var(--vscode-foreground); border:1px solid var(--vscode-editorHoverWidget-border,#454545); padding:8px 14px; border-radius:8px; font:13px var(--vscode-font-family); z-index:50; pointer-events:none; }
#note.show { opacity:1; transform:translate(-50%, 0); }
${css}
</style>
</head>
<body>
<div class="pv">Dashboard preview. In VS Code it follows your color theme. <label><input type="checkbox" id="hc"> High contrast</label> <label><input type="checkbox" id="light"> Light</label></div>
<div id="app"></div>
<div id="note" role="status"></div>
<script type="application/json" id="sample">${data}</script>
<script>${shim}</script>
<script>${js}</script>
</body>
</html>`;
writeFileSync("dist/preview.html", html);
console.log("Wrote dist/preview.html. Open it in a browser.");
