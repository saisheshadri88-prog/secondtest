"use strict";

const $ = (selector) => document.querySelector(selector);
const state = { candidates: [], stages: [], filter: "all", stage: "", pipelineStage: "", layout: "stages", editing: null, dragging: null };
const pages = {
  overview: ["Recruiting overview", "Your US IT candidate pipeline and upcoming actions."],
  pipeline: ["Recruitment pipeline", "Track candidates from sourcing through placement."],
  candidates: ["Candidate database", "Search and manage candidate records and resumes."],
  followups: ["Follow-ups", "Review upcoming outreach and overdue actions."],
  reports: ["Recruitment reports", "See the current distribution of candidates by stage."],
  daily: ["Daily Report", "Record recruiting activity for each day."],
};
const reportGroups = [
  ["Contacts", [["imported", "Imported into CRM"], ["assigned", "Contacts assigned"],
    ["considered", "Verified · Considered"], ["eliminated", "Verified · Eliminated"]]],
  ["Outreach", [["outreach_mail", "Mail"], ["outreach_linkedin", "LinkedIn"],
    ["outreach_whatsapp", "WhatsApp"], ["handoffs", "Sales handoffs"],
    ["new_mail", "New mails sent"], ["linkedin_connections", "LinkedIn connections"]]],
  ["Calendly schedules", [["calendly_attended", "Attended"], ["calendly_rescheduled", "N/A or rescheduled"]]],
];
const active = (candidate) => !["Placed", "Archived"].includes(candidate.stage);
const today = () => new Date().toLocaleDateString("sv-SE");
const due = (candidate) => active(candidate) && candidate.follow_date && candidate.follow_date <= today();
const upcoming = (candidate) => active(candidate) && candidate.follow_date > today();
const undated = (candidate) => active(candidate) && !candidate.follow_date;
const filters = {
  all: ["All candidates", () => true],
  due: ["Due & overdue", due],
  upcoming: ["Upcoming", upcoming],
  undated: ["Needs a date", undated],
};

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(text, click, className) {
  const node = el("button", text, className);
  node.type = "button";
  node.addEventListener("click", click);
  return node;
}

function link(text, href) {
  const node = el("a", text);
  node.href = href;
  return node;
}

function message(node, text = "", success = false) {
  node.textContent = text;
  node.hidden = !text;
  node.classList.toggle("success", success);
}

async function api(path, { method = "GET", data, file } = {}) {
  const headers = { "X-Harbor-Request": "1" };
  if (data) headers["Content-Type"] = "application/json";
  if (file) {
    headers["Content-Type"] = "application/octet-stream";
    headers["X-Resume-Name"] = encodeURIComponent(file.name);
  }
  const response = await fetch(path, { method, headers, body: file || (data && JSON.stringify(data)) });
  const result = await response.json();
  if (!response.ok) {
    if (response.status === 401 && path !== "/api/login") showLogin();
    throw new Error(result.error || "The request failed.");
  }
  return result;
}

function showLogin() {
  for (const id of ["sidebar", "workspace"]) $(`#${id}`).hidden = true;
  if ($("#editor").open) $("#editor").close();
  state.candidates = [];
  $("#content").replaceChildren();
  $("#candidate-form").reset();
  $("#contacts").replaceChildren();
  $("#download").replaceChildren();
  $("#username").textContent = "";
  $("#account-name").textContent = "";
  $("#initials").textContent = "";
  $("#account").open = false;
  $("#signin").hidden = false;
}

async function load() {
  const result = await api("/api/candidates");
  Object.assign(state, result);
  $("#username").textContent = result.username;
  $("#account-name").textContent = result.username;
  $("#initials").textContent = result.username.trim().slice(0, 2).toUpperCase();
  $("#signin").hidden = true;
  $("#sidebar").hidden = $("#workspace").hidden = false;
  render();
}

