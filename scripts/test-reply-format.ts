// Run: bun scripts/test-reply-format.ts. No processes, timers, files, or model requests.
import assert from "node:assert/strict";
import { getMarkdownTheme, initTheme } from "@earendil-works/pi-coding-agent";
import { Markdown, visibleWidth } from "@earendil-works/pi-tui";
import closeStatus, { formatCloseReport } from "../pi/.pi/agent/extensions/close-status";

initTheme("dark");
const mdTheme = getMarkdownTheme();
const sgrColors: Record<string, string> = {
	accent: "\x1b[38;2;167;152;215m",
	borderMuted: "\x1b[38;2;120;126;138m",
	syntaxVariable: "\x1b[38;2;93;179;186m",
	mdCode: "\x1b[38;2;167;152;215m",
	mdLink: "\x1b[38;2;105;173;208m",
	muted: "\x1b[38;2;157;165;169m",
	text: "\x1b[38;2;222;224;225m",
};
const activeTheme = {
	colors: sgrColors,
	fg: (color: string, text: string) => `${sgrColors[color] ?? ""}${text}\x1b[39m`,
	bold: (text: string) => `\x1b[1m${text}\x1b[22m`,
} as any;
const altColors = { ...sgrColors, accent: "\x1b[38;2;111;200;180m" };
const altTheme = {
	colors: altColors,
	fg: (color: string, text: string) => `${altColors[color] ?? ""}${text}\x1b[39m`,
	bold: (text: string) => `\x1b[1m${text}\x1b[22m`,
} as any;

const strip = (text: string) => text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
const renderAt = (markdown: string, width = 80, theme = activeTheme) =>
	new Markdown(formatCloseReport(markdown, theme, width), 0, 0, mdTheme).render(width);

let checks = 0;
function check(name: string, fn: () => void) {
	fn();
	checks++;
	console.log(`ok ${name}`);
}

check("fast bailout on plain reply without wrap-up or close report", () => {
	const raw = "Fixed the cache key mismatch.\n\n- **Root cause:** omitted region.\n\n## Details\n\nEverything stays native.";
	assert.equal(formatCloseReport(raw, activeTheme, 80), raw);
});

check("leaves body prose, top TLDR, and mid-reply headings completely untouched", () => {
	const raw = [
		"TLDR: Early top summary before details.",
		"",
		"## Next steps",
		"- Body step in the middle.",
		"",
		"Regular body paragraph after that.",
		"",
		"safe_to_close: yes",
		"close_reason: Research complete.",
		"next_action: none",
	].join("\n");
	const rendered = renderAt(raw, 80).map(strip).join("\n");
	assert(rendered.includes("TLDR: Early top summary before details."), rendered);
	assert(rendered.includes("Body step in the middle."), rendered);
	assert(rendered.includes("╭─ Closing"), rendered);
	assert(!rendered.includes("╭─ Wrap-up"), rendered);
});

check("boxes trailing wrap-up and closing report in canonical order", () => {
	const raw = [
		"Updated `conftest.py` so parallel workers isolate temp dirs.",
		"",
		"---",
		"",
		"**Open ideas**",
		"- Add a CI matrix run with `-n 8`.",
		"",
		"**Next steps**",
		"- Inspect `git diff`.",
		"- Approve commit and push.",
		"",
		"## TLDR",
		"Isolated worker cache dirs; all 20 runs pass.",
		"",
		"safe_to_close: no",
		"close_reason: Unstaged changes await review.",
		"next_action: Inspect git diff.",
	].join("\n");
	const lines = renderAt(raw, 80);
	const plain = lines.map(strip).join("\n");
	assert(plain.includes("Updated conftest.py"), plain);
	const cardStart = plain.indexOf("╭─ Wrap-up");
	assert(cardStart > 0, plain);
	assert(!plain.slice(0, cardStart).includes("────"), "stray --- right before wrap-up should be stripped");
	assert(plain.includes("╭─ Wrap-up"), plain);
	assert(plain.includes("╰─ agent-reported · /close-status"), plain);
	const tldrIdx = plain.indexOf("TLDR: Isolated worker cache dirs");
	const nextIdx = plain.indexOf("Next steps");
	const ideasIdx = plain.indexOf("Open ideas");
	const repIdx = plain.indexOf("Reported: Keep open");
	const actIdx = plain.indexOf("Next: Inspect git diff.");
	assert(tldrIdx > 0 && nextIdx > tldrIdx && ideasIdx > nextIdx && repIdx > ideasIdx && actIdx > repIdx, plain);
	const ansiJoined = lines.join("\n");
	assert(ansiJoined.includes(sgrColors.accent), "TLDR/title should use accent");
	assert(ansiJoined.includes(sgrColors.mdLink), "Next steps/Next: should use mdLink");
	assert(ansiJoined.includes(sgrColors.muted), "Open ideas/footer should use muted");
	assert(ansiJoined.includes(sgrColors.borderMuted), "box border should use borderMuted");
});

