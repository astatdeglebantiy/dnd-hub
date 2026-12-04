const byId = id => document.getElementById(id);
const board = byId("board");
const choices = byId("tokens");
const statusLine = byId("status");
const path = location.pathname;
let state;
let fogMode = "";
const predicted = new Map();
let pending;
let ready = false;
let stopped = false;
const viewport = byId("viewport");
const requestedScene = new URLSearchParams(location.search).get("scene");
const namespace = "http://www.w3.org/2000/svg";
const ink = document.createElementNS(namespace, "svg");
ink.classList.add("ink");
let liveMark;
let tool = "select-tool";
let snap = true;
byId("snap").onclick = () => {
  snap = !snap;
  byId("snap").setAttribute("aria-pressed", String(snap));
};

document.addEventListener("keydown", event => {
  if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey ||
      event.target.closest?.("input, select, textarea, [contenteditable], .character-drawer, .notes-window, dialog, .dice-tray")) return;
  const undo = (event.ctrlKey || event.metaKey) && event.code === "KeyZ";
  if (!undo && (event.ctrlKey || event.metaKey)) return;
  const keys = {KeyV:"select-tool", KeyH:"pan", KeyR:"ruler", KeyP:"pencil",
    KeyG:"snap", KeyF:"fit", Equal:"zoom-in", Minus:"zoom-out",
    NumpadAdd:"zoom-in", NumpadSubtract:"zoom-out"};
  const action = undo ? "undo" : keys[event.code];
  if (action) {
    event.preventDefault();
    if (!event.repeat || action.startsWith("zoom-")) byId(action).click();
  }
});

function rulerPoint(point) {
  if (!snap) return point;
  const divisions = state.grid.divisions || 1;
  return {x: Math.round(point.x * divisions) / divisions, y: Math.round(point.y * divisions) / divisions};
}

function sceneQuery(token) {
  const query = new URLSearchParams();
  if (state?.scene) query.set("scene", state.scene);
  if (token) query.set("token", token);
  return "?" + query;
}

function changeScene(id) {
  location.search = new URLSearchParams({scene: id});
}

function line(points, color) {
  const shape = document.createElementNS(namespace, "polyline");
  shape.setAttribute("points", points.map(p => `${p.x * 44},${p.y * 44}`).join(" "));
  shape.setAttribute("stroke", color);
  ink.append(shape);
  return shape;
}

function updateTools() {
  for (const id of ["select-tool", "pan", "ruler", "pencil"]) {
    byId(id).setAttribute("aria-pressed", String(id === tool));
  }
  viewport.dataset.tool = tool;
  byId("fog-banner").hidden = tool !== "fog";
  byId("fog-hint").textContent = fogMode === "hide"
    ? "Туман · нажимай на клетки, чтобы скрыть их"
    : "Туман · нажимай на клетки, чтобы открыть их";
}
const camera = {x: 0, y: 0, scale: 1};
let gesture;

function paintCamera() {
  board.style.transform = `translate(${camera.x}px, ${camera.y}px) scale(${camera.scale})`;
}

function zoomAt(scale, x, y) {
  scale = Math.max(0.1, Math.min(3, scale));
  const ratio = scale / camera.scale;
  camera.x = x - (x - camera.x) * ratio;
  camera.y = y - (y - camera.y) * ratio;
  camera.scale = scale;
  paintCamera();
}

function fitMap() {
  if (!board.offsetWidth || !board.offsetHeight) return;
  camera.scale = Math.max(0.1, Math.min(1,
    (viewport.clientWidth - 40) / board.offsetWidth,
    (viewport.clientHeight - 80) / board.offsetHeight));
  camera.x = (viewport.clientWidth - board.offsetWidth * camera.scale) / 2;
  camera.y = (viewport.clientHeight - board.offsetHeight * camera.scale) / 2 - 16;
  paintCamera();
}

function mapCell(clientX, clientY) {
  const bounds = board.getBoundingClientRect();
  const x = (clientX - bounds.left) / (44 * camera.scale * workspaceCamera.scale);
  const y = (clientY - bounds.top) / (44 * camera.scale * workspaceCamera.scale);
  if (x < 0 || y < 0 || x >= state.grid.columns || y >= state.grid.rows) return null;
  return {x, y};
}

function canMove(token) {
  return state.role !== "player" || token.owner === state.account;
}

byId("fit").onclick = fitMap;
for (const id of ["select-tool", "pan", "ruler", "pencil"]) {
  byId(id).onclick = () => { tool = id; pending = null; fogMode = ""; updateTools(); };
}
for (const [id, ratio] of [["zoom-in", 1.2], ["zoom-out", 1 / 1.2]]) {
  byId(id).onclick = () => zoomAt(camera.scale * ratio, viewport.clientWidth / 2, viewport.clientHeight / 2);
}
byId("scene").onchange = event => { if (event.target.value) changeScene(event.target.value); };
byId("scene-form").onsubmit = async event => {
  event.preventDefault();
  try {
    const action = {name: byId("scene-name").value, access: byId("scene-access").value};
    if (event.submitter.value === "edit" && state?.scene) action.id = state.scene;
    changeScene((await post("scene", action)).scene);
  } catch (error) { statusLine.textContent = error.message; }
};
byId("fog-done").onclick = () => byId("select-tool").click();
for (const button of document.querySelectorAll("[data-fog]")) {
  button.onclick = () => {
    if (!ready || !state?.scene) return;
    const mode = button.dataset.fog;
    if (mode === "all" || mode === "clear") {
      saveToken({kind: "fog", mode});
      return;
    }
    fogMode = mode;
    pending = null;
    tool = "fog";
    updateTools();
    setWorkspaceWindow(byId("settings-window"), false);
  };
}
byId("undo").onclick = () => { if (ready && state?.scene) saveToken({kind: "undo"}); };
viewport.addEventListener("wheel", event => {
  if (event.target.closest(".map-controls")) return;
  event.preventDefault();
  const bounds = viewport.getBoundingClientRect();
  zoomAt(camera.scale * (event.deltaY < 0 ? 1.14 : 1 / 1.14),
    (event.clientX - bounds.left) / workspaceCamera.scale, (event.clientY - bounds.top) / workspaceCamera.scale);
}, {passive: false});

