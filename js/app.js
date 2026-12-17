
// ==========================================
// ATLAS - APPLICATION PRINCIPALE
// ==========================================

let ordersData = [];
let tablesData = Array(20).fill(false);
let tableCapacitiesData = Array(20).fill(4);
let reservationsData = [];
let reservationRequests = [];
let weeklyData = {};
let exceptionsData = {};
let notificationsData = [];
let messagesData = [];
let editingReservationId = null;

const STORAGE_KEY = "atlasDataV1";

const DAYS = [
  "Lundi", "Mardi", "Mercredi", "Jeudi",
  "Vendredi", "Samedi", "Dimanche"
];

function makeId() {
  return Date.now().toString(36) +
    Math.random().toString(36).slice(2, 8);
}

function emptyDay() {
  return {
    lunch: { enabled: false, start: "11:30", end: "14:30" },
    dinner: { enabled: false, start: "18:30", end: "23:00" }
  };
}

function defaultWeek() {
  const week = {};
  DAYS.forEach((day, index) => week[index] = emptyDay());
  return week;
}

// ==========================================
// SAUVEGARDE ET CHARGEMENT
// ==========================================

function saveData() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({
    orders: ordersData,
    tables: tablesData,
    capacities: tableCapacitiesData,
    reservations: reservationsData,
    requests: reservationRequests,
    weekly: weeklyData,
    exceptions: exceptionsData,
    notifications: notificationsData,
    messages: messagesData
  }));
}

function loadData() {
  try {
    const saved = JSON.parse(
      localStorage.getItem(STORAGE_KEY) || "{}"
    );

    if (Array.isArray(saved.orders)) ordersData = saved.orders;

    if (Array.isArray(saved.tables) && saved.tables.length === 20) {
      tablesData = saved.tables.map(Boolean);
    }

    if (Array.isArray(saved.capacities) && saved.capacities.length === 20) {
      tableCapacitiesData = saved.capacities.map(value => {
        const number = Number(value);
        return Number.isInteger(number) && number >= 1 && number <= 30
          ? number : 4;
      });
    }

    if (Array.isArray(saved.reservations)) {
      reservationsData = saved.reservations.map(item => ({
        id: item.id || makeId(),
        status: item.status || "confirmed",
        source: item.source || "staff",
        history: Array.isArray(item.history) ? item.history : [],
        ...item
      }));
    }

    if (Array.isArray(saved.requests)) {
      reservationRequests = saved.requests;
    }

    if (Array.isArray(saved.notifications)) {
      notificationsData = saved.notifications;
    }

    if (Array.isArray(saved.messages)) {
      messagesData = saved.messages;
    }

    weeklyData = saved.weekly || defaultWeek();
    exceptionsData = saved.exceptions || {};

    for (let i = 0; i < 7; i++) {
      if (!weeklyData[i]) weeklyData[i] = emptyDay();
      if (!weeklyData[i].lunch) weeklyData[i].lunch = emptyDay().lunch;
      if (!weeklyData[i].dinner) weeklyData[i].dinner = emptyDay().dinner;
    }
  } catch (error) {
    console.error("Erreur de chargement Atlas :", error);
    weeklyData = defaultWeek();
  }
}

// ==========================================
// OUTILS
// ==========================================

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  })[character]);
}

function formatDate(value) {
  return new Date(value).toLocaleString("fr-FR");
}

function addHistory(reservation, action) {
  if (!Array.isArray(reservation.history)) reservation.history = [];

  reservation.history.unshift({
    action,
    date: new Date().toISOString()
  });
}

function notify(title, message) {
  notificationsData.unshift({
    id: makeId(),
    title,
    message,
    date: new Date().toISOString(),
    read: false
  });

  saveData();
  renderNotifications();
}

function recordMessage(type, recipient, subject, body) {
  messagesData.unshift({
    id: makeId(),
    type,
    recipient,
    subject,
    body,
    date: new Date().toISOString(),
    status: "simulated"
  });

  saveData();
  renderMessages();
}

function statusLabel(status) {
  const labels = {
    pending: "En attente",
    later: "À traiter",
    confirmed: "Acceptée",
    unassigned: "Acceptée — Table à attribuer",
    rejected: "Refusée",
    cancelled: "Annulée"
  };

  return labels[status] || status;
}

// ==========================================
// TABLEAU DE BORD ET NAVIGATION
// ==========================================