check("drops single flat Next steps item matching next_action", () => {
	const raw = [
		"Updated the query.",
		"",
		"**TLDR:** Query updated.",
		"",
		"**Next steps**",
		"- Run `pytest`.",
		"",
		"safe_to_close: no",
		"close_reason: Needs test verification.",
		"next_action: Run pytest.",
	].join("\n");
	const plain = renderAt(raw, 80).map(strip).join("\n");
	assert(!plain.includes("Next steps"), plain);
	assert(plain.includes("TLDR: Query updated."), plain);
	assert(plain.includes("Next: Run pytest."), plain);
});

check("keeps Next steps when action differs or has nested sub-items", () => {
	const diff = [
		"Body.",
		"",
		"**Next steps**",
		"- Run `pytest`.",
		"",
		"safe_to_close: no",
		"close_reason: Needs review.",
		"next_action: Approve commit.",
	].join("\n");
	assert(renderAt(diff, 80).map(strip).join("\n").includes("Next steps"));

	const nested = [
		"Body.",
		"",
		"**Next steps**",
		"- Run `pytest`.",
		"  - Check fixture timing.",
		"",
		"safe_to_close: no",
		"close_reason: Needs test run.",
		"next_action: Run pytest.",
	].join("\n");
	const nestedPlain = renderAt(nested, 80).map(strip).join("\n");
	assert(nestedPlain.includes("Next steps") && nestedPlain.includes("◦ Check fixture timing."), nestedPlain);
});

check("preserves wrapped list continuations in wrap-up", () => {
	const raw = [
		"Body.",
		"",
		"**Open ideas**",
		"- Add a toggle command that restores",
		"  raw unboxed Markdown.",
		"",
		"safe_to_close: yes",
		"close_reason: Done.",
		"next_action: none",
	].join("\n");
	const plain = renderAt(raw, 80).map(strip).join("\n");
	assert(plain.includes("raw unboxed Markdown."), plain);
});

check("preserves Setext heading and earlier body rules", () => {
	const raw = [
		"Setext Heading",
		"---",
		"",
		"Body paragraph.",
		"",
		"---",
		"",
		"Second paragraph.",
		"",
		"safe_to_close: yes",
		"close_reason: Done.",
		"next_action: none",
	].join("\n");
	const plain = renderAt(raw, 80).map(strip).join("\n");
	assert(plain.includes("Setext Heading"), plain);
	const bodyPart = plain.slice(0, plain.indexOf("╭─ Closing"));
	assert(bodyPart.includes("────"), "earlier body hr must stay intact");
	assert(plain.includes("╭─ Closing"), plain);
});

check("preserves hostile inline characters, HTML comments, and strips control sequences", () => {
	const raw = [
		"Body.",
		"",
		"**TLDR:** Keeps *literal*, _ok_, `code`, [a](u), #tag, >q, and <!-- note --> safe.\x1b[31m",
		"",
		"safe_to_close: no",
		"close_reason: Wait for *approval* & `checks`.",
		"next_action: Run [command].",
	].join("\n");
	const lines = renderAt(raw, 90);
	assert(!lines.join("\n").includes("\x1b[31m"), "untrusted ANSI in model text must be stripped");
	const plain = lines.map(strip).join("\n");
	for (const needle of ["*literal*", "_ok_", "`code`", "[a](u)", "#tag", ">q", "*approval*", "`checks`", "[command]."]) {
		assert(plain.includes(needle), `missing ${needle} in:\n${plain}`);
	}
	assert(plain.includes("note") && plain.includes("!--"), plain);
});

