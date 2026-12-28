(() => {
  const root = document.getElementById("cciq-case-preview");
  const get = (name) => document.getElementById("cciq-all-" + name);
  const [incident, impact, review, results] = root.querySelectorAll("[data-stage]");
  const fields = new Map();
  const yesNo = ["Yes", "No", "Not sure"];
  const make = (tag, className = "", text = "") => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  };
  const wrap = (label, input) => {
    const row = make("label", "question");
    row.append(make("span", "", label), input);
    return row;
  };
  const field = (name, title, type = "text", values = [], attributes = {}) => {
    const input = make(type === "select" || type === "textarea" ? type : "input");
    if (input.tagName === "INPUT") input.type = type;
    if (type === "select") {
      input.add(new Option("Choose an answer", ""));
      values.forEach((value) => input.add(new Option(value)));
    }
    input.id = `preview-field-${name}`;
    Object.entries(attributes).forEach(([key, value]) => { input[key] = value; });
    const row = wrap(title, input);
    fields.set(name, { input, row, title });
    return row;
  };
  const input = (name) => fields.get(name).input;
  const value = (name) => input(name).disabled ? "" : input(name).value.trim();
  const displayed = (name) => {
    const control = get(name);
    if (control.disabled) return "";
    return control.tagName === "SELECT" ? (control.selectedOptions[0]?.textContent.trim() || "") : control.value.trim();
  };
  const clear = (control) => {
    if (control.type === "checkbox") control.checked = false;
    else control.value = "";
  };
  const showField = (name, visible) => {
    const { row, input: control } = fields.get(name);
    row.hidden = !visible;
    control.disabled = !visible;
    if (!visible) clear(control);
  };
  const group = (...children) => {
    const node = make("div", "split");
    node.append(...children);
    return node;
  };
  const details = (title, hint, ...children) => {
    const node = make("details", "preview-fold");
    const body = make("div", "preview-fold-body");
    body.append(...children);
    node.append(make("summary", "", title), make("p", "sub preview-fold-hint", hint), body);
    return node;
  };
  const previewIcon = (name, className) => {
    const ns = "http://www.w3.org/2000/svg";
    const icon = document.createElementNS(ns, "svg");
    icon.classList.add(className);
    for (const [attribute, value] of Object.entries({
      viewBox: "0 0 24 24", "aria-hidden": "true", fill: "none", stroke: "currentColor",
      "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round",
    })) icon.setAttribute(attribute, value);
    const symbol = document.createElementNS(ns, "use");
    symbol.setAttribute("href", `#preview-icon-${name}`);
    icon.append(symbol);
    return icon;
  };
  const decorateFold = (fold, name, title, hint, optional = false) => {
    fold.classList.add("preview-card-fold");
    fold.querySelector(".preview-fold-hint").remove();
    const label = make("span", "preview-fold-label");
    const description = make("span", "sub preview-fold-description", hint);
    label.append(make("span", "preview-fold-title", title), description);
    if (optional) label.append(make("span", "sub preview-fold-optional", "Optional"));
    fold.querySelector("summary").replaceChildren(previewIcon(name, "preview-fold-icon"), label);
    return description;
  };
  const insertBeforeActions = (stage, ...nodes) => stage.querySelector(":scope > .actions").before(...nodes);
  const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });
  const money = (name) => value(name) ? usd.format(Number(value(name))) : "";
  const dateOptions = { timeZone: "UTC", dateStyle: "medium" };
  const monthOptions = { timeZone: "UTC", month: "long", year: "numeric" };
  const dateText = (date, options) => new Intl.DateTimeFormat("en-US", options).format(date);
  const now = new Date();
  const today = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  ].join("-");

  const core = get("date").closest(".split");
  core.classList.add("preview-incident-subtypes");
  const incidentSection = (title, fields) => {
    const section = make("section", "group rule preview-incident-section");
    const heading = make("h3", "", title);
    heading.id = `preview-incident-${title.startsWith("When") ? "when" : "where"}`;
    section.setAttribute("aria-labelledby", heading.id);
    section.append(heading, fields);
    return section;
  };
  const dateRow = get("date").closest("label");
  const personRow = get("person").closest("label");
  personRow.classList.add("wide");
  const dateMode = field("date-precision", "How precisely do you remember the date?", "select", ["Exact date", "Approximate month and year"]);
  input("date-precision").remove(0);
  input("date-precision").value = "Exact date";
  get("date").max = today;
  const monthRow = field("month", "Approximate month and year", "month", [], { max: today.slice(0, 7) });
  const monthError = make("small", "error", "Enter an approximate month and year to continue.");
  monthError.id = "preview-month-error";
  monthError.hidden = true;
  monthError.setAttribute("role", "alert");
  input("month").setAttribute("aria-describedby", monthError.id);
  monthRow.append(monthError);
  const dateFields = group(dateMode, dateRow, monthRow, personRow);
  const locationFields = group(
    get("state").closest("label"), get("county").closest("label"),
    field("city", "City (optional)", "text", [], { maxLength: 80, placeholder: "Enter city" }),
    field("zip", "ZIP code (optional)", "text", [], { inputMode: "numeric", maxLength: 5, pattern: "[0-9]{5}", placeholder: "Enter ZIP code" }),
  );
  const deadline = make("p", "sub preview-deadline");
  const deadlineText = make("span");
  deadline.append(previewIcon("info", "preview-inline-icon"), deadlineText);
  deadline.setAttribute("aria-live", "polite");
  const dateSection = incidentSection("When did it happen?", dateFields);
  const locationSection = incidentSection("Where did it happen?", locationFields);
  locationSection.append(deadline);
  core.after(dateSection, locationSection);
  const faultBlock = get("fault").closest(".group.rule");
  faultBlock.querySelector("h3").hidden = true;
  faultBlock.classList.add("preview-incident-fault");
  const branchQuestions = make("div", "split");
  const extraBranchQuestions = make("div", "split");
  const branchSlots = [];
  for (let i = 0; i < 7; i += 1) {
    extraBranchQuestions.append(field(`branch-${i}`, "", "select"));
    branchSlots.push(`branch-${i}`);
  }
  branchQuestions.append(get("detail-row"), get("detail2-row"));
  const branch = details(
    "Add incident details and evidence",
    "Answer what you know. An answer about evidence does not mean a document is on file.",
    field("story", "Briefly describe what happened", "textarea", [], { maxLength: 1200, placeholder: "Describe what happened and what you noticed afterward." }),
    branchQuestions,
    extraBranchQuestions,
  );
  decorateFold(branch, "file", "Add incident details and evidence", "Describe what happened and provide additional context. Optional.");
  branch.querySelector(".preview-fold-body").prepend(make("p", "sub", "Answers about evidence don’t mean a document is on file."));
  faultBlock.after(branch);
  const branchFields = {
    vehicle: [
      ["Who was driving the other vehicle?", ["Private driver", "Uber / Lyft driver", "Delivery driver", "Trucking company", "Company vehicle", "Government vehicle", "Not sure"]],
      ["Did anyone receive a ticket?"], ["Were there witnesses?"], ["Do you have photos?"], ["Do you have video?"],
      ["Did the other driver run a red light?"], ["Was the other driver suspected of driving under the influence?"],
    ],
    slip_fall: [
      ["Did employees know about the hazard?"], ["Were warning signs present?"], ["Had the hazard been there for a while?"], ["Were photos taken?"],
    ],
    workplace: [
      ["Was a workers’ compensation claim filed?"], ["Was a third party involved?", ["Contractor", "Vendor", "Equipment manufacturer", "No", "Not sure"]],
    ],
    medmal: [
      ["Did the issue require additional treatment?"], ["Do you have medical records?"], ["Do you know the doctor or hospital name?"],
    ],
    dog_bite: [
      ["Where did it happen?", ["Public place", "Private home", "Apartment complex", "Other", "Not sure"]], ["Are photos available?"],
    ],
    product: [
      ["Was the product recalled?"], ["Do you have the packaging?"], ["Do you have the receipt?"], ["Are photos available?"],
    ],
    assault: [
      ["Was security present?"], ["Was lighting poor?"], ["Were police called?"], ["Was someone arrested?"],
    ],
    toxic: [
      ["Where did the exposure occur?", ["Home", "Apartment", "School", "Workplace", "Other", "Not sure"]],
      ["Did a doctor link the illness to the exposure?"],
    ],
    nursing_home_abuse: [["Were there earlier warning signs or complaints?"]],
    wrongful_death: [],
    other: [],
  };
  const resetBranch = () => {
    const definitions = branchFields[get("type").value];
    branchSlots.forEach((name, i) => {
      const def = definitions[i];
      showField(name, Boolean(def));
      if (!def) return;
      const [title, options = yesNo] = def;
      const item = fields.get(name);
      item.title = title;
      item.row.firstElementChild.textContent = title;
      item.input.replaceChildren(new Option("Choose an answer", ""), ...options.map((option) => new Option(option)));
    });
    branchQuestions.hidden = get("detail").disabled && get("detail2").disabled;
    extraBranchQuestions.hidden = !definitions.length;
  };
  incident.querySelector(":scope > .note").hidden = true;
  const trustNote = make("span", "preview-incident-trust sub");
  trustNote.append(previewIcon("shield", "preview-inline-icon"), make("span", "", "Private and confidential"));
  incident.querySelector(":scope > .actions").prepend(trustNote);
  const save = details(
    "Save your progress (optional)",
    "Add an email or phone if you want to use it with your report later. This preview does not save or send anything.",
    group(
      field("save-email", "Email", "email", [], { placeholder: "jordan@example.com", autocomplete: "off" }),
      field("save-phone", "Phone", "tel", [], { placeholder: "916-555-0142", autocomplete: "off" }),
    ),
  );
  save.classList.add("preview-incident-save");
  insertBeforeActions(incident, save);

  const impactCore = get("care").closest(".split");
  impactCore.classList.add("preview-impact-core");
  get("severity-row").classList.add("wide");
  const impactSectionTitle = make("h3", "preview-impact-title");
  impactCore.before(impactSectionTitle, make("p", "sub preview-impact-help", "Share what you know. Additional details can help us better assess the case."));
  const firstCare = field("first-care", "How soon after the incident was the first medical visit?", "select", ["Same day", "Next day", "Within 2–3 days", "Within a week", "More than a week later", "Not sure"]);
  const exactBill = field("bills-exact", "Exact medical bill total (optional)", "number", [], { min: "0", step: "0.01", placeholder: "60000" });
  firstCare.classList.add("wide");
  exactBill.classList.add("wide");
  get("bills").closest("label").after(firstCare, exactBill);

  const impactFold = (name, title, hint, ...content) => {
    const fold = details(title, "", ...content);
    fold.classList.add("preview-impact-fold");
    return { fold, description: decorateFold(fold, name, title, hint, true) };
  };
  const work = get("work");
  ["Missed several weeks", "Unable to return to work", "Self-employed income affected"].forEach((option) => work.add(new Option(option)));
  const employment = group(
    get("work-row"),
    get("wage-row"),
    field("out-of-pocket", "Approximate out-of-pocket expenses", "select", ["None", "Under $500", "$500 – $2,000", "$2,000 – $5,000", "Over $5,000", "Not sure"]),
  );
  const future = field("future-kind", "What future treatment has been recommended?", "select", ["None expected", "Not sure", "Physical therapy", "MRI or other imaging", "Injections", "Surgery", "Specialist consultation", "Additional testing", "Long-term treatment plan"]);
  const clinical = impactFold(
    "medical",
    "Add medical treatment details",
    "Injuries, diagnoses, imaging, procedures and recovery.",
    group(
      field("ems", "Did an ambulance or emergency crew respond?", "select", yesNo),
      field("body-location", "Main area injured", "select", ["Head", "Neck", "Back", "Shoulder", "Knee", "Hand or wrist", "Hip", "Other", "Not sure"]),
      field("diagnosis", "What diagnosis were you given?", "select", ["Fracture", "Concussion", "Traumatic brain injury", "Disc herniation", "Tear", "Whiplash", "Other", "No diagnosis yet", "Not sure"]),
      field("prior", "Prior injury or treatment in the same area?", "select", yesNo),
      field("imaging", "Imaging received", "select", ["X-ray", "CT", "MRI", "Multiple types", "None", "Not sure"]),
      field("followup", "Main follow-up treatment", "select", ["Physical therapy", "Chiropractic care", "Injections", "Surgery", "Specialist consultation", "Other", "None", "Not sure"]),
      field("surgery", "Surgery status", "select", ["Recommended", "Scheduled", "Completed", "Not discussed", "Not sure"]),
      field("recovery", "How is recovery going?", "select", ["Improving", "About the same", "Getting worse", "Fully recovered", "Not sure"]),
      field("symptoms", "What symptoms are still present?", "textarea", [], { maxLength: 400 }),
      field("daily-impact", "What daily activities have been affected?", "textarea", [], { maxLength: 400 }),
      future,
      get("future-row"),
    ),
  );
  const vehicleCosts = get("vehicle");
  const financial = impactFold(
    "wallet",
    "Add expenses and insurance details",
    "Out-of-pocket costs, missed work, health coverage and the other party’s insurance.",
    employment,
    vehicleCosts,
    group(
      field("health-coverage", "Did health coverage help pay for care?", "select", yesNo),
      field("payer", "What type of coverage?", "select", ["Private health insurance", "Medicare", "Medicaid", "Workers’ compensation", "Auto insurance", "Other", "Not sure"]),
      field("medicare", "Which Medicare coverage?", "select", ["Original Medicare", "Medicare Advantage", "Not sure"]),
      field("insured", "Was the other party insured?", "select", yesNo),
      field("policy", "Known other-party policy limit", "select", ["State minimum", "$50,000", "$100,000", "Commercial policy", "Umbrella policy", "Not sure"]),
      field("um-uim", "Uninsured or underinsured motorist coverage?", "select", yesNo),
      field("pip", "Personal injury protection (PIP)?", "select", yesNo),
      field("medpay", "Auto medical payments coverage (MedPay)?", "select", yesNo),
    ),
  );
  const impactExtras = make("div", "preview-impact-extras");
  impactExtras.append(clinical.fold, financial.fold);
  impactCore.after(impactExtras);

  const cards = review.querySelector(".review");
  const reviewTitle = make("h3", "preview-review-title", "Review your case");
  cards.before(reviewTitle);
  cards.setAttribute("aria-label", "Case summary");
  const incidentTitle = get("incident-main");
  incidentTitle.classList.add("preview-review-lead");
  const incidentDetail = get("incident-detail");
  const incidentFacts = make("ul", "preview-card-facts");
  incidentDetail.hidden = true;
  incidentDetail.after(incidentFacts);
  const impactText = get("impact-text");
  const billLabel = make("p", "preview-bill-label", "Reported medical bills");
  const billAmount = make("p", "preview-review-lead");
  const billNote = make("p", "preview-bill-note", "Self-reported expenses");
  impactText.after(billLabel, billAmount, billNote);

  const settlement = get("settlement");
  settlement.replaceChildren(new Option("Select an answer", ""), new Option("No"), new Option("Yes, accepted"), new Option("Yes, received"), new Option("Not sure"));
  const settlementNote = make("p", "note sub", "If a settlement was accepted or paid, a reviewer needs to know before you request attorney review.");
  settlementNote.setAttribute("role", "status");
  settlement.closest(".split").after(settlementNote);
  const lawyerNote = make("p", "sub", "If you already have a lawyer, your case won’t be sent to another attorney through this flow.");
  settlementNote.after(lawyerNote);
  const contactHeading = get("email").closest(".group.rule");
  contactHeading.querySelector("h3").textContent = "Your contact details (optional)";
  contactHeading.querySelector("p").textContent = "Skip this to see your report. Attorney review requires both email and phone, plus permission to share your case.";
  const consent = get("terms").closest(".group.rule");
  const finalDetails = make("div", "group rule preview-final-details");
  for (const [section, name] of [[contactHeading, "contact"], [consent, "consent"]]) {
    const heading = section.querySelector("h3");
    heading.id = `preview-review-${name}`;
    section.classList.remove("rule");
    section.classList.add(`preview-review-${name}`);
    section.setAttribute("role", "group");
    section.setAttribute("aria-labelledby", heading.id);
  }
  contactHeading.before(finalDetails);
  finalDetails.append(contactHeading, consent);
  const contactFields = ["email", "phone"];
  for (const name of contactFields) {
    const control = get(name);
    control.labels[0].firstChild.textContent = name === "email" ? "Email address " : "Phone number ";
    control.required = false;
    control.defaultValue = "";
    control.value = "";
    control.placeholder = name === "email" ? "jordan@example.com" : "(916) 555-0142";
    control.autocomplete = "off";
    control.addEventListener("input", () => { input(`save-${name}`).value = control.value; });
    input(`save-${name}`).addEventListener("input", () => { control.value = input(`save-${name}`).value; });
  }
  const closePhoneTips = [];
  const addPhoneDisclosure = (phone) => {
    const row = phone.closest("label");
    const stack = make("div", "preview-phone-field");
    const line = make("div", "preview-phone-line");
    const label = make("label", "", "Phone number");
    label.htmlFor = phone.id;
    const info = make("div", "preview-phone-info");
    const trigger = make("button", "preview-phone-tip-button");
    trigger.type = "button";
    trigger.setAttribute("aria-label", "Privacy details");
    trigger.append(previewIcon("info", "preview-phone-tip-icon"));
    const tip = make("div", "preview-phone-tip");
    tip.id = `${phone.id}-privacy-tip`;
    tip.setAttribute("role", "tooltip");
    tip.append(make("strong", "", "Private & confidential"), make("div", "", "Never shared without permission"));
    trigger.setAttribute("aria-controls", tip.id);
    trigger.setAttribute("aria-describedby", tip.id);
    let pinned = false;
    const showTip = (visible) => {
      trigger.setAttribute("aria-expanded", String(visible));
      tip.hidden = !visible;
    };
    const closeTip = () => {
      pinned = false;
      showTip(false);
    };
    closePhoneTips.push(closeTip);
    closeTip();
    trigger.addEventListener("click", () => {
      pinned = !pinned;
      showTip(pinned);
    });
    trigger.addEventListener("pointerenter", (event) => {
      if (event.pointerType === "mouse") showTip(true);
    });
    info.addEventListener("pointerleave", (event) => {
      if (event.pointerType === "mouse" && !pinned) showTip(false);
    });
    trigger.addEventListener("blur", closeTip);
    document.addEventListener("pointerdown", (event) => {
      if (!info.contains(event.target)) closeTip();
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !tip.hidden) closeTip();
    });
    info.append(trigger, tip);
    const disclosure = make("div", "sub preview-phone-disclosure");
    disclosure.id = `${phone.id}-disclosure`;
    const link = (title, path) => {
      const anchor = make("a", "", title);
      anchor.href = `https://www.clearcaseiq.com/${path}`;
      anchor.target = "_blank";
      anchor.rel = "noopener noreferrer";
      return anchor;
    };
    const instructions = make("p", "", "Reply STOP to opt out, HELP for help. Consent isn't required to use our service. See our ");
    instructions.append(link("Terms of Service", "terms-of-service"), " & ", link("Privacy Policy", "privacy-policy"), ".");
    disclosure.append(
      make("p", "", "By adding your phone, you agree to case-related SMS from ClearCaseIQ. Msg & data rates may apply; frequency varies."),
      instructions,
    );
    const question = make("div", "question");
    row.firstChild.remove();
    line.append(label, info);
    question.append(line, ...row.childNodes);
    stack.append(question, disclosure);
    row.replaceWith(stack);
    const describedBy = phone.getAttribute("aria-describedby");
    phone.setAttribute("aria-describedby", [describedBy, disclosure.id].filter(Boolean).join(" "));
  };
  [input("save-phone"), get("phone")].forEach(addPhoneDisclosure);
  const addConsentLink = (name, title, path, introduction) => {
    const row = get(name).closest("label");
    const text = make("span", "", introduction);
    const link = make("a", "", title);
    link.href = `https://www.clearcaseiq.com/${path}`;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    text.append(link, ".");
    row.replaceChildren(get(name), text);
  };
  addConsentLink("terms", "Terms of Service", "terms-of-service", "I agree to the ");
  addConsentLink("privacy", "Privacy Policy", "privacy-policy", "I accept the ");
  const extraReview = ["incident", "impact"].map((section) => {
    const list = make("dl", "preview-review-facts");
    const fold = details("See additional answers", "Only answers that still apply are included.", list);
    get(section === "incident" ? "incident-main" : "impact-text").parentElement.append(fold);
    return { list, fold };
  });
  const reviewFacts = (target, pairs) => {
    const answered = pairs.filter(([, answer]) => answer);
    target.fold.hidden = !answered.length;
    target.list.replaceChildren(...answered.map(([label, answer]) => {
      const row = make("div");
      row.append(make("dt", "", label), make("dd", "", answer));
      return row;
    }));
  };
  const entries = (names) => names.map((name) => [fields.get(name).title, value(name)]);
  const reviewText = () => {
    const approximate = input("date-precision").value === "Approximate month and year";
    const date = get("date").valueAsDate;
    const type = displayed("type");
    const subtype = displayed("subtype") || displayed("description");
    const county = displayed("county");
    const location = [value("city"), county && `${county} County`, displayed("state")].filter(Boolean).join(", ");
    const incidentDate = date ? (approximate ? `${dateText(date, monthOptions)} (approximate)` : dateText(date, dateOptions)) : "";
    incidentTitle.textContent = [type, subtype].filter(Boolean).join(" · ");
    const facts = [
      incidentDate,
      location,
      displayed("fault") ? "Reported fault: " + displayed("fault") : "",
      displayed("person") ? "Injured: " + displayed("person") : "Injured party not specified",
    ];
    incidentFacts.replaceChildren(...facts.filter(Boolean).map((text) => make("li", "", text)));
    const care = displayed("care");
    impactText.textContent = !care || get("care").selectedIndex === 3 ? (care || "Care not reported") : `Care received: ${care}`;
    const bills = money("bills-exact") || displayed("bills");
    billAmount.textContent = bills || "Not reported";
    billNote.hidden = !bills || bills === "Not sure";
    const branchAnswers = ["detail", "detail2"].map((name) => [get(`${name}-label`).textContent, displayed(name)]);
    reviewFacts(extraReview[0], [...branchAnswers, ...entries(["zip", "story", ...branchSlots])]);
    reviewFacts(extraReview[1], [
      ["Injury severity", displayed("severity")],
      ["Time missed from work", displayed("work")],
      ["Reported lost wages", displayed("wage")],
      ["Vehicle damage", displayed("damage")],
      ["Repair or replacement cost", displayed("repair")],
      ["Rental or transportation costs", displayed("rental")],
      ...entries(["first-care", "ems", "body-location", "diagnosis", "prior", "imaging", "followup", "surgery", "recovery", "symptoms", "daily-impact", "future-kind"]),
      ["Expected future costs", displayed("future")],
      ...entries(["out-of-pocket", "health-coverage", "payer", "medicare", "insured", "policy", "um-uim", "pip", "medpay"]),
    ]);
  };

  const resultsIntro = results.querySelector(":scope > p");
  resultsIntro.textContent = "Your intake is complete. In the app, this is where you review your assessment, add evidence, and decide whether to request attorney review.";
  const evidence = field("evidence-example", "Supporting documents", "select", ["Fictional medical bill", "Fictional wage statement", "Fictional police or incident report"]);
  const evidenceState = make("p", "sub");
  const share = make("input");
  share.type = "checkbox";
  const medical = make("input");
  medical.type = "checkbox";
  const choiceConsent = (label, checkbox) => {
    const row = make("label", "check");
    row.append(checkbox, make("span", "", label));
    return row;
  };
  const consentExamples = details(
    "See how evidence and attorney sharing work",
    "These controls illustrate separate steps. They don’t upload files, authorize disclosure, or contact a firm.",
    evidence,
    evidenceState,
    choiceConsent("Request attorney review and authorize case sharing", share),
    choiceConsent("Authorize sharing of medical records separately", medical),
  );
  evidenceState.setAttribute("role", "status");
  insertBeforeActions(results, consentExamples);

  const applyDateMode = (changed = false) => {
    const approximate = input("date-precision").value === "Approximate month and year";
    if (changed) {
      if (approximate) input("month").value = get("date").value.slice(0, 7);
      else get("date").value = "";
    }
    dateRow.hidden = approximate;
    fields.get("month").row.hidden = !approximate;
    if (approximate) {
      get("date").value = input("month").validity.valid && input("month").value ? `${input("month").value}-01` : "";
    }
    monthError.hidden = true;
    input("month").removeAttribute("aria-invalid");
    deadlineText.textContent = approximate
      ? "An approximate date can affect your filing deadline estimate. Confirm the exact date if you know it."
      : "The date and location help us identify applicable filing deadlines.";
  };
  const syncApplicability = () => {
    branchQuestions.hidden = get("detail").disabled && get("detail2").disabled;
    const person = get("person").value;
    const deceased = get("type").value === "wrongful_death" || person === "deceased";
    impactSectionTitle.textContent = deceased ? "Medical care before passing away" : "Injuries, care and costs";
    if (deceased) get("care-label").textContent = "What medical care did they receive?";
    firstCare.firstElementChild.textContent = deceased || person === "child" || person === "dependent"
      ? "How soon after the incident did they receive medical care?"
      : "How soon after the incident did you receive medical care?";
    fields.get("first-care").title = firstCare.firstElementChild.textContent;
    clinical.description.textContent = deceased
      ? "Injuries, diagnoses, imaging and procedures before passing away."
      : "Injuries, diagnoses, imaging, procedures and recovery.";
    financial.description.textContent = deceased || person === "child"
      ? "Out-of-pocket costs, health coverage and the other party’s insurance."
      : "Out-of-pocket costs, missed work, health coverage and the other party’s insurance.";
    const careReceived = get("care").selectedIndex !== 3;
    const vehicle = get("type").value === "vehicle";
    const hasWorkLoss = !work.disabled && Boolean(work.value) && !["No missed work", "Retired / Not working"].includes(work.value);
    const hasDamage = vehicle && get("damage").selectedIndex !== 0;
    get("wage-row").hidden = !hasWorkLoss;
    get("wage").disabled = !hasWorkLoss;
    if (!hasWorkLoss) get("wage").selectedIndex = -1;
    else if (get("wage").selectedIndex === -1) get("wage").value = "Not sure";
    for (const name of ["repair", "rental"]) {
      if (!hasDamage) get(name).value = "";
      else if (get(name).selectedIndex === -1) get(name).value = "Not sure";
    }
    showField("first-care", careReceived);
    showField("bills-exact", get("bills").value === "Over $50,000");
    for (const name of ["ems", "recovery", "symptoms", "daily-impact", "future-kind"]) showField(name, !deceased);
    for (const name of ["imaging", "followup", "surgery"]) showField(name, careReceived);
    const futureKind = value("future-kind");
    const futureApplies = Boolean(futureKind) && !["None expected", "Not sure"].includes(futureKind);
    get("future-row").hidden = !futureApplies;
    get("future").disabled = !futureApplies;
    if (!futureApplies) get("future").selectedIndex = -1;
    else if (get("future").selectedIndex === -1) get("future").value = "Not sure";
    showField("story", get("type").value !== "other");
    showField("payer", value("health-coverage") === "Yes");
    showField("medicare", value("payer") === "Medicare");
    showField("policy", value("insured") === "Yes");
    for (const name of ["um-uim", "pip", "medpay"]) showField(name, vehicle);
    settlementNote.hidden = !["Yes, accepted", "Yes, received"].includes(settlement.value);
    lawyerNote.hidden = get("lawyer").value !== "Yes";
    evidenceState.textContent = value("evidence-example")
      ? `${value("evidence-example")} · Sample on file, not reviewed.`
      : "No documents on file. Reported bills and wages are not proof of an upload.";
  };
  const reset = () => {
    for (const { input: control } of fields.values()) clear(control);
    input("date-precision").value = "Exact date";
    settlement.value = "";
    share.checked = medical.checked = false;
    closePhoneTips.forEach((close) => close());
    root.querySelectorAll(".preview-fold").forEach((fold) => { fold.open = false; });
    resetBranch();
    applyDateMode();
    syncApplicability();
  };
  get("type").addEventListener("change", reset);
  input("date-precision").addEventListener("change", () => applyDateMode(true));
  input("month").addEventListener("input", () => applyDateMode());
  root.addEventListener("change", syncApplicability);
  const incidentContinue = incident.querySelector(".actions .primary");
  const impactContinue = impact.querySelector(".actions .primary");
  const originalContinue = [incidentContinue.innerHTML, impactContinue.innerHTML];
  let editedPanel = "";
  const endReviewEdit = () => {
    if (!editedPanel) return;
    editedPanel = "";
    incidentContinue.dataset.open = "2";
    impactContinue.dataset.open = "3";
    incidentContinue.innerHTML = originalContinue[0];
    impactContinue.innerHTML = originalContinue[1];
  };
  document.getElementById("preview-reset").addEventListener("click", endReviewEdit);
  review.addEventListener("click", (event) => {
    const edit = event.target.closest("button.edit");
    if (!edit) return;
    editedPanel = edit.dataset.open;
    const button = editedPanel === "1" ? incidentContinue : impactContinue;
    button.dataset.open = "3";
    button.textContent = "Save and review";
  }, true);
  incident.addEventListener("click", (event) => {
    if (!event.target.closest(".actions .primary")) return;
    applyDateMode();
    const month = input("month");
    if (input("date-precision").value === "Approximate month and year" && !get("date").value) {
      event.stopPropagation();
      monthError.hidden = false;
      month.setAttribute("aria-invalid", "true");
      month.focus();
      return;
    }
    for (const name of ["zip", "save-email"]) {
      const control = input(name);
      if (!control.validity.valid) {
        event.stopPropagation();
        control.reportValidity();
        return;
      }
    }
  }, true);
  impact.addEventListener("click", (event) => {
    if (!event.target.closest('button[data-open="3"]')) return;
    const exact = input("bills-exact");
    if (!exact.disabled && !exact.validity.valid) {
      event.stopPropagation();
      exact.reportValidity();
    }
  }, true);

  const originalGenerate = get("generate");
  const generate = originalGenerate.cloneNode(true);
  generate.textContent = "Generate my report ";
  const forward = make("span", "", "→");
  forward.setAttribute("aria-hidden", "true");
  generate.append(forward);
  originalGenerate.replaceWith(generate);
  generate.addEventListener("click", () => {
    const exact = input("bills-exact");
    if (!exact.disabled && !exact.validity.valid) {
      review.querySelector('button[data-open="2"]').click();
      exact.reportValidity();
      return;
    }
    const blanks = contactFields.map(get).filter((control) => !control.value.trim());
    // The original inline mock required both fields. Keep its validation for typed contact only.
    blanks.forEach((control) => { control.disabled = true; });
    try { originalGenerate.click(); } finally { blanks.forEach((control) => { control.disabled = false; }); }
  });
  const changedStep = new MutationObserver(() => {
    if ((editedPanel === "1" && incident.hidden) || (editedPanel === "2" && impact.hidden)) {
      endReviewEdit();
    }
    if (!review.hidden) reviewText();
    if (!results.hidden) syncApplicability();
  });
  [incident, impact, review, results].forEach((panel) => changedStep.observe(panel, { attributes: true, attributeFilter: ["hidden"] }));
  reset();
})();