function updateDashboard() {
  const revenue = ordersData.reduce(
    (total, order) => total + Number(order.price || 0), 0
  );

  document.getElementById("revenue").textContent =
    revenue.toFixed(2) + " €";

  document.getElementById("orders").textContent = ordersData.length;

  document.getElementById("tables").textContent =
    tablesData.filter(Boolean).length + " / 20";

  const pending = reservationRequests.filter(
    request => request.status === "pending" || request.status === "later"
  ).length;

  document.getElementById("pendingRequests").textContent = pending;

  document.getElementById("dashboardPendingMessage").textContent =
    pending
      ? pending + " demande(s) client nécessitent votre attention."
      : "Aucune demande client en attente.";
}

function showSection(id, button) {
  document.querySelectorAll(".section").forEach(section =>
    section.classList.remove("active")
  );

  document.getElementById(id).classList.add("active");

  document.querySelectorAll("nav button").forEach(btn =>
    btn.classList.remove("active")
  );

  button.classList.add("active");
}

// ==========================================
// COMMANDES
// ==========================================

function renderOrders() {
  const list = document.getElementById("orderList");
  list.innerHTML = "";

  if (!ordersData.length) {
    list.textContent = "Aucune commande enregistrée.";
    return;
  }

  ordersData.forEach((order, index) => {
    const item = document.createElement("div");
    item.style.padding = "10px";
    item.style.borderBottom = "1px solid #eee";

    const details = document.createElement("span");
    details.textContent =
      order.name + " — " + Number(order.price).toFixed(2) + " €";

    const button = document.createElement("button");
    button.textContent = "Supprimer";
    button.onclick = () => deleteOrder(index);

    item.append(details, button);
    list.appendChild(item);
  });
}

function addOrder() {
  const name = document.getElementById("orderName").value.trim();
  const price = Number(document.getElementById("orderPrice").value);

  if (!name || !Number.isFinite(price) || price <= 0) {
    alert("Veuillez remplir correctement les champs.");
    return;
  }

  ordersData.push({ name, price });
  saveData();
  renderOrders();
  updateDashboard();

  document.getElementById("orderName").value = "";
  document.getElementById("orderPrice").value = "";
}

function deleteOrder(index) {
  if (!confirm("Supprimer cette commande ?")) return;

  ordersData.splice(index, 1);
  saveData();
  renderOrders();
  updateDashboard();
}

// ==========================================
// TABLES ET CAPACITES
// ==========================================

function renderTableCapacities() {
  const container = document.getElementById("tableCapacityList");
  container.innerHTML = "";

  for (let i = 0; i < 20; i++) {
    const row = document.createElement("div");
    row.style.padding = "10px 0";
    row.style.borderBottom = "1px solid #eee";

    const label = document.createElement("label");
    label.textContent = "Table " + (i + 1) + " — personnes maximum";

    const input = document.createElement("input");
    input.type = "number";
    input.min = "1";
    input.max = "30";
    input.value = tableCapacitiesData[i];

    input.addEventListener("change", () => {
      const capacity = Number(input.value);

      if (!Number.isInteger(capacity) || capacity < 1 || capacity > 30) {
        alert("Choisissez une capacité entre 1 et 30.");
        input.value = tableCapacitiesData[i];
        return;
      }

      tableCapacitiesData[i] = capacity;
      saveData();
      initializeTables();
      updateAllTableSelects();
    });

    row.append(label, input);
    container.appendChild(row);
  }
}

function initializeTables() {
  const list = document.getElementById("tableList");
  list.innerHTML = "";

  for (let i = 0; i < 20; i++) {
    const button = document.createElement("button");

    function refresh() {
      button.textContent =
        "Table " + (i + 1) + " : " +
        (tablesData[i] ? "Occupée" : "Libre") +
        " (" + tableCapacitiesData[i] + " places)";
    }

    button.style.margin = "4px";
    refresh();

    button.onclick = () => {
      tablesData[i] = !tablesData[i];
      refresh();
      saveData();
      updateDashboard();
    };

    list.appendChild(button);
  }
}

function populateTableSelect(select, guests, date, currentTable = "", ignoredId = null) {
  select.innerHTML = "";

  const none = document.createElement("option");
  none.value = "";
  none.textContent = "Aucune table attribuée";
  select.appendChild(none);

  for (let i = 1; i <= 20; i++) {
    const option = document.createElement("option");
    option.value = String(i);

    const capacity = tableCapacitiesData[i - 1];
    const enough = !guests || guests <= capacity;
const available = !date || isTableAvailable(i, date, ignoredId);

    option.textContent = "Table " + i + " — " + capacity + " places";

    if (!enough) {
      option.disabled = true;
      option.textContent += " — Capacité insuffisante";
    } else if (!available) {
      option.disabled = true;
      option.textContent += " — Indisponible";
    }

    select.appendChild(option);
  }

  if (currentTable) {
    const existing = [...select.options].find(
      option => option.value === String(currentTable)
    );

    if (existing && !existing.disabled) select.value = String(currentTable);
  }
}