check("ignores wrap-up markers inside fenced code or unclosed fences", () => {
	const closedFence = [
		"Example:",
		"",
		"```markdown",
		"**TLDR:** Example only.",
		"",
		"**Open ideas**",
		"- Inside fence.",
		"```",
	].join("\n");
	assert.equal(formatCloseReport(closedFence, activeTheme, 80), closedFence);

	const unclosedFence = "```markdown\n**TLDR:** Unclosed example.";
	assert.equal(formatCloseReport(unclosedFence, activeTheme, 80), unclosedFence);
});

check("idempotent across repeated calls in themed and plain modes", () => {
	const raw = [
		"Done.",
		"",
		"**TLDR:** Everything works.",
		"",
		"**Open ideas**",
		"- Optional polish.",
		"",
		"safe_to_close: yes",
		"close_reason: Ready.",
		"next_action: none",
	].join("\n");
	const onceThemed = formatCloseReport(raw, activeTheme, 80);
	assert.equal(formatCloseReport(onceThemed, activeTheme, 80), onceThemed);
	const oncePlain = formatCloseReport(raw, undefined, 80);
	assert.equal(formatCloseReport(oncePlain, undefined, 80), oncePlain);
});

check("renders cleanly within widths 36, 80, 120 and falls back under 24", () => {
	const raw = [
		"Updated `router.ts`.",
		"",
		"**TLDR:** Long wrap-up sentence https://github.com/hellofresh/very-long-repository-name/pull/123456 works cleanly.",
		"",
		"**Next steps**",
		"- Review the diff in VS Code.",
		"- Approve commit and live sync.",
		"",
		"**Open ideas**",
		"- Add a compact mode.",
		"",
		"safe_to_close: no",
		"close_reason: Review and commit approval pending.",
		"next_action: Approve commit.",
	].join("\n");
	for (const width of [36, 80, 120]) {
		const lines = renderAt(raw, width);
		assert(lines.every(row => visibleWidth(row) <= width), `overflow at width ${width}`);
		const cardRows = lines.slice(lines.findIndex(l => strip(l).startsWith("╭─")));
		assert(cardRows.every(row => visibleWidth(row) === width), `card border mismatch at ${width}`);
	}
	const narrow = renderAt(raw, 20);
	assert(narrow.every(row => visibleWidth(row) <= 20), "narrow fallback must not overflow");
	assert(!narrow.map(strip).join("\n").includes("╭─"), "width < 24 should use unboxed fallback");
});

check("transformer skips streaming, memoizes width/theme, and repaints on theme change", () => {
	let transformer: ((markdown: string, ctx: any) => string) | undefined;
	const handlers = new Map<string, Function>();
	let theme = activeTheme;
	const ctx = { mode: "tui", hasUI: true, isIdle: () => true, hasPendingMessages: () => false, ui: { get theme() { return theme; }, setStatus() {} }, sessionManager: { getBranch: () => [] } };
	closeStatus({
		on: (name: string, fn: Function) => handlers.set(name, fn),
		registerCommand() {},
		registerMarkdownTransformer: (fn: typeof transformer) => { transformer = fn; },
		appendEntry() {},
	} as any);
	handlers.get("session_start")?.({}, ctx);

	const raw = "Done.\n\n**TLDR:** Ready.\n\nsafe_to_close: yes\nclose_reason: Ready.\nnext_action: none";
	assert.equal(transformer!(raw, { isStreaming: true, availableWidth: 80 }), raw);
	const r80 = transformer!(raw, { isStreaming: false, availableWidth: 80 });
	assert.equal(transformer!(raw, { isStreaming: false, availableWidth: 80 }), r80);
	const r40 = transformer!(raw, { isStreaming: false, availableWidth: 40 });
	assert.notEqual(r40, r80);
	theme = altTheme;
	const rAlt = transformer!(raw, { isStreaming: false, availableWidth: 40 });
	assert(rAlt.includes(altColors.accent), "theme switch should repaint immediately");
});

console.log(`${checks} reply-format checks passed`);
