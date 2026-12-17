// ==========================================
// ATLAS - APPLICATION PRINCIPALE
// ==========================================

let ordersData = [];
let tablesData = Array(20).fill(false);

const STORAGE_KEY = "atlasDataV1";

// ==========================================
// SAUVEGARDE
// ==========================================

function saveData() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({
    orders: ordersData,
    tables: tablesData
  }));
}

function loadData() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);

    if (saved) {
      const data = JSON.parse(saved);

      if (Array.isArray(data.orders)) {
        ordersData = data.orders.filter(order =>
          order &&
          typeof order.name === "string" &&
          Number.isFinite(order.price) &&
          order.price > 0
        );
      }

      if (Array.isArray(data.tables) && data.tables.length === 20) {
        tablesData = data.tables.map(Boolean);
      }
    }
  } catch (error) {
    console.error("Erreur de chargement :", error);
  }
}

// ==========================================
// TABLEAU DE BORD
// ==========================================

function updateDashboard() {
  const revenue = ordersData.reduce(
    (total, order) => total + order.price,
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
  document.querySelectorAll(".section").forEach(section => {
    section.classList.remove("active");
  });

  document.getElementById(id).classList.add("active");

  document.querySelectorAll("nav button").forEach(btn => {
    btn.classList.remove("active");
  });

  button.classList.add("active");
}

// ==========================================
// COMMANDES
// ==========================================

function renderOrders() {
  const orderList = document.getElementById("orderList");
  orderList.innerHTML = "";

  if (ordersData.length === 0) {
    orderList.textContent = "Aucune commande enregistrée.";
    return;
  }

  ordersData.forEach((order, index) => {
    const item = document.createElement("div");

    item.style.display = "flex";
    item.style.justifyContent = "space-between";
    item.style.alignItems = "center";
    item.style.gap = "10px";
    item.style.padding = "10px";
    item.style.borderBottom = "1px solid #eee";

    const details = document.createElement("span");
    details.textContent =
      order.name + " — " + order.price.toFixed(2) + " €";

    const deleteButton = document.createElement("button");
    deleteButton.textContent = "Supprimer";
    deleteButton.style.background = "#fee2e2";
    deleteButton.style.color = "#991b1b";

    deleteButton.onclick = function() {
      deleteOrder(index);
    };

    item.appendChild(details);
    item.appendChild(deleteButton);
    orderList.appendChild(item);
  });
}

function addOrder() {
  const name = document.getElementById("orderName").value.trim();
  const price = Number(document.getElementById("orderPrice").value);

  if (!name || !Number.isFinite(price) || price <= 0) {
    alert("Veuillez remplir correctement les champs.");
    return;
  }

  ordersData.push({
    name: name,
    price: price
  });

  saveData();
  renderOrders();
  updateDashboard();

  document.getElementById("orderName").value = "";
  document.getElementById("orderPrice").value = "";
}

function deleteOrder(index) {
  if (!confirm("Voulez-vous vraiment supprimer cette commande ?")) {
    return;
  }

  ordersData.splice(index, 1);

  saveData();
  renderOrders();
  updateDashboard();
}

// ==========================================
// GESTION DES TABLES
// ==========================================

function initializeTables() {
  const tableList = document.getElementById("tableList");
  tableList.innerHTML = "";

  for (let i = 0; i < 20; i++) {
    const button = document.createElement("button");

    function updateButton() {
      button.textContent =
        "Table " + (i + 1) + " : " +
        (tablesData[i] ? "Occupée" : "Libre");
    }

    button.style.margin = "4px";
    updateButton();

    button.onclick = function() {
      tablesData[i] = !tablesData[i];

      updateButton();
      saveData();
      updateDashboard();
    };

    tableList.appendChild(button);
  }
}

// ==========================================
// RÉINITIALISATION
// ==========================================

function resetAtlas() {
  const confirmed = confirm(
    "ATTENTION : toutes les commandes seront supprimées et les 20 tables libérées. Continuer ?"
  );

  if (!confirmed) {
    return;
  }

  ordersData = [];
  tablesData = Array(20).fill(false);

  saveData();
  renderOrders();
  initializeTables();
  updateDashboard();

  alert("Atlas a été réinitialisé.");
}

// ==========================================
// DÉMARRAGE
// ==========================================

document.addEventListener("DOMContentLoaded", function() {
  loadData();
  initializeTables();
  renderOrders();
  updateDashboard();
});