viewport.addEventListener("pointerdown", event => {
  if (!ready || !state?.scene || gesture || event.target.closest(".map-controls") || ![0, 1].includes(event.button)) return;
  if (tool === "fog" && event.button === 0) return;
  const token = event.target.closest("[data-token]");
  const id = token?.dataset.token;
  if (event.button === 0 && ["pencil", "ruler"].includes(tool)) {
    const start = mapCell(event.clientX, event.clientY);
    if (!start) return;
    gesture = {pointer: event.pointerId, tool, points: [tool === "ruler" ? rulerPoint(start) : start], color: byId("color").value};
    viewport.setPointerCapture(event.pointerId);
    event.preventDefault();
    return;
  }
  const pan = tool === "pan" || event.button === 1 || (!pending && !choices.value && !token);
  if (!pan && (pending || !id || !canMove(state.tokens[id]) || state.tokens[id].locked || predicted.has(id))) return;
  const origin = id ? state.tokens[id] : null;
  gesture = {pointer: event.pointerId, pan, id, token, x: event.clientX, y: event.clientY,
    cameraX: camera.x, cameraY: camera.y, origin, moved: false};
  if (event.button === 1) event.preventDefault();
});
viewport.addEventListener("pointermove", event => {
  if (gesture?.pointer !== event.pointerId) return;
  if (gesture.tool) {
    const point = mapCell(event.clientX, event.clientY);
    if (!point) return;
    const points = gesture.points;
    if (gesture.tool === "ruler") {
      points[1] = rulerPoint(point);
      const end = points[1];
      statusLine.textContent = `${Math.hypot(end.x - points[0].x, end.y - points[0].y).toFixed(2)} кл.`;
    } else if (points.length < 256) {
      points.push(point);
    } else {
      points[255] = point;
    }
    liveMark?.remove();
    liveMark = line(points, gesture.color);
    return;
  }
  const dx = (event.clientX - gesture.x) / workspaceCamera.scale;
  const dy = (event.clientY - gesture.y) / workspaceCamera.scale;
  if (!gesture.moved && Math.hypot(dx, dy) < 5) return;
  if (!gesture.moved) {
    gesture.moved = true;
    viewport.setPointerCapture(event.pointerId);
  }
  if (gesture.pan) {
    camera.x = gesture.cameraX + dx;
    camera.y = gesture.cameraY + dy;
    paintCamera();
  } else {
    gesture.offset = `translate(${dx / camera.scale}px, ${dy / camera.scale}px)`;
    gesture.token.style.transform = gesture.offset;
    gesture.token.classList.add("dragging");
  }
});
function finishGesture(event) {
  if (gesture?.pointer !== event.pointerId) return;
  const finished = gesture;
  gesture = null;
  if (finished.tool) {
    liveMark?.remove();
    liveMark = null;
    if (finished.tool === "pencil" && finished.points.length > 1 && event.type === "pointerup" && ready) {
      saveToken({kind: "draw", points: finished.points.map(p => [
        Math.floor(p.x * 10000) / 10000, Math.floor(p.y * 10000) / 10000,
      ]), color: finished.color});
    }
    return;
  }
  if (finished.token) {
    finished.token.style.transform = "";
    finished.token.classList.remove("dragging");
  }
  if (!finished.moved || finished.pan || event.type !== "pointerup" || !ready) return;
  if (!mapCell(event.clientX, event.clientY)) return;
  const cell = {
    x: Math.max(0, Math.min(state.grid.columns - 0.0001, finished.origin.x + (event.clientX - finished.x) / (44 * camera.scale * workspaceCamera.scale))),
    y: Math.max(0, Math.min(state.grid.rows - 0.0001, finished.origin.y + (event.clientY - finished.y) / (44 * camera.scale * workspaceCamera.scale))),
  };
  saveToken({kind: "move", id: finished.id, snap: snap}, cell);
}
window.addEventListener("pointerup", finishGesture);
window.addEventListener("pointercancel", finishGesture);

let mapChanges = 0;
function syncStatus() {
  const indicator = byId("map-sync");
  const label = !ready ? "Связь со столом прервана или устанавливается"
    : mapChanges ? "Сервер синхронизирует действия на карте" : "Стол подключён";
  indicator.dataset.state = !ready ? "waiting" : mapChanges ? "busy" : "ok";
  indicator.title = label;
  indicator.setAttribute("aria-label", label);
}

async function post(action, data) {
  const mapChange = action === "tokens" || action === "scene";
  if (mapChange) { mapChanges++; syncStatus(); }
  try {
    const response = await fetch(path + "/" + action + sceneQuery(), {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify(data)
    });
    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.detail || "Не удалось выполнить действие.");
    }
    return await response.json();
  } finally {
    if (mapChange) { mapChanges--; syncStatus(); }
  }
}

function updateMedia(container, source, isVideo) {
  const tag = isVideo ? "video" : "img";
  let media = container.querySelector(":scope > " + tag);
  if (!media) {
    media = document.createElement(tag);
    media.classList.toggle("map-video", container === board);
    if (isVideo) {
      media.muted = true;
      media.defaultMuted = true;
      media.autoplay = true;
      media.loop = true;
      media.playsInline = true;
    } else {
      media.alt = "";
      media.draggable = false;
    }
    if (container === board) container.prepend(media);
    else container.replaceChildren(media);
  }
  if (media.getAttribute("src") !== source) media.src = source;
}

function draw(snapshot) {
  if (state && snapshot.scene === state.scene && snapshot.revision < state.revision) return;
  const grid = snapshot.grid;
  const sceneChanged = state?.scene !== snapshot.scene;
  if (sceneChanged || JSON.stringify(state?.scenes) !== JSON.stringify(snapshot.scenes)) {
    byId("scene").replaceChildren(...Object.entries(snapshot.scenes).map(([id, scene]) => new Option(scene.name, id)));
    byId("scene").value = snapshot.scene || "";
    const scene = snapshot.scenes[snapshot.scene];
    const map = byId("map-window");
    map.dataset.suggestedTitle = scene ? "Карта · " + scene.name : "Карта";
    updateWindowTitle(map);
    byId("scene-name").value = scene?.name || "";
    byId("scene-access").value = scene?.access || "all";
    if (sceneChanged) {
      pending = null;
      gesture = null;
      predicted.clear();
    }
  }
  if (grid && (sceneChanged || !state?.grid || state.grid.columns !== grid.columns || state.grid.rows !== grid.rows)) {
    buildGrid(grid.columns, grid.rows);
    if (sceneChanged || !state?.grid) fitMap();
    byId("columns").value = grid.columns;
    byId("rows").value = grid.rows;
  }
  if (grid && (sceneChanged || (grid.divisions || 1) !== (state?.grid?.divisions || 1))) {
    byId("divisions").value = grid.divisions || 1;
  }
  if (grid) board.style.setProperty("--subcell", `${44 / (grid.divisions || 1)}px`);
  const videoMap = grid?.media_type?.startsWith("video/");
  if (videoMap && grid.image && !(snapshot.role === "player" && grid.fogVersion)) {
    updateMedia(board, `${path}/map?scene=${snapshot.scene}&v=${grid.image}`, true);
    board.style.backgroundImage = "";
  } else {
    board.querySelector(".map-video")?.remove();
    if (sceneChanged || grid?.image !== state?.grid?.image || grid?.fogVersion !== state?.grid?.fogVersion) {
      board.style.backgroundImage = grid?.image && !videoMap
        ? `url("${path}/map?scene=${snapshot.scene}&v=${grid.image}-${grid.fogVersion || ""}")` : "";
    }
  }
  if (!state || state.role !== snapshot.role) {
    const roles = {gm: "мастер", assistant: "помощник мастера", player: "игрок"};
    statusLine.textContent = "За столом · " + roles[snapshot.role];
    byId("workshop").hidden = snapshot.role === "player";
    byId("master-tools").hidden = snapshot.role !== "gm";
    if (snapshot.role === "player" && tool === "fog") byId("select-tool").click();
    pending = null;
  }
  state = snapshot;
  restoreWorkspace(snapshot.account);
  showRolls(snapshot.rolls || []);
  byId("account").textContent = state.account;
  if (!grid) {
    board.replaceChildren();
    choices.replaceChildren(new Option("Выбрать фишку", ""));
    statusLine.textContent = "Нет доступных сцен.";
    return;
  }
  board.querySelectorAll(".fog-cell").forEach(cell => cell.remove());
  for (const [x, y] of snapshot.fog || []) {
    const cell = document.createElement("span");
    cell.className = "fog-cell";
    cell.style.left = `${x * 44}px`;
    cell.style.top = `${y * 44}px`;
    board.append(cell);
  }
  const selected = !sceneChanged ? choices.value : "";
  choices.replaceChildren(new Option("Выбрать фишку", ""));
  const existing = new Map([...board.querySelectorAll(".token-marker")].map(marker => [marker.dataset.token, marker]));
  for (const [id, marker] of existing) {
    if (!(id in state.tokens)) marker.remove();
  }
  ink.replaceChildren();
  for (const stroke of Object.values(state.strokes)) {
    line(stroke.points.map(([x, y]) => ({x, y})), stroke.color);
  }
  if (gesture?.tool && gesture.points.length > 1) liveMark = line(gesture.points, gesture.color);
  for (const [id, token] of Object.entries(state.tokens)) {
    const marker = existing.get(id) || document.createElement("button");
    marker.type = "button";
    marker.className = "token-marker";
    marker.dataset.token = id;
    const size = token.size || 1;
    const position = predicted.get(id) || (gesture?.id === id && !gesture.pan ? gesture.origin : token);
    marker.style.left = `${position.x * 44}px`;
    marker.style.top = `${position.y * 44}px`;
    marker.classList.toggle("locked", Boolean(token.locked));
    marker.style.setProperty("--piece", `${size * 44}px`);
    marker.style.setProperty("--piece-color", token.color || "#aa704e");
    marker.setAttribute("aria-label", token.name);
    marker.title = token.name;
    if (token.image) {
      const source = `${path}/map${sceneQuery(id)}&v=${token.image}`;
      updateMedia(marker, source, token.media_type?.startsWith("video/"));
    } else {
      marker.textContent = token.name.trim().slice(0, 2).toLocaleUpperCase();
    }
    if (token.sticker) marker.classList.add("sticker");
    if (token.hidden) marker.classList.add("secret");
    if (selected === id) marker.classList.add("selected");
    if (gesture?.id === id && gesture.moved && !gesture.pan) {
      gesture.token = marker;
      marker.style.transform = gesture.offset;
      marker.classList.add("dragging");
    }
    if (!existing.has(id)) board.append(marker);
    if (canMove(token)) choices.add(new Option(token.name, id));
  }
  choices.value = selected;
  const token = state.tokens[choices.value];
  byId("piece-name").textContent = token ? token.name : "Выбранная фишка";
  const position = predicted.get(choices.value) || token;
  byId("token-details").textContent = token
    ? `Клетка ${position.x + 1}, ${position.y + 1} · ${token.size || 1} кл.${token.hidden ? " · скрыта" : ""}${token.locked ? " · зафиксирована" : ""}`
    : "Выбери фишку на карте или в списке.";
  byId("piece-actions").hidden = !token || state.role === "player";
  byId("lock").textContent = token?.locked ? "Разблокировать" : "Зафиксировать";
  byId("hide").textContent = token?.hidden ? "Показать" : "Скрыть";
}

