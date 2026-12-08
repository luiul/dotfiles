// Exercise the real Panel and List without Git, disk snapshots, or a model.
import { FileChangesPanel, FileChangesList, displayPath, listGeometry, listOverlayOptions } from "../pi/.pi/agent/extensions/filechanges.ts"
import type { FileChange, FileChangesRound } from "../pi/.pi/agent/extensions/filechanges-tracker.ts"
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui"
import type { Theme } from "@earendil-works/pi-coding-agent"

let failures = 0
let checks = 0
function check(name: string, condition: boolean) {
  checks++
  if (condition) console.log(`ok   ${name}`)
  else { failures++; console.log(`FAIL ${name}`) }
}

function item(path: string, overrides: Partial<FileChange> = {}): FileChange {
  return { path, absPath: `/fixture/${path}`, absolutePath: `/fixture/${path}`, kind: "modified", added: 3,
    removed: 2, binary: false, updatedAt: 1, touchedThisPrompt: true, ...overrides }
}
const plainTheme = { colors: {}, fg: (_color: string, text: string) => text, bold: (text: string) => text } as unknown as Theme
function host(rows = 24) {
  const state = { renders: 0, closed: 0 }
  return { state, tui: { terminal: { rows }, requestRender: () => state.renders++ },
    keybindings: { matches: (_data: string, _action: string) => false }, done: () => state.closed++ }
}
function list(items: readonly FileChange[], rows = 24, theme = plainTheme) {
  const h = host(rows)
  return { ...h, component: new FileChangesList(items, theme, h.tui, h.keybindings, h.done) }
}
function fits(lines: string[], width: number): boolean {
  return lines.every((line) => visibleWidth(line) <= width && !/[\n\r\t\x00\x07]/.test(line))
}

// Framed rows are "│ content │". Tests read the content, not physical row numbers.
const plain = (line: string) => stripTerminalSequences(line)
const inner = (line: string) => plain(line).replace(/^│ /, "").replace(/ │$/, "").trimEnd()
const bodyOf = (lines: string[]) => lines.length > 2 ? lines.slice(1, -1).map(inner) : []
const bodyHas = (lines: string[], text: string) => bodyOf(lines).some((row) => row.includes(text))
/** Page through the whole List and collect each distinct body row. */
function scrollAll(component: FileChangesList, width: number, pages = 400): string[] {
  const seen: string[] = []
  component.handleInput("\x1b[H")
  for (let i = 0; i < pages; i++) {
    const rowsNow = bodyOf(component.render(width))
    for (const row of rowsNow) if (!seen.includes(row) || row) seen.push(row)
    const before = plain(component.render(width).at(-1) ?? "")
    component.handleInput("\x1b[6~")
    if (plain(component.render(width).at(-1) ?? "") === before) break
  }
  return seen
}

const hostile = "src/\x1b[31mred\x1b[0m/\x1b]0;injected title\x07路径\ncontrol\r\t\x00\x07\x7f\x85.txt"
const paths = [
  "packages/very/long/nested/directory/component-file.ts",
  "src/目录/界面😀/cafe\u0301-最後.ts",
  hostile,
  "src/" + "nested/".repeat(30) + "recognizable-basename-tail.ts",
]
const changes = paths.map((path, i) => item(path, { kind: i === 0 ? "created" : i === 2 ? "deleted" : "modified",
  repoState: i === 0 ? "staged" : i === 1 ? "conflicted" : "unstaged" }))

