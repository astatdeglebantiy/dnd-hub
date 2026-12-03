const byId = id => document.getElementById(id);
const board = byId("board");
const choices = byId("tokens");
const statusLine = byId("status");
const path = location.pathname;
let state;
let pending;
let ready = false;
let stopped = false;
const viewport = byId("viewport");
const zoom = byId("zoom");
const camera = {x: 0, y: 0, scale: 1};
let gesture;
let hand = false;

function paintCamera() {
  board.style.transform = `translate(${camera.x}px, ${camera.y}px) scale(${camera.scale})`;
  zoom.value = Math.round(camera.scale * 100);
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
  const x = Math.floor((clientX - bounds.left) / (44 * camera.scale));
  const y = Math.floor((clientY - bounds.top) / (44 * camera.scale));
  if (x < 0 || y < 0 || x >= state.grid.columns || y >= state.grid.rows) return null;
  return {x, y};
}

function canMove(token) {
  return state.role !== "player" || token.owner === state.account;
}

byId("fit").onclick = fitMap;
byId("pan").onclick = event => {
  hand = !hand;
  event.currentTarget.setAttribute("aria-pressed", String(hand));
  viewport.classList.toggle("hand", hand);
};
zoom.oninput = () => zoomAt(Number(zoom.value) / 100, viewport.clientWidth / 2, viewport.clientHeight / 2);
viewport.addEventListener("wheel", event => {
  if (event.target.closest(".map-controls")) return;
  event.preventDefault();
  const bounds = viewport.getBoundingClientRect();
  zoomAt(camera.scale * (event.deltaY < 0 ? 1.14 : 1 / 1.14),
    event.clientX - bounds.left, event.clientY - bounds.top);
}, {passive: false});

viewport.addEventListener("pointerdown", event => {
  if (!ready || gesture || event.target.closest(".map-controls") || ![0, 1].includes(event.button)) return;
  const token = event.target.closest("[data-token]");
  const id = token?.dataset.token;
  const pan = hand || event.button === 1 || (!pending && !choices.value && !token);
  if (!pan && (pending || !id || !canMove(state.tokens[id]))) return;
  gesture = {pointer: event.pointerId, pan, id, token, x: event.clientX, y: event.clientY,
    cameraX: camera.x, cameraY: camera.y, moved: false};
  if (event.button === 1) event.preventDefault();
});
viewport.addEventListener("pointermove", event => {
  if (gesture?.pointer !== event.pointerId) return;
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
    gesture.token.style.transform = `translate(${dx / camera.scale}px, ${dy / camera.scale}px)`;
    gesture.token.classList.add("dragging");
  }
});
function finishGesture(event) {
  if (gesture?.pointer !== event.pointerId) return;
  const finished = gesture;
  gesture = null;
  if (finished.token) {
    finished.token.style.transform = "";
    finished.token.classList.remove("dragging");
  }
  if (!finished.moved || finished.pan || event.type !== "pointerup" || !ready) return;
  const cell = mapCell(event.clientX, event.clientY);
  if (cell) saveToken({kind: "move", id: finished.id}, cell);
}
window.addEventListener("pointerup", finishGesture);
window.addEventListener("pointercancel", finishGesture);