async function saveToken(action, cell) {
  const start = state;
  const token = action.kind === "move" ? state?.tokens[action.id] : null;
  if (action.kind === "move") {
    if (!token || token.locked || predicted.has(action.id)) return;
    const divisions = state.grid.divisions || 1;
    const coordinate = (value, bound) => {
      const units = value * divisions;
      const rounded = units % 1 === 0.5 ? Math.floor(units / 2) * 2 : Math.round(units);
      const adjusted = action.snap ? Math.min(rounded, bound * divisions - 1) / divisions : value;
      return Number(Math.min(adjusted, bound - 0.0001).toFixed(4));
    };
    predicted.set(action.id, {
      x: coordinate(cell.x, state.grid.columns), y: coordinate(cell.y, state.grid.rows),
    });
    draw(state);
  }
  try {
    const snapshot = await post("tokens", {...action, ...cell});
    predicted.delete(action.id);
    if (state?.scene !== start?.scene || state?.role !== start?.role) return;
    pending = null;
    draw(snapshot.revision < state.revision ? state : snapshot);
    const messages = {draw:"Рисунок обновлён.", undo:"Рисунок обновлён.", fog:"Туман обновлён."};
    statusLine.textContent = messages[action.kind] || "Позиция сохранена.";
  } catch (error) {
    predicted.delete(action.id);
    if (state?.scene === start?.scene && state) draw(state);
    statusLine.textContent = error.message;
  }
}

function buildGrid(columns, rows) {
  board.replaceChildren();
  board.style.gridTemplateColumns = "repeat(" + columns + ",var(--cell))";
  for (let index = 0; index < columns * rows; index++) {
    const cell = document.createElement("button");
    cell.className = "grid-cell";
    cell.setAttribute("aria-label", "Клетка " + (index % columns + 1) + ", " + (Math.floor(index / columns) + 1));
    board.append(cell);
  }
  board.append(ink);
}
board.addEventListener("click", event => {
  if (!ready || !state?.scene) return;
  if (tool === "fog") {
    const cell = mapCell(event.clientX, event.clientY);
    if (cell) saveToken({kind:"fog", mode:fogMode, x:Math.floor(cell.x), y:Math.floor(cell.y)});
    return;
  }
  if (tool !== "select-tool") return;
  const marker = event.target.closest("[data-token]");
  if (!pending && marker) {
    if (canMove(state.tokens[marker.dataset.token])) {
      choices.value = marker.dataset.token;
      draw(state);
    }
    return;
  }
  const cell = event.target.closest(".grid-cell");
  if ((!cell && !marker) || (!pending && !choices.value)) return;
  let position = event.detail ? mapCell(event.clientX, event.clientY) : null;
  if (!position && cell) {
    const index = Array.from(board.querySelectorAll(".grid-cell")).indexOf(cell);
    const {columns} = state.grid;
    position = {x: index % columns, y: Math.floor(index / columns)};
  }
  if (position) saveToken({
    ...(pending || {kind: "move", id: choices.value}), snap: snap,
  }, position);
});
choices.onchange = () => { pending = null; if (state) draw(state); };
byId("place").onsubmit = event => {
  event.preventDefault();
  tool = "select-tool";
  updateTools();
  pending = {
    kind: "place", name: byId("name").value, owner: byId("owner").value.trim(),
    size: Number(byId("size").value), sticker: byId("sticker").checked, color: byId("color").value,
  };
  choices.value = "";
  setWorkspaceWindow(byId("settings-window"), false);
  statusLine.textContent = "Выбери клетку для новой фишки.";
};
byId("invite").onclick = async () => {
  try { byId("code").textContent = "Одноразовый код на сутки: " + (await post("invite", {})).code; }
  catch (error) { statusLine.textContent = error.message; }
};

function connect() {
  const socket = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + path + "/live" + (requestedScene ? "?" + new URLSearchParams({scene: requestedScene}) : ""));
  let timer;
  socket.onopen = () => {
    timer = setInterval(() => { if (socket.readyState === WebSocket.OPEN) socket.send("sync"); }, 500);
  };
  socket.onmessage = event => {
    draw(JSON.parse(event.data));

    ready = true;
    syncStatus();
  };
  socket.onclose = event => {
    clearInterval(timer);
    ready = false;
    syncStatus();
    gesture = null;
    state = undefined;
    predicted.clear();
    board.replaceChildren();
    board.style.backgroundImage = "";
    if (stopped) return;
    if (event.code === 1008) { statusLine.textContent = "Доступ закрыт. Проверь вход в аккаунт."; return; }
    statusLine.textContent = "Восстанавливаем связь…";
    setTimeout(() => { if (!stopped) connect(); }, 2000);
  };
  window.addEventListener("pagehide", () => { stopped = true; socket.close(); }, {once:true});
}
connect();

