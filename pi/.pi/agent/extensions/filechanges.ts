/** Persistent cumulative file changes, with full detail on demand. Uses only public Pi UI APIs. */
import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { Container, ScrollView, Spacer, Text, matchesKey, stripTerminalSequences, truncateToWidth, visibleWidth, type KeyId, type OverlayOptions } from "@earendil-works/pi-tui";
import { getSharedFileChangesTracker, KIND_COLORS, REPO_STATE_COLORS } from "./filechanges-tracker.ts";
import type { FileChange, FileChangesRound } from "./filechanges-tracker.ts";
export { __setTmpRootsForTest } from "./filechanges-tracker.ts";

const plainTheme = { fg: (_color: string, text: string) => text, bold: (text: string) => text } as Theme;

/** File names must never inject terminal control sequences or extra Panel rows. */
export function displayPath(path: string): string {
	return stripTerminalSequences(path).replace(/[\x00-\x1f\x7f-\x9f]/g, (c) => {
		const escaped = JSON.stringify(c).slice(1, -1);
		return escaped === c ? `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}` : escaped;
	});
}

function counts(item: FileChange, theme: Theme): string {
	if (item.binary) return theme.fg("muted", "(binary)");
	return theme.fg(item.added ? "toolDiffAdded" : "dim", `+${item.added}`) + theme.fg("dim", "/") +
		theme.fg(item.removed ? "toolDiffRemoved" : "dim", `-${item.removed}`);
}

function summary(items: readonly FileChange[], theme: Theme, width: number): string {
	let added = 0, removed = 0, active = 0;
	for (const item of items) {
		if (!item.binary) { added += item.added; removed += item.removed; }
		if (item.touchedThisPrompt) active++;
	}
	// Same term as the glossary: the cumulative Session set, never one Round.
	const title = theme.fg("accent", theme.bold(`Session set: ${items.length} ${items.length === 1 ? "file" : "files"}`));
	const totals = added || removed ? "  " + counts({ added, removed } as FileChange, theme) : "";
	const activity = active ? theme.fg("muted", `  ·  ${active} this prompt`) : "";
	return truncateToWidth(title + totals + activity, width);
}

/** Historical groups contain paths only. Current kinds, counts and Repo state stay separate. */
function detailLines(items: readonly FileChange[], rounds: readonly FileChangesRound[], theme: Theme, spaced = false): string[] {
	const lines: string[] = [];
	for (const round of rounds) {
		// The framed List separates sections with blank rows. Plain RPC and print text stays compact.
		if (spaced && lines.length) lines.push("");
		// History is path-only. Round headings use accent, never current kind or count roles.
		lines.push(theme.fg("accent", theme.bold(`Round ${round.number}`)) +
			theme.fg("muted", `: ${round.files.length} ${round.files.length === 1 ? "file" : "files"} touched`));
		for (const file of round.files) lines.push("  " + theme.fg("text", displayPath(file.path)));
	}
	if (rounds.length) {
		if (spaced) lines.push("");
		lines.push(theme.fg("accent", theme.bold("Session set (cumulative)")));
	}
	for (const item of items) {
		const state = item.repoState ? " " + theme.fg(REPO_STATE_COLORS[item.repoState], item.repoState) : "";
		lines.push(theme.fg(KIND_COLORS[item.kind], item.kind.padEnd(9)) + theme.fg("text", displayPath(item.path)) +
			" " + counts(item, theme) + state);
	}
	if (!items.length && rounds.length) lines.push(theme.fg("muted", "No remaining session changes."));
	// The TUI List stays open on an empty Session set, so say why it is empty.
	if (!items.length && !rounds.length) lines.push(theme.fg("muted", "No files changed this session."));
	return lines;
}

/** Short Kind words for the one-row Panel. Colors come from KIND_COLORS. */
const KIND_WORDS = [["created", "new"], ["modified", "mod"], ["deleted", "del"]] as const;