function options(select, values, selected, placeholder) {
  const list = values.map((value) => new Option(value, value, false, value === selected));
  if (placeholder) list.unshift(new Option(placeholder, "", false, !selected));
  select.replaceChildren(...list);
}

function candidateName(candidate) {
  return button(candidate.name, () => edit(candidate), "name-button");
}

function overview() {
  const container = $("#overview");
  const focus = el("section", null, "overview-focus");
  const chart = el("section", null, "overview-chart");
  const agenda = state.candidates.filter((candidate) => due(candidate) || upcoming(candidate));
  focus.append(el("h2", "Next follow-ups"));
  for (const candidate of agenda.slice(0, 4)) {
    const row = el("div", null, "agenda-row");
    const person = el("div");
    person.append(candidateName(candidate), el("p", candidate.next_action || candidate.role, "muted"));
    row.append(person, dateBadge(candidate));
    focus.append(row);
  }
  if (!agenda.length) focus.append(el("p", "No scheduled follow-ups.", "empty"));
  focus.append(button("View follow-ups", () => { location.hash = "followups"; }, "text-action"));
  chart.append(el("h2", "Pipeline snapshot"));
  for (const stage of state.stages.filter((value) => value !== "Archived")) {
    const count = state.candidates.filter((candidate) => candidate.stage === stage).length;
    const row = el("div", null, "snapshot-row");
    const meter = el("meter");
    meter.max = Math.max(state.candidates.length, 1);
    meter.value = count;
    meter.setAttribute("aria-label", stage);
    row.append(el("span", stage), meter, el("strong", count));
    chart.append(row);
  }
  chart.append(button("Open Kanban", () => { location.hash = "pipeline"; }, "text-action"));
  container.replaceChildren(focus, chart);
}

function dateBadge(candidate) {
  const label = candidate.follow_date ? (due(candidate) ? "Due · " : "") + candidate.follow_date : "Needs a date";
  const status = due(candidate) ? "due" : candidate.follow_date ? "" : "unscheduled";
  return el("span", label, `tag ${status}`);
}

async function move(id, stage) {
  if (state.candidates.find((candidate) => candidate.id === id)?.stage === stage) return;
  try {
    await api(`/api/candidates/${id}`, { method: "PATCH", data: { stage } });
    await load();
    message($("#notice"), `Candidate moved to ${stage}.`, true);
  } catch (error) {
    render();
    message($("#notice"), error.message);
  }
}

function board(candidates) {
  const container = el("div", null, "board");
  for (const stage of state.stages) {
    const lane = el("section", null, "lane");
    const members = candidates.filter((candidate) => candidate.stage === stage);
    const heading = el("h2", stage);
    heading.append(el("span", members.length, "count"));
    lane.append(heading);
    lane.addEventListener("dragover", (event) => {
      if (state.dragging !== null) {
        event.preventDefault();
        lane.classList.add("hover");
      }
    });
    lane.addEventListener("dragleave", (event) => {
      if (!lane.contains(event.relatedTarget)) lane.classList.remove("hover");
    });
    lane.addEventListener("drop", (event) => {
      event.preventDefault();
      lane.classList.remove("hover");
      if (state.dragging !== null) move(state.dragging, stage);
    });
    if (!members.length) lane.append(el("p", "No candidates", "empty"));
    for (const candidate of members) {
      const card = el("article", null, "card");
      card.draggable = true;
      card.addEventListener("dragstart", (event) => {
        state.dragging = candidate.id;
        event.dataTransfer.setData("text/plain", String(candidate.id));
        event.dataTransfer.effectAllowed = "move";
      });
      card.addEventListener("dragend", () => {
        state.dragging = null;
        for (const target of container.querySelectorAll(".hover")) target.classList.remove("hover");
      });
      const name = el("h3");
      name.append(candidateName(candidate));
      card.append(name, el("p", candidate.role || "Role unspecified"));
      if (candidate.location) card.append(el("p", candidate.location, "muted"));
      if (active(candidate)) card.append(dateBadge(candidate));
      if (candidate.next_action && active(candidate)) card.append(el("p", candidate.next_action));
      const select = el("select");
      select.setAttribute("aria-label", `Move ${candidate.name} to stage`);
      options(select, state.stages.filter((value) => value !== stage), "", "Move to stage…");
      select.addEventListener("change", () => { if (select.value) move(candidate.id, select.value); });
      card.append(select);
      lane.append(card);
    }
    container.append(lane);
  }
  return container;
}

