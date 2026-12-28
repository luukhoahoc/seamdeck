import { App } from "@modelcontextprotocol/ext-apps";
import { firstText, McpHostPort } from "./host";
import "./style.css";

const app = new App({ name: "Seamdeck Insight", version: "0.10.0" }, {}, { strict: true });
const port = new McpHostPort(async (name) => firstText(await app.callServerTool({ name, arguments: {} })));
function getMount(): HTMLElement {
  const node = document.querySelector<HTMLElement>("#app");
  if (!node) throw new Error("Missing Insight root");
  return node;
}

const words = {
  en: { eyebrow: "PROJECT INTELLIGENCE", title: "Insight", sub: "A clear view of the repository and the decisions shaping it.", map: "Repository map", context: "Topic context", refresh: "Refresh", loading: "Reading your project…", empty: "No insight data yet. Initialize Seamdeck in this repository to create its map and topic notes.", retry: "Try again", error: "Could not load project insight.", topics: "topics", ready: "Read-only view · connected to host", connecting: "Connecting to host…", notes: "Decision notes from this project" },
  vi: { eyebrow: "TỔNG QUAN DỰ ÁN", title: "Insight", sub: "Bức tranh rõ ràng về kho mã và các quyết định định hình dự án.", map: "Sơ đồ kho mã", context: "Ngữ cảnh chủ đề", refresh: "Tải lại", loading: "Đang đọc dự án…", empty: "Chưa có dữ liệu insight. Hãy khởi tạo Seamdeck trong kho mã này để tạo sơ đồ và ghi chú chủ đề.", retry: "Thử lại", error: "Không thể tải insight của dự án.", topics: "chủ đề", ready: "Chế độ chỉ đọc · đã kết nối host", connecting: "Đang kết nối host…", notes: "Ghi chú quyết định của dự án" },
  zh: { eyebrow: "项目洞察", title: "Insight", sub: "清晰了解代码库结构及影响项目的决策。", map: "代码库地图", context: "主题上下文", refresh: "刷新", loading: "正在读取项目…", empty: "暂无洞察数据。请在此仓库初始化 Seamdeck 以生成地图和主题笔记。", retry: "重试", error: "无法加载项目洞察。", topics: "个主题", ready: "只读视图 · 已连接主机", connecting: "正在连接主机…", notes: "项目决策记录" },
};
type Locale = keyof typeof words;
const locale: Locale = navigator.language.toLowerCase().startsWith("vi") ? "vi" : navigator.language.toLowerCase().startsWith("zh") ? "zh" : "en";
const t = words[locale];
const state: Record<"map" | "context", string> = { map: "", context: "" };
const requests: Record<"map" | "context", number> = { map: 0, context: 0 };
let active: "map" | "context" = "map";
let connected = false;
let connecting = false;
const busy = { map: false, context: false };
let connectionFailure = "";
let failure = "";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, cls?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}
function render(): void {
  getMount().replaceChildren();
  const shell = el("main", undefined, "shell");
  const top = el("header", undefined, "topbar");
  const brand = el("div", undefined, "brand");
  brand.append(el("span", "S", "mark"), el("span", "SEAMDECK", "brand-name"));
  top.append(brand, el("span", connected ? t.ready : connectionFailure ? t.error : t.connecting, "host-status")); shell.append(top);
  const hero = el("section", undefined, "hero");
  hero.append(el("p", t.eyebrow, "eyebrow"), el("h1", t.title), el("p", t.sub, "subtitle")); shell.append(hero);
  const card = el("section", undefined, "panel");
  const tabs = el("nav", undefined, "tabs");
  for (const [key, label] of [["map", t.map], ["context", t.context]] as const) {
    const button = el("button", label, active === key ? "tab active" : "tab");
    button.type = "button"; button.setAttribute("aria-selected", String(active === key));
    button.addEventListener("click", () => {
      if (active === key) return;
      active = key; failure = ""; render();
      if (connected && !state[key]) void load(key);
    }); tabs.append(button);
  }
  const refresh = el("button", t.refresh, "refresh"); refresh.type = "button"; refresh.addEventListener("click", () => { if (connected) void load(active); });
  tabs.append(refresh); card.append(tabs);
  const body = el("div", undefined, "content");
  const error = connected ? failure : connectionFailure;
  if (error) {
    body.append(el("p", t.error, "state error"), el("p", error, "detail"));
    const retry = el("button", t.retry, "retry");
    retry.addEventListener("click", () => connected ? void load(active) : void connect());
    body.append(retry);
  } else if (!connected || busy[active]) body.append(el("p", connected ? t.loading : t.connecting, "state"));
  else if (!state[active]) body.append(el("p", t.empty, "state"));
  else body.append(el("pre", state[active], "result"));
  card.append(body); shell.append(card);
  shell.append(el("footer", t.notes, "footer")); getMount().append(shell);
}
async function load(requested: "map" | "context" = active): Promise<void> {
  if (!connected) return;
  const requestId = ++requests[requested];
  busy[requested] = true; failure = ""; render();
  try {
    const result = await port.invoke<string>(requested === "map" ? "seamdeck_map" : "seamdeck_context", {});
    if (requests[requested] === requestId) state[requested] = result;
  } catch (error) {
    if (requests[requested] === requestId && requested === active) failure = error instanceof Error ? error.message : t.error;
  } finally {
    if (requests[requested] === requestId) { busy[requested] = false; render(); }
  }
}
async function connect(): Promise<void> {
  if (connecting || connected) return;
  connecting = true; connectionFailure = ""; render();
  try { await app.connect(); connected = true; void load(active); }
  catch (error) { connectionFailure = error instanceof Error ? error.message : t.error; }
  finally { connecting = false; render(); }
}

render();
void connect();
