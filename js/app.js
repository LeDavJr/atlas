
// ==========================================
// ATLAS - APPLICATION PRINCIPALE
// ==========================================

let ordersData = [];
let tablesData = Array(20).fill(false);

const STORAGE_KEY = "atlasDataV1";

// ==========================================
// SAUVEGARDE ET CHARGEMENT
// ==========================================

function saveData() {
  const data = {
    orders: ordersData,
    tables: tablesData
  };

  localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
}

function loadData() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);

    if (saved) {
      const data = JSON.parse(saved);

      if (Array.isArray(data.orders)) {
        ordersData = data.orders;
      }

      if (Array.isArray(data.tables) && data.tables.length === 20) {
        tablesData = data.tables.map(Boolean);
      }
    }
  } catch (error) {
    console.error("Erreur de chargement des données :", error);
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

  ordersData.forEach(order => {
    const item = document.createElement("p");

    item.style.padding = "10px";
    item.style.borderBottom = "1px solid #eee";
    item.textContent =
      order.name + " — " + order.price.toFixed(2) + " €";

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
// DÉMARRAGE DE L'APPLICATION
// ==========================================

document.addEventListener("DOMContentLoaded", function() {
  loadData();
  initializeTables();
  renderOrders();
  updateDashboard();
});