/** One session-owned widget. Cached rows have no file reads, Git calls, or sorting. */
export class FileChangesPanel {
	private items: readonly FileChange[];
	// Totals and Kind counts change only with item identity, never per render. Binary files add no text lines.
	private added = 0;
	private removed = 0;
	private kinds: Record<FileChange["kind"], number> = { created: 0, modified: 0, deleted: 0 };
	private cachedWidth = -1;
	private cachedColors: unknown;
	private cachedLines: string[] | undefined;
	constructor(items: readonly FileChange[], private theme: Theme,
		private rounds: readonly FileChangesRound[] = [], private roundNumber = 0) { this.items = items; this.aggregate(); }
	private aggregate(): void {
		let added = 0, removed = 0;
		const kinds = { created: 0, modified: 0, deleted: 0 };
		for (const item of this.items) {
			kinds[item.kind]++;
			if (!item.binary) { added += item.added; removed += item.removed; }
		}
		this.added = added; this.removed = removed; this.kinds = kinds;
	}
	setItems(items: readonly FileChange[], rounds = this.rounds, roundNumber = this.roundNumber): boolean {
		if (items === this.items && rounds === this.rounds && roundNumber === this.roundNumber) return false;
		if (items !== this.items) { this.items = items; this.aggregate(); }
		this.rounds = rounds;
		this.roundNumber = roundNumber;
		this.cachedLines = undefined;
		return true;
	}
	// Pi can invalidate the whole tree on unrelated events. All layout inputs are
	// checked in render(), so unchanged immutable state keeps its cached rows.
	invalidate(): void {}
	render(width: number): string[] {
		if (this.cachedLines && this.cachedWidth === width && this.cachedColors === this.theme.colors) return this.cachedLines;
		const budget = Math.max(0, width - 2);
		const theme = this.theme;
		const latest = this.rounds[0];
		const touched = latest?.number === this.roundNumber ? latest.files.length : 0;
		const roundText = this.roundNumber ? `Round ${this.roundNumber}: ${touched} ${touched === 1 ? "file" : "files"}` : "";
		const title = `Changes: ${this.items.length} ${this.items.length === 1 ? "file" : "files"}`;
		const totals = this.added || this.removed ? `+${this.added}/-${this.removed}` : "";
		const kindParts = KIND_WORDS.filter(([kind]) => this.kinds[kind]).map(([kind, word]) => ({ kind, text: `${this.kinds[kind]} ${word}` }));
		const kindText = kindParts.map((part) => part.text).join(" ");
		// Choose plain segments first. Style only the final row, not each rejected layout.
		const plain = (withKinds: boolean, withRound: boolean, withTotals: boolean) =>
			[title, withTotals && totals, withKinds && kindText, withRound && roundText, "/filechanges"].filter(Boolean).join(" · ");
		let kinds = true, round = true, total = true;
		if (visibleWidth(plain(kinds, round, total)) > budget) kinds = false;
		if (visibleWidth(plain(kinds, round, total)) > budget) round = false;
		if (visibleWidth(plain(kinds, round, total)) > budget) total = false;
		const styled = [theme.fg("accent", theme.bold(title))];
		if (total && totals) styled.push(counts({ added: this.added, removed: this.removed } as FileChange, theme));
		if (kinds && kindText) styled.push(kindParts.map((part) => theme.fg(KIND_COLORS[part.kind], part.text)).join(" "));
		if (round && roundText) styled.push(theme.fg("muted", roundText));
		styled.push(theme.fg("dim", "/filechanges"));
		const lines = this.items.length || this.rounds.length ? [theme.fg("dim", "│ ") + truncateToWidth(styled.join(theme.fg("dim", " · ")), budget)] : [];
		this.cachedWidth = width;
		this.cachedColors = this.theme.colors;
		return this.cachedLines = width < 2 ? lines.map(() => width > 0 ? this.theme.fg("dim", "│") : "") : lines;
	}
}

const LIST_FRAME_MIN_WIDTH = 8;
/** Border and footer rows, plus at least one body row. */
const LIST_MIN_ROWS = 3;
const BORDER_ROLE = "borderMuted" as const;

/**
 * One calculation for the overlay and the component, so Pi never clips the footer.
 * Pi clamps maxHeight to the rows left after margins. Margins shrink on very short terminals to keep room for three rows.
 */
export function listGeometry(terminalRows: number): { margin: { top: number; right: number; bottom: number; left: number }; maxHeight: number } {
	const rows = Math.max(1, Math.floor(terminalRows) || 1);
	const top = rows >= 4 ? 1 : 0;
	const bottom = Math.max(0, Math.min(5, rows - top - LIST_MIN_ROWS));
	const available = Math.max(1, rows - top - bottom);
	return { margin: { top, right: 1, bottom, left: 1 },
		maxHeight: Math.max(Math.min(LIST_MIN_ROWS, available), Math.min(Math.floor(rows * 0.7), available)) };
}

/** Pi 1.8.0 reads these options on every render, so margins and height follow terminal resizes. */
export function listOverlayOptions(getRows: () => number | undefined): OverlayOptions {
	const geometry = () => listGeometry(getRows() ?? 24);
	return { anchor: "bottom-center", width: "100%",
		get margin() { return geometry().margin; },
		get maxHeight() { return geometry().maxHeight; } };
}