byId("grid").onsubmit = async event => {
  event.preventDefault();
  try {
    draw(await post("tokens", {kind:"grid", columns:Number(byId("columns").value), rows:Number(byId("rows").value), divisions:Number(byId("divisions").value)}));
  } catch (error) { statusLine.textContent = error.message; }
};
for (const kind of ["lock", "hide", "remove"]) {
  byId(kind).onclick = async () => {
    if (!choices.value) { statusLine.textContent = "Сначала выбери фишку."; return; }
    try { draw(await post("tokens", {kind, id:choices.value})); }
    catch (error) { statusLine.textContent = error.message; }
  };
}
for (const id of ["map", "sprite"]) {
  byId(id).onchange = async event => {
    const file = event.target.files[0];
    const token = id === "sprite" ? choices.value : "";
    if (!file) return;
    try {
      if (!state?.scene) throw Error("Выбери сцену.");
      if (id === "sprite" && !token) throw Error("Сначала выбери фишку или стикер.");
      if (file.size > 16777216) throw Error("Файл должен быть не больше 16 МБ.");
      const response = await fetch(path + "/map" + sceneQuery(token), {method:"POST", body:file});
      if (!response.ok) throw Error((await response.json()).detail || "Не удалось сохранить изображение.");
      statusLine.textContent = "Изображение сохранено.";
    } catch (error) { statusLine.textContent = error.message; }
    event.target.value = "";
  };
}

byId("assistant-role").onsubmit = async event => {
  event.preventDefault();
  try {
    await post("assistant", {
      account: byId("assistant-id").value.trim(),
      enabled: event.submitter.value === "grant"
    });
    statusLine.textContent = "Роль участника обновлена.";
  } catch (error) {
    statusLine.textContent = error.message;
  }
};

const workspace = byId("workspace");
const workspaceScroll = byId("workspace-scroll");
const workspaceCamera = {x: 0, y: 0, scale: 1};
let workspaceKey;
let stacking = 1;
let extraSheet = 0;
let activeSheet = null;
let actorWindow = null;
function selectRollActor(panel) {
  actorWindow = panel;
  const form = panel?.querySelector(".character-sheet-form");
  activeSheet = form?.dataset.sheet || null;
  byId("dice-actor").textContent = activeSheet ? "Бросок: " + form.dataset.name : "Бросок от игрока";
}
let canvasDrag;
let heldSpace = false;
const toggles = {
  "settings-window": "panel-toggle", "notes-window": "notes-toggle", "character-drawer": "characters-toggle",
};
const noteWindows = new Map();

function paintWorkspace() {
  byId("workspace-zoom").textContent = Math.round(workspaceCamera.scale * 100) + "%";
  workspace.style.transform = `translate(${workspaceCamera.x}px,${workspaceCamera.y}px) scale(${workspaceCamera.scale})`;
}

let queuedLayout = "";
let confirmedLayout = "";
let savingLayout;
let saveTimer;
let workspaceHydrating = true;

function layoutStatus(state, label) {
  const button = byId("workspace-save");
  if (state === "ok" || state === "idle") {
    if (workspace.querySelector('.character-sheet-form[data-dirty="true"]')) {
      state = "waiting";
      label = "Есть несохранённые изменения листа";
    }
  }
  button.dataset.state = state;
  button.title = label + ". Нажми, чтобы сохранить сейчас";
  button.setAttribute("aria-label", button.title);
}

async function flushWorkspace(keepalive = false) {
  clearTimeout(saveTimer);
  if (savingLayout) {
    await savingLayout;
    if (!keepalive && queuedLayout !== confirmedLayout) return flushWorkspace();
    return;
  }
  if (!queuedLayout || queuedLayout === confirmedLayout) return;
  const sent = queuedLayout;
  if (keepalive && new Blob([sent]).size > 60 * 1024) return;
  let finishSaving;
  savingLayout = new Promise(resolve => { finishSaving = resolve; });
  let acknowledged = false;
  layoutStatus("busy", "Сохраняю рабочее пространство");
  try {
    const response = await fetch(path + "/workspace", {
      method: "POST", headers: {"Content-Type": "application/json"}, body: sent, keepalive,
    });
    if (!response.ok) throw new Error("Сервер отклонил сохранение");
    confirmedLayout = sent;
    acknowledged = true;
    try { localStorage.setItem(workspaceKey + ":confirmed", sent); } catch {}
    layoutStatus(queuedLayout === sent ? "ok" : "waiting", queuedLayout === sent
      ? "Окна и заметки сохранены на сервере" : "Последние изменения ещё не на сервере");
  } catch {
    layoutStatus("error", "Сервер не подтвердил сохранение. Изменения остались в браузере");
  } finally {
    savingLayout = null;
    finishSaving();
    if (acknowledged && queuedLayout !== sent && !keepalive) scheduleWorkspaceSave();
  }
}

function scheduleWorkspaceSave() {
  clearTimeout(saveTimer);
  if (queuedLayout === confirmedLayout) return;
  layoutStatus("waiting", "Последние изменения ещё не на сервере");
  saveTimer = setTimeout(() => flushWorkspace(), 850);
}

function saveSheets(keepalive = false) {
  return Promise.all([...workspace.querySelectorAll(".character-drawer")]
    .map(panel => panel.saveSheet?.(keepalive)));
}

byId("workspace-save").onclick = async () => {
  storeLayout();
  await Promise.all([flushWorkspace(), saveSheets()]);
  if (workspace.querySelector('[data-dirty="true"]')) {
    layoutStatus("error", "У одного или нескольких листов есть несохранённые изменения");
  }
};

function storeLayout() {
  if (!workspaceKey) return;
  const windows = {};
  for (const panel of workspace.querySelectorAll("[data-window]")) {
    windows[panel.dataset.window] = {
      left: panel.style.left, top: panel.style.top, width: panel.style.width, height: panel.style.height,
      title: panel.dataset.customTitle || "", url: panel.dataset.characterUrl || "", open: !panel.hidden,
      z: panel.style.zIndex, dock: panel.dataset.dock || "", edge: panel.dataset.edge || "",
    };
  }
  if (workspaceHydrating && !queuedLayout) workspaceHydrating = false;
  queuedLayout = JSON.stringify({windows, camera: workspaceCamera, notes: Object.fromEntries(noteWindows)});
  try { localStorage.setItem(workspaceKey, queuedLayout); } catch {}
  scheduleWorkspaceSave();
}

