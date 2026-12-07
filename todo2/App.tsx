import { computed, effect, Image, mount, Scroll, signal, Storage, Text, View, type ContextMenuEvent, type InputRef } from "nsh";
import type { JSX } from "nsh/jsx-runtime";
import { createRichEditor, Input, RichEditor, Slider, Switch, toggleMark, type RichEditorSession } from "nsh/base";
import { Application, currentWindow, displays, GlobalShortcut, Menu, Tray, Window } from "nsh/desktop";
import { Backup, IslandInput, Settings, Tasks, Webhooks, type Channel, type Task } from "todo2/native";
import icAlarm from "./assets/icons/alarm.svg";
import icAlert from "./assets/icons/alert.svg";
import icCheck from "./assets/icons/check.svg";
import icCheckBold from "./assets/icons/check-bold.svg";
import icChevronDown from "./assets/icons/chevron-down.svg";
import icChevronLeft from "./assets/icons/chevron-left.svg";
import icChevronRight from "./assets/icons/chevron-right.svg";
import icChevronUp from "./assets/icons/chevron-up.svg";
import icDockLeft from "./assets/icons/dock-left.svg";
import icDockRight from "./assets/icons/dock-right.svg";
import icEdit from "./assets/icons/edit.svg";
import icEnter from "./assets/icons/enter.svg";
import icNote from "./assets/icons/note.svg";
import icTodoList from "./assets/icons/todo-list.svg";
import icTrash from "./assets/icons/trash.svg";

// 沿用原项目字体栈，避免回落到系统默认粗黑体。
const FONT_FAMILY = '"Segoe UI Variable Display", "Segoe UI", "Microsoft YaHei UI", system-ui, sans-serif';

// 界面字体缺 ⚙ ⏰ ⋯ ↵ ⌃ ⌄ 等字形会显示成方块，图标一律用 SVG 模板图按 tintColor 着色。
function Icon(props: { src: typeof icCheck; size?: number; width?: number; height?: number; color: string }) {
  return <Image src={props.src} style={{ width: props.width ?? props.size ?? 12, height: props.height ?? props.size ?? 12, flexShrink: 0, objectFit: "contain", tintColor: props.color }} />;
}

// 曜石一体舱（Obsidian Pod）色阶：高密度深色表面阶梯杜绝浅色桌面文字穿透，单点翡翠绿承载焦点。
const GREEN = "#5CE0A0";
const GREEN_SOFT = "rgba(92,224,160,0.13)";
const GREEN_BORDER = "rgba(92,224,160,0.32)";
const GREEN_INK = "#0B2117";
const CYAN = "#8CC8DC";
const CYAN_SOFT = "rgba(140,200,220,0.11)";
const DANGER = "#EB5757";
const RED_TEXT = "#FF9B96";
const DANGER_SOFT = "rgba(235,87,87,0.12)";
const DANGER_BORDER = "rgba(235,87,87,0.34)";
const CARD_BG = "#191C22";
const ROW_BG = "#171A20";
const ROW_HOVER = "#1F232B";
const INPUT_BG = "#0D0F13";
const TEXT = "#F0F2F5";
const SECONDARY = "#9BA1AE";
const FAINT = "#687080";
const HAIRLINE = "rgba(255,255,255,0.08)";
const GLASS_BORDER = "rgba(255,255,255,0.14)";

// NSH 透明窗口不模糊宿主桌面底层内容，将 70%~100% 映射为 0.85~0.975 的高密度不透明度区间以保证浅色背景可读性。
function shellAlpha() {
  const ratio = (Math.min(100, Math.max(70, opacity())) - 70) / 30;
  return (0.85 + ratio * 0.125).toFixed(3);
}

