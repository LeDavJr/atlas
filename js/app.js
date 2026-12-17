
// ==========================================
// ATLAS - APPLICATION PRINCIPALE
// ==========================================

let ordersData = [];
let tablesData = Array(20).fill(false);
let tableCapacitiesData = Array(20).fill(4);
let reservationsData = [];
let weeklyData = {};
let exceptionsData = {};
let notificationsData = [];

const STORAGE_KEY = "atlasDataV1";

const DAYS = [
  "Lundi", "Mardi", "Mercredi", "Jeudi",
  "Vendredi", "Samedi", "Dimanche"
];

// ==========================================
// DONNEES PAR DEFAUT
// ==========================================

function emptyDay() {
  return {
    lunch: { enabled: false, start: "11:30", end: "14:30" },
    dinner: { enabled: false, start: "18:30", end: "23:00" }
  };
}

function defaultWeek() {
  const week = {};

  DAYS.forEach((day, index) => {
    week[index] = emptyDay();
  });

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
    weekly: weeklyData,
    exceptions: exceptionsData,
    notifications: notificationsData
  }));
}

function loadData() {
  try {
    const saved = JSON.parse(
      localStorage.getItem(STORAGE_KEY) || "{}"
    );

    if (Array.isArray(saved.orders)) {
      ordersData = saved.orders;
    }

    if (Array.isArray(saved.tables) && saved.tables.length === 20) {
      tablesData = saved.tables.map(Boolean);
    }

    if (
      Array.isArray(saved.capacities) &&
      saved.capacities.length === 20
    ) {
      tableCapacitiesData = saved.capacities.map(value => {
        const capacity = Number(value);

        return Number.isInteger(capacity) &&
          capacity >= 1 && capacity <= 30
          ? capacity
          : 4;
      });
    }

    if (Array.isArray(saved.reservations)) {
      reservationsData = saved.reservations;
    }

    if (Array.isArray(saved.notifications)) {
      notificationsData = saved.notifications;
    }

    weeklyData = saved.weekly || defaultWeek();
    exceptionsData = saved.exceptions || {};

    for (let i = 0; i < 7; i++) {
      if (!weeklyData[i]) weeklyData[i] = emptyDay();

      if (!weeklyData[i].lunch) {
        weeklyData[i].lunch = emptyDay().lunch;
      }

      if (!weeklyData[i].dinner) {
        weeklyData[i].dinner = emptyDay().dinner;
      }
    }

  } catch (error) {
    console.error("Erreur de chargement :", error);
    weeklyData = defaultWeek();
  }
}

// ==========================================
// TABLEAU DE BORD
// ==========================================

function updateDashboard() {
  const revenue = ordersData.reduce(
    (total, order) => total + Number(order.price || 0),
    0
  );

  const occupied = tablesData.filter(Boolean).length;

  document.getElementById("revenue").textContent =
    revenue.toFixed(2) + " €";

  document.getElementById("orders").textContent =
    ordersData.length;

  document.getElementById("tables").textContent =
    occupied + " / 20";
}

// ==========================================
// NAVIGATION
// ==========================================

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
// CAPACITE DES TABLES
// ==========================================

function renderTableCapacities() {
  const container = document.getElementById("tableCapacityList");

  if (!container) return;

  container.innerHTML = "";

  for (let i = 0; i < 20; i++) {
    const row = document.createElement("div");

    row.style.display = "flex";
    row.style.alignItems = "center";
    row.style.justifyContent = "space-between";
    row.style.gap = "10px";
    row.style.padding = "10px 0";
    row.style.borderBottom = "1px solid #eee";

    const label = document.createElement("strong");
    label.textContent = "Table " + (i + 1);

    const input = document.createElement("input");
    input.type = "number";
    input.min = "1";
    input.max = "30";
    input.step = "1";
    input.value = tableCapacitiesData[i];
    input.style.width = "85px";

    input.addEventListener("change", () => {
      const capacity = Number(input.value);

      if (
        !Number.isInteger(capacity) ||
        capacity < 1 ||
        capacity > 30
      ) {
        alert("Choisissez une capacité entre 1 et 30 personnes.");
        input.value = tableCapacitiesData[i];
        return;
      }

      tableCapacitiesData[i] = capacity;

      saveData();
      initializeTables();
      updateTableChoices();
    });

    const suffix = document.createElement("span");
    suffix.textContent = "personnes max.";

    row.append(label, input, suffix);
    container.appendChild(row);
  }
}

