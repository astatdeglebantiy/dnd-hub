let characterFormId = 0;
function initCharacterForm(form, savedSnapshot) {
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
  async function rollFromSheet(expression) {
    const character = form.dataset.sheet || null;
    if (typeof rollWorkspaceNote === "function") return rollWorkspaceNote(expression, character);
    const response = await fetch(form.dataset.spellsUrl.replace(/spells$/, "tokens"), {
      method: "POST", headers: {"Content-Type": "application/json"},
      body: JSON.stringify({kind: "roll", expression, character}),
    });
    const board = await response.json();
    if (!response.ok) throw new Error(board.detail || "Бросок не выполнен.");
    return board.rolls.at(-1).total;
  }
  for (const field of form.querySelectorAll("textarea")) attachNoteEditor(field, rollFromSheet);
  initEquipment(form, rollFromSheet);

  if (form.dataset.wizard !== "true") {
    const status = form.querySelector("[data-save-status]");
    const snapshot = () => new URLSearchParams(new FormData(form)).toString();
    let original = savedSnapshot ?? snapshot();
    form.changedFields = body => {
      const previous = new URLSearchParams(original);
      return [...new URLSearchParams(body)].filter(([key, value]) => previous.get(key) !== value)
        .map(([key]) => key);
    };
    form.markSaved = body => {
      original = body;
      update();
    };
    const update = () => {
      const dirty = snapshot() !== original;
      form.dataset.dirty = String(dirty);
      status.textContent = dirty ? "Есть изменения" : "";
      form.dispatchEvent(new Event("sheetchange", {bubbles:true}));
    };
    form.addEventListener("input", update);
    form.addEventListener("change", update);
    form.addEventListener("click", update);
    update();
    form.addEventListener("keydown", event => {
      if ((event.ctrlKey || event.metaKey) && event.code === "KeyS") {
        event.preventDefault();
        if (!event.repeat && !save.disabled) form.requestSubmit(save);
      }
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

function initEquipment(form, roll) {
  const field = form.elements.namedItem("equipment");
  const kit = JSON.parse(field.value);
  const shop = form.querySelector("[data-equipment-shop]");
  const attacks = form.querySelector("[data-equipment-attacks]");
  const derived = form.querySelector("[data-derived]");
  const number = (name, fallback = 0) => {
    const value = form.elements.namedItem(name).valueAsNumber;
    return Number.isFinite(value) ? value : fallback;
  };
  const mod = ability => ability ? Math.floor((number(ability, 10) - 10) / 2) : 0;
  const proficiency = () => 2 + Math.floor((number("level", 1) - 1) / 4);
  const signed = value => (value >= 0 ? "+" : "") + value;
  const appendBonus = value => value ? signed(value) : "";
  const save = () => { field.value = JSON.stringify(kit); };
  const inventory = noteElement("div");
  inventory.className = "kit-items";
  const status = noteElement("p");
  status.setAttribute("role", "status");
  const load = noteElement("output");
  const fmtWeight = value => (value / 10).toLocaleString("ru") + " фунт.";
  const weight = () => kit.items.reduce((total, item) => total + item.quantity * item.weight, 0);
  const totals = () => {
    const capacity = Math.max(0, number("str", 10)) * 15;
    load.textContent = "Вес " + fmtWeight(weight()) + " / " + capacity + " фунт." +
      (weight() > capacity * 10 ? " · выше грузоподъёмности" : "");
    const ability = casting.value;
    const stats = [
      ["Инициатива от Ловкости", signed(mod("dex"))],
      ["Пассивное Восприятие без владения", 10 + mod("wis")],
      ["Бонус мастерства", signed(proficiency())],
    ];
    if (ability) stats.push(["Сл спасброска от заклинаний", 8 + proficiency() + mod(ability)],
                            ["Атака заклинанием", signed(proficiency() + mod(ability))]);
    derivedValues.replaceChildren(...stats.map(([name, value]) => {
      const line = noteElement("div");
      line.append(noteElement("span", name), noteElement("strong", String(value)));
      return line;
    }));
  };

  function input(label, value, change, constraints) {
    const control = noteElement("input");
    control.value = String(value);
    if (constraints) {
      control.type = "number";
      [control.min, control.max, control.step] = constraints;
    } else control.maxLength = 100;
    control.required = true;
    control.setAttribute("aria-label", label);
    control.oninput = () => {
      if (!control.value.trim() || !control.checkValidity()) return;
      change(constraints ? control.valueAsNumber : control.value.trim());
      save();
      totals();
    };
    const wrap = noteElement("label", label);
    wrap.append(control);
    return wrap;
  }

  function action(text, callback) {
    const button = noteElement("button", text);
    button.type = "button";
    button.onclick = callback;
    return button;
  }

  const abilities = [["", "Без характеристики"], ["str", "Сила"], ["dex", "Ловкость"],
    ["con", "Телосложение"], ["int", "Интеллект"], ["wis", "Мудрость"], ["cha", "Харизма"]];
  const abilitySelect = (value, label) => {
    const select = noteElement("select");
    select.setAttribute("aria-label", label);
    select.replaceChildren(...abilities.map(([key, name]) => new Option(name, key)));
    select.value = value || "";
    return select;
  };
  const casting = abilitySelect(kit.casting, "Характеристика для заклинаний");
  const castLabel = noteElement("label", "Характеристика для заклинаний");
  castLabel.append(casting);
  const derivedValues = noteElement("div");
  derived.append(castLabel, derivedValues);
  casting.onchange = () => { kit.casting = casting.value; save(); totals(); };

  function renderInventory() {
    inventory.replaceChildren(...kit.items.map((item, index) => {
      const row = noteElement("details");
      const title = noteElement("summary");
      const refresh = () => { title.textContent = item.name + " × " + item.quantity + " · " + fmtWeight(item.weight * item.quantity); };
      refresh();
      row.append(title,
        input("Предмет", item.name, value => { item.name = value; refresh(); }),
        input("Количество", item.quantity, value => { item.quantity = value; refresh(); }, [1, 999, 1]),
        input("Вес единицы, фунты", item.weight / 10, value => { item.weight = Math.round(value * 10); refresh(); }, [0, 9999.9, .1]),
        action("Убрать", () => { kit.items.splice(index, 1); save(); renderInventory(); }));
      return row;
    }));
    totals();
  }

  const stock = [
    ["Факел", 1, 10], ["Верёвка, 50 фт", 100, 100], ["Рюкзак", 200, 50],
    ["Провизия на день", 50, 20], ["Мешок", 1, 5], ["Фляга с водой", 20, 50],
  ];
  const market = noteElement("details");
  market.append(noteElement("summary", "Магазин"));
  for (const [name, price, unitWeight] of stock) {
    market.append(action(name + " · " + price + " мм", () => {
      const item = kit.items.find(row => row.name === name && row.weight === unitWeight);
      if (kit.coins < price) { status.textContent = "В кошельке недостаточно монет."; return; }
      if (item ? item.quantity >= 999 : kit.items.length >= 100) { status.textContent = "Достигнут лимит снаряжения."; return; }
      if (item) item.quantity++;
      else kit.items.push({name, quantity: 1, weight: unitWeight});
      kit.coins -= price;
      wallet.querySelector("input").value = kit.coins;
      status.textContent = "Куплено: " + name;
      save();
      renderInventory();
    }));
  }
  const wallet = input("Кошелёк, медные монеты", kit.coins, value => { kit.coins = value; }, [0, 99999999, 1]);
  shop.append(wallet, load, market, action("Добавить свой предмет", () => {
    if (kit.items.length >= 100) return;
    kit.items.push({name: "Новый предмет", quantity: 1, weight: 0});
    save();
    renderInventory();
    inventory.lastElementChild.open = true;
  }), status, inventory);

  function renderAttacks() {
    attacks.replaceChildren(...kit.attacks.map((attack, index) => {
      const row = noteElement("details");
      const summary = noteElement("summary");
      const controls = noteElement("div");
      controls.className = "kit-attack";
      const ability = abilitySelect(attack.ability, "Характеристика атаки");
      const mastery = noteElement("input");
      mastery.type = "checkbox";
      mastery.checked = Boolean(attack.training);
      const masteryLabel = noteElement("label", "Добавлять мастерство");
      masteryLabel.append(mastery);
      const attackBonus = () => mod(attack.ability) + (attack.training ? proficiency() : 0) + attack.bonus;
      const damage = () => attack.damage + appendBonus(mod(attack.ability) + attack.damage_bonus);
      const refresh = () => { summary.textContent = attack.name + " · " + signed(attackBonus()) + " · " + damage() + " " + attack.kind; };
      row.refreshAttack = refresh;
      const result = noteElement("output");
      result.setAttribute("aria-live", "polite");
      function rollButton(name, expression) {
        return action(name, async event => {
          event.currentTarget.disabled = true;
          const button = event.currentTarget;
          try { result.textContent = name + ": " + await roll(expression()); }
          catch (error) { result.textContent = error.message; }
          finally { button.disabled = false; }
        });
      }
      ability.onchange = () => { attack.ability = ability.value; save(); refresh(); };
      mastery.onchange = () => { attack.training = Number(mastery.checked); save(); refresh(); };
      const damageField = input("Кубы урона, например 1d6", attack.damage, () => {});
      damageField.querySelector("input").oninput = event => {
        const value = event.target.value.trim().toLowerCase();
        const match = /^([1-9][0-9]?)d([1-9][0-9]{0,3})$/.exec(value);
        const valid = match && +match[1] <= 50 && +match[2] >= 2 && +match[2] <= 1000;
        event.target.setCustomValidity(valid ? "" : "Например, 2d6. От 1 до 50 кубиков с 2–1000 гранями.");
        if (!valid) return;
        attack.damage = value;
        refresh();
        save();
      };
      controls.append(input("Название", attack.name, value => { attack.name = value; }),
        ability, masteryLabel, input("Бонус атаки", attack.bonus, value => { attack.bonus = value; }, [-99, 99, 1]),
        damageField, input("Добавка к урону", attack.damage_bonus, value => { attack.damage_bonus = value; }, [-99, 99, 1]),
        input("Тип урона", attack.kind, value => { attack.kind = value; }),

        action("Удалить атаку", () => { kit.attacks.splice(index, 1); save(); renderAttacks(); }));
      row.append(summary, controls);
      refresh();
      const entry = noteElement("div");
      entry.className = "attack-entry";
      entry.refreshAttack = refresh;
      entry.append(row, rollButton("Атака", () => "1d20" + appendBonus(attackBonus())),
        rollButton("Урон", damage), result);
      return entry;
    }), action("Добавить атаку", () => {
      if (kit.attacks.length >= 50) return;
      kit.attacks.push({name: "Новая атака", ability: "str", training: 0, bonus: 0,
        damage: "1d6", damage_bonus: 0, kind: "дробящий"});
      save();
      renderAttacks();
      attacks.children[kit.attacks.length - 1].querySelector("details").open = true;
    }));
  }

  form.addEventListener("input", () => {
    totals();
    for (const row of attacks.children) row.refreshAttack?.();
  });
  renderInventory();
  renderAttacks();
}