const tasks = signal<Task[]>([]);
const expanded = signal(false);
const draft = signal("");
const error = signal("");
const page = signal<"today" | "history" | "settings">("today");
const history = signal<Task[]>([]);
const historyMonth = signal("");
const selectedDay = signal("");
const autostart = signal(false);
const dueTasks = signal<Task[]>([]);
const missedReminder = signal(false);
let firstReminderScan = true;
const dockMode = signal<"none" | "left" | "right" | "top">("none");
const topDock = signal(true);
const opacity = signal(100);
const dataMessage = signal("");
const resetDone = signal(false);
const pillHovered = signal(false);
const inputFocusedSig = signal(false);
const channels = signal<Channel[]>([]);
const activeWebhookPlatform = signal<Channel["platform"]>("wecom");
const webhookDirty = signal(false);
const webhookBusy = signal(false);
const webhookPlatforms = [
  { platform: "wecom", name: "企业微信", placeholder: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…" },
  { platform: "feishu", name: "飞书", placeholder: "https://open.feishu.cn/open-apis/bot/v2/hook/…" },
  { platform: "dingtalk", name: "钉钉", placeholder: "https://oapi.dingtalk.com/robot/send?access_token=…" },
] as const;
const webhookMessage = signal("");
const editingId = signal<number | null>(null);
const pillMenu = signal(false);
const editMode = signal<"title" | "remind" | "note">("title");
const editTitle = signal("");
const editReminder = signal("");
let noteEditor: RichEditorSession | null = null;
const pointerInside = signal<boolean | null>(null);
const backupBusy = signal(false);
let quickInput: InputRef | null = null;
type IslandBounds = { origin: { x: number; y: number }; size: { width: number; height: number } };
// 窗口移动与缩放异步，锚点统一取目标几何缓存，避免写后立刻回读拿到旧值。
let targetBounds: IslandBounds | null = null;
let dragStartBounds: IslandBounds | null = null;
let pendingBounds: IslandBounds | null = null;
let moveSettleTimer: ReturnType<typeof setTimeout> | undefined;
let expandTimer: ReturnType<typeof setTimeout> | undefined;
let collapseTimer: ReturnType<typeof setTimeout> | undefined;
let pointerWatchTimer: ReturnType<typeof setInterval> | undefined;
let expandCursor: { x: number; y: number } | null = null;
let enteredPhysically = false;
let opacitySaveTimer: ReturnType<typeof setTimeout> | undefined;
let dataMessageTimer: ReturnType<typeof setTimeout> | undefined;
let resetDoneTimer: ReturnType<typeof setTimeout> | undefined;
let island: ReturnType<typeof currentWindow> | null = null;

const EDGE_SNAP_PX = 36;
const TOP_GAP = 8;
const EDGE_GAP = 10;
const EXPAND_DELAY = 150;
const COLLAPSE_DELAY = 100;

function isOverdue(task: Task) {
  return task.status === 0 && task.remindAt != null && task.remindFiredAt != null;
}

function fmtHHMM(ts: number) {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function fmtRemindLabel(ts: number) {
  const d = new Date(ts);
  const now = new Date();
  const dayStart = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const dayDiff = Math.round((dayStart(d) - dayStart(now)) / 86_400_000);
  const hhmm = fmtHHMM(ts);
  if (dayDiff === 0) return hhmm;
  if (dayDiff === 1) return `明天 ${hhmm}`;
  return `${d.getMonth() + 1}/${d.getDate()} ${hhmm}`;
}

function parseQuickSyntax(raw: string): { title: string; remindAt: number | null } {
  const m = raw.match(/(明天|后天)?\s*([0-9]{1,2}):([0-9]{2})/);
  if (!m) return { title: raw.trim(), remindAt: null };
  const at = new Date();
  at.setHours(Number(m[2]), Number(m[3]), 0, 0);
  at.setDate(at.getDate() + (m[1] === "明天" ? 1 : m[1] === "后天" ? 2 : at.getTime() <= Date.now() ? 1 : 0));
  const remindAt = Number(m[2]) < 24 && Number(m[3]) < 60 ? at.getTime() : null;
  const title = remindAt === null ? raw.trim() : raw.replace(m[0], "").trim() || raw.trim();
  return { title, remindAt };
}

function parseReminderInput(raw: string): number | null | "invalid" {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{1,2}-\d{1,2}\s+\d{1,2}:\d{2}$/.test(trimmed)) {
    const [ymd, hm] = trimmed.split(/\s+/);
    const [y, mo, d] = ymd.split("-").map(Number);
    const [h, mi] = hm.split(":").map(Number);
    if (h >= 24 || mi >= 60) return "invalid";
    const dt = new Date(y, mo - 1, d, h, mi, 0, 0);
    return Number.isFinite(dt.getTime()) ? dt.getTime() : "invalid";
  }
  const quick = parseQuickSyntax(trimmed);
  if (quick.remindAt !== null && quick.title === trimmed) return quick.remindAt;
  const onlyTime = trimmed.match(/^(明天|后天)?\s*([0-9]{1,2}):([0-9]{2})$/);
  if (onlyTime && Number(onlyTime[2]) < 24 && Number(onlyTime[3]) < 60) {
    return parseQuickSyntax(`_ ${trimmed}`).remindAt ?? "invalid";
  }
  const fallback = new Date(trimmed.replace(" ", "T")).getTime();
  return Number.isFinite(fallback) ? fallback : "invalid";
}

function refresh() {
  try {
    tasks.set(Tasks.today());
    error.set("");
  } catch (e) {
    error.set(String(e));
  }
}

function currentArea() {
  return island?.state()?.display?.visibleBounds ?? displays().find((display) => display.primary)?.visibleBounds ?? null;
}

function clampOrigin(origin: { x: number; y: number }, size: { width: number; height: number }, area: IslandBounds) {
  const maxX = Math.max(area.origin.x, area.origin.x + area.size.width - size.width);
  const maxY = Math.max(area.origin.y, area.origin.y + area.size.height - size.height);
  return {
    x: Math.min(maxX, Math.max(area.origin.x, Math.round(origin.x))),
    y: Math.min(maxY, Math.max(area.origin.y, Math.round(origin.y))),
  };
}

function applyWindowBounds(next: IslandBounds) {
  if (!island) return;
  targetBounds = next;
  dragStartBounds = null;
  island.setBounds(next);
}

function clearHoverTimers() {
  if (expandTimer) { clearTimeout(expandTimer); expandTimer = undefined; }
  if (collapseTimer) { clearTimeout(collapseTimer); collapseTimer = undefined; }
}

function scheduleExpand() {
  if (collapseTimer) { clearTimeout(collapseTimer); collapseTimer = undefined; }
  if (dockMode() !== "none" || expanded() || pillMenu()) return;
  if (expandTimer) clearTimeout(expandTimer);
  expandTimer = setTimeout(() => {
    expandTimer = undefined;
    if (pointerInside() && !pillMenu() && !IslandInput.isMoving()) changeMode(true);
  }, EXPAND_DELAY);
}

function scheduleCollapse() {
  if (expandTimer) { clearTimeout(expandTimer); expandTimer = undefined; }
  if (collapseTimer) clearTimeout(collapseTimer);
  collapseTimer = setTimeout(() => {
    collapseTimer = undefined;
    if (!canCollapse()) return;
    if (moveSettleTimer !== undefined || IslandInput.isMoving()) scheduleCollapse();
    else changeMode(false);
  }, COLLAPSE_DELAY);
}

function stopPointerWatch() {
  if (pointerWatchTimer) { clearInterval(pointerWatchTimer); pointerWatchTimer = undefined; }
  expandCursor = null;
  enteredPhysically = false;
}

// Win32 在捕获释放（如拖滑条出界松手）或模态菜单关闭后不补发 WM_MOUSELEAVE，展开期间轮询兜底。
function startPointerWatch() {
  stopPointerWatch();
  pointerWatchTimer = setInterval(() => {
    if (!expanded() || dockMode() !== "none") { stopPointerWatch(); return; }
    const state = IslandInput.pointerState();
    if (!state) return;
    if (!expandCursor) expandCursor = { x: state.x, y: state.y };
    const cursorMoved = state.x !== expandCursor.x || state.y !== expandCursor.y;
    if (state.inside) {
      enteredPhysically = true;
      if (collapseTimer) { clearTimeout(collapseTimer); collapseTimer = undefined; }
      if (pointerInside() !== true) pointerInside.set(true);
    } else if (!state.pressed && (enteredPhysically || cursorMoved) && pointerInside() === true) {
      pointerInside.set(false);
    } else if (!state.pressed && pointerInside() === false && !collapseTimer && canCollapse()) {
      scheduleCollapse();
    }
  }, 120);
}

function changeMode(open: boolean) {
  if (!island || dockMode() !== "none" || expanded() === open) return;
  clearHoverTimers();
  if (open && pointerInside() === false) pointerInside.set(null);
  if (!open) {
    stopPointerWatch();
    inputFocusedSig.set(false);
    if (page() === "history" || (page() === "settings" && !webhookDirty())) {
      page.set("today");
    }
  }
  expanded.set(open);
  if (open) startPointerWatch();
  const base = targetBounds ?? island.state()?.bounds;
  const size = { width: open ? 420 : 380, height: open ? 580 : 64 };
  if (!base) {
    island.setBounds({ size });
    return;
  }
  const area = currentArea();
  const rawOrigin = { x: base.origin.x + (base.size.width - size.width) / 2, y: base.origin.y };
  const origin = area ? clampOrigin(rawOrigin, size, area) : rawOrigin;
  applyWindowBounds({ origin, size });
}

function canCollapse() {
  const editingInput = inputFocusedSig() && island?.state()?.focused !== false;
  return expanded() && pointerInside() === false && editingId() === null
    && !pillMenu() && !editingInput && !backupBusy();
}

function dock(side: "left" | "right" | "top") {
  if (!island) return;
  const area = currentArea();
  if (!area) return;
  clearHoverTimers();
  stopPointerWatch();
  if (moveSettleTimer) { clearTimeout(moveSettleTimer); moveSettleTimer = undefined; }
  pendingBounds = null;
  pointerInside.set(null);
  pillHovered.set(false);
  const base = targetBounds ?? island.state()?.bounds;
  dockMode.set(side);
  expanded.set(false);
  pillMenu.set(false);
  editingId.set(null);
  noteEditor = null;
  inputFocusedSig.set(false);
  const size = side === "top" ? { width: 100, height: 16 } : { width: 16, height: 100 };
  let x: number;
  let y: number;
  if (side === "top") {
    // 顶部停靠保留当前水平中心，而不是强行跳回屏幕正中。
    const centerX = base ? base.origin.x + base.size.width / 2 : area.origin.x + area.size.width / 2;
    x = Math.min(Math.max(area.origin.x, area.origin.x + area.size.width - size.width), Math.max(area.origin.x, Math.round(centerX - size.width / 2)));
    y = area.origin.y;
  } else {
    x = side === "left" ? area.origin.x : area.origin.x + area.size.width - size.width;
    y = Math.round(area.origin.y + (area.size.height - size.height) / 2);
  }
  applyWindowBounds({ origin: { x, y }, size });
  void Storage.setItem("island-mode", side);
  void Storage.setItem("island-position", JSON.stringify({ x, y }));
}

function undock() {
  if (!island || dockMode() === "none") return;
  const side = dockMode();
  const area = currentArea();
  if (!area) return;
  clearHoverTimers();
  const base = targetBounds ?? island.state()?.bounds;
  const size = { width: 380, height: 64 };
  let origin: { x: number; y: number };
  if (side === "top") {
    const centerX = base ? base.origin.x + base.size.width / 2 : area.origin.x + area.size.width / 2;
    origin = clampOrigin({ x: centerX - size.width / 2, y: area.origin.y + TOP_GAP }, size, area);
  } else {
    const y = base ? base.origin.y : area.origin.y + 20;
    const x = side === "left" ? area.origin.x + EDGE_GAP : area.origin.x + area.size.width - size.width - EDGE_GAP;
    origin = clampOrigin({ x, y }, size, area);
  }
  dockHovered.set(false);
  dockMode.set("none");
  applyWindowBounds({ origin, size });
  void Storage.setItem("island-mode", "none");
  void Storage.setItem("island-position", JSON.stringify(origin));
}

function resetPosition() {
  if (!island) return;
  const primary = displays().find((display) => display.primary);
  if (!primary) return;
  clearHoverTimers();
  stopPointerWatch();
  pointerInside.set(null);
  dockHovered.set(false);
  dockMode.set("none");
  expanded.set(false);
  editingId.set(null);
  noteEditor = null;
  inputFocusedSig.set(false);
  const size = { width: 380, height: 64 };
  const origin = {
    x: Math.round(primary.visibleBounds.origin.x + (primary.visibleBounds.size.width - size.width) / 2),
    y: Math.round(primary.visibleBounds.origin.y + TOP_GAP),
  };
  applyWindowBounds({ origin, size });
  void Storage.removeItem("island-position");
  void Storage.setItem("island-mode", "none");
  resetDone.set(true);
  if (resetDoneTimer) clearTimeout(resetDoneTimer);
  resetDoneTimer = setTimeout(() => resetDone.set(false), 1500);
}

function onMoved(bounds: IslandBounds) {
  const reference = dragStartBounds;
  // 只响应正文左键开启的移动，程序性尺寸和位置变化不会触发贴边。
  if (!reference || Math.abs(reference.size.width - bounds.size.width) > 3 || Math.abs(reference.size.height - bounds.size.height) > 3) return;
  targetBounds = bounds;
  clearHoverTimers();
  pendingBounds = bounds;
  if (moveSettleTimer) clearTimeout(moveSettleTimer);
  moveSettleTimer = setTimeout(settleDrag, 180);
}

function settleDrag() {
  moveSettleTimer = undefined;
  if (IslandInput.isMoving()) {
    moveSettleTimer = setTimeout(settleDrag, 180);
    return;
  }
  const bounds = pendingBounds;
  const reference = dragStartBounds;
  pendingBounds = null;
  dragStartBounds = null;
  if (canCollapse()) scheduleCollapse();
  if (!bounds || !reference || dockMode() !== "none") return;
  if (Math.abs(reference.origin.x - bounds.origin.x) <= 1 && Math.abs(reference.origin.y - bounds.origin.y) <= 1) return;
  const area = currentArea();
  if (!area) return;
  const clamped = clampOrigin(bounds.origin, bounds.size, area);
  if (clamped.x - area.origin.x <= EDGE_SNAP_PX) return dock("left");
  if (area.origin.x + area.size.width - (clamped.x + bounds.size.width) <= EDGE_SNAP_PX) return dock("right");
  if (topDock() && clamped.y - area.origin.y <= EDGE_SNAP_PX) return dock("top");
  if (Math.abs(clamped.x - bounds.origin.x) > 1 || Math.abs(clamped.y - bounds.origin.y) > 1) {
    applyWindowBounds({ origin: clamped, size: bounds.size });
  }
  void Storage.setItem("island-mode", "none");
  const pillOrigin = clampOrigin({ x: clamped.x + (bounds.size.width - 380) / 2, y: clamped.y }, { width: 380, height: 64 }, area);
  void Storage.setItem("island-position", JSON.stringify(pillOrigin));
}

function run(action: () => void) {
  try {
    action();
    refresh();
  } catch (e) {
    error.set(String(e));
  }
}

function add() {
  const raw = draft().trim();
  if (!raw) return;
  const parsed = parseQuickSyntax(raw);
  run(() => Tasks.add(parsed.title || raw, parsed.remindAt));
  if (!error()) draft.set("");
}

function localDay(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function loadHistory() {
  run(() => history.set(Tasks.month(historyMonth())));
}

function shiftMonth(delta: number) {
  const [year, month] = historyMonth().split("-").map(Number);
  const next = new Date(year, month - 1 + delta, 1);
  historyMonth.set(localDay(next).slice(0, 7));
  selectedDay.set(localDay(next));
  loadHistory();
}

function openPage(next: "today" | "history" | "settings") {
  if (next !== "today") {
    editingId.set(null);
    noteEditor = null;
  }
  if (next === "history") {
    const today = localDay(new Date());
    historyMonth.set(today.slice(0, 7));
    selectedDay.set(today);
    loadHistory();
  }
  page.set(next);
  if (next === "settings") {
    void Application.launchAtLogin().then((value) => autostart.set(value)).catch((e) => error.set(String(e)));
    run(() => channels.set(Webhooks.get()));
    webhookDirty.set(false);
    webhookMessage.set("");
  }
}

function startEdit(task: Task, mode: "title" | "remind" | "note") {
  if (editingId() === task.id && editMode() === mode) {
    cancelEdit();
    return;
  }
  error.set("");
  editTitle.set(task.title);
  const at = task.remindAt == null ? null : new Date(task.remindAt);
  editReminder.set(at ? `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")} ${fmtHHMM(at.getTime())}` : "");
  noteEditor = mode === "note" ? createRichEditor({ content: task.note, format: "html" }) : null;
  editingId.set(task.id);
  editMode.set(mode);
}

function switchEditTab(task: Task, mode: "title" | "remind" | "note") {
  if (editMode() === mode) return;
  error.set("");
  if (mode === "note" && !noteEditor) {
    noteEditor = createRichEditor({ content: task.note, format: "html" });
  }
  editMode.set(mode);
}

function commitEdit() {
  const id = editingId();
  if (id === null) return;
  try {
    if (editMode() === "title") {
      const title = editTitle().trim();
      if (title) Tasks.rename(id, title);
    } else if (editMode() === "remind") {
      const parsed = parseReminderInput(editReminder());
      if (parsed === "invalid") {
        error.set("支持 14:30、明天 09:00 或 年-月-日 时:分");
        return;
      }
      Tasks.setReminder(id, parsed);
    } else {
      const note = noteEditor?.getHTML() ?? "";
      if ((noteEditor?.getText() ?? "").length > 255) {
        error.set("备注不能超过 255 字");
        return;
      }
      Tasks.setNote(id, note);
    }
    refresh();
    editingId.set(null);
    noteEditor = null;
  } catch (e) {
    error.set(String(e));
  }
}

function cancelEdit() {
  editingId.set(null);
  noteEditor = null;
  error.set("");
}

function notePreview(html: string) {
  return html.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
}

function IconButton(props: { size?: number; radius?: number; onPress: () => void; accessibilityLabel?: string; tooltip?: string; danger?: boolean; children: JSX.Element }) {
  const hovered = signal(false);
  const sz = props.size ?? 26;
  return <View
    onMouseEnter={() => hovered.set(true)}
    onMouseLeave={() => hovered.set(false)}
    onPress={props.onPress}
    role="button"
    tooltip={props.tooltip}
    accessibilityLabel={props.accessibilityLabel}
    style={{ width: sz, height: sz, flexShrink: 0, borderRadius: props.radius ?? 8, backgroundColor: hovered() ? (props.danger ? DANGER_SOFT : "rgba(255,255,255,0.1)") : "transparent", alignItems: "center", justifyContent: "center" }}
  >{props.children}</View>;
}

const openTasksSig = computed(() => tasks().filter((task) => task.status === 0));
const nextTaskSig = computed(() => [...openTasksSig()].sort((a, b) => (a.remindAt ?? Infinity) - (b.remindAt ?? Infinity))[0]);
const overdueTasksSig = computed(() => openTasksSig().filter(isOverdue));

function capsuleSummary() {
  const late = overdueTasksSig();
  if (late.length === 1) return `「${late[0].title}」已过期,请及时处理`;
  if (late.length > 1) return `「${late[0].title}」等 ${late.length} 项已过期,请及时处理`;
  return openTasksSig().length ? `今日 ${openTasksSig().length} 项 · 下一项:${nextTaskSig()?.title ?? ""}` : "今日无任务 · 悬停展开添加";
}

function beginWindowDrag() {
  clearHoverTimers();
  if (IslandInput.beginDrag()) dragStartBounds = targetBounds ?? island?.state()?.bounds ?? null;
}

function SegmentTab(props: { label: string; active: () => boolean; accessibilityLabel: string; onPress: () => void }) {
  const hovered = signal(false);
  return <View
    onMouseEnter={() => hovered.set(true)}
    onMouseLeave={() => hovered.set(false)}
    onPress={props.onPress}
    role="button"
    accessibilityLabel={props.accessibilityLabel}
    style={{
      paddingHorizontal: 9,
      height: 24,
      borderRadius: 6,
      backgroundColor: props.active() ? ROW_HOVER : hovered() ? "rgba(255,255,255,0.05)" : "transparent",
      boxShadow: props.active() ? "inset 0 1px 0 rgba(255,255,255,0.08)" : "none",
      alignItems: "center",
      justifyContent: "center",
    }}
  >
    <Text style={{ fontFamily: FONT_FAMILY, color: props.active() ? TEXT : hovered() ? SECONDARY : FAINT, fontSize: 11.5, fontWeight: props.active() ? "600" : "400" }}>{props.label}</Text>
  </View>;
}

// 展开态曜石一体舱顶栏：左侧保留实时摘要与窗口拖动手感，右侧集成分段切换器与收起按钮。
function UnifiedHeader() {
  const alarming = () => overdueTasksSig().length > 0;
  const closeHovered = signal(false);
  return <View
    onContextMenu={openPillContextMenu}
    style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, paddingHorizontal: 14, paddingTop: 11, paddingBottom: 10, borderBottomWidth: 1, borderBottomColor: HAIRLINE }}
  >
    <View
      testID="pill-body"
      onPressDown={clearHoverTimers}
      onPanStart={beginWindowDrag}
      style={{ flex: 1, minWidth: 0, height: 28, flexDirection: "row", alignItems: "center", gap: 7 }}
    >
      <View style={{ pointerEvents: "none", width: 7, height: 7, borderRadius: 4, flexShrink: 0, backgroundColor: alarming() ? DANGER : openTasksSig().length > 0 ? GREEN : FAINT }} />
      <Text style={{ pointerEvents: "none", fontFamily: FONT_FAMILY, color: TEXT, fontSize: 12.5, fontWeight: "600", flexShrink: 0 }}>todo2</Text>
      <View style={{ pointerEvents: "none", width: 1, height: 11, backgroundColor: GLASS_BORDER, flexShrink: 0 }} />
      <Text style={{ pointerEvents: "none", fontFamily: FONT_FAMILY, color: alarming() ? RED_TEXT : SECONDARY, fontSize: 11.5, flexShrink: 1, minWidth: 0, numberOfLines: 1 }}>{capsuleSummary()}</Text>
    </View>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 2, padding: 2, borderRadius: 8, backgroundColor: INPUT_BG, borderWidth: 1, borderColor: HAIRLINE }}>
        <SegmentTab label="今日" active={() => page() === "today"} accessibilityLabel="今日清单" onPress={() => openPage("today")} />
        <SegmentTab label="历史" active={() => page() === "history"} accessibilityLabel="历史报表" onPress={() => openPage("history")} />
        <SegmentTab label="设置" active={() => page() === "settings"} accessibilityLabel="设置" onPress={() => openPage("settings")} />
      </View>
      <View
        onMouseEnter={() => closeHovered.set(true)}
        onMouseLeave={() => closeHovered.set(false)}
        onPress={() => changeMode(false)}
        role="button"
        accessibilityLabel="收起面板"
        tooltip="收起面板"
        style={{ width: 28, height: 28, borderRadius: 8, borderWidth: 1, borderColor: HAIRLINE, backgroundColor: closeHovered() ? ROW_HOVER : "rgba(255,255,255,0.04)", alignItems: "center", justifyContent: "center" }}
      >
        <Icon src={icChevronUp} size={11} color={closeHovered() ? TEXT : SECONDARY} />
      </View>
    </View>
  </View>;
}

