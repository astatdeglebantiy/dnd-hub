function noteElement(tag, text = "") {
  const element = document.createElement(tag);
  element.textContent = text;
  return element;
}

function noteInline(element, text) {
  const tokens = /\*\*([^*\n]+)\*\*|\*([^*\n]+)\*|`([^`\n]+)`|\|\|([^|\n]+)\|\||\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g;
  let offset = 0;
  for (const match of text.matchAll(tokens)) {
    element.append(text.slice(offset, match.index));
    const [, bold, italic, code, secret, label, url] = match;
    if (label) {
      const link = noteElement("a", label);
      link.href = url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      element.append(link);
    } else if (secret) {
      const fold = noteElement("details");
      fold.append(noteElement("summary", "Спойлер"), noteElement("span", secret));
      element.append(fold);
    } else element.append(noteElement(bold ? "strong" : italic ? "em" : "code", bold || italic || code));
    offset = match.index + match[0].length;
  }
  element.append(text.slice(offset));
}

function attachNoteEditor(field, roll) {
  const editor = noteElement("div");
  editor.className = "note-editor";
  field.after(editor);
  const tools = noteElement("div");
  tools.className = "note-format";
  const preview = noteElement("div");
  preview.className = "note-preview";
  preview.hidden = true;
  const toggle = noteElement("button", "Предпросмотр");
  toggle.type = "button";
  toggle.setAttribute("aria-pressed", "false");
  editor.append(tools, preview);
  tools.append(toggle);

  function render() {
    const openSpoilers = [...preview.querySelectorAll(".note-spoiler")].map(block => block.open);
    let spoilerIndex = 0;
    preview.replaceChildren();
    let list;
    let fence;
    let spoiler;
    let target = preview;
    for (const [index, line] of field.value.split("\n").entries()) {
      const fold = !fence && line.match(/^:::spoiler(?:\s+(.+))?$/);
      if (fold && !spoiler) {
        spoiler = noteElement("details");
        spoiler.className = "note-spoiler";
        spoiler.open = Boolean(openSpoilers[spoilerIndex++]);
        spoiler.append(noteElement("summary", fold[1] || "Спойлер"));
        preview.append(spoiler);
        target = spoiler;
        list = null;
        continue;
      }
      if (!fence && spoiler && line.trim() === ":::") {
        spoiler = null;
        target = preview;
        list = null;
        continue;
      }
      if (line.startsWith("```")) {
        if (fence) fence = null;
        else { fence = noteElement("pre"); target.append(fence); }
        list = null;
        continue;
      }
      if (fence) { fence.textContent += line + "\n"; continue; }
      const resource = line.match(/^::resource\s+(.+?)\s+(\d{1,5})\/(\d{1,5})\s*$/);
      const dice = line.match(/^::roll\s+(\d{0,3}d\d{1,4}(?:[+-]\d{1,4})?)\s*$/i);
      const item = line.match(/^\s*(?:([-+*])|(\d+)\.)\s+(.+)$/);
      const heading = line.match(/^(#{1,6})\s+(.+)$/);
      if (!item) list = null;
      if (resource) {
        const [, name, current, max] = resource;
        const row = noteElement("div", name + " ");
        row.className = "note-resource";
        const meter = noteElement("span", current + "/" + max);
        row.append(meter);
        for (const step of [-1, 1]) {
          const button = noteElement("button", step < 0 ? "−" : "+");
          button.type = "button";
          button.setAttribute("aria-label", (step < 0 ? "Уменьшить " : "Увеличить ") + name);
          button.disabled = step < 0 ? Number(current) <= 0 : Number(current) >= Number(max);
          button.onclick = () => {
            const lines = field.value.split("\n");
            lines[index] = "::resource " + name + " " + Math.max(0, Math.min(Number(max), Number(current) + step)) + "/" + max;
            const value = lines.join("\n");
            if (field.maxLength >= 0 && value.length > field.maxLength) return;
            const position = Array.from(preview.querySelectorAll(".note-resource")).indexOf(row);
            field.value = value;
            field.dispatchEvent(new Event("input", {bubbles: true}));
            preview.querySelectorAll(".note-resource")[position]?.querySelector("button:not(:disabled)")?.focus();
          };
          row.append(button);
        }
        target.append(row);
      } else if (dice) {
        const row = noteElement("details");
        row.className = "note-roll";
        const formula = noteElement("input");
        formula.value = dice[1];
        formula.setAttribute("aria-label", "Формула броска");
        const button = noteElement("button", "Бросить");
        const result = noteElement("output");
        button.type = "button";
        button.onclick = async () => {
          button.disabled = true;
          try { result.textContent = " " + await roll(formula.value.trim()); }
          catch (error) { result.textContent = " " + error.message; }
          finally { button.disabled = false; }
        };
        row.append(noteElement("summary", "⚄ " + dice[1]), formula, button, result);
        target.append(row);
      } else if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) target.append(noteElement("hr"));
      else if (item) {
        const tag = item[2] ? "ol" : "ul";
        if (list?.localName !== tag) {
          list = noteElement(tag);
          if (item[2]) list.start = Number(item[2]);
          target.append(list);
        }
        const entry = noteElement("li");
        noteInline(entry, item[3]);
        list.append(entry);
      } else if (line.trim()) {
        const quote = line.startsWith("> ");
        const block = noteElement(heading ? "h" + Math.min(6, heading[1].length + 2) : quote ? "blockquote" : "p");
        noteInline(block, heading ? heading[2] : quote ? line.slice(2) : line);
        target.append(block);
      }
    }
    preview.classList.toggle("empty-note", !preview.hasChildNodes());
  }

  function showPreview(show) {
    preview.hidden = !show;
    field.hidden = show;
    editor.classList.toggle("reading", show);
    toggle.textContent = show ? "✎" : "Готово";
    toggle.title = show ? "Редактировать заметку" : "Вернуться к чтению";
    toggle.setAttribute("aria-label", toggle.title);
    toggle.removeAttribute("aria-pressed");
    for (const button of tools.querySelectorAll("[data-edit-only]")) button.hidden = show;
    if (show) render();
  }
  toggle.onclick = () => {
    showPreview(preview.hidden);
    if (!field.hidden) field.focus();
  };
  preview.ondblclick = event => {
    if (event.target.closest("button, summary, a, input, output")) return;
    showPreview(false);
    field.focus();
  };
  field.addEventListener("input", () => { if (!preview.hidden) render(); });
  for (const [label, format, block] of [
    ["Жирный", text => "**" + (text || "текст") + "**"],
    ["Спойлер", text => ":::spoiler Название\n" + (text || "Скрытый текст") + "\n:::", true],
    ["Ресурс", text => "::resource " + (text || "Ячейки").replaceAll("\n", " ") + " 3/3", true],
    ["Разделитель", () => "---", true],
    ["Бросок", text => "::roll " + (text.trim() || "1d20"), true],
  ]) {
    const button = noteElement("button", label);
    button.type = "button";
    button.onclick = () => {
      showPreview(false);
      const {selectionStart: start, selectionEnd: end, value} = field;
      let insertion = format(value.slice(start, end));
      if (block) {
        if (start && value[start - 1] !== "\n") insertion = "\n" + insertion;
        if (end < value.length && value[end] !== "\n") insertion += "\n";
      }
      if (field.maxLength >= 0 && value.length - (end - start) + insertion.length > field.maxLength) return;
      field.setRangeText(insertion, start, end, "end");
      field.dispatchEvent(new Event("input", {bubbles: true}));
      field.focus();
    };
    button.dataset.editOnly = "";
    tools.append(button);
  }
  showPreview(true);
}
