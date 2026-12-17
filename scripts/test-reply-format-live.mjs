#!/usr/bin/env node
/** Real Pi TUI wrap-up + close-status card checks in private Rex, without model network calls. */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { RexTestDriver } from "./rex-test-driver.mjs";

assert(!process.versions.bun, "Use Node for private Rex tests");
const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const install = join(homedir(), ".pi/agent/install");
const cli = join(install, "releases", readFileSync(join(install, "current-version"), "utf8").trim(), "node_modules/@earendil-works/pi-coding-agent/dist/cli.js");
const closeExt = join(repo, "pi/.pi/agent/extensions/close-status.ts");
const footerExt = join(repo, "pi/.pi/agent/extensions/status-bar.ts");
const fixture = join(repo, "scripts/fixtures/reply-format-live.ts");
const root = mkdtempSync(join(tmpdir(), "reply-live-"));
const deadline = Date.now() + 180000;
let driver;
const hosts = [];
const sleep = ms => new Promise(done => setTimeout(done, ms));

function events(host) {
	if (!existsSync(host.events)) return [];
	const text = readFileSync(host.events, "utf8");
	return text.slice(0, text.lastIndexOf("\n") + 1).split("\n").filter(Boolean).map(JSON.parse);
}
const capture = host => driver.capture(host).replaceAll("\r\n", "\n");
function check(name) { console.log("PASS " + name); }

async function wait(host, predicate, name, ms = 25000) {
	let screen = "";
	const until = Math.min(deadline, Date.now() + ms);
	while (Date.now() < until) {
		screen = capture(host);
		assert(!/Failed to load extension|Extension error|TypeError:|Unhandled|exceeds terminal width/i.test(screen), screen);
		assert(!driver.process(host).last_exit, "Host exited: " + screen);
		if (predicate(screen, events(host))) return screen;
		await sleep(100);
	}
	throw new Error("Timeout " + name + "\n" + screen);
}

async function command(host, text) {
	driver.key(host, "ctrl+u");
	driver.text(host, text);
	driver.key(host, "enter");
	await sleep(100);
}

async function prompt(host, text, marker) {
	const n = events(host).filter(e => e.type === "settled").length;
	await command(host, text);
	return wait(host, (screen, list) => list.filter(e => e.type === "settled").length > n && screen.includes(marker), text);
}

async function start(name, mode) {
	const area = join(root, name);
	const config = join(area, "home/.pi/agent");
	const cwd = join(area, "cwd");
	mkdirSync(config, { recursive: true });
	mkdirSync(cwd, { recursive: true });
	writeFileSync(
		join(config, "settings.json"),
		JSON.stringify({
			quietStartup: true,
			radiusIntroShown: true,
			theme: "dark",
			outputPad: 0,
			defaultProvider: "ai-model-router",
			defaultModel: "fixture",
			compaction: { enabled: false },
			retry: { enabled: false },
			cacheWarming: "off",
			enableAnalytics: false,
			enableInstallTelemetry: false,
		}),
	);
	const host = { events: join(area, "events.jsonl"), width: 80 };
	Object.assign(
		host,
		driver.create({
			name: `ag-reply-${process.pid}-${name}`,
			command: [
				process.execPath,
				cli,
				"--offline",
				"--no-extensions",
				"--no-skills",
				"--no-prompt-templates",
				"--no-context-files",
				"--no-approve",
				"--no-mcp",
				"--no-themes",
				"--no-tools",
				"--thinking",
				"off",
				"--provider",
				"ai-model-router",
				"--model",
				"fixture",
				"--tui-mode",
				mode,
				"--session-dir",
				join(area, "sessions"),
				"-e",
				closeExt,
				"-e",
				footerExt,
				"-e",
				fixture,
			],
			cwd,
			env: {
				HOME: join(area, "home"),
				PATH: process.env.PATH,
				TERM: "xterm-256color",
				COLORTERM: "truecolor",
				LANG: "en_US.UTF-8",
				PI_CODING_AGENT_DIR: config,
				PI_SKIP_VERSION_CHECK: "1",
				PI_OFFLINE: "1",
				PI_IMAGE_PROTOCOL: "none",
				PI_PROGRAM_STATUS: "0",
				REPLY_LIVE_EVENTS: host.events,
			},
			columns: host.width,
			rows: 36,
		}),
	);
	hosts.push(host);
	await wait(host, (screen, list) => screen.includes("NOT CHECKED") && list.some(e => e.type === "ready"), `${name} ready`);
	return host;
}