async function post(action, data) {
  const response = await fetch(path + "/" + action, {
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

function draw(snapshot) {
  const grid = snapshot.grid;
  if (!state || state.grid.columns !== grid.columns || state.grid.rows !== grid.rows) {
    buildGrid(grid.columns, grid.rows);
    if (!state) fitMap();
    byId("columns").value = grid.columns;
    byId("rows").value = grid.rows;
  }
  if (grid.image && grid.image !== state?.grid.image) board.style.backgroundImage = "url(" + path + "/map?v=" + grid.image + ")";
  if (!state || state.role !== snapshot.role) {
    const roles = {gm: "мастер", assistant: "помощник мастера", player: "игрок"};
    statusLine.textContent = "За столом · " + roles[snapshot.role];
    byId("workshop").hidden = snapshot.role === "player";
    byId("master-tools").hidden = snapshot.role !== "gm";
    pending = null;
  }
  state = snapshot;
  byId("account").textContent = state.account;
  const selected = choices.value;
  choices.replaceChildren(new Option("Выбрать фишку", ""));
  for (const cell of board.children) {
    cell.textContent = "";
    cell.className = "";
    cell.title = cell.getAttribute("aria-label");
  }
  for (const [id, token] of Object.entries(state.tokens)) {
    const cell = board.children[token.y * grid.columns + token.x];
    const marker = document.createElement("span");
    marker.className = "token-marker";
    marker.dataset.token = id;
    marker.textContent = token.name.trim().slice(0, 2).toLocaleUpperCase();
    marker.title = token.name;
    if (token.hidden) marker.classList.add("secret");
    if (selected === id) marker.classList.add("selected");
    cell.append(marker);
    cell.title += " · " + token.name;
    if (canMove(token)) choices.add(new Option(token.name, id));
  }
  choices.value = selected;
  const token = state.tokens[choices.value];
  byId("token-details").textContent = token
    ? `${token.name} · клетка ${token.x + 1}, ${token.y + 1}${token.hidden ? " · скрыта" : ""}`
    : "Выбери фишку на карте или в списке.";
}

async function saveToken(action, cell) {
  try {
    const snapshot = await post("tokens", {...action, ...cell});
    pending = null;
    draw(snapshot);
    statusLine.textContent = "Позиция сохранена.";
  } catch (error) {
    statusLine.textContent = error.message;
  }
}

function buildGrid(columns, rows) {
  board.replaceChildren();
  board.style.gridTemplateColumns = "repeat(" + columns + ",var(--cell))";
  for (let index = 0; index < columns * rows; index++) {
    const cell = document.createElement("button");
    cell.setAttribute("aria-label", "Клетка " + (index % columns + 1) + ", " + (Math.floor(index / columns) + 1));
    board.append(cell);
  }
}
board.addEventListener("click", event => {
  if (!ready || hand) return;
  const cell = event.target.closest("button");
  if (!cell) return;
  const index = Array.prototype.indexOf.call(board.children, cell);
  const {columns} = state.grid;
  const position = {x: index % columns, y: Math.floor(index / columns)};
  const marker = event.target.closest("[data-token]") || cell.querySelector("[data-token]");
  if (!pending && marker && canMove(state.tokens[marker.dataset.token])) {
    choices.value = marker.dataset.token;
    draw(state);
    return;
  }
  if (pending || choices.value) saveToken(pending || {kind: "move", id: choices.value}, position);
});
choices.onchange = () => { pending = null; if (state) draw(state); };
byId("place").onsubmit = event => {
  event.preventDefault();
  pending = {kind:"place", name:byId("name").value, owner:byId("owner").value.trim()};
  choices.value = "";
  statusLine.textContent = "Выбери клетку для новой фишки.";
};
byId("invite").onclick = async () => {
  try { byId("code").textContent = "Одноразовый код на сутки: " + (await post("invite", {})).code; }
  catch (error) { statusLine.textContent = error.message; }
};

function connect() {
  const socket = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + path + "/live");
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
    state = undefined;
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
    draw(await post("tokens", {kind:"grid", columns:Number(byId("columns").value), rows:Number(byId("rows").value)}));
  } catch (error) { statusLine.textContent = error.message; }
};
for (const kind of ["hide", "remove"]) {
  byId(kind).onclick = async () => {
    if (!choices.value) { statusLine.textContent = "Сначала выбери фишку."; return; }
    try { draw(await post("tokens", {kind, id:choices.value})); }
    catch (error) { statusLine.textContent = error.message; }
  };
}
byId("map").onchange = async event => {
  const file = event.target.files[0];
  if (!file) return;
  try {
    const image = await createImageBitmap(file);
    const scale = Math.min(1, 2560 / Math.max(image.width, image.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
    image.close();
    const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/webp", 0.86));
    if (!blob || blob.size > 4194304) throw Error("Уменьши изображение и попробуй снова.");
    const response = await fetch(path + "/map", {method:"POST", body:blob});
    if (!response.ok) throw Error("Не удалось сохранить карту.");
    statusLine.textContent = "Карта сохранена.";
  } catch (error) { statusLine.textContent = error.message; }
  event.target.value = "";
};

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