async function restoreWorkspace(account) {
  const key = "salt-workspace:" + path + ":" + account;
  if (workspaceKey === key) return;
  workspaceKey = key;
  let saved = {};
  let local = "";
  try {
    local = localStorage.getItem(key) || "";
    confirmedLayout = localStorage.getItem(key + ":confirmed") || "";
    saved = JSON.parse(local || "{}");
  } catch {}
  if (!local || local === confirmedLayout) {
    try {
      const response = await fetch(path + "/workspace");
      if (response.ok) {
        const {layout} = await response.json();
        if (layout && workspaceHydrating) {
          saved = layout;
          local = confirmedLayout = JSON.stringify(layout);
          try {
            localStorage.setItem(key, local);
            localStorage.setItem(key + ":confirmed", local);
          } catch {}
        }
      }
    } catch {}
  }
  if (!workspaceHydrating) return;
  workspaceHydrating = false;
  queuedLayout = local;
  if (saved.camera) {
    Object.assign(workspaceCamera, saved.camera);
    paintWorkspace();
  }
  const windows = saved.windows || saved;
  for (const id of Object.keys(windows)) {
    if (id.startsWith("note-")) createNotesWindow(id);
    if (id.startsWith("sheet-")) createCharacterWindow(id);
  }
  for (const panel of workspace.querySelectorAll("[data-window]")) {
    const record = windows[panel.dataset.window];
    if (Array.isArray(record)) {
      [panel.style.left, panel.style.top] = record;
      continue;
    }
    if (!record) continue;
    for (const property of ["left", "top", "width", "height"]) {
      panel.style[property] = record[property] || "";
    }
    if (record.title) {
      panel.dataset.customTitle = record.title;
      updateWindowTitle(panel);
    }
    panel.dataset.dock = record.dock || "";
    panel.dataset.edge = record.edge || "";
    panel.style.zIndex = record.z || "1";
    stacking = Math.max(stacking, Number(panel.style.zIndex));
    setWorkspaceWindow(panel, Boolean(record.open) || panel.id === "map-window", false);
    if (record.url && panel.loadCharacter) {
      const url = new URL(record.url, location.origin);
      if (url.origin === location.origin && (url.pathname === path + "/characters" ||
          url.pathname.startsWith(path + "/characters/"))) panel.loadCharacter(url.href);
    }
    else if (!panel.hidden) panel.openCharacterList?.();
  }
  let legacy = "";
  try { legacy = localStorage.getItem(key + ":notes") || ""; } catch {}
  for (const panel of workspace.querySelectorAll(".notes-window")) {
    const id = panel.dataset.window;
    const records = saved.notes?.[id] || (id === "notes" && legacy ? [{title:"Заметка", body:legacy}] : null);
    if (records) noteWindows.set(id, records);
  }
  for (const panel of workspace.querySelectorAll(".notes-window")) {
    if (noteWindows.has(panel.dataset.window)) renderNotes(panel);
    else showNotesIndex(panel);
  }
  arrangeDockedWindows();
  if (queuedLayout && queuedLayout !== confirmedLayout) scheduleWorkspaceSave();
  else layoutStatus(confirmedLayout ? "ok" : "idle", confirmedLayout
    ? "Окна и заметки сохранены на сервере" : "Пока нет изменений для сохранения");
}

function setWorkspaceWindow(panel, open, interactive = true) {
  panel.hidden = !open;
  if (!open && actorWindow === panel) selectRollActor(null);
  if (panel.id === "settings-window") arrangeDockedWindows();
  if (open && interactive && panel.id !== "settings-window") {
    panel.style.zIndex = ++stacking;
    const bounds = panel.getBoundingClientRect();
    const area = workspaceScroll.getBoundingClientRect();
    if (bounds.right < area.left || bounds.left > area.right - 45 ||
        bounds.top > area.bottom - 35 || bounds.top < area.top - 15) {
      workspaceCamera.x = 24 - panel.offsetLeft * workspaceCamera.scale;
      workspaceCamera.y = 24 - panel.offsetTop * workspaceCamera.scale;
      paintWorkspace();
    }
  }
  const button = byId(toggles[panel.id]);
  if (button) button.setAttribute("aria-expanded", String(open));
  if (interactive) storeLayout();
}

function dockTarget(panel) {
  const id = panel.dataset.dock;
  return [...workspace.querySelectorAll("[data-window]")].find(item => item.dataset.window === id);
}

function arrangeDockedWindows() {
  const map = byId("map-window");
  const settings = byId("settings-window");
  if (!settings.hidden) {
    settings.style.left = map.offsetLeft + Math.max(0, map.offsetWidth - settings.offsetWidth) + "px";
    settings.style.top = map.offsetTop + map.querySelector(".window-title").offsetHeight + "px";
    settings.style.maxHeight = Math.max(120, map.offsetHeight - 52) + "px";
    settings.style.zIndex = Number(map.style.zIndex || 1) + 1;
  }
  const placed = new Set();
  function arrange(panel, trail = new Set()) {
    if (placed.has(panel) || trail.has(panel) || panel.hidden || panel.id === "map-window" ||
        panel.id === "settings-window") return;
    trail.add(panel);
    const target = dockTarget(panel);
    if (target && !target.hidden && target !== panel && !trail.has(target)) {
      arrange(target, trail);
      const positions = {
        right: [target.offsetLeft + target.offsetWidth + 3, target.offsetTop],
        left: [target.offsetLeft - panel.offsetWidth - 3, target.offsetTop],
        bottom: [target.offsetLeft, target.offsetTop + target.offsetHeight + 3],
        top: [target.offsetLeft, target.offsetTop - panel.offsetHeight - 3],
      };
      const [x, y] = positions[panel.dataset.edge] || positions.right;
      panel.style.left = x + "px";
      panel.style.top = y + "px";
    }
    panel.classList.toggle("window-docked", Boolean(target));
    placed.add(panel);
  }
  for (const panel of workspace.querySelectorAll(".workspace-window")) arrange(panel);
}

function snapWindow(panel) {
  const x = panel.offsetLeft, y = panel.offsetTop;
  const width = panel.offsetWidth, height = panel.offsetHeight;
  let best;
  for (const target of workspace.querySelectorAll(".workspace-window:not([hidden])")) {
    if (target === panel || ["map-window", "settings-window"].includes(target.id)) continue;
    const seen = new Set();
    let parent = target;
    while (parent && parent !== panel && !seen.has(parent)) {
      seen.add(parent);
      parent = dockTarget(parent);
    }
    if (parent === panel) continue;
    const tx = target.offsetLeft, ty = target.offsetTop;
    const right = tx + target.offsetWidth, bottom = ty + target.offsetHeight;
    const overlapX = Math.min(x + width, right) - Math.max(x, tx);
    const overlapY = Math.min(y + height, bottom) - Math.max(y, ty);
    const edges = [["right", Math.abs(x - right), overlapY], ["left", Math.abs(x + width - tx), overlapY],
      ["bottom", Math.abs(y - bottom), overlapX], ["top", Math.abs(y + height - ty), overlapX]];
    for (const [edge, gap, overlap] of edges) {
      const distance = gap * workspaceCamera.scale;
      if (distance <= 25 && overlap * workspaceCamera.scale > 22 && (!best || distance < best.distance)) {
        best = {id:target.dataset.window, edge, distance};
      }
    }
  }
  if (best) {
    panel.dataset.dock = best.id;
    panel.dataset.edge = best.edge;
  }
  arrangeDockedWindows();
}

function closeWithConfirmation(button, close) {
  button.classList.add("window-icon", "window-close");
  button.textContent = "×";
  let timer;
  const reset = () => {
    button.dataset.confirm = "";
    button.title = "Закрыть окно";
    button.setAttribute("aria-label", button.title);
  };
  reset();
  button.onclick = () => {
    clearTimeout(timer);
    if (button.dataset.confirm) { reset(); close(); return; }
    button.dataset.confirm = "true";
    button.title = "Нажми ещё раз для закрытия";
    button.setAttribute("aria-label", button.title);
    timer = setTimeout(reset, 3500);
  };
}

function updateWindowTitle(panel) {
  panel.querySelector(".window-title strong").textContent = panel.dataset.customTitle || panel.dataset.suggestedTitle;
}