const widths = [0, 1, 20, 40, 80, 120]
for (const width of widths) {
  const panel = new FileChangesPanel(changes, plainTheme)
  let lines: string[] = []
  try { lines = panel.render(width); check(`Panel render does not throw at width ${width}`, true) }
  catch { check(`Panel render does not throw at width ${width}`, false); continue }
  check(`Panel fits width ${width} with Unicode and control paths`, fits(lines, width))
  check(`Panel stays within one row at width ${width}`, lines.length === 1)
  check(`Panel has no injectable terminal controls at width ${width}`, lines.every((line) => !/[\x00-\x1f\x7f-\x9f]/.test(stripTerminalSequences(line))))
  check(`Panel caches line-array identity at width ${width}`, panel.render(width) === lines)

  const requested = list(changes)
  try {
    const output = requested.component.render(width)
    check(`List fits width ${width} with Unicode and control paths`, fits(output, width))
  } catch { check(`List fits width ${width} with Unicode and control paths`, false) }
}
check("displayPath removes CSI and OSC injection", !displayPath(hostile).includes("\x1b") && !displayPath(hostile).includes("injected title"))
check("displayPath escapes controls on one line", displayPath(hostile).includes("\\n") && displayPath(hostile).includes("\\r") && displayPath(hostile).includes("\\t") && !/[\x00-\x1f\x7f-\x9f]/.test(displayPath(hostile)))
check("displayPath preserves Unicode and combining characters", displayPath(paths[1]) === paths[1])
const six = Array.from({ length: 6 }, (_, i) => item(`file-${i}.ts`))
const full = new FileChangesPanel(six, plainTheme).render(120)
check("six files use one summary row without filenames", full.length === 1 && full[0].includes("6 files") && !full[0].includes("file-0.ts"))
check("Panel shows cumulative totals and Kind words", plain(full[0]) === "│ Changes: 6 files · +18/-12 · 6 mod · /filechanges")
const eight = Array.from({ length: 8 }, (_, i) => item(`file-${i}.ts`))
const cap = new FileChangesPanel(eight, plainTheme).render(120)
check("larger Session sets still use one row", cap.length === 1 && cap[0].includes("8 files"))
check("Panel includes the List command", cap[0].includes("/filechanges"))
check("empty Panel has no rows", new FileChangesPanel([], plainTheme).render(80).length === 0)
const rounds: readonly FileChangesRound[] = [{ number: 3, files: [{ path: "reverted.txt", absPath: "/fixture/reverted.txt" }] },
  { number: 1, files: [{ path: "reverted.txt", absPath: "/fixture/reverted.txt" }, { path: hostile, absPath: "/fixture/hostile" }] }]
const historyPanel = new FileChangesPanel([], plainTheme, rounds, 3)
check("history-only Panel stays accessible after all reverts", historyPanel.render(120)[0].includes("Changes: 0 files · Round 3: 1 file · /filechanges"))
check("narrow Panel drops round detail before the command hint", historyPanel.render(40)[0].includes("/filechanges") && !historyPanel.render(40)[0].includes("Round"))
check("round-only changes invalidate Panel cache", historyPanel.setItems([], rounds, 4) && historyPanel.render(120)[0].includes("Round 4: 0 files"))
const mixed = [item("binary.dat", { binary: true, added: 100, removed: 100 }), item("text.txt", { added: 2, removed: 1, touchedThisPrompt: false })]
const totals = list(mixed).component.render(120)
check("List summary counts files and excludes binary diff totals", totals[0].includes("2 files") && totals[0].includes("+2/-1"))
check("binary List row uses binary metadata, not numeric deltas", bodyHas(totals, "(binary)") && !totals.join("\n").includes("+100"))
const binaryPanel = new FileChangesPanel(mixed, plainTheme).render(120)[0]
check("Panel totals exclude binary files but count their Kind", plain(binaryPanel) === "│ Changes: 2 files · +2/-1 · 2 mod · /filechanges")
check("Panel with only binary files shows no zero totals", !plain(new FileChangesPanel([mixed[0]], plainTheme).render(120)[0]).includes("+0/-0"))
const groupedHost = host(208)
const grouped = new FileChangesList([item("text.txt")], plainTheme, groupedHost.tui, groupedHost.keybindings, groupedHost.done, rounds).render(120)
const groupedBody = bodyOf(grouped)
const sessionStart = groupedBody.findIndex((row) => row.includes("Session set (cumulative)"))
check("List groups newest round first and repeats paths across rounds", groupedBody[0].includes("Round 3") && groupedBody.findIndex((row) => row.includes("Round 1")) > 0 && groupedBody.filter((row) => row.includes("reverted.txt")).length === 2)
check("historical groups never show current counts or kinds", groupedBody.slice(0, sessionStart).every((row) => !/[+-]\d|modified|created|deleted/.test(row)))
check("current cumulative rows remain a separate section", groupedBody.slice(sessionStart + 1).some((row) => row.includes("modified text.txt +3/-2")))
check("sections are separated by blank rows", groupedBody[sessionStart - 1] === "" && groupedBody[groupedBody.findIndex((row) => row.includes("Round 1")) - 1] === "")
check("framed List keeps the Session set total only in the top border", plain(grouped[0]).includes("Session set: 1 file") && !groupedBody.some((row) => row.includes("Session set: ")))
check("historical paths cannot inject terminal controls", grouped.every((line) => !/[\x00-\x1f\x7f-\x9f]/.test(stripTerminalSequences(line))))
const emptyHistory = new FileChangesList([], plainTheme, groupedHost.tui, groupedHost.keybindings, groupedHost.done, rounds).render(120)
check("history-only List explains the empty Session set", bodyHas(emptyHistory, "No remaining session changes"))