function updateAllTableSelects() {
  populateTableSelect(
    document.getElementById("staffReservationTable"),
    Number(document.getElementById("staffReservationGuests").value),
    document.getElementById("staffReservationDate").value
  );

  populateTableSelect(
    document.getElementById("editReservationTable"),
    Number(document.getElementById("editReservationGuests").value),
    document.getElementById("editReservationDate").value,
    editingReservationId
  );
}

// ==========================================
// PLANNING
// ==========================================

function renderWeeklyPlanning() {
  const container = document.getElementById("weeklyPlanning");
  container.innerHTML = "";

  DAYS.forEach((day, index) => {
    const data = weeklyData[index];
    const block = document.createElement("div");

    block.style.padding = "14px 0";
    block.style.borderBottom = "1px solid #ddd";

    block.innerHTML = `
      <h3>${day}</h3>
      <label>
        <input type="checkbox" data-day="${index}" data-service="lunch"
          data-field="enabled" ${data.lunch.enabled ? "checked" : ""}>
        Service du midi
      </label>
      <div>
        <input type="time" data-day="${index}" data-service="lunch"
          data-field="start" value="${data.lunch.start}">
        à
        <input type="time" data-day="${index}" data-service="lunch"
          data-field="end" value="${data.lunch.end}">
      </div>
      <div style="margin-top:10px">
        <label>
          <input type="checkbox" data-day="${index}" data-service="dinner"
            data-field="enabled" ${data.dinner.enabled ? "checked" : ""}>
          Service du soir
        </label>
        <div>
          <input type="time" data-day="${index}" data-service="dinner"
            data-field="start" value="${data.dinner.start}">
          à
          <input type="time" data-day="${index}" data-service="dinner"
            data-field="end" value="${data.dinner.end}">
        </div>
      </div>
    `;

    container.appendChild(block);
  });

  container.querySelectorAll("input").forEach(input => {
    input.addEventListener("change", () => {
      const day = input.dataset.day;
      const service = input.dataset.service;
      const field = input.dataset.field;

      if (field !== "enabled") {
        const start = field === "start"
          ? input.value : weeklyData[day][service].start;

        const end = field === "end"
          ? input.value : weeklyData[day][service].end;

        if (start >= end) {
          alert("L'heure de fermeture doit être après l'ouverture.");
          input.value = weeklyData[day][service][field];
          return;
        }
      }

      weeklyData[day][service][field] =
        field === "enabled" ? input.checked : input.value;

      saveData();
    });
  });
}

function renderExceptionServices() {
  const container = document.getElementById("exceptionServices");
  const type = document.getElementById("exceptionType").value;

  container.innerHTML = "";
  if (type !== "custom") return;

  const day = emptyDay();

  container.innerHTML = `
    <h4>Service du midi</h4>
    <label><input type="checkbox" id="exLunchEnabled"> Activé</label>
    <input type="time" id="exLunchStart" value="${day.lunch.start}">
    <input type="time" id="exLunchEnd" value="${day.lunch.end}">
    <h4>Service du soir</h4>
    <label><input type="checkbox" id="exDinnerEnabled"> Activé</label>
    <input type="time" id="exDinnerStart" value="${day.dinner.start}">
    <input type="time" id="exDinnerEnd" value="${day.dinner.end}">
  `;
}

function saveException() {
  const date = document.getElementById("exceptionDate").value;
  const type = document.getElementById("exceptionType").value;

  if (!date) {
    alert("Choisissez une date.");
    return;
  }

  if (type === "open") {
    delete exceptionsData[date];
  } else if (type === "closed") {
    exceptionsData[date] = { type: "closed" };
  } else {
    const lunch = {
      enabled: document.getElementById("exLunchEnabled").checked,
      start: document.getElementById("exLunchStart").value,
      end: document.getElementById("exLunchEnd").value
    };

    const dinner = {
      enabled: document.getElementById("exDinnerEnabled").checked,
      start: document.getElementById("exDinnerStart").value,
      end: document.getElementById("exDinnerEnd").value
    };

    if (
      (lunch.enabled && lunch.start >= lunch.end) ||
      (dinner.enabled && dinner.start >= dinner.end)
    ) {
      alert("Vérifiez les horaires.");
      return;
    }

    exceptionsData[date] = {
      type: "custom",
      services: { lunch, dinner }
    };
  }

  saveData();
  renderExceptionList();
  renderRequests();
  alert("Exception enregistrée.");
}