function registerWindow(panel) {
  panel.addEventListener("pointerdown", () => {
    if (panel.id === "settings-window") byId("map-window").style.zIndex = ++stacking;
    else panel.style.zIndex = ++stacking;
    arrangeDockedWindows();
  });
  const title = panel.querySelector(".window-title");
  if (!panel.classList.contains("map-window")) {
    const body = document.createElement("div");
    body.className = "window-body";
    for (const child of [...panel.children]) if (child !== title) body.append(child);
    panel.append(body);
  }
  panel.dataset.suggestedTitle = title.querySelector("strong").textContent;
  const rename = document.createElement("button");
  rename.type = "button";
  rename.className = "window-icon window-rename";
  rename.textContent = "✎";
  rename.setAttribute("aria-label", "Переименовать окно");
  rename.title = "Переименовать окно";
  rename.onclick = () => {
    const value = prompt("Название окна. Пустое поле вернёт предлагаемое название.",
      panel.dataset.customTitle || panel.dataset.suggestedTitle);
    if (value === null) return;
    panel.dataset.customTitle = value.trim().slice(0, 80);
    updateWindowTitle(panel);
    storeLayout();
  };
  const nameGroup = document.createElement("div");
  nameGroup.className = "window-name";
  const heading = title.querySelector("strong");
  heading.before(nameGroup);
  nameGroup.append(heading, rename);
  const resize = document.createElement("button");
  resize.type = "button";
  resize.className = "window-resize";
  resize.textContent = "◢";
  resize.setAttribute("aria-label", "Изменить размер окна");
  resize.title = "Перетащи для изменения размера. Стрелки тоже работают.";
  panel.append(resize);
  resize.onkeydown = event => {
    const delta = {ArrowLeft:[-20,0], ArrowRight:[20,0], ArrowUp:[0,-20], ArrowDown:[0,20]}[event.key];
    if (!delta) return;
    event.preventDefault();
    panel.style.width = Math.max(240, panel.offsetWidth + delta[0]) + "px";
    panel.style.height = Math.max(140, panel.offsetHeight + delta[1]) + "px";
    arrangeDockedWindows();
    storeLayout();
  };
  for (const handle of [title, resize]) {
    let drag;
    handle.onpointerdown = event => {
      if (event.button !== 0 || (handle === title && (panel.id === "settings-window" || event.target.closest("button, select, label")))) return;
      drag = {id:event.pointerId, x:event.clientX, y:event.clientY,
        left:panel.offsetLeft, top:panel.offsetTop, width:panel.offsetWidth, height:panel.offsetHeight};
      handle.setPointerCapture(event.pointerId);
    };
    handle.onpointermove = event => {
      if (drag?.id !== event.pointerId) return;
      const dx = (event.clientX - drag.x) / workspaceCamera.scale;
      const dy = (event.clientY - drag.y) / workspaceCamera.scale;
      if (handle === title) {
        if (!drag.moved && Math.hypot(dx, dy) < 4) return;
        drag.moved = true;
        delete panel.dataset.dock;
        delete panel.dataset.edge;
        panel.style.left = drag.left + dx + "px";
        panel.style.top = drag.top + dy + "px";
      } else {
        panel.style.width = Math.max(240, drag.width + dx) + "px";
        panel.style.height = Math.max(140, drag.height + dy) + "px";
      }
      arrangeDockedWindows();
    };
    handle.onlostpointercapture = () => {
      if (drag?.moved && handle === title && panel.id !== "map-window") snapWindow(panel);
      if (drag) storeLayout();
      drag = null;
    };
  }
}

function zoomWorkspace(factor, x, y) {
  const scale = Math.min(3, Math.max(.2, workspaceCamera.scale * factor));
  const ratio = scale / workspaceCamera.scale;
  workspaceCamera.x = x - (x - workspaceCamera.x) * ratio;
  workspaceCamera.y = y - (y - workspaceCamera.y) * ratio;
  workspaceCamera.scale = scale;
  paintWorkspace();
  storeLayout();
}

byId("workspace-home").onclick = () => {
  Object.assign(workspaceCamera, {x:0, y:0, scale:1});
  const map = byId("map-window");
  workspaceCamera.x = 8 - map.offsetLeft;
  workspaceCamera.y = 8 - map.offsetTop;
  paintWorkspace();
  storeLayout();
};
for (const [id, factor] of [["workspace-zoom-in",1.2], ["workspace-zoom-out",1/1.2]]) {
  byId(id).onclick = () => zoomWorkspace(factor, workspaceScroll.clientWidth / 2, workspaceScroll.clientHeight / 2);
}
const canvasHand = byId("workspace-pan");
canvasHand.onclick = () => {
  const enabled = canvasHand.getAttribute("aria-pressed") !== "true";
  canvasHand.setAttribute("aria-pressed", String(enabled));
  workspaceScroll.classList.toggle("canvas-hand", enabled);
};
document.addEventListener("keydown", event => {
  if (event.code !== "Space" || event.target.closest("button, input, textarea, select, a, summary, dialog, [contenteditable]")) return;
  event.preventDefault();
  heldSpace = true;
});
document.addEventListener("keyup", event => { if (event.code === "Space") heldSpace = false; });
window.addEventListener("blur", () => { heldSpace = false; });
workspaceScroll.addEventListener("wheel", event => {
  if (event.target.closest(".spell-book")) return;
  if (!event.ctrlKey && !event.metaKey && event.target.closest(".workspace-window")) return;
  event.preventDefault();
  event.stopPropagation();
  const bounds = workspaceScroll.getBoundingClientRect();
  zoomWorkspace(Math.exp(-event.deltaY * .002), event.clientX - bounds.left, event.clientY - bounds.top);
}, {capture:true, passive:false});
workspaceScroll.addEventListener("pointerdown", event => {
  const hand = canvasHand.getAttribute("aria-pressed") === "true";
  const blank = !event.target.closest(".workspace-window");
  if (event.button !== 1 && !(event.button === 0 && (hand || heldSpace || blank))) return;
  event.preventDefault();
  event.stopPropagation();
  canvasDrag = {id:event.pointerId, x:event.clientX - workspaceCamera.x, y:event.clientY - workspaceCamera.y};
  workspaceScroll.setPointerCapture(event.pointerId);
}, true);
workspaceScroll.onpointermove = event => {
  if (canvasDrag?.id !== event.pointerId) return;
  workspaceCamera.x = event.clientX - canvasDrag.x;
  workspaceCamera.y = event.clientY - canvasDrag.y;
  paintWorkspace();
};
workspaceScroll.onlostpointercapture = () => { if (canvasDrag) storeLayout(); canvasDrag = null; };

function positionNewWindow(panel) {
  const offset = 30 + (++extraSheet % 6) * 28;
  panel.style.left = (offset - workspaceCamera.x) / workspaceCamera.scale + "px";
  panel.style.top = (offset - workspaceCamera.y) / workspaceCamera.scale + "px";
}

function noteDelete(label, remove) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "delete-note";
  button.textContent = "×";
  button.title = label;
  button.setAttribute("aria-label", label);
  button.onclick = () => { if (confirm(label + "?")) remove(); };
  return button;
}