// Pi keeps a stable theme Proxy while replacing its concrete colors object.
let palette = { name: "first", ansi: "\x1b[31m" }
let backgrounds = 0
const paletteCalls: string[] = []
const proxyTheme = new Proxy({} as Theme, {
  get: (_target, prop) => {
    if (prop === "colors") return palette
    if (prop === "fg") return (_color: string, text: string) => { paletteCalls.push(palette.name); return palette.ansi + text + "\x1b[39m" }
    if (prop === "bold") return (text: string) => "\x1b[1m" + text + "\x1b[22m"
    if (prop === "bg") return (_color: string, text: string) => { backgrounds++; return "\x1b[41m" + text + "\x1b[49m" }
    return undefined
  },
})
const cached = new FileChangesPanel(six, proxyTheme)
const first = cached.render(80)
const calls = paletteCalls.length
check("cached Panel returns the same lines without theme work", cached.render(80) === first && paletteCalls.length === calls)
check("setItems with identical items preserves cached lines", !cached.setItems(six) && cached.render(80) === first)
const resized = cached.render(40)
check("resize makes fresh width-bounded cached lines", resized !== first && fits(resized, 40) && cached.render(40) === resized)
const changed = [...six, item("newest.ts")]
check("new item-array identity invalidates cache", cached.setItems(changed) && cached.render(40) !== resized)
const beforeTheme = cached.render(80)
palette = { name: "second", ansi: "\x1b[32m" }
const afterTheme = cached.render(80)
check("stable theme Proxy refreshes colors and cached lines", afterTheme !== beforeTheme && afterTheme.some((line) => line.includes("\x1b[32m")) && afterTheme.every((line) => !line.includes("\x1b[31m")))
check("theme update keeps plain text intact", stripTerminalSequences(afterTheme.join("\n")) === stripTerminalSequences(beforeTheme.join("\n")))
cached.invalidate()
check("unrelated Pi invalidation preserves unchanged immutable cached rows", cached.render(80) === afterTheme)
check("Panel never applies a background color", backgrounds === 0 && first.concat(afterTheme).every((line) => !/\x1b\[(?:4[0-9]|48);?/.test(line)))

const themedList = list([item("theme-sensitive.ts")], 24, proxyTheme)
const listBefore = themedList.component.render(120)
palette = { name: "third", ansi: "\x1b[34m" }
themedList.component.invalidate()
const listAfter = themedList.component.render(120)
check("List invalidation reads current Proxy colors for rows", listAfter[1]?.includes("\x1b[34m") === true && !listAfter.join("").includes("\x1b[32m"))
check("List theme update keeps plain text intact", stripTerminalSequences(listBefore.join("\n")) === stripTerminalSequences(listAfter.join("\n")))

const many = Array.from({ length: 200 }, (_, i) => item(`full/path/file-${String(i + 1).padStart(3, "0")}.ts`, { touchedThisPrompt: false }))
const oldTimeout = globalThis.setTimeout
const oldInterval = globalThis.setInterval
let timers = 0
try {
  globalThis.setTimeout = ((..._args: any[]) => { timers++; throw new Error("unexpected scrollbar timeout") }) as any
  globalThis.setInterval = ((..._args: any[]) => { timers++; throw new Error("unexpected scrollbar interval") }) as any
  const scroll = list(many)
  const start = scroll.component.render(120)
  check("200-file List starts at the first row, not the last", start[1]?.includes("file-001.ts") === true && !start.join("\n").includes("file-200.ts"))
  check("List viewport is bounded by the shared overlay height", start.length === listGeometry(24).maxHeight)
  scroll.component.handleInput("\x1b[F") // End
  const end = scroll.component.render(120)
  check("End reaches the final row of all 200 files", end.some((line) => line.includes("file-200.ts")) && end.at(-1)?.includes("/200 lines") === true)
  check("footer keeps a numeric range of total lines", /\d+–200\/200 lines/.test(plain(end.at(-1) ?? "")))
  scroll.component.handleInput("\x1b[H") // Home
  check("Home returns to the first row", scroll.component.render(120)[1]?.includes("file-001.ts") === true)
  scroll.component.handleInput("\x1b[6~") // PageDown
  const page = listGeometry(24).maxHeight - 2
  check("PageDown advances by the viewport", scroll.component.render(120)[1]?.includes(`file-${String(page + 1).padStart(3, "0")}.ts`) === true)
  scroll.component.handleInput("\x1b[5~") // PageUp
  check("PageUp returns by the viewport", scroll.component.render(120)[1]?.includes("file-001.ts") === true)
  for (let i = 0; i < 20; i++) scroll.component.handleInput("\x1b[6~")
  check("bounded PageDown sequence reaches final file", scroll.component.render(120).some((line) => line.includes("file-200.ts")))
  const renderCount = scroll.state.renders
  scroll.component.handleInput("unhandled")
  check("unhandled input does not request a render", scroll.state.renders === renderCount)
  scroll.component.handleInput("\x1b") // Escape
  check("Escape closes the full List", scroll.state.closed === 1)
  check("scrolling requests renders", scroll.state.renders > 0)
  check("hidden scrollbar does not schedule timers", timers === 0)
} finally {
  globalThis.setTimeout = oldTimeout
  globalThis.setInterval = oldInterval
}
const cachedResize = list(many, 24)
cachedResize.component.render(120)
cachedResize.component.handleInput("\x1b[B")
check("Down scrolls one line", cachedResize.component.render(120)[1]?.includes("file-002.ts") === true)
cachedResize.component.handleInput("\x1b[A")
check("Up scrolls one line", cachedResize.component.render(120)[1]?.includes("file-001.ts") === true)
cachedResize.tui.terminal.rows = 12
check("List adapts viewport height on resize", cachedResize.component.render(80).length === listGeometry(12).maxHeight)
const allRows = scrollAll(list(many, 24).component, 120)
check("full List is not truncated and reaches every complete path", many.every((change) => allRows.some((row) => row.includes(change.path))))
check("full List shows no overflow cutoff", !allRows.some((row) => row.includes("more · /filechanges")))
const wrappedPath = "deep/".repeat(25) + "final-name.ts"
const wrappedList = list([item(wrappedPath)], 24)
const wrapped = wrappedList.component.render(20)
const wrappedRows = scrollAll(wrappedList.component, 20)
check("List wraps full paths instead of shortening them", fits(wrapped, 20) && wrappedRows.join("").includes(wrappedPath) && !wrappedRows.join("").includes("…"))
const customKeys = host()
customKeys.keybindings.matches = (data: string, action: string) => data === "cancel-custom" && action === "tui.select.cancel"
const custom = new FileChangesList(many, plainTheme, customKeys.tui, customKeys.keybindings, customKeys.done)
custom.render(80)
custom.handleInput("cancel-custom")
check("List honors configured cancel keybindings", customKeys.state.closed === 1)
const pageKeys = host()
pageKeys.keybindings.matches = (data: string, action: string) => data === "page-custom" && action === "tui.select.pageDown"
const paging = new FileChangesList(many, plainTheme, pageKeys.tui, pageKeys.keybindings, pageKeys.done)
paging.render(80)
paging.handleInput("page-custom")
check("List honors configured page keybindings", paging.render(80)[1]?.includes(`file-0${listGeometry(24).maxHeight - 1}.ts`) === true)
const ctrl = list(many)
ctrl.component.handleInput("\x03")
check("Ctrl+C also closes the List", ctrl.state.closed === 1)

// Distinct SGR codes per semantic role prove roles, not just text. Bold never changes the role.
const ROLE_CODES: Record<string, number> = { accent: 101, muted: 102, dim: 103, text: 104, success: 105, warning: 106, error: 107,
  toolDiffAdded: 108, toolDiffRemoved: 109, borderMuted: 110 }
let roleBackgrounds = 0
const roleTheme = { colors: { id: "roles" },
  fg: (role: string, text: string) => `\x1b[38;5;${ROLE_CODES[role] ?? 199}m${text}\x1b[39m`,
  bg: (_role: string, text: string) => { roleBackgrounds++; return text },
  bold: (text: string) => `\x1b[1m${text}\x1b[22m` } as unknown as Theme
const roleOf = new Map(Object.entries(ROLE_CODES).map(([role, code]) => [code, role]))
function segments(line: string): { role: string; text: string }[] {
  const out: { role: string; text: string }[] = []
  for (const m of line.matchAll(/\x1b\[38;5;(\d+)m(.*?)\x1b\[39m/g))
    out.push({ role: roleOf.get(Number(m[1])) ?? `unknown-${m[1]}`, text: m[2].replace(/\x1b\[(?:1|22)m/g, "") })
  return out
}
const roleOfText = (line: string, text: string) => segments(line).find((s) => s.text === text)?.role

const rolePanel = new FileChangesPanel([item("a.ts"), item("b.ts")], roleTheme, [{ number: 1, files: [{ path: "a.ts", absPath: "/fixture/a.ts" }] }], 1)
const roleRow = rolePanel.render(120)[0]
check("Panel gutter and command hint are dim", roleOfText(roleRow, "│ ") === "dim" && roleOfText(roleRow, "/filechanges") === "dim")
check("Panel label and count use accent", segments(roleRow).some((s) => s.role === "accent" && s.text === "Changes: 2 files"))
check("Panel Round metadata is muted and separators are dim", roleOfText(roleRow, "Round 1: 1 file") === "muted" && segments(roleRow).filter((s) => s.text === " · ").every((s) => s.role === "dim"))
check("Panel plain text keeps the approved contract", stripTerminalSequences(roleRow) === "│ Changes: 2 files · +6/-4 · 2 mod · Round 1: 1 file · /filechanges")
check("Panel totals use diff roles and Kind counts use Kind roles", roleOfText(roleRow, "+6") === "toolDiffAdded" && roleOfText(roleRow, "-4") === "toolDiffRemoved" && roleOfText(roleRow, "2 mod") === "warning")
check("Panel row starts with the accent label after the gutter", segments(roleRow).slice(0, 2).map((s) => s.role).join() === "dim,accent")
const roleResizeLines = [0, 1, 20, 40, 80, 120].map((w) => ({ w, lines: rolePanel.render(w) }))
check("Themed Panel stays one width-safe row at every width", roleResizeLines.every(({ w, lines }) => lines.length === 1 && fits(lines, w)))
check("Narrow themed Panel drops Round before the command hint", !stripTerminalSequences(rolePanel.render(40)[0]).includes("Round") && stripTerminalSequences(rolePanel.render(40)[0]).includes("/filechanges"))
check("Panel never requests a background role", roleBackgrounds === 0)

const roleRounds: readonly FileChangesRound[] = [{ number: 3, files: [{ path: "reverted.txt", absPath: "/fixture/reverted.txt" }] },
  { number: 1, files: [{ path: "a.ts", absPath: "/fixture/a.ts" }] }]
const roleHost = host(208)
const roleList = new FileChangesList([item("new.ts", { kind: "created", added: 2, removed: 0, repoState: "staged" })], roleTheme, roleHost.tui, roleHost.keybindings, roleHost.done, roleRounds).render(120)
const rowWith = (text: string) => roleList.findIndex((line) => plain(line).includes(text))
const cumulativeAt = rowWith("Session set (cumulative)")
check("List top border uses the Session set label with accent", roleOfText(roleList[0], "Session set: 1 file") === "accent" && roleOfText(roleList[0], "/filechanges") === "text")
check("frame corners and sides use borderMuted", roleList[0].startsWith("\x1b[38;5;110m╭") && roleList.at(-1)!.startsWith("\x1b[38;5;110m╰") && segments(roleList[1]).some((s) => s.role === "borderMuted" && s.text === "│ ") && segments(roleList[1]).some((s) => s.role === "borderMuted" && s.text === " │"))
check("Round headings use accent for the number and muted for the count", roleOfText(roleList[rowWith("Round 3")], "Round 3") === "accent" && roleOfText(roleList[rowWith("Round 3")], ": 1 file touched") === "muted")
check("cumulative heading uses accent", cumulativeAt > 0 && segments(roleList[cumulativeAt]).some((s) => s.role === "accent" && s.text === "Session set (cumulative)"))
check("historical paths stay neutral text", roleOfText(roleList[rowWith("reverted.txt")], "reverted.txt") === "text" && roleOfText(roleList[rowWith("a.ts")], "a.ts") === "text")
check("Round history carries no current kind, count or Repo state roles", roleList.slice(1, cumulativeAt).every((line) =>
  segments(line).every((s) => !["success", "warning", "error", "toolDiffAdded", "toolDiffRemoved"].includes(s.role))))
const currentRow = roleList[cumulativeAt + 1]
check("current rows keep semantic kind, count and Repo state roles", roleOfText(currentRow, "created  ") === "success" && roleOfText(currentRow, "+2") === "toolDiffAdded" && roleOfText(currentRow, "staged") === "accent")
check("themed List uses no background", roleBackgrounds === 0)

const emptyHost = host(24)
const emptyLines = new FileChangesList([], roleTheme, emptyHost.tui, emptyHost.keybindings, emptyHost.done).render(80)
check("empty List explains the empty Session set", bodyHas(emptyLines, "No files changed this session."))
check("empty List header and message use approved roles", roleOfText(emptyLines[0], "Session set: 0 files") === "accent" && roleOfText(emptyLines[1], "No files changed this session.") === "muted")
check("empty List keeps the close hint", stripTerminalSequences(emptyLines.at(-1) ?? "").includes("Escape closes"))
check("empty List fits every width", [0, 1, 20, 40, 80, 120].every((w) => fits(new FileChangesList([], roleTheme, emptyHost.tui, emptyHost.keybindings, emptyHost.done).render(w), w)))
const emptyClose = host(24)
const emptyList = new FileChangesList([], plainTheme, emptyClose.tui, emptyClose.keybindings, emptyClose.done)
emptyList.render(80)
emptyList.handleInput("\x1b")
emptyList.handleInput("\x03")
check("empty List closes only from Escape or Ctrl+C", emptyClose.state.closed === 2)
const idle = new FileChangesList([], plainTheme, emptyClose.tui, emptyClose.keybindings, emptyClose.done)
idle.render(80); idle.handleInput("x")
check("other keys leave the empty List open", emptyClose.state.closed === 2)

const colorCache = new FileChangesPanel([item("a.ts")], roleTheme)
const roleFirst = colorCache.render(80)
check("same theme colors and width reuse themed Panel lines", colorCache.render(80) === roleFirst)
;(roleTheme as any).colors = { id: "changed" }
check("changed theme colors rebuild themed Panel lines", colorCache.render(80) !== roleFirst)


// Frame layout, responsive priorities and shared overlay geometry.
const mixedKinds = [item("n.ts", { kind: "created", added: 4, removed: 0 }), item("m.ts", { kind: "modified", added: 1, removed: 2 }),
  item("d.ts", { kind: "deleted", added: 0, removed: 5 }), item("b.bin", { kind: "modified", binary: true, added: 9, removed: 9 })]
const kindRounds: readonly FileChangesRound[] = [{ number: 7, files: [{ path: "n.ts", absPath: "/fixture/n.ts" }, { path: "m.ts", absPath: "/fixture/m.ts" }] }]
const kindPanel = new FileChangesPanel(mixedKinds, roleTheme, kindRounds, 7)
const kindRow = kindPanel.render(160)[0]
check("Panel shows totals, Kind counts, Round and hint in order", plain(kindRow) === "│ Changes: 4 files · +5/-7 · 1 new 2 mod 1 del · Round 7: 2 files · /filechanges")
check("Panel Kind words use Kind roles and Round stays muted", roleOfText(kindRow, "1 new") === "success" && roleOfText(kindRow, "2 mod") === "warning" && roleOfText(kindRow, "1 del") === "error" && roleOfText(kindRow, "Round 7: 2 files") === "muted")
const textAt = (w: number) => plain(kindPanel.render(w)[0])
check("Panel at 80 keeps Round but drops Kinds", textAt(60).includes("Round 7") && !textAt(60).includes("new") && textAt(60).includes("+5/-7"))
check("Panel at 45 drops Round but keeps totals", !textAt(45).includes("Round") && textAt(45).includes("+5/-7") && textAt(45).includes("/filechanges"))
check("Panel at 40 drops totals and keeps title and hint", textAt(40) === "│ Changes: 4 files · /filechanges")
check("Panel truncates the final row when even the title does not fit", fits(kindPanel.render(12), 12) && fits(kindPanel.render(5), 5))
const aggHost = { reads: 0 }
const countingItems = Object.freeze(mixedKinds.map((it) => new Proxy(it, { get: (t, k) => { if (k === "added" || k === "removed" || k === "kind") aggHost.reads++; return (t as any)[k] } })))
const aggPanel = new FileChangesPanel(countingItems, plainTheme, kindRounds, 7)
const readsAtBuild = aggHost.reads
aggPanel.render(120); aggPanel.render(80); aggPanel.render(40); aggPanel.invalidate(); aggPanel.render(100)
check("aggregates are computed at construction, not per render", aggHost.reads === readsAtBuild)
const sameIdentity = aggHost.reads
aggPanel.setItems(countingItems, kindRounds, 8)
check("round-only change does not recompute item aggregates", aggHost.reads === sameIdentity)
check("new item identity recomputes aggregates", aggPanel.setItems([item("z.ts", { added: 1, removed: 0 })], kindRounds, 8) && plain(aggPanel.render(120)[0]).includes("+1/-0 · 1 mod"))
check("history-only Panel has no zero totals or Kind counts", !plain(historyPanel.render(120)[0]).includes("+0") && !plain(historyPanel.render(120)[0]).includes(" new"))

const frameHost = host(24)
const frameLines = new FileChangesList([item("a.ts", { kind: "created", added: 1, removed: 0 })], plainTheme, frameHost.tui, frameHost.keybindings, frameHost.done, kindRounds).render(100)
check("List is a rounded frame with top and bottom corners", frameLines[0].startsWith("╭") && frameLines[0].endsWith("╮") && frameLines.at(-1)!.startsWith("╰") && frameLines.at(-1)!.endsWith("╯"))
check("List top border carries the command and Session set counts", frameLines[0].includes("/filechanges") && frameLines[0].includes("Session set: 1 file"))
check("every framed body row has side borders at one width", frameLines.slice(1, -1).every((line) => line.startsWith("│ ") && line.endsWith(" │") && visibleWidth(line) === 100))
check("wide footer keeps range, keys and the close hint", /1–\d+\/\d+ lines/.test(frameLines.at(-1)!) && frameLines.at(-1)!.includes("Escape closes") && frameLines.at(-1)!.includes("PgUp/PgDn"))
check("framed List at 40 columns keeps range and close hint", plain(new FileChangesList(many, plainTheme, frameHost.tui, frameHost.keybindings, frameHost.done).render(40).at(-1)!).includes("Escape closes"))
check("narrow top border keeps the Session set counts over the command name", plain(new FileChangesList(many, plainTheme, frameHost.tui, frameHost.keybindings, frameHost.done).render(40)[0]).includes("Session set: 200 files") && !plain(new FileChangesList(many, plainTheme, frameHost.tui, frameHost.keybindings, frameHost.done).render(40)[0]).includes("/filechanges"))
check("framed footer at 40 columns keeps the numeric line range", /\d+–\d+\/\d+ lines/.test(plain(new FileChangesList(many, plainTheme, frameHost.tui, frameHost.keybindings, frameHost.done).render(40).at(-1)!)))
const tinyFooter = plain(new FileChangesList(many, plainTheme, frameHost.tui, frameHost.keybindings, frameHost.done).render(20).at(-1)!)
check("narrow framed footer shrinks but keeps the close hint", tinyFooter.includes("Escape closes") && tinyFooter.startsWith("╰") && visibleWidth(tinyFooter) === 20)
for (const width of [0, 1, 7, 8, 20, 40, 80, 120]) {
  for (const rows of [6, 12, 24, 40]) {
    const h = host(rows)
    const output = new FileChangesList(many, plainTheme, h.tui, h.keybindings, h.done, kindRounds).render(width)
    const label = `List width ${width}, rows ${rows}`
    check(`${label} fits width and the shared height`, fits(output, width) && output.length <= (width ? listGeometry(rows).maxHeight : 0))
    if (width >= 8) check(`${label} is framed with a footer`, output[0].startsWith("╭") && output.at(-1)!.startsWith("╰") && (width < 20 || plain(output.at(-1)!).includes("Escape closes")))
    if (width >= 1 && width < 8) check(`${label} falls back to unframed rows`, !output.some((line) => /[╭╰│]/.test(line)) && output.length >= 2)
  }
}
const emptyFrame = new FileChangesList([], plainTheme, frameHost.tui, frameHost.keybindings, frameHost.done).render(80)
check("empty framed List keeps the message and close hint", bodyHas(emptyFrame, "No files changed this session.") && plain(emptyFrame.at(-1)!).includes("Escape closes") && emptyFrame.length === 3)

check("framed List never exceeds the shared height and leaves the bottom margin at every supported row count", [6, 12, 24, 40].every((rows) => {
  const g = listGeometry(rows)
  const h = host(rows)
  return new FileChangesList(many, plainTheme, h.tui, h.keybindings, h.done, kindRounds).render(100).length <= g.maxHeight && g.margin.bottom + g.margin.top + g.maxHeight <= rows
}))
check("shared geometry never exceeds the terminal", [1, 2, 3, 4, 5, 6, 12, 24, 40, 100].every((rows) => {
  const g = listGeometry(rows)
  return g.margin.top + g.margin.bottom + g.maxHeight <= Math.max(rows, g.maxHeight) && g.maxHeight >= 1
}))
check("shared geometry uses the approved 24 row layout", JSON.stringify(listGeometry(24)) === JSON.stringify({ margin: { top: 1, right: 1, bottom: 5, left: 1 }, maxHeight: 16 }))
const dynamicRows = { value: 40 }
const dynamicOptions = listOverlayOptions(() => dynamicRows.value)
const tallHeight = dynamicOptions.maxHeight
dynamicRows.value = 12
check("overlay options follow terminal resizes", tallHeight === listGeometry(40).maxHeight && dynamicOptions.maxHeight === listGeometry(12).maxHeight && dynamicOptions.anchor === "bottom-center" && dynamicOptions.width === "100%")


const cachedFrame = list(many)
const cachedFrameFirst = cachedFrame.component.render(80)
check("unchanged framed List reuses the rendered lines", cachedFrame.component.render(80) === cachedFrameFirst)
cachedFrame.component.handleInput("\x1b[6~")
const cachedFramePage = cachedFrame.component.render(80)
check("paging rebuilds the viewport and keeps unchanged rows cached", cachedFramePage !== cachedFrameFirst && cachedFrame.component.render(80) === cachedFramePage)
cachedFrame.component.invalidate()
check("List invalidation rebuilds framed colors", cachedFrame.component.render(80) !== cachedFramePage)

const copyHost = host()
let selection = true, copies = 0
Object.assign(copyHost.tui, {
  hasActiveSelection: () => selection,
  copyActiveSelectionToClipboard: async () => { copies++; return true },
})
copyHost.keybindings.matches = (data: string, action: string) => action === "app.message.copy" && ["\x18", "\x1b[99;9u", "custom-copy"].includes(data)
const copyList = new FileChangesList(many, plainTheme, copyHost.tui, copyHost.keybindings, copyHost.done)
copyList.render(80)
for (const key of ["\x18", "\x1b[99;9u", "custom-copy"]) copyList.handleInput(key)
check("List honors configured Ctrl+X, Cmd+C and custom copy bindings", copies === 3)
check("copy leaves the List open and does not scroll", copyHost.state.closed === 0 && copyHost.state.renders === 0)
selection = false
copyList.handleInput("\x18")
check("copy with no selection does not copy unrelated text", copies === 3 && copyHost.state.closed === 0)
copyList.handleInput("\x03")
check("Ctrl+C still closes the List after copy", copyHost.state.closed === 1)
const regularCopyHost = host()
regularCopyHost.keybindings.matches = (data: string, action: string) => data === "\x18" && action === "app.message.copy"
const regularCopyList = new FileChangesList(many, plainTheme, regularCopyHost.tui, regularCopyHost.keybindings, regularCopyHost.done)
try { regularCopyList.handleInput("\x18"); check("regular-mode copy without fullscreen selection APIs is harmless", true) }
catch { check("regular-mode copy without fullscreen selection APIs is harmless", false) }

console.log(failures === 0 ? `\nALL PASS (${checks} checks)` : `\n${failures} FAILURES (${checks} checks)`)
process.exitCode = failures === 0 ? 0 : 1
