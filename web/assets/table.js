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
      event.target.closest?.("input, select, textarea, [contenteditable]")) return;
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
  const x = (clientX - bounds.left) / (44 * camera.scale);
  const y = (clientY - bounds.top) / (44 * camera.scale);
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
    event.clientX - bounds.left, event.clientY - bounds.top);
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
  const dx = event.clientX - gesture.x;
  const dy = event.clientY - gesture.y;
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
    x: Math.max(0, Math.min(state.grid.columns - 0.0001, finished.origin.x + (event.clientX - finished.x) / (44 * camera.scale))),
    y: Math.max(0, Math.min(state.grid.rows - 0.0001, finished.origin.y + (event.clientY - finished.y) / (44 * camera.scale))),
  };
  saveToken({kind: "move", id: finished.id, snap: snap}, cell);
}
window.addEventListener("pointerup", finishGesture);
window.addEventListener("pointercancel", finishGesture);

async function post(action, data) {
  const response = await fetch(path + "/" + action + sceneQuery(), {
    method: "POST",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify(data)
  });
  if (!response.ok) {
    const error = await response.json();
    throw new Error(error.detail || "Не удалось выполнить действие.");
  }
  return response.json();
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
    marker.style.setProperty("--piece-color", token.color || "#9a6947");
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
  };
  socket.onclose = event => {
    clearInterval(timer);
    ready = false;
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
const workspaceNotes = byId("workspace-notes");
let workspaceKey;
let stacking = 1;
let extraSheet = 0;
let activeSheet = null;
let activeSheetName = "";
const toggles = {
  "settings-window": "panel-toggle", "notes-window": "notes-toggle", "character-drawer": "characters-toggle",
};

function storeLayout() {
  if (!workspaceKey) return;
  const layout = {};
  for (const window of workspace.querySelectorAll("[data-window]")) {
    layout[window.dataset.window] = [window.style.left, window.style.top];
  }
  try { localStorage.setItem(workspaceKey, JSON.stringify(layout)); } catch {}
}

function restoreWorkspace(account) {
  const key = "salt-workspace:" + path + ":" + account;
  if (workspaceKey === key) return;
  workspaceKey = key;
  try {
    const layout = JSON.parse(localStorage.getItem(key) || "{}");
    for (const window of workspace.querySelectorAll("[data-window]")) {
      const position = layout[window.dataset.window];
      if (Array.isArray(position)) [window.style.left, window.style.top] = position;
    }
    workspaceNotes.value = localStorage.getItem(key + ":notes") || "";
  } catch {}
}

workspaceNotes.oninput = () => {
  if (!workspaceKey) return;
  try { localStorage.setItem(workspaceKey + ":notes", workspaceNotes.value); } catch {}
};

function setWorkspaceWindow(window, open) {
  window.hidden = !open;
  if (open) {
    window.style.zIndex = ++stacking;
    window.scrollIntoView({block: "nearest", inline: "nearest"});
  }
  const button = byId(toggles[window.id]);
  if (button) button.setAttribute("aria-expanded", String(open));
}

function registerWindow(window) {
  window.addEventListener("pointerdown", () => { window.style.zIndex = ++stacking; });
  const title = window.querySelector(".window-title");
  let drag;
  title.onpointerdown = event => {
    if (event.button !== 0 || event.target.closest("button")) return;
    drag = {id: event.pointerId, x: event.clientX - window.offsetLeft,
      y: event.clientY - window.offsetTop, sx: workspaceScroll.scrollLeft, sy: workspaceScroll.scrollTop};
    title.setPointerCapture(event.pointerId);
  };
  title.onpointermove = event => {
    if (drag?.id !== event.pointerId) return;
    const x = event.clientX - drag.x + workspaceScroll.scrollLeft - drag.sx;
    const y = event.clientY - drag.y + workspaceScroll.scrollTop - drag.sy;
    window.style.left = Math.min(workspace.clientWidth - 130, Math.max(0, x)) + "px";
    window.style.top = Math.min(workspace.clientHeight - 48, Math.max(0, y)) + "px";
  };
  title.onlostpointercapture = () => { if (drag) storeLayout(); drag = null; };
}

for (const window of workspace.querySelectorAll(".workspace-window")) registerWindow(window);
for (const id of ["settings", "notes"]) {
  const window = byId(id + "-window");
  byId(toggles[window.id]).onclick = () => setWorkspaceWindow(window, window.hidden);
  byId(id + "-close").onclick = () => setWorkspaceWindow(window, false);
}
byId("workspace-home").onclick = () => workspaceScroll.scrollTo(0, 0);

function showRolls(rolls) {
  const entries = rolls.slice(-5).reverse().map(roll => {
    const item = document.createElement("li");
    const actor = roll.character || "Игрок " + roll.account.slice(0, 6);
    item.textContent = `${actor} · ${roll.expression} → ${roll.total}`;
    item.title = roll.values.join(" + ");
    return item;
  });
  const feed = byId("dice-feed");
  if (feed.dataset.last !== rolls.at(-1)?.id) {
    feed.replaceChildren(...entries);
    feed.dataset.last = rolls.at(-1)?.id || "";
  }
}

byId("dice-form").onsubmit = async event => {
  event.preventDefault();
  if (!ready || !state?.scene) return;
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
  function focusSheet() {
    const form = content.querySelector(".character-sheet-form");
    activeSheet = form?.dataset.sheet || null;
    activeSheetName = form?.dataset.name || "";
    byId("dice-actor").textContent = activeSheetName ? "Бросок: " + activeSheetName : "Бросок от игрока";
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
      const form = content.querySelector(".character-sheet-form");
      if (form) initCharacterForm(form);
      focusSheet();
      status.textContent = options ? "Лист сохранён." : "";
    } catch (error) {
      if (!request.signal.aborted) status.textContent = error.message;
    }
  }
  content.addEventListener("click", event => {
    const anchor = event.target.closest("a");
    if (!anchor || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (anchor.hasAttribute("data-character-close")) setWorkspaceWindow(window, false);
    else load(anchor.href);
  });
  content.addEventListener("submit", async event => {
    event.preventDefault();
    const button = event.submitter;
    if (button) button.disabled = true;
    try {
      await load(event.target.action, {method: "POST", body: new URLSearchParams(new FormData(event.target))});
    } finally {
      if (button) button.disabled = false;
    }
  });
  return () => { if (!content.hasChildNodes()) load(characterDrawer.dataset.src); };
}

const openCharacterList = setupCharacterWindow(characterDrawer);
byId("characters-toggle").onclick = () => {
  setWorkspaceWindow(characterDrawer, characterDrawer.hidden);
  if (!characterDrawer.hidden) openCharacterList();
};
byId("characters-close").onclick = () => setWorkspaceWindow(characterDrawer, false);
byId("characters-new-window").onclick = () => {
  if (workspace.querySelectorAll(".extra-sheet-window").length >= 8) {
    statusLine.textContent = "Можно открыть до восьми дополнительных листов.";
    return;
  }
  const window = document.createElement("section");
  window.className = "workspace-window character-drawer extra-sheet-window";
  window.style.left = Math.max(0, workspaceScroll.scrollLeft + 30 + (++extraSheet % 6) * 35) + "px";
  window.style.top = workspaceScroll.scrollTop + 28 + (extraSheet % 6) * 35 + "px";
  window.innerHTML = '<header class="window-title"><strong>Лист персонажа</strong><button type="button">Закрыть</button></header>'
    + '<p class="character-pane-status" role="status"></p><div class="character-pane-content auth-panel character-panel"></div>';
  workspace.append(window);
  registerWindow(window);
  window.querySelector("button").onclick = () => window.remove();
  setWorkspaceWindow(window, true);
  setupCharacterWindow(window)();
};