function renderExceptionList() {
  const container = document.getElementById("exceptionList");
  container.innerHTML = "<h3>Exceptions enregistrées</h3>";

  Object.keys(exceptionsData).sort().forEach(date => {
    const row = document.createElement("div");
    const text = document.createElement("span");
    const entry = exceptionsData[date];

    text.textContent = date + " : " +
      (entry.type === "closed" ? "Fermé" : "Horaires personnalisés");

    const button = document.createElement("button");
    button.textContent = "Supprimer";

    button.onclick = () => {
      if (!confirm("Supprimer cette exception ?")) return;
      delete exceptionsData[date];
      saveData();
      renderExceptionList();
    };

    row.append(text, button);
    container.appendChild(row);
  });
}

function getServicesForDate(dateString) {
  const exception = exceptionsData[dateString];

  if (exception?.type === "closed") return [];

  if (exception?.type === "custom") {
    return Object.values(exception.services || {})
      .filter(service => service.enabled);
  }

  const date = new Date(dateString + "T12:00:00");
  const dayIndex = (date.getDay() + 6) % 7;
  const day = weeklyData[dayIndex] || emptyDay();

  return [day.lunch, day.dinner].filter(service => service.enabled);
}

function isWithinService(dateString) {
  const date = new Date(dateString);
  if (Number.isNaN(date.getTime())) return false;

  const time = date.toTimeString().slice(0, 5);

  return getServicesForDate(dateString.slice(0, 10))
    .some(service => time >= service.start && time < service.end);
}

// ==========================================
// DISPONIBILITE ET CONFLITS
// ==========================================

function reservationInterval(dateString) {
  const center = new Date(dateString).getTime();

  return {
    start: center - 90 * 60 * 1000,
    end: center + 90 * 60 * 1000
  };
}

function isTableAvailable(tableNumber, dateString, ignoredId = null) {
  const requested = reservationInterval(dateString);

  if (!Number.isFinite(requested.start)) return false;

  return !reservationsData.some(reservation => {
    if (reservation.id === ignoredId) return false;
    if (reservation.status === "cancelled") return false;
    if (Number(reservation.table) !== Number(tableNumber)) return false;

    const existing = reservationInterval(reservation.date);

    return requested.start < existing.end &&
      requested.end > existing.start;
  });
}

function validateBooking(guests, date, table, ignoredId = null) {
  if (!Number.isInteger(guests) || guests < 1) {
    return "Le nombre de personnes est invalide.";
  }

  if (!date || !Number.isFinite(new Date(date).getTime())) {
    return "La date est invalide.";
  }

  if (new Date(date).getTime() <= Date.now()) {
    return "La réservation doit être dans le futur.";
  }

  if (!isWithinService(date)) {
    return "Cette heure est en dehors des horaires du restaurant.";
  }

  if (table) {
    const index = Number(table) - 1;

    if (!Number.isInteger(index) || index < 0 || index >= 20) {
      return "La table sélectionnée est invalide.";
    }

    if (guests > tableCapacitiesData[index]) {
      return "Cette table ne peut pas accueillir autant de personnes.";
    }

    if (!isTableAvailable(table, date, ignoredId)) {
      return "Cette table est déjà réservée sur ce créneau.";
    }
  }

  return "";
}

// ==========================================
// RESERVATIONS DU PERSONNEL
// ==========================================

function addStaffReservation() {
  const name = document.getElementById("staffReservationName").value.trim();
  const phone = document.getElementById("staffReservationPhone").value.trim();
  const email = document.getElementById("staffReservationEmail").value.trim();
  const guests = Number(document.getElementById("staffReservationGuests").value);
  const date = document.getElementById("staffReservationDate").value;
  const table = document.getElementById("staffReservationTable").value;
  const notes = document.getElementById("staffReservationNotes").value.trim();

  if (!name) {
    alert("Indiquez le nom du client.");
    return;
  }

  const error = validateBooking(guests, date, table);
  if (error) {
    alert(error);
    return;
  }

  const reservation = {
    id: makeId(),
    name,
    phone,
    email,
    guests,
    date,
    table,
    notes,
    status: table ? "confirmed" : "unassigned",
    source: "staff",
    history: []
  };

  addHistory(reservation, "Réservation créée par le personnel.");
  reservationsData.push(reservation);

  saveData();
  notify("Réservation ajoutée", name + " — " + guests + " personne(s).");
  renderReservations();
  updateAllTableSelects();
  updateDashboard();

  document.getElementById("staffReservationName").value = "";
  document.getElementById("staffReservationPhone").value = "";
  document.getElementById("staffReservationEmail").value = "";
  document.getElementById("staffReservationGuests").value = "";
  document.getElementById("staffReservationDate").value = "";
  document.getElementById("staffReservationTable").value = "";
  document.getElementById("staffReservationNotes").value = "";

  alert("Réservation enregistrée.");
}

