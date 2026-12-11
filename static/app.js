const $ = s => document.querySelector(s);
let data = [], tab = "eligible", onlySaved = false, profile = {};
let student = null, tracked = [], registerMode = false, pendingSaveId = null;
const T = {eligible: "Eligible", almost: "Almost eligible", not: "Not eligible"};
document.documentElement.dataset.theme = localStorage.getItem("theme") || "light";

$("#theme").onclick = () => {
  const theme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = theme;
  localStorage.setItem("theme", theme);
};

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);
}

function showPage(name, updateHistory = true) {
  if (name === "tracker" && !student) name = "auth";
  document.querySelectorAll(".page").forEach(page => {
    page.hidden = page.id !== `${name}-page`;
  });
  document.querySelectorAll(".nav-link").forEach(link => {
    link.classList.toggle("active", link.dataset.view === name);
  });
  if (updateHistory) history.pushState({page: name}, "", `#${name}`);
  window.scrollTo({top: 0, behavior: "smooth"});
  if (name === "tracker" && student) renderTracker();
  if (name === "auth") $("#auth-form").elements.email.focus({preventScroll: true});
}

document.addEventListener("click", event => {
  const link = event.target.closest("[data-view]");
  if (!link) return;
  event.preventDefault();
  if (link.dataset.scroll) {
    showPage("home");
    setTimeout(() => document.getElementById(link.dataset.scroll)?.scrollIntoView({behavior: "smooth"}), 50);
  } else {
    showPage(link.dataset.view);
  }
});

window.addEventListener("popstate", () => {
  const page = location.hash.slice(1);
  showPage(["find", "tracker", "auth"].includes(page) ? page : "home", false);
});

$("#account-nav").onclick = () => showPage(student ? "tracker" : "auth");
$("#signout").onclick = async () => {
  await fetch("/api/logout", {method: "POST"});
  student = null;
  tracked = [];
  updateAccountUI();
  showPage("home");
};

function updateAccountUI() {
  $("#account-nav").textContent = student ? student.email : "Student login";
  $("#signout").hidden = !student;
}

async function requestJSON(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {"Content-Type": "application/json", ...(options.headers || {})}
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Something went wrong. Please try again.");
  return result;
}

async function loadSession() {
  try {
    const result = await requestJSON("/api/session");
    student = result.student;
    tracked = result.saved;
    updateAccountUI();
    const page = location.hash.slice(1);
    showPage(["find", "tracker", "auth"].includes(page) ? page : "home", false);
  } catch (error) {
    console.error("Could not load student session:", error);
    showPage("home", false);
  }
}

function setAuthMode(createAccount) {
  registerMode = createAccount;
  $("#auth-eyebrow").textContent = createAccount ? "GET STARTED" : "WELCOME BACK";
  $("#auth-title").textContent = createAccount ? "Create your account" : "Student login";
  $("#auth-subtitle").textContent = createAccount
    ? "Make a student account to save and track opportunities."
    : "Sign in to continue to your scholarship tracker.";
  $("#auth-submit").innerHTML = `${createAccount ? "Create account" : "Sign in"} <span>→</span>`;
  $("#auth-switch-copy").textContent = createAccount ? "Already have an account?" : "New to ScholarMatch?";
  $("#auth-mode").textContent = createAccount ? "Sign in" : "Create an account";
  $("#auth-form").elements.password.autocomplete = createAccount ? "new-password" : "current-password";
  $("#auth-form").elements.password.value = "";
  $("#auth-error").hidden = true;
}

$("#auth-mode").onclick = () => setAuthMode(!registerMode);
$("#auth-form").onsubmit = async event => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const error = $("#auth-error");
  error.hidden = true;
  try {
    const result = await requestJSON(registerMode ? "/api/register" : "/api/login", {
      method: "POST",
      body: JSON.stringify({email: form.get("email"), password: form.get("password")})
    });
    student = result.student;
    tracked = result.saved;
    updateAccountUI();
    event.currentTarget.reset();
    if (pendingSaveId !== null) {
      const id = pendingSaveId;
      pendingSaveId = null;
      await saveScholarship(id);
    }
    showPage("tracker");
  } catch (exception) {
    error.textContent = exception.message;
    error.hidden = false;
  }
};

$("#f").onsubmit = async event => {
  event.preventDefault();
  const fd = new FormData(event.currentTarget);
  profile = Object.fromEntries(fd);
  ["disability", "minority", "defence"].forEach(key => profile[key] = fd.has(key));
  try {
    const result = await requestJSON("/api/check", {
      method: "POST",
      body: JSON.stringify(profile)
    });
    data = result.results;
    $("#res").hidden = false;
    draw();
    $("#res").scrollIntoView({behavior: "smooth"});
  } catch (error) {
    window.alert(error.message);
  }
};