function renderNotes(panel) {
  const records = noteWindows.get(panel.dataset.window);
  const container = panel.querySelector(".notes-content");
  container.replaceChildren();
  const add = document.createElement("button");
  add.type = "button";
  add.textContent = "+ Заметка";
  add.onclick = () => {
    records.push({title:"", body:""});
    storeLayout();
    renderNotes(panel);
    container.querySelector(".note-card:last-child input").focus();
  };
  container.append(add, noteDelete("Удалить набор заметок", () => {
    noteWindows.delete(panel.dataset.window);
    showNotesIndex(panel);
    storeLayout();
  }));
  function move(from, to) {
    if (from === to || to < 0 || to >= records.length) return;
    records.splice(to, 0, records.splice(from, 1)[0]);
    storeLayout();
    renderNotes(panel);
  }
  let dragged = null;
  records.forEach((note, index) => {
    const card = document.createElement("article");
    card.className = "note-card";
    card.innerHTML = '<div class="note-toolbar"><button type="button" draggable="true" title="Перетащи заметку" aria-label="Перетащить заметку">⠿</button><button type="button" aria-label="Выше">↑</button><button type="button" aria-label="Ниже">↓</button></div><input aria-label="Название заметки" placeholder="Название"><textarea aria-label="Текст заметки" maxlength="16000"></textarea>';
    const [handle, up, down] = card.querySelectorAll("button");
    card.querySelector(".note-toolbar").append(noteDelete("Удалить заметку", () => {
      records.splice(index, 1);
      storeLayout();
      renderNotes(panel);
    }));
    handle.ondragstart = event => { dragged = index; event.dataTransfer.setData("text/plain", String(index)); };
    handle.ondragend = () => { dragged = null; };
    card.ondragover = event => { if (dragged !== null) event.preventDefault(); };
    card.ondrop = event => { event.preventDefault(); if (dragged !== null) move(dragged, index); dragged = null; };
    up.disabled = index === 0;
    down.disabled = index === records.length - 1;
    up.onclick = () => move(index, index - 1);
    down.onclick = () => move(index, index + 1);
    for (const [selector, key] of [["input","title"], ["textarea","body"]]) {
      const field = card.querySelector(selector);
      field.value = note[key];
      field.oninput = () => { note[key] = field.value; storeLayout(); };
    }
    attachNoteEditor(card.querySelector("textarea"), expression => rollWorkspaceNote(expression));
    container.append(card);
  });
}

function showNotesIndex(panel) {
  const container = panel.querySelector(".notes-content");
  container.replaceChildren();
  const heading = document.createElement("h2");
  heading.textContent = "Заметки";
  const create = document.createElement("button");
  create.type = "button";
  create.textContent = "Создать набор заметок";
  create.onclick = () => {
    noteWindows.set(panel.dataset.window, []);
    renderNotes(panel);
    storeLayout();
  };
  container.append(heading, create);
  for (const [id, records] of noteWindows) {
    if (id === panel.dataset.window) continue;
    const saved = [...workspace.querySelectorAll(".notes-window")].find(item => item.dataset.window === id);
    if (!saved) continue;
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = saved.dataset.customTitle || records[0]?.title || "Набор заметок";
    button.onclick = () => {
      setWorkspaceWindow(panel, false);
      if (!noteWindows.get(panel.dataset.window)?.length) panel.remove();
      renderNotes(saved);
      setWorkspaceWindow(saved, true);
    };
    const row = document.createElement("div");
    row.className = "note-set-row";
    row.append(button, noteDelete("Удалить набор «" + button.textContent + "»", () => {
      noteWindows.delete(id);
      showNotesIndex(saved);
      showNotesIndex(panel);
      storeLayout();
    }));
    container.append(row);
  }
}

function createNotesWindow(id = "note-" + crypto.randomUUID()) {
  const panel = document.createElement("section");
  panel.className = "workspace-window notes-window";
  panel.dataset.window = id;
  panel.innerHTML = '<header class="window-title"><strong>Личные заметки</strong><button class="window-icon window-close" type="button">×</button></header><div class="notes-content"></div>';
  workspace.append(panel);
  positionNewWindow(panel);
  registerWindow(panel);
  closeWithConfirmation(panel.querySelector(".window-title > .window-close"), () => setWorkspaceWindow(panel, false));
  return panel;
}

for (const panel of workspace.querySelectorAll(".workspace-window")) registerWindow(panel);
for (const id of ["settings", "notes"]) {
  const panel = byId(id + "-window");
  closeWithConfirmation(byId(id + "-close"), () => setWorkspaceWindow(panel, false));
}

byId("panel-toggle").onclick = () => {
  const settings = byId("settings-window");
  if (settings.hidden) {
    byId("map-window").style.zIndex = ++stacking;
    setWorkspaceWindow(settings, true);
  } else {
    byId("settings-close").click();
  }
};
window.addEventListener("resize", arrangeDockedWindows);

function showRolls(rolls) {
  const feed = byId("dice-feed");
  const latest = rolls.at(-1);
  if (feed.dataset.last === (latest?.id || "")) return;
  const entries = rolls.slice(-5).reverse().map(roll => {
    const item = document.createElement("li");
    const actor = roll.character || "Игрок " + roll.account.slice(0, 6);
    item.textContent = `${actor} · ${roll.expression} → ${roll.total}`;
    item.title = roll.values.join(" + ");
    return item;
  });
  feed.replaceChildren(...entries);
  feed.dataset.last = latest?.id || "";
  byId("dice-latest").textContent = entries[0]?.textContent || "Броски";
}

async function rollWorkspaceNote(expression, character = null) {
  if (!ready || !state) throw new Error("Стол подключается. Повтори бросок чуть позже.");
  const snapshot = await post("tokens", {kind: "roll", expression, character});
  if (snapshot.scene === state?.scene) draw(snapshot);
  return snapshot.rolls.at(-1).total;
}

byId("dice-form").onsubmit = async event => {
  event.preventDefault();
  if (!ready || !state) return;
  const button = event.submitter;
  if (button) button.disabled = true;
  try {
    const snapshot = await post("tokens", {
      kind:"roll", expression:byId("dice-expression").value.trim(), character:activeSheet,
    });
    if (snapshot.scene === state?.scene) draw(snapshot);
  } catch (error) {
    statusLine.textContent = error.message;
  } finally {
    if (button) button.disabled = false;
  }
};