// ==========================================
// SIMULATION DE DEMANDES CLIENTS
// ==========================================

function simulateClientRequest() {
  const name = document.getElementById("simulationName").value.trim();
  const phone = document.getElementById("simulationPhone").value.trim();
  const email = document.getElementById("simulationEmail").value.trim();
  const guests = Number(document.getElementById("simulationGuests").value);
  const date = document.getElementById("simulationDate").value;
  const notes = document.getElementById("simulationNotes").value.trim();

  if (!name || !Number.isInteger(guests) || guests < 1 || !date) {
    alert("Remplissez le nom, le nombre de personnes et la date.");
    return;
  }

  if (new Date(date).getTime() <= Date.now()) {
    alert("La date de la demande doit être dans le futur.");
    return;
  }

  const request = {
    id: makeId(),
    name,
    phone,
    email,
    guests,
    date,
    notes,
    status: "pending",
    source: "website-simulation",
    createdAt: new Date().toISOString(),
    history: []
  };

  reservationRequests.unshift(request);

  saveData();
  notify("Nouvelle demande client", name + " — " + guests +
    " personne(s) — " + formatDate(date));

  renderRequests();
  updateDashboard();

  document.getElementById("simulationName").value = "";
  document.getElementById("simulationPhone").value = "";
  document.getElementById("simulationEmail").value = "";
  document.getElementById("simulationGuests").value = "";
  document.getElementById("simulationDate").value = "";
  document.getElementById("simulationNotes").value = "";

  alert("Demande client simulée. Elle est maintenant en attente.");
}

// ==========================================
// TRAITEMENT DES DEMANDES CLIENTS
// ==========================================

function renderRequests() {
  const list = document.getElementById("requestList");
  list.innerHTML = "";

  if (!reservationRequests.length) {
    list.textContent = "Aucune demande reçue.";
    updateDashboard();
    return;
  }

  reservationRequests.forEach(request => {
    const card = document.createElement("div");
    card.className = "card";
    card.style.marginBottom = "15px";

    const title = document.createElement("h3");
    title.textContent = request.name;

    const details = document.createElement("p");
    details.textContent =
      request.guests + " personne(s) — " + formatDate(request.date);

    const contact = document.createElement("p");
    contact.textContent =
      (request.phone || "Téléphone non fourni") + " — " +
      (request.email || "E-mail non fourni");

    const status = document.createElement("p");
    status.textContent = "Statut : " + statusLabel(request.status);

    card.append(title, details, contact, status);

    if (request.notes) {
      const notes = document.createElement("p");
      notes.textContent = "Message : " + request.notes;
      card.appendChild(notes);
    }

    if (request.status === "pending" || request.status === "later") {
      const actions = document.createElement("div");

      const accept = document.createElement("button");
      accept.textContent = "Accepter";
      accept.onclick = () => acceptRequest(request.id);

      const later = document.createElement("button");
      later.textContent = "Traiter plus tard";
      later.onclick = () => postponeRequest(request.id);

      const reject = document.createElement("button");
      reject.textContent = "Refuser";
      reject.onclick = () => rejectRequest(request.id);

      actions.append(accept, later, reject);
      card.appendChild(actions);
    }

    if (request.status === "accepted-unassigned") {
      const assign = document.createElement("button");
      assign.textContent = "Attribuer une table";
      assign.onclick = () => assignRequestTable(request.id);
      card.appendChild(assign);
    }

    list.appendChild(card);
  });

  updateDashboard();
}

function postponeRequest(id) {
  const request = reservationRequests.find(item => item.id === id);
  if (!request) return;

  request.status = "later";
  request.history = request.history || [];
  request.history.unshift({
    action: "Demande mise de côté pour traitement ultérieur.",
    date: new Date().toISOString()
  });

  saveData();
  renderRequests();
  notify("Demande mise de côté", request.name);
}

