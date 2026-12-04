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
      const button = noteElement("button", "Показать спойлер");
      button.type = "button";
      button.onclick = () => { button.textContent = button.textContent === secret ? "Показать спойлер" : secret; };
      element.append(button);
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
    preview.replaceChildren();
    let list;
    let fence;
    for (const [index, line] of field.value.split("\n").entries()) {
      if (line.startsWith("```")) {
        if (fence) fence = null;
        else { fence = noteElement("pre"); preview.append(fence); }
        list = null;
        continue;
      }
      if (fence) { fence.textContent += line + "\n"; continue; }
      const resource = line.match(/^::resource\s+(.+?)\s+(\d{1,5})\/(\d{1,5})\s*$/);
      const dice = line.match(/^::roll\s+(\d{1,3}d\d{1,4}(?:[+-]\d{1,4})?)\s*$/i);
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
            const position = Array.from(preview.children).indexOf(row);
            field.value = value;
            field.dispatchEvent(new Event("input", {bubbles: true}));
            preview.children[position]?.querySelector("button:not(:disabled)")?.focus();
          };
          row.append(button);
        }
        preview.append(row);
      } else if (dice) {
        const button = noteElement("button", "⚄ " + dice[1]);
        const result = noteElement("output");
        const row = noteElement("p");
        button.type = "button";
        button.onclick = async () => {
          button.disabled = true;
          try { result.textContent = " " + await roll(dice[1]); }
          catch (error) { result.textContent = " " + error.message; }
          finally { button.disabled = false; }
        };
        row.append(button, result);
        preview.append(row);
      } else if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) preview.append(noteElement("hr"));
      else if (item) {
        const tag = item[2] ? "ol" : "ul";
        if (list?.localName !== tag) {
          list = noteElement(tag);
          if (item[2]) list.start = Number(item[2]);
          preview.append(list);
        }
        const entry = noteElement("li");
        noteInline(entry, item[3]);
        list.append(entry);
      } else if (line.trim()) {
        const quote = line.startsWith("> ");
        const block = noteElement(heading ? "h" + Math.min(6, heading[1].length + 2) : quote ? "blockquote" : "p");
        noteInline(block, heading ? heading[2] : quote ? line.slice(2) : line);
        preview.append(block);
      }
    }
    if (!preview.hasChildNodes()) preview.append(noteElement("p", "Заметка пока пуста."));
  }

  function showPreview(show) {
    preview.hidden = !show;
    field.hidden = show;
    toggle.textContent = show ? "Редактировать" : "Предпросмотр";
    toggle.setAttribute("aria-pressed", String(show));
    if (show) render();
  }
  toggle.onclick = () => showPreview(preview.hidden);
  field.addEventListener("input", () => { if (!preview.hidden) render(); });
  for (const [label, format, block] of [
    ["Жирный", text => "**" + (text || "текст") + "**"],
    ["Спойлер", text => "||" + (text || "секрет").replaceAll("\n", " ") + "||"],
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
    tools.append(button);
  }
}