function pipeline(candidates) {
  const container = el("section", null, "pipeline-workspace");
  const view = el("div", null, "pipeline-modes");
  for (const [mode, label] of [["stages", "Stage view"], ["board", "Kanban board"]]) {
    const control = button(label, () => {
      state.layout = mode;
      render();
      $("#content").querySelector(`[data-layout="${mode}"]`).focus();
    });
    control.dataset.layout = mode;
    control.setAttribute("aria-pressed", String(state.layout === mode));
    view.append(control);
  }
  container.append(view);
  if (state.layout === "board") {
    container.append(board(candidates));
    return container;
  }

  const activeStage = state.pipelineStage || state.stages[0];
  const split = el("div", null, "pipeline-split");
  const list = el("div", null, "stage-index");
  list.setAttribute("aria-label", "Pipeline stages");
  list.setAttribute("role", "group");
  for (const stage of state.stages) {
    const item = button(stage, () => {
      state.pipelineStage = stage;
      render();
      [...$("#content").querySelectorAll(".stage-index button")].find((entry) => entry.dataset.stage === stage)?.focus();
    });
    item.dataset.stage = stage;
    item.setAttribute("aria-pressed", String(stage === activeStage));
    item.append(el("span", candidates.filter((candidate) => candidate.stage === stage).length, "stage-total"));
    list.append(item);
  }
  const queue = el("section", null, "stage-queue");
  const heading = el("h2", activeStage);
  const members = candidates.filter((candidate) => candidate.stage === activeStage);
  queue.append(heading);
  if (!members.length) queue.append(el("p", "No candidates match the filters in this stage.", "empty"));
  for (const candidate of members) {
    const row = el("article", null, "queue-row");
    const profile = el("div", null, "queue-profile");
    const initials = candidate.name.trim().split(/\s+/).slice(0, 2).map((part) => Array.from(part)[0]).join("").toUpperCase();
    profile.append(el("span", initials, "queue-avatar"));
    const person = el("div");
    person.append(candidateName(candidate), el("p", [candidate.role, candidate.location].filter(Boolean).join(" · "), "muted"));
    profile.append(person);
    const followup = el("div", null, "queue-followup");
    if (active(candidate)) {
      followup.append(dateBadge(candidate));
      if (candidate.next_action) followup.append(el("p", candidate.next_action, "muted"));
    }
    const moveTo = el("select");
    moveTo.setAttribute("aria-label", `Move ${candidate.name} to stage`);
    options(moveTo, state.stages.filter((stage) => stage !== activeStage), "", "Move stage");
    moveTo.addEventListener("change", () => { if (moveTo.value) move(candidate.id, moveTo.value); });
    row.append(profile, followup, moveTo);
    queue.append(row);
  }
  split.append(list, queue);
  container.append(split);
  return container;
}

function candidateTable(candidates, followups) {
  if (!candidates.length) return el("p", "No candidates match these filters.", "empty");
  const wrapper = el("div", null, "table-wrap");
  const table = el("table");
  const headers = followups ? ["Candidate", "Stage", "Follow-up", "Next action"] :
    ["Candidate", "Target role", "Email", "Phone", "Stage", "Resume"];
  const head = table.createTHead().insertRow();
  for (const label of headers) {
    const header = el("th", label);
    header.scope = "col";
    head.append(header);
  }
  const body = table.createTBody();
  for (const candidate of candidates) {
    const row = body.insertRow();
    row.insertCell().append(candidateName(candidate));
    const values = followups ? [candidate.stage, dateBadge(candidate), candidate.next_action] :
      [candidate.role, candidate.email, candidate.phone, candidate.stage,
        candidate.resume_name ? link("Download", `/api/candidates/${candidate.id}/resume`) : ""];
    for (const value of values) row.insertCell().append(value || "—");
  }
  wrapper.append(table);
  return wrapper;
}