function acceptRequest(id) {
  const request = reservationRequests.find(item => item.id === id);
  if (!request) return;

  const choice = prompt(
    "Numéro de table à attribuer immédiatement (1 à 20), ou laissez vide pour attribuer plus tard :"
  );

  if (choice === null) return;

  const table = choice.trim();

  if (table && (!/^\d+$/.test(table) || Number(table) < 1 || Number(table) > 20)) {
    alert("Numéro de table invalide.");
    return;
  }

  const error = validateBooking(request.guests, request.date, table);

  if (error) {
    alert(error);
    return;
  }

  const reservation = {
    id: makeId(),
    requestId: request.id,
    name: request.name,
    phone: request.phone,
    email: request.email,
    guests: request.guests,
    date: request.date,
    table,
    notes: request.notes,
    status: table ? "confirmed" : "unassigned",
    source: "website",
    history: []
  };

  addHistory(reservation, "Demande client acceptée.");
  reservationsData.push(reservation);

  request.status = table ? "accepted" : "accepted-unassigned";
  request.reservationId = reservation.id;
  request.history = request.history || [];
  request.history.unshift({
    action: "Demande acceptée.",
    date: new Date().toISOString()
  });

  recordMessage(
    "E-mail simulé",
    request.email || request.phone || request.name,
    "Confirmation de réservation",
    "Votre réservation est acceptée pour " + formatDate(request.date) +
    ". Nombre de personnes : " + request.guests +
    ". Table : " + (table || "à attribuer") + "."
  );

  saveData();
  renderRequests();
  renderReservations();
  updateDashboard();

  notify("Demande acceptée", request.name);
  alert("Demande acceptée. Confirmation simulée enregistrée.");
}

function assignRequestTable(id) {
  const request = reservationRequests.find(item => item.id === id);
  if (!request || !request.reservationId) return;

  const reservation = reservationsData.find(
    item => item.id === request.reservationId
  );

  if (!reservation) return;

  const table = prompt("Numéro de la table à attribuer (1 à 20) :");
  if (table === null) return;

  if (!/^\d+$/.test(table) || Number(table) < 1 || Number(table) > 20) {
    alert("Numéro de table invalide.");
    return;
  }

  const error = validateBooking(
    reservation.guests,
    reservation.date,
    table,
    reservation.id
  );

  if (error) {
    alert(error);
    return;
  }

  reservation.table = table;
  reservation.status = "confirmed";
  addHistory(reservation, "Table " + table + " attribuée.");

  request.status = "accepted";
  saveData();

  recordMessage(
    "E-mail simulé",
    reservation.email || reservation.phone || reservation.name,
    "Table attribuée",
    "Votre réservation est confirmée. Votre table : " + table + "."
  );

  renderRequests();
  renderReservations();
  notify("Table attribuée", reservation.name + " — Table " + table);
}

function rejectRequest(id) {
  const request = reservationRequests.find(item => item.id === id);
  if (!request) return;

  if (!confirm("Refuser cette demande de réservation ?")) return;

  request.status = "rejected";
  request.history = request.history || [];
  request.history.unshift({
    action: "Demande refusée.",
    date: new Date().toISOString()
  });

  const body =
    "Bonjour " + request.name + ",\n\n" +
    "Désolé, nous ne sommes pas en capacité d'accepter cette réservation.\n\n" +
    "Pour toute question, vous pouvez contacter le restaurant :\n" +
    "Téléphone : [Numéro du restaurant]\n" +
    "E-mail : [Adresse e-mail du restaurant]\n\n" +
    "Cordialement,\nL'équipe du restaurant";

  recordMessage(
    request.email ? "E-mail simulé" : "SMS à préparer",
    request.email || request.phone || request.name,
    "Concernant votre demande de réservation",
    body
  );

  saveData();
  renderRequests();
  notify("Demande refusée", request.name);
  alert("Demande refusée. Le message de refus a été simulé et enregistré.");
}

// ==========================================
// LISTE ET MODIFICATION DES RESERVATIONS
// ==========================================

