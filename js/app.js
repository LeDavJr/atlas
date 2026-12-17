
// ==========================================
// ATLAS - APPLICATION PRINCIPALE
// ==========================================

// Données de la session
let revenue = 0;
let orders = 0;
let occupied = 0;

// ==========================================
// NAVIGATION ENTRE LES SECTIONS
// ==========================================

function showSection(id, button) {
  document.querySelectorAll('.section').forEach(section => {
    section.classList.remove('active');
  });

  document.getElementById(id).classList.add('active');

  document.querySelectorAll('nav button').forEach(btn => {
    btn.classList.remove('active');
  });

  button.classList.add('active');
}

// ==========================================
// GESTION DES COMMANDES
// ==========================================

function addOrder() {
  const name = document.getElementById('orderName').value.trim();
  const price = Number(document.getElementById('orderPrice').value);

  if (!name || !Number.isFinite(price) || price <= 0) {
    alert('Veuillez remplir correctement les champs.');
    return;
  }

  revenue += price;
  orders++;

  document.getElementById('revenue').textContent =
    revenue.toFixed(2) + ' €';

  document.getElementById('orders').textContent = orders;

  const orderList = document.getElementById('orderList');

  const order = document.createElement('p');
  order.style.padding = '10px';
  order.style.borderBottom = '1px solid #eee';
  order.textContent = name + ' — ' + price.toFixed(2) + ' €';

  orderList.appendChild(order);

  document.getElementById('orderName').value = '';
  document.getElementById('orderPrice').value = '';
}

// ==========================================
// GESTION DES TABLES
// ==========================================

function initializeTables() {
  const tableList = document.getElementById('tableList');

  for (let i = 1; i <= 20; i++) {
    const button = document.createElement('button');

    button.textContent = 'Table ' + i + ' : Libre';
    button.dataset.occupied = 'false';
    button.style.margin = '4px';

    button.onclick = function() {
      const isOccupied = button.dataset.occupied === 'true';

      button.dataset.occupied = String(!isOccupied);

      if (!isOccupied) {
        occupied++;
      } else {
        occupied--;
      }

      button.textContent =
        'Table ' + i + ' : ' +
        (!isOccupied ? 'Occupée' : 'Libre');

      document.getElementById('tables').textContent =
        occupied + ' / 20';
    };

    tableList.appendChild(button);
  }
}

// ==========================================
// INITIALISATION DE L'APPLICATION
// ==========================================

document.addEventListener('DOMContentLoaded', function() {
  initializeTables();
});