// NSH 组件只执行一次（Solid 语义），在 JSX 表达式里调用才会随信号重算。
function OverviewCard() {
  return <>{overviewCardView()}</>;
}

function overviewCardView() {
  const open = openTasksSig();
  const done = tasks().filter((task) => task.status === 1);
  const overdue = overdueTasksSig();
  const total = open.length + done.length;
  const progress = total ? Math.round((done.length / total) * 100) : 0;
  const reminds = open.map((task) => task.remindAt).filter((value): value is number => value != null);
  const nextRemind = reminds.length ? Math.min(...reminds) : null;
  return <View style={{ borderRadius: 14, backgroundColor: CARD_BG, borderWidth: 1, borderColor: overdue.length ? DANGER_BORDER : HAIRLINE, boxShadow: "inset 0 1px 0 rgba(255,255,255,0.05)", paddingVertical: 11, paddingHorizontal: 14, gap: 9 }}>
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "baseline", gap: 6, flexShrink: 1, minWidth: 0 }}>
        <Text style={{ fontFamily: FONT_FAMILY, color: TEXT, fontSize: 26, fontWeight: "600", fontVariant: "tabular-nums", lineHeight: 28 }}>{open.length}</Text>
        <Text style={{ fontFamily: FONT_FAMILY, color: SECONDARY, fontSize: 12 }}>项待办</Text>
        {overdue.length > 0 && <View style={{ backgroundColor: DANGER_SOFT, borderWidth: 1, borderColor: DANGER_BORDER, borderRadius: 6, paddingHorizontal: 6, paddingVertical: 1 }}>
          <Text style={{ fontFamily: FONT_FAMILY, color: RED_TEXT, fontSize: 11, fontWeight: "500", fontVariant: "tabular-nums" }}>{overdue.length} 项已到期</Text>
        </View>}
      </View>
      <View style={{ alignItems: "flex-end", gap: 2, flexShrink: 0 }}>
        <Text style={{ fontFamily: FONT_FAMILY, color: FAINT, fontSize: 10.5 }}>今日概览</Text>
        <Text style={{ fontFamily: FONT_FAMILY, color: SECONDARY, fontSize: 11 }}>下一提醒 <Text style={{ fontFamily: FONT_FAMILY, color: nextRemind !== null ? CYAN : FAINT, fontWeight: "500", fontVariant: "tabular-nums" }}>{nextRemind !== null ? fmtRemindLabel(nextRemind) : "暂无"}</Text></Text>
      </View>
    </View>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
      <View style={{ flex: 1, height: 5, borderRadius: 3, backgroundColor: "rgba(255,255,255,0.07)" }}>
        <View style={{ height: 5, borderRadius: 3, width: `${progress}%`, backgroundColor: GREEN }} />
      </View>
      <Text style={{ fontFamily: FONT_FAMILY, color: FAINT, fontSize: 11, fontVariant: "tabular-nums", flexShrink: 0 }}>已完成 <Text style={{ fontFamily: FONT_FAMILY, color: TEXT }}>{done.length}</Text>/{total} ({progress}%)</Text>
    </View>
  </View>;
}