function renderReservations() {
  const list = document.getElementById("reservationList");
  list.innerHTML = "";

  if (!reservationsData.length) {
    list.textContent = "Aucune réservation confirmée.";
    return;
  }

  const sorted = [...reservationsData].sort(
    (a, b) => a.date.localeCompare(b.date)
  );

  sorted.forEach(reservation => {
    const card = document.createElement("div");
    card.className = "card";
    card.style.marginBottom = "15px";

    const title = document.createElement("h3");
    title.textContent = reservation.name;

    const details = document.createElement("p");
    details.textContent =
      reservation.guests + " personne(s) — " +
      formatDate(reservation.date) + " — " +
      (reservation.table ? "Table " + reservation.table : "Table à attribuer");

    const status = document.createElement("p");
    status.textContent = statusLabel(reservation.status);

    const edit = document.createElement("button");
    edit.textContent = "Modifier";
    edit.onclick = () => openReservationEdit(reservation.id);

    const history = document.createElement("button");
    history.textContent = "Historique";
    history.onclick = () => showReservationHistory(reservation.id);

    const cancel = document.createElement("button");
    cancel.textContent = "Annuler";
    cancel.onclick = () => cancelReservation(reservation.id);

    card.append(title, details, status, edit, history, cancel);
    list.appendChild(card);
  });
}

function openReservationEdit(id) {
  const reservation = reservationsData.find(item => item.id === id);
  if (!reservation) return;

  editingReservationId = id;

  document.getElementById("editReservationName").value = reservation.name;
  document.getElementById("editReservationPhone").value = reservation.phone || "";
  document.getElementById("editReservationEmail").value = reservation.email || "";
  document.getElementById("editReservationGuests").value = reservation.guests;
  document.getElementById("editReservationDate").value = reservation.date;
  document.getElementById("editReservationNotes").value = reservation.notes || "";

  populateTableSelect(
  document.getElementById("editReservationTable"),
  reservation.guests,
  reservation.date,
  reservation.table,
  reservation.id
);

  const panel = document.getElementById("editReservationPanel");
  panel.hidden = false;
  panel.scrollIntoView({ behavior: "smooth" });
}

function closeReservationEdit() {
  document.getElementById("editReservationPanel").hidden = true;
  editingReservationId = null;
}

function saveReservationEdit() {
  const reservation = reservationsData.find(
    item => item.id === editingReservationId
  );

  if (!reservation) return;

  const name = document.getElementById("editReservationName").value.trim();
  const phone = document.getElementById("editReservationPhone").value.trim();
  const email = document.getElementById("editReservationEmail").value.trim();
  const guests = Number(document.getElementById("editReservationGuests").value);
  const date = document.getElementById("editReservationDate").value;
  const table = document.getElementById("editReservationTable").value;
  const notes = document.getElementById("editReservationNotes").value.trim();

  if (!name) {
    alert("Le nom du client est obligatoire.");
    return;
  }

  const error = validateBooking(guests, date, table, reservation.id);

  if (error) {
    alert(error);
    return;
  }

  const changes = [];

  if (reservation.name !== name) changes.push("Nom modifié");
  if (Number(reservation.guests) !== guests) changes.push("Nombre de personnes : " + guests);
  if (reservation.date !== date) changes.push("Nouvelle date et heure : " + formatDate(date));
  if (String(reservation.table || "") !== table) {
    changes.push("Nouvelle table : " + (table || "à attribuer"));
  }

  Object.assign(reservation, {
    name,
    phone,
    email,
    guests,
    date,
    table,
    notes,
    status: table ? "confirmed" : "unassigned"
  });

  if (changes.length) {
    addHistory(reservation, changes.join(" ; "));

    if (reservation.source === "website") {
      recordMessage(
        email ? "E-mail simulé" : "SMS à préparer",
        email || phone || name,
        "Modification de votre réservation",
        "Votre réservation a été modifiée :\n" + changes.join("\n")
      );
    }

    notify("Réservation modifiée", name + " — " + changes.join(", "));
  } else {
    addHistory(reservation, "Informations vérifiées sans changement.");
  }

  saveData();
  closeReservationEdit();
  renderReservations();
  updateAllTableSelects();

  alert("Réservation mise à jour.");
}

function showReservationHistory(id) {
  const reservation = reservationsData.find(item => item.id === id);
  if (!reservation) return;

  const history = reservation.history || [];

  alert(
    "Historique de " + reservation.name + " :\n\n" +
    (history.length
      ? history.map(item =>
          formatDate(item.date) + " — " + item.action
        ).join("\n")
      : "Aucun historique.")
  );
}

function cancelReservation(id) {
  const index = reservationsData.findIndex(item => item.id === id);
  if (index < 0) return;

  const reservation = reservationsData[index];

  if (!confirm("Annuler la réservation de " + reservation.name + " ?")) {
    return;
  }

  reservationsData.splice(index, 1);

  if (reservation.source === "website") {
    recordMessage(
      reservation.email ? "E-mail simulé" : "SMS à préparer",
      reservation.email || reservation.phone || reservation.name,
      "Annulation de réservation",
      "Votre réservation a été annulée. Pour toute question, contactez le restaurant."
    );
  }

  saveData();
  renderReservations();
  updateDashboard();
  notify("Réservation annulée", reservation.name);
}

