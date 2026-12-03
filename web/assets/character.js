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

const standaloneCharacterForm = document.querySelector(".character-sheet-form");
if (standaloneCharacterForm) initCharacterForm(standaloneCharacterForm);