// 行内展开编辑槽：输入时仅读取信号访问器而不重建 Input 节点，避免按键丢焦点。
function TaskInlineEditor(props: { task: Task }) {
  const inputStyle = { flex: 1, height: 32, borderWidth: 1, borderColor: GLASS_BORDER, borderRadius: 8, backgroundColor: INPUT_BG, color: TEXT, placeholderColor: FAINT, caretColor: GREEN, fontFamily: FONT_FAMILY, fontSize: 12.5, paddingHorizontal: 10 };
  return <View style={{ marginTop: 8, paddingTop: 8, borderTopWidth: 1, borderTopColor: HAIRLINE, gap: 8 }}>
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
        {([
          { mode: "title", label: "标题" },
          { mode: "remind", label: "提醒时间" },
          { mode: "note", label: "富文本备注" },
        ] as const).map((tab) => <View
          onPress={() => switchEditTab(props.task, tab.mode)}
          role="button"
          style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, backgroundColor: editMode() === tab.mode ? ROW_HOVER : "transparent" }}
        >
          <Text style={{ fontFamily: FONT_FAMILY, color: editMode() === tab.mode ? TEXT : FAINT, fontSize: 11, fontWeight: editMode() === tab.mode ? "600" : "400" }}>{tab.label}</Text>
        </View>)}
      </View>
      {editMode() === "remind" && <Text style={{ fontFamily: FONT_FAMILY, color: FAINT, fontSize: 10.5 }}>如 17:30 · 留空清除</Text>}
    </View>

    {editMode() === "title" && <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      <Input value={editTitle()} onChange={(event) => editTitle.set(event.value)} onSubmit={commitEdit} onFocus={() => inputFocusedSig.set(true)} onBlur={() => inputFocusedSig.set(false)} autoFocus placeholder="输入任务标题" style={inputStyle} />
      <View onPress={cancelEdit} role="button" style={{ height: 32, paddingHorizontal: 10, borderRadius: 8, backgroundColor: "rgba(255,255,255,0.06)", justifyContent: "center" }}>
        <Text style={{ fontFamily: FONT_FAMILY, color: SECONDARY, fontSize: 11.5 }}>取消</Text>
      </View>
      <View onPress={commitEdit} role="button" style={{ height: 32, paddingHorizontal: 12, borderRadius: 8, backgroundColor: GREEN, justifyContent: "center" }}>
        <Text style={{ fontFamily: FONT_FAMILY, color: GREEN_INK, fontSize: 11.5, fontWeight: "600" }}>保存</Text>
      </View>
    </View>}

    {editMode() === "remind" && <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      <Input value={editReminder()} onChange={(event) => editReminder.set(event.value)} onSubmit={commitEdit} onFocus={() => inputFocusedSig.set(true)} onBlur={() => inputFocusedSig.set(false)} autoFocus placeholder="17:30 / 明天 09:00 / 2026-12-06 17:30" style={inputStyle} />
      {props.task.remindAt != null && <View onPress={() => { editReminder.set(""); commitEdit(); }} role="button" style={{ height: 32, paddingHorizontal: 9, borderRadius: 8, backgroundColor: DANGER_SOFT, justifyContent: "center" }}>
        <Text style={{ fontFamily: FONT_FAMILY, color: RED_TEXT, fontSize: 11.5 }}>清除</Text>
      </View>}
      <View onPress={cancelEdit} role="button" style={{ height: 32, paddingHorizontal: 10, borderRadius: 8, backgroundColor: "rgba(255,255,255,0.06)", justifyContent: "center" }}>
        <Text style={{ fontFamily: FONT_FAMILY, color: SECONDARY, fontSize: 11.5 }}>取消</Text>
      </View>
      <View onPress={commitEdit} role="button" style={{ height: 32, paddingHorizontal: 12, borderRadius: 8, backgroundColor: GREEN, justifyContent: "center" }}>
        <Text style={{ fontFamily: FONT_FAMILY, color: GREEN_INK, fontSize: 11.5, fontWeight: "600" }}>保存</Text>
      </View>
    </View>}

    {editMode() === "note" && <View style={{ gap: 6 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
        {(["bold", "italic", "underline"] as const).map((mark) => <View onPress={() => noteEditor?.run(toggleMark(mark))} role="button" style={{ minWidth: 24, height: 22, borderRadius: 6, backgroundColor: ROW_HOVER, borderWidth: 1, borderColor: HAIRLINE, alignItems: "center", justifyContent: "center", paddingHorizontal: 5 }}>
          <Text style={{ fontFamily: FONT_FAMILY, color: TEXT, fontSize: 11.5, fontWeight: mark === "bold" ? "700" : "400", fontStyle: mark === "italic" ? "italic" : "normal", textDecorationLine: mark === "underline" ? "underline" : "none" }}>{mark === "bold" ? "B" : mark === "italic" ? "I" : "U"}</Text>
        </View>)}
        <Text style={{ fontFamily: FONT_FAMILY, marginLeft: "auto", color: FAINT, fontSize: 10.5 }}>最多 255 字</Text>
      </View>
      <RichEditor editor={noteEditor} placeholder="补充任务详情…" style={{ minHeight: 72, maxHeight: 132, borderRadius: 8, borderWidth: 1, borderColor: GLASS_BORDER, backgroundColor: INPUT_BG, padding: 8 }} styles={{ root: { color: TEXT }, content: { color: TEXT, fontFamily: FONT_FAMILY, fontSize: 12.5 } }} />
      <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 6 }}>
        <View onPress={cancelEdit} role="button" style={{ height: 28, paddingHorizontal: 10, borderRadius: 7, backgroundColor: "rgba(255,255,255,0.06)", justifyContent: "center" }}>
          <Text style={{ fontFamily: FONT_FAMILY, color: SECONDARY, fontSize: 11.5 }}>取消</Text>
        </View>
        <View onPress={commitEdit} role="button" style={{ height: 28, paddingHorizontal: 12, borderRadius: 7, backgroundColor: GREEN, justifyContent: "center" }}>
          <Text style={{ fontFamily: FONT_FAMILY, color: GREEN_INK, fontSize: 11.5, fontWeight: "600" }}>保存备注</Text>
        </View>
      </View>
    </View>}

    {error() !== "" && <Text style={{ fontFamily: FONT_FAMILY, color: RED_TEXT, fontSize: 11, numberOfLines: 2 }}>{error()}</Text>}
  </View>;
}

function TaskRow(props: { task: Task }) {
  const rowHovered = signal(false);
  const checkHovered = signal(false);
  const preview = () => notePreview(props.task.note);
  const isEditing = () => editingId() === props.task.id;
  const overdue = () => isOverdue(props.task);
  const done = () => props.task.status === 1;
  return <View
    onMouseEnter={() => rowHovered.set(true)}
    onMouseLeave={() => rowHovered.set(false)}
    style={{
      paddingHorizontal: 11,
      paddingVertical: 9,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: isEditing() ? GLASS_BORDER : overdue() ? DANGER_BORDER : done() ? "rgba(255,255,255,0.04)" : HAIRLINE,
      backgroundColor: isEditing() ? CARD_BG : rowHovered() ? ROW_HOVER : overdue() ? DANGER_SOFT : done() ? "rgba(255,255,255,0.025)" : ROW_BG,
    }}
  >
    <View style={{ flexDirection: "row", alignItems: "center", gap: 10, minHeight: 22 }}>
      <View
        onMouseEnter={() => checkHovered.set(true)}
        onMouseLeave={() => checkHovered.set(false)}
        onPress={() => run(() => Tasks.complete(props.task.id, props.task.status === 0))}
        role="checkbox"
        accessibilityLabel={done() ? "标记为未完成" : "标记为已完成"}
        style={{ width: 16, height: 16, borderRadius: 5, flexShrink: 0, borderWidth: 1.5, borderColor: done() || checkHovered() ? GREEN : "rgba(255,255,255,0.3)", backgroundColor: done() ? GREEN : "transparent", alignItems: "center", justifyContent: "center" }}
      >
        {done() && <Icon src={icCheckBold} size={9} color={GREEN_INK} />}
      </View>

      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text style={{ fontFamily: FONT_FAMILY, numberOfLines: 1, color: done() ? FAINT : overdue() ? RED_TEXT : TEXT, fontSize: 12.5, fontWeight: done() ? "400" : "500", textDecorationLine: done() ? "line-through" : "none" }}>{props.task.title}</Text>
        {preview() !== "" && <Text style={{ fontFamily: FONT_FAMILY, numberOfLines: 1, color: FAINT, fontSize: 11 }}>{preview()}</Text>}
      </View>

      {props.task.remindAt != null && <View
        onPress={() => startEdit(props.task, "remind")}
        role="button"
        tooltip="修改提醒时间"
        style={{ opacity: props.task.remindFiredAt != null && !overdue() ? 0.45 : 1, backgroundColor: overdue() ? "rgba(235,87,87,0.2)" : CYAN_SOFT, paddingHorizontal: 7, paddingVertical: 2, borderRadius: 6, flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}
      >
        <Icon src={icAlarm} size={10} color={overdue() ? RED_TEXT : CYAN} />
        <Text style={{ fontFamily: FONT_FAMILY, color: overdue() ? RED_TEXT : CYAN, fontSize: 11, fontVariant: "tabular-nums" }}>{fmtRemindLabel(props.task.remindAt)}</Text>
      </View>}

      {(rowHovered() || isEditing()) && <View style={{ flexDirection: "row", alignItems: "center", gap: 2, flexShrink: 0 }}>
        <IconButton size={24} radius={6} tooltip={props.task.remindAt != null ? "修改提醒" : "设提醒"} accessibilityLabel="设提醒" onPress={() => startEdit(props.task, "remind")}>
          <Icon src={icAlarm} size={11} color={SECONDARY} />
        </IconButton>
        <IconButton size={24} radius={6} tooltip={props.task.note ? "编辑备注" : "写备注"} accessibilityLabel="写备注" onPress={() => startEdit(props.task, "note")}>
          <Icon src={icNote} size={11} color={props.task.note ? CYAN : SECONDARY} />
        </IconButton>
        <IconButton size={24} radius={6} tooltip="重命名" accessibilityLabel="编辑标题" onPress={() => startEdit(props.task, "title")}>
          <Icon src={icEdit} size={11} color={SECONDARY} />
        </IconButton>
        <IconButton size={24} radius={6} danger tooltip="删除" accessibilityLabel="删除任务" onPress={() => { if (isEditing()) cancelEdit(); run(() => Tasks.remove(props.task.id)); }}>
          <Icon src={icTrash} size={11} color={RED_TEXT} />
        </IconButton>
      </View>}
    </View>

    {isEditing() && <TaskInlineEditor task={props.task} />}
  </View>;
}

function AddBar() {
  // 输入框不能随 draft 重建，否则每次按键都会丢焦点，只把派生值做成访问器。
  const parsed = () => parseQuickSyntax(draft());
  const hasText = () => draft().trim().length > 0;
  return <View style={{ gap: 6, paddingTop: 2 }}>
    <View style={{ position: "relative" }}>
      <View style={{ pointerEvents: "none", position: "absolute", left: 11, top: 10, width: 20, height: 20, alignItems: "center", justifyContent: "center", zIndex: 2 }}>
        <Text style={{ fontFamily: FONT_FAMILY, color: inputFocusedSig() ? GREEN : FAINT, fontSize: 17, fontWeight: "500" }}>+</Text>
      </View>
      <Input
        testID="quick-input"
        ref={(input) => { quickInput = input; }}
        value={draft()}
        onChange={(event) => draft.set(event.value)}
        onSubmit={add}
        onFocus={() => inputFocusedSig.set(true)}
        onBlur={() => inputFocusedSig.set(false)}
        placeholder="添加一件待办，输入 14:30 自动设提醒…"
        style={{
          height: 40,
          borderWidth: 1,
          borderColor: inputFocusedSig() ? GREEN_BORDER : GLASS_BORDER,
          borderRadius: 10,
          backgroundColor: INPUT_BG,
          color: TEXT,
          placeholderColor: FAINT,
          caretColor: GREEN,
          fontFamily: FONT_FAMILY,
          fontSize: 12.5,
          paddingLeft: 32,
          paddingRight: parsed().remindAt !== null ? 104 : 42,
        }}
      />
      {parsed().remindAt !== null && <View style={{ pointerEvents: "none", position: "absolute", right: 40, top: 9, height: 22, backgroundColor: CYAN_SOFT, borderRadius: 6, paddingHorizontal: 7, flexDirection: "row", alignItems: "center", gap: 3 }}>
        <Icon src={icAlarm} size={10} color={CYAN} />
        <Text style={{ fontFamily: FONT_FAMILY, color: CYAN, fontSize: 11, fontVariant: "tabular-nums" }}>{fmtRemindLabel(parsed().remindAt!)}</Text>
      </View>}
      <View
        onPress={add}
        role="button"
        accessibilityLabel="添加待办"
        style={{ position: "absolute", right: 6, top: 6, width: 28, height: 28, borderRadius: 7, backgroundColor: hasText() ? GREEN : "rgba(255,255,255,0.06)", alignItems: "center", justifyContent: "center" }}
      >
        <Icon src={icEnter} size={13} color={hasText() ? GREEN_INK : FAINT} />
      </View>
    </View>
    <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingHorizontal: 2 }}>
      <Text style={{ fontFamily: FONT_FAMILY, color: FAINT, fontSize: 10.5 }}>支持「14:30」「明天 09:00」自动识别提醒</Text>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
        <View style={{ borderWidth: 1, borderColor: HAIRLINE, backgroundColor: "rgba(255,255,255,0.05)", borderRadius: 4, paddingHorizontal: 5, paddingVertical: 1 }}>
          <Text style={{ fontFamily: FONT_FAMILY, color: SECONDARY, fontSize: 9.5, fontVariant: "tabular-nums" }}>Alt+N</Text>
        </View>
      </View>
    </View>
  </View>;
}