// ==========================================
// NOTIFICATIONS
// ==========================================

function renderNotifications() {
  const list = document.getElementById("notificationList");
  const count = document.getElementById("notificationCount");

  list.innerHTML = "";

  const unread = notificationsData.filter(item => !item.read).length;

  count.textContent = unread;
  count.hidden = unread === 0;

  if (!notificationsData.length) {
    list.textContent = "Aucune notification pour le moment.";
    return;
  }

  notificationsData.forEach(notification => {
    const item = document.createElement("div");
    item.className = "notification-item";

    if (!notification.read) item.classList.add("unread");

    const title = document.createElement("strong");
    title.textContent = notification.title;

    const message = document.createElement("p");
    message.textContent = notification.message;

    const date = document.createElement("small");
    date.textContent = formatDate(notification.date);

    const button = document.createElement("button");
    button.textContent = notification.read ? "Lue" : "Marquer comme lue";
    button.disabled = notification.read;

    button.onclick = () => {
      notification.read = true;
      saveData();
      renderNotifications();
    };

    item.append(title, message, date, button);
    list.appendChild(item);
  });
}

function toggleNotifications() {
  const panel = document.getElementById("notificationPanel");
  panel.hidden = !panel.hidden;

  if (!panel.hidden) renderNotifications();
}

function markAllNotificationsRead() {
  notificationsData.forEach(item => item.read = true);
  saveData();
  renderNotifications();
}

function clearNotifications() {
  if (!confirm("Effacer toutes les notifications ?")) return;

  notificationsData = [];
  saveData();
  renderNotifications();
}

// ==========================================
// MESSAGES SIMULES
// ==========================================

function renderMessages() {
  const list = document.getElementById("messageList");
  list.innerHTML = "";

  if (!messagesData.length) {
    list.textContent = "Aucun message enregistré.";
    return;
  }

  messagesData.forEach(message => {
    const card = document.createElement("div");
    card.className = "card";
    card.style.marginBottom = "12px";

    const title = document.createElement("h3");
    title.textContent = message.subject;

    const recipient = document.createElement("p");
    recipient.textContent = "Destinataire : " + message.recipient;

    const type = document.createElement("p");
    type.textContent = message.type + " — Envoi simulé";

    const body = document.createElement("pre");
    body.textContent = message.body;
    body.style.whiteSpace = "pre-wrap";

    const date = document.createElement("small");
    date.textContent = formatDate(message.date);

    card.append(title, recipient, type, body, date);
    list.appendChild(card);
  });
}

// ==========================================
// REINITIALISATION
// ==========================================

function resetAtlas() {
  if (!confirm(
    "ATTENTION : toutes les commandes, réservations, demandes, notifications et messages seront supprimés. Continuer ?"
  )) return;

  ordersData = [];
  tablesData = Array(20).fill(false);
  tableCapacitiesData = Array(20).fill(4);
  reservationsData = [];
  reservationRequests = [];
  weeklyData = defaultWeek();
  exceptionsData = {};
  notificationsData = [];
  messagesData = [];

  saveData();

  renderOrders();
  initializeTables();
  renderTableCapacities();
  renderReservations();
  renderRequests();
  renderWeeklyPlanning();
  renderExceptionList();
  renderNotifications();
  renderMessages();
  updateDashboard();

  alert("Atlas a été réinitialisé.");
}

// ==========================================
// DEMARRAGE
// ==========================================

document.addEventListener("DOMContentLoaded", function() {
  loadData();

  initializeTables();
  renderTableCapacities();
  renderOrders();
  renderReservations();
  renderRequests();
  renderWeeklyPlanning();
  renderExceptionList();
  renderExceptionServices();
  renderNotifications();
  renderMessages();
  updateDashboard();

  document.getElementById("staffReservationGuests")
    .addEventListener("input", updateAllTableSelects);

  document.getElementById("staffReservationDate")
    .addEventListener("change", updateAllTableSelects);

  document.getElementById("editReservationGuests")
    .addEventListener("input", updateAllTableSelects);

  document.getElementById("editReservationDate")
    .addEventListener("change", updateAllTableSelects);

  document.getElementById("exceptionType")
    .addEventListener("change", renderExceptionServices);
});
