let characterFormId = 0;
function initCharacterForm(form) {
  const suffix = ++characterFormId;
  for (const input of form.querySelectorAll("input[list]")) {
    const source = form.querySelector("#" + input.getAttribute("list"));
    source.id += "-" + suffix;
    input.setAttribute("list", source.id);
  }
  const fields = form.elements;
  const sections = [...form.querySelectorAll("[data-section]")];
  const steps = [...form.querySelectorAll("[data-step]")];
  const back = form.querySelector('[data-control="step-back"]');
  const next = form.querySelector('[data-control="step-next"]');
  const save = form.querySelector('[data-control="sheet-save"]');

  for (const output of form.querySelectorAll("[data-ability]")) {
    const input = fields.namedItem(output.dataset.ability);
    input.addEventListener("input", () => {
      const value = input.valueAsNumber;
      if (!Number.isFinite(value)) { output.value = ""; return; }
      const modifier = Math.floor((value - 10) / 2);
      output.value = modifier >= 0 ? "+" + modifier : String(modifier);
    });
  }

  const level = fields.namedItem("level");
  const proficiency = form.querySelector('[data-control="proficiency"]');
  level.addEventListener("input", () => {
    proficiency.value = level.validity.valid ? "+" + (2 + Math.floor((level.valueAsNumber - 1) / 4)) : "";
  });

  const suggest = form.querySelector('[data-control="suggest-hp"]');
  suggest.hidden = false;
  suggest.onclick = () => {
    const name = fields.namedItem("class").value;
    const die = Number([...fields.namedItem("class").list.options]
      .find(option => option.value === name)?.dataset.die);
    const level = fields.namedItem("level").valueAsNumber;
    const con = fields.namedItem("con").valueAsNumber;
    const status = form.querySelector('[data-control="hp-status"]');
    if (!die || !fields.namedItem("level").checkValidity() || !fields.namedItem("con").checkValidity()) {
      status.textContent = "Выбери класс из списка, уровень и Телосложение.";
      return;
    }
    const modifier = Math.floor((con - 10) / 2);
    const hp = Math.max(1, die + modifier) + (level - 1) * Math.max(1, die / 2 + 1 + modifier);
    fields.namedItem("hp").value = hp;
    fields.namedItem("max_hp").value = hp;
    status.textContent = "Использовано фиксированное здоровье за уровень. Черты и мультикласс учитываются вручную.";
  };

  initSpellBook(form);
  for (const field of form.querySelectorAll("textarea")) {
    attachNoteEditor(field, async expression => {
      const character = form.dataset.sheet || null;
      if (typeof rollWorkspaceNote === "function") return rollWorkspaceNote(expression, character);
      const response = await fetch(form.dataset.spellsUrl.replace(/spells$/, "tokens"), {
        method: "POST", headers: {"Content-Type": "application/json"},
        body: JSON.stringify({kind: "roll", expression, character}),
      });
      const board = await response.json();
      if (!response.ok) throw new Error(board.detail || "Бросок не выполнен.");
      return board.rolls.at(-1).total;
    });
  }

  if (form.dataset.wizard === "true") {
    let current = 0;
    function showStep(index) {
      current = index;
      sections.forEach((section, i) => { section.hidden = i !== index; });
      steps.forEach((button, i) => {
        if (i === index) button.setAttribute("aria-current", "step");
        else button.removeAttribute("aria-current");
      });
      back.hidden = index === 0;
      next.hidden = index === sections.length - 1;
      save.hidden = !next.hidden;
    }

    function advance(index) {
      if (index > current) {
        const invalid = sections.slice(0, index).flatMap(section => [...section.querySelectorAll("input")])
          .find(input => !input.validity.valid);
        if (invalid) {
          showStep(sections.indexOf(invalid.closest("fieldset")));
          invalid.reportValidity();
          return;
        }
      }
      showStep(index);
    }
    form.querySelector(".sheet-steps").hidden = false;
    steps.forEach((button, i) => { button.onclick = () => advance(i); });
    back.onclick = () => showStep(current - 1);
    next.onclick = () => advance(current + 1);
    form.addEventListener("invalid", event => {
      showStep(sections.indexOf(event.target.closest("fieldset")));
    }, true);
    showStep(0);
  }
}