["#q", "#kind", "#sort"].forEach(selector => $(selector).oninput = draw);
$("#savedOnly").onclick = () => {
  onlySaved = !onlySaved;
  $("#savedOnly").textContent = onlySaved ? "★ Saved only" : "☆ Saved only";
  draw();
};

function isTracked(id) {
  return tracked.some(item => item.id === id);
}

async function saveScholarship(id) {
  if (!student) {
    pendingSaveId = id;
    showPage("auth");
    return;
  }
  try {
    const result = await requestJSON("/api/saved", {
      method: "POST",
      body: JSON.stringify({id})
    });
    tracked = result.saved;
    draw();
    renderTracker();
  } catch (error) {
    window.alert(error.message);
  }
}

function view() {
  const query = $("#q").value.toLowerCase(), kind = $("#kind").value, sort = $("#sort").value;
  return data.filter(item =>
    item.status === tab &&
    (!kind || item.kind === kind) &&
    (!query || `${item.name} ${item.provider}`.toLowerCase().includes(query)) &&
    (!onlySaved || isTracked(item.id))
  ).sort((a, b) => sort === "name" ? a.name.localeCompare(b.name) : b.score - a.score);
}

function draw() {
  if (!data.length) return;
  const count = status => data.filter(item => item.status === status).length;
  $("#stats").innerHTML = Object.keys(T).map(status =>
    `<div class="card stat"><b>${count(status)}</b>${T[status]}</div>`
  ).join("") + `<div class="card stat"><b>${data.length}</b>Opportunities checked</div>`;
  $("#tabs").innerHTML = Object.keys(T).map(status =>
    `<button class="${status === tab ? "on" : ""}" data-tab="${status}">${T[status]} (${count(status)})</button>`
  ).join("");
  document.querySelectorAll("#tabs button").forEach(button => {
    button.onclick = () => { tab = button.dataset.tab; draw(); };
  });
  $("#list").innerHTML = view().map(item => `
    <article class="item ${escapeHTML(item.status)}">
      <div class="top"><div><span class="tag">${escapeHTML(item.kind)}</span><h3>${escapeHTML(item.name)}</h3><p class="prov">${escapeHTML(item.provider)}</p></div>
      <div class="score" style="--p:${Number(item.score)}" data-t="${Number(item.score)}%"></div></div>
      <p class="amt">Award: ${escapeHTML(item.amount)}</p>
      <ul>${item.checks.map(check => `<li class="${check[0] ? "ok" : "no"}">${check[0] ? "✓" : "✗"} ${escapeHTML(check[1])}</li>`).join("")}</ul>
      <div class="act"><a href="${escapeHTML(item.link)}">Official details ↗</a><button type="button" data-save-id="${Number(item.id)}">${isTracked(item.id) ? "★ Saved to tracker" : "☆ Save for later"}</button></div>
    </article>`).join("") || "<p>No opportunities in this list.</p>";
  document.querySelectorAll("[data-save-id]").forEach(button => {
    button.onclick = () => saveScholarship(Number(button.dataset.saveId));
  });
  const documents = ["Aadhaar card", "Previous year marksheet", "Aadhaar-linked bank passbook", "Passport-size photo", "Bonafide / fee receipt", "Income certificate"];
  if (["SC", "ST", "OBC"].includes(profile.category)) documents.push(`${profile.category} caste certificate`);
  if (profile.category === "EWS") documents.push("EWS certificate");
  if (profile.disability) documents.push("Disability certificate (40%+)");
  if (profile.defence) documents.push("Ex-serviceman / discharge certificate");
  if (profile.minority) documents.push("Minority community declaration");
  documents.push("Domicile certificate");
  $("#docs").innerHTML = documents.map(document => `<li>${escapeHTML(document)}</li>`).join("");
}

function deadlineText(deadline) {
  if (!deadline) return "Add an application deadline";
  const date = new Date(`${deadline}T00:00:00`);
  return `Deadline ${date.toLocaleDateString(undefined, {year: "numeric", month: "short", day: "numeric"})}`;
}