function frameRow(theme: Theme, content: string, inner: number): string {
	return theme.fg(BORDER_ROLE, "│ ") + truncateToWidth(content, inner, "", true) + theme.fg(BORDER_ROLE, " │");
}

/** Top or bottom edge: corner, dash, label, filler dashes, corner. The label gets at most width - 6 columns. */
function frameEdge(theme: Theme, left: string, right: string, label: string, width: number): string {
	const text = truncateToWidth(label, Math.max(0, width - 6));
	const fill = Math.max(1, width - 5 - visibleWidth(text));
	return theme.fg(BORDER_ROLE, left + "─ ") + text + theme.fg(BORDER_ROLE, " " + "─".repeat(fill) + right);
}

/** Full paths wrap in the requested List. ScrollView owns scroll state, without timers. */
export class FileChangesList {
	private scroll: ScrollView;
	private body = new Container();
	private colors: unknown;
	private title = "";
	private counts = "";
	private renderedBody: readonly string[] | undefined;
	private framedBody: string[] = [];
	private cachedWidth = -1;
	private cachedHeight = -1;
	private cachedTop = -1;
	private cachedLines: string[] | undefined;
	constructor(private items: readonly FileChange[], private theme: Theme, private tui: any,
		private keybindings: any, private done: () => void, private rounds: readonly FileChangesRound[] = []) {
		this.scroll = new ScrollView(this.body, { follow: "none", scrollbar: "hidden", overscroll: "contain" });
		this.rebuild();
	}
	private rebuild(): void {
		const theme = this.theme;
		this.body.clear();
		// Text renders nothing for an empty string, so blank separator rows use Spacer.
		for (const line of detailLines(this.items, this.rounds, theme, true)) this.body.addChild(line ? new Text(line, 0, 0) : new Spacer(1));
		// The Session set counts live in the top border. The body repeats no total header.
		this.counts = summary(this.items, theme, 10000);
		this.title = theme.fg("text", theme.bold("/filechanges")) + theme.fg("dim", " · ") + this.counts;
		this.colors = theme.colors;
		this.renderedBody = undefined;
		this.cachedLines = undefined;
	}
	invalidate(): void { this.colors = undefined; this.scroll.invalidate(); }
	render(width: number): string[] {
		if (width <= 0) return [];
		if (this.colors !== this.theme.colors) this.rebuild();
		const framed = width >= LIST_FRAME_MIN_WIDTH;
		const lines = this.scroll.render(framed ? width - 4 : Math.max(1, width));
		const viewport = Math.max(1, listGeometry(this.tui.terminal?.rows ?? 24).maxHeight - 2);
		this.scroll.updateLayout(lines.length, viewport, () => this.tui.requestRender());
		const top = this.scroll.scrollTop;
		if (this.cachedLines && this.cachedWidth === width && this.cachedHeight === viewport && this.cachedTop === top && this.renderedBody === lines) return this.cachedLines;
		// Borders depend on body text, width and theme, not scroll position. Build
		// them once per wrapped body so paging only slices already framed rows.
		if (this.renderedBody !== lines || this.cachedWidth !== width) {
			this.framedBody = framed ? lines.map((line) => frameRow(this.theme, line, width - 4)) : [...lines];
			this.renderedBody = lines;
		}
		const shown = this.framedBody.slice(top, top + viewport);
		this.cachedWidth = width; this.cachedHeight = viewport; this.cachedTop = top;
		const range = `${top + 1}–${top + shown.length}/${lines.length} lines`;
		const theme = this.theme;
		if (!framed) {
			// Tiny terminals keep the old unframed layout: summary, body, close hint.
			return this.cachedLines = [truncateToWidth(this.title, width), ...shown.map((line) => truncateToWidth(line, width)),
				truncateToWidth(theme.fg("dim", `${range} · Escape closes`), width)];
		}
		// Footer priority: full key help, then range and close hint, then the close hint alone.
		const footers = [`${range} · ↑↓ PgUp/PgDn Home/End · Escape closes`, `${range} · Escape closes`, "Escape closes"];
		const footer = footers.find((text) => visibleWidth(text) <= width - 6) ?? footers[2];
		// Narrow top border: keep the Session set counts and drop the command name first.
		const title = visibleWidth(this.title) <= width - 6 ? this.title : this.counts;
		return this.cachedLines = [frameEdge(theme, "╭", "╮", title, width), ...shown,
			frameEdge(theme, "╰", "╯", theme.fg("dim", footer), width)];
	}
	handleInput(data: string): void {
		const match = (action: string, key: KeyId) => this.keybindings?.matches(data, action) || matchesKey(data, key);
		if (match("tui.select.cancel", "escape") || matchesKey(data, "ctrl+c")) { this.done(); return; }
		// Focused overlays bypass the editor's copy action. Reuse Pi's selection
		// clipboard path so Rex's Ctrl+X and configured Cmd+C bindings still work.
		if (this.keybindings?.matches(data, "app.message.copy")) {
			if (this.tui.hasActiveSelection?.()) void this.tui.copyActiveSelectionToClipboard();
			return;
		}
		if (match("tui.select.up", "up")) this.scroll.scrollBy(-1);
		else if (match("tui.select.down", "down")) this.scroll.scrollBy(1);
		else if (match("tui.select.pageUp", "pageUp")) this.scroll.scrollBy(-this.scroll.viewportHeight);
		else if (match("tui.select.pageDown", "pageDown")) this.scroll.scrollBy(this.scroll.viewportHeight);
		else if (matchesKey(data, "home")) this.scroll.scrollToStart();
		else if (matchesKey(data, "end")) this.scroll.scrollToEnd();
		else return;
		this.tui.requestRender();
	}
}