function TodayView() {
  const rows = () => tasks();
  return <View style={{ flex: 1, minHeight: 0, paddingHorizontal: 14, paddingVertical: 12, gap: 10 }}>
    <OverviewCard />
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 2 }}>
      <Text style={{ fontFamily: FONT_FAMILY, color: SECONDARY, fontSize: 11.5, fontWeight: "600" }}>今日清单 <Text style={{ fontFamily: FONT_FAMILY, color: FAINT, fontSize: 11, fontWeight: "400", fontVariant: "tabular-nums" }}>{rows().length}</Text></Text>
      <Text style={{ fontFamily: FONT_FAMILY, color: FAINT, fontSize: 10.5 }}>悬停行可快速设提醒与备注</Text>
    </View>
    <Scroll testID="today-scroll" style={{ flex: 1, minHeight: 0 }} contentStyle={{ gap: 6 }}>
      {rows().length === 0 && <View style={{ alignItems: "center", justifyContent: "center", paddingVertical: 36, gap: 6 }}>
        <View style={{ width: 42, height: 42, borderRadius: 12, backgroundColor: GREEN_SOFT, borderWidth: 1, borderColor: GREEN_BORDER, alignItems: "center", justifyContent: "center", marginBottom: 4 }}>
          <Icon src={icCheck} size={18} color={GREEN} />
        </View>
        <Text style={{ fontFamily: FONT_FAMILY, color: SECONDARY, fontSize: 12.5, fontWeight: "500" }}>今日待办已清空</Text>
        <Text style={{ fontFamily: FONT_FAMILY, color: FAINT, fontSize: 11 }}>在下方输入第一件事开始今天</Text>
      </View>}
      {rows().map((task) => <TaskRow task={task} />)}
    </Scroll>
    <AddBar />
  </View>;
}

function HistoryDayCell(props: { day: number | null; date: string; selected: boolean; isToday: boolean; allDone: boolean; hasRows: boolean; pct: number }) {
  const hovered = signal(false);
  return <View
    onMouseEnter={() => { if (props.day !== null) hovered.set(true); }}
    onMouseLeave={() => hovered.set(false)}
    onPress={() => props.day !== null && selectedDay.set(props.date)}
    role="button"
    style={{
      height: 32,
      borderRadius: 7,
      borderWidth: 1,
      borderColor: props.selected ? GREEN : props.isToday ? GLASS_BORDER : "transparent",
      backgroundColor: props.selected ? GREEN_SOFT : props.day === null ? "transparent" : hovered() ? ROW_HOVER : props.hasRows ? "rgba(255,255,255,0.04)" : "transparent",
      alignItems: "center",
      justifyContent: "center",
      gap: 2,
    }}
  >
    <Text style={{ fontFamily: FONT_FAMILY, color: props.selected || props.allDone ? GREEN : TEXT, fontSize: 11.5, fontWeight: props.selected || props.allDone ? "600" : "400", fontVariant: "tabular-nums" }}>{props.day === null ? "" : String(props.day)}</Text>
    {props.hasRows ? <View style={{ width: 16, height: 2, borderRadius: 1, backgroundColor: "rgba(255,255,255,0.12)" }}>
      <View style={{ width: `${props.pct}%`, height: 2, borderRadius: 1, backgroundColor: props.pct === 0 ? DANGER : props.pct === 100 ? GREEN : CYAN }} />
    </View> : <View style={{ height: 2 }} />}
  </View>;
}

function HistoryView() {
  return <>{historyView()}</>;
}

function historyView() {
  const [year, month] = historyMonth().split("-").map(Number);
  const lead = (new Date(year, month - 1, 1).getDay() + 6) % 7;
  const days = new Date(year, month, 0).getDate();
  const cells = [...Array<null>(lead).fill(null), ...Array.from({ length: days }, (_, index) => index + 1)];
  const sumDone = history().filter((task) => task.status === 1).length;
  const dayTasks = history().filter((task) => task.date === selectedDay());
  const doneCount = dayTasks.filter((task) => task.status === 1).length;
  const todayKey = localDay(new Date());
  const [sy, sm, sd] = selectedDay().split("-").map(Number);
  const selectedLabel = `${sm}月${sd}日 周${["一", "二", "三", "四", "五", "六", "日"][(new Date(sy, sm - 1, sd).getDay() + 6) % 7]}`;
  return <View style={{ flex: 1, minHeight: 0, paddingHorizontal: 14, paddingVertical: 12, gap: 10 }}>
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", borderRadius: 12, backgroundColor: CARD_BG, borderWidth: 1, borderColor: HAIRLINE, paddingHorizontal: 10, paddingVertical: 7 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
        <IconButton size={24} radius={6} onPress={() => shiftMonth(-1)} accessibilityLabel="上个月">
          <Icon src={icChevronLeft} size={10} color={SECONDARY} />
        </IconButton>
        <Text style={{ fontFamily: FONT_FAMILY, color: TEXT, fontSize: 12.5, fontWeight: "600", fontVariant: "tabular-nums", minWidth: 82, textAlign: "center" }}>{year}年 {month}月</Text>
        <IconButton size={24} radius={6} onPress={() => shiftMonth(1)} accessibilityLabel="下个月">
          <Icon src={icChevronRight} size={10} color={SECONDARY} />
        </IconButton>
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Text style={{ fontFamily: FONT_FAMILY, color: FAINT, fontSize: 11 }}>历史报表</Text>
        <Text style={{ fontFamily: FONT_FAMILY, color: SECONDARY, fontSize: 11, fontVariant: "tabular-nums" }}>完成 <Text style={{ fontFamily: FONT_FAMILY, color: GREEN, fontWeight: "600" }}>{sumDone}</Text> · 待办 <Text style={{ fontFamily: FONT_FAMILY, color: RED_TEXT, fontWeight: "600" }}>{history().length - sumDone}</Text></Text>
      </View>
    </View>

    <View style={{ borderRadius: 12, backgroundColor: CARD_BG, borderWidth: 1, borderColor: HAIRLINE, padding: 10, gap: 6 }}>
      <View style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 3 }}>
        {["一", "二", "三", "四", "五", "六", "日"].map((day) => <Text style={{ fontFamily: FONT_FAMILY, textAlign: "center", color: FAINT, fontSize: 10.5 }}>{day}</Text>)}
      </View>
      <View style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 3 }}>
        {cells.map((day) => {
          const date = day === null ? "" : `${historyMonth()}-${String(day).padStart(2, "0")}`;
          const dayRows = history().filter((task) => task.date === date);
          const allDone = dayRows.length > 0 && dayRows.every((task) => task.status === 1);
          const pct = dayRows.length ? Math.round((dayRows.filter((task) => task.status === 1).length / dayRows.length) * 100) : 0;
          return <HistoryDayCell day={day} date={date} selected={date === selectedDay()} isToday={date === todayKey} allDone={allDone} hasRows={dayRows.length > 0} pct={pct} />;
        })}
      </View>
    </View>

    <View style={{ flex: 1, minHeight: 0, borderRadius: 12, borderWidth: 1, borderColor: HAIRLINE, backgroundColor: CARD_BG, paddingHorizontal: 12, paddingVertical: 10, gap: 8 }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingBottom: 6, borderBottomWidth: 1, borderBottomColor: HAIRLINE }}>
        <Text style={{ fontFamily: FONT_FAMILY, color: TEXT, fontSize: 12, fontWeight: "600" }}>{selectedLabel}</Text>
        <Text style={{ fontFamily: FONT_FAMILY, color: FAINT, fontSize: 11, fontVariant: "tabular-nums" }}>{dayTasks.length > 0 ? `已完成 ${doneCount}/${dayTasks.length}` : "无记录"}</Text>
      </View>
      <Scroll testID="history-page-scroll" style={{ flex: 1, minHeight: 0 }} contentStyle={{ gap: 6 }}>
        {dayTasks.length === 0 && <Text style={{ fontFamily: FONT_FAMILY, color: FAINT, fontSize: 12, textAlign: "center", paddingVertical: 22 }}>这一天没有任务记录</Text>}
        {dayTasks.map((task) => <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 9, paddingVertical: 7, borderRadius: 8, backgroundColor: ROW_BG, borderWidth: 1, borderColor: HAIRLINE }}>
          <View style={{ width: 14, height: 14, borderRadius: 4, borderWidth: 1.5, borderColor: task.status ? GREEN : "rgba(255,255,255,0.28)", backgroundColor: task.status ? GREEN : "transparent", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
            {task.status === 1 && <Icon src={icCheckBold} size={8} color={GREEN_INK} />}
          </View>
          <Text style={{ fontFamily: FONT_FAMILY, numberOfLines: 1, flex: 1, minWidth: 0, color: task.status ? FAINT : TEXT, fontSize: 12, textDecorationLine: task.status ? "line-through" : "none" }}>{task.title}</Text>
        </View>)}
      </Scroll>
    </View>
  </View>;
}

function SettingsRow(props: { children: JSX.Element; first?: boolean }) {
  return <View style={{ paddingTop: 9, paddingBottom: 9, borderTopWidth: props.first ? 0 : 1, borderTopColor: HAIRLINE }}>{props.children}</View>;
}

function SettingsGroup(props: { children: JSX.Element }) {
  return <View style={{ borderWidth: 1, borderColor: HAIRLINE, borderRadius: 12, backgroundColor: CARD_BG, paddingHorizontal: 12, paddingVertical: 2 }}>{props.children}</View>;
}

