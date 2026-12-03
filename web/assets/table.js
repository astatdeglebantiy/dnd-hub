const byId = id => document.getElementById(id);
const board = byId("board");
const choices = byId("tokens");
const statusLine = byId("status");
const path = location.pathname;
let state;
let pending;
let ready = false;
let stopped = false;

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
    cell.textContent += (cell.textContent ? ", " : "") + token.name;
    cell.className = "occupied";
    cell.title = cell.textContent;
    if (state.role !== "player" || token.owner === state.account) {
      choices.add(new Option(token.name + (token.hidden ? " · скрыта" : ""), id));
      if (selected === id) cell.classList.add("selected");
    }
  }
  choices.value = selected in state.tokens ? selected : "";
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
board.addEventListener("click", async event => {
  const index = Array.prototype.indexOf.call(board.children, event.target);
  if (index < 0 || !ready) return;
  const x = index % state.grid.columns;
  const y = Math.floor(index / state.grid.columns);
  if (!pending && !choices.value) {
    const own = Object.entries(state.tokens).find(([, t]) =>
      t.x === x && t.y === y && (state.role !== "player" || t.owner === state.account));
    if (own) { choices.value = own[0]; draw(state); }
    return;
  }
  try {
    const action = pending || {kind:"move", id:choices.value};
    const snapshot = await post("tokens", {...action, x, y});
    pending = null;
    choices.value = "";
    draw(snapshot);
    statusLine.textContent = "Ход сохранён.";
  } catch (error) { statusLine.textContent = error.message; }
});
choices.onchange = () => { pending = null; if (state) draw(state); };
byId("zoom").oninput = event => board.style.setProperty("--cell", event.target.value + "px");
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