function reports() {
  const section = el("section", null, "reports");
  const header = el("header");
  const counts = state.stages.map((stage) => [stage, state.candidates.filter((candidate) => candidate.stage === stage).length]);
  header.append(el("h2", "Candidates by stage"), button("Export counts CSV", () => {
    const csv = ["Stage,Candidates", ...counts.map(([stage, count]) => `${stage},${count}`)].join("\r\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    const download = link("", url);
    download.download = "harbor-stage-report.csv";
    download.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }));
  section.append(header);
  for (const [stage, count] of counts) {
    const row = el("div", null, "report-row");
    const bar = el("meter");
    bar.max = Math.max(state.candidates.length, 1);
    bar.value = count;
    bar.setAttribute("aria-label", stage);
    row.append(el("span", stage), bar, el("strong", count));
    section.append(row);
  }
  return section;
}

function dailyReport() {
  const form = el("form", null, "daily-report");
  const status = el("p", "", "daily-status");
  status.setAttribute("role", "status");
  const metadata = el("div", null, "daily-meta");
  const dateLabel = el("label", "Report date");
  const dateInput = el("input");
  dateInput.type = "date";
  dateInput.required = true;
  dateInput.value = state.reportDate || today();
  dateLabel.append(dateInput);
  const recruiter = el("div", "Recruiter");
  recruiter.append(el("strong", state.username));
  metadata.append(dateLabel, recruiter);
  const summary = el("div", null, "daily-summary");
  summary.setAttribute("aria-live", "polite");
  const fields = el("fieldset", null, "daily-fields");
  const inputs = {};
  for (const [title, rows] of reportGroups) {
    const group = el("section", null, "daily-group");
    group.append(el("h2", title));
    for (const [key, label] of rows) {
      const field = el("label", label);
      const input = el("input");
      input.type = "number";
      input.min = "0";
      input.max = "999999";
      input.step = "1";
      input.value = "0";
      field.append(input);
      group.append(field);
      inputs[key] = input;
    }
    fields.append(group);
  }
  const feedbackLabel = el("label", "Feedback", "daily-feedback");
  const feedback = el("textarea");
  feedback.rows = 3;
  feedback.maxLength = 4000;
  feedbackLabel.append(feedback);
  const save = el("button", "Save daily report", "primary");
  save.type = "submit";
  fields.append(feedbackLabel, save);
  form.append(metadata, summary, fields, status);

  const summarize = () => {
    const verified = Number(inputs.considered.value) + Number(inputs.eliminated.value);
    const remaining = Number(inputs.assigned.value) - verified;
    summary.textContent = `${verified} verified · ${Math.max(0, remaining)} remaining`;
    inputs.eliminated.setCustomValidity(remaining < 0 ? "Verified contacts cannot exceed assigned contacts." : "");
  };
  fields.addEventListener("input", summarize);
  const endpoint = () => "/api/daily-reports/" + dateInput.value;
  let loadVersion = 0;
  async function loadReport() {
    const version = ++loadVersion;
    fields.disabled = true;
    status.textContent = "Loading report…";
    if (!dateInput.value || !dateInput.checkValidity()) {
      status.textContent = "Choose a report date.";
      return;
    }
    state.reportDate = dateInput.value;
    try {
      const { report } = await api(endpoint());
      if (version !== loadVersion) return;
      for (const [key, input] of Object.entries(inputs)) input.value = report?.[key] ?? 0;
      feedback.value = report?.feedback ?? "";
      summarize();
      status.textContent = report ? "Saved report loaded." : "No report saved for this date.";
      fields.disabled = false;
    } catch (error) {
      if (version === loadVersion) status.textContent = error.message;
    }
  }
  dateInput.addEventListener("change", loadReport);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(Object.entries(inputs).map(([key, input]) => [key, Number(input.value)]));
    fields.disabled = dateInput.disabled = true;
    try {
      await api(endpoint(), { method: "PUT", data: { ...data, feedback: feedback.value } });
      status.textContent = "Daily report saved.";
    } catch (error) {
      status.textContent = error.message;
    } finally {
      fields.disabled = dateInput.disabled = false;
    }
  });
  loadReport();
  return form;
}