function PillButton(props: { label: string; primary?: boolean; disabled?: boolean; onPress: () => void }) {
  const hovered = signal(false);
  return <View
    onMouseEnter={() => hovered.set(true)}
    onMouseLeave={() => hovered.set(false)}
    onPress={() => { if (!props.disabled) props.onPress(); }}
    role="button"
    style={{
      opacity: props.disabled ? 0.45 : 1,
      borderWidth: 1,
      borderColor: props.primary ? GREEN : GLASS_BORDER,
      borderRadius: 7,
      backgroundColor: props.primary ? GREEN : hovered() ? "rgba(255,255,255,0.12)" : ROW_HOVER,
      paddingHorizontal: 11,
      paddingVertical: 5,
    }}
  >
    <Text style={{ fontFamily: FONT_FAMILY, color: props.primary ? GREEN_INK : TEXT, fontSize: 11.5, fontWeight: props.primary ? "600" : "400" }}>{props.label}</Text>
  </View>;
}

function ToggleRow(props: { label: string; value: boolean; onChange: (next: boolean) => void; testID?: string }) {
  return <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
    <Text style={{ fontFamily: FONT_FAMILY, color: TEXT, fontSize: 12 }}>{props.label}</Text>
    <Switch
      testID={props.testID}
      checked={props.value}
      onChange={(event) => props.onChange(event.checked)}
      style={{ flexShrink: 0 }}
      trackStyle={{ width: 34, height: 18, borderRadius: 9, padding: 2, justifyContent: "center", alignItems: "flex-start", backgroundColor: props.value ? GREEN : "rgba(255,255,255,0.16)", transitionProperty: "background-color", transitionDuration: 160 }}
      thumbStyle={{ width: 14, height: 14, borderRadius: 7, flexShrink: 0, backgroundColor: props.value ? GREEN_INK : "rgba(255,255,255,0.92)", transform: `translateX(${props.value ? 16 : 0}px)`, transitionProperty: "transform", transitionDuration: 160 }}
    />
  </View>;
}

function channelOf(platform: Channel["platform"]) {
  return channels().find((item) => item.platform === platform) ?? { platform, enabled: false, url: "", secret: "" };
}

function updateChannel(platform: Channel["platform"], patch: Partial<Channel>) {
  const current = channelOf(platform);
  channels.set([...channels().filter((item) => item.platform !== platform), { ...current, ...patch }]);
  webhookDirty.set(true);
  webhookMessage.set("");
}

function runWebhook(platform?: Channel["platform"]) {
  if (webhookBusy()) return;
  webhookBusy.set(true);
  webhookMessage.set(platform === undefined ? "正在保存…" : "正在发送测试消息…");
  const finish = (text: string) => {
    webhookMessage.set(text);
    webhookBusy.set(false);
  };
  if (platform === undefined) {
    try {
      Webhooks.save(channels());
      webhookDirty.set(false);
      finish("通知配置已保存");
    } catch (e) {
      finish(`操作失败：${e}`);
    }
    return;
  }
  const name = webhookPlatforms.find((item) => item.platform === platform)?.name ?? "";
  const dirty = webhookDirty();
  void Webhooks.test(channelOf(platform)).then(() => finish(`${name}测试发送成功${dirty ? "，配置尚未保存" : ""}`)).catch((e) => finish(`操作失败：${e}`));
}

// 群机器人三平台选项卡：通过 display 控制当前平台显隐，输入 URL 与密钥时不会触发 Input 重建丢焦点。
function WebhookSection() {
  const inputStyle = { height: 32, borderWidth: 1, borderColor: GLASS_BORDER, borderRadius: 8, backgroundColor: INPUT_BG, color: TEXT, placeholderColor: FAINT, caretColor: GREEN, fontFamily: FONT_FAMILY, fontSize: 12, paddingHorizontal: 9 };
  return <View style={{ borderWidth: 1, borderColor: HAIRLINE, borderRadius: 12, backgroundColor: CARD_BG, padding: 12, gap: 10 }}>
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
      <Text style={{ fontFamily: FONT_FAMILY, color: TEXT, fontSize: 12, fontWeight: "600" }}>群机器人到期推送</Text>
      <Text style={{ fontFamily: FONT_FAMILY, color: webhookDirty() ? CYAN : FAINT, fontSize: 11 }}>{webhookDirty() ? "有未保存更改" : "可同时启用多平台"}</Text>
    </View>

    <View style={{ flexDirection: "row", gap: 3, padding: 3, borderRadius: 8, backgroundColor: INPUT_BG, borderWidth: 1, borderColor: HAIRLINE }}>
      {webhookPlatforms.map((item) => <View
        onPress={() => activeWebhookPlatform.set(item.platform)}
        role="button"
        style={{
          flex: 1,
          height: 26,
          borderRadius: 6,
          backgroundColor: activeWebhookPlatform() === item.platform ? ROW_HOVER : "transparent",
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          gap: 5,
        }}
      >
        <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: channelOf(item.platform).enabled ? GREEN : "rgba(255,255,255,0.18)" }} />
        <Text style={{ fontFamily: FONT_FAMILY, color: activeWebhookPlatform() === item.platform ? TEXT : SECONDARY, fontSize: 11.5, fontWeight: activeWebhookPlatform() === item.platform ? "600" : "400" }}>{item.name}</Text>
      </View>)}
    </View>

    {webhookPlatforms.map((item) => <View style={{ display: activeWebhookPlatform() === item.platform ? "flex" : "none", gap: 8, opacity: webhookBusy() ? 0.65 : 1 }}>
      <ToggleRow label={`启用${item.name}推送`} value={channelOf(item.platform).enabled} onChange={(next) => updateChannel(item.platform, { enabled: next })} />
      <View style={{ gap: 5 }}>
        <Text style={{ fontFamily: FONT_FAMILY, color: SECONDARY, fontSize: 11 }}>Webhook 地址</Text>
        <Input value={channelOf(item.platform).url} onChange={(event) => updateChannel(item.platform, { url: event.value })} onFocus={() => inputFocusedSig.set(true)} onBlur={() => inputFocusedSig.set(false)} placeholder={item.placeholder} masked style={inputStyle} />
      </View>
      {item.platform !== "wecom" && <View style={{ gap: 5 }}>
        <Text style={{ fontFamily: FONT_FAMILY, color: SECONDARY, fontSize: 11 }}>签名密钥（开启加签时填写）</Text>
        <Input value={channelOf(item.platform).secret} onChange={(event) => updateChannel(item.platform, { secret: event.value })} onFocus={() => inputFocusedSig.set(true)} onBlur={() => inputFocusedSig.set(false)} placeholder="未开启加签可留空" masked style={inputStyle} />
      </View>}
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingTop: 4 }}>
        <PillButton label="发送测试消息" disabled={!channelOf(item.platform).url.trim() || webhookBusy()} onPress={() => runWebhook(item.platform)} />
        <PillButton label="保存通知配置" primary disabled={webhookBusy()} onPress={() => runWebhook()} />
      </View>
    </View>)}

    <Text style={{ fontFamily: FONT_FAMILY, color: FAINT, fontSize: 10.5 }}>包含错过的过期提醒，机器人关键词可设为「todo2」</Text>
    {webhookMessage() !== "" && <Text style={{ fontFamily: FONT_FAMILY, color: CYAN, fontSize: 11.5, numberOfLines: 2 }}>{webhookMessage()}</Text>}
  </View>;
}

function showDataMessage(text: string) {
  dataMessage.set(text);
  if (dataMessageTimer) clearTimeout(dataMessageTimer);
  dataMessageTimer = setTimeout(() => dataMessage.set(""), 6000);
}

function backup(exporting: boolean) {
  backupBusy.set(true);
  try {
    const result = exporting ? Backup.export() : Backup.import();
    if (result) showDataMessage(result);
    if (!exporting) refresh();
  } catch (e) {
    showDataMessage(String(e));
  } finally {
    backupBusy.set(false);
  }
}

function SettingsView() {
  return <Scroll testID="settings-scroll" style={{ flex: 1, minHeight: 0 }} contentStyle={{ paddingHorizontal: 14, paddingVertical: 12, gap: 10 }}>
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 2 }}>
      <Text style={{ fontFamily: FONT_FAMILY, color: TEXT, fontSize: 13, fontWeight: "600" }}>设置</Text>
      <Text style={{ fontFamily: FONT_FAMILY, color: FAINT, fontSize: 11 }}>本地 SQLite 存储</Text>
    </View>

    <SettingsGroup>
      <SettingsRow first>
        <View style={{ gap: 6 }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <Text style={{ fontFamily: FONT_FAMILY, color: TEXT, fontSize: 12 }}>透明度</Text>
            <Text style={{ fontFamily: FONT_FAMILY, color: SECONDARY, fontSize: 11, fontVariant: "tabular-nums" }}>{opacity()}%</Text>
          </View>
          <Slider
            testID="opacity-slider"
            accessibilityLabel="透明度滑块"
            value={opacity()}
            min={70}
            max={100}
            step={1}
            onChange={(event) => {
              const value = Math.round(event.value as number);
              opacity.set(value);
              if (opacitySaveTimer) clearTimeout(opacitySaveTimer);
              opacitySaveTimer = setTimeout(() => void Storage.setItem("ui-opacity", String(value)), 400);
            }}
            style={{ width: "100%", paddingHorizontal: 7 }}
            trackStyle={{ width: "100%", height: 18, justifyContent: "center" }}
            indicatorStyle={{ width: "100%", height: 4, borderRadius: 2, backgroundColor: "rgba(255,255,255,0.14)" }}
            rangeStyle={{ borderRadius: 2, backgroundColor: GREEN }}
            thumbStyle={{ width: 14, height: 14, borderRadius: 7, backgroundColor: GREEN, borderWidth: 2, borderColor: "#ffffff" }}
          />
        </View>
      </SettingsRow>
      <SettingsRow>
        <ToggleRow testID="autostart-switch" label="开机自启" value={autostart()} onChange={(next) => void Application.setLaunchAtLogin(next).then(() => autostart.set(next)).catch((e) => error.set(String(e)))} />
      </SettingsRow>
      <SettingsRow>
        <ToggleRow testID="topdock-switch" label="靠近顶部自动收边" value={topDock()} onChange={(next) => { topDock.set(next); void Storage.setItem("top-dock", String(next)); }} />
      </SettingsRow>
      <SettingsRow>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <Text style={{ fontFamily: FONT_FAMILY, color: TEXT, fontSize: 12 }}>窗口与数据备份</Text>
          <View style={{ flexDirection: "row", gap: 6 }}>
            <PillButton label={resetDone() ? "已重置" : "重置居中"} onPress={resetPosition} />
            <PillButton label="导出…" onPress={() => backup(true)} />
            <PillButton label="导入…" onPress={() => backup(false)} />
          </View>
        </View>
      </SettingsRow>
      {dataMessage() !== "" && <SettingsRow><Text style={{ fontFamily: FONT_FAMILY, color: CYAN, fontSize: 11, numberOfLines: 1 }}>{dataMessage()}</Text></SettingsRow>}
    </SettingsGroup>

    <WebhookSection />

    <SettingsGroup>
      <SettingsRow first>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <Text style={{ fontFamily: FONT_FAMILY, color: TEXT, fontSize: 12 }}>显示 / 隐藏岛</Text>
          <View style={{ backgroundColor: INPUT_BG, borderWidth: 1, borderColor: GLASS_BORDER, borderRadius: 5, paddingHorizontal: 7, paddingVertical: 1 }}>
            <Text style={{ fontFamily: FONT_FAMILY, color: SECONDARY, fontSize: 10.5, fontVariant: "tabular-nums" }}>Alt + Q</Text>
          </View>
        </View>
      </SettingsRow>
      <SettingsRow>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <Text style={{ fontFamily: FONT_FAMILY, color: TEXT, fontSize: 12 }}>快速添加任务</Text>
          <View style={{ backgroundColor: INPUT_BG, borderWidth: 1, borderColor: GLASS_BORDER, borderRadius: 5, paddingHorizontal: 7, paddingVertical: 1 }}>
            <Text style={{ fontFamily: FONT_FAMILY, color: SECONDARY, fontSize: 10.5, fontVariant: "tabular-nums" }}>Alt + N</Text>
          </View>
        </View>
      </SettingsRow>
      <SettingsRow>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <Text style={{ fontFamily: FONT_FAMILY, color: TEXT, fontSize: 12 }}>贴边停靠</Text>
          <Text style={{ fontFamily: FONT_FAMILY, color: FAINT, fontSize: 11 }}>拖动贴边或右键菜单</Text>
        </View>
      </SettingsRow>
    </SettingsGroup>

    {error() !== "" && <Text style={{ fontFamily: FONT_FAMILY, color: RED_TEXT, fontSize: 11 }}>{error()}</Text>}
    <View style={{ paddingTop: 4, paddingBottom: 6 }}>
      <Text style={{ fontFamily: FONT_FAMILY, color: FAINT, fontSize: 10.5, textAlign: "center", lineHeight: 17 }}>todo2 v0.1.1 · Windows 灵动岛待办{"\n"}数据保存在本地 SQLite</Text>
    </View>
  </Scroll>;
}

