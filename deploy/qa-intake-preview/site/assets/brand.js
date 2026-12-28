(() => {
  if (new URLSearchParams(location.search).get("theme") === "dark") {
    document.documentElement.dataset.previewTheme = "dark";
  }
  const root = document.getElementById("cciq-case-preview");
  const get = (name) => document.getElementById("cciq-all-" + name);
  const openingHeadline = "Get a Personalized Case Assessment in Just a Few Minutes";
  const titles = {
    type: "What type of incident caused your injury?",
    subtype: () => get("subtype-label").textContent,
    severity: "How serious were the injuries?",
    care: () => get("care-label").textContent,
    bills: () => get("bills-label").textContent,
    fault: "Who was mostly at fault?",
    lawyer: "Do you currently have an attorney?",
  };
  const iconForType = {
    vehicle: "car", slip_fall: "footprints", workplace: "hardhat", medmal: "medical",
    dog_bite: "dog", product: "package", assault: "alert", toxic: "droplets",
    nursing_home_abuse: "bed", wrongful_death: "heart", other: "help",
  };
  const node = (tag, className) => {
    const element = document.createElement(tag);
    if (className) element.className = className;
    return element;
  };
  const icon = (name, className) => {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("class", className);
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    const use = document.createElementNS(ns, "use");
    use.setAttribute("href", "#preview-icon-" + name);
    svg.append(use);
    return svg;
  };
  const picker = (name, title) => {
    const select = get(name);
    const original = select.closest("label");
    const fieldset = node("fieldset", "choice-set");
    if (original.classList.contains("wide")) fieldset.classList.add("wide");
    if (name === "type") fieldset.classList.add("case-types");
    if (name === "subtype") fieldset.classList.add("subtypes");
    const legend = node("legend");
    const choices = node("div", "choice-grid");
    fieldset.append(legend);
    if (name === "type") {
      const help = node("p", "sub");
      help.textContent = "This helps us ask the questions that apply to your case. Changing the incident type loads a different fictional example.";
      fieldset.append(help);
    }
    fieldset.append(choices);
    original.after(fieldset);
    original.classList.add("choice-source");
    fieldset.addEventListener("change", (event) => {
      if (event.target.name !== "preview-" + name) return;
      select.selectedIndex = Number(event.target.value);
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    let signature = "";
    return () => {
      legend.textContent = typeof title === "function" ? title() : title;
      fieldset.hidden = select.disabled;
      if (fieldset.hidden) return;
      const options = Array.from(select.options);
      const next = JSON.stringify(options.map((option) => [option.value, option.textContent]));
      if (next !== signature) {
        signature = next;
        choices.replaceChildren(...options.map((option, index) => {
          const label = node("label", "choice");
          const input = node("input");
          input.type = "radio";
          input.name = "preview-" + name;
          input.value = String(index);
          const text = node("span", "choice-text");
          text.textContent = option.textContent;
          label.append(input);
          if (name === "type") label.append(icon(iconForType[option.value], "tile-icon"));
          label.append(text, icon("check", "tile-check"));
          return label;
        }));
      }
      choices.querySelectorAll("input").forEach((input, index) => {
        input.checked = select.selectedIndex === index;
      });
    };
  };

  root.querySelector(".shell > header").hidden = true;
  root.querySelector(".shell > nav").hidden = true;
  const panels = Array.from(root.querySelectorAll("[data-stage]"));
  const hero = document.getElementById("preview-hero");
  root.querySelector(".shell").prepend(hero);
  const updateChoices = Object.entries(titles).map(([name, title]) => picker(name, title));
  panels.forEach((panel) => {
    if (panel.dataset.stage !== "4") {
      panel.querySelector("h2").classList.add("sr");
      panel.querySelector(":scope > p.sub").hidden = true;
    }
  });
  let visibleStage = "";
  const sync = () => {
    updateChoices.forEach((update) => update());
    const active = panels.find((panel) => !panel.hidden);
    const step = active.dataset.stage;
    root.dataset.activeStep = step;
    hero.hidden = step === "4";
    const first = step === "1";
    document.getElementById("preview-headline").textContent = first ? openingHeadline : get("title-" + step).textContent;
    document.getElementById("preview-promise").hidden = !first;
    document.getElementById("preview-helper").hidden = !first;
    document.getElementById("preview-count").textContent = `Step ${Math.min(Number(step), 3)} of 3`;
    const label = document.getElementById("preview-step-name");
    label.textContent = step === "3" ? "Review & report" : "· What happened";
    label.hidden = !first && step !== "3";
    document.getElementById("preview-progress").value = [null, 8, 66, 100, 100][Number(step)];
    if (visibleStage && visibleStage !== step) window.scrollTo(0, 0);
    visibleStage = step;
  };
  const observer = new MutationObserver(sync);
  panels.forEach((panel) => observer.observe(panel, { attributes: true, attributeFilter: ["hidden"] }));
  root.addEventListener("change", sync);
  document.getElementById("preview-reset").addEventListener("click", () => {
    get("type").value = "vehicle";
    get("type").dispatchEvent(new Event("change", { bubbles: true }));
    root.querySelector(".step[data-open='1']").click();
  });
  sync();
})();