function render() {
  const hash = location.hash.slice(1);
  const page = Object.hasOwn(pages, hash) ? hash : "overview";
  if (page !== state.page) {
    state.filter = "all";
    state.stage = "";
    $("#search").value = "";
    message($("#notice"));
    state.page = page;
  }
  for (const nav of document.querySelectorAll("[data-page]")) {
    if (nav.dataset.page === page) nav.setAttribute("aria-current", "page");
    else nav.removeAttribute("aria-current");
  }
  [$("#title").textContent, $("#subtitle").textContent] = pages[page];
  $("#workspace").dataset.view = page;
  $("#overview").hidden = page !== "overview";
  $("#data-surface").hidden = page === "overview";
  $("#metrics").hidden = page !== "overview" && page !== "reports";
  $("#toolbar").hidden = page === "reports" || page === "daily";
  $("#add").hidden = page === "daily";
  $("#stage-filter-label").hidden = page !== "candidates";
  options($("#stage-filter"), state.stages, state.stage, "All stages");
  const source = page === "followups" ? state.candidates.filter(active) : state.candidates;
  $("#filters").replaceChildren(...Object.entries(filters).map(([value, [label, predicate]]) => {
    const entry = button(`${value === "all" && page === "followups" ? "All active" : label} · ${source.filter(predicate).length}`, () => {
      state.filter = value;
      render();
      $("#filters").children[Object.keys(filters).indexOf(value)].focus();
    });
    entry.setAttribute("aria-pressed", String(value === state.filter));
    return entry;
  }));
  const totals = [["Total candidates", state.candidates.length], ["Active pipeline", state.candidates.filter(active).length],
    ["Due & overdue", state.candidates.filter(due).length], ["Placed", state.candidates.filter((candidate) => candidate.stage === "Placed").length]];
  $("#metrics").replaceChildren(...totals.map(([label, total]) => {
    const tile = el("div", null, "metric");
    tile.append(el("span", label), el("strong", total));
    return tile;
  }));
  if (page === "overview") {
    overview();
    return;
  }
  const terms = $("#search").value.toLowerCase().trim().split(/\s+/);
  const visible = source.filter((candidate) => {
    const searchable = [candidate.name, candidate.role, candidate.email, candidate.phone, candidate.linkedin,
      candidate.skills, candidate.location].join(" ").toLowerCase();
    return filters[state.filter][1](candidate) && (!state.stage || state.stage === candidate.stage) &&
      terms.every((term) => searchable.includes(term));
  });
  const content = page === "daily" ? dailyReport() : page === "pipeline" ? pipeline(visible) :
    page === "reports" ? reports() : candidateTable(visible, page === "followups");
  const previousBoard = $("#content").querySelector(".board");
  $("#content").replaceChildren(content);
  const currentBoard = content.querySelector(".board");
  if (currentBoard && previousBoard) currentBoard.scrollLeft = previousBoard.scrollLeft;
}