const characterDrawer = byId("character-drawer");
function setupCharacterWindow(window) {
  const content = window.querySelector(".character-pane-content");
  const status = window.querySelector(".character-pane-status");
  let currentRequest;
  let sheetTimer;
  let pendingSave;
  function draftKey(form) {
    return workspaceKey + ":draft:" + window.dataset.window + ":" + form.dataset.sheet;
  }

  async function saveSheet(keepalive = false) {
    clearTimeout(sheetTimer);
    if (pendingSave) await pendingSave;
    const form = content.querySelector('.character-sheet-form[data-dirty="true"]');
    if (!form) return true;
    if (!form.checkValidity()) {
      status.textContent = "Проверь поля листа, чтобы сохранить изменения.";
      layoutStatus("error", "Проверь поля листа");
      return false;
    }
    const body = new URLSearchParams(new FormData(form)).toString();
    if (keepalive && new Blob([body]).size > 48 * 1024) return false;
    const url = new URL(form.action);
    url.searchParams.set("autosave", "1");
    url.searchParams.set("fields", form.changedFields(body).join(","));
    pendingSave = (async () => {
      status.textContent = "Сохраняю лист…";
      layoutStatus("busy", "Сохраняю лист");
      try {
        const response = await fetch(url, {method:"POST", body, keepalive,
          headers:{"Content-Type":"application/x-www-form-urlencoded;charset=UTF-8"}});
        const data = await response.json();
        if (!response.ok) throw new Error(data.detail || "Не удалось сохранить лист.");
        form.dataset.name = data.name;
        content.querySelector(".sheet-heading h1").lastChild.textContent = " " + data.name;
        window.dataset.suggestedTitle = data.name;
        updateWindowTitle(window);
        if (actorWindow === window) focusSheet();
        form.markSaved(body);
        if (queuedLayout === confirmedLayout && !savingLayout) layoutStatus("ok", "Рабочее пространство сохранено");
        status.textContent = "";
        return form.dataset.dirty !== "true";
      } catch (error) {
        status.textContent = error.message;
        layoutStatus("error", "Не удалось сохранить лист");
        return false;
      } finally {
        pendingSave = null;
      }
    })();
    return pendingSave;
  }
  content.addEventListener("sheetchange", event => {
    clearTimeout(sheetTimer);
    const form = event.target;
    const body = new URLSearchParams(new FormData(form)).toString();
    const changes = form.changedFields(body);
    try {
      const key = draftKey(form);
      if (changes.length) {
        sessionStorage.setItem(key, JSON.stringify([...new URLSearchParams(body)].filter(([name]) => changes.includes(name))));
      } else {
        sessionStorage.removeItem(key);
      }
    } catch {}
    if (changes.length) {
      layoutStatus("waiting", "Есть несохранённые изменения листа");
      sheetTimer = setTimeout(() => saveSheet(), 850);
    }
  });
  window.saveSheet = saveSheet;
  function focusSheet() {
    selectRollActor(window);
  }
  window.addEventListener("focusin", focusSheet);
  window.addEventListener("pointerdown", focusSheet);
  async function load(url, options) {
    currentRequest?.abort();
    const request = new AbortController();
    currentRequest = request;
    status.textContent = options ? "Сохраняю…" : "Загрузка…";
    try {
      const response = await fetch(url, {...options, signal: request.signal});
      if (!response.ok) {
        const data = await response.json();
        throw new Error(data.detail || "Не удалось открыть лист.");
      }
      if (response.headers.get("X-Salt-Dice-Fragment") !== "character") {
        throw new Error("Сервер не вернул лист. Обнови страницу стола.");
      }
      const markup = await response.text();
      if (request.signal.aborted) return;
      content.innerHTML = markup;
      window.dataset.characterUrl = response.url;
      const form = content.querySelector(".character-sheet-form");
      if (form) {
        const snapshot = new URLSearchParams(new FormData(form)).toString();
        try {
          const draft = JSON.parse(sessionStorage.getItem(draftKey(form)) || "[]");
          for (const [name, value] of draft) {
            const field = form.elements.namedItem(name);
            if (field) field.value = value;
          }
        } catch {}
        initCharacterForm(form, snapshot);
      }
      window.dataset.suggestedTitle = form?.elements.namedItem("name").value || "Персонажи";
      updateWindowTitle(window);
      storeLayout();
      if (actorWindow === window) focusSheet();
      status.textContent = options ? "Лист сохранён." : "";
    } catch (error) {
      if (!request.signal.aborted) status.textContent = error.message;
    }
  }
  content.addEventListener("click", async event => {
    const anchor = event.target.closest("a");
    if (!anchor || anchor.target === "_blank" || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (!await saveSheet()) return;
    load(anchor.href);
  });
  content.addEventListener("submit", async event => {
    event.preventDefault();
    if (event.target.dataset.wizard === "false") {
      await saveSheet();
      return;
    }
    const button = event.submitter;
    if (button) button.disabled = true;
    try {
      await load(event.target.action, {method: "POST", body: new URLSearchParams(new FormData(event.target))});
    } finally {
      if (button) button.disabled = false;
    }
  });
  window.loadCharacter = load;
  window.openCharacterList = () => { if (!content.hasChildNodes()) load(characterDrawer.dataset.src); };
  return window.openCharacterList;
}

setupCharacterWindow(characterDrawer);
closeWithConfirmation(byId("characters-close"), async () => {
  if (await characterDrawer.saveSheet()) setWorkspaceWindow(characterDrawer, false);
});
function createCharacterWindow(id = "sheet-" + crypto.randomUUID()) {
  const panel = document.createElement("section");
  panel.className = "workspace-window character-drawer extra-sheet-window";
  panel.dataset.window = id;
  panel.innerHTML = '<header class="window-title"><strong>Лист персонажа</strong><button class="window-icon window-close" type="button">×</button></header>'
    + '<p class="character-pane-status" role="status"></p><div class="character-pane-content auth-panel character-panel"></div>';
  workspace.append(panel);
  positionNewWindow(panel);
  registerWindow(panel);
  closeWithConfirmation(panel.querySelector(".window-title > .window-close"), async () => {
    if (!await panel.saveSheet()) return;
    if (actorWindow === panel) selectRollActor(null);
    panel.remove();
    arrangeDockedWindows();
    storeLayout();
  });
  setupCharacterWindow(panel);
  return panel;
}

const launchTypes = {
  characters: () => createCharacterWindow(),
  notes: () => createNotesWindow(),
};

function launchWindow(kind, point) {
  const panel = launchTypes[kind]();
  if (kind === "notes") {
    showNotesIndex(panel);
  }
  if (point) {
    const area = workspaceScroll.getBoundingClientRect();
    panel.style.left = (point.x - area.left - workspaceCamera.x) / workspaceCamera.scale + "px";
    panel.style.top = (point.y - area.top - workspaceCamera.y) / workspaceCamera.scale + "px";
  }
  setWorkspaceWindow(panel, true);
  panel.openCharacterList?.();
}

for (const launcher of document.querySelectorAll("[data-launch]")) {
  let drag;
  let ghost;
  let dragged = false;
  launcher.onpointerdown = event => {
    if (event.button !== 0) return;
    dragged = false;
    drag = {pointer:event.pointerId, x:event.clientX, y:event.clientY};
    launcher.setPointerCapture(event.pointerId);
  };
  launcher.onpointermove = event => {
    if (drag?.pointer !== event.pointerId) return;
    if (!ghost && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) > 6) {
      dragged = true;
      ghost = document.createElement("span");
      ghost.className = "window-drag-preview";
      ghost.textContent = launcher.textContent.trim();
      document.body.append(ghost);
    }
    if (ghost) {
      ghost.style.left = event.clientX + 10 + "px";
      ghost.style.top = event.clientY + 10 + "px";
    }
  };
  launcher.onpointerup = event => {
    if (drag?.pointer !== event.pointerId || !dragged) return;
    const area = workspaceScroll.getBoundingClientRect();
    if (event.clientX >= area.left && event.clientX < area.right &&
        event.clientY >= area.top && event.clientY < area.bottom) {
      launchWindow(launcher.dataset.launch, {x:event.clientX, y:event.clientY});
    }
  };
  launcher.onlostpointercapture = () => { drag = null; ghost?.remove(); ghost = null; };
  launcher.onclick = event => {
    if (!dragged || event.detail === 0) launchWindow(launcher.dataset.launch);
    dragged = false;
  };
}

restoreWorkspace(workspace.dataset.account);
document.querySelector(".table-back").addEventListener("click", async event => {
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  const anchor = event.currentTarget;
  const results = await saveSheets();
  if (results.some(result => result === false)) {
    layoutStatus("error", "Проверь несохранённые листы");
    return;
  }
  await flushWorkspace();
  if (queuedLayout !== confirmedLayout) {
    layoutStatus("error", "Сохрани окна и заметки перед выходом");
    return;
  }
  location.href = anchor.href;
});
window.addEventListener("pagehide", () => {
  saveSheets(true);
  flushWorkspace(true);
});