// ==========================================
// GESTION DES TABLES
// ==========================================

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

// ==========================================
// NOTIFICATIONS
// ==========================================

function addNotification(title, message, reservationIndex = null) {
  notificationsData.unshift({
    id: Date.now() + Math.random(),
    title,
    message,
    date: new Date().toISOString(),
    read: false,
    reservationIndex
  });

  saveData();
  renderNotifications();
}

function renderNotifications() {
  const list = document.getElementById("notificationList");
  const count = document.getElementById("notificationCount");

  if (!list || !count) return;

  list.innerHTML = "";

  const unread = notificationsData.filter(
    notification => !notification.read
  ).length;

  count.textContent = unread;
  count.hidden = unread === 0;

  if (!notificationsData.length) {
    list.textContent = "Aucune notification pour le moment.";
    return;
  }

  notificationsData.forEach(notification => {
    const item = document.createElement("div");
    item.className = "notification-item";

    if (!notification.read) {
      item.classList.add("unread");
    }

    const title = document.createElement("strong");
    title.textContent = notification.title;

    const message = document.createElement("p");
    message.textContent = notification.message;

    const date = document.createElement("small");
    date.textContent = new Date(notification.date)
      .toLocaleString("fr-FR");

    const button = document.createElement("button");
    button.textContent = notification.read
      ? "Déjà lue"
      : "Marquer comme lue";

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

  if (!panel) return;

  panel.hidden = !panel.hidden;

  if (!panel.hidden) {
    renderNotifications();
  }
}

function markAllNotificationsRead() {
  notificationsData.forEach(notification => {
    notification.read = true;
  });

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
// PLANNING HEBDOMADAIRE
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

      <div>
        <label>
          <input type="checkbox" data-day="${index}"
            data-service="lunch" data-field="enabled"
            ${data.lunch.enabled ? "checked" : ""}>
          Service du midi
        </label>

        <div>
          <input type="time" data-day="${index}"
            data-service="lunch" data-field="start"
            value="${data.lunch.start}">
          à
          <input type="time" data-day="${index}"
            data-service="lunch" data-field="end"
            value="${data.lunch.end}">
        </div>
      </div>

      <div style="margin-top:10px">
        <label>
          <input type="checkbox" data-day="${index}"
            data-service="dinner" data-field="enabled"
            ${data.dinner.enabled ? "checked" : ""}>
          Service du soir
        </label>

        <div>
          <input type="time" data-day="${index}"
            data-service="dinner" data-field="start"
            value="${data.dinner.start}">
          à
          <input type="time" data-day="${index}"
            data-service="dinner" data-field="end"
            value="${data.dinner.end}">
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
          ? input.value
          : weeklyData[day][service].start;

        const end = field === "end"
          ? input.value
          : weeklyData[day][service].end;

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

// ==========================================
// EXCEPTIONS DE CALENDRIER
// ==========================================

function renderExceptionServices() {
  const container = document.getElementById("exceptionServices");
  const type = document.getElementById("exceptionType").value;

  container.innerHTML = "";

  if (type !== "custom") return;

  const day = emptyDay();

  container.innerHTML = `
    <div style="margin-top:15px">
      <h4>Service du midi</h4>
      <label>
        <input type="checkbox" id="exLunchEnabled">
        Activé
      </label>
      <input type="time" id="exLunchStart" value="${day.lunch.start}">
      <input type="time" id="exLunchEnd" value="${day.lunch.end}">
    </div>

    <div style="margin-top:15px">
      <h4>Service du soir</h4>
      <label>
        <input type="checkbox" id="exDinnerEnabled">
        Activé
      </label>
      <input type="time" id="exDinnerStart" value="${day.dinner.start}">
      <input type="time" id="exDinnerEnd" value="${day.dinner.end}">
    </div>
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
      alert("Vérifiez les horaires des services.");
      return;
    }

    exceptionsData[date] = {
      type: "custom",
      services: { lunch, dinner }
    };
  }

  saveData();
  renderExceptionList();
  renderReservations();
  updateTableChoices();

  alert("Exception enregistrée.");
}

function renderExceptionList() {
  const container = document.getElementById("exceptionList");
  container.innerHTML = "<h3>Exceptions enregistrées</h3>";

  Object.keys(exceptionsData).sort().forEach(date => {
    const entry = exceptionsData[date];
    const row = document.createElement("div");

    row.style.padding = "8px 0";

    const text = document.createElement("span");

    text.textContent = date + " : " +
      (entry.type === "closed"
        ? "Fermé"
        : entry.type === "open"
          ? "Horaires habituels"
          : "Horaires personnalisés");

    const button = document.createElement("button");
    button.textContent = "Supprimer";

    button.onclick = () => {
      if (!confirm("Supprimer cette exception ?")) return;

      delete exceptionsData[date];

      saveData();
      renderExceptionList();
      renderReservations();
      updateTableChoices();
    };

    row.append(text, button);
    container.appendChild(row);
  });
}

function getServicesForDate(dateString) {
  const exception = exceptionsData[dateString];

  if (exception) {
    if (exception.type === "closed") return [];

    if (exception.type === "custom") {
      return Object.values(exception.services)
        .filter(service => service.enabled);
    }
  }

  const date = new Date(dateString + "T12:00:00");
  const dayIndex = (date.getDay() + 6) % 7;
  const day = weeklyData[dayIndex] || emptyDay();

  return [day.lunch, day.dinner]
    .filter(service => service.enabled);
}

function isWithinService(dateString) {
  const date = new Date(dateString);
  const time = date.toTimeString().slice(0, 5);

  return getServicesForDate(dateString.slice(0, 10))
    .some(service =>
      time >= service.start && time < service.end
    );
}

// ==========================================
// DISPONIBILITE DES TABLES
// ==========================================

function reservationInterval(dateString) {
  const center = new Date(dateString).getTime();

  return {
    start: center - 90 * 60 * 1000,
    end: center + 90 * 60 * 1000
  };
}

function isTableAvailable(tableNumber, dateString, ignoredIndex = -1) {
  const requested = reservationInterval(dateString);

  return !reservationsData.some((reservation, index) => {
    if (index === ignoredIndex) return false;

    if (
      Number(reservation.table) !== Number(tableNumber)
    ) return false;

    const existing = reservationInterval(reservation.date);

    return requested.start < existing.end &&
      requested.end > existing.start;
  });
}

// ==========================================
// CHOIX DES TABLES EN RESERVATION
// ==========================================

function updateTableChoices() {
  const select = document.getElementById("reservationTable");
  const date = document.getElementById("reservationDate").value;
  const guests = Number(
    document.getElementById("reservationGuests").value
  );

  const previous = select.value;

  select.innerHTML =
    '<option value="">Aucune table attribuée</option>';

  for (let i = 1; i <= 20; i++) {
    const option = document.createElement("option");
    const capacity = tableCapacitiesData[i - 1];

    option.value = i;
    option.textContent =
      "Table " + i + " — " + capacity + " places";

    if (guests && guests > capacity) {
      option.disabled = true;
      option.textContent += " — Capacité insuffisante";

    } else if (date && !isTableAvailable(i, date)) {
      option.disabled = true;
      option.textContent += " — Indisponible";
    }

    select.appendChild(option);
  }

  if (
    previous &&
    [...select.options].some(option =>
      option.value === previous && !option.disabled
    )
  ) {
    select.value = previous;
  } else {
    select.value = "";
  }

  const message = document.getElementById(
    "reservationAvailability"
  );

  if (!date) {
    message.textContent =
      "Choisissez une date pour voir les tables disponibles.";

  } else if (!guests || guests < 1) {
    message.textContent =
      "Indiquez le nombre de personnes pour filtrer les tables.";

  } else {
    const available = Array.from(
      { length: 20 },
      (_, i) => i + 1
    ).filter(number =>
      tableCapacitiesData[number - 1] >= guests &&
      isTableAvailable(number, date)
    );

    message.textContent =
      available.length +
      " table(s) adaptée(s) et disponible(s) pour " +
      guests + " personne(s).";
  }
}

// ==========================================
// RESERVATIONS
// ==========================================

function renderReservations() {
  const list = document.getElementById("reservationList");
  list.innerHTML = "";

  if (!reservationsData.length) {
    list.textContent = "Aucune réservation enregistrée.";
    return;
  }

  const sorted = reservationsData
    .map((reservation, index) => ({
      ...reservation,
      index
    }))
    .sort((a, b) => a.date.localeCompare(b.date));

  sorted.forEach(reservation => {
    const item = document.createElement("div");

    item.style.padding = "12px";
    item.style.borderBottom = "1px solid #eee";

    const details = document.createElement("p");

    details.textContent =
      reservation.name + " — " +
      reservation.guests + " personne(s) — " +
      new Date(reservation.date).toLocaleString("fr-FR") +
      (reservation.table
        ? " — Table " + reservation.table
        : " — Sans table");

    const button = document.createElement("button");
    button.textContent = "Annuler";

    button.onclick = () =>
      deleteReservation(reservation.index);

    item.append(details, button);
    list.appendChild(item);
  });
}

function addReservation() {
  const name = document.getElementById("reservationName")
    .value.trim();

  const guests = Number(
    document.getElementById("reservationGuests").value
  );

  const date = document.getElementById("reservationDate").value;
  const table = document.getElementById("reservationTable").value;

  if (
    !name ||
    !Number.isInteger(guests) ||
    guests < 1 ||
    !date
  ) {
    alert("Veuillez remplir correctement les champs.");
    return;
  }

  if (new Date(date).getTime() <= Date.now()) {
    alert("La réservation doit être dans le futur.");
    return;
  }

  if (!isWithinService(date)) {
    alert("Cette heure est en dehors des horaires du restaurant.");
    return;
  }

  if (table) {
    const tableIndex = Number(table) - 1;

    if (
      !Number.isInteger(tableIndex) ||
      tableIndex < 0 ||
      tableIndex >= 20
    ) {
      alert("Table invalide.");
      return;
    }

    if (guests > tableCapacitiesData[tableIndex]) {
      alert("Cette table ne peut pas accueillir autant de personnes.");
      updateTableChoices();
      return;
    }

    if (!isTableAvailable(table, date)) {
      alert("Cette table est déjà réservée sur ce créneau.");
      updateTableChoices();
      return;
    }
  }

  reservationsData.push({
    name,
    guests,
    date,
    table
  });

  const message =
    name + " — " + guests + " personne(s) — " +
    new Date(date).toLocaleString("fr-FR") +
    (table ? " — Table " + table : " — Sans table");

  addNotification("Nouvelle réservation", message);

  saveData();
  renderReservations();
  updateTableChoices();

  document.getElementById("reservationName").value = "";
  document.getElementById("reservationGuests").value = "";
  document.getElementById("reservationDate").value = "";
  document.getElementById("reservationTable").value = "";

  updateTableChoices();
}

function deleteReservation(index) {
  if (!confirm("Voulez-vous annuler cette réservation ?")) {
    return;
  }

  const reservation = reservationsData[index];

  if (reservation) {
    addNotification(
      "Réservation annulée",
      reservation.name + " — " +
      reservation.guests + " personne(s)"
    );
  }

  reservationsData.splice(index, 1);

  saveData();
  renderReservations();
  updateTableChoices();
}

// ==========================================
// REINITIALISATION
// ==========================================

function resetAtlas() {
  if (!confirm(
    "ATTENTION : toutes les commandes, réservations et notifications seront supprimées, les tables libérées, les capacités remises à 4 et les horaires remis à zéro. Continuer ?"
  )) return;

  ordersData = [];
  tablesData = Array(20).fill(false);
  tableCapacitiesData = Array(20).fill(4);
  reservationsData = [];
  weeklyData = defaultWeek();
  exceptionsData = {};
  notificationsData = [];

  saveData();

  renderOrders();
  initializeTables();
  renderTableCapacities();
  renderReservations();
  renderWeeklyPlanning();
  renderExceptionList();
  renderNotifications();
  updateTableChoices();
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
  renderWeeklyPlanning();
  renderExceptionList();
  renderExceptionServices();
  renderNotifications();
  updateTableChoices();
  updateDashboard();

  document.getElementById("reservationDate")
    .addEventListener("change", updateTableChoices);

  document.getElementById("reservationGuests")
    .addEventListener("input", updateTableChoices);

  document.getElementById("exceptionType")
    .addEventListener("change", renderExceptionServices);
});