function edit(candidate = {}) {
  const form = $("#candidate-form");
  form.reset();
  state.editing = candidate.id ?? null;
  $("#editor-title").textContent = candidate.id ? "Edit candidate" : "Add candidate";
  for (const input of form.elements) {
    if (input.name && input.type !== "file" && Object.hasOwn(candidate, input.name)) input.value = candidate[input.name];
  }
  options(form.elements.stage, state.stages, candidate.stage || state.stages[0]);
  const contacts = $("#contacts");
  contacts.replaceChildren();
  if (candidate.email) contacts.append(link("Email candidate", "mailto:" + encodeURIComponent(candidate.email)));
  if (candidate.phone) contacts.append(link("Call candidate", "tel:" + candidate.phone.replace(/[^+\d]/g, "")));
  if (candidate.linkedin) {
    const profile = link("Open LinkedIn", candidate.linkedin);
    profile.target = "_blank";
    profile.rel = "noopener noreferrer";
    contacts.append(profile);
  }
  $("#download").replaceChildren();
  if (candidate.resume_name) $("#download").append(link(candidate.resume_name, `/api/candidates/${candidate.id}/resume`));
  message($("#editor-error"));
  $("#editor").showModal();
}

$("#candidate-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  const file = form.elements.resume.files[0];
  let fieldsSaved = false;
  if (file && (!/\.(pdf|docx)$/i.test(file.name) || !file.size || file.size > 8 * 1024 * 1024)) {
    return message($("#editor-error"), "Choose a PDF or DOCX resume up to 8 MB.");
  }
  const data = Object.fromEntries(new FormData(form));
  delete data.resume;
  for (const id of ["save", "cancel", "close"]) $(`#${id}`).disabled = true;
  message($("#editor-error"));
  try {
    const id = state.editing;
    const result = await api(id ? `/api/candidates/${id}` : "/api/candidates", { method: id ? "PATCH" : "POST", data });
    state.editing = result.id;
    fieldsSaved = true;
    if (file) await api(`/api/candidates/${result.id}/resume`, { method: "PUT", file });
    await load();
    $("#editor").close();
    message($("#notice"), "Candidate saved.", true);
  } catch (error) {
    if (fieldsSaved) {
      $("#editor-title").textContent = "Edit candidate";
      await load().catch(() => {});
    }
    message($("#editor-error"), fieldsSaved ? `Candidate fields saved. ${error.message}` : error.message);
  } finally {
    for (const id of ["save", "cancel", "close"]) $(`#${id}`).disabled = false;
  }
});

$("#login").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  const submit = form.querySelector("button");
  submit.disabled = true;
  message($("#login-error"));
  try {
    await api("/api/login", { method: "POST", data: Object.fromEntries(new FormData(form)) });
    form.reset();
    await load();
  } catch (error) {
    message($("#login-error"), error.message);
  } finally {
    submit.disabled = false;
  }
});

$("#logout").addEventListener("click", async () => {
  try {
    await api("/api/logout", { method: "POST" });
    showLogin();
  } catch (error) {
    message($("#notice"), error.message);
  }
});
document.addEventListener("click", (event) => {
  const account = $("#account");
  if (account.open && !account.contains(event.target)) account.open = false;
});
$("#account").addEventListener("keydown", (event) => {
  if (event.key === "Escape" && $("#account").open) {
    $("#account").open = false;
    $("#account summary").focus();
  }
});
$("#search").addEventListener("input", render);
$("#stage-filter").addEventListener("change", (event) => { state.stage = event.target.value; render(); });
$("#add").addEventListener("click", () => edit());
for (const id of ["close", "cancel"]) $(`#${id}`).addEventListener("click", () => $("#editor").close());
$("#editor").addEventListener("cancel", (event) => { if ($("#save").disabled) event.preventDefault(); });
window.addEventListener("hashchange", () => { if (!$("#workspace").hidden) render(); });
for (const nav of document.querySelectorAll("[data-page]")) {
  nav.addEventListener("click", () => { location.hash = nav.dataset.page; });
}
load().catch((error) => {
  showLogin();
  if (error.message !== "Sign in to continue.") message($("#login-error"), error.message);
});