try {
	driver = await RexTestDriver.start({ deadlineMs: 180000 });
	for (const mode of ["fullscreen", "regular"]) {
		const name = `${mode}-wrap-up`;
		const host = await start(name, mode);

		const shortScreen = await prompt(host, "short", "SAFE TO CLOSE");
		assert(shortScreen.includes("╭─ Closing"), shortScreen);
		assert(shortScreen.includes("│ Reported: Safe to close · Answered cleanly."), shortScreen);
		assert(shortScreen.includes("╰─ agent-reported · /close-status"), shortScreen);
		const between = shortScreen.slice(shortScreen.indexOf("Quick confirmation."), shortScreen.indexOf("╭─ Closing"));
		assert(!between.includes("────"), `orphan hr should be stripped: ${between}`);
		check(`${name}: short reply renders bordered Closing card without orphan hr`);

		const medScreen = await prompt(host, "medium", "KEEP OPEN");
		assert(medScreen.includes("╭─ Wrap-up"), medScreen);
		assert(medScreen.includes("Open ideas"), medScreen);
		assert(medScreen.includes("│ Reported: Keep open · Changes are unstaged."), medScreen);
		assert(medScreen.includes("│ Next: Review git diff."), medScreen);
		assert(!medScreen.includes("Next steps"), `duplicate single Next steps should drop: ${medScreen}`);
		assert.equal(medScreen.match(/Next:/g)?.length ?? 0, 1, medScreen);
		check(`${name}: medium reply drops duplicate Next steps and renders Wrap-up card`);

		const longScreen = await prompt(host, "long", "Approve commit.");
		const longPart = longScreen.slice(longScreen.lastIndexOf("Convert orders_daily"));
		assert(longPart.includes("╭─ Wrap-up"), longPart);
		assert(longPart.includes("TLDR: Conversion is ready and tested locally."), longPart);
		assert(longPart.includes("Open ideas"), longPart);
		assert(longPart.indexOf("TLDR:") < longPart.indexOf("Open ideas"), longPart);
		assert(longPart.indexOf("Open ideas") < longPart.indexOf("│ Reported: Keep open"), longPart);
		assert(longPart.includes("│ Next: Approve commit."), longPart);
		assert(longPart.includes("╰─ agent-reported · /close-status"), longPart);
		check(`${name}: long reply keeps body native and boxes Wrap-up -> Reported card`);

		const styled = driver.capture(host, { format: "vt" });
		assert(/\x1b\[[\d;]+m/.test(styled), "ANSI styling must be preserved");
		assert(styled.includes("167;152;215") && styled.includes("105;173;208"), "Expected accent/mdLink theme SGR colors");

		for (const width of [120, 36, 80]) {
			driver.resize(host, width, 36);
			await wait(host, screen => screen.includes("│ Reported:"), `${name} resize ${width}`);
			const lines = capture(host).split("\n");
			assert(lines.every(line => line.length <= width), `line overflow at width ${width}`);
		}
		check(`${name}: resize 120/36/80 preserves card borders without overflow`);

		const readyBefore = events(host).filter(e => e.type === "ready").length;
		await command(host, "/reload");
		await wait(host, (screen, list) => list.filter(e => e.type === "ready").length > readyBefore && screen.includes("│ Reported:"), `${name} reload`);
		check(`${name}: /reload preserves bordered card`);

		const sessionFile = events(host).findLast(e => e.type === "settled").file;
		const records = readFileSync(sessionFile, "utf8").trim().split("\n").map(JSON.parse);
		const lastReply = records.filter(e => e.type === "message" && e.message.role === "assistant").at(-1);
		const rawText = lastReply.message.content.filter(p => p.type === "text").map(p => p.text).join("\n");
		assert(rawText.includes("## TLDR") && rawText.includes("safe_to_close: no"), "Session transcript must keep original Markdown");
		check(`${name}: session file preserves raw Markdown`);
	}
} finally {
	let stopErr;
	if (driver) {
		for (const host of hosts) {
			try { driver.kill(host); } catch {}
		}
		try { await driver.stop(); } catch (err) { stopErr = err; }
	}
	rmSync(root, { recursive: true, force: true });
	if (stopErr) throw stopErr;
}