const dockHovered = signal(false);

function DockHandleView() {
  const open = openTasksSig;
  const overdue = overdueTasksSig;
  const count = () => open().length;
  const alarming = () => overdue().length > 0;
  const handleBg = () => (alarming() ? (dockHovered() ? "#6D2E2A" : "#582522") : dockHovered() ? "#252B34" : "#181C22");
  // 停靠把手窗口与把手等大且底色为实色：去掉外阴影与 backdropFilter 避免透明边角溢出，圆角不超过短边一半（8px）避免背景与边框半径错位。
  // 不因 dockHovered 重建节点，避免指针移入并立刻点击时丢 onPress。
  return <View style={{ flex: 1, backgroundColor: "transparent", alignItems: dockMode() === "top" ? "center" : dockMode() === "left" ? "flex-start" : "flex-end", justifyContent: dockMode() === "top" ? "flex-start" : "center" }}>
    {dockMode() === "top" ? <View
      onMouseEnter={() => dockHovered.set(true)}
      onMouseLeave={() => dockHovered.set(false)}
      onPress={undock}
      role="button"
      accessibilityLabel="取消停靠"
      style={{ width: 100, height: 16, borderTopLeftRadius: 0, borderTopRightRadius: 0, borderBottomLeftRadius: 8, borderBottomRightRadius: 8, borderTopWidth: 0, borderLeftWidth: 1, borderRightWidth: 1, borderBottomWidth: 1, borderColor: "rgba(255,255,255,0.16)", backgroundColor: handleBg(), flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 4 }}
    >
      <Icon src={icTodoList} size={10} color={alarming() ? RED_TEXT : GREEN} />
      <Text style={{ fontFamily: FONT_FAMILY, color: TEXT, fontSize: 10.5, fontWeight: "600", lineHeight: 13 }}>todo</Text>
      {count() > 0 && <View style={{ minWidth: 14, height: 12, borderRadius: 6, paddingHorizontal: 3, backgroundColor: alarming() ? DANGER : "rgba(255,255,255,0.16)", alignItems: "center", justifyContent: "center" }}>
        <Text style={{ fontFamily: FONT_FAMILY, color: "#ffffff", fontSize: 9, fontWeight: "600", lineHeight: 11, fontVariant: "tabular-nums" }}>{count() > 99 ? "99+" : String(count())}</Text>
      </View>}
    </View> : <View
      onMouseEnter={() => dockHovered.set(true)}
      onMouseLeave={() => dockHovered.set(false)}
      onPress={undock}
      role="button"
      accessibilityLabel="取消停靠"
      style={{ width: 16, height: 100, ...(dockMode() === "left" ? { borderTopLeftRadius: 0, borderBottomLeftRadius: 0, borderTopRightRadius: 8, borderBottomRightRadius: 8, borderTopWidth: 1, borderRightWidth: 1, borderBottomWidth: 1, borderLeftWidth: 0 } : { borderTopRightRadius: 0, borderBottomRightRadius: 0, borderTopLeftRadius: 8, borderBottomLeftRadius: 8, borderTopWidth: 1, borderLeftWidth: 1, borderBottomWidth: 1, borderRightWidth: 0 }), borderColor: "rgba(255,255,255,0.16)", backgroundColor: handleBg(), alignItems: "center", justifyContent: "center" }}
    >
      <Icon src={dockMode() === "left" ? icDockLeft : icDockRight} width={7} height={26} color={dockHovered() ? "#ffffff" : SECONDARY} />
      {alarming() && <View style={{ position: "absolute", top: 12, left: "50%", marginLeft: -3, width: 6, height: 6, borderRadius: 3, backgroundColor: DANGER }} />}
    </View>}
  </View>;
}

const reminderAckHovered = signal(false);
const reminderOpenHovered = signal(false);

function Reminder() {
  return <>{reminderView()}</>;
}