export default function (pi: ExtensionAPI) {
	const tracker = getSharedFileChangesTracker(pi);
	let panel: FileChangesPanel | undefined;
	let requestRender: (() => void) | undefined;
	let visible = false;
	let listDepth = 0;
	let active = true;
	function refreshWidget() {
		const ctx = tracker.getContext();
		if (!active || ctx?.mode !== "tui" || !ctx.hasUI) return;
		const items = tracker.getChanges();
		const rounds = tracker.getRounds();
		const roundNumber = tracker.getRoundNumber();
		if (listDepth > 0 || (!items.length && !rounds.length)) {
			if (visible) ctx.ui.setWidget("filechanges", undefined);
			panel = undefined; requestRender = undefined; visible = false;
		} else if (!visible) {
			visible = true;
			ctx.ui.setWidget("filechanges", (tui, theme) => {
				panel = new FileChangesPanel(items, theme, rounds, roundNumber);
				requestRender = () => tui.requestRender();
				return panel;
			});
		} else if (panel?.setItems(items, rounds, roundNumber)) requestRender?.();
	}
	const unsubscribe = tracker.subscribe(refreshWidget);
	pi.on("session_shutdown", (_event, ctx) => {
		active = false;
		unsubscribe();
		if (ctx.mode === "tui" && visible) ctx.ui.setWidget("filechanges", undefined);
		panel = undefined; requestRender = undefined; visible = false;
	});
	function validArgs(args: string, ctx: ExtensionContext, command: string): boolean {
		if (!args.trim()) return true;
		ctx.ui.notify(`Usage: /${command} (no arguments). Filechanges always shows session changes.`, "info");
		return false;
	}
	pi.registerCommand("filechanges", {
		description: "Show files by round and cumulative session changes",
		handler: async (args, ctx) => {
			if (!validArgs(args, ctx, "filechanges")) return;
			await ctx.waitForIdle();
			await tracker.refreshRepoStates(ctx);
			refreshWidget();
			const items = tracker.getChanges();
			const rounds = tracker.getRounds();
			if (ctx.mode !== "tui" || !ctx.hasUI) {
				const text = items.length || rounds.length ? [summary(items, plainTheme, 10000),
					...detailLines(items, rounds, plainTheme)].join("\n") : "filechanges: no files changed this session.";
				if (ctx.hasUI) ctx.ui.notify(text, "info");
				else console.log(text);
				return;
			}
			listDepth++;
			refreshWidget();
			// Pi reads overlayOptions on every render, so the options follow the host terminal's current rows.
			let hostTui: any;
			try {
				await ctx.ui.custom<void>((tui, theme, keybindings, done) => {
					hostTui = tui;
					return new FileChangesList(items, theme, tui, keybindings, done, rounds);
				}, { overlay: true, overlayOptions: listOverlayOptions(() => hostTui?.terminal?.rows) });
			} finally {
				listDepth--;
				refreshWidget();
			}
		},
	});
	pi.registerCommand("filechanges-clear", {
		description: "Clear tracking and start fresh, without changing files",
		handler: async (args, ctx) => {
			if (!validArgs(args, ctx, "filechanges-clear")) return;
			await ctx.waitForIdle();
			tracker.clear();
		},
	});
}