function renderTracker() {
  if (!student) return;
  const container = $("#tracker-list");
  $("#tracker-empty").hidden = tracked.length > 0;
  container.innerHTML = tracked.map(item => `
    <article class="tracker-card card">
      <div><span class="tag">${escapeHTML(item.kind)}</span><h3>${escapeHTML(item.name)}</h3><p>${escapeHTML(item.provider)} · ${escapeHTML(item.amount)}</p></div>
      <div class="score" style="--p:100" data-t="${item.status === "Applied" ? "✓" : "★"}"></div>
      <div class="tracker-controls">
        <label>Application deadline<input type="date" data-deadline-id="${Number(item.id)}" value="${escapeHTML(item.deadline || "")}"></label>
        <label>Application status<select data-status-id="${Number(item.id)}"><option ${item.status === "Saved" ? "selected" : ""}>Saved</option><option ${item.status === "Applied" ? "selected" : ""}>Applied</option></select></label>
        <button class="remove-tracked" type="button" data-remove-id="${Number(item.id)}">Remove</button>
      </div>
    </article>`).join("");
  container.querySelectorAll("[data-deadline-id], [data-status-id]").forEach(control => {
    control.onchange = () => updateTracked(Number(control.dataset.deadlineId || control.dataset.statusId), control);
  });
  container.querySelectorAll("[data-remove-id]").forEach(button => {
    button.onclick = () => removeTracked(Number(button.dataset.removeId));
  });
  updateDeadlineMessage();
  checkReminders();
}

async function updateTracked(id, changedControl) {
  const item = tracked.find(entry => entry.id === id);
  const deadline = changedControl.matches("[data-deadline-id]") ? changedControl.value : item.deadline;
  const status = changedControl.matches("[data-status-id]") ? changedControl.value : item.status;
  try {
    const result = await requestJSON("/api/saved", {
      method: "POST",
      body: JSON.stringify({id, deadline, status})
    });
    tracked = result.saved;
    renderTracker();
  } catch (error) {
    window.alert(error.message);
  }
}

async function removeTracked(id) {
  try {
    const result = await requestJSON(`/api/saved/${id}`, {method: "DELETE"});
    tracked = result.saved;
    draw();
    renderTracker();
  } catch (error) {
    window.alert(error.message);
  }
}

function updateDeadlineMessage() {
  const upcoming = tracked.filter(item => item.deadline && item.status !== "Applied")
    .map(item => ({...item, days: Math.ceil((new Date(`${item.deadline}T00:00:00`) - new Date(new Date().toDateString())) / 86400000)}))
    .filter(item => item.days >= 0 && item.days <= 7)
    .sort((a, b) => a.days - b.days);
  const message = $("#tracker-message");
  if (!upcoming.length) {
    message.hidden = true;
    return;
  }
  message.textContent = `Coming up: ${upcoming.map(item =>
    `${item.name} — ${item.days === 0 ? "due today" : `in ${item.days} day${item.days === 1 ? "" : "s"}`}`
  ).join(" · ")}`;
  message.hidden = false;
}

function checkReminders() {
  if (!student) return;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  tracked.filter(item => item.deadline && item.status !== "Applied").forEach(item => {
    const deadline = new Date(`${item.deadline}T00:00:00`);
    const days = Math.ceil((deadline - today) / 86400000);
    if (![0, 1, 7].includes(days)) return;
    const key = `reminder:${student.email}:${item.id}:${item.deadline}:${days}`;
    if (localStorage.getItem(key)) return;
    const detail = days === 0 ? "is due today." : `is due in ${days} day${days === 1 ? "" : "s"}.`;
    if ("Notification" in window && Notification.permission === "granted") {
      new Notification("ScholarMatch deadline reminder", {body: `${item.name} ${detail}`});
      localStorage.setItem(key, "sent");
    }
  });
}

$("#notification-button").onclick = async () => {
  const message = $("#tracker-message");
  if (!("Notification" in window)) {
    message.textContent = "This browser does not support desktop notifications. Deadline dates will still appear in your tracker.";
    message.hidden = false;
    return;
  }
  const permission = await Notification.requestPermission();
  if (permission === "granted") {
    message.textContent = "Reminders are on. We'll notify you about deadlines while ScholarMatch is open.";
    message.hidden = false;
    checkReminders();
  } else {
    message.textContent = "Notifications are off. You can still see upcoming deadlines here while the site is open.";
    message.hidden = false;
  }
};

$("#csv").onclick = () => {
  const rows = [["Name", "Provider", "Type", "Award", "Status", "Match %"],
    ...data.filter(item => item.status !== "not").map(item =>
      [item.name, item.provider, item.kind, item.amount, item.status, item.score]
    )];
  const anchor = document.createElement("a");
  anchor.href = URL.createObjectURL(new Blob(
    [rows.map(row => row.map(cell => `"${String(cell).replace(/"/g, '""')}"`).join(",")).join("\n")],
    {type: "text/csv"}
  ));
  anchor.download = "my-scholarships.csv";
  anchor.click();
  URL.revokeObjectURL(anchor.href);
};

setAuthMode(false);
loadSession();
setInterval(checkReminders, 60000);