function initSpellBook(form) {
  const book = form.querySelector(".spell-book");
  const open = form.querySelector(".spell-open");
  const field = form.elements.namedItem("prepared_spells");
  const prepared = new Set(JSON.parse(field.value));
  const control = name => book.querySelector('[data-spells="' + name + '"]');
  const results = control("results");
  const status = control("status");
  const search = control("search");
  const level = control("level");
  const classes = control("class");
  const importLabel = control("import");
  const fileInput = importLabel.querySelector("input");
  const pageSize = 60;
  let shown = pageSize;
  let spells = [];
  let mode = prepared.size ? "prepared" : "all";
  let loading = false;

  function element(tag, text) {
    const node = document.createElement(tag);
    node.textContent = text;
    return node;
  }

  function updateCounts() {
    open.textContent = "Книга заклинаний" + (prepared.size ? " · " + prepared.size : "");
    control("prepared").textContent = "Подготовленные (" + prepared.size + ")";
    control("all").textContent = "Все доступные (" + spells.length + ")";
  }

  function render() {
    updateCounts();
    for (const name of ["all", "prepared"]) control(name).setAttribute("aria-pressed", String(mode === name));
    const query = search.value.trim().toLocaleLowerCase();
    const found = spells.filter(spell =>
      (mode === "all" || prepared.has(spell.id)) &&
      (!classes.value || spell.classes.includes(classes.value)) &&
      (level.value === "" || spell.level === Number(level.value)) &&
      spell.name.toLocaleLowerCase().includes(query)
    );
    const items = document.createDocumentFragment();
    for (const spell of found.slice(0, shown)) {
      const row = document.createElement("article");
      row.className = "spell-entry";
      const details = document.createElement("details");
      details.append(element("summary", "✦ " + spell.name));
      const tags = [spell.level ? spell.level + " круг" : "Заговор", spell.school, ...spell.classes].filter(Boolean);
      details.append(element("small", tags.join(" · ")));
      const properties = [
        ["Накладывание", spell.casting_time], ["Дистанция", spell.range],
        ["Компоненты", spell.components], ["Длительность", spell.duration],
      ].filter(([, value]) => value);
      if (properties.length) {
        const metadata = document.createElement("dl");
        metadata.className = "spell-properties";
        for (const [label, value] of properties) {
          const pair = document.createElement("div");
          pair.append(element("dt", label), element("dd", value));
          metadata.append(pair);
        }
        details.append(metadata);
      }
      if (spell.description) {
        const description = element("p", "");
        description.className = "spell-description";
        noteInline(description, spell.description);
        details.append(description);
      }
      const credit = [spell.source, spell.license, spell.attribution].filter(Boolean).join(" · ");
      if (credit) {
        const source = document.createElement("details");
        source.className = "spell-source";
        source.append(element("summary", "ⓘ Источник и лицензия"), element("small", credit));
        details.append(source);
      }
      const toggle = element("button", "");
      toggle.type = "button";
      function showToggle() {
        const selected = prepared.has(spell.id);
        toggle.textContent = selected ? "Снять" : "Подготовить";
        toggle.setAttribute("aria-label", toggle.textContent + " — " + spell.name);
        toggle.setAttribute("aria-pressed", String(selected));
      }
      showToggle();
      toggle.onclick = () => {
        if (prepared.has(spell.id)) prepared.delete(spell.id);
        else prepared.add(spell.id);
        field.value = JSON.stringify([...prepared]);
        open.textContent = "Книга заклинаний" + (prepared.size ? " · " + prepared.size : "");
        control("prepared").textContent = "Подготовленные (" + prepared.size + ")";
        if (mode === "prepared") {
          render();
          (results.querySelector("button") || control("prepared")).focus();
        } else showToggle();
        status.textContent = "Выбор применится при сохранении листа.";
      };
      row.append(details, toggle);
      items.append(row);
    }
    if (!found.length && !loading) {
      const message = !spells.length ? "Каталог кампании пока пуст."
        : mode === "prepared" && !prepared.size ? "Подготовь заклинания во вкладке «Все доступные»."
        : "По этим фильтрам ничего не найдено.";
      items.append(element("p", message));
    }
    if (shown < found.length) {
      const more = element("button", "Показать ещё");
      more.type = "button";
      more.onclick = () => {
        const nextIndex = shown;
        shown += pageSize;
        render();
        results.querySelectorAll("summary")[nextIndex]?.focus();
      };
      items.append(more);
    }
    results.replaceChildren(items);
  }

  async function loadCatalog(file) {
    loading = true;
    fileInput.disabled = true;
    status.textContent = file ? "Импорт каталога…" : "Загрузка каталога…";
    try {
      const response = await fetch(form.dataset.spellsUrl, file ? {
        method: "POST", body: file, headers: {"Content-Type": "application/json"},
      } : {});
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || "Не удалось загрузить каталог.");
      spells = data.spells.sort((a, b) => a.level - b.level || a.name.localeCompare(b.name, "ru"));
      const selectedClass = classes.value;
      const names = [...new Set(spells.flatMap(spell => spell.classes))].sort((a, b) => a.localeCompare(b, "ru"));
      classes.replaceChildren(new Option("Все классы", ""), ...names.map(name => new Option(name, name)));
      if (names.includes(selectedClass)) classes.value = selectedClass;
      importLabel.hidden = !data.can_import;
      if (file) mode = "all";
      shown = pageSize;
      status.textContent = file ? "Каталог обновлён." : "";
    } catch (error) {
      status.textContent = error.message;
    } finally {
      loading = false;
      fileInput.disabled = false;
      render();
    }
  }

  for (let n = 1; n <= 9; n++) level.add(new Option(String(n), String(n)));
  function resetResults() {
    shown = pageSize;
    render();
    results.scrollTop = 0;
  }
  for (const name of ["all", "prepared"]) {
    control(name).onclick = () => {
      mode = name;
      resetResults();
    };
  }
  search.oninput = level.onchange = classes.onchange = resetResults;
  book.addEventListener("keydown", event => {
    event.stopPropagation();
    if (event.key === "Enter" && event.target.matches("input[type=search]")) event.preventDefault();
  });
  open.hidden = false;
  open.onclick = () => {
    book.showModal();
    search.focus();
    loadCatalog();
  };
  control("close").onclick = control("done").onclick = () => book.close();
  fileInput.onchange = async () => {
    const file = fileInput.files[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) status.textContent = "Размер файла превышает 2 МиБ.";
    else await loadCatalog(file);
    fileInput.value = "";
  };
  render();
}

const standaloneCharacterForm = document.querySelector(".character-sheet-form");
if (standaloneCharacterForm) initCharacterForm(standaloneCharacterForm);