function reminderView() {
  const missed = missedReminder();
  return <View style={{ flex: 1, padding: 12, backgroundColor: "transparent" }}>
    <View style={{ flex: 1, borderRadius: 18, backgroundColor: `rgba(17,19,23,${shellAlpha()})`, borderWidth: 1, borderColor: GLASS_BORDER, boxShadow: "0 20px 52px rgba(0,0,0,0.48), inset 0 1px 0 rgba(255,255,255,0.09)", padding: 20, gap: 14 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <View style={{ width: 38, height: 38, borderRadius: 11, backgroundColor: CYAN_SOFT, borderWidth: 1, borderColor: "rgba(140,200,220,0.28)", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
          <Icon src={icAlarm} size={18} color={CYAN} />
        </View>
        <View style={{ gap: 2, flex: 1, minWidth: 0 }}>
          <Text style={{ fontFamily: FONT_FAMILY, color: TEXT, fontSize: 16.5, fontWeight: "600" }}>{missed ? "有任务提醒已过期" : "任务提醒到期"}</Text>
          <Text style={{ fontFamily: FONT_FAMILY, color: SECONDARY, fontSize: 12 }}>{dueTasks().length > 1 ? `共 ${dueTasks().length} 项待处理` : "请及时处理当前待办"}</Text>
        </View>
      </View>
      <Scroll testID="history-scroll" style={{ flex: 1, minHeight: 0 }} contentStyle={{ gap: 7 }}>
        {dueTasks().map((task) => <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 10, borderWidth: 1, borderColor: HAIRLINE, backgroundColor: CARD_BG }}>
          <Text style={{ fontFamily: FONT_FAMILY, numberOfLines: 1, flex: 1, minWidth: 0, color: TEXT, fontSize: 13, fontWeight: "500" }}>{task.title}</Text>
          <View style={{ backgroundColor: CYAN_SOFT, borderRadius: 6, paddingHorizontal: 7, paddingVertical: 2 }}>
            <Text style={{ fontFamily: FONT_FAMILY, color: CYAN, fontSize: 11, fontVariant: "tabular-nums" }}>{task.remindAt != null ? fmtHHMM(task.remindAt) : "到期"}</Text>
          </View>
        </View>)}
      </Scroll>
      <View style={{ flexDirection: "row", gap: 8 }}>
        <View
          onMouseEnter={() => reminderOpenHovered.set(true)}
          onMouseLeave={() => reminderOpenHovered.set(false)}
          onPress={() => { Window.get("reminder")?.close(); showAndOpen("today"); }}
          role="button"
          style={{ flex: 1, borderRadius: 10, backgroundColor: reminderOpenHovered() ? ROW_HOVER : CARD_BG, borderWidth: 1, borderColor: GLASS_BORDER, paddingVertical: 9, alignItems: "center" }}
        >
          <Text style={{ fontFamily: FONT_FAMILY, color: TEXT, fontSize: 12.5 }}>打开清单</Text>
        </View>
        <View
          onMouseEnter={() => reminderAckHovered.set(true)}
          onMouseLeave={() => reminderAckHovered.set(false)}
          onPress={() => Window.get("reminder")?.close()}
          role="button"
          style={{ flex: 1, borderRadius: 10, backgroundColor: reminderAckHovered() ? "#6EE8AE" : GREEN, paddingVertical: 9, alignItems: "center" }}
        >
          <Text style={{ fontFamily: FONT_FAMILY, color: GREEN_INK, fontSize: 12.5, fontWeight: "600" }}>知道了</Text>
        </View>
      </View>
    </View>
  </View>;
}

function checkReminders() {
  try {
    const due = Tasks.takeDue(firstReminderScan);
    missedReminder.set(firstReminderScan);
    firstReminderScan = false;
    if (!due.length) return;
    dueTasks.set(due);
    refresh();
    const reminder = Window.open(Reminder, { id: "reminder", kind: "dialog", title: "todo2 · 任务到期", defaultSize: { width: 400, height: 420 }, frame: "none", transparent: true, resizable: false, level: "floating", taskbar: false });
    reminder.focus();
  } catch (e) {
    error.set(String(e));
  }
}

function App() {
  island = currentWindow();
  return <>{dockMode() !== "none" ? <DockHandleView /> : <IslandView />}</>;
}

function openPillContextMenu(event: ContextMenuEvent) {
  if (pillMenu()) return;
  clearHoverTimers();
  pillMenu.set(true);
  void Menu.popup([
    { label: "停靠到左缘", onSelect: () => dock("left") },
    { label: "停靠到右缘", onSelect: () => dock("right") },
    { label: "停靠到上方", onSelect: () => dock("top") },
    { type: "separator" },
    { label: expanded() ? "收起面板" : "展开面板", onSelect: () => changeMode(!expanded()) },
    { label: "设置", onSelect: () => { changeMode(true); openPage("settings"); } },
    { type: "separator" },
    { label: "隐藏（Alt+Q 恢复）", destructive: true, onSelect: hideIsland },
  ], event.pagePosition).catch((e) => error.set(String(e))).finally(() => pillMenu.set(false));
}

function IslandView() {
  effect(() => { if (canCollapse()) scheduleCollapse(); });
  return (
    <View
      testID="island-root"
      style={{ flex: 1, padding: 10, backgroundColor: "transparent" }}
      onMouseEnter={() => pointerInside.set(true)}
      onMouseLeave={() => {
        clearHoverTimers();
        // 按住拖动滑块越出窗口边界时保持展开，松手后由 pointerWatch 收起。
        if (IslandInput.pointerState()?.pressed) return;
        pointerInside.set(false);
      }}
    >
      {expanded() ? (
        <View
          style={{
            flex: 1,
            minHeight: 0,
            borderRadius: 20,
            backgroundColor: `rgba(17,19,23,${shellAlpha()})`,
            borderWidth: 1,
            borderColor: overdueTasksSig().length > 0 ? DANGER_BORDER : GLASS_BORDER,
            boxShadow: "0 20px 52px rgba(0,0,0,0.46), inset 0 1px 0 rgba(255,255,255,0.09)",
            overflow: "hidden",
          }}
        >
          <UnifiedHeader />
          {page() === "today" && <TodayView />}
          {page() === "history" && <HistoryView />}
          {page() === "settings" && <SettingsView />}
        </View>
      ) : (
        <CollapsedPill />
      )}
    </View>
  );
}

function CollapsedPill() {
  const open = openTasksSig;
  const next = nextTaskSig;
  const overdue = overdueTasksSig;
  const alarming = () => overdue().length > 0;
  const expandBtnHovered = signal(false);
  const pillBg = () => {
    const a = shellAlpha();
    return pillHovered() ? `rgba(25,28,35,${a})` : `rgba(18,20,25,${a})`;
  };
  return (
    <View
      style={{
        position: "relative",
        zIndex: 20,
        height: 44,
        borderRadius: 22,
        backgroundColor: pillBg(),
        borderWidth: 1,
        borderColor: alarming() ? DANGER_BORDER : GLASS_BORDER,
        boxShadow: "0 10px 30px rgba(0,0,0,0.36), inset 0 1px 0 rgba(255,255,255,0.09)",
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingHorizontal: 8,
      }}
      onMouseEnter={() => pillHovered.set(true)}
      onMouseLeave={() => pillHovered.set(false)}
      onContextMenu={openPillContextMenu}
    >
      <View
        testID="pill-body"
        onMouseEnter={scheduleExpand}
        onMouseLeave={clearHoverTimers}
        onPressDown={clearHoverTimers}
        onPress={scheduleExpand}
        onPanStart={beginWindowDrag}
        style={{ height: "100%", flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 9 }}
      >
        <View
          style={{
            pointerEvents: "none",
            minWidth: 26,
            height: 26,
            paddingHorizontal: alarming() || open().length === 0 ? 0 : 7,
            borderRadius: 13,
            borderWidth: 1,
            borderColor: alarming() ? DANGER : open().length > 0 ? GREEN_BORDER : HAIRLINE,
            backgroundColor: alarming() ? DANGER : open().length > 0 ? GREEN_SOFT : "rgba(255,255,255,0.06)",
            alignItems: "center",
            justifyContent: "center",
            flexShrink: 0,
          }}
        >
          {alarming() ? (
            <Icon src={icAlert} size={13} color="#ffffff" />
          ) : open().length > 0 ? (
            <Text style={{ fontFamily: FONT_FAMILY, color: GREEN, fontSize: 11.5, fontWeight: "600", fontVariant: "tabular-nums" }}>{open().length > 99 ? "99+" : String(open().length)}</Text>
          ) : (
            <Icon src={icCheck} size={12} color={SECONDARY} />
          )}
        </View>
        <View style={{ pointerEvents: "none", flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text style={{ fontFamily: FONT_FAMILY, color: TEXT, fontSize: 13, fontWeight: "600", flexShrink: 0 }}>待办</Text>
          <View style={{ width: 1, height: 12, backgroundColor: GLASS_BORDER, flexShrink: 0 }} />
          <Text style={{ fontFamily: FONT_FAMILY, color: alarming() ? RED_TEXT : SECONDARY, fontSize: 12, fontWeight: alarming() ? "500" : "400", flexShrink: 1, minWidth: 0, numberOfLines: 1 }}>{capsuleSummary()}</Text>
          {next()?.remindAt != null && !alarming() && (
            <View style={{ marginLeft: "auto", backgroundColor: CYAN_SOFT, borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2, flexShrink: 0 }}>
              <Text style={{ fontFamily: FONT_FAMILY, color: CYAN, fontSize: 11, fontWeight: "500", fontVariant: "tabular-nums" }}>{fmtRemindLabel(next()!.remindAt!)}</Text>
            </View>
          )}
        </View>
      </View>
      <View
        onMouseEnter={() => expandBtnHovered.set(true)}
        onMouseLeave={() => expandBtnHovered.set(false)}
        onPress={() => changeMode(true)}
        role="button"
        accessibilityLabel="展开面板"
        style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: expandBtnHovered() ? ROW_HOVER : "rgba(255,255,255,0.06)", borderWidth: 1, borderColor: HAIRLINE, alignItems: "center", justifyContent: "center", flexShrink: 0 }}
      >
        <Icon src={icChevronDown} size={11} color={expandBtnHovered() ? TEXT : SECONDARY} />
      </View>
    </View>
  );
}

function hideIsland() {
  clearHoverTimers();
  stopPointerWatch();
  pointerInside.set(null);
  pillHovered.set(false);
  island?.hide();
}

function showAndOpen(targetPage: "today" | "history" | "settings", focusQuick = false) {
  island?.show();
  if (dockMode() !== "none") undock();
  changeMode(true);
  openPage(targetPage);
  if (focusQuick) setTimeout(() => quickInput?.focus(), 200);
}

mount(App);
refresh();
setTimeout(async () => {
  if (!island) return;
  island.set({ minSize: { width: 16, height: 16 } });
  island.on("boundsChange", ({ bounds }) => onMoved(bounds));
  island.on("focusChange", ({ focused }) => {
    if (!focused) {
      if (expanded() && pointerInside() === null) pointerInside.set(false);
      if (canCollapse()) scheduleCollapse();
    }
  });
  const [saved, savedMode, savedTopDock, savedOpacity] = await Promise.all([
    Storage.getItem("island-position"),
    Storage.getItem("island-mode"),
    Storage.getItem("top-dock"),
    Storage.getItem("ui-opacity"),
  ]);
  let legacy: ReturnType<typeof Settings.legacy> | null = null;
  try { legacy = Settings.legacy(); } catch { /* 旧设置损坏时使用默认值 */ }
  topDock.set(savedTopDock === null ? legacy?.topDock !== false : savedTopDock !== "false");
  opacity.set(Math.min(100, Math.max(70, Number(savedOpacity ?? legacy?.opacity ?? 100) || 100)));
  const primary = displays().find((display) => display.primary);
  if (!primary) return;
  const area = primary.visibleBounds;
  const legacyMode = legacy?.mode === "docked-top" ? "top" : legacy?.mode === "docked-left" ? "left" : legacy?.mode === "docked-right" ? "right" : "none";
  const mode = savedMode ?? legacyMode;
  let origin = { x: Math.round(area.origin.x + (area.size.width - 380) / 2), y: Math.round(area.origin.y + TOP_GAP) };
  let migratedPosition = false;
  if (saved) {
    try {
      const point = JSON.parse(saved) as { x: number; y: number };
      if (Number.isFinite(point.x) && Number.isFinite(point.y)) origin = point;
    } catch { /* 旧位置无效时使用默认位置 */ }
  } else if (savedMode === null && legacy?.x != null && legacy.y != null) {
    const point = { x: legacy.x / primary.scaleFactor, y: legacy.y / primary.scaleFactor };
    if (point.x >= area.origin.x && point.x + 380 <= area.origin.x + area.size.width && point.y >= area.origin.y && point.y + 64 <= area.origin.y + area.size.height) {
      origin = point;
      migratedPosition = true;
    }
  }
  if (mode === "top" || mode === "left" || mode === "right") {
    const size = mode === "top" ? { width: 100, height: 16 } : { width: 16, height: 100 };
    const dockOrigin = mode === "top"
      ? { x: clampOrigin(saved ? origin : { ...origin, x: origin.x + (380 - size.width) / 2 }, size, area).x, y: area.origin.y }
      : { x: mode === "left" ? area.origin.x : area.origin.x + area.size.width - size.width, y: Math.round(area.origin.y + (area.size.height - size.height) / 2) };
    dockMode.set(mode);
    applyWindowBounds({ origin: dockOrigin, size });
    if (!saved) void Storage.setItem("island-position", JSON.stringify(dockOrigin));
    if (savedMode === null) void Storage.setItem("island-mode", mode);
    return;
  }
  const size = { width: 380, height: 64 };
  const pillOrigin = clampOrigin(origin, size, area);
  applyWindowBounds({ origin: pillOrigin, size });
  if (migratedPosition) void Storage.setItem("island-position", JSON.stringify(pillOrigin));
  if (savedMode === null) void Storage.setItem("island-mode", "none");
}, 0);
Tray.set({ tooltip: "todo2", onClick: () => island?.show(), menu: [
  { label: "显示待办", onSelect: () => showAndOpen("today") },
  { label: "快速添加", onSelect: () => showAndOpen("today", true) },
  { label: "历史", onSelect: () => showAndOpen("history") },
  { label: "设置", onSelect: () => showAndOpen("settings") },
  { type: "separator" },
  { label: "停靠到上方", onSelect: () => { island?.show(); dock("top"); } },
  { label: "停靠到左缘", onSelect: () => { island?.show(); dock("left"); } },
  { label: "停靠到右缘", onSelect: () => { island?.show(); dock("right"); } },
  { type: "separator" },
  { label: "隐藏", onSelect: hideIsland },
  { label: "退出", onSelect: () => Application.quit() },
] });
void GlobalShortcut.register("alt+q", () => { if (!island) return; if (island.state()?.visible) hideIsland(); else island.show(); });
void GlobalShortcut.register("alt+n", () => showAndOpen("today", true));
setInterval(refresh, 60_000);
checkReminders();
setInterval(checkReminders, 1000);
