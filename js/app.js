
// ==========================================
// ATLAS - APPLICATION PRINCIPALE
// ==========================================

let ordersData = [];
let serviceOrdersData = [];
let employeePadSessionsData = { activeTables: [], completedOrders: [], employee: null, updatedAt: "" };
let serviceOrderDraftItems = [];
let tablesData = Array(20).fill(false);
let tableCapacitiesData = Array(20).fill(4);
let reservationsData = [];
let reservationRequests = [];
let weeklyData = {};
let exceptionsData = {};
let notificationsData = [];
let messagesData = [];
let employeesData = [];
let employeeInvitationsData = {};
let employeeSchedulesData = {};
let employeePinHashesData = {};
let employeeTimeEntriesData = [];
let employeeTimePeriodsData = [];
let employeeTimePeriodStartedAtData = new Date().toISOString();
let pointageProcessing = false;
let employeeScheduleExpandedId = null;
let editingReservationId = null;
let restaurantPhoneData = "";
let managerPinHashData = "";
let stockAreasData = defaultStockAreas();
let stockCategoriesData = [];
let stockProductsData = [];
let stockMovementsData = [];
let productionScreensData = [];
let stockMenusData = [];
let optionGroupsData = [];
let optionGroupsMenuOpen = false;
let expandedOptionGroupId = null;
let stockActiveArea = "salle";
let stockActiveCategoryId = "all";
let expandedStockCategoryIds = new Set();
let editingStockProductId = null;
let floorPlansData = { interior: [], terrace: [] };
let floorPlanRoomsData = [
  { id: "interior", name: "Intérieur", kind: "interior" },
  { id: "terrace", name: "Terrasse", kind: "terrace" }
];
let floorPlanConfiguredData = false;
let floorPlanTableStatesData = {};
let floorPlanArea = "interior";
let floorPlanTool = "select";
let floorPlanSelectedItemId = null;
let floorPlanPendingTable = null;
let floorPlanInteractionData = null;
let floorPlanDraftData = null;
let floorPlanEditorOpen = false;
let floorPlanWorkingData = null;
let floorPlanWorkingRoomsData = null;
let floorPlanWorkingTableStatesData = null;

const STORAGE_KEY = "atlasDataV1";
const ADMIN_TABLE_OWNER_ID = "atlas-manager";
const ATLAS_THEME_KEY = "atlasTheme";

const DAYS = [
  "Lundi", "Mardi", "Mercredi", "Jeudi",
  "Vendredi", "Samedi", "Dimanche"
];

function makeId() {
  return Date.now().toString(36) +
    Math.random().toString(36).slice(2, 8);
}


function defaultStockCategories() {
  const categories = [
    ["salle", "Softs"], ["salle", "Alcools"], ["salle", "Sirops"],
    ["salle", "Bières"], ["salle", "Eaux"], ["salle", "Vins rosés"],
    ["salle", "Vins rouges"], ["salle", "Vins blancs"],
    ["salle", "Champagnes & effervescents"], ["salle", "Cafés & thés"],
    ["cuisine", "Fruits & légumes"], ["cuisine", "Viandes"],
    ["cuisine", "Poissons & fruits de mer"], ["cuisine", "Produits laitiers"],
    ["cuisine", "Fromages"], ["cuisine", "Épicerie sèche"],
    ["cuisine", "Féculents"], ["cuisine", "Surgelés"],
    ["cuisine", "Boulangerie"], ["cuisine", "Huiles & condiments"],
    ["cuisine", "Épices & aromates"], ["dessert", "Dessert"],
    ["mini-moi", "Mini Moi"]
  ];
  return categories.map(([area, name], index) => ({ id: "stock-default-" + index, area, name }));
}
function defaultStockAreas() {
  return [
    { id: "salle", name: "Bar" },
    { id: "cuisine", name: "Cuisine" },
    { id: "dessert", name: "Dessert" },
    { id: "mini-moi", name: "Mini Moi" }
  ];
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

function saveData(stockReason = "ajustement", stockDetails = null) {
  try {
    let previous={};
    try{previous=JSON.parse(localStorage.getItem(STORAGE_KEY)||"{}")||{};}catch(error){}
    stockMovementsData = Array.isArray(previous.stockMovements) ? previous.stockMovements : stockMovementsData;
    const previousStock = new Map((Array.isArray(previous.stockProducts) ? previous.stockProducts : []).filter(item=>item&&item.id).map(item=>[String(item.id),item]));
    const movementAt = new Date().toISOString();
    const stockChanges = [];
    stockProductsData.forEach(product=>{
      const before = previousStock.get(String(product.id));
      if(!before) return;
      const delta = Number(product.quantity||0)-Number(before.quantity||0);
      if(!Number.isFinite(delta)||Math.abs(delta)<0.0000001) return;
      // Horodate toutes les variations de quantité, quelle que soit l'écran
      // Admin à l'origine de l'ajustement, livraison, perte ou correction.
      product.updatedAt=movementAt;
      const lossDetails=stockDetails?.loss===true?stockDetails:null;
      const lossCost=lossDetails?.costsByProductId&&Object.prototype.hasOwnProperty.call(lossDetails.costsByProductId,String(product.id))?lossDetails.costsByProductId[String(product.id)]:null;
      stockChanges.push({id:"stock-movement-"+makeId(),productId:String(product.id),productName:String(product.name||before.name||"Article"),quantityChange:Number(delta.toFixed(3)),unit:String(product.unit||before.unit||"unité"),reason:String(stockReason||"ajustement"),createdAt:movementAt,employeeName:"Administration",source:"admin",...(lossDetails?{amountCents:lossCost,lossComment:String(lossDetails.comment||""),declaredProductId:String(lossDetails.productId||product.id),declaredProductName:String(lossDetails.productName||product.name||"Article"),lossReason:String(lossDetails.reason||"autre")}: {})});
    });
    if(stockChanges.length) stockMovementsData=[...stockMovementsData,...stockChanges].slice(-5000);
    const payload={
      ...previous,
      orders: ordersData,
      serviceOrders: serviceOrdersData,
      employeePadSessions: employeePadSessionsData,
      tables: tablesData,
      capacities: tableCapacitiesData,
      reservations: reservationsData,
      requests: reservationRequests,
      weekly: weeklyData,
      exceptions: exceptionsData,
      notifications: notificationsData,
      messages: messagesData,
      employees: employeesData,
      employeeInvitations: employeeInvitationsData,
      employeeSchedules: employeeSchedulesData,
      employeePinHashes: employeePinHashesData,
      employeeTimeEntries: employeeTimeEntriesData,
      employeeTimePeriods: employeeTimePeriodsData,
      employeeTimePeriodStartedAt: employeeTimePeriodStartedAtData,
      restaurantPhone: restaurantPhoneData,
      managerPinHash: managerPinHashData,
      stockAreas: stockAreasData,
      stockCategories: stockCategoriesData,
      stockProducts: stockProductsData,
      stockMovements: stockMovementsData,
      productionScreens: productionScreensData,
      stockMenus: stockMenusData,
      optionGroups: optionGroupsData,
      floorPlans: floorPlansData,
      floorPlanRooms: floorPlanRoomsData,
      floorPlanConfigured: floorPlanConfiguredData,
      floorPlanTableStates: floorPlanTableStatesData
    };
    localStorage.setItem(STORAGE_KEY,JSON.stringify(payload));
    if(window.AtlasCloud?.isReady())window.AtlasCloud.queueSave(payload);
  } catch (error) {
    console.error("Erreur de sauvegarde Atlas :", error);
    alert("Impossible d'enregistrer les données.");
  }
}
function loadData() {
  let shouldPersistDefaultProductionScreens=false;
  try {
    const saved = JSON.parse(
      localStorage.getItem(STORAGE_KEY) || "{}"
    );

    if (Array.isArray(saved.orders)) ordersData = saved.orders;
    if (Array.isArray(saved.serviceOrders)) serviceOrdersData = saved.serviceOrders;
    employeePadSessionsData = saved.employeePadSessions && typeof saved.employeePadSessions === "object"
      ? {
          employee: saved.employeePadSessions.employee || null,
          activeTables: Array.isArray(saved.employeePadSessions.activeTables) ? saved.employeePadSessions.activeTables : [],
          completedOrders: Array.isArray(saved.employeePadSessions.completedOrders) ? saved.employeePadSessions.completedOrders : [],
          updatedAt: saved.employeePadSessions.updatedAt || ""
        }
      : { activeTables: [], completedOrders: [], employee: null, updatedAt: "" };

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

    if (Array.isArray(saved.requests)) reservationRequests = saved.requests;
    if (Array.isArray(saved.notifications)) notificationsData = saved.notifications;
    if (Array.isArray(saved.messages)) messagesData = saved.messages;
    if (Array.isArray(saved.employees)) employeesData = saved.employees;
    employeeInvitationsData = saved.employeeInvitations && typeof saved.employeeInvitations === "object" && !Array.isArray(saved.employeeInvitations)
      ? saved.employeeInvitations
      : {};
    employeeSchedulesData = saved.employeeSchedules && typeof saved.employeeSchedules === "object" && !Array.isArray(saved.employeeSchedules)
      ? saved.employeeSchedules
      : {};
    employeePinHashesData = saved.employeePinHashes && typeof saved.employeePinHashes === "object" && !Array.isArray(saved.employeePinHashes)
      ? saved.employeePinHashes
      : {};
    employeeTimeEntriesData = Array.isArray(saved.employeeTimeEntries) ? saved.employeeTimeEntries : [];
    employeeTimePeriodsData = Array.isArray(saved.employeeTimePeriods) ? saved.employeeTimePeriods : [];
    employeeTimePeriodStartedAtData = typeof saved.employeeTimePeriodStartedAt === "string" ? saved.employeeTimePeriodStartedAt : (employeeTimeEntriesData[0]?.startedAt || new Date().toISOString());
    restaurantPhoneData = typeof saved.restaurantPhone === "string"
      ? saved.restaurantPhone
      : "";
    // Le hash cloud est la source de vérité : un état local ancien ou incomplet ne doit jamais effacer le code déjà chargé.
    if (typeof saved.managerPinHash === "string" && saved.managerPinHash) managerPinHashData = saved.managerPinHash;
    stockAreasData = Array.isArray(saved.stockAreas)
      ? saved.stockAreas.filter(item => item && item.id && item.name)
          .map(item => ({ ...item, id: String(item.id), name: String(item.name).trim(), vatRate: item.vatRate == null || item.vatRate === "" ? null : Number(item.vatRate) }))
          .filter(item => item.name)
      : defaultStockAreas();
    if (!stockAreasData.length) stockAreasData = defaultStockAreas();
    stockCategoriesData = Array.isArray(saved.stockCategories)
      ? saved.stockCategories.filter(item => item && item.id && item.name && item.area)
          .map(item => ({ ...item, area: String(item.area), parentCategoryId: item.parentCategoryId ? String(item.parentCategoryId) : null }))
      : defaultStockCategories();
    stockCategoriesData.forEach(category => {
      if (!stockAreasData.some(area => area.id === category.area)) {
        const labels = { salle: "Bar", cuisine: "Cuisine", dessert: "Dessert", "mini-moi": "Mini Moi" };
        stockAreasData.push({ id: category.area, name: labels[category.area] || category.area });
      }
      if (category.area === "cuisine" && /dessert|pâtisserie|patisserie/i.test(category.name)) {
        category.area = "dessert";
        if (!stockAreasData.some(area => area.id === "dessert")) stockAreasData.push({ id: "dessert", name: "Dessert" });
      }
    });
    if (!stockAreasData.some(area => area.id === stockActiveArea)) stockActiveArea = stockAreasData[0].id;
    stockMovementsData = Array.isArray(saved.stockMovements) ? saved.stockMovements.filter(item=>item&&item.id&&item.productId) : [];
    stockProductsData = Array.isArray(saved.stockProducts)
      ? saved.stockProducts.filter(item =>
          item && item.id && item.categoryId && item.name
        )
      : [];
    shouldPersistDefaultProductionScreens=!Array.isArray(saved.productionScreens);
    productionScreensData = Array.isArray(saved.productionScreens) ? saved.productionScreens.filter(screen => screen && screen.id && screen.name).map(screen => ({id:String(screen.id),name:String(screen.name),categoryIds:Array.isArray(screen.categoryIds)?screen.categoryIds.map(String):[]})) : [];
    if (shouldPersistDefaultProductionScreens) {
      productionScreensData = [{id:"bar",name:"Bar",categoryIds:stockCategoriesData.filter(category=>["salle","bar"].includes(String(category.area).toLowerCase())).map(category=>String(category.id))},{id:"cuisine",name:"Cuisine",categoryIds:stockCategoriesData.filter(category=>!["salle","bar"].includes(String(category.area).toLowerCase())).map(category=>String(category.id))}];
    }
    stockMenusData = Array.isArray(saved.stockMenus) ? saved.stockMenus.filter(menu => menu && menu.id && menu.name).map(menu => ({...menu, steps:Array.isArray(menu.steps)?menu.steps:[]})) : [];
    optionGroupsData = Array.isArray(saved.optionGroups) ? saved.optionGroups.filter(group => group && group.id && group.name).map(group => ({...group, options:Array.isArray(group.options)?group.options.filter(option=>option&&option.id&&option.name):[], required:Boolean(group.required), min:Number.isFinite(Number(group.min))?Math.max(0,Number(group.min)):0, max:group.max===null?null:Math.max(1,Number(group.max)||1)})) : [];
    const savedFloorPlans = saved.floorPlans && typeof saved.floorPlans === "object"
      ? saved.floorPlans : {};
    floorPlansData = {};
    Object.keys(savedFloorPlans).forEach(id => {
      if (Array.isArray(savedFloorPlans[id])) floorPlansData[id] = savedFloorPlans[id];
    });
    if (!Array.isArray(floorPlansData.interior)) floorPlansData.interior = [];
    if (!Array.isArray(floorPlansData.terrace)) floorPlansData.terrace = [];
    const defaultRooms = [
      { id: "interior", name: "Intérieur", kind: "interior" },
      { id: "terrace", name: "Terrasse", kind: "terrace" }
    ];
    floorPlanRoomsData = Array.isArray(saved.floorPlanRooms)
      ? saved.floorPlanRooms.filter(room =>
          room && typeof room.id === "string" && room.id &&
          typeof room.name === "string" && room.name.trim() &&
          Array.isArray(floorPlansData[room.id])
        ).map(room => ({ ...room, name: room.name.trim() }))
      : defaultRooms.filter(room => Array.isArray(floorPlansData[room.id]));
    if (!floorPlanRoomsData.length) floorPlanRoomsData = defaultRooms;
    Object.keys(floorPlansData).forEach(id => {
      if (!floorPlanRoomsData.some(room => room.id === id)) {
        floorPlanRoomsData.push({
          id,
          name: id === "interior" ? "Intérieur" : id === "terrace" ? "Terrasse" : "Salle supplémentaire"
        });
      }
    });
    floorPlanRoomsData.forEach(room => {
      if (!Array.isArray(floorPlansData[room.id])) floorPlansData[room.id] = [];
    });
    floorPlanConfiguredData = Boolean(saved.floorPlanConfigured);
    floorPlanTableStatesData = saved.floorPlanTableStates && typeof saved.floorPlanTableStates === "object"
      ? saved.floorPlanTableStates
      : {};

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
  if(shouldPersistDefaultProductionScreens)saveData();
}

// ==========================================
// OUTILS
// ==========================================

function el(id) {
  return document.getElementById(id);
}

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
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value || "");

  const dateLabel = new Intl.DateTimeFormat("fr-FR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric"
  }).format(date);

  const timeParts = new Intl.DateTimeFormat("fr-FR", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).formatToParts(date);

  const hour = timeParts.find(part => part.type === "hour")?.value || "00";
  const minute = timeParts.find(part => part.type === "minute")?.value || "00";
  return dateLabel + " à " + hour + "h" + minute;
}

function localDateKey(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return year + "-" + month + "-" + day;
}

function localTimeKey(date = new Date()) {
  const hour = String(date.getHours()).padStart(2, "0");
  const minute = String(date.getMinutes()).padStart(2, "0");
  return hour + ":" + minute;
}

function getServiceForDateTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;

  const dayKey = localDateKey(date);
  const timeKey = localTimeKey(date);
  return getServicesForDate(dayKey).find(service =>
    timeKey >= service.start && timeKey < service.end
  ) || null;
}

function isRequestedServiceInProgress(value, now = new Date()) {
  const requestedDate = new Date(value);
  if (Number.isNaN(requestedDate.getTime())) return false;
  if (localDateKey(requestedDate) !== localDateKey(now)) return false;

  const service = getServiceForDateTime(value);
  if (!service) return false;

  const currentTime = localTimeKey(now);
  return currentTime >= service.start && currentTime < service.end;
}

function showRestaurantContactNotice(message) {
  const phone = String(restaurantPhoneData || "").trim();
  const contact = phone
    ? "\n\nTéléphone du restaurant : " + phone
    : "\n\nLe numéro du restaurant n'est pas encore renseigné. Ajoutez-le dans Paramètres > Coordonnées du restaurant.";
  alert(message + contact);
}

function formatTimeOnly(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const parts = new Intl.DateTimeFormat("fr-FR", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).formatToParts(date);
  const hour = parts.find(part => part.type === "hour")?.value || "00";
  const minute = parts.find(part => part.type === "minute")?.value || "00";
  return hour + "h" + minute;
}

function getReservationsForTableService(table, date, ignoredId = null) {
  if (!table || !date) return [];

  const targetDate = new Date(date);
  if (Number.isNaN(targetDate.getTime())) return [];
  const targetDay = localDateKey(targetDate);
  const targetService = getServiceForDateTime(date);
  if (!targetService) return [];

  return reservationsData
    .filter(reservation => {
      if (reservation.id === ignoredId) return false;
      if (reservation.status === "cancelled") return false;
      if (normalizeTableName(reservation.table) !== normalizeTableName(table)) return false;

      const existingDate = new Date(reservation.date);
      if (Number.isNaN(existingDate.getTime())) return false;
      if (localDateKey(existingDate) !== targetDay) return false;

      const existingService = getServiceForDateTime(reservation.date);
      return Boolean(existingService) &&
        existingService.start === targetService.start &&
        existingService.end === targetService.end;
    })
    .sort((a, b) => new Date(a.date) - new Date(b.date));
}

function confirmTableOverbooking(table, date, ignoredId = null) {
  if (!table) return true;

  const existingReservations = getReservationsForTableService(
    table,
    date,
    ignoredId
  );
  if (!existingReservations.length) return true;

  const details = existingReservations.map(reservation =>
    "• " + reservation.name + " à " + formatTimeOnly(reservation.date)
  ).join("\n");

  return confirm(
    "Attention : la table " + table +
    " possède déjà une ou plusieurs réservations sur ce service :\n\n" +
    details +
    "\n\nVoulez-vous quand même confirmer cette réservation ?"
  );
}

function toggleRestaurantDetails() {
  const panel = el("restaurantDetails");
  const button = el("restaurantDetailsToggle");
  const chevron = el("restaurantDetailsChevron");
  if (!panel || !button) return;

  panel.hidden = !panel.hidden;
  button.setAttribute("aria-expanded", String(!panel.hidden));
  if (chevron) chevron.textContent = panel.hidden ? "⌄" : "⌃";
}

function saveRestaurantPhone() {
  const input = el("restaurantPhone");
  if (!input) return;
  restaurantPhoneData = input.value.trim();
  saveData();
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
    arrived: "Arrivé",
    no_show: "Absent",
    later: "À traiter",
    confirmed: "Acceptée",
    unassigned: "Acceptée — Table à attribuer",
    rejected: "Refusée",
    cancelled: "Annulée",
    "accepted-unassigned": "Acceptée — Table à attribuer",
    accepted: "Acceptée"
  };

  return labels[status] || status;
}

// ==========================================
// GESTION DU THEME
// ==========================================

function setAtlasTheme(theme) {
  if (theme !== "dark" && theme !== "light") {
    theme = "dark";
  }

  document.documentElement.setAttribute("data-theme", theme);

  try {
    localStorage.setItem(ATLAS_THEME_KEY, theme);
  } catch (error) {
    console.warn("Impossible de mémoriser le thème.", error);
  }

  const darkButton = el("darkThemeButton");
  const lightButton = el("lightThemeButton");

  if (darkButton) {
    darkButton.classList.toggle("selected", theme === "dark");
    darkButton.setAttribute("aria-pressed", String(theme === "dark"));
  }

  if (lightButton) {
    lightButton.classList.toggle("selected", theme === "light");
    lightButton.setAttribute("aria-pressed", String(theme === "light"));
  }

  const darkCheck = el("darkThemeCheck");
  const lightCheck = el("lightThemeCheck");

  if (darkCheck) darkCheck.hidden = theme !== "dark";
  if (lightCheck) lightCheck.hidden = theme !== "light";

  const themeColor = document.querySelector(
    'meta[name="theme-color"]'
  );

  if (themeColor) {
    themeColor.setAttribute(
      "content",
      theme === "dark" ? "#101522" : "#f3f5f9"
    );
  }
}

function initializeAtlasTheme() {
  let savedTheme = "dark";

  try {
    savedTheme = localStorage.getItem(ATLAS_THEME_KEY) || "dark";
  } catch (error) {
    console.warn("Préférence de thème inaccessible.", error);
  }

  setAtlasTheme(savedTheme);
}

// ==========================================
// TABLEAU DE BORD ET NAVIGATION
// ==========================================

function updateDashboardCovers(){
  const now=new Date();
  const isToday=value=>{
    const date=new Date(value);
    return Number.isFinite(date.getTime())&&date.getFullYear()===now.getFullYear()&&date.getMonth()===now.getMonth()&&date.getDate()===now.getDate();
  };
  const completed=Array.isArray(employeePadSessionsData.completedOrders)?employeePadSessionsData.completedOrders:[];
  const daily=completed.filter(session=>isToday(session.closedAt))
    .reduce((sum,session)=>sum+Math.max(0,Number(session.guests)||0),0);
  if(el("dailyCovers"))el("dailyCovers").textContent=daily.toLocaleString("fr-FR");
  const dailyCard=el("dailyCovers")?.closest(".stat-card");
  if(dailyCard&&!dailyCard.dataset.serviceBreakdownBound){
    dailyCard.dataset.serviceBreakdownBound="true";
    dailyCard.classList.add("dashboard-covers-clickable");
    dailyCard.setAttribute("role","button");dailyCard.setAttribute("tabindex","0");
    dailyCard.setAttribute("aria-label","Afficher les couverts du midi et du soir");
    dailyCard.addEventListener("click",openDailyCoversBreakdown);
    dailyCard.addEventListener("keydown",event=>{if(event.key==="Enter"||event.key===" "){event.preventDefault();openDailyCoversBreakdown();}});
  }

  const openByTable=new Map();
  const addOpen=(name,guests,source)=>{
    const label=String(name||"").trim();
    if(!label)return;
    const key=normalizeTableName(label);
    if(!key)return;
    const count=Math.max(0,Number(guests)||0);
    const previous=openByTable.get(key);
    if(!previous)openByTable.set(key,{name:label,guests:count,source});
    else if(count>previous.guests)previous.guests=count;
  };
  // La session PAD est la source de vérité pour le nombre de couverts :
  // il peut être modifié après l'envoi des commandes.
  (Array.isArray(employeePadSessionsData.activeTables)?employeePadSessionsData.activeTables:[])
    .forEach(session=>addOpen(session.tableName,session.guests,"pad"));
  // Les tickets ouverts ne servent qu'à retrouver une table si sa session PAD
  // n'est pas disponible (ex. commande saisie directement dans l'administration).
  // Un ticket PAD peut rester archivé comme "non fermé" après la clôture de sa session :
  // on l'ignore si une session terminée correspond, sauf si le ticket est plus récent
  // (réouverture ultérieure de la même table depuis Admin).
  const completedById=new Map(completed.map(session=>[String(session?.id||""),session]));
  const completedByTable=new Map();
  completed.forEach(session=>{
    const key=normalizeTableName(session?.tableName);
    if(!key)return;
    const previous=completedByTable.get(key);
    if(!previous||new Date(session.closedAt||0)>new Date(previous.closedAt||0))completedByTable.set(key,session);
  });
  serviceOrdersData.filter(order=>!order.closed&&!order.cancelled&&!order.cancelledAt&&!order.voidedAt&&!order.stockReturnedAt)
    .forEach(order=>{
      const key=normalizeTableName(order.tableName);
      if(!key||openByTable.has(key))return;
      const completedSession=(order.employeeSessionId&&completedById.get(String(order.employeeSessionId)))||completedByTable.get(key);
      if(completedSession){
        const orderDate=new Date(order.createdAt||order.openedAt||order.updatedAt||0);
        const closedDate=new Date(completedSession.closedAt||0);
        if(!Number.isFinite(orderDate.getTime())||!Number.isFinite(closedDate.getTime())||orderDate<=closedDate)return;
      }
      addOpen(order.tableName,order.guests,"order");
    });

  const open=[...openByTable.values()].sort((a,b)=>a.name.localeCompare(b.name,"fr",{numeric:true}));
  const current=open.reduce((sum,table)=>sum+table.guests,0);
  if(el("currentCovers"))el("currentCovers").textContent=current.toLocaleString("fr-FR");
  const count=el("dashboardOpenTablesCount");
  if(count)count.textContent=open.length+(open.length>1?" tables ouvertes":" table ouverte");
  const host=el("dashboardOpenTables");
  if(host){
    host.innerHTML="";
    if(!open.length){
      const empty=document.createElement("p");empty.className="muted";empty.textContent="Aucune table ouverte pour le moment.";host.appendChild(empty);
    }else{
      open.forEach(table=>{
        const row=document.createElement("div");row.className="dashboard-open-table-row";
        const name=document.createElement("strong");name.textContent="Table "+table.name;
        const guests=document.createElement("span");guests.className="dashboard-open-table-guests";
        guests.textContent=table.guests+" "+(table.guests>1?"couverts":"couvert");
        row.append(name,guests);host.appendChild(row);
      });
    }
  }
}

function openDailyCoversBreakdown(){
  const now=new Date(),dateKey=[now.getFullYear(),String(now.getMonth()+1).padStart(2,"0"),String(now.getDate()).padStart(2,"0")].join("-");
  const exception=exceptionsData[dateKey],dayIndex=(now.getDay()+6)%7,day=weeklyData[dayIndex]||emptyDay();
  const configured=exception?.type==="closed"?{lunch:{enabled:false},dinner:{enabled:false}}:exception?.type==="custom"?(exception.services||{}):day;
  const services={lunch:configured.lunch||{enabled:false,start:"11:30",end:"14:30"},dinner:configured.dinner||{enabled:false,start:"18:30",end:"23:00"}};
  const sessions=[],seen=new Set(),add=session=>{if(session?.id&&!seen.has(String(session.id))){seen.add(String(session.id));sessions.push(session);}};
  (employeePadSessionsData.completedOrders||[]).forEach(add);(employeePadSessionsData.activeTables||[]).forEach(add);
  const counts={lunch:0,dinner:0},tables={lunch:0,dinner:0};
  sessions.forEach(session=>{
    const opened=new Date(session.openedAt||session.createdAt||"");
    if(!Number.isFinite(opened.getTime())||opened.getFullYear()!==now.getFullYear()||opened.getMonth()!==now.getMonth()||opened.getDate()!==now.getDate())return;
    const time=opened.toTimeString().slice(0,5),guests=Math.max(0,Number(session.guests)||0);
    for(const key of ["lunch","dinner"]){const service=services[key];if(service?.enabled&&service.start&&service.end&&time>=service.start&&time<service.end){counts[key]+=guests;tables[key]++;break;}}
  });
  const overlay=document.createElement("div");overlay.className="dashboard-covers-overlay";
  const modal=document.createElement("section");modal.className="dashboard-covers-modal";modal.setAttribute("role","dialog");modal.setAttribute("aria-modal","true");modal.setAttribute("aria-labelledby","dashboardCoversTitle");
  const fmt=value=>Number(value||0).toLocaleString("fr-FR");
  const serviceCard=(key,titleText)=>{const service=services[key],card=document.createElement("article");card.className="dashboard-covers-service";const heading=document.createElement("h3");heading.textContent=titleText;const total=document.createElement("strong");total.textContent=fmt(counts[key]);const detail=document.createElement("p");detail.textContent=service?.enabled?service.start+" – "+service.end+" · "+tables[key]+" table(s) prise(s) en compte":"Aucun horaire configuré pour ce service.";card.append(heading,total,detail);return card;};
  const head=document.createElement("div");head.className="dashboard-covers-modal-head";const title=document.createElement("h2");title.id="dashboardCoversTitle";title.textContent="Couverts du jour";const close=document.createElement("button");close.type="button";close.className="dashboard-covers-close";close.textContent="×";close.setAttribute("aria-label","Fermer");head.append(title,close);
  const intro=document.createElement("p");intro.className="dashboard-covers-modal-intro";intro.textContent=now.toLocaleDateString("fr-FR",{weekday:"long",day:"numeric",month:"long"})+" · Tables ouvertes et clôturées, selon leur heure d’ouverture.";
  const grid=document.createElement("div");grid.className="dashboard-covers-services";grid.append(serviceCard("lunch","Couverts ce midi"),serviceCard("dinner","Couverts ce soir"));
  const footer=document.createElement("p");footer.className="dashboard-covers-modal-foot";footer.textContent="Les couverts des tables encore ouvertes sont inclus. Les tables sont comptées dans le service où elles ont été ouvertes.";
  const done=()=>overlay.remove();close.addEventListener("click",done);overlay.addEventListener("click",event=>{if(event.target===overlay)done();});
  modal.append(head,intro,grid,footer);overlay.append(modal);document.body.append(overlay);close.focus();
  const escHandler=event=>{if(event.key==="Escape"&&overlay.isConnected){done();document.removeEventListener("keydown",escHandler);}};document.addEventListener("keydown",escHandler);
}

function updateDashboard() {
  const manualRevenue = ordersData.reduce(
    (total, order) => total + Number(order.price || 0), 0
  );
  const completedSessions = Array.isArray(employeePadSessionsData.completedOrders)?employeePadSessionsData.completedOrders:[];
  const closedTableRevenue = completedSessions.reduce((total,session)=>{
    const sessionId=String(session?.id||"");
    const tableName=normalizeTableName(session?.tableName||"");
    const matchingTickets=(Array.isArray(serviceOrdersData)?serviceOrdersData:[]).filter(order=>
      order&&order.source==="employee-pad"&&!order.cancelled&&!order.cancelledAt&&!order.voidedAt&&!order.stockReturnedAt&&(
        (sessionId&&String(order.employeeSessionId||"")===sessionId)||
        (!order.employeeSessionId&&tableName&&normalizeTableName(order.tableName||"")===tableName)
      )
    );
    const ticketRevenue=matchingTickets.reduce((sum,order)=>sum+(Array.isArray(order.items)?order.items.reduce((lineSum,line)=>lineSum+Math.max(0,Number(line.quantity)||0)*Math.max(0,Number(line.price)||0),0):0),0);
    return total+Math.max(0,Number(session?.revenue)||0,ticketRevenue);
  },0);
  const revenue = manualRevenue + closedTableRevenue;

  if (el("revenue")) {
    el("revenue").textContent = revenue.toFixed(2) + " €";
  }

  if (el("orders")) {
    el("orders").textContent = ordersData.length + serviceOrdersData.length;
  }

  if (el("tables")) {
    const allTables = getEffectiveTables();
    el("tables").textContent =
      allTables.filter(table => table.occupied).length + " / " + allTables.length;
  }

  const pending = reservationRequests.filter(request =>
    request.status === "pending" || request.status === "later"
  ).length;

  if (el("pendingRequests")) {
    el("pendingRequests").textContent = pending;
  }

  updateDashboardCovers();

  if (el("dashboardPendingMessage")) {
    el("dashboardPendingMessage").textContent = pending
      ? pending + " demande(s) client nécessitent votre attention."
      : "Aucune demande client en attente.";
  }

  renderDashboardPreparations();
}

function formatPreparationElapsed(value) {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return "—";
  const totalSeconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const two = number => String(number).padStart(2, "0");
  return hours > 0
    ? hours + ":" + two(minutes) + ":" + two(seconds)
    : two(minutes) + ":" + two(seconds);
}

function createDashboardPreparationCell(order, station) {
  const cell = document.createElement("td");
  const hasItems = Array.isArray(order.items) && order.items.some(item => item.station === station);
  if (!hasItems) {
    cell.textContent = "—";
    cell.className = "dashboard-preparation-na";
    return cell;
  }

  const status = order.stationStatus?.[station] || "pending";
  const value = document.createElement("span");
  value.className = "dashboard-preparation-status " + status;

  if (status === "done") {
    const completedAt = order.stationCompletedAt?.[station];
    if (completedAt) {
      value.dataset.dashboardReadyTimer = "true";
      value.dataset.completedAt = completedAt;
      value.textContent = "Prêt depuis " + formatPreparationElapsed(completedAt);
      value.classList.add("ready");
    } else {
      value.textContent = "Prêt";
      value.classList.add("ready");
    }
  } else if (status === "preparing") {
    value.textContent = "En préparation";
  } else if (status === "pending") {
    value.textContent = "À préparer";
  } else {
    value.textContent = "—";
  }

  cell.appendChild(value);
  return cell;
}

function renderDashboardPreparations() {
  const rows = el("dashboardPreparationRows");
  const count = el("dashboardPreparationCount");
  if (!rows) return;

  const openOrders = serviceOrdersData
    .filter(order => !order.closed && !order.cancelled && !order.cancelledAt && !order.voidedAt && !order.stockReturnedAt && Array.isArray(order.items) && order.items.length)
    .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));

  if (count) {
    count.textContent = openOrders.length + (openOrders.length > 1 ? " commandes ouvertes" : " commande ouverte");
  }

  rows.innerHTML = "";
  if (!openOrders.length) {
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = 3;
    cell.className = "dashboard-preparation-empty";
    cell.textContent = "Aucune table ouverte pour le moment.";
    row.appendChild(cell);
    rows.appendChild(row);
    return;
  }

  openOrders.forEach(order => {
    const row = document.createElement("tr");
    const tableCell = document.createElement("td");
    tableCell.className = "dashboard-preparation-table-name";
    const tableName = document.createElement("strong");
    tableName.textContent = "Table " + (order.tableName || "—");
    const orderTime = document.createElement("small");
    orderTime.textContent = "Commande · " + formatOrderTime(order.createdAt);
    tableCell.append(tableName, orderTime);
    row.append(tableCell, createDashboardPreparationCell(order, "bar"), createDashboardPreparationCell(order, "cuisine"));
    rows.appendChild(row);
  });
}

function updateDashboardPreparationTimers() {
  document.querySelectorAll("[data-dashboard-ready-timer]").forEach(timer => {
    timer.textContent = "Prêt depuis " + formatPreparationElapsed(timer.dataset.completedAt);
  });
}

function showSection(id, button) {
  document.querySelectorAll(".section").forEach(section =>
    section.classList.remove("active")
  );

  const target = el(id);

  if (!target) {
    console.error("Section Atlas introuvable :", id);
    return;
  }

  target.classList.add("active");
  window.dispatchEvent(new CustomEvent("atlasadmin:section-changed",{detail:{id}}));
  if(id==="tablesSection")renderAdminLiveTables();

  document.querySelectorAll("nav button, .settings-nav").forEach(btn =>
    btn.classList.remove("active")
  );

  if (button) button.classList.add("active");

  if (el("notificationPanel")) {
    el("notificationPanel").hidden = true;
  }

  window.scrollTo({ top: 0, behavior: "smooth" });
}

// ==========================================
// COMMANDES
// ==========================================

function renderOrders() {
  renderProductionScreens();
  const tableSelect = el("serviceOrderTable");
  const productSelect = el("serviceOrderProduct");
  const draftList = el("serviceOrderDraft");
  const historyList = el("serviceOrderHistory");
  if (!tableSelect || !productSelect || !draftList || !historyList) return;

  const previousTable = tableSelect.value;
  tableSelect.innerHTML = '<option value="">Choisir une table…</option>';
  getEffectiveTables().forEach(table => {
    const option = document.createElement("option");
    option.value = table.id;
    option.textContent = "Table " + table.name + " · " + table.seats + " places" +
      (table.occupied ? " · déjà ouverte" : "");
    tableSelect.appendChild(option);
  });
  const manualOption = document.createElement("option");
  manualOption.value = "manual";
  manualOption.textContent = "Autre table…";
  tableSelect.appendChild(manualOption);
  if ([...tableSelect.options].some(option => option.value === previousTable)) tableSelect.value = previousTable;
  toggleManualOrderTable();

  productSelect.innerHTML = '<option value="">Choisir un produit…</option>';
  stockProductsData.forEach(product => {
    const category = stockCategoriesData.find(item => item.id === product.categoryId);
    const area = category ? stockAreasData.find(item => item.id === category.area) : null;
    const option = document.createElement("option");
    option.value = product.id;
    option.textContent = product.name + " · " + (category?.name || "Sans catégorie") +
      " · " + (area?.name || "Espace inconnu");
    productSelect.appendChild(option);
  });
  productSelect.disabled = stockProductsData.length === 0;
  if (!stockProductsData.length) {
    const option = document.createElement("option");
    option.value = "";
    option.textContent = "Ajoutez d’abord des produits dans Stocks";
    productSelect.appendChild(option);
  }

  draftList.innerHTML = "";
  if (!serviceOrderDraftItems.length) {
    const empty = document.createElement("p");
    empty.className = "service-order-empty";
    empty.textContent = "Aucun article dans cette commande pour le moment.";
    draftList.appendChild(empty);
  } else {
    serviceOrderDraftItems.forEach(line => {
      const product = stockProductsData.find(item => item.id === line.productId);
      if (!product) return;
      const category = stockCategoriesData.find(item => item.id === product.categoryId);
      const stations = getOrderStationsForProduct(product);
      const row = document.createElement("div");
      row.className = "service-order-draft-line";
      const info = document.createElement("div");
      info.className = "service-order-draft-info";
      const name = document.createElement("strong");
      name.textContent = line.quantity + " × " + product.name;
      const detail = document.createElement("small");
      detail.textContent = (category?.name || "Sans catégorie") + " · " +
        (stations.length ? "Écrans : "+stations.map(getAdminStationName).join(", ") : "Aucun écran affecté");
      info.append(name, detail);
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "danger-button service-order-remove";
      remove.textContent = "Retirer";
      remove.addEventListener("click", () => removeServiceOrderLine(line.productId));
      row.append(info, remove);
      draftList.appendChild(row);
    });
  }

  historyList.innerHTML = "";
  const visibleOrders = serviceOrdersData.filter(order => !order.closed && !order.cancelled && !order.cancelledAt && !order.voidedAt && !order.stockReturnedAt)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  if (!visibleOrders.length) {
    historyList.textContent = "Aucun ticket envoyé pour le moment.";
  } else {
    visibleOrders.forEach(order => {
      const card = document.createElement("article");
      card.className = "service-order-history-card";
      const heading = document.createElement("div");
      heading.className = "service-order-history-heading";
      const title = document.createElement("strong");
      title.textContent = "Table " + order.tableName + " — " + order.guests + " couverts";
      const time = document.createElement("small");
      time.textContent = formatOrderTime(order.createdAt);
      heading.append(title, time);
      const lines = document.createElement("div");
      lines.className = "service-order-history-lines";
      order.items.forEach(item => {
        const line = document.createElement("p");
        line.textContent = item.quantity + " " + item.name + (item.cuisson ? " · " + item.cuisson : "") + ((item.options||[]).length ? " · " + item.options.map(option=>option.name).join(", ") : "");
        if (item.note) {
          const note = document.createElement("small");
          note.className = "service-order-item-note";
          note.textContent = "Note · " + item.note;
          line.appendChild(note);
        }
        lines.appendChild(line);
      });
      const statuses = document.createElement("div");
      statuses.className = "service-order-statuses";
      getAdminOrderStationKeys([order]).forEach(station=>statuses.appendChild(makeOrderStatusBadge(getAdminStationName(station),order.stationStatus?.[station]||"none")));
      const close = document.createElement("button");
      close.type = "button";
      close.className = "danger-button service-order-close";
      close.textContent = "Clôturer la table";
      close.addEventListener("click", () => closeServiceOrder(order.id));
      card.append(heading, lines, statuses, close);
      historyList.appendChild(card);
    });
  }
}
function formatOrderTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("fr-FR", { hour: "2-digit", minute: "2-digit" }).format(date);
}
function makeOrderStatusBadge(label, status) {
  const badge = document.createElement("span");
  badge.className = "service-order-status " + (status || "none");
  const labels = { pending: "À préparer", preparing: "En préparation", done: "Terminé", none: "Aucun article" };
  badge.textContent = label + " : " + (labels[status] || "À préparer");
  return badge;
}
function toggleManualOrderTable() {
  const select = el("serviceOrderTable");
  const manual = el("serviceOrderManual");
  if (manual) manual.hidden = select?.value !== "manual";
}
function getOrderStationsForProduct(product) {
  const category=stockCategoriesData.find(item=>String(item.id)===String(product?.categoryId||""));
  const categoryIds=new Set(getStockCategoryPath(category).map(item=>String(item.id)));
  const assigned=productionScreensData.filter(screen=>(screen.categoryIds||[]).map(String).some(id=>categoryIds.has(id))).map(screen=>String(screen.id));
  return assigned;
}
function renderProductionScreens() {
  const host=el("productionScreensManager");if(!host)return;
  host.innerHTML="";
  const add=document.createElement("button");add.type="button";add.className="primary";add.textContent="＋ Créer un écran";
  add.addEventListener("click",()=>{const name=prompt("Nom du nouvel écran (ex. Chaud, Froid, Desserts) :");if(!name||!name.trim())return;const clean=name.trim().slice(0,50);if(productionScreensData.some(screen=>screen.name.toLocaleLowerCase("fr-FR")===clean.toLocaleLowerCase("fr-FR"))){alert("Un écran porte déjà ce nom.");return;}productionScreensData.push({id:"screen-"+makeId(),name:clean,categoryIds:[]});saveData();renderProductionScreens();});
  host.appendChild(add);
  productionScreensData.forEach(screen=>{
    const card=document.createElement("div");card.className="service-order-screen-action";card.style.display="block";card.style.marginTop="12px";
    const heading=document.createElement("div");heading.style.display="flex";heading.style.justifyContent="space-between";heading.style.alignItems="center";
    const title=document.createElement("strong");title.textContent=screen.name;
    const actions=document.createElement("div");
    const link=document.createElement("a");link.className="service-order-screen-link";link.href="kds.html?station="+encodeURIComponent(screen.id);link.target="_blank";link.rel="noopener";link.textContent="Ouvrir ↗";
    const copy=document.createElement("button");copy.type="button";copy.className="secondary-button";copy.textContent="Copier le lien";copy.addEventListener("click",()=>copyKdsLink(screen.id));
    const rename=document.createElement("button");rename.type="button";rename.className="secondary-button";rename.textContent="Renommer";rename.addEventListener("click",()=>{const value=prompt("Nouveau nom de l’écran :",screen.name);if(!value||!value.trim())return;screen.name=value.trim().slice(0,50);saveData();renderProductionScreens();});
    const remove=document.createElement("button");remove.type="button";remove.className="danger-button";remove.textContent="Supprimer";remove.addEventListener("click",()=>{
      const activeTickets=(Array.isArray(serviceOrdersData)?serviceOrdersData:[]).filter(order=>!order.closed&&!order.cancelled&&!order.cancelledAt&&!order.voidedAt&&!order.stockReturnedAt&&(order.items||[]).some(item=>(Array.isArray(item.stationIds)&&item.stationIds.length?item.stationIds.map(String).includes(String(screen.id)):String(item.station||"")===String(screen.id))&&(Number(item.quantity)||0)>0));
      if(activeTickets.length){
        alert("Impossible de supprimer cet écran : "+activeTickets.length+" ticket(s) actif(s) lui sont encore attribués. Termine ou annule ces tickets avant de supprimer le poste, afin de ne pas perdre leur suivi.");
        return;
      }
      if(!confirm("Supprimer l’écran « "+screen.name+" » ? Les catégories concernées ne seront plus envoyées sur cet écran."))return;
      productionScreensData=productionScreensData.filter(item=>item.id!==screen.id);saveData();renderProductionScreens();
    });
    actions.append(link,copy,rename,remove);heading.append(title,actions);card.appendChild(heading);
    const hint=document.createElement("p");hint.textContent="Catégories envoyées vers cet écran :";card.appendChild(hint);
    stockCategoriesData.forEach(category=>{const label=document.createElement("label");label.style.display="inline-flex";label.style.alignItems="center";label.style.gap="6px";label.style.margin="5px 12px 5px 0";const check=document.createElement("input");check.type="checkbox";check.checked=(screen.categoryIds||[]).map(String).includes(String(category.id));check.addEventListener("change",()=>{const ids=new Set((screen.categoryIds||[]).map(String));if(check.checked)ids.add(String(category.id));else ids.delete(String(category.id));screen.categoryIds=[...ids];saveData();});label.append(check,document.createTextNode(category.name));card.appendChild(label);});
    host.appendChild(card);
  });
  if(!productionScreensData.length){const empty=document.createElement("p");empty.textContent="Aucun écran configuré. Crée ton premier écran.";host.appendChild(empty);}
}
function getOrderStationForProduct(product) { return getOrderStationsForProduct(product)[0] || "none"; }
function addServiceOrderLine() {
  const productId = el("serviceOrderProduct")?.value;
  const quantityRaw = el("serviceOrderQuantity")?.value.trim();
  const quantity = Number(quantityRaw);
  const product = stockProductsData.find(item => item.id === productId);
  if (!product || quantityRaw === "" || !Number.isFinite(quantity) || quantity <= 0) {
    alert("Choisissez un produit et une quantité valide.");
    return;
  }
  const existing = serviceOrderDraftItems.find(item => item.productId === productId);
  if (existing) existing.quantity = Number((existing.quantity + quantity).toFixed(3));
  else serviceOrderDraftItems.push({ productId, quantity });
  if (el("serviceOrderQuantity")) el("serviceOrderQuantity").value = "1";
  renderOrders();
}
function removeServiceOrderLine(productId) {
  serviceOrderDraftItems = serviceOrderDraftItems.filter(item => item.productId !== productId);
  renderOrders();
}
function sendServiceOrder() {
  const tableId = el("serviceOrderTable")?.value || "";
  const guestsRaw = el("serviceOrderGuests")?.value.trim() || "";
  const guests = Number(guestsRaw);
  if (!tableId) { alert("Choisissez une table."); return; }
  if (!Number.isInteger(guests) || guests < 1) { alert("Indiquez un nombre de couverts valide."); return; }
  let table = null;
  let tableName = "";
  if (tableId === "manual") {
    tableName = el("serviceOrderManualName")?.value.trim() || "";
    if (!tableName) { alert("Saisissez le numéro ou le nom de la table."); return; }
  } else {
    table = getEffectiveTables().find(item => item.id === tableId) || null;
    if (!table) { alert("La table sélectionnée n’est plus disponible."); return; }
    tableName = String(table.name);
  }
  if (!serviceOrderDraftItems.length) { alert("Ajoutez au moins un article à la commande."); return; }
  const items = serviceOrderDraftItems.map(line => {
    const product = stockProductsData.find(item => item.id === line.productId);
    if (!product) return null;
    const category = stockCategoriesData.find(item => item.id === product.categoryId);
    const area = category ? stockAreasData.find(item => item.id === category.area) : null;
    return {
      productId: product.id,
      name: product.name,
      quantity: line.quantity,
      unit: product.unit || "unité",
      price: Number(product.price) || 0,
      categoryName: category?.name || "",
      areaId: area?.id || category?.area || "",
      areaName: area?.name || "",
      station: getOrderStationForProduct(product),
      stationIds: getOrderStationsForProduct(product)
    };
  }).filter(Boolean);
  if (!items.length) { alert("Les produits de cette commande ne sont plus disponibles."); return; }
  const now = new Date().toISOString();
  const order = {
    id: "ticket-" + makeId(),
    tableName,
    guests,
    roomName: table?.roomName || "",
    createdAt: now,
    items,
    stationStatus: Object.fromEntries(productionScreensData.map(screen=>[screen.id,items.some(item=>(item.stationIds||[item.station]).includes(screen.id))?"pending":"none"])),
    stationReceivedAt: Object.fromEntries(productionScreensData.map(screen=>[screen.id,items.some(item=>(item.stationIds||[item.station]).includes(screen.id))?now:null])),
    stationCompletedAt: {},
    closed: false
  };
  serviceOrdersData.unshift(order);
  if (table) {
    if (floorPlanConfiguredData) floorPlanTableStatesData[table.id] = true;
    else if (Number.isInteger(table.legacyIndex)) tablesData[table.legacyIndex] = true;
  }
  serviceOrderDraftItems = [];
  saveData();
  renderOrders();
  renderTableCapacities();
  initializeTables();
  updateDashboard();
}
function closeServiceOrder(orderId) {
  const order = serviceOrdersData.find(item => item.id === orderId && !item.closed);
  if (!order) return;
  const unfinished = Object.values(order.stationStatus || {}).some(status => status === "pending" || status === "preparing");
  if (unfinished && !confirm("Des préparations sont encore en cours. Clôturer quand même la table ?")) return;
  order.closed = true;
  const anotherOpenTicket = serviceOrdersData.some(item => item.id !== orderId && !item.closed && !item.cancelled && !item.cancelledAt && !item.voidedAt && !item.stockReturnedAt &&
    normalizeTableName(item.tableName) === normalizeTableName(order.tableName));
  if (!anotherOpenTicket) {
    const table = findEffectiveTable(order.tableName);
    if (table) {
      if (floorPlanConfiguredData) floorPlanTableStatesData[table.id] = false;
      else if (Number.isInteger(table.legacyIndex)) tablesData[table.legacyIndex] = false;
    }
  }
  saveData();
  renderOrders();
  renderTableCapacities();
  initializeTables();
  updateDashboard();
}

function addOrder() {
  const name = el("orderName").value.trim();
  const price = Number(el("orderPrice").value);

  if (!name || !Number.isFinite(price) || price <= 0) {
    alert("Veuillez remplir correctement les champs.");
    return;
  }

  ordersData.push({ name, price });

  saveData();
  renderOrders();
  updateDashboard();

  el("orderName").value = "";
  el("orderPrice").value = "";
}

function deleteOrder(index) {
  if (!confirm("Supprimer cette commande ?")) return;

  ordersData.splice(index, 1);

  saveData();
  renderOrders();
  updateDashboard();
}

function getPlanTables() {
  return floorPlanRoomsData.flatMap(room =>
    (floorPlansData[room.id] || []).filter(item => item.type === "table").map(item => ({
      id: item.id,
      name: item.name,
      seats: Number(item.seats) || 1,
      area: room.id,
      roomName: room.name,
      occupied: Boolean(floorPlanTableStatesData[item.id]),
      planItem: item
    }))
  );
}

function getEffectiveTables() {
  if (floorPlanConfiguredData) return getPlanTables();
  return Array.from({ length: 20 }, (_, index) => ({
    id: "legacy-table-" + (index + 1),
    name: String(index + 1),
    seats: tableCapacitiesData[index] || 4,
    area: "interior",
    roomName: "Intérieur",
    occupied: Boolean(tablesData[index]),
    legacyIndex: index
  }));
}

function normalizeTableName(name) {
  return String(name ?? "").trim().toLocaleLowerCase("fr-FR");
}

function findEffectiveTable(name) {
  const normalized = normalizeTableName(name);
  return getEffectiveTables().find(table =>
    normalizeTableName(table.name) === normalized
  ) || null;
}

function tableLabel(name) {
  return "Table " + String(name);
}

function getTotalRestaurantSeats() {
  return getEffectiveTables().reduce((total, table) => total + table.seats, 0);
}

function closeAllOpenTablesFromAdmin(){
  const storageKey=STORAGE_KEY;
  let payload={};
  try{payload=JSON.parse(localStorage.getItem(storageKey)||"{}")||{};}catch(error){}
  const sessionsByEmployee=payload.employeePadSessionsByEmployee&&typeof payload.employeePadSessionsByEmployee==="object"&&!Array.isArray(payload.employeePadSessionsByEmployee)
    ?payload.employeePadSessionsByEmployee:{};
  const allSessions=[];
  Object.values(sessionsByEmployee).forEach(entry=>{
    if(Array.isArray(entry?.activeTables))allSessions.push(...entry.activeTables);
  });
  const aggregateActive=Array.isArray(employeePadSessionsData.activeTables)?employeePadSessionsData.activeTables:[];
  const knownIds=new Set(allSessions.map(session=>String(session?.id||"")));
  aggregateActive.forEach(session=>{if(session&&!knownIds.has(String(session.id||"")))allSessions.push(session);});
  const openOrders=serviceOrdersData.filter(order=>order&&!order.closed&&!order.cancelled&&!order.cancelledAt&&!order.voidedAt&&!order.stockReturnedAt);
  const hasAny=allSessions.length>0||openOrders.length>0||tablesData.some(Boolean)||Object.values(floorPlanTableStatesData||{}).some(Boolean);
  if(!hasAny){alert("Aucune table ouverte à fermer.");return;}
  const count=allSessions.length;
  if(!confirm("Fermer absolument toutes les tables ouvertes ? Cela clôturera les tables de tous les PAD et les commandes associées. Les tickets et l'historique seront conservés. Cette action est irréversible."))return;

  const now=new Date().toISOString();
  const closedById=new Map();
  allSessions.forEach(session=>{
    if(!session||!session.id)return;
    const ticketRevenue=serviceOrdersData.filter(order=>order&&order.employeeSessionId===session.id&&!order.cancelled&&!order.cancelledAt&&!order.voidedAt&&!order.stockReturnedAt)
      .reduce((sum,order)=>sum+(Array.isArray(order.items)?order.items.reduce((subtotal,item)=>subtotal+((Number(item.price)||0)+(Array.isArray(item.options)?item.options.reduce((optionSum,option)=>optionSum+(Number(option.price)||0),0):0))*(Number(item.quantity)||0),0):0),0);
    const closed={...session,closedAt:now,revenue:Math.max(Number(session.revenue)||0,ticketRevenue)};
    closedById.set(String(session.id),closed);
  });
  Object.entries(sessionsByEmployee).forEach(([inviteId,entry])=>{
    if(!entry||typeof entry!=="object")return;
    const active=Array.isArray(entry.activeTables)?entry.activeTables:[];
    const completed=Array.isArray(entry.completedOrders)?entry.completedOrders:[];
    const moved=active.map(session=>closedById.get(String(session?.id||""))||{...session,closedAt:now});
    const completedIds=new Set(completed.map(session=>String(session?.id||"")));
    sessionsByEmployee[inviteId]={...entry,activeTables:[],completedOrders:[...moved.filter(session=>!completedIds.has(String(session.id))),...completed],updatedAt:now};
  });
  const aggregateCompleted=Array.isArray(employeePadSessionsData.completedOrders)?employeePadSessionsData.completedOrders:[];
  const completedMap=new Map(aggregateCompleted.map(session=>[String(session?.id||""),session]));
  closedById.forEach((session,id)=>completedMap.set(id,session));
  employeePadSessionsData={
    ...employeePadSessionsData,
    activeTables:[],
    completedOrders:[...completedMap.values()],
    updatedAt:now
  };
  serviceOrdersData=serviceOrdersData.map(order=>order&&!order.closed
    ?{...order,closed:true,closedAt:now}
    :order);
  tablesData=tablesData.map(()=>false);
  floorPlanTableStatesData=Object.fromEntries(Object.keys(floorPlanTableStatesData||{}).map(id=>[id,false]));
  payload.employeePadSessionsByEmployee=sessionsByEmployee;
  localStorage.setItem(storageKey,JSON.stringify(payload));
  saveData();
  renderEmployeePadSessions();
  initializeTables();
  renderFloorPlanOverview();
  updateDashboard();
  alert(count+" table(s) du PAD clôturée(s), ainsi que toutes les commandes ouvertes. L'historique et les tickets sont conservés.");
}

function getAdminEmployeeSessionMap(){
  let payload={};
  try{payload=JSON.parse(localStorage.getItem(STORAGE_KEY)||"{}")||{};}catch(error){}
  const map=payload.employeePadSessionsByEmployee&&typeof payload.employeePadSessionsByEmployee==="object"&&!Array.isArray(payload.employeePadSessionsByEmployee)
    ?payload.employeePadSessionsByEmployee:{};
  return {payload,map};
}
function getAdminEmployeeName(inviteId,entry,session){
  const employee=entry?.employee||employeeInvitationsData?.[inviteId]?.employee||employeesData?.find(item=>String(item.id)===String(inviteId))||{};
  return [employee.firstName,employee.lastName].filter(Boolean).join(" ").trim()||session?.employeeName||"Employé";
}
function renderAdminLiveTables(){ if(window.AtlasAdminTables?.render)window.AtlasAdminTables.render(); }
function renderAdminPadTables(){ renderAdminLiveTables(); }
function getAdminOpenTables(){
  const {map}=getAdminEmployeeSessionMap();
  const result=[];
  Object.entries(map).forEach(([ownerId,entry])=>{
    (Array.isArray(entry?.activeTables)?entry.activeTables:[]).forEach(session=>{
      if(session&&session.id)result.push({...session,ownerInviteId:ownerId,employeeName:getAdminEmployeeName(ownerId,entry,session)});
    });
  });
  const known=new Set(result.map(session=>String(session.id)));
  (employeePadSessionsData.activeTables||[]).forEach(session=>{
    if(session?.id&&!known.has(String(session.id)))result.push({...session,ownerInviteId:String(session.ownerInviteId||session.employeeSessionKey||""),employeeName:session.employeeName||"Employé"});
  });
  return result.sort((x,y)=>String(x.tableName||"").localeCompare(String(y.tableName||""),"fr",{numeric:true,sensitivity:"base"}));
}
function getAdminConfiguredTables(){
  const result=[];
  (floorPlanRoomsData||[]).forEach(room=>{
    (floorPlansData?.[room.id]||[]).forEach(item=>{
      if(item.type!=="table")return;
      result.push({id:item.id||room.id+"-"+item.name,name:String(item.name||"Table"),seats:Math.max(1,Number(item.seats)||2),roomId:room.id,roomName:room.name||"Salle"});
    });
  });
  return result;
}
function adminTableLockKey(session){
  const floorId=String(session?.floorTableId||"").trim();
  if(floorId)return "floor:"+floorId;
  const normalized=String(session?.tableName||"").trim().toLocaleLowerCase("fr-FR").normalize("NFD")
    .replace(/[\u0300-\u036f]/g,"").replace(/[^a-z0-9 _.-]/g," ").replace(/\s+/g," ").trim();
  return "name:"+(normalized||"table");
}
function getAdminOrdersForTable(session){
  const tableName=String(session?.tableName||"").toLocaleLowerCase("fr-FR");
  const merged=new Map();
  const candidates=[...(Array.isArray(session?.sentOrders)?session.sentOrders:[]),...(Array.isArray(serviceOrdersData)?serviceOrdersData:[])];
  candidates.forEach(order=>{
    if(!order||order.source!=="employee-pad"||order.closed||order.cancelled||order.cancelledAt||order.voidedAt||order.stockReturnedAt)return;
    const sameSession=String(order.employeeSessionId||"")===String(session.id);
    const legacy=!order.employeeSessionId&&String(order.tableName||"").toLocaleLowerCase("fr-FR")===tableName;
    if(sameSession||legacy)merged.set(String(order.id),order);
  });
  return [...merged.values()];
}
function getAdminOrderStationKeys(orders){
  return [...new Set((orders||[]).flatMap(order=>(order.items||[]).flatMap(item=>Array.isArray(item.stationIds)&&item.stationIds.length?item.stationIds:(item.station&&item.station!=="none"?[item.station]:[]))).map(String))];
}
function getAdminStationName(station){
  return (productionScreensData||[]).find(screen=>String(screen.id)===String(station))?.name||({bar:"Bar",cuisine:"Cuisine"}[station]||String(station));
}
function getAdminStationStates(session){
  const orders=getAdminOrdersForTable(session),states=Object.fromEntries(getAdminOrderStationKeys(orders).map(station=>[station,"none"]));
  const rank={none:0,pending:1,preparing:2,done:3};
  orders.forEach(order=>getAdminOrderStationKeys([order]).forEach(station=>{
    const status=String(order.stationStatus?.[station]||"none");
    if(rank[status]>rank[states[station]])states[station]=status;
  }));
  return states;
}
function getAdminReadyStations(session){
  const orders=getAdminOrdersForTable(session),states=getAdminStationStates(session);
  return Object.keys(states).filter(station=>states[station]==="done"&&orders.some(order=>order.stationStatus?.[station]==="done"&&!order.stationAcknowledgedAt?.[station]));
}
function getAdminTableOrderPreview(session){
  const drafts=Array.isArray(session?.items)?session.items:[];
  const orders=getAdminOrdersForTable(session);
  const lines=[];
  if(drafts.length)drafts.forEach(item=>lines.push({quantity:item.quantity,name:item.name||"Article"}));
  orders.forEach(order=>(Array.isArray(order.items)?order.items:[]).forEach(item=>lines.push({quantity:item.quantity,name:item.name||"Article"})));
  if(!lines.length)return "";
  const summary=lines.slice(0,3).map(item=>(Number(item.quantity)||1)+"× "+item.name).join(" · ");
  return summary+(lines.length>3?" · +"+(lines.length-3):"");
}
function getAdminTablePreparationLabels(session){
  const orders=getAdminOrdersForTable(session);
  const labels=[];
  getAdminOrderStationKeys(orders).forEach(station=>{
    const active=orders.filter(order=>["pending","preparing"].includes(String(order.stationStatus?.[station]||"none")));
    const ready=orders.filter(order=>order.stationStatus?.[station]==="done"&&!order.stationAcknowledgedAt?.[station]);
    if(active.length)labels.push(getAdminStationName(station).toLocaleUpperCase("fr-FR")+" · EN PRÉPARATION");
    else if(ready.length)labels.push(getAdminStationName(station).toLocaleUpperCase("fr-FR")+" · PRÊT");
  });
  return labels;
}
function renderEmployeePadSessions() {
  const host = el("employeePadSessions");
  if (!host) return;
  renderAdminLiveTables();
  host.innerHTML = "";
  const active = Array.isArray(employeePadSessionsData.activeTables) ? employeePadSessionsData.activeTables : [];
  const completed = Array.isArray(employeePadSessionsData.completedOrders) ? employeePadSessionsData.completedOrders : [];
  const employee = employeePadSessionsData.employee;
  if(active.length){
    const closeAll=document.createElement("button");
    closeAll.type="button";
    closeAll.className="button button-danger";
    closeAll.textContent="Fermer toutes les tables ouvertes";
    closeAll.style.margin="0 0 14px";
    closeAll.addEventListener("click",closeAllOpenTablesFromAdmin);
    host.appendChild(closeAll);
  }
  if (employee && (employee.firstName || employee.lastName)) {
    const who = [employee.firstName, employee.lastName].filter(Boolean).join(" ");
    const role = employee.role ? " · " + employee.role : "";
    const intro = document.createElement("p");
    intro.className = "muted";
    intro.textContent = "Pad de " + who + role;
    host.appendChild(intro);
  }
  if (!active.length) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = "Aucune table ouverte depuis le pad.";
    host.appendChild(empty);
  } else {
    active.forEach(session => {
      const card = document.createElement("article");
      card.className = "panel-card";
      card.style.marginBottom = "12px";
      const title = document.createElement("h3");
      title.textContent = "Table " + (session.tableName || "—") + " · " + (Number(session.guests) || 0) + " couverts" + (session.employeeName ? " · " + session.employeeName : "");
      const opened = document.createElement("small");
      opened.className = "muted";
      opened.textContent = session.openedAt ? "Ouverte à " + formatTimeOnly(session.openedAt) : "Table ouverte";
      const lines = document.createElement("div");
      if (!Array.isArray(session.items) || !session.items.length) {
        const emptyLine = document.createElement("p");
        emptyLine.className = "muted";
        emptyLine.textContent = "Aucun article ajouté pour le moment.";
        lines.appendChild(emptyLine);
      } else {
        session.items.forEach(item => {
          const line = document.createElement("p");
          const quantity = Number(item.quantity) || 0;
          const unit = item.unit ? " " + item.unit : "";
          line.textContent = quantity + " × " + (item.name || "Article") + (item.cuisson ? " · " + item.cuisson : "") + ((item.options||[]).length ? " · " + item.options.map(option=>option.name).join(", ") : "") + unit;
          lines.appendChild(line);
        });
      }
      card.append(title, opened, lines);
      host.appendChild(card);
    });
  }
  if (completed.length) {
    const heading = document.createElement("h3");
    heading.textContent = "Dernières tables clôturées depuis le pad";
    heading.style.marginTop = "18px";
    host.appendChild(heading);
    completed.slice(0, 5).forEach(session => {
      const row = document.createElement("p");
      const closed = session.closedAt ? " · clôturée à " + formatTimeOnly(session.closedAt) : "";
      row.textContent = "Table " + (session.tableName || "—") + " · " + (Number(session.guests) || 0) + " couverts" + closed;
      host.appendChild(row);
    });
  }
}

// ==========================================
// TABLES ET CAPACITES
// ==========================================

function renderTableCapacities() {
  const container = el("tableCapacityList");
  if (!container) return;
  container.innerHTML = "";

  const tables = getEffectiveTables();
  if (!tables.length) {
    container.textContent = "Aucune table configurée. Créez votre plan de salle pour ajouter les tables.";
    return;
  }

  tables.forEach(table => {
    const row = document.createElement("div");
    row.className = "table-capacity-row";
    const label = document.createElement("label");
    label.textContent = tableLabel(table.name) + " — " + (table.roomName || (table.area === "terrace" ? "Terrasse" : "Intérieur"));

    const input = document.createElement("input");
    input.type = "number";
    input.min = "1";
    input.max = "50";
    input.value = table.seats;
    input.setAttribute("aria-label", "Nombre de couverts pour " + tableLabel(table.name));
    input.addEventListener("change", () => {
      const capacity = Number(input.value);
      if (!Number.isInteger(capacity) || capacity < 1 || capacity > 50) {
        alert("Choisissez une capacité entre 1 et 50.");
        input.value = table.seats;
        return;
      }

      if (floorPlanConfiguredData) {
        const item = table.planItem;
        item.seats = capacity;
      } else {
        tableCapacitiesData[table.legacyIndex] = capacity;
      }
      saveData();
      renderTableCapacities();
      initializeTables();
      updateAllTableSelects();
      updateFloorPlanSummary();
    });

    row.append(label, input);
    container.appendChild(row);
  });
}

function initializeTables() {
  const list = el("tableList");
  if (!list) return;
  list.innerHTML = "";

  const tables = getEffectiveTables();
  if (!tables.length) {
    list.textContent = "Aucune table. Ouvrez le plan de salle pour en créer.";
    return;
  }

  tables.forEach(table => {
    const button = document.createElement("button");
    button.className = "managed-table-button";
    button.textContent = tableLabel(table.name) +
      (floorPlanConfiguredData && table.roomName ? " · " + table.roomName : "") +
      " : " + (table.occupied ? "Occupée" : "Libre") +
      " (" + table.seats + " places)";
    button.classList.toggle("occupied", table.occupied);
    button.onclick = () => {
      if (floorPlanConfiguredData) {
        floorPlanTableStatesData[table.id] = !floorPlanTableStatesData[table.id];
      } else {
        tablesData[table.legacyIndex] = !tablesData[table.legacyIndex];
      }
      saveData();
      initializeTables();
      renderTableCapacities();
      updateDashboard();
    };
    list.appendChild(button);
  });
}

function populateTableSelect(
  select,
  guests,
  date,
  ignoredId = null,
  selectedTable = ""
) {
  if (!select) return;
  select.innerHTML = "";

  const none = document.createElement("option");
  none.value = "";
  none.textContent = "Aucune table attribuée";
  select.appendChild(none);

  getEffectiveTables().forEach(table => {
    const option = document.createElement("option");
    option.value = String(table.name);
    const enough = !guests || guests <= table.seats;
    const available = !date || isTableAvailable(table.name, date, ignoredId);
    option.textContent = tableLabel(table.name) + " — " + table.seats + " places" +
      (floorPlanConfiguredData ? " · " + (table.roomName || "Salle") : "");
    if (!enough) {
      option.disabled = true;
      option.textContent += " — Capacité insuffisante";
    } else if (!available) {
      option.textContent += " — Déjà réservée (surbooking possible)";
      option.dataset.overbooked = "true";
    }
    select.appendChild(option);
  });

  if (selectedTable) {
    const existing = [...select.options].find(option =>
      option.value === String(selectedTable)
    );
    if (existing) select.value = String(selectedTable);
  }
}

function updateAllTableSelects() {
  if (el("staffReservationTable")) {
    populateTableSelect(
      el("staffReservationTable"),
      Number(el("staffReservationGuests")?.value),
      el("staffReservationDate")?.value
    );
  }

  if (el("editReservationTable")) {
    const reservation = reservationsData.find(item => item.id === editingReservationId);
    populateTableSelect(
      el("editReservationTable"),
      Number(el("editReservationGuests")?.value),
      el("editReservationDate")?.value,
      editingReservationId,
      reservation?.table || ""
    );
  }
}

// ==========================================
// PLANNING
// ==========================================

function renderWeeklyPlanning() {
  const container = el("weeklyPlanning");
  if (!container) return;
  container.innerHTML = "";

  DAYS.forEach((day, index) => {
    const data = weeklyData[index];
    const block = document.createElement("div");
    block.style.padding = "14px 0";
    block.style.borderBottom = "1px solid var(--border, #ddd)";

    block.innerHTML = `
      <h3>${day}</h3>
      <label><input type="checkbox" data-day="${index}" data-service="lunch" data-field="enabled" ${data.lunch.enabled ? "checked" : ""}> Service du midi</label>
      <div>
        <input type="time" data-day="${index}" data-service="lunch" data-field="start" value="${data.lunch.start}">
        à
        <input type="time" data-day="${index}" data-service="lunch" data-field="end" value="${data.lunch.end}">
      </div>
      <div style="margin-top:10px">
        <label><input type="checkbox" data-day="${index}" data-service="dinner" data-field="enabled" ${data.dinner.enabled ? "checked" : ""}> Service du soir</label>
        <div>
          <input type="time" data-day="${index}" data-service="dinner" data-field="start" value="${data.dinner.start}">
          à
          <input type="time" data-day="${index}" data-service="dinner" data-field="end" value="${data.dinner.end}">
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
        const start = field === "start" ? input.value : weeklyData[day][service].start;
        const end = field === "end" ? input.value : weeklyData[day][service].end;
        if (start >= end) {
          alert("L'heure de fermeture doit être après l'ouverture.");
          input.value = weeklyData[day][service][field];
          return;
        }
      }

      weeklyData[day][service][field] = field === "enabled" ? input.checked : input.value;
      saveData();
    });
  });
}

function renderExceptionServices() {
  const container = el("exceptionServices");
  if (!container || !el("exceptionType")) return;
  const type = el("exceptionType").value;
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
  const date = el("exceptionDate").value;
  const type = el("exceptionType").value;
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
      enabled: el("exLunchEnabled").checked,
      start: el("exLunchStart").value,
      end: el("exLunchEnd").value
    };
    const dinner = {
      enabled: el("exDinnerEnabled").checked,
      start: el("exDinnerStart").value,
      end: el("exDinnerEnd").value
    };

    if ((lunch.enabled && lunch.start >= lunch.end) ||
        (dinner.enabled && dinner.start >= dinner.end)) {
      alert("Vérifiez les horaires.");
      return;
    }
    exceptionsData[date] = { type: "custom", services: { lunch, dinner } };
  }

  saveData();
  renderExceptionList();
  renderRequests();
  alert("Exception enregistrée.");
}

function renderExceptionList() {
  const container = el("exceptionList");
  if (!container) return;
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
    return Object.values(exception.services || {}).filter(service => service.enabled);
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
  return { start: center - 90 * 60 * 1000, end: center + 90 * 60 * 1000 };
}

function isTableAvailable(tableNumber, dateString, ignoredId = null) {
  const requested = reservationInterval(dateString);
  if (!Number.isFinite(requested.start)) return false;

  return !reservationsData.some(reservation => {
    if (reservation.id === ignoredId) return false;
    if (reservation.status === "cancelled") return false;
    if (normalizeTableName(reservation.table) !== normalizeTableName(tableNumber)) return false;
    const existing = reservationInterval(reservation.date);
    return requested.start < existing.end && requested.end > existing.start;
  });
}

function validateBooking(guests, date, table, ignoredId = null) {
  if (!Number.isInteger(guests) || guests < 1) return "Le nombre de personnes est invalide.";
  if (!date || !Number.isFinite(new Date(date).getTime())) return "La date est invalide.";
  if (new Date(date).getTime() <= Date.now()) return "La réservation doit être dans le futur.";
  if (!isWithinService(date)) return "Cette heure est en dehors des horaires du restaurant.";

  if (table) {
    const selected = findEffectiveTable(table);
    if (!selected) return "La table sélectionnée n'existe pas dans le plan de salle.";
    if (guests > selected.seats) return "Cette table ne peut pas accueillir autant de personnes.";
  }
  return "";
}

// ==========================================
// RESERVATIONS DU PERSONNEL
// ==========================================

let staffReservationModalState = null;

function openStaffReservationModal(prefilledDate = "") {
  const panel=el("staffReservationPanel");
  if(!panel)return;
  const opener=document.activeElement;
  if(staffReservationModalState){closeStaffReservationModal();}

  const parent=panel.parentElement;
  const nextSibling=panel.nextSibling;
  const overlay=document.createElement("div");
  overlay.className="reservation-admin-modal-overlay";
  overlay.setAttribute("role","presentation");
  const header=document.createElement("div");
  header.className="reservation-admin-modal-header";
  const title=document.createElement("h2");title.textContent="Nouvelle réservation";
  const close=document.createElement("button");close.type="button";close.className="secondary-button";close.textContent="Fermer";
  close.onclick=closeStaffReservationModal;
  header.append(title,close);
  panel.prepend(header);
  panel.classList.add("reservation-admin-modal-panel");
  panel.hidden=false;
  overlay.appendChild(panel);
  overlay.addEventListener("click",event=>{if(event.target===overlay)closeStaffReservationModal();});
  document.body.appendChild(overlay);
  staffReservationModalState={overlay,parent,nextSibling,panel};
  if(prefilledDate)el("staffReservationDate").value=prefilledDate;
  updateAllTableSelects();

  // Sur mobile, le formulaire peut conserver le focus d'une saisie précédente
  // lorsqu'il est déplacé hors de son conteneur masqué. On force le retour
  // du focus sur le bouton déclencheur pour empêcher l'ouverture du clavier.
  requestAnimationFrame(() => {
    if (panel.contains(document.activeElement)) {
      document.activeElement.blur();
    }
    if (opener && opener.isConnected && typeof opener.focus === "function") {
      opener.focus({ preventScroll: true });
    }
  });
}

function closeStaffReservationModal() {
  if(!staffReservationModalState)return;
  const {overlay,parent,nextSibling,panel}=staffReservationModalState;
  panel.classList.remove("reservation-admin-modal-panel");
  panel.querySelector(".reservation-admin-modal-header")?.remove();
  panel.hidden=true;
  if(nextSibling&&nextSibling.parentNode===parent)parent.insertBefore(panel,nextSibling);
  else parent.appendChild(panel);
  overlay.remove();
  staffReservationModalState=null;
}

function addStaffReservation() {
  const name = el("staffReservationName").value.trim();
  const phone = el("staffReservationPhone").value.trim();
  const email = el("staffReservationEmail").value.trim();
  const guests = Number(el("staffReservationGuests").value);
  const date = el("staffReservationDate").value;
  const table = el("staffReservationTable").value;
  const notes = el("staffReservationNotes").value.trim();

  if (!name) {
    alert("Indiquez le nom du client.");
    return;
  }
  const error = validateBooking(guests, date, table);
  if (error) {
    alert(error);
    return;
  }
  if (!confirmTableOverbooking(table, date)) return;

  const reservation = {
    id: makeId(), name, phone, email, guests, date, table, notes,
    status: table ? "confirmed" : "unassigned",
    source: "staff", history: []
  };
  addHistory(reservation, "Réservation créée par le personnel.");
  reservationsData.push(reservation);

  saveData();
  notify("Réservation ajoutée", name + " — " + guests + " personne(s).");
  renderReservations();
  updateAllTableSelects();
  updateDashboard();

  ["staffReservationName", "staffReservationPhone", "staffReservationEmail",
   "staffReservationGuests", "staffReservationDate", "staffReservationTable",
   "staffReservationNotes"].forEach(id => { if (el(id)) el(id).value = ""; });

  alert("Réservation enregistrée.");
  closeStaffReservationModal();
}

// ==========================================
// DEMANDES CLIENTS
// ==========================================

async function copyPublicReservationLink() {
  const context = window.AtlasCloud?.getContext?.();
  const restaurantId = String(context?.restaurantId || "");
  if (!restaurantId) {
    alert("Le restaurant n'est pas encore connecté au cloud. Recharge Atlas puis réessaie.");
    return;
  }
  const url = new URL("reservation.html", window.location.href);
  url.searchParams.set("restaurant", restaurantId);
  try {
    await navigator.clipboard.writeText(url.href);
    notify("Lien de réservation copié", "Tu peux maintenant le partager sur Instagram ou ton site.");
  } catch (error) {
    window.prompt("Copie ce lien de réservation :", url.href);
  }
}

function simulateClientRequest() {
  const name = el("simulationName").value.trim();
  const phone = el("simulationPhone").value.trim();
  const email = el("simulationEmail").value.trim();
  const guests = Number(el("simulationGuests").value);
  const date = el("simulationDate").value;
  const notes = el("simulationNotes").value.trim();

  if (!name || !Number.isInteger(guests) || guests < 1 || !date) {
    alert("Remplissez le nom, le nombre de personnes et la date.");
    return;
  }

  const requestedDate = new Date(date);
  if (!Number.isFinite(requestedDate.getTime()) || requestedDate.getTime() <= Date.now()) {
    alert("La date de la demande doit être dans le futur.");
    return;
  }

  if (isRequestedServiceInProgress(date)) {
    showRestaurantContactNotice(
      "Le service a déjà commencé. Pour connaître les disponibilités restantes, appelez le restaurant avant de faire votre demande."
    );
    return;
  }

  const isSameDay = localDateKey(requestedDate) === localDateKey(new Date());

  const request = {
    id: makeId(), name, phone, email, guests, date, notes,
    status: "pending", source: "website-simulation",
    createdAt: new Date().toISOString(), history: []
  };
  reservationRequests.unshift(request);

  saveData();
  notify("Nouvelle demande client", name + " — " + guests +
    " personne(s) — " + formatDate(date));
  renderRequests();
  updateDashboard();

  ["simulationName", "simulationPhone", "simulationEmail",
   "simulationGuests", "simulationDate", "simulationNotes"]
    .forEach(id => { if (el(id)) el(id).value = ""; });

  if (isSameDay) {
    showRestaurantContactNotice(
      "Votre demande a bien été transmise au restaurant. Comme votre réservation est prévue aujourd’hui, nous vous conseillons de téléphoner directement à l’établissement afin de vérifier ses disponibilités et de vous assurer que votre demande pourra être prise en compte à temps."
    );
  } else {
    alert("Votre demande de réservation a bien été envoyée au restaurant.");
  }
}

function isCompletedRequest(request){
  return ["accepted","accepted-unassigned","rejected"].includes(request?.status);
}
function openRequestHistory(filter="all"){
  renderRequestHistoryModal(filter);
}
function renderRequestHistoryModal(filter="all",showFilters=false){
  document.querySelector(".request-history-overlay")?.remove();
  const overlay=document.createElement("div");
  overlay.className="edit-overlay request-history-overlay";
  const modal=document.createElement("section");
  modal.className="panel-card edit-modal request-history-modal";
  const header=document.createElement("div");
  header.className="request-history-header";
  const heading=document.createElement("div");
  const eyebrow=document.createElement("span");
  eyebrow.className="eyebrow";eyebrow.textContent="DEMANDES TRAITÉES";
  const title=document.createElement("h2");title.textContent="Historique des demandes";
  heading.append(eyebrow,title);
  const close=document.createElement("button");close.type="button";close.className="small-button";close.textContent="Fermer";
  close.onclick=()=>overlay.remove();
  header.append(heading,close);modal.appendChild(header);
  const filters=document.createElement("div");filters.className="request-history-filters";
  [["all","Toutes"],["accepted","Acceptées"],["rejected","Refusées"]].forEach(([value,label])=>{
    const button=document.createElement("button");button.type="button";button.textContent=label;
    button.className="small-button"+(filter===value?" active":"");
    button.setAttribute("aria-pressed",String(filter===value));
    button.onclick=()=>renderRequestHistoryModal(value,true);
    filters.appendChild(button);
  });
  const filterToggle=document.createElement("button");filterToggle.type="button";filterToggle.className="small-button";filterToggle.textContent="Filtrer";filterToggle.setAttribute("aria-expanded",String(showFilters));filterToggle.onclick=()=>renderRequestHistoryModal(filter,!showFilters);
  modal.appendChild(filterToggle);
  if(showFilters)modal.appendChild(filters);
  const list=document.createElement("div");list.className="request-history-list";
  const records=reservationRequests
    .filter(isCompletedRequest)
    .filter(request=>filter==="all"||(filter==="accepted"?["accepted","accepted-unassigned"].includes(request.status):request.status==="rejected"))
    .sort((a,b)=>new Date(b.resolvedAt||b.createdAt||0)-new Date(a.resolvedAt||a.createdAt||0));
  if(!records.length){
    const empty=document.createElement("p");empty.className="empty-state";empty.textContent="Aucune demande dans cette catégorie.";
    list.appendChild(empty);
  }
  records.forEach(request=>{
    const card=document.createElement("article");card.className="request-history-card";
    const title=document.createElement("strong");title.textContent=request.name+" · "+request.guests+" personne(s)";
    const date=document.createElement("p");date.textContent=formatDate(request.date);
    const contact=document.createElement("p");contact.textContent=(request.phone||"Téléphone non fourni")+" — "+(request.email||"E-mail non fourni");
    const status=document.createElement("span");status.className="status-pill "+(request.status==="rejected"?"rejected":"accepted");
    status.textContent=request.status==="rejected"?"Refusée":request.status==="accepted-unassigned"?"Acceptée · table à attribuer":"Acceptée";
    card.append(title,date,contact,status);
    if(request.notes){const notes=document.createElement("p");notes.textContent="Message : "+request.notes;card.appendChild(notes);}
    if(request.status==="accepted-unassigned"){
      const assign=document.createElement("button");assign.type="button";assign.className="small-button";assign.textContent="Attribuer une table";
      assign.onclick=()=>{overlay.remove();assignRequestTable(request.id);};
      card.appendChild(assign);
    }
    list.appendChild(card);
  });
  modal.appendChild(list);overlay.appendChild(modal);
  overlay.addEventListener("click",event=>{if(event.target===overlay)overlay.remove();});
  document.body.appendChild(overlay);
}
function renderRequests() {
  const list = el("requestList");
  if (!list) return;
  list.innerHTML = "";
  const pendingRequests=reservationRequests
    .filter(request=>request.status==="pending"||request.status==="later")
    .sort((a,b)=>new Date(b.createdAt||0)-new Date(a.createdAt||0));
  const toolbar=document.createElement("div");toolbar.className="request-list-toolbar";
  const count=document.createElement("strong");count.textContent=pendingRequests.length+" demande(s) à traiter";
  const historyButton=document.createElement("button");historyButton.type="button";historyButton.className="small-button";
  historyButton.textContent="Historique ("+reservationRequests.filter(isCompletedRequest).length+")";
  historyButton.onclick=()=>openRequestHistory("all");
  toolbar.append(count,historyButton);list.appendChild(toolbar);
  if (!pendingRequests.length) {
    const empty=document.createElement("p");empty.className="empty-state";empty.textContent=reservationRequests.length?"Toutes les demandes ont été traitées. Consultez l'historique.":"Aucune demande reçue pour le moment.";
    list.appendChild(empty);updateDashboard();return;
  }
  pendingRequests.forEach(request => {
    const card = document.createElement("div");
    card.className = "card";
    card.style.marginBottom = "15px";
    const title = document.createElement("h3");title.textContent = request.name;
    const details = document.createElement("p");details.textContent = request.guests + " personne(s) — " + formatDate(request.date);
    const contact = document.createElement("p");contact.textContent = (request.phone || "Téléphone non fourni") + " — " + (request.email || "E-mail non fourni");
    const status = document.createElement("p");status.textContent = "Statut : " + statusLabel(request.status);
    card.append(title, details, contact, status);
    if (request.notes) {const notes = document.createElement("p");notes.textContent = "Message : " + request.notes;card.appendChild(notes);}
    const actions = document.createElement("div");
    const accept = document.createElement("button");accept.textContent = "Accepter";accept.onclick = () => acceptRequest(request.id);
    const later = document.createElement("button");later.textContent = "Traiter plus tard";later.onclick = () => postponeRequest(request.id);
    const reject = document.createElement("button");reject.textContent = "Refuser";reject.onclick = () => rejectRequest(request.id);
    actions.append(accept, later, reject);card.appendChild(actions);list.appendChild(card);
  });
  updateDashboard();
}

function postponeRequest(id) {
  const request = reservationRequests.find(item => item.id === id);
  if (!request) return;
  request.status = "later";
  request.history = request.history || [];
  request.history.unshift({ action: "Demande mise de côté pour traitement ultérieur.", date: new Date().toISOString() });
  saveData();
  renderRequests();
  notify("Demande mise de côté", request.name);
}

function acceptRequest(id) {
  const request = reservationRequests.find(item => item.id === id);
  if (!request) return;

  const availableTableNames = getEffectiveTables().map(table => table.name).join(", ");
  const choice = prompt("Nom ou numéro de table à attribuer immédiatement (" + availableTableNames + "), ou laissez vide pour attribuer plus tard :");
  if (choice === null) return;
  const enteredTable = choice.trim();
  const matchedTable = enteredTable ? findEffectiveTable(enteredTable) : null;
  const table = matchedTable ? matchedTable.name : "";

  if (enteredTable && !matchedTable) {
    alert("Cette table n'existe pas dans le plan de salle.");
    return;
  }
  const error = validateBooking(request.guests, request.date, table);
  if (error) {
    alert(error);
    return;
  }
  if (!confirmTableOverbooking(table, request.date)) return;

  const reservation = {
    id: makeId(), requestId: request.id, name: request.name,
    phone: request.phone, email: request.email, guests: request.guests,
    date: request.date, table, notes: request.notes,

    status: table ? "confirmed" : "unassigned",
    source: "website", history: []
  };
  addHistory(reservation, "Demande client acceptée.");
  reservationsData.push(reservation);

  request.status = table ? "accepted" : "accepted-unassigned";
  request.resolvedAt = new Date().toISOString();
  request.reservationId = reservation.id;
  request.history = request.history || [];
  request.history.unshift({ action: "Demande acceptée.", date: new Date().toISOString() });

  recordMessage("E-mail simulé", request.email || request.phone || request.name,
    "Confirmation de réservation",
    "Votre réservation est acceptée pour " + formatDate(request.date) +
    ". Nombre de personnes : " + request.guests + ". Table : " + (table || "à attribuer") + ".");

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
  const reservation = reservationsData.find(item => item.id === request.reservationId);
  if (!reservation) return;

  const table = prompt("Nom ou numéro de la table à attribuer :");
  if (table === null) return;
  const enteredTable = String(table).trim();
  const matchedTable = findEffectiveTable(enteredTable);
  const normalizedTable = matchedTable ? matchedTable.name : "";
  if (!matchedTable) {
    alert("Cette table n'existe pas dans le plan de salle.");
    return;
  }

  const error = validateBooking(reservation.guests, reservation.date, normalizedTable, reservation.id);
  if (error) {
    alert(error);
    return;
  }
  if (!confirmTableOverbooking(normalizedTable, reservation.date, reservation.id)) return;

  reservation.table = normalizedTable;
  reservation.status = "confirmed";
  addHistory(reservation, "Table " + normalizedTable + " attribuée.");
  request.status = "accepted";
  saveData();

  recordMessage("E-mail simulé", reservation.email || reservation.phone || reservation.name,
    "Table attribuée", "Votre réservation est confirmée. Votre table : " + normalizedTable + ".");
  renderRequests();
  renderReservations();
  notify("Table attribuée", reservation.name + " — Table " + table);
}

function rejectRequest(id) {
  const request = reservationRequests.find(item => item.id === id);
  if (!request) return;
  if (!confirm("Refuser cette demande de réservation ?")) return;

  request.status = "rejected";
  request.resolvedAt = new Date().toISOString();
  request.history = request.history || [];
  request.history.unshift({ action: "Demande refusée.", date: new Date().toISOString() });

  const body = "Bonjour " + request.name + ",\n\n" +
    "Désolé, nous ne sommes pas en capacité d'accepter cette réservation.\n\n" +
    "Pour toute question, vous pouvez contacter le restaurant :\n" +
    "Téléphone : [Numéro du restaurant]\n" +
    "E-mail : [Adresse e-mail du restaurant]\n\nCordialement,\nL'équipe du restaurant";

  recordMessage(request.email ? "E-mail simulé" : "SMS à préparer",
    request.email || request.phone || request.name,
    "Concernant votre demande de réservation", body);
  saveData();
  renderRequests();
  notify("Demande refusée", request.name);
  alert("Demande refusée. Le message de refus a été simulé et enregistré.");
}

// ==========================================
// LISTE ET MODIFICATION DES RESERVATIONS
// ==========================================


let reservationAdminDate = new Date();

function renderReservations() {
  const list = el("reservationList");
  if (!list) return;
  list.replaceChildren();

  const toolbar = document.createElement("div");
  toolbar.className = "reservation-admin-toolbar";
  const dateNav = document.createElement("div");
  dateNav.className = "reservation-admin-date-nav";
  const previous = document.createElement("button");
  previous.type = "button";
  previous.className = "secondary-button";
  previous.textContent = "‹";
  previous.setAttribute("aria-label", "Jour précédent");
  previous.onclick = () => { reservationAdminDate.setDate(reservationAdminDate.getDate()-1); renderReservations(); };
  const dateButton = document.createElement("input");
  dateButton.type = "date";
  dateButton.className = "reservation-admin-date-button";
  dateButton.setAttribute("aria-label","Choisir la date des réservations");
  dateButton.value = localDateKey(reservationAdminDate);
  dateButton.addEventListener("change", () => {
    if(dateButton.value){reservationAdminDate=new Date(dateButton.value+"T12:00:00");renderReservations();}
  });
  const next = document.createElement("button");
  next.type = "button";
  next.className = "secondary-button";
  next.textContent = "›";
  next.setAttribute("aria-label", "Jour suivant");
  next.onclick = () => { reservationAdminDate.setDate(reservationAdminDate.getDate()+1); renderReservations(); };
  dateNav.append(previous,dateButton,next);
  const today=document.createElement("button");today.type="button";today.className="secondary-button";today.textContent="Aujourd'hui";
  today.onclick=()=>{reservationAdminDate=new Date();renderReservations();};
  const add=document.createElement("button");add.type="button";add.className="primary";add.textContent="＋ Nouvelle réservation";
  add.onclick=()=>openStaffReservationModal();
  toolbar.append(dateNav,today,add);
  list.appendChild(toolbar);

  const dayKey=localDateKey(reservationAdminDate);
  const dayReservations=reservationsData.filter(item=>{
    const d=new Date(item.date);return Number.isFinite(d.getTime())&&localDateKey(d)===dayKey;
  }).sort((a,b)=>new Date(a.date)-new Date(b.date));
  const stats=document.createElement("div");stats.className="reservation-admin-stats";
  [
    ["Réservations",dayReservations.filter(r=>r.status!=="cancelled").length],
    ["Couverts",dayReservations.filter(r=>r.status!=="cancelled").reduce((n,r)=>n+(Number(r.guests)||0),0)]
  ].forEach(([label,value])=>{const box=document.createElement("div");box.className="reservation-admin-stat";const strong=document.createElement("strong");strong.textContent=String(value);const small=document.createElement("span");small.textContent=label;box.append(strong,small);stats.appendChild(box);});
  const unassignedCount=reservationsData.filter(r=>!r.table&&!["cancelled","arrived","no_show"].includes(r.status)).length;
  const unassignedButton=document.createElement("button");unassignedButton.type="button";unassignedButton.className="reservation-admin-stat reservation-admin-unassigned-button";
  const unassignedValue=document.createElement("strong");unassignedValue.textContent=String(unassignedCount);
  const unassignedLabel=document.createElement("span");unassignedLabel.textContent="Tables à attribuer";
  unassignedButton.append(unassignedValue,unassignedLabel);
  unassignedButton.onclick=openUnassignedReservationsModal;
  unassignedButton.setAttribute("aria-label",unassignedCount+" réservation(s) sans table. Ouvrir la liste.");
  stats.appendChild(unassignedButton);
  list.appendChild(stats);

  const calendar=document.createElement("section");calendar.className="reservation-admin-calendar";
  const heading=document.createElement("div");heading.className="reservation-admin-calendar-heading";
  const headingTitle=document.createElement("div");const kicker=document.createElement("span");kicker.className="eyebrow";kicker.textContent="CALENDRIER DES RÉSERVATIONS";
  const h2=document.createElement("h2");h2.textContent="Planning journalier";headingTitle.append(kicker,h2);
  const count=document.createElement("span");count.className="reservation-admin-count";count.textContent=dayReservations.length+" réservation(s)";
  heading.append(headingTitle,count);calendar.appendChild(heading);
  const grid=document.createElement("div");grid.className="reservation-admin-grid";
  const head=document.createElement("div");head.className="reservation-admin-row reservation-admin-head";
  const timeHead=document.createElement("div");timeHead.textContent="Heure";const slotHead=document.createElement("div");slotHead.textContent="Réservations";
  head.append(timeHead,slotHead);grid.appendChild(head);
  const services=getServicesForDate(dayKey);
  const serviceHours=services.flatMap(service=>{
    const from=Number(service.start.slice(0,2)),to=Math.ceil(Number(service.end.slice(0,2))+(Number(service.end.slice(3,5))?1:0));
    return Array.from({length:Math.max(0,to-from)},(_,offset)=>from+offset);
  });
  const hourList=[...new Set(serviceHours)].sort((a,b)=>a-b);
  (hourList.length?hourList:Array.from({length:14},(_,n)=>10+n)).forEach(hour=>{
    const row=document.createElement("div");row.className="reservation-admin-row";
    const time=document.createElement("div");time.className="reservation-admin-time";time.textContent=String(hour).padStart(2,"0")+":00";
    const slot=document.createElement("div");slot.className="reservation-admin-slot";
    const matches=dayReservations.filter(item=>new Date(item.date).getHours()===hour);
    if(matches.length){
      matches.forEach(item=>{
        const chip=document.createElement("button");chip.type="button";chip.className="reservation-admin-chip";
        chip.textContent=new Date(item.date).toLocaleTimeString("fr-FR",{hour:"2-digit",minute:"2-digit"})+" · "+item.name+" · "+(item.guests||0)+" pers.";
        chip.onclick=()=>openReservationAdminDetails(item.id);slot.appendChild(chip);
      });
    }else{
      const addSlot=document.createElement("button");addSlot.type="button";addSlot.className="reservation-admin-add-slot";addSlot.textContent="+ Ajouter";
      addSlot.onclick=()=>openStaffReservationModal(localDateKey(reservationAdminDate)+"T"+String(hour).padStart(2,"0")+":00");
      slot.appendChild(addSlot);
    }
    row.append(time,slot);grid.appendChild(row);
  });
  calendar.appendChild(grid);list.appendChild(calendar);

  const upcoming=document.createElement("section");upcoming.className="reservation-admin-upcoming";
  const upcomingTitle=document.createElement("h2");upcomingTitle.textContent="Réservations du jour";upcoming.appendChild(upcomingTitle);
  if(!dayReservations.length){const empty=document.createElement("p");empty.className="muted";empty.textContent="Aucune réservation pour cette journée.";upcoming.appendChild(empty);}
  dayReservations.forEach(reservation=>{
    const card=document.createElement("article");card.className="reservation-admin-card";
    const main=document.createElement("div");main.className="reservation-admin-card-main";
    const title=document.createElement("strong");title.textContent=reservation.name+" · "+(reservation.guests||0)+" pers.";
    const details=document.createElement("p");details.textContent=new Date(reservation.date).toLocaleTimeString("fr-FR",{hour:"2-digit",minute:"2-digit"})+" · "+(reservation.table?"Table "+reservation.table:"Table à attribuer");
    const contact=document.createElement("small");contact.textContent=[reservation.phone,reservation.email].filter(Boolean).join(" · ")||"Aucun contact renseigné";
    const status=document.createElement("span");status.className="reservation-admin-status";status.textContent=statusLabel(reservation.status);
    main.append(title,details,contact,status);card.appendChild(main);
    const actions=document.createElement("div");actions.className="reservation-admin-actions";
    const detailsBtn=document.createElement("button");detailsBtn.type="button";detailsBtn.textContent="Détails";detailsBtn.onclick=()=>openReservationAdminDetails(reservation.id);
    actions.appendChild(detailsBtn);
    if(!["cancelled","arrived"].includes(reservation.status)){
      const arrived=document.createElement("button");arrived.type="button";arrived.className="primary";arrived.textContent="Arrivé";arrived.onclick=()=>markReservationArrived(reservation.id);
      const edit=document.createElement("button");edit.type="button";edit.textContent="Modifier";edit.onclick=()=>openReservationEdit(reservation.id);
      const cancel=document.createElement("button");cancel.type="button";cancel.className="danger-button";cancel.textContent="Annuler";cancel.onclick=()=>cancelReservation(reservation.id);
      actions.append(arrived,edit,cancel);
    }
    card.appendChild(actions);upcoming.appendChild(card);
  });
  list.appendChild(upcoming);
  const historical=document.createElement("section");historical.className="reservation-admin-upcoming reservation-admin-history";
  const historyTitle=document.createElement("h2");historyTitle.textContent="Historique des réservations";historical.appendChild(historyTitle);
  const oldReservations=reservationsData.filter(item=>{
    const d=new Date(item.date);
    return Number.isFinite(d.getTime())&&localDateKey(d)===dayKey&&["arrived","cancelled","no_show"].includes(item.status);
  }).sort((a,b)=>new Date(a.date)-new Date(b.date));
  if(!oldReservations.length){const empty=document.createElement("p");empty.className="muted";empty.textContent="Aucune réservation arrivée, annulée ou marquée absente pour cette journée.";historical.appendChild(empty);}
  oldReservations.forEach(item=>{
    const line=document.createElement("article");line.className="reservation-admin-card";
    const info=document.createElement("div");info.className="reservation-admin-card-main";
    const name=document.createElement("strong");name.textContent=item.name+" · "+(item.guests||0)+" pers.";
    const meta=document.createElement("p");meta.textContent=new Date(item.date).toLocaleTimeString("fr-FR",{hour:"2-digit",minute:"2-digit"})+" · "+(item.table?"Table "+item.table:"Table non attribuée")+" · "+statusLabel(item.status);
    info.append(name,meta);line.appendChild(info);
    const actions=document.createElement("div");actions.className="reservation-admin-actions";
    const details=document.createElement("button");details.type="button";details.textContent="Détails";details.onclick=()=>openReservationAdminDetails(item.id);
    const edit=document.createElement("button");edit.type="button";edit.textContent="Modifier";edit.onclick=()=>openReservationEdit(item.id);
    actions.append(details,edit);line.appendChild(actions);historical.appendChild(line);
  });
  list.appendChild(historical);
}


function getUnassignedReservations(){
  return reservationsData
    .filter(item=>!item.table&&!["cancelled","arrived","no_show"].includes(item.status))
    .sort((a,b)=>new Date(a.date)-new Date(b.date));
}

function openUnassignedReservationsModal(){
  document.querySelector(".unassigned-reservations-overlay")?.remove();
  const overlay=document.createElement("div");overlay.className="edit-overlay unassigned-reservations-overlay";
  const panel=document.createElement("section");panel.className="panel-card edit-modal unassigned-reservations-modal";
  panel.setAttribute("role","dialog");panel.setAttribute("aria-modal","true");
  const header=document.createElement("div");header.className="unassigned-reservations-header";
  const title=document.createElement("h2");title.textContent="Réservations sans table";
  const close=document.createElement("button");close.type="button";close.className="secondary-button";close.textContent="Fermer";close.onclick=()=>overlay.remove();
  header.append(title,close);panel.appendChild(header);
  const records=getUnassignedReservations();
  const count=document.createElement("p");count.className="muted";count.textContent=records.length+" réservation(s) à attribuer";panel.appendChild(count);
  const list=document.createElement("div");list.className="unassigned-reservations-list";
  if(!records.length){const empty=document.createElement("p");empty.className="empty-state";empty.textContent="Toutes les réservations ont une table attribuée.";list.appendChild(empty);}
  records.forEach(reservation=>{
    const card=document.createElement("button");card.type="button";card.className="unassigned-reservation-option";
    const main=document.createElement("span");main.className="unassigned-reservation-main";
    const name=document.createElement("strong");name.textContent=reservation.name||"Client";
    const meta=document.createElement("span");meta.textContent=(Number(reservation.guests)||0)+" couvert(s) · "+formatDate(reservation.date);
    main.append(name,meta);
    const note=document.createElement("span");note.className="unassigned-reservation-note";note.textContent=reservation.notes?"Note : "+reservation.notes:"Aucune note";
    const arrow=document.createElement("span");arrow.className="unassigned-reservation-arrow";arrow.textContent="›";
    card.append(main,note,arrow);card.onclick=()=>{overlay.remove();openAssignReservationTableModal(reservation.id);};list.appendChild(card);
  });
  panel.appendChild(list);overlay.appendChild(panel);
  overlay.addEventListener("click",event=>{if(event.target===overlay)overlay.remove();});
  document.body.appendChild(overlay);
}

function openAssignReservationTableModal(id){
  const reservation=reservationsData.find(item=>item.id===id);
  if(!reservation)return;
  document.querySelector(".assign-reservation-overlay")?.remove();
  const overlay=document.createElement("div");overlay.className="edit-overlay assign-reservation-overlay";
  const panel=document.createElement("section");panel.className="panel-card edit-modal assign-reservation-modal";
  panel.setAttribute("role","dialog");panel.setAttribute("aria-modal","true");
  const title=document.createElement("h2");title.textContent="Attribuer une table";
  const summary=document.createElement("p");summary.className="muted";
  summary.textContent=reservation.name+" · "+(Number(reservation.guests)||0)+" couvert(s) · "+formatDate(reservation.date);
  const note=document.createElement("p");note.className="assign-reservation-note";note.textContent=reservation.notes?"Note : "+reservation.notes:"Aucune note pour cette réservation.";
  const label=document.createElement("label");label.textContent="Choisir une table";
  const select=document.createElement("select");select.id="unassignedReservationTable";
  populateTableSelect(select,Number(reservation.guests),reservation.date,reservation.id);
  const actions=document.createElement("div");actions.className="reservation-admin-actions";
  const cancel=document.createElement("button");cancel.type="button";cancel.className="secondary-button";cancel.textContent="Retour";cancel.onclick=()=>{overlay.remove();openUnassignedReservationsModal();};
  const save=document.createElement("button");save.type="button";save.className="primary";save.textContent="Attribuer la table";
  save.onclick=()=>{
    const table=select.value;
    if(!table){alert("Choisissez une table.");return;}
    const error=validateBooking(Number(reservation.guests),reservation.date,table,reservation.id);
    if(error){alert(error);return;}
    if(!confirmTableOverbooking(table,reservation.date,reservation.id))return;
    reservation.table=table;reservation.status="confirmed";
    addHistory(reservation,"Table "+table+" attribuée depuis la liste des réservations sans table.");
    if(reservation.requestId){
      const request=reservationRequests.find(item=>item.id===reservation.requestId);
      if(request){request.status="accepted";request.history=request.history||[];request.history.unshift({action:"Table "+table+" attribuée.",date:new Date().toISOString()});}
    }
    saveData();overlay.remove();renderReservations();renderRequests();updateDashboard();
    notify("Table attribuée",reservation.name+" — Table "+table);
  };
  actions.append(cancel,save);panel.append(title,summary,note,label,select,actions);
  overlay.appendChild(panel);overlay.addEventListener("click",event=>{if(event.target===overlay)overlay.remove();});
  document.body.appendChild(overlay);
  requestAnimationFrame(()=>select.focus());
}

function openReservationAdminDetails(id){
  const reservation=reservationsData.find(item=>item.id===id);if(!reservation)return;
  const overlay=document.createElement("div");overlay.className="edit-overlay reservation-admin-overlay";
  const panel=document.createElement("section");panel.className="panel-card edit-modal reservation-admin-detail";
  panel.setAttribute("role","dialog");panel.setAttribute("aria-modal","true");
  const render=()=>{
    panel.replaceChildren();
    const title=document.createElement("h2");title.textContent=reservation.name+" · "+(reservation.guests||0)+" personne(s)";
    const makeLine=(label,value)=>{const p=document.createElement("p");p.textContent=label+" : "+(value||"Non renseigné");return p;};
    panel.append(title,makeLine("Date et heure",formatDate(reservation.date)),makeLine("Téléphone",reservation.phone),makeLine("E-mail",reservation.email),makeLine("Table",reservation.table||"À attribuer"),makeLine("Note",reservation.notes),makeLine("Statut",statusLabel(reservation.status)));
    const actions=document.createElement("div");actions.className="reservation-admin-actions";
    const close=document.createElement("button");close.type="button";close.textContent="Fermer";close.onclick=()=>overlay.remove();
    const edit=document.createElement("button");edit.type="button";edit.className="primary";edit.textContent="Modifier";edit.onclick=()=>{overlay.remove();openReservationEdit(id);};
    const history=document.createElement("button");history.type="button";history.textContent="Historique";history.onclick=()=>showReservationHistory(id);
    actions.append(close,edit,history);
    if(!["cancelled","arrived"].includes(reservation.status)){
      const arrived=document.createElement("button");arrived.type="button";arrived.className="primary";arrived.textContent="Marquer arrivé";arrived.onclick=()=>{overlay.remove();markReservationArrived(id);};
      const cancel=document.createElement("button");cancel.type="button";cancel.className="danger-button";cancel.textContent="Annuler";cancel.onclick=()=>{overlay.remove();cancelReservation(id);};
      actions.append(arrived,cancel);
    }
    panel.appendChild(actions);
  };
  render();overlay.appendChild(panel);
  overlay.addEventListener("click",event=>{if(event.target===overlay)overlay.remove();});document.body.appendChild(overlay);
}
function openReservationEdit(id) {
  const reservation = reservationsData.find(item => item.id === id);
  if (!reservation) return;
  editingReservationId = id;

  el("editReservationName").value = reservation.name;
  el("editReservationPhone").value = reservation.phone || "";
  el("editReservationEmail").value = reservation.email || "";
  el("editReservationGuests").value = reservation.guests;
  el("editReservationDate").value = reservation.date;
  el("editReservationNotes").value = reservation.notes || "";

  populateTableSelect(el("editReservationTable"), reservation.guests,
    reservation.date, reservation.id, reservation.table || "");

  const panel = el("editReservationPanel");
  panel.hidden = false;
  panel.scrollIntoView({ behavior: "smooth" });
}

function closeReservationEdit() {
  if (el("editReservationPanel")) el("editReservationPanel").hidden = true;
  editingReservationId = null;
}

function saveReservationEdit() {
  const reservation = reservationsData.find(item => item.id === editingReservationId);
  if (!reservation) return;

  const name = el("editReservationName").value.trim();
  const phone = el("editReservationPhone").value.trim();
  const email = el("editReservationEmail").value.trim();
  const guests = Number(el("editReservationGuests").value);
  const date = el("editReservationDate").value;
  const table = el("editReservationTable").value;
  const notes = el("editReservationNotes").value.trim();

  if (!name) {
    alert("Le nom du client est obligatoire.");
    return;
  }
  if (!Number.isInteger(guests) || guests < 1 || !date || !Number.isFinite(new Date(date).getTime())) {
    alert("Vérifiez le nombre de personnes et la date.");
    return;
  }
  const changes = [];
  if (reservation.name !== name) changes.push("Nom modifié");
  if (Number(reservation.guests) !== guests) changes.push("Nombre de personnes : " + guests);
  if (reservation.date !== date) changes.push("Nouvelle date et heure : " + formatDate(date));
  if (String(reservation.table || "") !== table) changes.push("Nouvelle table : " + (table || "à attribuer"));

  const previousStatus = reservation.status;
  const preservedStatus = ["arrived", "cancelled", "no_show"].includes(previousStatus);
  Object.assign(reservation, {
    name, phone, email, guests, date, table, notes,
    status: preservedStatus ? previousStatus : (table ? "confirmed" : "unassigned")
  });

  if (changes.length) {
    addHistory(reservation, changes.join(" ; "));
    if (reservation.source === "website") {
      recordMessage(email ? "E-mail simulé" : "SMS à préparer", email || phone || name,
        "Modification de votre réservation",
        "Votre réservation a été modifiée :\n" + changes.join("\n"));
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
  alert("Historique de " + reservation.name + " :\n\n" +
    (history.length
      ? history.map(item => formatDate(item.date) + " — " + item.action).join("\n")
      : "Aucun historique."));
}


function chooseReservationOwner(reservation, employees) {
  return new Promise(resolve => {
    document.querySelector(".reservation-owner-overlay")?.remove();
    const overlay=document.createElement("div");overlay.className="edit-overlay reservation-owner-overlay";
    const panel=document.createElement("section");panel.className="panel-card edit-modal";
    panel.setAttribute("role","dialog");panel.setAttribute("aria-modal","true");
    const title=document.createElement("h2");title.textContent="Choisir le propriétaire";
    const description=document.createElement("p");description.className="muted";description.textContent="Qui sera responsable de la table de "+reservation.name+" ?";
    const select=document.createElement("select");select.style.width="100%";
    select.add(new Option("Sélectionner un employé",""));
    employees.forEach(item=>{const name=[item.firstName,item.lastName].filter(Boolean).join(" ").trim();if(item.id&&name)select.add(new Option(name,item.id));});
    const actions=document.createElement("div");actions.className="modal-actions";
    const finish=value=>{overlay.remove();resolve(value);};
    const cancel=document.createElement("button");cancel.type="button";cancel.textContent="Annuler";cancel.onclick=()=>finish(null);
    const confirmButton=document.createElement("button");confirmButton.type="button";confirmButton.className="primary";confirmButton.textContent="Continuer";confirmButton.onclick=()=>{if(!select.value){alert("Choisis un propriétaire.");return;}finish(select.value);};
    actions.append(cancel,confirmButton);panel.append(title,description,select,actions);overlay.appendChild(panel);
    overlay.addEventListener("click",event=>{if(event.target===overlay)finish(null);});document.body.appendChild(overlay);select.focus();
  });
}
async function markReservationArrived(id) {
  const index=reservationsData.findIndex(item=>item.id===id);if(index<0)return;
  const reservation=reservationsData[index];
  const employees=(employeesData||[]).filter(item=>item&&item.id&&item.firstName);
  if(!employees.length){alert("Aucun employé n'est enregistré. Ajoute d'abord un employé dans l'administration.");return;}
  const ownerId=await chooseReservationOwner(reservation,employees);if(!ownerId)return;
  if(!confirm("Marquer la réservation de "+reservation.name+" comme arrivée et ouvrir sa table au nom de l'employé sélectionné ?"))return;
  const owner=employees.find(item=>String(item.id)===String(ownerId));const ownerName=[owner?.firstName,owner?.lastName].filter(Boolean).join(" ").trim();
  if(reservation.table){
    const table=findEffectiveTable(reservation.table);
    if(table){if(floorPlanConfiguredData)floorPlanTableStatesData[table.id]=true;else if(Number.isInteger(table.legacyIndex))tablesData[table.legacyIndex]=true;}
    const {payload,map}=getAdminEmployeeSessionMap();
    const entry=map[ownerId]&&typeof map[ownerId]==="object"?map[ownerId]:{employee:owner,activeTables:[],completedOrders:[]};
    entry.employee=owner;entry.activeTables=Array.isArray(entry.activeTables)?entry.activeTables:[];
    const existing=entry.activeTables.find(session=>String(session.tableName||"").toLocaleLowerCase("fr-FR")===String(reservation.table).toLocaleLowerCase("fr-FR"));
    if(existing){existing.guests=(Number(existing.guests)||0)+(Number(reservation.guests)||0);existing.reservationIds=[...(existing.reservationIds||[]),reservation.id];existing.reservationNames=[...(existing.reservationNames||[]),reservation.name];}
    else entry.activeTables.unshift({id:"session-arrival-"+Date.now().toString(36)+Math.random().toString(36).slice(2,7),tableName:String(reservation.table),guests:Math.max(1,Number(reservation.guests)||1),openedAt:new Date().toISOString(),employeeName:ownerName,employeeSessionKey:String(ownerId),ownerInviteId:String(ownerId),items:[],arrivedReservation:true,reservationId:reservation.id,reservationName:reservation.name,floorTableId:table?.id||""});
    map[ownerId]=entry;payload.employeePadSessionsByEmployee=map;
    const entries=Object.values(map).filter(item=>item&&typeof item==="object");
    employeePadSessionsData={employee:null,activeTables:entries.flatMap(item=>item.activeTables||[]),completedOrders:entries.flatMap(item=>item.completedOrders||[]),updatedAt:new Date().toISOString()};
    localStorage.setItem(STORAGE_KEY,JSON.stringify(payload));
  }
  reservation.status="arrived";reservation.ownerInviteId=ownerId;reservation.ownerName=ownerName;
  addHistory(reservation,"Client marqué comme arrivé. Propriétaire de la table : "+ownerName+".");
  saveData();renderReservations();initializeTables();updateAllTableSelects();updateDashboard();
  notify("Client arrivé",reservation.name+(reservation.table?" — Table "+reservation.table+" attribuée à "+ownerName+".":" — Propriétaire : "+ownerName+"."));
}

function cancelReservation(id) {
  const index = reservationsData.findIndex(item => item.id === id);
  if (index < 0) return;
  const reservation = reservationsData[index];
  if (!confirm("Annuler la réservation de " + reservation.name + " ?")) return;

  reservation.status = "cancelled";
  addHistory(reservation, "Réservation annulée depuis Atlas Admin.");
  if (reservation.source === "website") {
    recordMessage(reservation.email ? "E-mail simulé" : "SMS à préparer",
      reservation.email || reservation.phone || reservation.name,
      "Annulation de réservation",
      "Votre réservation a été annulée. Pour toute question, contactez le restaurant.");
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
  const list = el("notificationList");
  const count = el("notificationCount");
  if (!list || !count) return;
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
  const panel = el("notificationPanel");
  if (!panel) return;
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
  const list = el("messageList");
  if (!list) return;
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
// EDITEUR VISUEL DU PLAN DE SALLE
// ==========================================

function cloneFloorPlans(source) {
  return JSON.parse(JSON.stringify(source || { interior: [], terrace: [] }));
}

function floorPlanItems(area = floorPlanArea) {
  if (!floorPlanWorkingData) floorPlanWorkingData = cloneFloorPlans(floorPlansData);
  if (!Array.isArray(floorPlanWorkingData[area])) floorPlanWorkingData[area] = [];
  return floorPlanWorkingData[area];
}

function floorPlanAllTables(source = floorPlanWorkingData || floorPlansData) {
  return Object.keys(source || {}).flatMap(roomId =>
    (source[roomId] || []).filter(item => item.type === "table")
  );
}

function countFloorPlanSeats(source = floorPlanWorkingData || floorPlansData) {
  return floorPlanAllTables(source).reduce((sum, item) => sum + (Number(item.seats) || 0), 0);
}

function countFloorPlanTables(area, source = floorPlanWorkingData || floorPlansData) {
  return (source?.[area] || []).filter(item => item.type === "table").length;
}

function getFloorPlanRooms(rooms = floorPlanRoomsData, plans = floorPlansData) {
  return (Array.isArray(rooms) ? rooms : []).filter(room =>
    room && room.id && Array.isArray(plans?.[room.id])
  );
}

function updateFloorPlanSummary() {
  const total = countFloorPlanSeats(floorPlanWorkingData || floorPlansData);
  if (el("floorPlanTotalSeats")) el("floorPlanTotalSeats").textContent = String(total);
  if (el("floorPlanEditorSeats")) el("floorPlanEditorSeats").textContent = String(total);
}

function renderFloorPlanOverview() {
  updateFloorPlanSummary();
  const status = el("floorPlanStatus");
  const button = el("createFloorPlanButton");
  if (status) {
    status.textContent = floorPlanConfiguredData
      ? "Plan personnalisé enregistré · " + floorPlanAllTables(floorPlansData).length + " table(s) · " + floorPlanRoomsData.length + " salle(s)"
      : "Aucun plan personnalisé enregistré";
  }
  if (button) button.textContent = floorPlanConfiguredData ? "Modifier le plan de salle" : "Créer le plan de salle";

  const grid = el("floorPlanOverviewGrid");
  if (!grid) return;
  grid.innerHTML = "";
  getFloorPlanRooms().forEach(room => {
    const items = (floorPlansData[room.id] || []).filter(item => item.type === "table");
    const seats = items.reduce((sum, item) => sum + (Number(item.seats) || 0), 0);
    const card = document.createElement("article");
    card.className = "panel-card floor-plan-overview-card";
    const heading = document.createElement("div");
    heading.className = "floor-plan-overview-heading";
    const headingMain = document.createElement("div");
    const icon = document.createElement("span");
    icon.className = "floor-plan-overview-icon";
    icon.textContent = room.kind === "terrace" ? "☀" : room.kind === "interior" ? "⌂" : "▦";
    const title = document.createElement("h3");
    title.textContent = room.name;
    const count = document.createElement("span");
    count.textContent = items.length + " table(s)";
    headingMain.append(icon, title);
    heading.append(headingMain, count);
    const capacity = document.createElement("p");
    const strong = document.createElement("strong");
    strong.textContent = String(seats);
    capacity.append(strong, document.createTextNode(" couverts"));
    const preview = document.createElement("div");
    preview.className = "floor-plan-preview-list";
    if (!floorPlanConfiguredData || !items.length) {
      const empty = document.createElement("p");
      empty.className = "floor-plan-empty";
      empty.textContent = floorPlanConfiguredData ? "Aucune table dans cette salle." : "Aperçu disponible après la création du plan.";
      preview.appendChild(empty);
    } else {
      items.forEach(item => {
        const chip = document.createElement("span");
        chip.className = "floor-plan-table-chip";
        chip.textContent = tableLabel(item.name) + " · " + item.seats + " places";
        preview.appendChild(chip);
      });
    }
    card.append(heading, capacity, preview);
    grid.appendChild(card);
  });
}

function openFloorPlanEditor() {
  floorPlanWorkingData = cloneFloorPlans(floorPlansData);
  floorPlanWorkingRoomsData = JSON.parse(JSON.stringify(floorPlanRoomsData));
  floorPlanWorkingTableStatesData = { ...floorPlanTableStatesData };
  floorPlanEditorOpen = true;
  floorPlanArea = floorPlanWorkingRoomsData[0]?.id || "interior";
  floorPlanTool = "select";
  floorPlanSelectedItemId = null;
  floorPlanPendingTable = null;
  floorPlanDraftData = null;
  floorPlanInteractionData = null;

  const overlay = el("floorPlanEditor");
  if (!overlay) return;
  overlay.hidden = false;
  document.body.classList.add("floor-plan-editing");
  renderFloorPlanAreaTabs();
  setFloorPlanTool("select");
  renderFloorPlanCanvas();
  updateFloorPlanSummary();
  updateFloorPlanSelectionPanel();
}

function closeFloorPlanEditor() {
  if (!floorPlanEditorOpen) return;
  const changed = JSON.stringify(floorPlanWorkingData) !== JSON.stringify(floorPlansData);
  if (changed && !confirm("Fermer sans enregistrer les modifications du plan ?")) return;
  const overlay = el("floorPlanEditor");
  if (overlay) overlay.hidden = true;
  document.body.classList.remove("floor-plan-editing");
  floorPlanEditorOpen = false;
  floorPlanWorkingData = null;
  floorPlanWorkingRoomsData = null;
  floorPlanWorkingTableStatesData = null;
  floorPlanPendingTable = null;
  floorPlanDraftData = null;
  floorPlanInteractionData = null;
  floorPlanSelectedItemId = null;
}

function saveFloorPlan() {
  if (floorPlanPendingTable) {
    alert("Placez d'abord la table sur le plan, ou annulez son placement.");
    return;
  }
  const names = new Set();
  for (const table of floorPlanAllTables()) {
    const normalized = String(table.name || "").trim().toLocaleLowerCase("fr-FR");
    if (!normalized || names.has(normalized)) {
      alert("Chaque table doit avoir un nom ou un numéro unique dans tout le restaurant.");
      return;
    }
    names.add(normalized);
    const seats = Number(table.seats);
    if (!Number.isInteger(seats) || seats < 1 || seats > 50) {
      alert("Chaque table doit avoir une capacité comprise entre 1 et 50 couverts.");
      return;
    }
  }

  const previousTablesById = new Map(
    floorPlanAllTables(floorPlansData).map(table => [table.id, table])
  );
  floorPlanAllTables().forEach(newTable => {
    const previous = previousTablesById.get(newTable.id);
    if (!previous || previous.name === newTable.name) return;
    reservationsData.forEach(reservation => {
      if (normalizeTableName(reservation.table) === normalizeTableName(previous.name)) {
        reservation.table = newTable.name;
        addHistory(reservation, "Table renommée : " + previous.name + " → " + newTable.name + ".");
      }
    });
  });
  floorPlansData = cloneFloorPlans(floorPlanWorkingData);
  floorPlanRoomsData = JSON.parse(JSON.stringify(floorPlanWorkingRoomsData || floorPlanRoomsData));
  floorPlanTableStatesData = { ...(floorPlanWorkingTableStatesData || {}) };
  floorPlanConfiguredData = true;
  const currentIds = new Set(floorPlanAllTables(floorPlansData).map(table => table.id));
  Object.keys(floorPlanTableStatesData).forEach(id => {
    if (!currentIds.has(id)) delete floorPlanTableStatesData[id];
  });

  saveData();
  closeFloorPlanEditorAfterSave();
  renderFloorPlanOverview();
  renderTableCapacities();
  initializeTables();
  updateAllTableSelects();
  updateDashboard();
  alert("Plan de salle enregistré. Les tables sont maintenant synchronisées avec la rubrique Tables.");
}

function closeFloorPlanEditorAfterSave() {
  const overlay = el("floorPlanEditor");
  if (overlay) overlay.hidden = true;
  document.body.classList.remove("floor-plan-editing");
  floorPlanEditorOpen = false;
  floorPlanWorkingData = null;
  floorPlanWorkingRoomsData = null;
  floorPlanWorkingTableStatesData = null;
  floorPlanPendingTable = null;
  floorPlanDraftData = null;
  floorPlanInteractionData = null;
  floorPlanSelectedItemId = null;
}

function setFloorPlanArea(area) {
  if (!getFloorPlanRooms(floorPlanWorkingRoomsData, floorPlanWorkingData).some(room => room.id === area)) return;
  floorPlanArea = area;
  floorPlanSelectedItemId = null;
  floorPlanDraftData = null;
  floorPlanInteractionData = null;
  renderFloorPlanAreaTabs();
  renderFloorPlanCanvas();
  updateFloorPlanSelectionPanel();
  updateFloorPlanSummary();
}

function renderFloorPlanAreaTabs() {
  const tabs = el("floorPlanEditorAreaTabs");
  const rooms = getFloorPlanRooms(floorPlanWorkingRoomsData, floorPlanWorkingData);
  if (tabs) {
    tabs.innerHTML = "";
    rooms.forEach(room => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "floor-plan-room-tab" + (floorPlanArea === room.id ? " selected" : "");
      button.textContent = (room.kind === "terrace" ? "☀ " : room.kind === "interior" ? "⌂ " : "▦ ") + room.name;
      button.setAttribute("aria-pressed", String(floorPlanArea === room.id));
      button.onclick = () => setFloorPlanArea(room.id);
      tabs.appendChild(button);
    });
    const add = document.createElement("button");
    add.type = "button"; add.className = "floor-plan-room-action";
    add.textContent = "+ Ajouter une salle"; add.onclick = addFloorPlanRoom; tabs.appendChild(add);
    const rename = document.createElement("button");
    rename.type = "button"; rename.className = "floor-plan-room-action";
    rename.textContent = "Renommer"; rename.onclick = renameFloorPlanRoom; tabs.appendChild(rename);
    const remove = document.createElement("button");
    remove.type = "button"; remove.className = "floor-plan-room-action danger-button";
    remove.textContent = "Supprimer"; remove.onclick = deleteFloorPlanRoom; tabs.appendChild(remove);
  }
  const room = rooms.find(item => item.id === floorPlanArea);
  const title = el("floorPlanEditorAreaTitle");
  if (title) title.textContent = room ? room.name : "Plan de salle";
}

function addFloorPlanRoom() {
  const name = prompt("Nom de la nouvelle salle (ex. Salle étage, Salon privé) :");
  if (name === null) return;
  const trimmed = name.trim();
  if (!trimmed) return alert("Saisissez un nom pour cette salle.");
  if (getFloorPlanRooms(floorPlanWorkingRoomsData, floorPlanWorkingData)
      .some(room => room.name.toLocaleLowerCase("fr-FR") === trimmed.toLocaleLowerCase("fr-FR"))) {
    return alert("Une salle porte déjà ce nom.");
  }
  const id = "room-" + makeId();
  floorPlanWorkingRoomsData.push({ id, name: trimmed, kind: "room" });
  floorPlanWorkingData[id] = [];
  floorPlanArea = id;
  floorPlanSelectedItemId = null;
  floorPlanDraftData = null;
  floorPlanInteractionData = null;
  renderFloorPlanAreaTabs();
  setFloorPlanTool("select");
  renderFloorPlanCanvas();
  updateFloorPlanSelectionPanel();
  updateFloorPlanSummary();
}

function renameFloorPlanRoom() {
  const rooms = getFloorPlanRooms(floorPlanWorkingRoomsData, floorPlanWorkingData);
  const room = rooms.find(item => item.id === floorPlanArea);
  if (!room) return;
  const name = prompt("Nouveau nom de la salle :", room.name);
  if (name === null) return;
  const trimmed = name.trim();
  if (!trimmed) return alert("Le nom de la salle ne peut pas être vide.");
  if (rooms.some(item => item.id !== room.id &&
      item.name.toLocaleLowerCase("fr-FR") === trimmed.toLocaleLowerCase("fr-FR"))) {
    return alert("Une autre salle porte déjà ce nom.");
  }
  room.name = trimmed;
  renderFloorPlanAreaTabs();
}

function deleteFloorPlanRoom() {
  const rooms = getFloorPlanRooms(floorPlanWorkingRoomsData, floorPlanWorkingData);
  if (rooms.length <= 1) return alert("Le restaurant doit conserver au moins une salle.");
  const room = rooms.find(item => item.id === floorPlanArea);
  if (!room) return;
  const tables = (floorPlanWorkingData[room.id] || []).filter(item => item.type === "table");
  const names = new Set(tables.map(table => normalizeTableName(table.name)));
  const linked = reservationsData.filter(reservation => names.has(normalizeTableName(reservation.table))).length;
  const warning = "Supprimer la salle « " + room.name + " » ?" +
    (tables.length ? "\n\n" + tables.length + " table(s) seront également supprimées." : "") +
    (linked ? "\n" + linked + " réservation(s) existante(s) seront conservées dans l'historique, mais ne seront plus liées à une table active." : "");
  if (!confirm(warning)) return;
  tables.forEach(table => {
    if (floorPlanWorkingTableStatesData) delete floorPlanWorkingTableStatesData[table.id];
  });
  delete floorPlanWorkingData[room.id];
  floorPlanWorkingRoomsData = floorPlanWorkingRoomsData.filter(item => item.id !== room.id);
  floorPlanArea = floorPlanWorkingRoomsData[0].id;
  floorPlanSelectedItemId = null;
  floorPlanDraftData = null;
  floorPlanInteractionData = null;
  renderFloorPlanAreaTabs();
  setFloorPlanTool("select");
  renderFloorPlanCanvas();
  updateFloorPlanSelectionPanel();
  updateFloorPlanSummary();
}

function setFloorPlanTool(tool) {
  if (!["select", "pen", "rect", "square", "circle", "table"].includes(tool)) return;
  floorPlanTool = tool;
  document.querySelectorAll("[data-floor-tool]").forEach(button => {
    const active = button.dataset.floorTool === tool;
    button.classList.toggle("selected", active);
    button.setAttribute("aria-pressed", String(active));
  });
  const help = el("floorPlanToolHelp");
  if (help) {
    const messages = {
      select: "Sélectionnez un élément pour le déplacer ou le redimensionner.",
      pen: "Dessinez librement sur le plan en maintenant le clic ou le doigt.",
      rect: "Tracez un rectangle en glissant sur le plan.",
      square: "Tracez un carré en glissant sur le plan.",
      circle: "Tracez un cercle en glissant sur le plan.",
      table: "Renseignez la table, puis cliquez à l'endroit où la placer."
    };
    help.textContent = floorPlanPendingTable
      ? "Cliquez sur le plan pour placer « " + floorPlanPendingTable.name + " »."
      : messages[tool];
  }
  const form = el("floorPlanTableForm");
  if (form && tool !== "table") form.hidden = true;
}

function openFloorPlanTableForm() {
  floorPlanSelectedItemId = null;
  floorPlanPendingTable = null;
  setFloorPlanTool("table");
  const form = el("floorPlanTableForm");
  if (form) form.hidden = false;
  const name = el("floorPlanTableName");
  const seats = el("floorPlanTableSeats");
  const shape = el("floorPlanTableShape");
  if (name) name.value = "";
  if (seats) seats.value = "2";
  if (shape) shape.value = "square";
  if (name) name.focus();
  updateFloorPlanSelectionPanel();
}

function cancelFloorPlanTablePlacement() {
  floorPlanPendingTable = null;
  const form = el("floorPlanTableForm");
  if (form) form.hidden = true;
  setFloorPlanTool("select");
  renderFloorPlanCanvas();
}

function beginFloorPlanTablePlacement() {
  const name = el("floorPlanTableName")?.value.trim();
  const seats = Number(el("floorPlanTableSeats")?.value);
  const shape = el("floorPlanTableShape")?.value || "square";
  if (!name) {
    alert("Saisissez un nom ou un numéro pour cette table.");
    return;
  }
  if (!Number.isInteger(seats) || seats < 1 || seats > 50) {
    alert("La capacité doit être comprise entre 1 et 50 couverts.");
    return;
  }
  const duplicate = floorPlanAllTables().some(table =>
    String(table.name).trim().toLocaleLowerCase("fr-FR") === name.toLocaleLowerCase("fr-FR")
  );
  if (duplicate) {
    alert("Ce numéro ou nom de table est déjà utilisé dans le restaurant, intérieur et terrasse confondus.");
    return;
  }
  floorPlanPendingTable = { name, seats, shape };
  const form = el("floorPlanTableForm");
  if (form) form.hidden = true;
  setFloorPlanTool("table");
  renderFloorPlanCanvas();
}

function floorPlanPoint(event, svg) {
  const rect = svg.getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(1000, (event.clientX - rect.left) / rect.width * 1000)),
    y: Math.max(0, Math.min(640, (event.clientY - rect.top) / rect.height * 640))
  };
}

function findFloorPlanItem(id) {
  return floorPlanItems().find(item => item.id === id) || null;
}

function createFloorPlanTableAt(point) {
  if (!floorPlanPendingTable) return;
  const pending = floorPlanPendingTable;
  const width = pending.shape === "rectangle" ? 112 : 72;
  const height = pending.shape === "rectangle" ? 66 : 72;
  const item = {
    id: makeId(),
    type: "table",
    name: pending.name,
    seats: pending.seats,
    shape: pending.shape,
    x: Math.max(0, Math.min(1000 - width, point.x - width / 2)),
    y: Math.max(0, Math.min(640 - height, point.y - height / 2)),
    w: width,
    h: height
  };
  floorPlanItems().push(item);
  (floorPlanWorkingTableStatesData || (floorPlanWorkingTableStatesData = {}))[item.id] = false;
  floorPlanSelectedItemId = item.id;
  floorPlanPendingTable = null;
  setFloorPlanTool("select");
  renderFloorPlanCanvas();
  updateFloorPlanSelectionPanel();
  updateFloorPlanSummary();
}

function normalizeFloorShape(start, current, square = false) {
  let width = Math.abs(current.x - start.x);
  let height = Math.abs(current.y - start.y);
  if (square) width = height = Math.max(width, height);
  let x = current.x < start.x ? start.x - width : start.x;
  let y = current.y < start.y ? start.y - height : start.y;
  x = Math.max(0, Math.min(999, x));
  y = Math.max(0, Math.min(639, y));
  if (square) {
    const side = Math.max(12, Math.min(width, 1000 - x, 640 - y));
    width = side;
    height = side;
  }
  return {
    x, y,
    w: Math.max(12, Math.min(width, 1000 - x)),
    h: Math.max(12, Math.min(height, 640 - y))
  };
}

function floorPlanShapeMarkup(item) {
  const selected = item.id === floorPlanSelectedItemId;
  const x = Number(item.x) || 0;
  const y = Number(item.y) || 0;
  const w = Math.max(12, Number(item.w) || 60);
  const h = Math.max(12, Number(item.h) || 60);
  const selection = selected
    ? '<rect class="floor-selection-box" x="' + (x - 5) + '" y="' + (y - 5) + '" width="' + (w + 10) + '" height="' + (h + 10) + '" rx="5"/><circle class="floor-resize-handle" data-resize-handle="true" cx="' + (x + w) + '" cy="' + (y + h) + '" r="9"/>'
    : "";

  if (item.type === "table") {
    let shape;
    if (item.shape === "circle") {
      shape = '<ellipse cx="' + (x + w / 2) + '" cy="' + (y + h / 2) + '" rx="' + (w / 2) + '" ry="' + (h / 2) + '" class="floor-table-shape"/>';
    } else {
      shape = '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" rx="' + (item.shape === "square" ? 7 : 12) + '" class="floor-table-shape"/>';
    }
    return '<g data-item-id="' + escapeHTML(item.id) + '" class="floor-plan-item floor-table-item' + (selected ? ' selected' : '') + '">' +
      shape +
      '<text x="' + (x + w / 2) + '" y="' + (y + h / 2 - 4) + '" class="floor-table-name">' + escapeHTML(item.name) + '</text>' +
      '<text x="' + (x + w / 2) + '" y="' + (y + h / 2 + 14) + '" class="floor-table-seats">' + Number(item.seats) + ' places</text>' +
      selection + '</g>';
  }

  let shapeMarkup = "";
  if (item.type === "circle") {
    shapeMarkup = '<ellipse cx="' + (x + w / 2) + '" cy="' + (y + h / 2) + '" rx="' + (w / 2) + '" ry="' + (h / 2) + '" class="floor-room-shape"/>';
  } else {
    shapeMarkup = '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" rx="4" class="floor-room-shape"/>';
  }
  return '<g data-item-id="' + escapeHTML(item.id) + '" class="floor-plan-item floor-drawing-item' + (selected ? ' selected' : '') + '">' +
    shapeMarkup + selection + '</g>';
}

function floorPlanItemMarkup(item) {
  if (item.type === "path") {
    const selected = item.id === floorPlanSelectedItemId;
    const tx = Number(item.offsetX) || 0;
    const ty = Number(item.offsetY) || 0;
    return '<g data-item-id="' + escapeHTML(item.id) + '" class="floor-plan-item floor-pen-item' + (selected ? ' selected' : '') + '">' +
      '<path d="' + escapeHTML(item.d || "") + '" transform="translate(' + tx + ' ' + ty + ')" class="floor-pen-path"/>' +
      '</g>';
  }
  return floorPlanShapeMarkup(item);
}

function renderFloorPlanCanvas() {
  const svg = el("floorPlanCanvas");
  if (!svg || !floorPlanWorkingData) return;
  const items = floorPlanItems();
  const draft = floorPlanDraftData ? [floorPlanDraftData] : [];
  svg.innerHTML =
    '<defs><pattern id="floorGrid" width="25" height="25" patternUnits="userSpaceOnUse"><path d="M 25 0 L 0 0 0 25" class="floor-grid-line" fill="none"/></pattern></defs>' +
    '<rect x="0" y="0" width="1000" height="640" class="floor-board-background"/>' +
    '<rect x="0" y="0" width="1000" height="640" fill="url(#floorGrid)" pointer-events="none"/>' +
    items.map(floorPlanItemMarkup).join("") +
    draft.map(floorPlanItemMarkup).join("");

  svg.setAttribute("data-tool", floorPlanTool);
  svg.onpointerdown = handleFloorPlanPointerDown;
  svg.onpointermove = handleFloorPlanPointerMove;
  svg.onpointerup = handleFloorPlanPointerUp;
  svg.onpointercancel = handleFloorPlanPointerUp;
}

function handleFloorPlanPointerDown(event) {
  if (!floorPlanEditorOpen) return;
  const svg = el("floorPlanCanvas");
  if (!svg) return;
  const point = floorPlanPoint(event, svg);

  if (floorPlanPendingTable) {
    createFloorPlanTableAt(point);
    event.preventDefault();
    return;
  }

  const handle = event.target.closest?.("[data-resize-handle]");
  const group = event.target.closest?.("[data-item-id]");
  if (floorPlanTool === "select" && group) {
    const id = group.dataset.itemId;
    const item = findFloorPlanItem(id);
    if (!item) return;
    floorPlanSelectedItemId = id;
    floorPlanInteractionData = {
      mode: handle ? "resize" : "move",
      id,
      start: point,
      original: JSON.parse(JSON.stringify(item))
    };
    svg.setPointerCapture?.(event.pointerId);
    renderFloorPlanCanvas();
    updateFloorPlanSelectionPanel();
    event.preventDefault();
    return;
  }

  if (floorPlanTool === "select") {
    floorPlanSelectedItemId = null;
    renderFloorPlanCanvas();
    updateFloorPlanSelectionPanel();
    return;
  }

  if (floorPlanTool === "pen") {
    floorPlanDraftData = {
      id: makeId(), type: "path",
      d: "M " + point.x + " " + point.y,
      offsetX: 0, offsetY: 0
    };
    floorPlanInteractionData = { mode: "draw-path", start: point };
  } else if (["rect", "square", "circle"].includes(floorPlanTool)) {
    floorPlanDraftData = {
      id: makeId(),
      type: floorPlanTool === "rect" ? "rect" : floorPlanTool,
      x: point.x, y: point.y, w: 1, h: 1
    };
    floorPlanInteractionData = {
      mode: "draw-shape", start: point, tool: floorPlanTool
    };
  }
  if (floorPlanInteractionData) {
    svg.setPointerCapture?.(event.pointerId);
    renderFloorPlanCanvas();
    event.preventDefault();
  }
}

function handleFloorPlanPointerMove(event) {
  if (!floorPlanInteractionData) return;
  const svg = el("floorPlanCanvas");
  if (!svg) return;
  const point = floorPlanPoint(event, svg);
  const interaction = floorPlanInteractionData;

  if (interaction.mode === "draw-path" && floorPlanDraftData) {
    floorPlanDraftData.d += " L " + point.x + " " + point.y;
  } else if (interaction.mode === "draw-shape" && floorPlanDraftData) {
    Object.assign(floorPlanDraftData, normalizeFloorShape(
      interaction.start,
      point,
      interaction.tool === "square" || interaction.tool === "circle"
    ));
  } else {
    const item = findFloorPlanItem(interaction.id);
    if (!item) return;
    const dx = point.x - interaction.start.x;
    const dy = point.y - interaction.start.y;
    if (interaction.mode === "move") {
      if (item.type === "path") {
        item.offsetX = (Number(interaction.original.offsetX) || 0) + dx;
        item.offsetY = (Number(interaction.original.offsetY) || 0) + dy;
      } else {
        item.x = Math.max(0, Math.min(1000 - item.w, interaction.original.x + dx));
        item.y = Math.max(0, Math.min(640 - item.h, interaction.original.y + dy));
      }
    } else if (interaction.mode === "resize" && item.type !== "path") {
      const newWidth = Math.max(28, Math.min(500, interaction.original.w + dx));
      const newHeight = Math.max(28, Math.min(500, interaction.original.h + dy));
      if (item.shape === "square" || interaction.original.type === "square" ||
          item.shape === "circle" || interaction.original.type === "circle") {
        const side = Math.min(
          Math.max(newWidth, newHeight),
          1000 - item.x,
          640 - item.y
        );
        item.w = item.h = Math.max(28, side);
      } else {
        item.w = Math.min(newWidth, 1000 - item.x);
        item.h = Math.min(newHeight, 640 - item.y);
      }
    }
  }
  renderFloorPlanCanvas();
}

function handleFloorPlanPointerUp(event) {
  if (!floorPlanInteractionData) return;
  if (floorPlanInteractionData.mode === "draw-shape" && floorPlanDraftData) {
    if (floorPlanDraftData.w >= 14 && floorPlanDraftData.h >= 14) {
      floorPlanItems().push(floorPlanDraftData);
      floorPlanSelectedItemId = floorPlanDraftData.id;
    }
    floorPlanDraftData = null;
  } else if (floorPlanInteractionData.mode === "draw-path" && floorPlanDraftData) {
    if ((floorPlanDraftData.d.match(/ L /g) || []).length >= 1) {
      floorPlanItems().push(floorPlanDraftData);
      floorPlanSelectedItemId = floorPlanDraftData.id;
    }
    floorPlanDraftData = null;
  }
  floorPlanInteractionData = null;
  renderFloorPlanCanvas();
  updateFloorPlanSelectionPanel();
}

function updateFloorPlanSelectionPanel() {
  const info = el("floorPlanSelectionInfo");
  const editButton = el("floorPlanEditSelected");
  const deleteButton = el("floorPlanDeleteSelected");
  const item = floorPlanSelectedItemId ? findFloorPlanItem(floorPlanSelectedItemId) : null;

  if (info) {
    info.textContent = item
      ? (item.type === "table"
          ? tableLabel(item.name) + " · " + item.seats + " couverts"
          : item.type === "path" ? "Dessin libre sélectionné" : "Forme sélectionnée")
      : floorPlanPendingTable
        ? "Cliquez sur le plan pour placer " + tableLabel(floorPlanPendingTable.name) + "."
        : "Aucun élément sélectionné.";
  }
  if (editButton) editButton.hidden = !item || item.type !== "table";
  if (deleteButton) deleteButton.disabled = !item;
}

function editSelectedFloorPlanTable() {
  const item = floorPlanSelectedItemId ? findFloorPlanItem(floorPlanSelectedItemId) : null;
  if (!item || item.type !== "table") return;

  const name = prompt("Nom ou numéro de la table :", item.name);
  if (name === null) return;
  const trimmed = name.trim();
  if (!trimmed) {
    alert("Le nom de la table ne peut pas être vide.");
    return;
  }
  const duplicate = floorPlanAllTables().some(table =>
    table.id !== item.id &&
    String(table.name).trim().toLocaleLowerCase("fr-FR") === trimmed.toLocaleLowerCase("fr-FR")
  );
  if (duplicate) {
    alert("Ce numéro ou nom est déjà utilisé dans le restaurant.");
    return;
  }

  const seatsAnswer = prompt("Nombre de couverts maximum :", String(item.seats));
  if (seatsAnswer === null) return;
  const seats = Number(seatsAnswer);
  if (!Number.isInteger(seats) || seats < 1 || seats > 50) {
    alert("La capacité doit être comprise entre 1 et 50 couverts.");
    return;
  }
  item.name = trimmed;
  item.seats = seats;
  renderFloorPlanCanvas();
  updateFloorPlanSelectionPanel();
  updateFloorPlanSummary();
}

function deleteSelectedFloorPlanItem() {
  const item = floorPlanSelectedItemId ? findFloorPlanItem(floorPlanSelectedItemId) : null;
  if (!item) return;
  let warning = "Supprimer cet élément du plan ?";
  if (item.type === "table") {
    const linked = reservationsData.filter(reservation =>
      normalizeTableName(reservation.table) === normalizeTableName(item.name)
    ).length;
    warning = "Supprimer " + tableLabel(item.name) + " du plan ?" +
      (linked ? "\n\n" + linked + " réservation(s) existante(s) utilisent ce nom. Leur historique sera conservé." : "");
  }
  if (!confirm(warning)) return;

  floorPlanItems().splice(
    floorPlanItems().findIndex(entry => entry.id === item.id), 1
  );
  if (item.type === "table" && floorPlanWorkingTableStatesData) delete floorPlanWorkingTableStatesData[item.id];
  floorPlanSelectedItemId = null;
  renderFloorPlanCanvas();
  updateFloorPlanSelectionPanel();
  updateFloorPlanSummary();
}

// ==========================================
// GESTION DES STOCKS
// ==========================================



function openStockMenusManager(){
  let stage="list";
  let editingId=null;
  let draft=null;
  const overlay=document.createElement("div");
  overlay.className="edit-overlay stock-menus-overlay";
  const modal=document.createElement("section");
  modal.className="panel-card edit-modal stock-menus-modal";
  modal.setAttribute("role","dialog");
  modal.setAttribute("aria-modal","true");

  const makeButton=(label,className,action)=>{
    const button=document.createElement("button");
    button.type="button";button.className=className;button.textContent=label;button.onclick=action;
    return button;
  };
  const makeField=(labelText,value,type="text",placeholder="")=>{
    const wrap=document.createElement("label");
    wrap.className="stock-edit-field";
    const caption=document.createElement("span");caption.textContent=labelText;
    const input=document.createElement("input");input.type=type;input.value=value??"";input.placeholder=placeholder;
    if(type==="number"){input.min="0";input.step="0.01";}
    wrap.append(caption,input);return {wrap,input};
  };
  const beginNew=()=>{editingId="";draft={id:"menu-"+makeId(),name:"",price:0,description:"",active:true,steps:[]};stage="editor";render();};
  const beginEdit=id=>{editingId=id;const found=stockMenusData.find(x=>x.id===id);draft=found?JSON.parse(JSON.stringify(found)):{id:"menu-"+makeId(),name:"",price:0,description:"",active:true,steps:[]};stage="editor";render();};
  const close=()=>overlay.remove();

  const render=()=>{
    modal.innerHTML="";
    const header=document.createElement("header");header.className="stock-menus-header stock-menus-header-new";
    const heading=document.createElement("div");
    const kicker=document.createElement("span");kicker.className="eyebrow";kicker.textContent="ATLAS · CATALOGUE";
    const title=document.createElement("h2");title.textContent=stage==="list"?"Menus et formules":editingId?"Modifier le menu":"Nouveau menu";
    const desc=document.createElement("p");desc.textContent=stage==="list"?"Retrouvez et gérez vos menus.": "Configurez le prix, puis les choix proposés aux clients.";
    heading.append(kicker,title,desc);
    header.append(heading,makeButton("✕","stock-menu-close",close));modal.append(header);

    if(stage==="list"){
      const top=document.createElement("div");top.className="stock-menu-list-intro";
      const copy=document.createElement("div");const strong=document.createElement("strong");strong.textContent=stockMenusData.length+" menu"+(stockMenusData.length>1?"s":"")+" configuré"+(stockMenusData.length>1?"s":"");
      const small=document.createElement("p");small.textContent="Créez une formule à partir de vos produits et sous-catégories de stock.";copy.append(strong,small);
      top.append(copy,makeButton("+ Créer un menu","primary",beginNew));modal.append(top);
      if(!stockMenusData.length){
        const empty=document.createElement("div");empty.className="stock-menu-empty";
        const icon=document.createElement("span");icon.textContent="☷";
        const strongEmpty=document.createElement("strong");strongEmpty.textContent="Aucun menu pour le moment";
        const hint=document.createElement("p");hint.textContent="Créez votre première formule en quelques étapes.";
        empty.append(icon,strongEmpty,hint,makeButton("Créer mon premier menu","primary",beginNew));modal.append(empty);
      }
      stockMenusData.forEach(menu=>{
        const row=document.createElement("article");row.className="stock-menu-list-row stock-menu-list-card";
        const info=document.createElement("div");info.className="stock-menu-list-info";
        const icon=document.createElement("span");icon.className="stock-menu-list-icon";icon.textContent="☷";
        const text=document.createElement("div");const name=document.createElement("strong");name.textContent=menu.name;
        const meta=document.createElement("small");meta.textContent=(menu.steps||[]).length+" catégorie(s) de choix";
        text.append(name,meta);info.append(icon,text);
        const price=document.createElement("strong");price.className="stock-menu-list-price";price.textContent=Number(menu.price||0).toFixed(2).replace(".",",")+" €";
        const actions=document.createElement("div");actions.className="stock-menu-list-actions";
        actions.append(makeButton("Modifier","stock-secondary-button",()=>beginEdit(menu.id)),makeButton("Supprimer","stock-menu-delete",()=>{if(!confirm("Supprimer le menu « "+menu.name+" » ?"))return;stockMenusData=stockMenusData.filter(x=>x.id!==menu.id);saveData();render();}));
        row.append(info,price,actions);modal.append(row);
      });
      return;
    }

    const details=document.createElement("section");details.className="stock-menu-details-card";
    const sectionTitle=document.createElement("div");sectionTitle.className="stock-menu-section-title";
    const num=document.createElement("span");num.textContent="1";
    const sectionCopy=document.createElement("div");const sectionName=document.createElement("strong");sectionName.textContent="Informations du menu";
    const sectionHint=document.createElement("small");sectionHint.textContent="Comment s’appelle votre formule et combien coûte-t-elle ?";
    sectionCopy.append(sectionName,sectionHint);sectionTitle.append(num,sectionCopy);details.append(sectionTitle);
    const name=makeField("Nom du menu",draft.name,"text","Ex. Formule déjeuner");
    const price=makeField("Prix de vente",draft.price,"number","0,00");
    const description=makeField("Description (facultative)",draft.description,"text","Une courte description");
    const fields=document.createElement("div");fields.className="stock-menu-main-fields stock-menu-main-fields-new";
    fields.append(name.wrap,price.wrap,description.wrap);name.input.oninput=()=>draft.name=name.input.value;price.input.oninput=()=>draft.price=price.input.value;description.input.oninput=()=>draft.description=description.input.value;details.append(fields);modal.append(details);

    const availabilitySection=document.createElement("section");availabilitySection.className="stock-menu-details-card stock-menu-availability";
    const availabilityTitle=document.createElement("strong");availabilityTitle.textContent="Disponibilité du menu";availabilitySection.append(availabilityTitle);
    const availabilityHint=document.createElement("small");availabilityHint.textContent="Choisis les jours et les plages horaires pendant lesquels ce menu peut être commandé.";availabilitySection.append(availabilityHint);
    const availabilityEnabled=document.createElement("input");availabilityEnabled.type="checkbox";availabilityEnabled.checked=draft.availability?.enabled===true;
    const availabilityToggle=document.createElement("label");availabilityToggle.className="stock-menu-availability-toggle";availabilityToggle.append(availabilityEnabled,document.createTextNode("Limiter la disponibilité à certains jours et horaires"));availabilitySection.append(availabilityToggle);
    const dayNames=["Lundi","Mardi","Mercredi","Jeudi","Vendredi","Samedi","Dimanche"];
    const availabilityDays=Array.from({length:7},(_,day)=>({day,ranges:Array.isArray(draft.availability?.days?.find(x=>Number(x.day)===day)?.ranges)?draft.availability.days.find(x=>Number(x.day)===day).ranges.map(x=>({start:x.start||"18:00",end:x.end||"21:00"})):[]}));
    const availabilityHost=document.createElement("div");availabilityHost.className="stock-menu-availability-days";
    const renderAvailability=()=>{availabilityHost.replaceChildren();availabilityHost.hidden=!availabilityEnabled.checked;availabilityDays.forEach(item=>{const row=document.createElement("div");row.className="stock-menu-availability-day";const label=document.createElement("label");const check=document.createElement("input");check.type="checkbox";check.checked=item.ranges.length>0;label.append(check,document.createTextNode(dayNames[item.day]));row.append(label);const ranges=document.createElement("div");ranges.className="stock-menu-availability-ranges";const renderRanges=()=>{ranges.replaceChildren();item.ranges.forEach((range,index)=>{const start=document.createElement("input");start.type="time";start.value=range.start;start.setAttribute("aria-label","Début "+dayNames[item.day]);start.onchange=()=>range.start=start.value;const end=document.createElement("input");end.type="time";end.value=range.end;end.setAttribute("aria-label","Fin "+dayNames[item.day]);end.onchange=()=>range.end=end.value;const remove=makeButton("×","stock-menu-product-remove",()=>{item.ranges.splice(index,1);renderRanges();});ranges.append(start,end,remove);});if(item.ranges.length<3)ranges.append(makeButton("+ Plage horaire","stock-menu-add-product",()=>{item.ranges.push({start:"18:00",end:"21:00"});renderRanges();}));};check.onchange=()=>{item.ranges=check.checked?[{start:"18:00",end:"21:00"}]:[];renderRanges();};renderRanges();row.append(ranges);availabilityHost.append(row);});};
    availabilityEnabled.onchange=renderAvailability;renderAvailability();availabilitySection.append(availabilityHost);
    details.after(availabilitySection);
    const stepsSection=document.createElement("section");stepsSection.className="stock-menu-steps-section";
    const stepsHeading=document.createElement("div");stepsHeading.className="stock-menu-section-heading";
    const stepsTitle=document.createElement("div");stepsTitle.className="stock-menu-section-title";
    const stepNum=document.createElement("span");stepNum.textContent="2";
    const stepCopy=document.createElement("div");const stepStrong=document.createElement("strong");stepStrong.textContent="Les catégories de choix";
    const stepHint=document.createElement("small");stepHint.textContent="Ex. Boisson, plat, dessert…";
    stepCopy.append(stepStrong,stepHint);stepsTitle.append(stepNum,stepCopy);
    stepsHeading.append(stepsTitle,makeButton("+ Ajouter une catégorie","stock-menu-add-step",()=>{draft.steps.push({id:"step-"+makeId(),name:"",min:1,max:1,products:[]});render();}));
    stepsSection.append(stepsHeading);

    const renderSteps=()=>{
      stepsHost.innerHTML="";
      if(!draft.steps.length){
        const hint=document.createElement("div");hint.className="stock-menu-step-empty";
        hint.textContent="Commencez par ajouter une catégorie, par exemple « Boisson ».";
        stepsHost.append(hint);return;
      }
      draft.steps.forEach((step,index)=>{
        const card=document.createElement("article");card.className="stock-menu-step-editor stock-menu-step-card";
        const top=document.createElement("div");top.className="stock-menu-step-card-top";
        const title=document.createElement("div");title.className="stock-menu-step-card-title";
        const badge=document.createElement("span");badge.className="stock-menu-step-number";badge.textContent=String(index+1);
        const stepName=makeField("Nom de la catégorie",step.name||"","text","Ex. Boisson");
        stepName.input.oninput=()=>step.name=stepName.input.value;
        title.append(badge,stepName.wrap);
        const remove=makeButton("Supprimer","stock-menu-step-remove",()=>{draft.steps.splice(index,1);render();});
        top.append(title,remove);card.append(top);

        const rules=document.createElement("div");rules.className="stock-menu-rules";
        const ruleLabel=document.createElement("span");ruleLabel.textContent="Nombre de choix autorisés";
        const minWrap=document.createElement("label");minWrap.textContent="Minimum";
        const min=document.createElement("input");min.type="number";min.min="0";min.max="20";min.value=String(step.min??1);min.onchange=()=>step.min=Math.max(0,Number(min.value)||0);minWrap.append(min);
        const maxWrap=document.createElement("label");maxWrap.textContent="Maximum";
        const max=document.createElement("input");max.type="number";max.min="1";max.max="20";max.value=String(step.max??1);max.onchange=()=>step.max=Math.max(1,Number(max.value)||1);maxWrap.append(max);
        rules.append(ruleLabel,minWrap,maxWrap);card.append(rules);

        const choiceHeading=document.createElement("div");choiceHeading.className="stock-menu-choice-heading";
        const choiceTitle=document.createElement("strong");choiceTitle.textContent="Articles proposés";
        const choiceHint=document.createElement("small");choiceHint.textContent="Choisissez un article seul ou une sous-catégorie entière.";
        choiceHeading.append(choiceTitle,choiceHint);card.append(choiceHeading);
        const productsHost=document.createElement("div");productsHost.className="stock-menu-step-products";
        (step.products||[]).forEach((entry,pIndex)=>{
          const row=document.createElement("div");row.className="stock-menu-product-row stock-menu-product-card";
          const selectWrap=document.createElement("label");selectWrap.className="stock-menu-product-select";
          const selectCaption=document.createElement("span");selectCaption.textContent="Article ou sous-catégorie";
          const select=document.createElement("select");select.setAttribute("aria-label","Article ou sous-catégorie du menu");
          const empty=document.createElement("option");empty.value="";empty.textContent="Sélectionner…";select.append(empty);
          const categoriesWithProducts=stockCategoriesData.filter(category=>stockProductsData.some(product=>String(product.categoryId)===String(category.id)));
          const categoryGroup=document.createElement("optgroup");categoryGroup.label="Sous-catégories complètes";
          categoriesWithProducts.forEach(category=>{const area=stockAreasData.find(x=>String(x.id)===String(category.area));const option=document.createElement("option");option.value="category:"+category.id;option.textContent=(area?.name?area.name+" · ":"")+category.name+" ("+stockProductsData.filter(product=>String(product.categoryId)===String(category.id)).length+")";categoryGroup.append(option);});
          select.append(categoryGroup);
          const productGroup=document.createElement("optgroup");productGroup.label="Articles individuels";
          stockProductsData.forEach(product=>{const category=stockCategoriesData.find(x=>String(x.id)===String(product.categoryId));const area=stockAreasData.find(x=>String(x.id)===String(category?.area));const option=document.createElement("option");option.value="product:"+product.id;option.textContent=(area?.name?area.name+" · ":"")+(category?.name?category.name+" · ":"")+product.name;productGroup.append(option);});
          select.append(productGroup);select.value=entry.categoryId?"category:"+entry.categoryId:entry.productId?"product:"+entry.productId:"";
          select.onchange=()=>{const [kind,id]=select.value.split(":");delete entry.productId;delete entry.categoryId;if(kind==="category")entry.categoryId=id;else if(kind==="product")entry.productId=id;};
          selectWrap.append(selectCaption,select);row.append(selectWrap);
          const included=document.createElement("label");included.className="stock-menu-included-new";
          const check=document.createElement("input");check.type="checkbox";check.checked=entry.included!==false;
          const includedText=document.createElement("span");includedText.textContent="Inclus";
          included.append(check,includedText);
          const extraWrap=document.createElement("label");extraWrap.className="stock-menu-extra";
          const extraCaption=document.createElement("span");extraCaption.textContent="Supplément (€)";
          const extra=document.createElement("input");extra.type="number";extra.min="0";extra.step="0.01";extra.placeholder="0,00";extra.value=entry.included===false?String(entry.supplement||0):"";extra.disabled=entry.included!==false;
          extra.onchange=()=>entry.supplement=Math.max(0,Number(extra.value)||0);
          check.onchange=()=>{entry.included=check.checked;extra.disabled=check.checked;if(check.checked){entry.supplement=0;extra.value="";}};
          extraWrap.append(extraCaption,extra);row.append(included,extraWrap,makeButton("×","stock-menu-product-remove",()=>{step.products.splice(pIndex,1);render();}));
          productsHost.append(row);
        });
        card.append(productsHost);
        card.append(makeButton("+ Ajouter un article ou une sous-catégorie","stock-menu-add-product",()=>{step.products=Array.isArray(step.products)?step.products:[];step.products.push({productId:"",included:true,supplement:0});render();}));
        stepsHost.append(card);
      });
    };
    const stepsHost=document.createElement("div");stepsHost.className="stock-menu-steps";
    renderSteps();stepsSection.append(stepsHost);modal.append(stepsSection);

    const footer=document.createElement("div");footer.className="stock-menus-footer stock-menus-footer-new";
    footer.append(makeButton("← Retour aux menus","stock-secondary-button",()=>{stage="list";render();}),makeButton("Enregistrer le menu","primary",()=>{
      draft.name=name.input.value.trim();draft.price=Number(price.input.value);draft.description=description.input.value.trim();draft.active=true;
      if(!draft.name||!Number.isFinite(draft.price)||draft.price<0){alert("Indiquez un nom et un prix de menu valide.");return;}
      if(!draft.steps.length){alert("Ajoutez au moins une catégorie de choix au menu.");return;}
      for(const step of draft.steps){
        step.name=String(step.name||"").trim();step.min=Math.max(0,Number(step.min)||0);step.max=Math.max(1,Number(step.max)||1);
        if(!step.name||step.min>step.max||!step.products?.length||step.products.some(x=>!x.productId&&!x.categoryId)){alert("Vérifiez chaque catégorie de choix et les articles/sous-catégories sélectionnés.");return;}
        if(step.products.some(x=>x.productId&&!stockProductsData.some(p=>String(p.id)===String(x.productId))||x.categoryId&&!stockCategoriesData.some(category=>String(category.id)===String(x.categoryId)))){alert("Un article ou une sous-catégorie sélectionné(e) n'existe plus dans les stocks.");return;}
        step.products.forEach(x=>{x.included=x.included!==false;x.supplement=x.included?0:Math.max(0,Number(x.supplement)||0);});
      }
      draft.availability={enabled:availabilityEnabled.checked,days:availabilityDays.map(item=>({day:item.day,ranges:item.ranges.map(range=>({start:range.start,end:range.end}))}))};
      if(draft.availability.enabled){for(const day of draft.availability.days){for(const range of day.ranges){if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(range.start)||!/^([01]\d|2[0-3]):[0-5]\d$/.test(range.end)||range.start===range.end){alert("Vérifie les horaires de disponibilité de chaque jour.");return;}}}}
      draft.updatedAt=new Date().toISOString();const index=stockMenusData.findIndex(x=>x.id===draft.id);if(index>=0)stockMenusData[index]=draft;else stockMenusData.push(draft);
      saveData();stage="list";render();
    }));
    modal.append(footer);
  };
  render();overlay.append(modal);
  overlay.addEventListener("click",event=>{if(event.target===overlay)close();});
  document.body.append(overlay);
}
const STOCK_FIELD_SETTINGS = [
  { id:"name", label:"Nom du produit", group:"Informations générales" },
  { id:"quantity", label:"Quantité en stock", group:"Informations générales" },
  { id:"unit", label:"Unité de stock", group:"Informations générales" },
  { id:"purchasePriceHT", label:"Prix d’achat HT", group:"Prix et fiscalité" },
  { id:"price", label:"Prix de vente", group:"Prix et fiscalité" },
  { id:"vatRate", label:"TVA", group:"Prix et fiscalité" },
  { id:"catalogVisible", label:"Affichage au catalogue", group:"Catalogue et options" },
  { id:"categoryOptionGroupIds", label:"Options communes à la catégorie", group:"Catalogue et options" },
  { id:"optionGroupIds", label:"Options de l’article sur le Pad", group:"Catalogue et options" },
  { id:"kegVolumeL", label:"Quantité en L/fût", group:"Contenants et volumes" },
  { id:"bottleVolumeCl", label:"Contenance d’une bouteille (cl)", group:"Contenants et volumes" },
  { id:"servingVolumeCl", label:"Contenance d’un verre ou d’une dose (cl)", group:"Contenants et volumes" },
  { id:"stockSourceKegProductId", label:"Fût associé à une boisson pression/tireuse", group:"Liaisons de stock" },
  { id:"stockSourceBottleProductId", label:"Bouteille associée à une dose", group:"Liaisons de stock" },
  { id:"wineSourceProductId", label:"Bouteille de référence des accords mets-vins", group:"Liaisons de stock" },
  { id:"recipeIngredients", label:"Recette et ingrédients d’un cocktail", group:"Préparations et informations spécifiques" },
  { id:"appellation", label:"Appellation du vin", group:"Préparations et informations spécifiques" },
  { id:"grapeVariety", label:"Cépage", group:"Préparations et informations spécifiques" },
  { id:"vintage", label:"Millésime", group:"Préparations et informations spécifiques" },
  { id:"winePairings", label:"Accords mets-vins", group:"Préparations et informations spécifiques" },
];
function defaultStockFieldVisibility(){return Object.fromEntries(STOCK_FIELD_SETTINGS.map(field=>[field.id,true]));}
function getStockFieldVisibility(item,parent=null){
  let inherited=defaultStockFieldVisibility();
  if(parent){
    const isCategoryParent=parent.id&&stockCategoriesData.some(entry=>String(entry.id)===String(parent.id));
    inherited=isCategoryParent?getStockFieldVisibility(parent,getStockCategoryParent(parent)):{...inherited,...(parent.stockFieldVisibility&&typeof parent.stockFieldVisibility==="object"?parent.stockFieldVisibility:{})};
  }
  return {...inherited,...(item?.stockFieldVisibility&&typeof item.stockFieldVisibility==="object"?item.stockFieldVisibility:{})};
}
function getStockCategoryParent(category){
  if(!category)return null;
  if(category.parentCategoryId){return stockCategoriesData.find(entry=>String(entry.id)===String(category.parentCategoryId))||null;}
  return stockAreasData.find(entry=>String(entry.id)===String(category.area))||null;
}
function getStockCategoryPath(category){
  const path=[];let current=category;const seen=new Set();
  while(current&&!seen.has(String(current.id))){seen.add(String(current.id));path.unshift(current);current=current.parentCategoryId?stockCategoriesData.find(entry=>String(entry.id)===String(current.parentCategoryId)):null;}
  return path;
}
function getStockCategoryDescendantIds(categoryId){
  const ids=new Set([String(categoryId)]);let changed=true;
  while(changed){changed=false;stockCategoriesData.forEach(category=>{if(category.parentCategoryId&&ids.has(String(category.parentCategoryId))&&!ids.has(String(category.id))){ids.add(String(category.id));changed=true;}});}
  return ids;
}
function openStockFieldSettings(level,id){
  const collection=level==="area"?stockAreasData:level==="category"?stockCategoriesData:stockProductsData;
  const item=collection.find(entry=>String(entry.id)===String(id));
  if(!item)return;
  const parent=level==="category"?getStockCategoryParent(item):level==="product"?stockCategoriesData.find(entry=>String(entry.id)===String(item.categoryId)):null;
  const inherited=level==="category"?getStockFieldVisibility(parent,item.parentCategoryId?getStockCategoryParent(parent):null):level==="product"?getStockFieldVisibility(parent,getStockCategoryParent(parent)):defaultStockFieldVisibility();
  const current=level==="product"?getStockFieldVisibility(item,{stockFieldVisibility:inherited}):getStockFieldVisibility(item,parent);
  const overlay=document.createElement("div");
  overlay.className="edit-overlay stock-field-settings-overlay";
  const modal=document.createElement("section");
  modal.className="panel-card edit-modal stock-field-settings-modal";
  modal.setAttribute("role","dialog");modal.setAttribute("aria-modal","true");
  const header=document.createElement("header");header.className="stock-field-settings-header";
  const heading=document.createElement("div");const title=document.createElement("h2");
  title.textContent="Paramètres · "+item.name;
  const subtitle=document.createElement("p");
  subtitle.textContent=level==="area"?"Choisissez les paramètres proposés par défaut à toutes les sous-catégories héritées.":level==="category"?"Choisissez les paramètres visibles dans cette sous-catégorie.":"Choisissez les paramètres visibles uniquement pour cet article.";
  heading.append(title,subtitle);
  const close=document.createElement("button");close.type="button";close.className="stock-secondary-button";close.textContent="Fermer";close.addEventListener("click",()=>overlay.remove());
  header.append(heading,close);modal.append(header);
  if(level==="area"){
    const vatSection=document.createElement("div");vatSection.className="stock-field-settings-vat";
    const vatLabel=document.createElement("label");vatLabel.textContent="TVA par défaut de l'espace · "+item.name;
    const vatSelect=document.createElement("select");vatSelect.className="stock-vat-select stock-area-vat";
    vatSelect.setAttribute("aria-label","TVA par défaut de "+item.name);
    vatSelect.innerHTML='<option value="">TVA non définie</option><option value="5.5">5,5 %</option><option value="10">10 %</option><option value="20">20 %</option>';
    vatSelect.value=item.vatRate==null?"":String(item.vatRate);
    vatSelect.addEventListener("change",()=>updateStockVat("area",item.id,vatSelect.value));
    const vatHelp=document.createElement("small");vatHelp.textContent="Ce taux sera proposé par défaut aux sous-catégories qui héritent de cet espace. Un taux défini directement sur une sous-catégorie reste prioritaire.";
    vatSection.append(vatLabel,vatSelect,vatHelp);modal.append(vatSection);
  }
  if(level==="category"||level==="product"){
    const inheritance=document.createElement("div");inheritance.className="stock-field-inheritance";
    const note=document.createElement("span");
    note.textContent=item.stockFieldVisibility&&typeof item.stockFieldVisibility==="object"?(level==="product"?"Cet article possède ses propres réglages.":"Cette sous-catégorie possède ses propres réglages."):(level==="product"?"Cet article hérite de « "+(parent?.name||"sa sous-catégorie")+" ».":"Cette sous-catégorie hérite actuellement de « "+(parent?.name||"la catégorie principale")+" ».");
    const reset=document.createElement("button");reset.type="button";reset.className="stock-secondary-button";
    reset.textContent=level==="product"?"Hériter de la sous-catégorie":item.parentCategoryId?"Hériter du niveau supérieur":"Hériter de la catégorie";
    reset.disabled=!(item.stockFieldVisibility&&typeof item.stockFieldVisibility==="object");
    reset.addEventListener("click",()=>{delete item.stockFieldVisibility;saveData();overlay.remove();renderStock();});
    inheritance.append(note,reset);modal.append(inheritance);
  }
  const description=document.createElement("p");description.className="stock-field-settings-help";
  description.textContent="Décochez un paramètre pour le masquer dans les fiches et les affichages concernés. Ses données et son fonctionnement sont conservés.";
  modal.append(description);
  const checks={};
  const groups=[...new Set(STOCK_FIELD_SETTINGS.map(field=>field.group))];
  groups.forEach(groupName=>{
    const fieldset=document.createElement("fieldset");fieldset.className="stock-field-settings-group";
    const legend=document.createElement("legend");legend.textContent=groupName;fieldset.append(legend);
    STOCK_FIELD_SETTINGS.filter(field=>field.group===groupName).forEach(field=>{
      const label=document.createElement("label");label.className="stock-field-settings-choice";
      const input=document.createElement("input");input.type="checkbox";input.checked=current[field.id]!==false;
      checks[field.id]=input;
      const text=document.createElement("span");text.textContent=field.label;
      label.append(input,text);fieldset.append(label);
    });
    modal.append(fieldset);
  });
  const footer=document.createElement("div");footer.className="stock-field-settings-actions";
  const cancel=document.createElement("button");cancel.type="button";cancel.className="stock-secondary-button";cancel.textContent="Annuler";cancel.addEventListener("click",()=>overlay.remove());
  const save=document.createElement("button");save.type="button";save.className="primary";save.textContent="Enregistrer les paramètres";
  save.addEventListener("click",()=>{
    item.stockFieldVisibility=Object.fromEntries(STOCK_FIELD_SETTINGS.map(field=>[field.id,checks[field.id].checked]));
    saveData();overlay.remove();renderStock();
  });
  footer.append(cancel,save);modal.append(footer);overlay.append(modal);
  overlay.addEventListener("click",event=>{if(event.target===overlay)overlay.remove();});
  document.body.append(overlay);
}
function applyStockFieldVisibility(host,item){
  if(!host||!item)return;
  const isProduct=!!item.categoryId;
  const category=isProduct?stockCategoriesData.find(entry=>String(entry.id)===String(item.categoryId)):item;
  const parent=category?.parentCategoryId?getStockCategoryParent(category):stockAreasData.find(entry=>String(entry.id)===String(category?.area));
  const inherited=getStockFieldVisibility(category,parent);
  const visibility=isProduct?getStockFieldVisibility(item,{stockFieldVisibility:inherited}):inherited;
  host.querySelectorAll("[data-stock-field]").forEach(field=>{
    const key=field.dataset.stockField;
    if(!Object.prototype.hasOwnProperty.call(visibility,key))return;
    const wrapper=field.closest("label")||field.closest("fieldset")||field.parentElement;
    if(wrapper)wrapper.hidden=visibility[key]===false;
  });
  host.querySelectorAll("[data-stock-config-field]").forEach(node=>{
    const key=node.dataset.stockConfigField;
    if(Object.prototype.hasOwnProperty.call(visibility,key))node.hidden=visibility[key]===false;
  });
}

function renderStockAreaTabs() {
  const container = el("stockAreaTabs");
  if (!container) return;
  container.innerHTML = "";
  stockAreasData.forEach(area => {
    const group = document.createElement("div");
    group.className = "stock-area-item";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "stock-area-tab" + (stockActiveArea === area.id ? " selected" : "");
    button.setAttribute("aria-pressed", String(stockActiveArea === area.id));
    button.textContent = area.name;
    button.addEventListener("click", () => setStockArea(area.id));
    const catalogLabel=document.createElement("label");
    catalogLabel.className="stock-catalog-visibility";
    const catalogCheck=document.createElement("input");
    catalogCheck.type="checkbox";
    catalogCheck.checked=area.catalogVisible!==false;
    catalogCheck.setAttribute("aria-label","Afficher "+area.name+" dans le catalogue des tables");
    catalogCheck.addEventListener("change",()=>{area.catalogVisible=catalogCheck.checked;saveData();});
    catalogLabel.append(catalogCheck,document.createTextNode("Catalogue"));
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "stock-area-remove";
    remove.textContent = "×";
    remove.title = "Retirer l'espace " + area.name;
    remove.setAttribute("aria-label", "Retirer l'espace " + area.name);
    remove.addEventListener("click", () => deleteStockArea(area.id));
    catalogLabel.dataset.stockConfigField="catalogVisible";
    const settings=document.createElement("button");
    settings.type="button";settings.className="stock-field-settings-button";
    settings.textContent="⚙";settings.title="Paramètres des champs de "+area.name;
    settings.setAttribute("aria-label","Paramètres des champs de "+area.name);
    settings.addEventListener("click",()=>openStockFieldSettings("area",area.id));
    group.append(button, catalogLabel, settings, remove);
    applyStockFieldVisibility(group,area);
    container.appendChild(group);
  });
}

function setStockArea(area) {
  if (!stockAreasData.some(item => item.id === area)) return;
  stockActiveArea = area;
  stockActiveCategoryId = "all";
  editingStockProductId = null;
  renderStock();
}

function addStockArea() {
  const input = el("newStockArea");
  const name = input?.value.trim();
  if (!name) { alert("Saisissez le nom du nouvel espace de stock."); return; }
  if (stockAreasData.some(area => area.name.toLocaleLowerCase("fr-FR") === name.toLocaleLowerCase("fr-FR"))) {
    alert("Un espace porte déjà ce nom."); return;
  }
  const id = "stock-area-" + makeId();
  stockAreasData.push({ id, name, catalogVisible: true });
  stockActiveArea = id;
  if (input) input.value = "";
  saveData();
  renderStock();
}

function deleteStockArea(areaId) {
  const area = stockAreasData.find(item => item.id === areaId);
  if (!area) return;
  if (stockAreasData.length <= 1) { alert("Conservez au moins un espace de stock."); return; }
  const categoryIds = stockCategoriesData.filter(item => item.area === areaId).map(item => item.id);
  const productCount = stockProductsData.filter(item => categoryIds.includes(item.categoryId)).length;
  if (!confirm("Retirer « " + area.name + " » ? " + categoryIds.length +
      " sous-catégorie(s) et " + productCount + " produit(s) seront également supprimés.")) return;
  stockAreasData = stockAreasData.filter(item => item.id !== areaId);
  stockCategoriesData = stockCategoriesData.filter(item => item.area !== areaId);
  stockProductsData = stockProductsData.filter(item => !categoryIds.includes(item.categoryId));
  if (stockActiveArea === areaId) stockActiveArea = stockAreasData[0].id;
  editingStockProductId = null;
  saveData();
  renderStock();
}
async function updateStockVat(level, id, rawValue) {
  const allowed = ["", "5.5", "10", "20"];
  if (!allowed.includes(String(rawValue))) return;
  const collection = level === "area" ? stockAreasData : stockCategoriesData;
  const item = collection.find(entry => entry.id === id);
  if (!item) return;
  const previous = item.vatRate ?? null;
  item.vatRate = rawValue === "" ? null : Number(rawValue);
  if (!window.AtlasCloud?.isReady()) {
    item.vatRate = previous;
    renderStock();
    alert("Connexion cloud indisponible : la TVA n'a pas été modifiée. Reconnectez Atlas puis réessayez.");
    return;
  }
  saveData();
  const saved = await window.AtlasCloud.flush();
  if (!saved) {
    item.vatRate = previous;
    saveData();
    await window.AtlasCloud.flush();
    renderStock();
    alert("La TVA n'a pas pu être enregistrée dans le cloud. L'ancienne valeur a été conservée.");
    return;
  }
  renderStock();
}
function getStockVat(category) {
  if (!category) return null;
  let current=category;const seen=new Set();
  while(current&&!seen.has(String(current.id))){seen.add(String(current.id));if(current.vatRate!=null&&Number.isFinite(Number(current.vatRate)))return Number(current.vatRate);current=current.parentCategoryId?stockCategoriesData.find(entry=>String(entry.id)===String(current.parentCategoryId)):null;}
  const area=stockAreasData.find(entry=>String(entry.id)===String(category.area));
  return area?.vatRate!=null&&Number.isFinite(Number(area.vatRate))?Number(area.vatRate):null;
}

function formatStockNumber(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "0";
  return new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 }).format(number);
}

function stockField(labelText, fieldName, value, type = "text", step = "") {
  const label = document.createElement("label");
  label.className = "stock-edit-field";
  label.dataset.stockConfigField=fieldName;
  label.textContent = labelText;
  const input = document.createElement("input");
  input.type = type;
  input.dataset.stockField = fieldName;
  input.value = value ?? "";
  if (type === "number") {
    input.min = "0";
    if (step) input.step = step;
  }
  label.appendChild(input);
  return label;
}


function openStockScreenshotImport(){
  document.querySelector(".stock-screenshot-import-overlay")?.remove();
  const overlay=document.createElement("div");overlay.className="edit-overlay stock-screenshot-import-overlay";
  const modal=document.createElement("section");modal.className="panel-card edit-modal stock-screenshot-import-modal";modal.setAttribute("role","dialog");modal.setAttribute("aria-modal","true");
  const header=document.createElement("div");header.className="stock-screenshot-import-header";
  const heading=document.createElement("div");const eyebrow=document.createElement("span");eyebrow.className="eyebrow";eyebrow.textContent="IMPORT INTELLIGENT";
  const title=document.createElement("h2");title.textContent="Importer mon stock";
  const subtitle=document.createElement("p");subtitle.textContent="Ajoute des captures de ton ancien logiciel. Alia reconnaît les produits, puis tu choisis où les ranger dans ATLAS.";
  heading.append(eyebrow,title,subtitle);
  const close=document.createElement("button");close.type="button";close.className="stock-secondary-button";close.textContent="Fermer";close.onclick=()=>overlay.remove();header.append(heading,close);modal.append(header);
  const upload=document.createElement("label");upload.className="stock-import-upload";
  const uploadIcon=document.createElement("span");uploadIcon.textContent="▧";const uploadTitle=document.createElement("strong");uploadTitle.textContent="Sélectionner des captures d’écran";
  const uploadHint=document.createElement("small");uploadHint.textContent="JPG, PNG ou WEBP · jusqu’à 8 images";
  const fileInput=document.createElement("input");fileInput.type="file";fileInput.accept="image/jpeg,image/png,image/webp";fileInput.multiple=true;fileInput.hidden=true;
  const fileList=document.createElement("div");fileList.className="stock-import-file-list";
  const status=document.createElement("p");status.className="stock-import-status";status.setAttribute("aria-live","polite");status.textContent="Aucun stock ne sera modifié avant ta validation.";
  const analyze=document.createElement("button");analyze.type="button";analyze.className="primary";analyze.textContent="Analyser les captures avec Alia";analyze.disabled=true;
  upload.append(uploadIcon,uploadTitle,uploadHint,fileInput);modal.append(upload,fileList,status,analyze);
  let selectedFiles=[];
  fileInput.addEventListener("change",()=>{
    selectedFiles=Array.from(fileInput.files||[]).slice(0,8);
    fileList.innerHTML="";
    selectedFiles.forEach(file=>{const row=document.createElement("div");row.className="stock-import-file";const name=document.createElement("span");name.textContent=file.name;const size=document.createElement("small");size.textContent=(file.size/1024/1024).toFixed(1)+" Mo";row.append(name,size);fileList.append(row);});
    status.textContent=selectedFiles.length?" "+selectedFiles.length+" capture(s) sélectionnée(s).":"Aucun stock ne sera modifié avant ta validation.";
    analyze.disabled=!selectedFiles.length;
  });
  const readFile=file=>new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>{const result=String(reader.result||"");const comma=result.indexOf(",");if(comma<0)return reject(new Error("Lecture impossible : "+file.name));resolve({fileName:file.name,mimeType:file.type,fileData:result.slice(comma+1)});};reader.onerror=()=>reject(new Error("Impossible de lire "+file.name));reader.readAsDataURL(file);});
  const readCategorySelect=(selectedId)=>{const select=document.createElement("select");select.className="stock-import-category";stockAreasData.forEach(area=>{const group=document.createElement("optgroup");group.label=area.name;stockCategoriesData.filter(c=>String(c.area)===String(area.id)).forEach(category=>{const option=document.createElement("option");option.value=category.id;option.textContent=category.name;group.append(option);});if(group.children.length)select.append(group);});if(selectedId&&[...select.options].some(o=>o.value===String(selectedId)))select.value=String(selectedId);else if(select.options.length)select.selectedIndex=0;return select;};
  analyze.addEventListener("click",async()=>{
    if(!selectedFiles.length)return;
    const client=window.AtlasCloud?.getClient?.(),context=window.AtlasCloud?.getContext?.();
    if(!client||!context?.restaurantId){status.textContent="Connecte ATLAS au cloud pour utiliser l’import intelligent.";return;}
    analyze.disabled=true;analyze.textContent="Alia analyse les captures…";status.textContent="Lecture des images et reconnaissance des produits. Cela peut prendre quelques instants.";
    try{
      const files=await Promise.all(selectedFiles.map(readFile));
      const total=files.reduce((sum,file)=>sum+file.fileData.length,0);
      if(total>18_000_000)throw new Error("Les captures sont trop volumineuses. Sélectionne moins d’images ou des captures moins lourdes.");
      const {data,error}=await client.functions.invoke("atlas-intelligence",{body:{action:"analyze_stock_import",restaurantId:context.restaurantId,command:"Lis ces captures et extrais les produits du stock.",messages:[{role:"user",content:"Lis ces captures et extrais les produits du stock."}],files,stockAreas:stockAreasData.map(a=>({id:a.id,name:a.name})),stockCategories:stockCategoriesData.map(c=>({id:c.id,area:c.area,name:c.name}))}});
      if(error)throw new Error(error.message||"Erreur pendant l’analyse.");
      if(!data?.ok||!Array.isArray(data.products)||!data.products.length)throw new Error(data?.error||"Aucun produit n’a été reconnu.");
      renderReview(data.products);
    }catch(error){status.textContent=error.message||"L’analyse a échoué.";analyze.disabled=false;analyze.textContent="Réessayer l’analyse";}
  });
  function renderReview(products){
    upload.hidden=true;fileList.hidden=true;analyze.hidden=true;
    status.textContent=products.length+" produit(s) reconnu(s). Vérifie les informations et choisis leur destination avant l’import.";
    const review=document.createElement("div");review.className="stock-import-review";
    const destination=document.createElement("div");destination.className="stock-import-default-destination";
    const destLabel=document.createElement("label");destLabel.textContent="Destination par défaut";
    const defaultCategory=readCategorySelect(stockCategoriesData.find(c=>c.area===stockActiveArea)?.id);
    const destHint=document.createElement("small");destHint.textContent="Tu peux modifier la catégorie de chaque produit individuellement ci-dessous.";
    destination.append(destLabel,defaultCategory,destHint);review.append(destination);
    const rows=document.createElement("div");rows.className="stock-import-review-rows";
    products.forEach((product,index)=>{
      const card=document.createElement("article");card.className="stock-import-review-card";
      const top=document.createElement("div");top.className="stock-import-review-title";
      const name=document.createElement("input");name.type="text";name.value=String(product.name||"");name.placeholder="Nom du produit";name.setAttribute("aria-label","Nom du produit "+(index+1));
      const confidence=document.createElement("small");confidence.textContent=Number(product.confidence)>=0.85?"Bien reconnu":"À vérifier";confidence.className=Number(product.confidence)>=0.85?"is-confident":"needs-review";top.append(name,confidence);
      const fields=document.createElement("div");fields.className="stock-import-review-fields";
      const price=document.createElement("input");price.type="number";price.min="0";price.step="0.01";price.placeholder="Prix (€)";price.value=product.price==null?"":String(product.price);
      const quantity=document.createElement("input");quantity.type="number";quantity.min="0";quantity.step="any";quantity.placeholder="Quantité";quantity.value=product.quantity==null?"":String(product.quantity);
      const unit=document.createElement("input");unit.type="text";unit.maxLength=30;unit.placeholder="Unité";unit.value=String(product.unit||"unité");
      fields.append(price,quantity,unit);
      const category=readCategorySelect(defaultCategory.value);
      const categoryLabel=document.createElement("label");categoryLabel.textContent="Ranger dans cette sous-catégorie";categoryLabel.append(category);
      const note=document.createElement("small");note.className="stock-import-product-note";note.textContent=String(product.notes||"");
      card.append(top,fields,categoryLabel,note);rows.append(card);
      card._importFields={name,price,quantity,unit,category,source:product};
    });
    const footer=document.createElement("div");footer.className="stock-import-review-footer";
    const cancel=document.createElement("button");cancel.type="button";cancel.className="secondary-button";cancel.textContent="Annuler";cancel.onclick=()=>overlay.remove();
    const confirm=document.createElement("button");confirm.type="button";confirm.className="primary";confirm.textContent="Importer "+products.length+" produit(s)";
    confirm.onclick=async()=>{
      const entries=[...rows.children].map(card=>card._importFields).filter(x=>x.name.value.trim()&&x.category.value);
      if(!entries.length){status.textContent="Aucun produit valide à importer.";return;}
      const invalid=entries.find(x=>(x.price.value!==""&&(!Number.isFinite(Number(x.price.value))||Number(x.price.value)<0))||(x.quantity.value!==""&&(!Number.isFinite(Number(x.quantity.value))||Number(x.quantity.value)<0)));
      if(invalid){status.textContent="Vérifie les prix et les quantités : ils doivent être positifs.";return;}
      const existing=stockProductsData.map(p=>String(p.name||"").toLocaleLowerCase("fr-FR").trim());
      const duplicates=entries.filter(x=>existing.includes(x.name.value.toLocaleLowerCase("fr-FR").trim()));
      if(duplicates.length&&!confirmDuplicates(duplicates.length))return;
      let added=0,skipped=0;
      entries.forEach(x=>{
        const productName=x.name.value.trim();
        if(existing.includes(productName.toLocaleLowerCase("fr-FR"))){skipped++;return;}
        const category=stockCategoriesData.find(c=>String(c.id)===String(x.category.value));
        if(!category){skipped++;return;}
        const raw=x.source;
        const isSpecial=isLinkedDoseCategory(category)||isCocktailCategory(category);
        const priceValue=x.price.value===""?null:Number(x.price.value);
        const quantityValue=x.quantity.value===""?0:Number(x.quantity.value);
        const productData={id:makeId(),categoryId:category.id,name:productName,price:priceValue,quantity:isSpecial?0:quantityValue,unit:x.unit.value.trim()||"unité",recipeIngredients:[],categoryOptionGroupIds:[...(category.optionGroupIds||[])],appellation:"",grapeVariety:"",vintage:"",bottleVolumeCl:null,servingVolumeCl:null,wineSourceProductId:null,stockSourceBottleProductId:null,updatedAt:new Date().toISOString(),importedFromScreenshot:true,importNeedsReview:x.price.value===""||x.quantity.value===""||Number(raw.confidence)<0.85};
        stockProductsData.push(productData);existing.push(productName.toLocaleLowerCase("fr-FR"));added++;
      });
      if(!added){status.textContent="Aucun nouveau produit importé (doublons ou catégories manquantes).";return;}
      saveData();renderStock();
      if(window.AtlasCloud?.isReady()&&!(await window.AtlasCloud.flush())){status.textContent="Produits ajoutés sur cet appareil, mais la synchronisation cloud n’a pas été confirmée. Vérifie la connexion avant de quitter.";return;}
      status.textContent=added+" produit(s) importé(s) dans les catégories choisies."+ (skipped?" "+skipped+" ignoré(s).":"");
      confirm.disabled=true;cancel.textContent="Fermer";cancel.onclick=()=>overlay.remove();
    };
    function confirmDuplicates(count){return window.confirm(count+" produit(s) semblent déjà exister dans le stock. Ils seront ignorés pour éviter les doublons. Continuer ?");}
    footer.append(cancel,confirm);review.append(rows,footer);modal.append(review);
    const summary=document.createElement("small");summary.className="stock-import-caution";summary.textContent="Les champs non reconnus restent vides dans l’aperçu. Vérifie-les avant validation.";review.insertBefore(summary,rows);
  }
  overlay.addEventListener("click",event=>{if(event.target===overlay)overlay.remove();});modal.append();overlay.append(modal);document.body.append(overlay);
}

function openNewStockDelivery(){
  document.querySelector(".stock-delivery-overlay")?.remove();
  const overlay=document.createElement("div");
  overlay.className="edit-overlay stock-delivery-overlay";
  const modal=document.createElement("section");
  modal.className="panel-card edit-modal stock-delivery-modal";
  const header=document.createElement("div");header.className="stock-delivery-header";
  const heading=document.createElement("div");
  const eyebrow=document.createElement("span");eyebrow.className="eyebrow";eyebrow.textContent="APPROVISIONNEMENT";
  const title=document.createElement("h2");title.textContent="Nouvelle livraison";
  const subtitle=document.createElement("p");subtitle.textContent="Saisissez uniquement les quantités reçues. Elles seront ajoutées au stock actuel.";
  heading.append(eyebrow,title,subtitle);
  const close=document.createElement("button");close.type="button";close.className="stock-secondary-button";close.textContent="Fermer";close.onclick=()=>overlay.remove();
  header.append(heading,close);modal.appendChild(header);
  const searchWrap=document.createElement("div");searchWrap.className="stock-search-wrap stock-delivery-search-wrap";
  const searchIcon=document.createElement("span");searchIcon.className="stock-search-icon";searchIcon.textContent="⌕";searchIcon.setAttribute("aria-hidden","true");
  const search=document.createElement("input");search.type="search";search.className="stock-search-input";search.placeholder="Rechercher un produit (ex. Coca-Cola)…";search.setAttribute("aria-label","Rechercher un produit dans la livraison");
  const clearSearch=document.createElement("button");clearSearch.type="button";clearSearch.className="stock-search-clear";clearSearch.textContent="×";clearSearch.setAttribute("aria-label","Effacer la recherche");clearSearch.hidden=true;
  const updateClearSearch=()=>{clearSearch.hidden=!search.value;};
  clearSearch.addEventListener("click",()=>{search.value="";applyDeliverySearch();updateClearSearch();search.focus();});
  search.addEventListener("input",updateClearSearch);
  searchWrap.append(searchIcon,search,clearSearch);modal.appendChild(searchWrap);
  const form=document.createElement("div");form.className="stock-delivery-content";
  const fields=[];
  stockAreasData.forEach(area=>{
    const areaCategories=stockCategoriesData.filter(category=>category.area===area.id);
    const areaBlock=document.createElement("section");areaBlock.className="stock-delivery-area";areaBlock.dataset.searchArea=area.name;
    const areaTitle=document.createElement("h3");areaTitle.textContent=area.name;areaBlock.appendChild(areaTitle);
    if(!areaCategories.length){
      const empty=document.createElement("p");empty.className="stock-delivery-empty";empty.textContent="Aucune catégorie dans cet espace.";areaBlock.appendChild(empty);
    }
    areaCategories.forEach(category=>{
      const categoryBlock=document.createElement("div");categoryBlock.className="stock-delivery-category";categoryBlock.dataset.searchCategory=category.name;
      const categoryTitle=document.createElement("h4");categoryTitle.textContent=category.name;categoryBlock.appendChild(categoryTitle);
      const products=stockProductsData.filter(product=>product.categoryId===category.id);
      if(!products.length){
        const empty=document.createElement("p");empty.className="stock-delivery-empty";empty.textContent="Aucun produit dans cette catégorie.";categoryBlock.appendChild(empty);
      }
      products.forEach(product=>{
        const row=document.createElement("label");row.className="stock-delivery-row";row.dataset.searchProduct=product.name;
        const info=document.createElement("span");info.className="stock-delivery-product";
        const name=document.createElement("strong");name.textContent=product.name;
        const current=document.createElement("small");current.textContent="Actuel : "+formatStockNumber(product.quantity)+" "+(product.unit||"unité");
        info.append(name,current);
        const input=document.createElement("input");input.type="number";input.min="0";input.step="any";input.inputMode="decimal";input.placeholder="0";input.setAttribute("aria-label","Quantité reçue pour "+product.name);
        input.dataset.productId=product.id;
        const unit=document.createElement("small");unit.className="stock-delivery-unit";unit.textContent=product.unit||"unité";
        const amount=document.createElement("span");amount.className="stock-delivery-amount";amount.append(input,unit);
        row.append(info,amount);categoryBlock.appendChild(row);fields.push(input);
      });
      areaBlock.appendChild(categoryBlock);
    });
    form.appendChild(areaBlock);
  });
  if(!stockProductsData.length){
    const empty=document.createElement("p");empty.className="stock-empty-state";empty.textContent="Ajoutez d'abord des produits dans votre stock pour enregistrer une livraison.";form.appendChild(empty);
  }
  const applyDeliverySearch=()=>{const query=normalizeStockSearch(search.value);form.querySelectorAll(".stock-delivery-area").forEach(area=>{let areaVisible=false;area.querySelectorAll(".stock-delivery-category").forEach(category=>{const categoryMatch=normalizeStockSearch(category.dataset.searchCategory||"").includes(query);let categoryVisible=false;category.querySelectorAll(".stock-delivery-row").forEach(row=>{const visible=!query||categoryMatch||normalizeStockSearch(row.dataset.searchProduct||"").includes(query);row.hidden=!visible;if(visible)categoryVisible=true;});category.hidden=!!query&&!categoryVisible;if(categoryVisible)areaVisible=true;});area.hidden=!!query&&!areaVisible;});};
  search.addEventListener("input",()=>{applyDeliverySearch();updateClearSearch();});
  modal.appendChild(form);
  const footer=document.createElement("div");footer.className="stock-delivery-footer";
  const cancel=document.createElement("button");cancel.type="button";cancel.className="stock-secondary-button";cancel.textContent="Annuler";cancel.onclick=()=>overlay.remove();
  const save=document.createElement("button");save.type="button";save.className="primary";save.textContent="Ajouter au stock";
  save.disabled=fields.length===0;
  save.onclick=async()=>{
    if(save.disabled)return;
    const cloud=window.AtlasCloud;
    if(!cloud?.isReady?.()){alert("Connexion cloud indisponible : la livraison n'a pas été enregistrée. Reconnectez ATLAS puis réessayez.");return;}
    const additions=[];
    for(const input of fields){
      const raw=input.value.trim();
      if(!raw)continue;
      const quantity=Number(raw);
      if(!Number.isFinite(quantity)||quantity<0){
        alert("Saisissez une quantité reçue valide ou laissez le champ vide.");input.focus();return;
      }
      if(quantity>0)additions.push({productId:input.dataset.productId,quantity});
    }
    if(!additions.length){alert("Indiquez au moins une quantité reçue.");return;}
    const changes=additions.map(({productId,quantity})=>{
      const product=stockProductsData.find(item=>String(item.id)===String(productId));
      return product?{product,previous:Number(product.quantity)||0,next:Number(((Number(product.quantity)||0)+quantity).toFixed(3))}:null;
    });
    if(changes.some(change=>!change)){alert("Un produit de cette livraison n'existe plus. Fermez puis rouvrez la fenêtre.");return;}
    const previousLocal=localStorage.getItem(STORAGE_KEY);
    const previousCloud=cloud.getState();
    const previousMovements=stockMovementsData.slice();
    save.disabled=true;save.textContent="Synchronisation…";
    try{
      changes.forEach(change=>{change.product.quantity=change.next;});
      saveData("livraison");
      const locallySaved=JSON.parse(localStorage.getItem(STORAGE_KEY)||"{}");
      if(!Array.isArray(locallySaved.stockProducts)||changes.some(change=>{const stored=locallySaved.stockProducts.find(item=>String(item.id)===String(change.product.id));return !stored||Number(stored.quantity)!==change.next;}))throw new Error("La sauvegarde locale de la livraison a échoué.");
      if(!(await cloud.flush()))throw new Error("Supabase n'a pas confirmé la livraison.");
      renderStock();overlay.remove();
      const total=changes.length;
      notify("Livraison enregistrée",total+" produit(s) mis à jour dans le stock.");
      alert("Livraison enregistrée et synchronisée : les quantités reçues ont été ajoutées au stock.");
    }catch(error){
      changes.forEach(change=>{change.product.quantity=change.previous;});
      stockMovementsData=previousMovements;
      try{
        if(previousLocal===null)localStorage.removeItem(STORAGE_KEY);else localStorage.setItem(STORAGE_KEY,previousLocal);
        cloud.queueSave(previousCloud);
        await cloud.flush();
      }catch(rollbackError){console.error("Restauration cloud après échec de livraison impossible :",rollbackError);}
      console.error("Livraison non confirmée :",error);
      save.disabled=false;save.textContent="Ajouter au stock";
      alert("La livraison n'a pas été confirmée par le cloud. Les quantités précédentes ont été restaurées ; vérifie la connexion avant de recommencer.");
      renderStock();
    }
  };
  footer.append(cancel,save);modal.appendChild(footer);
  overlay.appendChild(modal);
  overlay.addEventListener("click",event=>{if(event.target===overlay)overlay.remove();});
  document.body.appendChild(overlay);
}

function normalizeStockSearch(value) {
  return String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("fr-FR").trim();
}

function openBulkStockCategoryModal(categoryId) {
  const category=stockCategoriesData.find(item=>item.id===categoryId);
  if(!category)return;
  document.querySelector(".stock-bulk-category-overlay")?.remove();
  const overlay=document.createElement("div");overlay.className="edit-overlay stock-bulk-category-overlay";
  const modal=document.createElement("section");modal.className="panel-card edit-modal stock-bulk-category-modal";modal.setAttribute("role","dialog");modal.setAttribute("aria-modal","true");
  const header=document.createElement("div");header.className="stock-menus-header";
  const heading=document.createElement("div");const title=document.createElement("h2");title.textContent="Ajouter plusieurs articles";
  const desc=document.createElement("p");desc.textContent="Collez une liste, avec un article par ligne. Les nouveaux articles seront créés dans « "+category.name+" ».";
  heading.append(title,desc);const close=document.createElement("button");close.type="button";close.className="stock-secondary-button";close.textContent="Fermer";close.onclick=()=>overlay.remove();header.append(heading,close);
  const textarea=document.createElement("textarea");textarea.className="stock-bulk-category-textarea";textarea.placeholder="Coca-Cola\nOrangina\nIce Tea\nPerrier";textarea.rows=7;
  const info=document.createElement("p");info.className="stock-bulk-category-info";info.textContent="Les lignes deviennent des articles. Le prix, la quantité et l’unité pourront être complétés ensuite.";
  const actions=document.createElement("div");actions.className="stock-menus-footer";
  const cancel=document.createElement("button");cancel.type="button";cancel.className="stock-secondary-button";cancel.textContent="Annuler";cancel.onclick=()=>overlay.remove();
  const add=document.createElement("button");add.type="button";add.className="primary";add.textContent="Créer les articles";
  add.onclick=()=>{
    const names=textarea.value.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
    if(!names.length){alert("Ajoutez au moins un nom d’article.");return;}
    const seen=new Set(stockProductsData.filter(p=>p.categoryId===category.id).map(p=>p.name.trim().toLocaleLowerCase("fr-FR")));
    const unique=[];const duplicates=[];
    names.forEach(name=>{const key=name.toLocaleLowerCase("fr-FR");if(seen.has(key)){duplicates.push(name);return;}seen.add(key);unique.push(name);});
    if(!unique.length){alert("Tous ces articles existent déjà dans cette sous-catégorie.");return;}
    unique.forEach(name=>stockProductsData.push({id:makeId(),categoryId:category.id,name,price:null,purchasePriceHT:null,quantity:0,unit:"unité",categoryOptionGroupIds:[...(category.optionGroupIds||[])],updatedAt:new Date().toISOString()}));
    editingStockProductId=null;saveData();overlay.remove();renderStock();
    alert(unique.length+" article(s) ajouté(s). Vous pouvez maintenant compléter leurs prix et quantités."+(duplicates.length?" "+duplicates.length+" doublon(s) ignoré(s).":""));
  };
  actions.append(cancel,add);modal.append(header,textarea,info,actions);overlay.append(modal);
  overlay.addEventListener("click",event=>{if(event.target===overlay)overlay.remove();});
  document.body.append(overlay);requestAnimationFrame(()=>textarea.focus());
}

function addNestedStockCategory(parentId){
  const parent=stockCategoriesData.find(item=>String(item.id)===String(parentId));if(!parent)return;
  document.querySelector(".stock-nested-category-overlay")?.remove();
  const overlay=document.createElement("div");overlay.className="edit-overlay stock-nested-category-overlay";
  const modal=document.createElement("section");modal.className="panel-card edit-modal stock-nested-category-modal";modal.setAttribute("role","dialog");modal.setAttribute("aria-modal","true");
  const title=document.createElement("h2");title.textContent="Ajouter une sous-catégorie";
  const help=document.createElement("p");help.textContent="Elle sera rangée dans « "+getStockCategoryPath(parent).map(item=>item.name).join(" › ")+" ».";
  const label=document.createElement("label");label.className="stock-edit-field";label.textContent="Nom de la sous-catégorie";
  const input=document.createElement("input");input.type="text";input.placeholder="Ex. Sirops, Sans alcool, Aromatisés…";input.maxLength=60;label.append(input);
  const hint=document.createElement("small");hint.textContent="Tu pourras ensuite ajouter des articles vendables directement ici, ou créer d’autres sous-catégories.";
  const actions=document.createElement("div");actions.className="stock-field-settings-actions";
  const cancel=document.createElement("button");cancel.type="button";cancel.className="stock-secondary-button";cancel.textContent="Annuler";cancel.onclick=()=>overlay.remove();
  const save=document.createElement("button");save.type="button";save.className="primary";save.textContent="Créer la sous-catégorie";
  const submit=()=>{const name=input.value.trim();if(!name){input.focus();return;}const duplicate=stockCategoriesData.some(item=>String(item.parentCategoryId||"")===String(parent.id)&&item.name.toLocaleLowerCase("fr-FR")===name.toLocaleLowerCase("fr-FR"));if(duplicate){alert("Une sous-catégorie porte déjà ce nom ici.");return;}const category={id:makeId(),area:parent.area,parentCategoryId:String(parent.id),name,catalogVisible:true};stockCategoriesData.push(category);getStockCategoryPath(parent).forEach(entry=>expandedStockCategoryIds.add(String(entry.id)));expandedStockCategoryIds.add(String(category.id));saveData();overlay.remove();renderStock();};
  save.onclick=submit;input.addEventListener("keydown",event=>{if(event.key==="Enter"){event.preventDefault();submit();}});
  actions.append(cancel,save);modal.append(title,help,label,hint,actions);overlay.append(modal);overlay.addEventListener("click",event=>{if(event.target===overlay)overlay.remove();});document.body.append(overlay);requestAnimationFrame(()=>input.focus());
}
function renderNestedStockCategory(category){
  const card=document.createElement("section");card.className="stock-nested-category-card";
  const heading=document.createElement("div");heading.className="stock-nested-category-heading";
  const title=document.createElement("strong");title.textContent=category.name;
  const count=stockProductsData.filter(product=>String(product.categoryId)===String(category.id)).length;
  const childCount=stockCategoriesData.filter(item=>String(item.parentCategoryId)===String(category.id)).length;
  const meta=document.createElement("small");meta.textContent=count+" article(s)"+(childCount?" · "+childCount+" sous-catégorie(s)":"");
  const tools=document.createElement("div");tools.className="stock-nested-category-tools";
  const gear=document.createElement("button");gear.type="button";gear.className="stock-field-settings-button";gear.textContent="⚙";gear.title="Paramètres de "+category.name;gear.onclick=()=>openStockFieldSettings("category",category.id);
  const add=document.createElement("button");add.type="button";add.className="stock-category-add-button";add.textContent="+";add.title="Ajouter un article vendable";add.onclick=()=>openStockProductModal(category.id);
  const addChild=document.createElement("button");addChild.type="button";addChild.className="stock-secondary-button stock-nested-add-child";addChild.textContent="+ Sous-catégorie";addChild.onclick=()=>addNestedStockCategory(category.id);
  const toggle=document.createElement("button");toggle.type="button";toggle.className="stock-category-collapse-toggle";toggle.innerHTML='<svg class="stock-category-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 9.5 12 15l5.5-5.5"/></svg>';
  const expanded=expandedStockCategoryIds.has(String(category.id));toggle.classList.toggle("is-expanded",expanded);toggle.setAttribute("aria-expanded",String(expanded));toggle.setAttribute("aria-label",expanded?"Replier":"Déplier");toggle.onclick=()=>{if(expandedStockCategoryIds.has(String(category.id)))expandedStockCategoryIds.delete(String(category.id));else expandedStockCategoryIds.add(String(category.id));renderStock();};
  tools.append(gear,add,addChild,toggle);heading.append(title,meta,tools);card.append(heading);
  const content=document.createElement("div");content.className="stock-nested-category-content";content.hidden=!expanded;card.append(content);
  const actions=document.createElement("div");actions.className="stock-category-actions stock-nested-category-actions";
  const catalog=document.createElement("label");catalog.className="stock-catalog-visibility";const visible=document.createElement("input");visible.type="checkbox";visible.checked=category.catalogVisible!==false;visible.onchange=()=>{category.catalogVisible=visible.checked;saveData();};catalog.append(visible,document.createTextNode("Afficher au catalogue"));catalog.dataset.stockConfigField="catalogVisible";
  const vatLabel=document.createElement("label");vatLabel.className="stock-vat-field";vatLabel.textContent="TVA";
  const vat=document.createElement("select");vat.className="stock-vat-select";vat.innerHTML='<option value="">Hériter du niveau supérieur</option><option value="5.5">5,5 %</option><option value="10">10 %</option><option value="20">20 %</option>';vat.value=category.vatRate==null?"":String(category.vatRate);vat.onchange=()=>updateStockVat("category",category.id,vat.value);
  const effective=document.createElement("small");effective.className="stock-vat-effective";const rate=getStockVat(category);effective.textContent=rate==null?"TVA effective : non définie":"TVA effective : "+String(rate).replace(".",",")+" %";vatLabel.append(vat,effective);
  const rename=document.createElement("button");rename.type="button";rename.className="stock-secondary-button";rename.textContent="Renommer";rename.onclick=()=>renameStockCategory(category.id);
  const remove=document.createElement("button");remove.type="button";remove.className="danger-button stock-secondary-button";remove.textContent="Supprimer";remove.onclick=()=>deleteStockCategory(category.id);
  actions.append(catalog,vatLabel,rename,remove);content.append(actions);
  const optionField=document.createElement("fieldset");optionField.className="stock-option-associations stock-nested-option-associations";
  const optionLegend=document.createElement("legend");optionLegend.textContent="Options pour cette catégorie";optionField.append(optionLegend);
  if(optionGroupsData.length){optionGroupsData.forEach(group=>{const label=document.createElement("label");label.className="stock-option-association";const check=document.createElement("input");check.type="checkbox";check.checked=(category.optionGroupIds||[]).includes(group.id);check.onchange=()=>{const ids=new Set(category.optionGroupIds||[]);if(check.checked)ids.add(group.id);else ids.delete(group.id);category.optionGroupIds=[...ids];stockProductsData.filter(product=>String(product.categoryId)===String(category.id)).forEach(product=>{product.categoryOptionGroupIds=[...category.optionGroupIds];});saveData();};const text=document.createElement("span");text.textContent=group.name+(group.required?" · obligatoire":" · facultatif");label.append(check,text);optionField.append(label);});}
  else{const hint=document.createElement("small");hint.textContent="Crée d’abord un groupe dans « Options & suppléments ».";optionField.append(hint);}
  content.append(optionField);
  const children=stockCategoriesData.filter(item=>String(item.parentCategoryId)===String(category.id));
  if(children.length){const childWrap=document.createElement("div");childWrap.className="stock-nested-category-children";children.forEach(child=>childWrap.appendChild(renderNestedStockCategory(child)));content.append(childWrap);}
  const products=stockProductsData.filter(product=>String(product.categoryId)===String(category.id));
  if(products.length){const list=document.createElement("div");list.className="stock-nested-category-products";products.forEach(product=>list.appendChild(product.id===editingStockProductId?renderStockProductEditor(product):renderStockProductRow(product)));content.append(list);}
  else if(!children.length){const empty=document.createElement("p");empty.className="stock-category-empty";empty.textContent="Aucun article ni sous-catégorie. Ajoute un article vendable ou crée un niveau inférieur.";content.append(empty);}
  applyStockFieldVisibility(card,category);return card;
}

function getAdminStockRequirement(product, quantity) {
  const kegId=product?.stockSourceKegProductId;
  if(kegId){
    const keg=stockProductsData.find(item=>String(item.id)===String(kegId));
    const serving=Number(product.servingVolumeCl)||0,volume=Number(keg?.kegVolumeL)||0;
    if(!keg||serving<=0||volume<=0)return null;
    return {product:keg,quantity:Number((Number(quantity)*serving/100/volume).toFixed(6))};
  }
  const bottleId=product?.stockSourceBottleProductId||product?.wineSourceProductId;
  if(bottleId){
    const bottle=stockProductsData.find(item=>String(item.id)===String(bottleId));
    const bottleVolume=Number(bottle?.bottleVolumeCl)||0,serving=Number(product.servingVolumeCl)||0;
    if(!bottle||bottleVolume<=0||serving<=0)return null;
    return {product:bottle,quantity:Number((Number(quantity)*serving/bottleVolume).toFixed(6))};
  }
  return {product,quantity:Number(quantity)};
}
function getAdminStockLossNeeds(product, quantity) {
  const needs=new Map();
  if(Array.isArray(product?.recipeIngredients)&&product.recipeIngredients.length){
    for(const item of product.recipeIngredients){
      const ingredient=stockProductsData.find(entry=>String(entry.id)===String(item.productId));
      if(!ingredient)return null;
      const unit=String(item.unit||ingredient.unit||"unité").toLowerCase();
      const stockUnit=String(ingredient.unit||"unité").toLowerCase();
      let amount=Number(item.quantity)*Number(quantity);
      if(!Number.isFinite(amount)||amount<=0)return null;
      if((unit==="cl"||unit==="ml")&&Number(ingredient.bottleVolumeCl)>0)amount=(unit==="ml"?amount/10:amount)/Number(ingredient.bottleVolumeCl);
      else if((unit==="cl"||unit==="ml")&&stockUnit==="l")amount=amount/(unit==="ml"?1000:100);
      else if(ingredient.kegVolumeL&&unit==="l")amount=amount/Number(ingredient.kegVolumeL);
      else if(ingredient.kegVolumeL&&unit==="cl")amount=amount/100/Number(ingredient.kegVolumeL);
      else if(ingredient.kegVolumeL&&unit==="ml")amount=amount/1000/Number(ingredient.kegVolumeL);
      else if(unit!==stockUnit&&!(unit==="unité"&&stockUnit==="unité")&&!(unit==="dose"&&stockUnit==="dose")&&!(unit==="portion"&&stockUnit==="portion"))return null;
      const req=getAdminStockRequirement(ingredient,amount);
      if(!req?.product||!Number.isFinite(req.quantity))return null;
      const id=String(req.product.id);
      needs.set(id,(needs.get(id)||0)+req.quantity);
    }
    return needs;
  }
  const req=getAdminStockRequirement(product,quantity);
  if(!req?.product||!Number.isFinite(req.quantity))return null;
  needs.set(String(req.product.id),req.quantity);
  return needs;
}
function openStockLossModal(preselectedProductId="") {
  const overlay=document.createElement("div");
  overlay.className="edit-overlay stock-loss-overlay";
  const modal=document.createElement("section");
  modal.className="panel-card edit-modal stock-loss-modal";
  modal.setAttribute("role","dialog");modal.setAttribute("aria-modal","true");modal.setAttribute("aria-labelledby","stockLossTitle");
  const heading=document.createElement("div");heading.className="stock-loss-heading";
  const title=document.createElement("h2");title.id="stockLossTitle";title.textContent="Déclarer une perte";
  const close=document.createElement("button");close.type="button";close.className="stock-loss-close";close.textContent="×";close.setAttribute("aria-label","Fermer");
  heading.append(title,close);
  const help=document.createElement("p");help.className="product-help";help.textContent="La quantité sera retirée du stock et l'opération restera dans l'historique.";
  const makeField=(labelText,control)=>{const label=document.createElement("label");label.className="stock-loss-field";const caption=document.createElement("span");caption.textContent=labelText;label.append(caption,control);return label;};
  const productSelect=document.createElement("select");productSelect.required=true;
  const availableProducts=stockProductsData.filter(item=>item&&item.id&&item.name);
  availableProducts.forEach(product=>{
    const category=stockCategoriesData.find(entry=>String(entry.id)===String(product.categoryId));
    const option=document.createElement("option");option.value=String(product.id);
    option.textContent=(category?.name?category.name+" · ":"")+product.name+" · stock "+formatStockNumber(product.quantity)+" "+(product.unit||"unité");
    productSelect.appendChild(option);
  });
  if(preselectedProductId&&availableProducts.some(item=>String(item.id)===String(preselectedProductId)))productSelect.value=String(preselectedProductId);
  const quantity=document.createElement("input");quantity.type="number";quantity.min="0.001";quantity.step="0.001";quantity.value="1";quantity.inputMode="decimal";
  const reason=document.createElement("select");
  [["casse","Casse"],["peremption","Produit périmé"],["produit_endommage","Produit abîmé / inutilisable"],["erreur_preparation","Erreur de préparation"],["perte_disparition","Perte / disparition"],["gaspillage","Gaspillage"],["autre","Autre"]].forEach(([value,label])=>reason.appendChild(new Option(label,value)));
  const comment=document.createElement("textarea");comment.rows=2;comment.maxLength=500;comment.placeholder="Précision facultative…";
  const estimate=document.createElement("div");estimate.className="stock-loss-estimate";
  const actions=document.createElement("div");actions.className="stock-loss-actions";
  const cancel=document.createElement("button");cancel.type="button";cancel.className="stock-secondary-button";cancel.textContent="Annuler";
  const confirmButton=document.createElement("button");confirmButton.type="button";confirmButton.className="button button-primary";confirmButton.textContent="Confirmer la perte";
  actions.append(cancel,confirmButton);
  modal.append(heading,help,makeField("Article concerné",productSelect),makeField("Quantité perdue",quantity),makeField("Motif",reason),makeField("Commentaire (facultatif)",comment),estimate,actions);
  overlay.appendChild(modal);document.body.appendChild(overlay);
  const closeModal=()=>overlay.remove();
  close.addEventListener("click",closeModal);cancel.addEventListener("click",closeModal);
  overlay.addEventListener("click",event=>{if(event.target===overlay)closeModal();});
  const getSelection=()=>{
    const product=availableProducts.find(item=>String(item.id)===String(productSelect.value));
    const amount=Number(quantity.value);
    if(!product||!Number.isFinite(amount)||amount<=0)return null;
    const needs=getAdminStockLossNeeds(product,amount);
    if(!needs)return {product,amount,needs:null,error:"Impossible de calculer les ingrédients ou le stock associé à cet article. Vérifie sa recette et ses liaisons de stock."};
    let total=0,costKnown=true;
    const costsByProductId={};
    for(const [id,needed] of needs){
      const stock=stockProductsData.find(item=>String(item.id)===id);
      if(!stock||!Number.isFinite(Number(stock.quantity))||Number(stock.quantity)+1e-8<needed)return {product,amount,needs,error:"Stock insuffisant pour "+(stock?.name||"un ingrédient")+". Disponible : "+formatStockNumber(stock?.quantity||0)+" "+(stock?.unit||"unité")+"."};
      const price=Number(stock.purchasePriceHT);
      if(stock.purchasePriceHT===null||stock.purchasePriceHT===undefined||stock.purchasePriceHT===""||!Number.isFinite(price)){costKnown=false;costsByProductId[id]=null;}
      else {const cents=Math.round(price*needed*100);costsByProductId[id]=cents;total+=cents;}
    }
    return {product,amount,needs,costKnown,costsByProductId,totalCents:costKnown?total:null};
  };
  const refresh=()=>{
    const selection=getSelection();
    if(!selection){estimate.textContent="Sélectionne un article et une quantité valide.";confirmButton.disabled=true;return;}
    if(selection.error){estimate.textContent=selection.error;estimate.classList.add("is-error");confirmButton.disabled=true;return;}
    estimate.classList.remove("is-error");
    estimate.textContent=selection.costKnown?"Coût d'achat estimé : "+(selection.totalCents/100).toLocaleString("fr-FR",{style:"currency",currency:"EUR"}):"Coût non calculable : renseigne le prix d'achat HT des articles concernés.";
    confirmButton.disabled=false;
  };
  productSelect.addEventListener("change",refresh);quantity.addEventListener("input",refresh);refresh();
  confirmButton.addEventListener("click",async()=>{
    if(confirmButton.disabled)return;
    const selection=getSelection();
    if(!selection||selection.error){refresh();return;}
    const cloud=window.AtlasCloud;
    if(!cloud?.isReady?.()){alert("Connexion cloud indisponible. Reconnecte ATLAS avant d'enregistrer une perte.");return;}
    const previousLocal=localStorage.getItem(STORAGE_KEY);
    const previousCloud=cloud.getState();
    const previousMovements=stockMovementsData.slice();
    const changes=[];
    for(const [id,needed] of selection.needs){
      const product=stockProductsData.find(item=>String(item.id)===String(id));
      if(!product||!Number.isFinite(Number(product.quantity))||Number(product.quantity)+1e-8<needed){
        alert("Le stock a changé depuis le calcul. Actualise les stocks puis recommence.");
        refresh();return;
      }
      changes.push({product,previous:Number(product.quantity),next:Number((Number(product.quantity)-needed).toFixed(6))});
    }
    confirmButton.disabled=true;confirmButton.textContent="Synchronisation…";
    try{
      const at=new Date().toISOString();
      changes.forEach(change=>{change.product.quantity=change.next;change.product.updatedAt=at;});
      const details={loss:true,productId:selection.product.id,productName:selection.product.name,reason:reason.value,comment:comment.value.trim(),costsByProductId:selection.costsByProductId};
      saveData("perte:"+reason.value,details);
      const locallySaved=JSON.parse(localStorage.getItem(STORAGE_KEY)||"{}");
      if(!Array.isArray(locallySaved.stockProducts)||changes.some(change=>{
        const stored=locallySaved.stockProducts.find(item=>String(item.id)===String(change.product.id));
        return !stored||Math.abs(Number(stored.quantity)-change.next)>0.000001;
      }))throw new Error("La sauvegarde locale de la perte a échoué.");
      if(!(await cloud.flush()))throw new Error("La synchronisation cloud n'a pas été confirmée.");
      closeModal();renderStock();
      alert("Perte enregistrée et synchronisée. Le stock et l'historique ont été mis à jour.");
    }catch(error){
      changes.forEach(change=>{change.product.quantity=change.previous;});
      stockMovementsData=previousMovements;
      try{
        if(previousLocal===null)localStorage.removeItem(STORAGE_KEY);else localStorage.setItem(STORAGE_KEY,previousLocal);
        cloud.queueSave(previousCloud);
        await cloud.flush();
      }catch(rollbackError){console.error("Restauration cloud après échec de perte impossible :",rollbackError);}
      console.error("Perte non confirmée :",error);
      confirmButton.disabled=false;confirmButton.textContent="Confirmer la perte";
      renderStock();refresh();
      alert("La perte n'a pas été confirmée par le cloud. Les quantités précédentes ont été restaurées ; vérifie la connexion avant de recommencer.");
    }
  });
  close.focus();
}

function renderStock() {
  const container = el("stockCategoryList");
  const categorySelect = el("stockProductCategory");
  if (!container || !categorySelect) return;

  const areaCategoriesAll=stockCategoriesData.filter(category=>String(category.area)===String(stockActiveArea));
  const areaCategories=areaCategoriesAll.filter(category=>!category.parentCategoryId);
  renderStockAreaTabs();
  let searchWrap = document.getElementById("stockProductSearchWrap");
  if (!searchWrap) {
    searchWrap = document.createElement("div"); searchWrap.id = "stockProductSearchWrap"; searchWrap.className = "stock-search-wrap";
    const icon = document.createElement("span"); icon.textContent = "⌕"; icon.setAttribute("aria-hidden", "true");
    icon.className = "stock-search-icon";
    const input = document.createElement("input"); input.id = "stockProductSearch"; input.type = "search"; input.className = "stock-search-input"; input.placeholder = "Rechercher un produit dans tous les stocks…"; input.setAttribute("aria-label", "Rechercher un produit dans le stock");
    const clear = document.createElement("button"); clear.type = "button"; clear.className = "stock-search-clear"; clear.textContent = "×"; clear.setAttribute("aria-label", "Effacer la recherche"); clear.hidden = true;
    clear.addEventListener("click", () => { input.value = ""; renderStock(); input.focus(); });
    input.addEventListener("input", () => { clear.hidden = !input.value; renderStock(); });
    searchWrap.append(icon, input, clear); const areaTabs = el("stockAreaTabs"); if (areaTabs?.parentNode) areaTabs.parentNode.insertBefore(searchWrap, areaTabs.nextSibling); else container.parentNode.insertBefore(searchWrap, container);
  }
  const stockHeadingActions = document.querySelector("#stockSection .stock-heading-actions");
  if(stockHeadingActions&&!document.getElementById("stockDeclareLoss")){
    const lossWrap=document.createElement("div");lossWrap.className="stock-loss-action";
    const lossButton=document.createElement("button");lossButton.type="button";lossButton.id="stockDeclareLoss";lossButton.className="secondary-button";lossButton.textContent="− Déclarer une perte";
    const lossHint=document.createElement("small");lossHint.textContent="Casse, péremption, gaspillage…";
    lossButton.addEventListener("click",()=>openStockLossModal());
    lossWrap.append(lossButton,lossHint);stockHeadingActions.appendChild(lossWrap);
  }
  if (stockHeadingActions && !document.getElementById("stockAnalyzeAllWines")) {
    const aliaWrap = document.createElement("div");
    aliaWrap.className = "stock-alia-action";
    const wineBatchButton = document.createElement("button");
    wineBatchButton.type = "button";
    wineBatchButton.id = "stockAnalyzeAllWines";
    wineBatchButton.className = "secondary-button";
    wineBatchButton.textContent = "✦ Accords mets-vins avec Alia";
    wineBatchButton.setAttribute("aria-label", "Analyser les vins du stock pour proposer des accords avec les plats du restaurant");
    const aliaHint = document.createElement("small");
    aliaHint.textContent = "Alia propose quels plats associer à chaque vin.";
    wineBatchButton.addEventListener("click", async () => {
      wineBatchButton.disabled = true;
      wineBatchButton.textContent = "Analyse des vins en cours…";
      try {
        const batch = await window.AtlasWinePairings?.analyzeAvailable?.();
        if (!batch) throw new Error("Le module d’analyse groupée n’est pas disponible.");
        const saved = await window.AtlasWinePairings?.apply?.(batch);
        if (!saved) throw new Error("Alia n’a pas confirmé l’enregistrement des accords.");
        window.dispatchEvent(new CustomEvent("atlas-wine-batch-proposal", {
          detail: { ...batch, applied: true, appliedCount: saved.count, appliedNames: saved.names }
        }));
      } catch (error) {
        alert(error.message || "Impossible d’analyser les vins.");
      } finally {
        wineBatchButton.disabled = false;
        wineBatchButton.textContent = "✦ Accords mets-vins avec Alia";
      }
    });
    aliaWrap.append(wineBatchButton, aliaHint);
    stockHeadingActions.appendChild(aliaWrap);
  }
  let subcategoryNav = document.getElementById("stockSubcategoryTabs");
  if (!subcategoryNav) {
    subcategoryNav = document.createElement("div");
    subcategoryNav.id = "stockSubcategoryTabs";
    subcategoryNav.className = "stock-subcategory-switch";
    subcategoryNav.setAttribute("role", "group");
    subcategoryNav.setAttribute("aria-label", "Choisir une sous-catégorie");
  }
  if (searchWrap.parentNode) searchWrap.parentNode.insertBefore(subcategoryNav, searchWrap.nextSibling);
  subcategoryNav.innerHTML = "";
  const allCategoryButton = document.createElement("button");
  allCategoryButton.type = "button";
  allCategoryButton.className = "stock-subcategory-tab" + (stockActiveCategoryId === "all" ? " selected" : "");
  allCategoryButton.setAttribute("aria-pressed", String(stockActiveCategoryId === "all"));
  allCategoryButton.textContent = "Toutes";
  allCategoryButton.addEventListener("click", () => { stockActiveCategoryId = "all"; renderStock(); });
  subcategoryNav.appendChild(allCategoryButton);
  areaCategories.forEach(category => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "stock-subcategory-tab" + (String(stockActiveCategoryId) === String(category.id) ? " selected" : "");
    button.setAttribute("aria-pressed", String(String(stockActiveCategoryId) === String(category.id)));
    button.textContent = category.name;
    button.addEventListener("click", () => { stockActiveCategoryId = category.id; renderStock(); });
    subcategoryNav.appendChild(button);
  });
  subcategoryNav.hidden = !!normalizeStockSearch(searchWrap.querySelector("input")?.value || "");
  const searchInput = searchWrap.querySelector("input");
  const searchClearButton = searchWrap.querySelector(".stock-search-clear");
  if (searchClearButton) searchClearButton.hidden = !searchInput.value;
  const searchQuery = normalizeStockSearch(searchInput.value);

  // Pendant une recherche, les résultats apparaissent immédiatement sous la barre.
  const areaTabs = el("stockAreaTabs");
  if (searchQuery) {
    searchWrap.parentNode.insertBefore(container, searchWrap.nextSibling);
    subcategoryNav.hidden = true;
  } else {
    const setupCard = document.querySelector(".stock-setup-card");
    if (setupCard?.parentNode) setupCard.parentNode.insertBefore(container, setupCard.nextSibling);
  }

  const previousCategory = categorySelect.value;
  categorySelect.innerHTML = "";
  stockCategoriesData.filter(category=>String(category.area)===String(stockActiveArea)).forEach(category=>{
    const option=document.createElement("option");option.value=category.id;
    option.textContent=getStockCategoryPath(category).map((item,index)=>index?"  › "+item.name:item.name).join("");
    categorySelect.appendChild(option);
  });
  if (stockCategoriesData.some(category => category.id === previousCategory)) {
    categorySelect.value = previousCategory;
  } else if (areaCategories.length) {
    categorySelect.value = areaCategories[0].id;
  }
  categorySelect.disabled = stockCategoriesData.length === 0;
  if (!stockCategoriesData.length) {
    const option = document.createElement("option");
    option.value = "";
    option.textContent = "Créez d'abord une catégorie";
    categorySelect.appendChild(option);
  }

  const areaCategoryIds=new Set(areaCategoriesAll.map(category=>String(category.id)));
  const areaProducts=stockProductsData.filter(product=>areaCategoryIds.has(String(product.categoryId)));
  const totalValue = areaProducts.reduce((total, product) =>
    total + (Number(product.price) || 0) * (Number(product.quantity) || 0), 0
  );
  if (el("stockCategoryCount")) el("stockCategoryCount").textContent = String(areaCategoriesAll.length);
  if (el("stockProductCount")) el("stockProductCount").textContent = String(areaProducts.length);
  if (el("stockValue")) el("stockValue").textContent = formatStockNumber(totalValue) + " €";

  container.innerHTML = "";
  renderOptionGroupsManager();
  const categoriesToDisplay = searchQuery ? stockCategoriesData : (stockActiveCategoryId === "all" ? areaCategories : areaCategories.filter(category => String(category.id) === String(stockActiveCategoryId)));
  if (!categoriesToDisplay.length) {
    const empty = document.createElement("div");
    empty.className = "stock-empty-state";
    empty.textContent = "Aucune catégorie pour le moment. Créez votre première catégorie ci-dessus.";
    container.appendChild(empty);
    return;
  }

  let visibleProductCount = 0;
  categoriesToDisplay.forEach(category => {
    const card = document.createElement("article");
    card.className = "stock-category-card";
    const heading = document.createElement("div");
    heading.className = "stock-category-heading";
    const titleGroup = document.createElement("div");
    titleGroup.className = "stock-category-title";
    const title = document.createElement("h3");
    title.textContent = category.name;
    const titleLine=document.createElement("div");
    titleLine.className="stock-category-title-line";
    titleLine.appendChild(title);
    titleGroup.appendChild(titleLine);
    const categoryTools=document.createElement("div");
    categoryTools.className="stock-category-tools";
    const categorySettings=document.createElement("button");
    categorySettings.type="button";categorySettings.className="stock-field-settings-button stock-category-field-settings-button";
    categorySettings.textContent="⚙";categorySettings.title="Paramètres des champs de "+category.name;
    categorySettings.setAttribute("aria-label","Paramètres des champs de "+category.name);
    categorySettings.addEventListener("click",()=>openStockFieldSettings("category",category.id));
    categoryTools.appendChild(categorySettings);
    const addProduct = document.createElement("button");
    addProduct.type = "button";
    addProduct.className = "stock-category-add-button";
    addProduct.textContent = "+";
    addProduct.title = "Ajouter un produit dans " + category.name;
    addProduct.setAttribute("aria-label", "Ajouter un produit dans " + category.name);
    addProduct.addEventListener("click", () => openStockProductModal(category.id));
    categoryTools.appendChild(addProduct);
    const addMany = document.createElement("button");
    addMany.type = "button";
    addMany.className = "stock-category-bulk-button";
    addMany.textContent = "Ajouter une liste";
    addMany.title = "Ajouter plusieurs articles dans " + category.name;
    addMany.addEventListener("click", () => openBulkStockCategoryModal(category.id));
    categoryTools.appendChild(addMany);
    const addNested=document.createElement("button");addNested.type="button";addNested.className="stock-secondary-button stock-nested-add-child";addNested.textContent="+ Sous-catégorie";addNested.title="Créer un niveau sous "+category.name;addNested.addEventListener("click",()=>addNestedStockCategory(category.id));categoryTools.appendChild(addNested);
    const categoryExpanded=searchQuery||expandedStockCategoryIds.has(String(category.id));
    const collapseToggle=document.createElement("button");
    collapseToggle.type="button";
    collapseToggle.className="stock-category-collapse-toggle";
    collapseToggle.innerHTML='<svg class="stock-category-chevron" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M6.5 9.5 12 15l5.5-5.5"/></svg>';
    collapseToggle.classList.toggle("is-expanded",Boolean(categoryExpanded));
    collapseToggle.title=categoryExpanded?"Replier la sous-catégorie":"Déplier la sous-catégorie";
    collapseToggle.setAttribute("aria-label",collapseToggle.title);
    collapseToggle.setAttribute("aria-expanded",String(categoryExpanded));
    collapseToggle.addEventListener("click",()=>{
      if(expandedStockCategoryIds.has(String(category.id)))expandedStockCategoryIds.delete(String(category.id));
      else expandedStockCategoryIds.add(String(category.id));
      renderStock();
    });
    titleLine.appendChild(collapseToggle);
    if (searchQuery) {
      const area = stockAreasData.find(item => item.id === category.area);
      if(area){const areaLabel=document.createElement("small");areaLabel.className="stock-search-area-label";areaLabel.textContent=area.name+" · "+getStockCategoryPath(category).map(item=>item.name).join(" › ");categoryTools.appendChild(areaLabel);}
    }
    const allCategoryProducts = stockProductsData.filter(product => product.categoryId === category.id);
    const categoryMatches = searchQuery && normalizeStockSearch(category.name).includes(searchQuery);
    const products = allCategoryProducts.filter(product => !searchQuery || categoryMatches || normalizeStockSearch(product.name).includes(searchQuery));
    if (searchQuery && !products.length) return;
    visibleProductCount += products.length;
    const count=document.createElement("small");
    if(searchQuery)count.textContent=products.length+(products.length>1?" produits":" produit");
    else{const descendantIds=getStockCategoryDescendantIds(category.id);const totalProducts=stockProductsData.filter(product=>descendantIds.has(String(product.categoryId))).length;const nestedCount=Math.max(0,descendantIds.size-1);count.textContent=totalProducts+(totalProducts>1?" produits":" produit")+(nestedCount?" · "+nestedCount+" sous-catégorie(s)":"");}
    categoryTools.appendChild(count);
    titleGroup.appendChild(categoryTools);

    const actions = document.createElement("div");
    actions.className = "stock-category-actions";
    const catalogLabel=document.createElement("label");
    catalogLabel.className="stock-catalog-visibility";
    const catalogCheck=document.createElement("input");
    catalogCheck.type="checkbox";
    catalogCheck.checked=category.catalogVisible!==false;
    catalogCheck.setAttribute("aria-label","Afficher "+category.name+" dans le catalogue des tables");
    catalogCheck.addEventListener("change",()=>{category.catalogVisible=catalogCheck.checked;saveData();});
    catalogLabel.dataset.stockConfigField="catalogVisible";
    catalogLabel.append(catalogCheck,document.createTextNode("Afficher au catalogue"));
    actions.appendChild(catalogLabel);
    const vatLabel = document.createElement("label");
    vatLabel.className = "stock-vat-field";
    vatLabel.textContent = "TVA sous-catégorie";
    const vatSelect = document.createElement("select");
    vatSelect.className = "stock-vat-select";
    vatSelect.setAttribute("aria-label", "Taux de TVA de " + category.name);
    vatSelect.innerHTML = '<option value="">Hériter de la catégorie principale</option><option value="5.5">5,5 %</option><option value="10">10 %</option><option value="20">20 %</option>';
    vatSelect.value = category.vatRate == null ? "" : String(category.vatRate);
    vatSelect.addEventListener("change", () => updateStockVat("category", category.id, vatSelect.value));
    const effectiveVat = getStockVat(category);
    const vatHint = document.createElement("small");
    vatHint.className = "stock-vat-effective";
    vatHint.textContent = effectiveVat == null ? "TVA effective : non définie" : "TVA effective : " + String(effectiveVat).replace(".", ",") + " %";
    vatLabel.append(vatSelect, vatHint);
    actions.appendChild(vatLabel);
    const rename = document.createElement("button");
    rename.type = "button";
    rename.className = "stock-secondary-button";
    rename.textContent = "Renommer";
    rename.addEventListener("click", () => renameStockCategory(category.id));
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "danger-button stock-secondary-button";
    remove.textContent = "Supprimer";
    remove.addEventListener("click", () => deleteStockCategory(category.id));
    actions.append(rename, remove);
    heading.append(titleGroup, actions);
    card.appendChild(heading);
    const categoryContent=document.createElement("div");
    categoryContent.className="stock-category-content";
    categoryContent.hidden=!categoryExpanded;
    card.appendChild(categoryContent);

    const nestedChildren=searchQuery?[]:stockCategoriesData.filter(item=>String(item.parentCategoryId)===String(category.id));
    if(nestedChildren.length){const nestedWrap=document.createElement("div");nestedWrap.className="stock-nested-category-children stock-root-nested-children";nestedChildren.forEach(child=>nestedWrap.appendChild(renderNestedStockCategory(child)));categoryContent.appendChild(nestedWrap);}
    const categoryGroups = document.createElement("fieldset");
    categoryGroups.className = "stock-option-associations stock-category-option-associations";
    const categoryGroupsLegend = document.createElement("legend");
    categoryGroupsLegend.textContent = "Options pour toute la catégorie";
    categoryGroups.appendChild(categoryGroupsLegend);
    categoryGroups.dataset.stockConfigField="categoryOptionGroupIds";
    const categoryGroupsToggle = document.createElement("button");
    categoryGroupsToggle.type = "button";
    categoryGroupsToggle.className = "stock-category-options-toggle";
    categoryGroupsToggle.textContent = "+";
    categoryGroupsToggle.setAttribute("aria-expanded", "false");
    categoryGroupsToggle.setAttribute("aria-label", "Afficher les groupes d’options de cette catégorie");
    const categoryGroupsMenu = document.createElement("div");
    categoryGroupsMenu.className = "stock-category-options-menu";
    categoryGroupsMenu.hidden = true;
    categoryGroupsToggle.addEventListener("click", () => {
      categoryGroupsMenu.hidden = !categoryGroupsMenu.hidden;
      categoryGroupsToggle.textContent = categoryGroupsMenu.hidden ? "+" : "−";
      categoryGroupsToggle.setAttribute("aria-expanded", String(!categoryGroupsMenu.hidden));
    });
    const categoryAssignedGroups = Array.isArray(category.optionGroupIds) ? category.optionGroupIds : [];
    if (optionGroupsData.length) {
      optionGroupsData.forEach(group => {
        const label = document.createElement("label");
        label.className = "stock-option-association";
        const check = document.createElement("input");
        check.type = "checkbox";
        check.checked = categoryAssignedGroups.includes(group.id);
        check.addEventListener("change", () => {
          const ids = new Set(Array.isArray(category.optionGroupIds) ? category.optionGroupIds : []);
          if (check.checked) ids.add(group.id); else ids.delete(group.id);
          category.optionGroupIds = Array.from(ids);
          // Duplique l’association sur les produits pour garantir sa présence dans tous les formats de synchronisation Pad.
          stockProductsData.filter(product => product.categoryId === category.id).forEach(product => {
            product.categoryOptionGroupIds = [...category.optionGroupIds];
          });
          saveData();
        });
        const text = document.createElement("span");
        text.textContent = group.name + (group.required ? " · obligatoire" : " · facultatif");
        label.append(check, text);
        categoryGroupsMenu.appendChild(label);
      });
    } else {
      const hint = document.createElement("small");
      hint.textContent = "Crée d’abord un groupe dans « Options & suppléments ».";
      categoryGroupsMenu.appendChild(hint);
    }
    categoryGroups.append(categoryGroupsToggle, categoryGroupsMenu);
    categoryContent.appendChild(categoryGroups);

    if (!products.length) {
      const empty = document.createElement("p");
      empty.className = "stock-category-empty";
      empty.textContent = "Aucun produit dans cette catégorie.";
      categoryContent.appendChild(empty);
    } else {
      products.forEach(product => {
        categoryContent.appendChild(product.id === editingStockProductId
          ? renderStockProductEditor(product)
          : renderStockProductRow(product));
      });
    }
    container.appendChild(card);
    applyStockFieldVisibility(card,category);
  });
  if (searchQuery && !visibleProductCount) {
    const empty = document.createElement("div"); empty.className = "stock-empty-state";
    empty.textContent = "Aucun produit trouvé pour « " + searchInput.value.trim() + " » dans cet espace.";
    container.appendChild(empty);
  }
}


function renderOptionGroupsManager(){
  const host=el("optionGroupsManager");
  if(!host)return;
  host.innerHTML="";
  const heading=document.createElement("div");heading.className="stock-option-manager-heading";
  const title=document.createElement("h3");title.textContent="Options & suppléments";
  const intro=document.createElement("p");intro.textContent="Crée tes groupes d’options (sirops, sauces, cuisson…), puis retrouve-les dans le bouton « Groupes ».";
  heading.append(title,intro);host.appendChild(heading);

  const form=document.createElement("div");form.className="stock-option-group-create";
  const name=document.createElement("input");name.placeholder="Nom du groupe · ex. Sirops";
  const requiredLabel=document.createElement("label");const required=document.createElement("input");required.type="checkbox";required.checked=false;requiredLabel.append(required,document.createTextNode(" Choix obligatoire"));
  const min=document.createElement("input");min.type="number";min.min="0";min.max="20";min.value="0";min.setAttribute("aria-label","Nombre minimum de choix");
  const max=document.createElement("input");max.type="number";max.min="1";max.max="20";max.value="1";max.setAttribute("aria-label","Nombre maximum de choix");
  const displayLabel=document.createElement("label");displayLabel.className="stock-option-display-field";displayLabel.textContent="Affichage";
  const display=document.createElement("select");display.innerHTML='<option value="list">Classique</option><option value="grid">Boutons 2 × 2</option>';displayLabel.appendChild(display);
  const add=document.createElement("button");add.type="button";add.className="primary";add.textContent="+ Créer le groupe";
  add.addEventListener("click",()=>{
    const label=name.value.trim();const minValue=Number(min.value);const maxValue=Number(max.value);
    if(!label||!Number.isInteger(minValue)||!Number.isInteger(maxValue)||minValue<0||maxValue<1||minValue>maxValue){alert("Vérifie le nom et les limites de sélection du groupe.");return;}
    const group={id:makeId(),name:label,required:required.checked,min:required.checked?Math.max(1,minValue):minValue,max:maxValue,displayStyle:display.value,options:[]};
    optionGroupsData.push(group);expandedOptionGroupId=group.id;optionGroupsMenuOpen=true;saveData();renderStock();
  });
  const minWrap=document.createElement("label");minWrap.textContent="Minimum";minWrap.appendChild(min);
  const maxWrap=document.createElement("label");maxWrap.textContent="Maximum";maxWrap.appendChild(max);
  form.append(name,requiredLabel,minWrap,maxWrap,displayLabel,add);host.appendChild(form);

  const groupMenu=document.createElement("div");groupMenu.className="stock-groups-dropdown";
  const toggle=document.createElement("button");toggle.type="button";toggle.className="stock-groups-toggle";
  toggle.textContent="Groupes ("+optionGroupsData.length+") "+(optionGroupsMenuOpen?"⌃":"⌄");
  toggle.setAttribute("aria-expanded",String(optionGroupsMenuOpen));
  const menu=document.createElement("div");menu.className="stock-groups-menu";menu.hidden=!optionGroupsMenuOpen;
  toggle.addEventListener("click",()=>{optionGroupsMenuOpen=!optionGroupsMenuOpen;renderStock();});
  if(!optionGroupsData.length){const empty=document.createElement("p");empty.className="stock-option-empty";empty.textContent="Aucun groupe créé pour le moment.";menu.appendChild(empty);}
  optionGroupsData.forEach(group=>{
    const item=document.createElement("button");item.type="button";item.className="stock-groups-menu-item"+(expandedOptionGroupId===group.id?" selected":"");item.textContent=group.name;
    item.addEventListener("click",()=>{expandedOptionGroupId=expandedOptionGroupId===group.id?null:group.id;optionGroupsMenuOpen=true;renderStock();});
    menu.appendChild(item);
  });
  groupMenu.append(toggle,menu);host.appendChild(groupMenu);

  const group=optionGroupsData.find(item=>item.id===expandedOptionGroupId);
  if(!group)return;
  const card=document.createElement("article");card.className="stock-option-group-card stock-option-group-detail";
  const top=document.createElement("div");top.className="stock-option-group-top";
  const label=document.createElement("strong");label.textContent=group.name;
  const rule=document.createElement("small");rule.textContent=(group.required?"Obligatoire":"Facultatif")+" · "+(group.min||0)+" à "+(group.max===null?"plusieurs":group.max)+" choix";
  const remove=document.createElement("button");remove.type="button";remove.className="danger-button stock-secondary-button";remove.textContent="Supprimer le groupe";
  remove.addEventListener("click",()=>{if(!confirm("Supprimer le groupe « "+group.name+" » et ses options ?"))return;optionGroupsData=optionGroupsData.filter(item=>item.id!==group.id);stockProductsData.forEach(product=>{product.optionGroupIds=(product.optionGroupIds||[]).filter(id=>id!==group.id);product.categoryOptionGroupIds=(product.categoryOptionGroupIds||[]).filter(id=>id!==group.id);});expandedOptionGroupId=null;saveData();renderStock();});
  top.append(label,rule,remove);card.appendChild(top);
  const displaySettings=document.createElement("label");displaySettings.className="stock-option-display-field";displaySettings.textContent="Présentation sur le Pad";
  const displaySelect=document.createElement("select");displaySelect.innerHTML='<option value="list">Classique</option><option value="grid">Boutons 2 × 2</option>';displaySelect.value=group.displayStyle==="grid"?"grid":"list";
  displaySelect.addEventListener("change",()=>{group.displayStyle=displaySelect.value;saveData();renderStock();});
  displaySettings.appendChild(displaySelect);card.appendChild(displaySettings);
  const optionList=document.createElement("div");optionList.className="stock-option-list";
  (group.options||[]).forEach(option=>{
    const row=document.createElement("div");row.className="stock-option-row";
    const linked=stockProductsData.find(product=>product.id===option.stockProductId);
    const optionPrice=Number(option.price)||0;const info=document.createElement("span");info.textContent=option.name+(optionPrice>0?" · +"+formatStockNumber(optionPrice)+" €":"")+(linked?" · stock : "+linked.name:"");
    const edit=document.createElement("button");edit.type="button";edit.className="stock-secondary-button";edit.textContent="Modifier";
    edit.addEventListener("click",()=>{
      const nextName=prompt("Nom de l’option :",option.name);if(nextName===null)return;
      const cleanName=nextName.trim();if(!cleanName){alert("Le nom de l’option ne peut pas être vide.");return;}
      const nextPrice=prompt("Prix supplémentaire (€) :",String(option.price??0));if(nextPrice===null)return;
      const parsed=Number(nextPrice.replace(",","."));if(!Number.isFinite(parsed)||parsed<0){alert("Saisis un prix valide.");return;}
      option.name=cleanName;option.price=parsed;saveData();renderStock();
    });
    const order=document.createElement("span");order.className="stock-option-order";
    const up=document.createElement("button");up.type="button";up.className="stock-secondary-button";up.textContent="↑";up.title="Monter";up.disabled=group.options.indexOf(option)===0;
    up.addEventListener("click",()=>{const index=group.options.findIndex(item=>item.id===option.id);if(index>0){[group.options[index-1],group.options[index]]=[group.options[index],group.options[index-1]];saveData();renderStock();}});
    const down=document.createElement("button");down.type="button";down.className="stock-secondary-button";down.textContent="↓";down.title="Descendre";down.disabled=group.options.indexOf(option)===group.options.length-1;
    down.addEventListener("click",()=>{const index=group.options.findIndex(item=>item.id===option.id);if(index>=0&&index<group.options.length-1){[group.options[index+1],group.options[index]]=[group.options[index],group.options[index+1]];saveData();renderStock();}});
    order.append(up,down);
    const del=document.createElement("button");del.type="button";del.className="stock-secondary-button";del.textContent="Retirer";del.addEventListener("click",()=>{group.options=group.options.filter(item=>item.id!==option.id);saveData();renderStock();});
    row.append(info,edit,order,del);optionList.appendChild(row);
  });
  card.appendChild(optionList);
  const optionForm=document.createElement("div");optionForm.className="stock-option-add-form";
  const stock=document.createElement("select");stock.className="stock-option-stock-product";
  stock.innerHTML='<option value="">Option libre · sans article de stock</option>';
  stockProductsData.forEach(product=>{const category=stockCategoriesData.find(entry=>String(entry.id)===String(product.categoryId));const area=stockAreasData.find(entry=>String(entry.id)===String(category?.area));const opt=document.createElement("option");opt.value=product.id;opt.textContent=(area?.name?area.name+" · ":"")+(category?.name?category.name+" · ":"")+product.name+" ("+(product.unit||"unité")+")";stock.appendChild(opt);});
  const optionName=document.createElement("input");optionName.placeholder="Nom de l’option · ex. Sirop grenadine";
  const price=document.createElement("input");price.type="number";price.min="0";price.step="0.01";price.value="0";price.placeholder="Supplément facturé (€) · facultatif";price.title="Prix indépendant du prix de l’article de stock. 0 € par défaut.";
  const consumption=document.createElement("input");consumption.type="number";consumption.min="0.001";consumption.step="0.001";consumption.value="1";consumption.title="Quantité de l’article de stock à déduire à chaque choix";
  const quantityLabel=document.createElement("label");quantityLabel.className="stock-option-form-label";const quantityCaption=document.createElement("span");quantityCaption.textContent="Quantité à déduire à chaque choix";quantityLabel.append(quantityCaption,consumption);
  stock.addEventListener("change",()=>{const selected=stockProductsData.find(product=>String(product.id)===String(stock.value));if(selected){optionName.value=selected.name;optionName.dataset.fromStock="true";if(!price.dataset.touched)price.value="0";const hasBottleVolume=Number(selected.bottleVolumeCl)>0;const isBottleUnit=/bouteille|bottle/i.test(String(selected.unit||""));const usesCl=hasBottleVolume||isBottleUnit;consumption.value=usesCl?"2":"1";consumption.step=usesCl?"0.1":"0.001";consumption.min=usesCl?"0.1":"0.001";quantityCaption.textContent=usesCl?"Volume consommé par choix (cl)"+(!hasBottleVolume?" · contenance à renseigner":""):"Quantité de stock consommée par choix ("+(selected.unit||"unité")+")";consumption.title=quantityCaption.textContent;}else{delete optionName.dataset.fromStock;optionName.value="";consumption.value="1";consumption.step="0.001";consumption.min="0.001";quantityCaption.textContent="Quantité à déduire à chaque choix";}});
  optionName.addEventListener("input",()=>{delete optionName.dataset.fromStock;});
  price.addEventListener("input",()=>{price.dataset.touched="true";});
  const save=document.createElement("button");save.type="button";save.className="primary";save.textContent="Ajouter l’option";
  save.addEventListener("click",()=>{const n=optionName.value.trim();const p=price.value.trim()===""?0:Number(price.value);const enteredQuantity=Number(consumption.value);if(!n||!Number.isFinite(p)||p<0||!Number.isFinite(enteredQuantity)||enteredQuantity<=0){alert("Renseigne un nom, un supplément valide et une quantité à déduire supérieure à zéro.");return;}const linkedProduct=stockProductsData.find(product=>String(product.id)===String(stock.value));if(stock.value&&!linkedProduct){alert("L’article de stock sélectionné n’existe plus.");return;}const bottleVolume=Number(linkedProduct?.bottleVolumeCl)||0;const isBottleUnit=/bouteille|bottle/i.test(String(linkedProduct?.unit||""));if(isBottleUnit&&bottleVolume<=0){alert("Renseigne d’abord la contenance de cette bouteille dans sa fiche de stock (en cl).");return;}const stockQuantity=bottleVolume>0?enteredQuantity/bottleVolume:enteredQuantity;group.options=Array.isArray(group.options)?group.options:[];group.options.push({id:makeId(),name:n,price:p,stockProductId:linkedProduct?String(linkedProduct.id):null,stockQuantity,stockConsumptionAmount:enteredQuantity,stockConsumptionUnit:bottleVolume>0?"cl":(linkedProduct?.unit||"unité")});saveData();renderStock();});
  const nameLabel=document.createElement("label");nameLabel.className="stock-option-form-label";nameLabel.textContent="Article proposé";nameLabel.append(stock);
  const priceLabel=document.createElement("label");priceLabel.className="stock-option-form-label";priceLabel.textContent="Supplément éventuel (indépendant du prix stock)";priceLabel.append(price);
  quantityLabel.className="stock-option-form-label";
  const itemNameLabel=document.createElement("label");itemNameLabel.className="stock-option-form-label";itemNameLabel.textContent="Nom affiché sur le Pad";itemNameLabel.append(optionName);
  optionForm.append(nameLabel,itemNameLabel,priceLabel,quantityLabel,save);card.appendChild(optionForm);host.appendChild(card);
}
function renderStockProductRow(product) {
  const row = document.createElement("div");
  row.className = "stock-product-row";
  const info = document.createElement("div");
  info.className = "stock-product-info";
  const name = document.createElement("strong");
  name.textContent = product.name;
  const quantity = document.createElement("span");
  quantity.className = "stock-product-quantity";
  const productCategory=stockCategoriesData.find(category=>String(category.id)===String(product.categoryId));
  const productArea=stockAreasData.find(area=>String(area.id)===String(productCategory?.area));
  const fieldVisibility=getStockFieldVisibility(product,{stockFieldVisibility:getStockFieldVisibility(productCategory,getStockCategoryParent(productCategory))});
  if(isWineGlassCategory(productCategory)){
    const bottle=getWinePairingSource(product),bottleVolume=Number(bottle?.bottleVolumeCl)||0,serving=Number(product.servingVolumeCl)||0;
    const available=bottle&&bottleVolume>0&&serving>0?Math.floor(((Number(bottle.quantity)||0)*bottleVolume+1e-9)/serving):0;
    quantity.textContent=fieldVisibility.quantity===false?"":"Disponible : "+available+(isAlcoholDoseCategory(productCategory)?" doses":" verres")+(fieldVisibility.servingVolumeCl===false?"":" · "+formatStockNumber(serving)+(isAlcoholDoseCategory(productCategory)?" cl/dose":" cl/verre"));
  }else if(isKegCategory(productCategory)){
    const remainingL=(Number(product.quantity)||0)*(Number(product.kegVolumeL)||0),count=Math.ceil(Math.max(0,Number(product.quantity)||0)-1e-9);
    const details=[];
    if(fieldVisibility.quantity!==false)details.push("Disponible : "+count+" fût(s)");
    if(fieldVisibility.kegVolumeL!==false)details.push(formatStockNumber(remainingL)+" L restants ("+formatStockNumber(product.kegVolumeL)+" L/fût)");
    quantity.textContent=details.join(" · ");
  }else quantity.textContent = fieldVisibility.quantity===false?"":"Quantité : " + formatStockNumber(product.quantity) + " " + (product.unit || "unité");
  info.append(name);
  if(quantity.textContent)info.append(quantity);

  const price = document.createElement("div");
  price.className = "stock-product-price";
  const unitPrice = document.createElement("strong");
  const priceParts = [];
  if (fieldVisibility.purchasePriceHT!==false && product.purchasePriceHT !== null && product.purchasePriceHT !== undefined && product.purchasePriceHT !== "") {
    const purchase = document.createElement("small");
    purchase.textContent = "Achat HT : " + formatStockNumber(product.purchasePriceHT) + " €";
    priceParts.push(purchase);
  }
  if (fieldVisibility.price!==false && product.price !== null && product.price !== undefined && product.price !== "") {
    unitPrice.textContent = "Vente : " + formatStockNumber(product.price) + " € / " + (product.unit || "unité");
    priceParts.unshift(unitPrice);
  }
  if (priceParts.length) price.append(...priceParts);
  else if(fieldVisibility.price!==false||fieldVisibility.purchasePriceHT!==false){ const unset=document.createElement("small"); unset.textContent="Prix non renseignés"; price.append(unset); }

  const actions = document.createElement("div");
  actions.className = "stock-product-actions";
  const edit = document.createElement("button");
  edit.type = "button";
  edit.className = "stock-secondary-button";
  edit.textContent = "Modifier";
  edit.addEventListener("click", () => {
    const productCategory = stockCategoriesData.find(category => category.id === product.categoryId);
    if (productCategory) stockActiveArea = productCategory.area;
    editingStockProductId = product.id;
    renderStock();
  });
  if(isWineStockProduct(product)){
    const pair = document.createElement("button");
    pair.type = "button";
    pair.className = "stock-secondary-button";
    pair.textContent = Array.isArray(product.winePairings) ? "Actualiser accords Alia" : "Accords mets-vins Alia";
    pair.title = "Demander à Alia de proposer les pictogrammes adaptés à ce vin";
    pair.addEventListener("click", async () => {
      pair.disabled = true;
      pair.textContent = "Analyse en cours…";
      try {
        await analyzeStockWine(product);
      } catch(error) {
        alert(error.message || "Alia n’a pas pu analyser ce vin. Réessayez.");
        pair.disabled = false;
        pair.textContent = Array.isArray(product.winePairings) ? "Actualiser accords Alia" : "Accords mets-vins Alia";
      }
    });
    actions.appendChild(pair);
  }
  const loss=document.createElement("button");loss.type="button";loss.className="stock-secondary-button";loss.textContent="Perte";loss.title="Déclarer une perte ou une casse pour "+product.name;loss.addEventListener("click",()=>openStockLossModal(product.id));
  const settings = document.createElement("button");
  settings.type = "button";
  settings.className = "stock-field-settings-button";
  settings.textContent = "⚙";
  settings.title = "Paramètres d’affichage de "+product.name;
  settings.setAttribute("aria-label","Paramètres d’affichage de "+product.name);
  settings.addEventListener("click",()=>openStockFieldSettings("product",product.id));
  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "danger-button stock-secondary-button";
  remove.textContent = "Supprimer";
  remove.addEventListener("click", () => deleteStockProduct(product.id));
  actions.append(edit, loss, settings, remove);
  row.append(info, price, actions);
  return row;
}

function renderStockProductEditor(product) {
  const editor = document.createElement("div");
  editor.className = "stock-product-editor";
  const title = document.createElement("strong");
  title.className = "stock-editor-title";
  title.textContent = "Modifier le produit";
  editor.appendChild(title);
  const editingKegCategory=isKegCategory(stockCategoriesData.find(item=>item.id===product.categoryId));
  editor.appendChild(stockField("Nom du produit", "name", product.name));
  editor.appendChild(stockField("Prix d’achat HT (€) · facultatif", "purchasePriceHT", product.purchasePriceHT ?? "", "number", "0.01"));
  editor.appendChild(stockField("Prix de vente (€) · facultatif", "price", product.price ?? "", "number", "0.01"));
  editor.appendChild(stockField(editingKegCategory?"Nombre de fûts en stock":"Quantité en stock", "quantity", editingKegCategory?Math.ceil(Math.max(0,Number(product.quantity)||0)-1e-9):product.quantity, "number", editingKegCategory?"1":"0.01"));
  editor.appendChild(stockField("Unité (kg, L, bouteille, carton…)", "unit", editingKegCategory?"fût":product.unit || "unité"));
  if(editingKegCategory)editor.appendChild(stockField("Quantité en L/fût","kegVolumeL",product.kegVolumeL??"","number","0.1"));
  const productCategoryForWine=stockCategoriesData.find(item=>item.id===product.categoryId);
  if(isCocktailCategory(productCategoryForWine))editor.querySelector('[data-stock-field="quantity"]').closest("label").hidden=true;
  const cocktailRecipeEditor=isCocktailCategory(productCategoryForWine)?renderCocktailRecipeEditor(editor,product.recipeIngredients||[]):null;
  if(cocktailRecipeEditor)cocktailRecipeEditor.dataset.stockConfigField="recipeIngredients";
  if(isWineBottleCategory(productCategoryForWine)||/bouteille/i.test(String(product.unit||""))){editor.appendChild(stockField("Contenance d’une bouteille (cl)","bottleVolumeCl",product.bottleVolumeCl??"", "number","0.1"));}
  if(isWineGlassCategory(productCategoryForWine)){editor.appendChild(stockField("Contenance d’un verre (cl)","servingVolumeCl",product.servingVolumeCl??"", "number","0.1"));appendWineSourceSelector(editor,product.wineSourceProductId||"");editor.querySelector('[data-stock-field="quantity"]').closest("label").hidden=true;}else{const servingField=stockField("Contenance consommée par dose (cl)","servingVolumeCl",product.servingVolumeCl??"", "number","0.1");editor.appendChild(servingField);const bottleSelect=appendDoseBottleSelector(editor,product.stockSourceBottleProductId||"");const refreshBottleFields=()=>{const linked=Boolean(bottleSelect.value);servingField.hidden=!linked;editor.querySelector('[data-stock-field="quantity"]').closest("label").hidden=linked||isCocktailCategory(productCategoryForWine);};bottleSelect.addEventListener("change",refreshBottleFields);refreshBottleFields();}
  if(!isKegCategory(productCategoryForWine)&&isBarStockCategory(productCategoryForWine))appendKegSourceSelector(editor,product.stockSourceKegProductId||"",product.stockSourceKegProductId?product.servingVolumeCl:"");
  if(isWineStockProduct(product)){
    editor.appendChild(stockField("Appellation (facultatif)","appellation",product.appellation||""));
    editor.appendChild(stockField("Cépage (facultatif)","grapeVariety",product.grapeVariety||""));
    editor.appendChild(stockField("Millésime (facultatif)","vintage",product.vintage||""));
    const pairingOptions=[
      ["aperitif","🥂 Apéritif"],["seafood","🦪 Fruits de mer"],["fish","🐟 Poissons"],
      ["white_meat","🍗 Viandes blanches"],["red_meat","🥩 Viandes rouges"],
      ["charcuterie","🥓 Charcuterie"],["cheese","🧀 Fromages"],["vegetables","🥗 Légumes"],
      ["dessert","🍰 Desserts"],["spicy","🌶️ Plats épicés"]
    ];
    const pairingBox=document.createElement("fieldset");
    pairingBox.dataset.stockConfigField="winePairings";
    pairingBox.className="stock-option-associations";
    const pairingLegend=document.createElement("legend");
    pairingLegend.textContent="Accords mets-vins · choix manuel";
    pairingBox.appendChild(pairingLegend);
    const selectedPairings=new Set(Array.isArray(product.winePairings)?product.winePairings:[]);
    pairingOptions.forEach(([id,label])=>{
      const choice=document.createElement("label");
      choice.className="stock-option-association";
      const check=document.createElement("input");
      check.type="checkbox";check.value=id;check.checked=selectedPairings.has(id);check.dataset.winePairing=id;
      check.addEventListener("change",()=>{product.winePairings=Array.from(pairingBox.querySelectorAll("[data-wine-pairing]:checked")).map(input=>input.value);product.winePairingsSource="manual";product.winePairingsAnalyzedAt=new Date().toISOString();saveData();});
      const text=document.createElement("span");text.textContent=label;
      choice.append(check,text);pairingBox.appendChild(choice);
    });
    const hint=document.createElement("small");
    hint.textContent="Coche les pictogrammes toi-même, ou utilise le bouton Alia dans la liste des vins. Tes choix manuels remplacent les accords précédents.";
    pairingBox.appendChild(hint);
    editor.appendChild(pairingBox);
  }

  const categoryLabel = document.createElement("label");
  categoryLabel.className = "stock-edit-field";
  categoryLabel.textContent = "Catégorie";
  const categorySelect = document.createElement("select");
  categorySelect.dataset.stockField = "categoryId";
  stockCategoriesData.filter(category => category.area === stockActiveArea).forEach(category => {
    const option = document.createElement("option");
    option.value = category.id;
    option.textContent = category.name;
    categorySelect.appendChild(option);
  });
  const productCategory = stockCategoriesData.find(category => category.id === product.categoryId);
  const productAreaId = productCategory?.area || stockActiveArea;
  categorySelect.innerHTML = "";
  stockCategoriesData.filter(category=>String(category.area)===String(productAreaId)).forEach(category=>{
    const option=document.createElement("option");option.value=category.id;
    option.textContent=getStockCategoryPath(category).map((item,index)=>index?"  › "+item.name:item.name).join("");
    categorySelect.appendChild(option);
  });
  categorySelect.value = product.categoryId;
  categoryLabel.appendChild(categorySelect);
  editor.appendChild(categoryLabel);

  const groupsWrap = document.createElement("fieldset");
  groupsWrap.dataset.stockConfigField="optionGroupIds";
  groupsWrap.className = "stock-option-associations";
  const groupsLegend = document.createElement("legend");
  groupsLegend.textContent = "Options disponibles sur le Pad";
  groupsWrap.appendChild(groupsLegend);
  const assignedGroups = Array.isArray(product.optionGroupIds) ? product.optionGroupIds : [];
  if (!optionGroupsData.length) {
    const hint = document.createElement("small"); hint.textContent = "Crée d’abord des groupes dans « Options & suppléments » ci-dessous.";
    groupsWrap.appendChild(hint);
  } else {
    optionGroupsData.forEach(group => {
      const label = document.createElement("label"); label.className = "stock-option-association";
      const check = document.createElement("input"); check.type = "checkbox"; check.value = group.id; check.dataset.optionGroupId = group.id; check.checked = assignedGroups.includes(group.id);
      const text = document.createElement("span"); text.textContent = group.name + (group.required ? " · obligatoire" : " · facultatif");
      label.append(check,text); groupsWrap.appendChild(label);
    });
  }
  editor.appendChild(groupsWrap);

  applyStockFieldVisibility(editor,product);if(!isWineGlassCategory(productCategoryForWine)){const bottleSelect=editor.querySelector('[data-stock-field="stockSourceBottleProductId"]');if(!bottleSelect?.value){const serving=editor.querySelector('[data-stock-field="servingVolumeCl"]')?.closest("label");if(serving)serving.hidden=true;}else editor.querySelector('[data-stock-field="quantity"]').closest("label").hidden=true;}
  const actions = document.createElement("div");
  actions.className = "stock-editor-actions";
  const save = document.createElement("button");
  save.type = "button";
  save.className = "primary";
  save.textContent = "Enregistrer";
  save.addEventListener("click", () => {
    const name = editor.querySelector('[data-stock-field="name"]').value.trim();
    const priceRaw = editor.querySelector('[data-stock-field="price"]').value.trim();
    const purchasePriceRaw = editor.querySelector('[data-stock-field="purchasePriceHT"]').value.trim();
    const price = priceRaw === "" ? null : Number(priceRaw);
    const purchasePriceHT = purchasePriceRaw === "" ? null : Number(purchasePriceRaw);
    const quantityRaw = editor.querySelector('[data-stock-field="quantity"]').value.trim();
    const quantity = Number(quantityRaw);
    const editingKegCategory=isKegCategory(stockCategoriesData.find(item=>item.id===product.categoryId));
    const unit = editingKegCategory?"fût":editor.querySelector('[data-stock-field="unit"]').value.trim() || "unité";
    const kegVolumeRaw=editor.querySelector('[data-stock-field="kegVolumeL"]')?.value.trim()||"";const kegVolumeL=kegVolumeRaw===""?null:Number(kegVolumeRaw);
    const categoryId = editor.querySelector('[data-stock-field="categoryId"]').value;
    const originalCategoryForValidation=stockCategoriesData.find(item=>item.id===product.categoryId);
    const isLinkedDose=isLinkedDoseCategory(originalCategoryForValidation),isCocktailProduct=isCocktailCategory(originalCategoryForValidation);
    if (!name ||
        (editingKegCategory&&(!Number.isFinite(kegVolumeL)||kegVolumeL<=0||!Number.isInteger(quantity))) ||
        (priceRaw !== "" && (!Number.isFinite(price) || price < 0)) ||
        (purchasePriceRaw !== "" && (!Number.isFinite(purchasePriceHT) || purchasePriceHT < 0)) ||
        (!(isLinkedDose||isCocktailProduct||Boolean(editor.querySelector('[data-stock-field="stockSourceBottleProductId"]')?.value)) && (quantityRaw === "" || !Number.isFinite(quantity) || quantity < 0))) {
      alert("Vérifiez le nom et la quantité. Les prix sont facultatifs, mais doivent être positifs lorsqu’ils sont renseignés.");
      return;
    }
    const originalCategory = stockCategoriesData.find(item => item.id === product.categoryId);
    const category = stockCategoriesData.find(item =>
      item.id === categoryId && item.area === (originalCategory?.area || stockActiveArea)
    );
    if (!category) {
      alert("Choisissez une catégorie valide.");
      return;
    }
    const optionGroupIds = Array.from(editor.querySelectorAll("[data-option-group-id]:checked")).map(input => input.value);
    const manualWinePairings=Array.from(editor.querySelectorAll("[data-wine-pairing]:checked")).map(input=>input.value);
    const wineSourceProductId=editor.querySelector('[data-stock-field="wineSourceProductId"]')?.value||"";
    const stockSourceBottleProductId=editor.querySelector('[data-stock-field="stockSourceBottleProductId"]')?.value||"";
    const stockSourceKegProductId=editor.querySelector('[data-stock-field="stockSourceKegProductId"]')?.value||"";
    const bottleVolumeRaw=editor.querySelector('[data-stock-field="bottleVolumeCl"]')?.value.trim()||"";const bottleVolumeCl=bottleVolumeRaw===""?null:Number(bottleVolumeRaw);
    const servingVolumeRaw=editor.querySelector('[data-stock-field="servingVolumeCl"]')?.value.trim()||"";const servingVolumeCl=servingVolumeRaw===""?null:Number(servingVolumeRaw);
    if(bottleVolumeRaw!==""&&(!Number.isFinite(bottleVolumeCl)||bottleVolumeCl<=0)){alert("La contenance de la bouteille doit être supérieure à zéro.");return;}
    if(isLinkedDoseCategory(category)&&(!Number.isFinite(servingVolumeCl)||servingVolumeCl<=0)){alert(isAlcoholDoseCategory(category)?"Indiquez la contenance d’une dose en cl.":"Indiquez la contenance d’un verre en cl.");return;}
    const linkedKeg=stockSourceKegProductId?stockProductsData.find(item=>String(item.id)===String(stockSourceKegProductId)&&isKegProduct(item)):null;
    if(stockSourceKegProductId&&(!linkedKeg||!isBarStockCategory(category)||isKegCategory(category))){alert("Sélectionnez un fût valide dans la catégorie Fût.");return;}
    if(stockSourceKegProductId&&(!Number.isFinite(servingVolumeCl)||servingVolumeCl<=0)){alert("Indiquez le volume de bière servi en cl.");return;}
    const sourceBottle=stockProductsData.find(item=>String(item.id)===String(wineSourceProductId)&&isWineBottleProduct(item));
    if(isWineGlassCategory(category)&&!sourceBottle){alert("Sélectionnez la bouteille d’origine pour associer ses accords mets-vins.");return;}
    const linkedDoseBottle=stockSourceBottleProductId?stockProductsData.find(item=>String(item.id)===String(stockSourceBottleProductId)&&isStockBottleProduct(item)):sourceBottle;
    if(stockSourceBottleProductId&&!linkedDoseBottle){alert("Sélectionnez une bouteille valide dans le stock.");return;}
    if(stockSourceBottleProductId&&(!Number.isFinite(servingVolumeCl)||servingVolumeCl<=0)){alert("Indiquez le volume consommé par dose en cl.");return;}if(stockSourceBottleProductId&&(!Number.isFinite(Number(linkedDoseBottle?.bottleVolumeCl))||Number(linkedDoseBottle.bottleVolumeCl)<=0)){alert("Renseignez d’abord la contenance en cl de la bouteille sélectionnée.");return;}
    const recipeIngredients=isCocktailCategory(category)?readCocktailRecipe(cocktailRecipeEditor||editor):[];
    if(isCocktailCategory(category)&&(!recipeIngredients.length||recipeIngredients.some(x=>!stockProductsData.some(p=>String(p.id)===String(x.productId))||!Number.isFinite(x.quantity)||x.quantity<=0))){alert("Ajoutez au moins un ingrédient avec une quantité valide à la recette du cocktail.");return;}
    const quantityToSave=isKegCategory(category)&&Math.ceil(Math.max(0,Number(product.quantity)||0)-1e-9)===quantity?Number(product.quantity)||0:quantity;
    Object.assign(product,{name,price,purchasePriceHT,quantity:(isLinkedDoseCategory(category)||isCocktailCategory(category)||Boolean(stockSourceBottleProductId))?0:quantityToSave,unit:isKegCategory(category)?"fût":unit,kegVolumeL:isKegCategory(category)?kegVolumeL:null,recipeIngredients:isCocktailCategory(category)?recipeIngredients:[],unit,categoryId,optionGroupIds,bottleVolumeCl:(isWineBottleCategory(category)||isAlcoholBottleCategory(category)||/bouteille/i.test(unit))?bottleVolumeCl:null,servingVolumeCl:(isLinkedDoseCategory(category)||stockSourceBottleProductId)?servingVolumeCl:null,wineSourceProductId:isWineGlassCategory(category)?wineSourceProductId:null,stockSourceBottleProductId:stockSourceBottleProductId||null,stockSourceKegProductId:stockSourceKegProductId||null,appellation:editor.querySelector('[data-stock-field="appellation"]')?.value.trim()||"",grapeVariety:editor.querySelector('[data-stock-field="grapeVariety"]')?.value.trim()||"",vintage:editor.querySelector('[data-stock-field="vintage"]')?.value.trim()||"",categoryOptionGroupIds:[...(category.optionGroupIds||[])],updatedAt:new Date().toISOString()});
    if(isWineStockProduct(product)){product.winePairings=manualWinePairings;product.winePairingsSource="manual";product.winePairingsAnalyzedAt=new Date().toISOString();}
    editingStockProductId=null;saveData();renderStock();
  });
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.textContent = "Annuler";
  cancel.addEventListener("click", () => {
    editingStockProductId = null;
    renderStock();
  });
  actions.append(save, cancel);
  editor.appendChild(actions);
  return editor;
}

function addStockCategory() {
  const input = el("newStockCategory");
  const name = input?.value.trim();
  if (!name) { alert("Saisissez le nom de la sous-catégorie."); return; }
  const duplicate = stockCategoriesData.some(category =>
    category.area === stockActiveArea &&
    category.name.toLocaleLowerCase("fr-FR") === name.toLocaleLowerCase("fr-FR")
  );
  if (duplicate) { alert("Cette sous-catégorie existe déjà dans cet espace."); return; }
  stockCategoriesData.push({ id: makeId(), area: stockActiveArea, name, catalogVisible: true });
  input.value = "";
  saveData();
  renderStock();
}
function renameStockCategory(categoryId) {
  const category = stockCategoriesData.find(item => item.id === categoryId);
  if (!category) return;
  const answer = prompt("Nouveau nom de la catégorie :", category.name);
  if (answer === null) return;
  const name = answer.trim();
  if (!name) {
    alert("Le nom de la catégorie ne peut pas être vide.");
    return;
  }
  const duplicate=stockCategoriesData.some(item=>String(item.id)!==String(categoryId)&&String(item.area)===String(category.area)&&String(item.parentCategoryId||"")===String(category.parentCategoryId||"")&&item.name.toLocaleLowerCase("fr-FR")===name.toLocaleLowerCase("fr-FR"));
  if (duplicate) {
    alert("Une catégorie porte déjà ce nom.");
    return;
  }
  category.name = name;
  saveData();
  renderStock();
}

function deleteStockCategory(categoryId) {
  const category = stockCategoriesData.find(item => item.id === categoryId);
  if (!category) return;
  const ids=getStockCategoryDescendantIds(categoryId);
  const count=stockProductsData.filter(product=>ids.has(String(product.categoryId))).length;
  const nested=Math.max(0,ids.size-1);
  const warning=(nested?" "+nested+" sous-catégorie(s) imbriquée(s) et ":" ")+count+" produit(s) seront également supprimés.";
  if(!confirm("Supprimer la catégorie « "+category.name+" » ?"+warning))return;
  stockCategoriesData=stockCategoriesData.filter(item=>!ids.has(String(item.id)));
  stockProductsData=stockProductsData.filter(product=>!ids.has(String(product.categoryId)));
  editingStockProductId = null;
  saveData();
  renderStock();
}

function openStockProductModal(categoryId) {
  const category = stockCategoriesData.find(item => item.id === categoryId);
  if (!category) return;
  document.querySelector(".stock-product-modal-overlay")?.remove();

  const overlay = document.createElement("div");
  overlay.className = "edit-overlay stock-product-modal-overlay";
  overlay.setAttribute("role", "presentation");
  const modal = document.createElement("section");
  modal.className = "stock-product-modal";
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  modal.setAttribute("aria-labelledby", "stockProductModalTitle");

  const header = document.createElement("div");
  header.className = "stock-product-modal-header";
  const heading = document.createElement("div");
  const title = document.createElement("h2");
  title.id = "stockProductModalTitle";
  title.textContent = "Ajouter un produit";
  const subtitle = document.createElement("p");
  subtitle.textContent = "Catégorie : " + category.name;
  heading.append(title, subtitle);
  const close = document.createElement("button");
  close.type = "button";
  close.className = "stock-product-modal-close";
  close.textContent = "×";
  close.setAttribute("aria-label", "Fermer");
  header.append(heading, close);

  const form = document.createElement("div");
  form.className = "stock-product-modal-form";
  const makeField = (labelText, type, placeholder, value = "") => {
    const label = document.createElement("label");
    label.className = "stock-edit-field";
    label.textContent = labelText;
    const input = document.createElement("input");
    input.type = type;
    input.placeholder = placeholder;
    input.value = value;
    if (type === "number") { input.min = "0"; input.step = "0.01"; }
    label.appendChild(input);
    form.appendChild(label);
    return input;
  };
  const nameInput = makeField("Nom du produit", "text", "Ex. Coca-Cola, tomates, farine…");
  nameInput.parentElement.dataset.stockConfigField="name";
  const purchasePriceInput = makeField("Prix d’achat HT (€) · facultatif", "number", "Ex. 0,85");
  purchasePriceInput.parentElement.dataset.stockConfigField="purchasePriceHT";
  const priceInput = makeField("Prix de vente (€) · facultatif", "number", "Ex. 2,50");
  priceInput.parentElement.dataset.stockConfigField="price";
  const isKegStockProduct=isKegCategory(category);
  const quantityInput = makeField(isKegStockProduct?"Nombre de fûts en stock":"Quantité en stock", "number", isKegStockProduct?"Ex. 2":"Ex. 24");
  quantityInput.parentElement.dataset.stockConfigField="quantity";
  if(isKegStockProduct)quantityInput.step="1";
  const linkedGlass=isLinkedDoseCategory(category),cocktailProduct=isCocktailCategory(category);
  if(linkedGlass||cocktailProduct){quantityInput.parentElement.hidden=true;quantityInput.value="0";}
  const unitInput = makeField("Unité", "text", "Ex. bouteille, kg, L, carton…", isKegStockProduct?"fût":isAlcoholDoseCategory(category)?"dose":linkedGlass?"verre":"unité");
  unitInput.parentElement.dataset.stockConfigField="unit";
  if(isKegStockProduct){unitInput.value="fût";unitInput.disabled=true;}
  const kegVolumeLabel=document.createElement("label");kegVolumeLabel.className="stock-edit-field";kegVolumeLabel.dataset.stockConfigField="kegVolumeL";kegVolumeLabel.textContent="Quantité en L/fût";
  const kegVolumeInput=document.createElement("input");kegVolumeInput.type="number";kegVolumeInput.min="0.1";kegVolumeInput.step="0.1";kegVolumeInput.placeholder="Ex. 20";kegVolumeInput.dataset.stockField="kegVolumeL";kegVolumeLabel.appendChild(kegVolumeInput);kegVolumeLabel.hidden=!isKegStockProduct;form.appendChild(kegVolumeLabel);
  const servingVolumeLabel=document.createElement("label");servingVolumeLabel.className="stock-edit-field";servingVolumeLabel.dataset.stockConfigField="servingVolumeCl";servingVolumeLabel.textContent=isAlcoholDoseCategory(category)?"Contenance d’une dose (cl)":"Contenance d’un verre (cl)";
  const servingVolumeInput=document.createElement("input");servingVolumeInput.type="number";servingVolumeInput.min="0.1";servingVolumeInput.step="0.1";servingVolumeInput.placeholder="Ex. 12,5";servingVolumeInput.dataset.stockField="servingVolumeCl";servingVolumeLabel.appendChild(servingVolumeInput);servingVolumeLabel.hidden=!linkedGlass;form.appendChild(servingVolumeLabel);
  const bottleVolumeLabel=document.createElement("label");bottleVolumeLabel.className="stock-edit-field";bottleVolumeLabel.dataset.stockConfigField="bottleVolumeCl";bottleVolumeLabel.textContent="Contenance d’une bouteille (cl)";const bottleVolumeInput=document.createElement("input");bottleVolumeInput.type="number";bottleVolumeInput.min="0";bottleVolumeInput.step="0.1";bottleVolumeInput.placeholder="Ex. 75 pour 75 cl";bottleVolumeInput.dataset.stockField="bottleVolumeCl";bottleVolumeLabel.appendChild(bottleVolumeInput);bottleVolumeLabel.hidden=!(isWineBottleCategory(category)||isAlcoholBottleCategory(category)||/bouteille/i.test(unitInput.value));form.insertBefore(bottleVolumeLabel,unitInput.parentElement.nextSibling);unitInput.addEventListener("input",()=>{bottleVolumeLabel.hidden=!(isWineBottleCategory(category)||isAlcoholBottleCategory(category)||/bouteille/i.test(unitInput.value));});
  const wineFields = isWineBottleCategory(category) ? [makeField("Appellation (facultatif)", "text", "Ex. Chablis Premier Cru"),makeField("Cépage (facultatif)", "text", "Ex. Chardonnay"),makeField("Millésime (facultatif)", "text", "Ex. 2023")] : [];
  ["appellation","grapeVariety","vintage"].forEach((key,index)=>{if(wineFields[index])wineFields[index].parentElement.dataset.stockConfigField=key;});
  if(isWineGlassCategory(category))appendWineSourceSelector(form);else {const bottleSelect=appendDoseBottleSelector(form);const refreshBottleFields=()=>{const linked=Boolean(bottleSelect.value);quantityInput.parentElement.hidden=linked||cocktailProduct;servingVolumeLabel.hidden=!linked;};bottleSelect.addEventListener("change",refreshBottleFields);refreshBottleFields();}
  if(!isKegCategory(category)&&isBarStockCategory(category))appendKegSourceSelector(form);
  const recipeEditor=isCocktailCategory(category)?renderCocktailRecipeEditor(form,[]):null;
  if(recipeEditor)recipeEditor.dataset.stockConfigField="recipeIngredients";
  applyStockFieldVisibility(form,category);if(!isWineGlassCategory(category)){const bottleSelect=form.querySelector('[data-stock-field="stockSourceBottleProductId"]');if(!bottleSelect?.value)servingVolumeLabel.hidden=true;else quantityInput.parentElement.hidden=true;}

  const actions = document.createElement("div");
  actions.className = "stock-product-modal-actions";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "secondary-button";
  cancel.textContent = "Annuler";
  const save = document.createElement("button");
  save.type = "button";
  save.className = "primary";
  save.textContent = "Enregistrer le produit";
  actions.append(cancel, save);

  const closeModal = () => {
    overlay.remove();
    document.removeEventListener("keydown", onKeyDown);
  };
  const onKeyDown = event => {
    if (event.key === "Escape") closeModal();
  };
  close.addEventListener("click", closeModal);
  cancel.addEventListener("click", closeModal);
  overlay.addEventListener("click", event => {
    if (event.target === overlay) closeModal();
  });
  save.addEventListener("click", () => {
    const saved = addStockProduct(category.id, {
      name: nameInput.value,
      price: priceInput.value,
      purchasePriceHT: purchasePriceInput.value,
      quantity: (linkedGlass||cocktailProduct||Boolean(form.querySelector('[data-stock-field="stockSourceBottleProductId"]')?.value)) ? "0" : quantityInput.value,
      unit: isKegStockProduct?"fût":unitInput.value,
      kegVolumeL: isKegStockProduct?kegVolumeInput.value:"",
      servingVolumeCl: servingVolumeInput.value,
      bottleVolumeCl: bottleVolumeInput.value,
      appellation: wineFields[0]?.value || "",
      grapeVariety: wineFields[1]?.value || "",
      vintage: wineFields[2]?.value || "",
      wineSourceProductId: form.querySelector('[data-stock-field="wineSourceProductId"]')?.value || "",
      stockSourceBottleProductId: form.querySelector('[data-stock-field="stockSourceBottleProductId"]')?.value || "",
      stockSourceKegProductId: form.querySelector('[data-stock-field="stockSourceKegProductId"]')?.value || "",
      servingVolumeCl: form.querySelector('[data-stock-field="stockSourceKegProductId"]') ? form.querySelector('[data-stock-field="servingVolumeCl"]')?.value || "" : servingVolumeInput.value,
      recipeIngredients: recipeEditor?readCocktailRecipe(recipeEditor):[]
    });
    if (saved) closeModal();
  });

  modal.append(header, form, actions);
  overlay.appendChild(modal);
  document.body.appendChild(overlay);
  document.addEventListener("keydown", onKeyDown);
  requestAnimationFrame(() => nameInput.focus());
}

function addStockProduct(categoryIdOverride = null, values = null) {
  const categoryId = categoryIdOverride || el("stockProductCategory")?.value;
  const name = String(values?.name ?? el("stockProductName")?.value ?? "").trim();
  const priceRaw = String(values?.price ?? el("stockProductPrice")?.value ?? "").trim();
  const quantityRaw = String(values?.quantity ?? el("stockProductQuantity")?.value ?? "").trim();
  const price = Number(priceRaw);
  const quantity = Number(quantityRaw);
  const unit = String(values?.unit ?? el("stockProductUnit")?.value ?? "unité").trim() || "unité";
  const bottleVolumeRaw=String(values?.bottleVolumeCl??"").trim();const bottleVolumeCl=bottleVolumeRaw===""?null:Number(bottleVolumeRaw);
  const servingVolumeRaw=String(values?.servingVolumeCl??"").trim();const servingVolumeCl=servingVolumeRaw===""?null:Number(servingVolumeRaw);
  const stockSourceKegProductId=String(values?.stockSourceKegProductId||"");
  const kegVolumeRaw=String(values?.kegVolumeL??"").trim();const kegVolumeL=kegVolumeRaw===""?null:Number(kegVolumeRaw);
  const isKegStockProduct=isKegCategory(stockCategoriesData.find(item=>item.id===categoryId));
  if (!categoryId) {
    alert("Créez ou sélectionnez d'abord une catégorie.");
    return false;
  }
  const linkedGlassCategory=stockCategoriesData.find(item=>item.id===categoryId);
  const isLinkedWineGlass=isLinkedDoseCategory(linkedGlassCategory);
  const isCocktail=isCocktailCategory(linkedGlassCategory);
  const purchasePriceRaw = String(values?.purchasePriceHT ?? "").trim();
  const purchasePrice = purchasePriceRaw === "" ? null : Number(purchasePriceRaw);
  const salePrice = priceRaw === "" ? null : Number(priceRaw);
  if (!name ||
      (priceRaw !== "" && (!Number.isFinite(salePrice) || salePrice < 0)) ||
      (purchasePriceRaw !== "" && (!Number.isFinite(purchasePrice) || purchasePrice < 0)) ||
      (isKegStockProduct&&(!Number.isFinite(kegVolumeL)||kegVolumeL<=0||!Number.isInteger(quantity))) ||
      (!(isLinkedWineGlass||isCocktail||Boolean(values?.stockSourceBottleProductId)) && (quantityRaw === "" || !Number.isFinite(quantity) || quantity < 0))) {
    alert(isLinkedWineGlass||isCocktail
      ? "Saisissez un nom valide et vérifiez les prix renseignés."
      : "Saisissez un nom et une quantité valides. Les prix sont facultatifs.");
    return false;
  }
  const category = stockCategoriesData.find(item => item.id === categoryId);
  if (!category) {
    alert("La catégorie sélectionnée n'est pas valide.");
    return false;
  }
  if(bottleVolumeRaw!==""&&(!Number.isFinite(bottleVolumeCl)||bottleVolumeCl<=0)){alert("La contenance de la bouteille doit être supérieure à zéro.");return false;}
  const wineSourceProductId=String(values?.wineSourceProductId||"");
  const sourceBottle=stockProductsData.find(item=>String(item.id)===wineSourceProductId&&isWineBottleProduct(item));
  if(isWineGlassCategory(category)&&!sourceBottle){alert("Sélectionnez une bouteille de référence valide pour ce vin au verre.");return false;}
  if(isWineGlassCategory(category)&&(!Number.isFinite(Number(sourceBottle?.bottleVolumeCl))||Number(sourceBottle.bottleVolumeCl)<=0)){alert("Renseignez d’abord la contenance de la bouteille de référence.");return false;}
  if(isLinkedDoseCategory(category)&&(!Number.isFinite(servingVolumeCl)||servingVolumeCl<=0)){alert(isAlcoholDoseCategory(category)?"Indiquez la contenance d’une dose en cl.":"Indiquez la contenance d’un verre en cl.");return false;}
  const linkedKeg=stockSourceKegProductId?stockProductsData.find(item=>String(item.id)===stockSourceKegProductId&&isKegProduct(item)):null;
  if(stockSourceKegProductId&&(!linkedKeg||!isBarStockCategory(category)||isKegCategory(category))){alert("Sélectionnez un fût valide dans la catégorie Fût.");return false;}
  if(stockSourceKegProductId&&(!Number.isFinite(servingVolumeCl)||servingVolumeCl<=0)){alert("Indiquez le volume de bière servi en cl.");return false;}
  const stockSourceBottleProductId=String(values?.stockSourceBottleProductId||"");
  const recipeIngredients=Array.isArray(values?.recipeIngredients)?values.recipeIngredients:[];
  if(isCocktailCategory(category)&&(!recipeIngredients.length||recipeIngredients.some(x=>!stockProductsData.some(p=>String(p.id)===String(x.productId))||!Number.isFinite(Number(x.quantity))||Number(x.quantity)<=0))){alert("Ajoutez au moins un ingrédient avec une quantité valide à la recette du cocktail.");return false;}
  const linkedDoseBottle=stockSourceBottleProductId?stockProductsData.find(item=>String(item.id)===stockSourceBottleProductId&&isStockBottleProduct(item)):sourceBottle;
  if(stockSourceBottleProductId&&!linkedDoseBottle){alert("Sélectionnez une bouteille valide dans le stock.");return false;}
  if(stockSourceBottleProductId&&(!Number.isFinite(servingVolumeCl)||servingVolumeCl<=0)){alert("Indiquez le volume consommé par dose en cl.");return false;}if(stockSourceBottleProductId&&(!Number.isFinite(Number(linkedDoseBottle?.bottleVolumeCl))||Number(linkedDoseBottle.bottleVolumeCl)<=0)){alert("Renseignez d’abord la contenance en cl de la bouteille sélectionnée.");return false;}
  const product = {id:makeId(),categoryId,name,price:salePrice,purchasePriceHT:purchasePrice,quantity:(isLinkedDoseCategory(category)||isCocktailCategory(category)||Boolean(stockSourceBottleProductId))?0:quantity,unit:isKegStockProduct?"fût":unit,kegVolumeL:isKegStockProduct?kegVolumeL:null,recipeIngredients:isCocktailCategory(category)?recipeIngredients:[],categoryOptionGroupIds:[...(category.optionGroupIds||[])],appellation:String(values?.appellation||"").trim(),grapeVariety:String(values?.grapeVariety||"").trim(),vintage:String(values?.vintage||"").trim(),bottleVolumeCl:(isWineBottleCategory(category)||isAlcoholBottleCategory(category)||/bouteille/i.test(unit))?bottleVolumeCl:null,servingVolumeCl:(isLinkedDoseCategory(category)||stockSourceBottleProductId)?servingVolumeCl:null,wineSourceProductId:isWineGlassCategory(category)?String(values?.wineSourceProductId||"")||null:null,stockSourceBottleProductId:stockSourceBottleProductId||null,stockSourceKegProductId:stockSourceKegProductId||null,updatedAt:new Date().toISOString()};
  stockProductsData.push(product);
  ["stockProductName", "stockProductPrice", "stockProductQuantity"].forEach(id => {
    if (el(id)) el(id).value = "";
  });
  if (el("stockProductUnit")) el("stockProductUnit").value = "unité";
  saveData();
  renderStock();
  return true;
}

function isWineGlassCategory(category){return /vin|champagne|effervescent/i.test(String(category?.name||""))&&/verre|dose/i.test(String(category?.name||""));}
function isAlcoholDoseCategory(category){return /alcool/i.test(String(category?.name||""))&&!/bouteille/i.test(String(category?.name||""));}
function isAlcoholBottleCategory(category){return /alcool/i.test(String(category?.name||""))&&/bouteille/i.test(String(category?.name||""));}
function isLinkedDoseCategory(category){return isWineGlassCategory(category)||isAlcoholDoseCategory(category);}
function isKegCategory(category){return /f[uû]ts?/i.test(String(category?.name||""));}
function isBarStockCategory(category){const area=stockAreasData.find(item=>String(item.id)===String(category?.area));return /bar/i.test(String(area?.name||area?.id||category?.area||""));}
function isKegProduct(product){return Boolean(product&&isKegCategory(stockCategoriesData.find(item=>String(item.id)===String(product.categoryId))));}
function appendKegSourceSelector(host,selectedId="",servingVolume=""){
 const label=document.createElement("label");label.className="stock-edit-field";label.textContent="Fût associé à la boisson pression/tireuse · facultatif";
 const select=document.createElement("select");select.dataset.stockField="stockSourceKegProductId";
 const empty=document.createElement("option");empty.value="";empty.textContent="Aucun fût associé";select.appendChild(empty);
 stockProductsData.filter(isKegProduct).forEach(keg=>{const option=document.createElement("option");option.value=String(keg.id);option.textContent=keg.name+" · "+Number(keg.quantity||0)+" "+(keg.unit||"L");select.appendChild(option);});
 select.value=String(selectedId||"");label.appendChild(select);
 const volumeLabel=document.createElement("label");volumeLabel.className="stock-edit-field";volumeLabel.textContent="Volume servi par bière (cl)";
 const volume=document.createElement("input");volume.type="number";volume.min="0.1";volume.step="0.1";volume.placeholder="Ex. 25, 33 ou 50";volume.value=servingVolume==null?"":String(servingVolume);volume.dataset.stockField="servingVolumeCl";volumeLabel.appendChild(volume);
 const hint=document.createElement("small");hint.textContent="Chaque vente retirera ce volume du fût, même si les bières sont rangées dans des sous-catégories différentes.";
 host.append(label,volumeLabel,hint);return {select,volume};
}
function isCocktailCategory(category){return /cocktail/i.test(String(category?.name||""));}
function renderCocktailRecipeEditor(host,initial=[]){
 const box=document.createElement("fieldset");box.className="stock-option-associations";const legend=document.createElement("legend");legend.textContent="Recette du cocktail";box.appendChild(legend);
 const hint=document.createElement("small");hint.textContent="Ajoute les ingrédients du stock et leur quantité utilisée pour un cocktail. Le stock du cocktail sera calculé à partir de ses ingrédients.";box.appendChild(hint);
 const rows=document.createElement("div");rows.dataset.recipeRows="true";rows.style.display="grid";rows.style.gap="8px";box.appendChild(rows);
 const addRow=(item={})=>{const row=document.createElement("div");row.style.display="grid";row.style.gridTemplateColumns="minmax(0,1fr) 82px 76px 32px";row.style.gap="6px";row.dataset.recipeRow="true";
 const select=document.createElement("select");select.dataset.recipeProduct="true";select.style.minWidth="0";const empty=document.createElement("option");empty.value="";empty.textContent="Choisir un ingrédient…";select.appendChild(empty);
 stockProductsData.filter(p=>String(p.id)!==String(item.productId||"")?true:true).forEach(p=>{const c=stockCategoriesData.find(x=>String(x.id)===String(p.categoryId));if(isCocktailCategory(c))return;const o=document.createElement("option");o.value=String(p.id);o.textContent=p.name+" · "+(p.unit||"unité");select.appendChild(o);});
 select.value=String(item.productId||"");const qty=document.createElement("input");qty.type="number";qty.min="0.001";qty.step="0.001";qty.placeholder="Qté";qty.value=item.quantity??"";qty.dataset.recipeQuantity="true";
 const unit=document.createElement("select");unit.dataset.recipeUnit="true";["unité","dose","portion","cl","ml","g","kg","L"].forEach(u=>{const o=document.createElement("option");o.value=u;o.textContent=u;unit.appendChild(o);});const initialIngredient=stockProductsData.find(p=>String(p.id)===String(item.productId));unit.value=item.unit||(Number(initialIngredient?.bottleVolumeCl)>0?"cl":initialIngredient?.unit||"unité");
 select.addEventListener("change",()=>{const p=stockProductsData.find(x=>String(x.id)===select.value);if(p){unit.value=Number(p.bottleVolumeCl)>0?"cl":(p.unit||"unité");}});
 const remove=document.createElement("button");remove.type="button";remove.textContent="×";remove.className="secondary-button";remove.addEventListener("click",()=>row.remove());row.append(select,qty,unit,remove);rows.appendChild(row);};
 (Array.isArray(initial)?initial:[]).forEach(addRow);if(!initial?.length)addRow();
 const add=document.createElement("button");add.type="button";add.className="secondary-button";add.textContent="+ Ajouter un ingrédient";add.addEventListener("click",()=>addRow());box.appendChild(add);host.appendChild(box);return box;
}
function readCocktailRecipe(host){return Array.from(host.querySelectorAll('[data-recipe-row="true"]')).map(row=>({productId:row.querySelector("[data-recipe-product]")?.value||"",quantity:Number(row.querySelector("[data-recipe-quantity]")?.value),unit:row.querySelector("[data-recipe-unit]")?.value||"unité"})).filter(x=>x.productId&&Number.isFinite(x.quantity)&&x.quantity>0);}

function isStockBottleProduct(product){const c=stockCategoriesData.find(item=>String(item.id)===String(product?.categoryId));return Boolean(product&&(Number(product.bottleVolumeCl)>0||/bouteille/i.test(String(product.unit||""))||isWineBottleCategory(c)||isAlcoholBottleCategory(c)));}
function getLinkedStockBottle(product){const id=product?.stockSourceBottleProductId||product?.wineSourceProductId;return id?stockProductsData.find(item=>String(item.id)===String(id)&&isStockBottleProduct(item))||null:null;}
function appendDoseBottleSelector(host,selectedId=""){const label=document.createElement("label");label.className="stock-edit-field";label.textContent="Bouteille associée à une dose";const select=document.createElement("select");select.dataset.stockField="stockSourceBottleProductId";const empty=document.createElement("option");empty.value="";empty.textContent="Choisir une bouteille du stock…";select.appendChild(empty);stockProductsData.filter(isStockBottleProduct).forEach(bottle=>{const option=document.createElement("option");option.value=String(bottle.id);const category=stockCategoriesData.find(item=>String(item.id)===String(bottle.categoryId));option.textContent=bottle.name+" · "+(category?.name||"Stock")+(Number(bottle.bottleVolumeCl)>0?" · "+bottle.bottleVolumeCl+" cl":" · contenance à renseigner");select.appendChild(option);});select.value=String(selectedId||"");label.appendChild(select);const hint=document.createElement("small");hint.textContent="Chaque dose vendue retire automatiquement son volume de cette bouteille, qu’il s’agisse d’un sirop, d’un spiritueux ou d’un autre produit en bouteille.";label.appendChild(hint);host.appendChild(label);return select;}

function isWineBottleCategory(category){return /vin|champagne|effervescent/i.test(String(category?.name||""))&&!/verre|dose/i.test(String(category?.name||""));}
function isWineBottleProduct(product){const category=stockCategoriesData.find(item=>item.id===product?.categoryId);return Boolean(product&&isWineBottleCategory(category));}
function getWinePairingSource(product){return product?.wineSourceProductId?stockProductsData.find(item=>String(item.id)===String(product.wineSourceProductId)&&isWineBottleProduct(item))||null:null;}
function appendWineSourceSelector(host,selectedId=""){const label=document.createElement("label");label.className="stock-edit-field";label.textContent="Bouteille de référence · accords mets-vins";const select=document.createElement("select");select.dataset.stockField="wineSourceProductId";const empty=document.createElement("option");empty.value="";empty.textContent="Choisir une bouteille…";select.appendChild(empty);stockProductsData.filter(isWineBottleProduct).forEach(bottle=>{const option=document.createElement("option");option.value=String(bottle.id);const category=stockCategoriesData.find(item=>item.id===bottle.categoryId);option.textContent=bottle.name+" · "+(category?.name||"");select.appendChild(option);});select.value=String(selectedId||"");label.appendChild(select);const hint=document.createElement("small");hint.textContent="Les pictogrammes sont repris directement depuis cette bouteille. Alia n’analysera pas ce produit au verre.";label.appendChild(hint);host.appendChild(label);return select;}
function isWineStockProduct(product){const category=stockCategoriesData.find(item=>item.id===product?.categoryId);if(isWineGlassCategory(category))return false;return isWineBottleCategory(category)||/\b(chardonnay|sauvignon|pinot|merlot|cabernet|syrah|grenache|riesling|chablis|bordeaux|bourgogne|champagne|muscadet|sancerre|pouilly|rose|rouge|blanc)\b/i.test(String(product?.name||""));}
async function analyzeStockWine(product){if(!product||!isWineStockProduct(product))return null;const client=window.AtlasCloud?.getClient?.(),context=window.AtlasCloud?.getContext?.();if(!client||!context?.restaurantId)throw new Error("ATLAS doit être connecté au cloud pour analyser ce vin.");const {data,error}=await client.functions.invoke("atlas-intelligence",{body:{action:"analyze_wine",restaurantId:context.restaurantId,command:"Analyse les accords mets-vins de "+String(product.name||"ce vin"),messages:[{role:"user",content:"Analyse les accords mets-vins de "+String(product.name||"ce vin")}],product:{id:String(product.id),name:String(product.name||"").slice(0,120),category:String(stockCategoriesData.find(item=>item.id===product.categoryId)?.name||""),appellation:String(product.appellation||"").slice(0,100),grapeVariety:String(product.grapeVariety||"").slice(0,100),vintage:String(product.vintage||"").slice(0,12)}}});if(error)throw new Error(error.message||"Analyse Alia impossible.");if(!data?.ok||!Array.isArray(data.pairings))throw new Error(data?.error||"Réponse d’analyse invalide.");product.winePairings=data.pairings;product.winePairingsConfidence=data.confidence||"medium";product.winePairingsSource="alia";product.winePairingsAnalyzedAt=new Date().toISOString();saveData();if(window.AtlasCloud?.isReady()&&!(await window.AtlasCloud.flush()))throw new Error("La synchronisation cloud des accords a échoué.");renderStock();return data;}
async function requestWinePairing(product){const client=window.AtlasCloud?.getClient?.(),context=window.AtlasCloud?.getContext?.();if(!client||!context?.restaurantId)throw new Error("ATLAS doit être connecté au cloud.");const category=stockCategoriesData.find(item=>item.id===product.categoryId);const command="Analyse les accords mets-vins du vin "+String(product.name||"");const {data,error}=await client.functions.invoke("atlas-intelligence",{body:{action:"analyze_wine",restaurantId:context.restaurantId,command,messages:[{role:"user",content:command}],product:{id:String(product.id),name:String(product.name||"").slice(0,120),category:String(category?.name||""),appellation:String(product.appellation||"").slice(0,100),grapeVariety:String(product.grapeVariety||"").slice(0,100),vintage:String(product.vintage||"").slice(0,12)}}});if(error)throw new Error(error.message||"Analyse Alia impossible.");if(!data?.ok||!Array.isArray(data.pairings))throw new Error(data?.error||"Réponse d’analyse invalide.");return {productId:String(product.id),productName:String(product.name||""),pairings:data.pairings,confidence:data.confidence||"medium"};}
window.AtlasWinePairings=window.AtlasWinePairings||{};
window.AtlasWinePairings.analyzeAvailable=async function(){const candidates=stockProductsData.filter(product=>isWineStockProduct(product)&&Number(product.quantity)>0&&product.winePairingsSource!=="manual");if(!candidates.length)throw new Error("Aucun vin disponible à analyser. Les vins avec stock nul et les accords définis manuellement sont ignorés.");const proposals=[];const failures=[];for(const product of candidates){try{proposals.push(await requestWinePairing(product));}catch(error){failures.push({productName:product.name,error:error.message||"Erreur inconnue"});}}if(!proposals.length)throw new Error("Aucun vin n’a pu être analysé : "+failures.map(x=>x.productName).join(", "));return {type:"wine_pairings_batch",proposals,failures,createdAt:new Date().toISOString()};};
window.AtlasWinePairings.apply=async function(batch){if(!batch||batch.type!=="wine_pairings_batch"||!Array.isArray(batch.proposals)||!batch.proposals.length)throw new Error("Proposition d’accords invalide.");const changes=[];for(const item of batch.proposals){const product=stockProductsData.find(p=>String(p.id)===String(item.productId));if(!product||!isWineStockProduct(product)||Number(product.quantity)<=0)throw new Error("Le vin "+item.productName+" n’est plus disponible. Relance l’analyse.");if(product.winePairingsSource==="manual")throw new Error("Les accords de "+product.name+" ont été définis manuellement entre-temps. Ils sont protégés.");changes.push({product,previous:{winePairings:product.winePairings,winePairingsConfidence:product.winePairingsConfidence,winePairingsSource:product.winePairingsSource,winePairingsAnalyzedAt:product.winePairingsAnalyzedAt},item});}for(const change of changes){const p=change.product;p.winePairings=change.item.pairings;p.winePairingsConfidence=change.item.confidence;p.winePairingsSource="alia";p.winePairingsAnalyzedAt=new Date().toISOString();}saveData();if(!window.AtlasCloud?.isReady()||!(await window.AtlasCloud.flush())){for(const change of changes)Object.assign(change.product,change.previous);saveData();if(window.AtlasCloud?.isReady())await window.AtlasCloud.flush();throw new Error("La synchronisation cloud a échoué. Les accords précédents ont été restaurés.");}renderStock();return {count:changes.length,names:changes.map(x=>x.product.name)};};

function deleteStockProduct(productId) {
  const product = stockProductsData.find(item => item.id === productId);
  if (!product) return;
  if (!confirm("Supprimer le produit « " + product.name + " » ?")) return;
  stockProductsData = stockProductsData.filter(item => item.id !== productId);
  if (editingStockProductId === productId) editingStockProductId = null;
  saveData();
  renderStock();
}


async function hashManagerPin(pin) {
  if (!window.crypto || !crypto.subtle) {
    alert("Ce navigateur ne permet pas de sécuriser le code administrateur. Ouvrez Atlas avec une connexion HTTPS récente.");
    return "";
  }
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(pin));
  return Array.from(new Uint8Array(digest)).map(value => value.toString(16).padStart(2, "0")).join("");
}

async function saveManagerPin() {
  const pin = el("managerPin")?.value.trim() || "";
  const confirmation = el("managerPinConfirm")?.value.trim() || "";
  const status = el("managerPinStatus");
  if (!/^\d{6}$/.test(pin)) {
    if (status) status.textContent = "Le code doit contenir exactement 6 chiffres.";
    return;
  }
  if (pin !== confirmation) {
    if (status) status.textContent = "Les deux codes ne correspondent pas.";
    return;
  }
  const hash = await hashManagerPin(pin);
  if (!hash) return;
  let cloudSaved = false;
  try {
    if (window.AtlasCloud) {
      const connection = window.AtlasCloud.isReady()
        ? { ready: true }
        : await window.AtlasCloud.initialize();
      if (connection?.ready && typeof window.AtlasCloud.setManagerPinHash === "function") {
        cloudSaved = await window.AtlasCloud.setManagerPinHash(hash);
      }
    }
  } catch (error) {
    console.error("Impossible de synchroniser le code administrateur :", error);
    if (status) status.textContent = "Échec de l’enregistrement cloud. Le code précédent est conservé. Vérifie la connexion puis réessaie.";
  }
  el("managerPin").value = "";
  el("managerPinConfirm").value = "";
  if (!cloudSaved) return;
  managerPinHashData = hash;
  saveData();
  if (status) status.textContent = "Code administrateur enregistré dans le cloud et disponible sur tous les appareils de cet établissement.";
}

function encodeEmployeeInvitePayload(payload) {
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  let binary = "";
  bytes.forEach(byte => { binary += String.fromCharCode(byte); });
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}
function employeeInviteSnapshot() {
  // Le lien donne accès uniquement au PAD collaborateur, jamais au code administrateur.
  return {};
}

function makeEmployeeInviteToken() {
  if (!window.crypto || typeof window.crypto.getRandomValues !== "function") return "";
  const bytes = new Uint8Array(16);
  window.crypto.getRandomValues(bytes);
  let binary = "";
  bytes.forEach(byte => { binary += String.fromCharCode(byte); });
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}
async function createEmployeeInvite() {
  if (!window.AtlasCloud) {
    alert("La connexion cloud n'est pas disponible. Actualisez Atlas puis réessayez.");
    return;
  }
  try {
    const cloudResult = await window.AtlasCloud.initialize();
    if (!cloudResult?.ready) return;
  } catch (error) {
    alert("Impossible de préparer l'invitation cloud : " + (error.message || "Erreur inconnue"));
    return;
  }
  if (!managerPinHashData) {
    alert("Configurez d’abord un code administrateur dans Paramètres avant de créer un lien employé.");
    showSection("settingsSection", document.querySelector(".settings-nav"));
    return;
  }
  const firstName = el("employeeFirstName")?.value.trim() || "";
  const lastName = el("employeeLastName")?.value.trim() || "";
  const role = el("employeeRole")?.value.trim() || "";
  const email = el("employeeEmail")?.value.trim() || "";
  const restaurantName = el("employeeRestaurantName")?.value.trim() || "Le restaurant";
  if (!firstName || !lastName || !role) {
    alert("Renseignez au minimum le prénom, le nom et le poste de l'employé.");
    return;
  }
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    alert("Saisissez une adresse e-mail valide ou laissez le champ vide pour copier uniquement le lien.");
    return;
  }
  const inviteId = makeEmployeeInviteToken();
  if (!inviteId) {
    alert("Ce navigateur ne permet pas de générer un identifiant d'invitation sécurisé.");
    return;
  }
  const payload = {
    type: "atlas-employee-demo",
    version: 1,
    inviteId,
    createdAt: new Date().toISOString(),
    employee: { firstName, lastName, role, email },
    restaurantName,
    accessEnabled: true,
    snapshot: employeeInviteSnapshot()
  };
  const inviteUrl = new URL("employee.html", window.location.href);
  inviteUrl.hash = "i=" + inviteId;
  const url = inviteUrl.href;

  employeeInvitationsData[inviteId] = payload;
  employeeSchedulesData[inviteId] = createEmptyEmployeeSchedule();
  employeesData.unshift({
    id: inviteId, firstName, lastName, role, email,
    restaurantName, createdAt: payload.createdAt, mode: "cloud",
    accessEnabled: true,
    emailStatus: email ? "pending" : "not_requested",
    emailSentAt: null,
    emailError: ""
  });
  saveData();

  let synced = false;
  for (let attempt = 0; attempt < 4 && !synced; attempt++) {
    if (attempt > 0) saveData();
    synced = await window.AtlasCloud.flush();
    if (!synced && attempt < 3) {
      await new Promise(resolve => window.setTimeout(resolve, 350));
    }
  }
  if (!synced) {
    employeesData = employeesData.filter(item => item.id !== inviteId);
    delete employeeInvitationsData[inviteId];
    delete employeeSchedulesData[inviteId];
    saveData();
    const status = el("employeeInviteStatus");
    if (status) status.textContent = "L'invitation n'a pas été confirmée dans le cloud. Vérifie la connexion puis réessaie.";
    alert("Atlas n'a pas confirmé l'enregistrement de cette invitation dans le cloud. Aucun lien n'a été affiché.");
    renderEmployees();
    return;
  }

  let emailResult = null;
  const status = el("employeeInviteStatus");
  if (email) {
    if (status) status.textContent = "Invitation créée. Envoi de l'e-mail à " + email + "…";
    emailResult = await sendEmployeeInviteEmail(inviteId);
  }
  if (status) status.textContent = email
    ? (emailResult?.sent ? "Invitation envoyée à " + email + "." : "Lien créé. L'e-mail n'a pas été envoyé : " + (emailResult?.error || "erreur inconnue") + ".")
    : "Invitation créée et enregistrée dans le cloud.";
  renderEmployees();
  showEmployeeInviteModal(url, firstName + " " + lastName, emailResult);
  if (el("employeeFirstName")) el("employeeFirstName").value = "";
  if (el("employeeLastName")) el("employeeLastName").value = "";
  if (el("employeeRole")) el("employeeRole").value = "";
  if (el("employeeEmail")) el("employeeEmail").value = "";
}

async function sendEmployeeInviteEmail(inviteId) {
  const employee = employeesData.find(item => item.id === inviteId);
  if (!employee || employee.mode !== "cloud" || !employee.email) {
    return { sent: false, error: "Adresse e-mail ou invitation introuvable." };
  }
  if (!employeeInvitationsData[inviteId]) {
    return { sent: false, error: "Cette invitation n'est plus disponible dans Atlas." };
  }
  const client = window.AtlasCloud?.getClient?.();
  const context = window.AtlasCloud?.getContext?.();
  if (!client || !context?.restaurantId) {
    return { sent: false, error: "Atlas n'est pas connecté au restaurant dans le cloud." };
  }

  employee.emailStatus = "sending";
  employee.emailError = "";
  renderEmployees();

  try {
    const { data, error } = await client.functions.invoke("send-employee-invite", {
      body: { inviteId, restaurantId: context.restaurantId }
    });
    if (error) {
      let detail = null;
      try {
        if (error.context && typeof error.context.json === "function") {
          detail = await error.context.json();
        }
      } catch (readError) {}
      throw new Error(detail?.error || detail?.message || error.message || "L'envoi de l'e-mail a échoué.");
    }
    if (!data?.sent) throw new Error(data?.error || "Le fournisseur n'a pas confirmé l'envoi.");

    employee.emailStatus = "sent";
    employee.emailSentAt = new Date().toISOString();
    employee.emailError = "";
    saveData();
    renderEmployees();
    return { sent: true, recipient: data.recipient || employee.email };
  } catch (error) {
    const message = error?.message || "Erreur inconnue pendant l'envoi.";
    employee.emailStatus = "failed";
    employee.emailError = message;
    saveData();
    renderEmployees();
    return { sent: false, error: message };
  }
}

async function copySavedEmployeePadLink(inviteId) {
  const employee = employeesData.find(item => item.id === inviteId);
  const invitation = employeeInvitationsData[inviteId];
  if (!employee || !invitation) {
    alert("Lien introuvable : cette invitation n'est pas enregistrée dans Atlas. Actualise la page puis réessaie.");
    return;
  }
  const link = new URL("employee.html", window.location.href);
  link.searchParams.set("pad", "140");
  if (employeePinHashesData?.[inviteId]) {
    const restaurantId = window.AtlasCloud?.getContext?.()?.restaurantId || "";
    if (!restaurantId) {
      alert("Impossible de récupérer l'identifiant du restaurant. Actualise Atlas puis réessaie.");
      return;
    }
    link.hash = "kiosk=" + encodeURIComponent(restaurantId);
  } else {
    link.hash = "i=" + encodeURIComponent(inviteId);
  }
  showEmployeeInviteModal(link.href, [employee.firstName, employee.lastName].filter(Boolean).join(" "), null);
}

async function copyEmployeeInviteUrl(url, button, status) {
  try {
    await navigator.clipboard.writeText(url);
    if (button) { button.textContent = "Copié !"; button.classList.add("is-copied"); }
    if (status) status.textContent = "Le lien est copié dans le presse-papiers.";
    window.setTimeout(() => { if (button) { button.textContent = "Copier le lien"; button.classList.remove("is-copied"); } }, 1800);
  } catch (error) {
    const field = document.createElement("textarea");
    field.value = url; field.setAttribute("readonly", ""); field.style.position = "fixed"; field.style.opacity = "0";
    document.body.appendChild(field); field.select();
    const copied = document.execCommand("copy"); field.remove();
    if (button) button.textContent = copied ? "Copié !" : "Copie impossible";
    if (status) status.textContent = copied ? "Le lien est copié dans le presse-papiers." : "Sélectionne le lien pour le copier manuellement.";
  }
}

function showEmployeeInviteModal(url, employeeName, emailResult) {
  const previous = document.getElementById("employeeInviteModal");
  if (previous) previous.remove();
  const overlay = document.createElement("div");
  overlay.id = "employeeInviteModal"; overlay.className = "employee-invite-modal-overlay";
  overlay.setAttribute("role", "dialog"); overlay.setAttribute("aria-modal", "true"); overlay.setAttribute("aria-labelledby", "employeeInviteModalTitle");
  const modal = document.createElement("section"); modal.className = "employee-invite-modal";
  const close = document.createElement("button"); close.type = "button"; close.className = "employee-invite-modal-close"; close.textContent = "×"; close.setAttribute("aria-label", "Fermer");
  const eyebrow = document.createElement("span"); eyebrow.className = "employee-invite-modal-eyebrow"; eyebrow.textContent = "INVITATION CRÉÉE";
  const title = document.createElement("h2"); title.id = "employeeInviteModalTitle"; title.textContent = "Inviter " + employeeName;
  const intro = document.createElement("p"); intro.className = "employee-invite-modal-intro"; intro.textContent = "Scanne ce QR code avec le téléphone de ton employé, ou partage-lui le lien.";
  const qrFrame = document.createElement("div"); qrFrame.className = "employee-invite-qr-frame";
  const qr = document.createElement("div"); qr.className = "employee-invite-qr"; qrFrame.appendChild(qr);
  const qrFallback = document.createElement("p"); qrFallback.className = "employee-invite-qr-fallback"; qrFallback.textContent = "Chargement du QR code…"; qrFrame.appendChild(qrFallback);
  const linkLabel = document.createElement("label"); linkLabel.className = "employee-invite-link-label"; linkLabel.textContent = "Lien d’invitation";
  const linkRow = document.createElement("div"); linkRow.className = "employee-invite-modal-link-row";
  const link = document.createElement("input"); link.type = "text"; link.readOnly = true; link.value = url; link.setAttribute("aria-label", "Lien d’invitation");
  const copy = document.createElement("button"); copy.type = "button"; copy.className = "primary employee-invite-modal-copy"; copy.textContent = "Copier le lien";
  const status = document.createElement("p"); status.className = "employee-invite-modal-status"; status.textContent = emailResult ? (emailResult.sent ? "E-mail envoyé à " + emailResult.recipient + "." : "Le lien est prêt. L’e-mail n’a pas pu être envoyé.") : "Lien enregistré dans le cloud.";
  const done = document.createElement("button"); done.type = "button"; done.className = "secondary-button employee-invite-modal-done"; done.textContent = "Terminer";
  const dismiss = () => { overlay.remove(); };
  close.addEventListener("click", dismiss); done.addEventListener("click", dismiss);
  overlay.addEventListener("click", event => { if (event.target === overlay) dismiss(); });
  copy.addEventListener("click", () => copyEmployeeInviteUrl(url, copy, status));
  linkRow.append(link, copy);
  modal.append(close, eyebrow, title, intro, qrFrame, linkLabel, linkRow, status, done);
  overlay.appendChild(modal); document.body.appendChild(overlay);
  if (typeof QRCode === "function") {
    try {
      new QRCode(qr, { text: url, width: 224, height: 224, colorDark: "#111827", colorLight: "#ffffff", correctLevel: QRCode.CorrectLevel.M });
      qrFallback.remove();
    } catch (error) { qrFallback.textContent = "QR code indisponible. Utilise le lien ci-dessous."; }
  } else {
    qrFallback.textContent = "QR code indisponible. Recharge la page et réessaie ; le lien reste utilisable ci-dessous.";
  }
  close.focus();
}

async function copyEmployeeInviteLink() {
  const input = el("employeeInviteLink");
  if (!input || !input.value) return;
  try {
    await navigator.clipboard.writeText(input.value);
    if (el("employeeInviteStatus")) el("employeeInviteStatus").textContent = "Lien copié dans le presse-papiers. Tu peux l'envoyer à ton employé.";
  } catch (error) {
    input.focus();
    input.select();
    const copied = document.execCommand("copy");
    if (el("employeeInviteStatus")) el("employeeInviteStatus").textContent = copied
      ? "Lien copié dans le presse-papiers."
      : "Sélectionne le lien ci-dessus puis copie-le.";
  }
}

async function requestEmployeeAdminPin(actionLabel) {
  if (!managerPinHashData && window.AtlasCloud && !window.AtlasCloud.isReady()) {
    try {
      const connection = await window.AtlasCloud.initialize();
      if (connection?.managerPinHash) managerPinHashData = connection.managerPinHash;
    } catch (error) {
      console.warn("Chargement du code administrateur :", error);
    }
  }
  if (!managerPinHashData) {
    alert("Aucun code administrateur synchronisé. Configure ton code à 6 chiffres dans Paramètres puis réessaie.");
    showSection("settingsSection", document.querySelector(".settings-nav"));
    return false;
  }
  return await new Promise(resolve => {
    const overlay = document.createElement("div");
    overlay.className = "employee-access-pin-overlay";
    const form = document.createElement("form");
    form.className = "employee-access-pin-card";
    const kicker = document.createElement("span");
    kicker.className = "eyebrow";
    kicker.textContent = "SÉCURITÉ ATLAS";
    const title = document.createElement("h2");
    title.textContent = "Confirmer " + actionLabel;
    const hint = document.createElement("p");
    hint.textContent = "Saisis ton code administrateur à 6 chiffres pour confirmer cette action.";
    const input = document.createElement("input");
    input.type = "password";
    input.inputMode = "numeric";
    input.autocomplete = "current-password";
    input.pattern = "[0-9]{6}";
    input.maxLength = 6;
    input.placeholder = "••••••";
    input.required = true;
    const error = document.createElement("p");
    error.className = "employee-access-pin-error";
    error.setAttribute("aria-live", "polite");
    const actions = document.createElement("div");
    actions.className = "employee-access-pin-actions";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "secondary-button";
    cancel.textContent = "Annuler";
    const submit = document.createElement("button");
    submit.type = "submit";
    submit.className = "primary";
    submit.textContent = "Valider";
    let settled = false;
    const finish = value => {
      if (settled) return;
      settled = true;
      overlay.remove();
      resolve(value);
    };
    cancel.addEventListener("click", () => finish(false));
    overlay.addEventListener("click", event => {
      if (event.target === overlay) finish(false);
    });
    form.addEventListener("submit", async event => {
      event.preventDefault();
      const pin = input.value.trim();
      if (!/^\d{6}$/.test(pin)) {
        error.textContent = "Le code doit contenir exactement 6 chiffres.";
        return;
      }
      submit.disabled = true;
      try {
        const candidate = await hashManagerPin(pin);
        if (candidate && candidate === managerPinHashData) {
          finish(true);
          return;
        }
        error.textContent = "Code administrateur incorrect.";
        input.value = "";
        input.focus();
      } catch (hashError) {
        error.textContent = "Impossible de vérifier le code sur cet appareil.";
      }
      submit.disabled = false;
    });
    actions.append(cancel, submit);
    form.append(kicker, title, hint, input, error, actions);
    overlay.appendChild(form);
    document.body.appendChild(overlay);
    input.focus();
  });
}

async function flushEmployeeAdminChanges() {
  if (!window.AtlasCloud) return false;
  if (!window.AtlasCloud.isReady()) {
    try {
      const connection = await window.AtlasCloud.initialize();
      if (!connection?.ready) return false;
      if (connection.managerPinHash) managerPinHashData = connection.managerPinHash;
    } catch (error) {
      return false;
    }
  }
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt > 0) saveData();
    try {
      if (await window.AtlasCloud.flush()) return true;
    } catch (error) {
      console.warn("Synchronisation des accès employés :", error);
    }
    if (attempt < 3) await new Promise(resolve => window.setTimeout(resolve, 350));
  }
  return false;
}

async function toggleEmployeeAccess(inviteId) {
  const employee = employeesData.find(item => item.id === inviteId);
  const invitation = employeeInvitationsData[inviteId];
  if (!employee || !invitation) {
    alert("Cette invitation n’est plus disponible dans Atlas. Actualise la page puis réessaie.");
    return;
  }
  const enabled = invitation.accessEnabled !== false && employee.accessEnabled !== false;
  const nextEnabled = !enabled;
  const confirmed = await requestEmployeeAdminPin(nextEnabled ? "la réactivation de l’accès" : "la désactivation de l’accès");
  if (!confirmed) return;

  const previousEmployeeValue = employee.accessEnabled;
  const previousInviteValue = invitation.accessEnabled;
  employee.accessEnabled = nextEnabled;
  invitation.accessEnabled = nextEnabled;
  invitation.accessUpdatedAt = new Date().toISOString();
  invitation.accessUpdatedBy = "admin";
  saveData();
  renderEmployees();

  const synced = await flushEmployeeAdminChanges();
  if (!synced) {
    employee.accessEnabled = previousEmployeeValue;
    invitation.accessEnabled = previousInviteValue;
    delete invitation.accessUpdatedAt;
    saveData();
    renderEmployees();
    alert("La modification n’a pas été confirmée dans le cloud. L’accès n’a pas été changé.");
    return;
  }
  renderEmployees();
  const status = el("employeeInviteStatus");
  if (status) status.textContent = nextEnabled
    ? "Accès réactivé pour " + employee.firstName + " " + employee.lastName + ". Le PAD lui redemandera son code personnel."
    : "Accès désactivé pour " + employee.firstName + " " + employee.lastName + ". Son PAD passera en mode réservations uniquement.";
}

async function deleteEmployeeInvite(inviteId) {
  const employee = employeesData.find(item => item.id === inviteId);
  const invitation = employeeInvitationsData?.[inviteId];
  if (!employee && !invitation) {
    alert("Cet employé n’est plus disponible dans Atlas. Actualise la page puis réessaie.");
    return;
  }

  const details = employee || invitation?.employee || {};
  const fullName = [details.firstName, details.lastName].filter(Boolean).join(" ") || "cet employé";
  if (!confirm("Supprimer définitivement " + fullName + " et son accès PAD ?\n\nSon ancien lien d’invitation sera révoqué. Les réservations déjà enregistrées seront conservées. Cette action est irréversible.")) return;

  const pinConfirmed = await requestEmployeeAdminPin("la suppression de l’accès de " + fullName);
  if (!pinConfirmed) return;

  const previousEmployees = employeesData.map(item => ({ ...item }));
  const previousInvitations = JSON.parse(JSON.stringify(employeeInvitationsData || {}));
  const previousSchedules = JSON.parse(JSON.stringify(employeeSchedulesData || {}));
  const previousPinHashes = JSON.parse(JSON.stringify(employeePinHashesData || {}));
  let previousState = {};
  try { previousState = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}") || {}; } catch (error) {}
  const hadPreviousSessions = Object.prototype.hasOwnProperty.call(previousState, "employeePadSessionsByEmployee");
  const previousSessions = hadPreviousSessions
    ? JSON.parse(JSON.stringify(previousState.employeePadSessionsByEmployee || {}))
    : null;
  const previousAggregate = JSON.parse(JSON.stringify(employeePadSessionsData || {}));

  employeesData = employeesData.filter(item => item.id !== inviteId);
  if (Object.prototype.hasOwnProperty.call(employeeInvitationsData || {}, inviteId)) {
    delete employeeInvitationsData[inviteId];
  }
  delete employeeSchedulesData[inviteId];
  delete employeePinHashesData[inviteId];

  if (hadPreviousSessions) {
    const sessionsByEmployee = previousState.employeePadSessionsByEmployee &&
      typeof previousState.employeePadSessionsByEmployee === "object" &&
      !Array.isArray(previousState.employeePadSessionsByEmployee)
      ? previousState.employeePadSessionsByEmployee
      : {};
    delete sessionsByEmployee[inviteId];
    previousState.employeePadSessionsByEmployee = sessionsByEmployee;
    const remainingSessions = Object.values(sessionsByEmployee).filter(entry => entry && typeof entry === "object");
    employeePadSessionsData = {
      employee: remainingSessions.length === 1 ? remainingSessions[0].employee || null : null,
      activeTables: remainingSessions.flatMap(entry => Array.isArray(entry.activeTables) ? entry.activeTables : []),
      completedOrders: remainingSessions.flatMap(entry => Array.isArray(entry.completedOrders) ? entry.completedOrders : []),
      updatedAt: new Date().toISOString()
    };
  } else {
    const normalizedName = fullName.toLocaleLowerCase("fr-FR");
    const isDeletedEmployee = value => String(value || "").trim().toLocaleLowerCase("fr-FR") === normalizedName;
    const aggregateEmployeeName = [employeePadSessionsData?.employee?.firstName, employeePadSessionsData?.employee?.lastName].filter(Boolean).join(" ");
    employeePadSessionsData = {
      employee: isDeletedEmployee(aggregateEmployeeName) ? null : employeePadSessionsData?.employee || null,
      activeTables: (employeePadSessionsData?.activeTables || []).filter(session => !isDeletedEmployee(session.employeeName)),
      completedOrders: (employeePadSessionsData?.completedOrders || []).filter(session => !isDeletedEmployee(session.employeeName)),
      updatedAt: new Date().toISOString()
    };
  }

  localStorage.setItem(STORAGE_KEY, JSON.stringify(previousState));
  saveData();
  renderEmployees();
  renderEmployeePadSessions();

  const synced = await flushEmployeeAdminChanges();
  if (!synced) {
    employeesData = previousEmployees;
    employeeInvitationsData = previousInvitations;
    employeeSchedulesData = previousSchedules;
    employeePinHashesData = previousPinHashes;
    employeePadSessionsData = previousAggregate;
    try {
      const restored = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}") || {};
      if (hadPreviousSessions) restored.employeePadSessionsByEmployee = previousSessions;
      else delete restored.employeePadSessionsByEmployee;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(restored));
    } catch (error) {}
    saveData();
    renderEmployees();
    renderEmployeePadSessions();
    alert("La suppression n’a pas été confirmée dans le cloud. L’employé et son lien ont été conservés.");
    return;
  }

  renderEmployees();
  renderEmployeePadSessions();
  const status = el("employeeInviteStatus");
  if (status) status.textContent = "Accès de " + fullName + " supprimé. Son ancien lien PAD est révoqué ; ses réservations sont conservées.";
}

async function deleteAllEmployeeInvites() {
  const inviteCount = Object.keys(employeeInvitationsData || {}).length;
  const pinCount = Object.keys(employeePinHashesData || {}).length;
  if (!employeesData.length && !inviteCount && !pinCount) {
    alert("Aucun lien d’invitation à supprimer.");
    return;
  }
  if (!confirm("Supprimer définitivement tous les liens d’invitation et tous les accès employés créés ?\n\nLes anciens liens ne permettront plus d’ouvrir un PAD. Cette action est irréversible.")) return;
  const pinConfirmed = await requestEmployeeAdminPin("la suppression de tous les liens d’invitation");
  if (!pinConfirmed) return;

  const previousEmployees = employeesData.map(item => ({ ...item }));
  const previousInvitations = JSON.parse(JSON.stringify(employeeInvitationsData || {}));
  const previousSchedules = JSON.parse(JSON.stringify(employeeSchedulesData || {}));
  const previousPinHashes = JSON.parse(JSON.stringify(employeePinHashesData || {}));
  let previousState = {};
  try { previousState = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}") || {}; } catch (error) {}
  const previousSessions = previousState.employeePadSessionsByEmployee;
  const previousAggregate = employeePadSessionsData;

  employeesData = [];
  employeeInvitationsData = {};
  employeeSchedulesData = {};
  employeePinHashesData = {};
  employeeScheduleExpandedId = null;
  employeePadSessionsData = {
    employee: null,
    activeTables: [],
    completedOrders: [],
    updatedAt: new Date().toISOString()
  };
  previousState.employeePadSessionsByEmployee = {};
  localStorage.setItem(STORAGE_KEY, JSON.stringify(previousState));
  saveData();
  renderEmployees();

  const synced = await flushEmployeeAdminChanges();
  if (!synced) {
    employeesData = previousEmployees;
    employeeInvitationsData = previousInvitations;
    employeeSchedulesData = previousSchedules;
    employeePinHashesData = previousPinHashes;
    employeePadSessionsData = previousAggregate;
    try {
      const restored = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}") || {};
      restored.employeePadSessionsByEmployee = previousSessions || {};
      localStorage.setItem(STORAGE_KEY, JSON.stringify(restored));
    } catch (error) {}
    saveData();
    renderEmployees();
    alert("La suppression n’a pas été confirmée dans le cloud. Les liens ont été conservés.");
    return;
  }
  renderEmployees();
  const status = el("employeeInviteStatus");
  if (status) status.textContent = "Tous les liens d’invitation ont été supprimés. Les anciens liens sont révoqués.";
}

const EMPLOYEE_SCHEDULE_DAY_NAMES = ["Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi", "Dimanche"];

function createEmptyEmployeeSchedule() {
  return {
    days: EMPLOYEE_SCHEDULE_DAY_NAMES.map(() => ({
      slots: [{ start: "", end: "" }, { start: "", end: "" }]
    })),
    updatedAt: ""
  };
}

function normalizeEmployeeSchedule(schedule) {
  const sourceDays = Array.isArray(schedule?.days) ? schedule.days : [];
  return {
    days: EMPLOYEE_SCHEDULE_DAY_NAMES.map((_, dayIndex) => {
      const sourceSlots = Array.isArray(sourceDays[dayIndex]?.slots) ? sourceDays[dayIndex].slots : [];
      return {
        slots: [0, 1].map(slotIndex => {
          const slot = sourceSlots[slotIndex] || {};
          return {
            start: /^([01]\d|2[0-3]):[0-5]\d$/.test(String(slot.start || "")) ? String(slot.start) : "",
            end: /^([01]\d|2[0-3]):[0-5]\d$/.test(String(slot.end || "")) ? String(slot.end) : ""
          };
        })
      };
    }),
    updatedAt: String(schedule?.updatedAt || "")
  };
}

function employeeScheduleShiftMinutes(slot) {
  const start = String(slot?.start || "");
  const end = String(slot?.end || "");
  if (!start || !end || !/^([01]\d|2[0-3]):[0-5]\d$/.test(start) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(end)) return 0;
  const startMinutes = Number(start.slice(0, 2)) * 60 + Number(start.slice(3, 5));
  const endMinutes = Number(end.slice(0, 2)) * 60 + Number(end.slice(3, 5));
  let duration = endMinutes - startMinutes;
  if (duration <= 0) duration += 24 * 60;
  return duration;
}

function employeeScheduleDayMinutes(day) {
  return (day?.slots || []).reduce((total, slot) => total + employeeScheduleShiftMinutes(slot), 0);
}

function employeeScheduleWeekMinutes(schedule) {
  const normalized = normalizeEmployeeSchedule(schedule);
  return normalized.days.reduce((total, day) => total + employeeScheduleDayMinutes(day), 0);
}

function formatEmployeeScheduleDuration(totalMinutes) {
  const minutes = Math.max(0, Math.round(Number(totalMinutes) || 0));
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? hours + " h " + String(rest).padStart(2, "0") : hours + " h";
}

function validateEmployeeSchedule(schedule) {
  const normalized = normalizeEmployeeSchedule(schedule);
  for (let dayIndex = 0; dayIndex < normalized.days.length; dayIndex++) {
    for (let slotIndex = 0; slotIndex < 2; slotIndex++) {
      const slot = normalized.days[dayIndex].slots[slotIndex];
      const hasStart = Boolean(slot.start);
      const hasEnd = Boolean(slot.end);
      if (hasStart !== hasEnd) {
        return "Complète le début et la fin de chaque créneau (" + EMPLOYEE_SCHEDULE_DAY_NAMES[dayIndex] + ").";
      }
      if (!hasStart) continue;
      if (slot.start === slot.end) {
        return "Le début et la fin d’un créneau doivent être différents (" + EMPLOYEE_SCHEDULE_DAY_NAMES[dayIndex] + ").";
      }
      if (employeeScheduleShiftMinutes(slot) > 16 * 60) {
        return "Un créneau ne peut pas dépasser 16 heures (" + EMPLOYEE_SCHEDULE_DAY_NAMES[dayIndex] + ").";
      }
    }
  }
  return "";
}

async function saveEmployeeWeeklySchedule(inviteId, draft, button) {
  const validationError = validateEmployeeSchedule(draft);
  if (validationError) {
    alert(validationError);
    return false;
  }
  const normalized = normalizeEmployeeSchedule(draft);
  normalized.updatedAt = new Date().toISOString();
  const previous = Object.prototype.hasOwnProperty.call(employeeSchedulesData || {}, inviteId)
    ? JSON.parse(JSON.stringify(employeeSchedulesData[inviteId]))
    : null;
  employeeSchedulesData[inviteId] = normalized;
  if (button) {
    button.disabled = true;
    button.textContent = "Enregistrement…";
  }
  saveData();
  const synced = await flushEmployeeAdminChanges();
  if (!synced) {
    if (previous) employeeSchedulesData[inviteId] = previous;
    else delete employeeSchedulesData[inviteId];
    saveData();
    renderEmployees();
    alert("Le planning n’a pas été confirmé dans le cloud. Les horaires précédents ont été conservés.");
    return false;
  }
  employeeScheduleExpandedId = inviteId;
  renderEmployees();
  const employee = employeesData.find(item => item.id === inviteId);
  const name = employee ? [employee.firstName, employee.lastName].filter(Boolean).join(" ") : "l’employé";
  const status = el("employeeInviteStatus");
  if (status) status.textContent = "Planning enregistré pour " + name + " · " + formatEmployeeScheduleDuration(employeeScheduleWeekMinutes(normalized)) + " par semaine.";
  return true;
}

// Pont d’actions limité pour ATLAS Intelligence : réutilise validation et synchronisation cloud.
window.AtlasIntelligenceActions = window.AtlasIntelligenceActions || {};
window.AtlasIntelligenceActions.applyEmployeeSchedule = async function(employeeId, days) {
  const employee = employeesData.find(item => String(item.id) === String(employeeId));
  if (!employee) throw new Error("Cet employé n’existe plus dans l’établissement.");
  if (!Array.isArray(days) || days.length !== 7) throw new Error("Le planning doit contenir les sept jours.");
  const draft = { days: days.map(day => ({ slots: (Array.isArray(day?.slots) ? day.slots : []).map(slot => ({ start: String(slot?.start || ""), end: String(slot?.end || "") })) })) };
  const validationError = validateEmployeeSchedule(draft);
  if (validationError) throw new Error(validationError);
  const didSave = await saveEmployeeWeeklySchedule(employeeId, draft, null);
  if (didSave !== true) throw new Error("ATLAS n’a pas confirmé la synchronisation cloud. Aucun succès ne peut être annoncé.");
  const saved = normalizeEmployeeSchedule(employeeSchedulesData[employeeId]);
  return { employeeName: [employee.firstName, employee.lastName].filter(Boolean).join(" "), totalMinutes: employeeScheduleWeekMinutes(saved) };
};
window.AtlasIntelligenceActions = window.AtlasIntelligenceActions || {};
window.AtlasIntelligenceActions.applyStockAdjustment = async function(productId, nextQuantity, expectedCurrent) {
  const product = stockProductsData.find(item => String(item.id) === String(productId));
  if (!product) throw new Error("Ce produit n’existe plus dans les stocks.");
  const quantity = Number(nextQuantity); if (!Number.isFinite(quantity) || quantity < 0) throw new Error("Quantité finale invalide.");
  const previous = Number(product.quantity) || 0;
  if (Number.isFinite(Number(expectedCurrent)) && previous !== Number(expectedCurrent)) throw new Error("Le stock a changé depuis la proposition. Demande à ATLAS de recalculer la quantité.");
  product.quantity = Number(quantity.toFixed(3)); saveData("ajustement");
  if (!window.AtlasCloud?.isReady() || !(await window.AtlasCloud.flush())) { product.quantity = previous; saveData(); if(window.AtlasCloud?.isReady()) await window.AtlasCloud.flush(); throw new Error("La synchronisation cloud a échoué. L’ancienne quantité a été restaurée."); }
  renderStock(); return { productName: product.name, quantity: product.quantity, unit: product.unit || "unité" };
};
window.AtlasIntelligenceActions.getStockDeliveryProducts = function() {
  return stockProductsData.map(item => ({id:String(item.id),name:String(item.name||""),quantity:Number(item.quantity)||0,unit:String(item.unit||"unité")}));
};
window.AtlasIntelligenceActions.applyStockDelivery = async function(proposal) {
  if(!proposal||!Array.isArray(proposal.lines)||!proposal.lines.length)throw new Error("Bon de livraison vide.");
  const changes=[];
  for(const line of proposal.lines){
    const product=stockProductsData.find(item=>String(item.id)===String(line.stockProductId));
    const packages=Number(line.packages),units=Number(line.unitsPerPackage),total=Number(line.totalUnits);
    if(!product||!Number.isInteger(packages)||packages<=0||!Number.isInteger(units)||units<=0||!Number.isFinite(total)||total!==packages*units||total<=0)throw new Error("Une ligne est incertaine ou le calcul du conditionnement est invalide. Aucun stock n’a été modifié.");
    if(String(product.unit||"unité").toLocaleLowerCase("fr-FR")!==String(line.unit||"unité").toLocaleLowerCase("fr-FR"))throw new Error("L’unité du bon ne correspond pas à celle du stock pour "+product.name+". Aucun stock n’a été modifié.");
    changes.push({product,previous:Number(product.quantity)||0,added:total,next:Number(((Number(product.quantity)||0)+total).toFixed(3)),name:product.name,unit:product.unit||"unité"});
  }
  const combined=new Map();for(const change of changes){const old=combined.get(change.product.id);if(old){old.added+=change.added;old.next=Number((old.previous+old.added).toFixed(3));}else combined.set(change.product.id,{...change});}
  const finalChanges=[...combined.values()];
  finalChanges.forEach(change=>{change.product.quantity=change.next;change.product.updatedAt=new Date().toISOString();});
  saveData("livraison");
  if(!window.AtlasCloud?.isReady()||!(await window.AtlasCloud.flush())){
    finalChanges.forEach(change=>{change.product.quantity=change.previous;});saveData();if(window.AtlasCloud?.isReady())await window.AtlasCloud.flush();
    throw new Error("La synchronisation cloud a échoué. Les anciennes quantités ont été restaurées.");
  }
  renderStock();
  return {lines:finalChanges.map(change=>({name:change.name,added:change.added,quantity:change.next,unit:change.unit}))};
};
window.AtlasIntelligenceActions.createStockProducts = async function(proposal) {
  const category = stockCategoriesData.find(item => String(item.id) === String(proposal?.categoryId));
  if (!category) throw new Error("La catégorie demandée n’existe plus dans les stocks.");
  if (!Array.isArray(proposal.products) || !proposal.products.length) throw new Error("Aucun produit à créer.");
  const seen = new Set(stockProductsData.filter(item => String(item.categoryId) === String(category.id)).map(item => String(item.name || "").trim().toLocaleLowerCase("fr-FR")));
  const normalized = proposal.products.map(item => ({
    name: String(item.name || "").trim(),
    price: Number(item.price ?? 0),
    quantity: Number(item.quantity),
    unit: String(item.unit || "unité").trim() || "unité"
  }));
  if (normalized.some(item => !item.name || item.name.length > 100 || !Number.isFinite(item.price) || item.price < 0 || !Number.isFinite(item.quantity) || item.quantity < 0 || !item.unit || item.unit.length > 30)) throw new Error("Un des produits contient un nom, prix, stock ou unité invalide.");
  const duplicates = normalized.filter((item,index) => seen.has(item.name.toLocaleLowerCase("fr-FR")) || normalized.findIndex(other => other.name.toLocaleLowerCase("fr-FR") === item.name.toLocaleLowerCase("fr-FR")) !== index);
  if (duplicates.length) throw new Error("Produit déjà présent dans la catégorie : " + duplicates.map(item => item.name).join(", ") + ". Aucun produit n’a été créé.");
  const created = normalized.map(item => ({
    id: makeId(), categoryId: category.id, name: item.name, price: item.price, quantity: item.quantity, unit: item.unit,
    categoryOptionGroupIds: [...(category.optionGroupIds || [])], updatedAt: new Date().toISOString()
  }));
  stockProductsData.push(...created); saveData();
  if (!window.AtlasCloud?.isReady() || !(await window.AtlasCloud.flush())) {
    const ids = new Set(created.map(item => item.id)); stockProductsData = stockProductsData.filter(item => !ids.has(item.id)); saveData();
    if (window.AtlasCloud?.isReady()) await window.AtlasCloud.flush();
    throw new Error("La synchronisation cloud a échoué. Les nouveaux produits ont été annulés.");
  }
  renderStock();
  return { categoryName: category.name, products: created.map(item => ({name:item.name,quantity:item.quantity,unit:item.unit})) };
};
window.AtlasIntelligenceActions.createStockMenu = async function(proposal) {
  if (!proposal || !Array.isArray(proposal.steps) || !proposal.steps.length) throw new Error("Menu incomplet.");
  for (const step of proposal.steps) {
    if (step.productId && !stockProductsData.some(p => String(p.id) === String(step.productId))) throw new Error("Un article du menu n’existe plus.");
    if (step.categoryId && !stockCategoriesData.some(c => String(c.id) === String(step.categoryId))) throw new Error("Une sous-catégorie du menu n’existe plus.");
  }
  const menu = { id: "menu-" + makeId(), name: String(proposal.name).trim(), price: Number(proposal.price), description: String(proposal.description || ""), active: true, availability: proposal.availability || { enabled: false, days: [] }, updatedAt: new Date().toISOString(), steps: proposal.steps.map(step => ({ id: "step-" + makeId(), name: step.name, min: Number(step.min), max: Number(step.max), products: step.products.map(entry => ({ ...(entry.productId ? { productId: entry.productId } : { categoryId: entry.categoryId }), included: entry.included !== false, supplement: entry.included !== false ? 0 : Number(entry.supplement) || 0 })) })) };
  if (!menu.name || !Number.isFinite(menu.price) || menu.price < 0) throw new Error("Nom ou prix du menu invalide.");
  stockMenusData.push(menu); saveData();
  if (!window.AtlasCloud?.isReady() || !(await window.AtlasCloud.flush())) { stockMenusData = stockMenusData.filter(item => item.id !== menu.id); saveData(); if(window.AtlasCloud?.isReady()) await window.AtlasCloud.flush(); throw new Error("La synchronisation cloud a échoué. Le menu n’a pas été conservé."); }
  renderStock();
  return { name: menu.name, price: menu.price, steps: menu.steps.length };
};
function createEmployeeScheduleEditor(employee) {
  const normalized = normalizeEmployeeSchedule(employeeSchedulesData[employee.id]);
  const draft = JSON.parse(JSON.stringify(normalized));
  const detailRow = document.createElement("tr");
  detailRow.className = "employee-schedule-detail-row";
  const detailCell = document.createElement("td");
  detailCell.colSpan = 6;
  const panel = document.createElement("div");
  panel.className = "employee-schedule-editor";
  const heading = document.createElement("div");
  heading.className = "employee-schedule-editor-heading";
  const headingText = document.createElement("div");
  const name = [employee.firstName, employee.lastName].filter(Boolean).join(" ") || "Employé";
  const title = document.createElement("h3");
  title.textContent = "Planning hebdomadaire · " + name;
  const description = document.createElement("p");
  description.textContent = "Horaires récurrents chaque semaine. Ajoute un deuxième créneau pour les journées avec coupure.";
  headingText.append(title, description);
  const weeklyTotal = document.createElement("strong");
  weeklyTotal.className = "employee-schedule-week-total";
  weeklyTotal.textContent = "Total : " + formatEmployeeScheduleDuration(employeeScheduleWeekMinutes(draft));
  heading.append(headingText, weeklyTotal);
  const daysHost = document.createElement("div");
  daysHost.className = "employee-schedule-days";
  const dayTotalNodes = [];
  const updateTotals = () => {
    draft.days.forEach((day, index) => {
      dayTotalNodes[index].textContent = formatEmployeeScheduleDuration(employeeScheduleDayMinutes(day));
    });
    weeklyTotal.textContent = "Total : " + formatEmployeeScheduleDuration(employeeScheduleWeekMinutes(draft));
  };

  EMPLOYEE_SCHEDULE_DAY_NAMES.forEach((dayName, dayIndex) => {
    const dayCard = document.createElement("section");
    dayCard.className = "employee-schedule-day";
    const dayHeading = document.createElement("div");
    dayHeading.className = "employee-schedule-day-heading";
    const dayTitle = document.createElement("strong");
    dayTitle.textContent = dayName;
    const dayTotal = document.createElement("span");
    dayTotal.textContent = formatEmployeeScheduleDuration(employeeScheduleDayMinutes(draft.days[dayIndex]));
    dayTotalNodes.push(dayTotal);
    dayHeading.append(dayTitle, dayTotal);
    const timeGrid = document.createElement("div");
    timeGrid.className = "employee-schedule-time-grid";
    const labels = ["Début 1", "Fin 1", "Début 2", "Fin 2"];
    labels.forEach((label, index) => {
      const slotIndex = Math.floor(index / 2);
      const field = index % 2 === 0 ? "start" : "end";
      const fieldLabel = document.createElement("label");
      fieldLabel.textContent = label;
      const input = document.createElement("input");
      input.type = "time";
      input.step = "60";
      input.value = draft.days[dayIndex].slots[slotIndex][field];
      input.setAttribute("aria-label", dayName + " " + label.toLocaleLowerCase("fr-FR"));
      input.addEventListener("input", () => {
        draft.days[dayIndex].slots[slotIndex][field] = input.value;
        updateTotals();
      });
      fieldLabel.appendChild(input);
      timeGrid.appendChild(fieldLabel);
    });
    dayCard.append(dayHeading, timeGrid);
    daysHost.appendChild(dayCard);
  });

  const actions = document.createElement("div");
  actions.className = "employee-schedule-editor-actions";
  const saveButton = document.createElement("button");
  saveButton.type = "button";
  saveButton.className = "primary";
  saveButton.textContent = "Enregistrer le planning";
  saveButton.addEventListener("click", () => saveEmployeeWeeklySchedule(employee.id, draft, saveButton));
  const closeButton = document.createElement("button");
  closeButton.type = "button";
  closeButton.className = "secondary-button";
  closeButton.textContent = "Fermer";
  closeButton.addEventListener("click", () => {
    employeeScheduleExpandedId = null;
    renderEmployees();
  });
  actions.append(saveButton, closeButton);
  panel.append(heading, daysHost, actions);
  detailCell.appendChild(panel);
  detailRow.appendChild(detailCell);
  return detailRow;
}

// ==========================================
 // POINTEUSE ET TEMPS DE TRAVAIL
 // ==========================================
function pointageWeekBounds(){
  const today=new Date();
  const start=new Date(today.getFullYear(),today.getMonth(),today.getDate());
  start.setDate(start.getDate()-(start.getDay()+6)%7);
  const end=new Date(start);
  end.setDate(end.getDate()+7);
  return {start,end};
}
function pointageMinutesForEmployee(employeeId,bounds=pointageWeekBounds()){
  const now=Date.now();
  return (Array.isArray(employeeTimeEntriesData)?employeeTimeEntriesData:[]).reduce((total,entry)=>{
    if(!entry||String(entry.employeeId)!==String(employeeId)||!entry.startedAt)return total;
    const start=new Date(entry.startedAt).getTime();
    const end=entry.endedAt?new Date(entry.endedAt).getTime():now;
    if(!Number.isFinite(start)||!Number.isFinite(end)||end<=start)return total;
    const clippedStart=Math.max(start,bounds.start.getTime());
    const clippedEnd=Math.min(end,bounds.end.getTime(),now);
    return total+Math.max(0,Math.floor((clippedEnd-clippedStart)/60000));
  },0);
}
function formatPointageDuration(minutes){
  const value=Math.max(0,Math.floor(Number(minutes)||0));
  return Math.floor(value/60)+" h "+String(value%60).padStart(2,"0");
}
function formatPointageElapsed(startedAt){
  const start=new Date(startedAt).getTime();
  const minutes=Number.isFinite(start)?Math.max(0,Math.floor((Date.now()-start)/60000)):0;
  return String(Math.floor(minutes/60)).padStart(2,"0")+":"+String(minutes%60).padStart(2,"0");
}
function pointageEmployeeName(employee){
  return [employee?.firstName,employee?.lastName].filter(Boolean).join(" ")||"Employé";
}
function renderPointage(){
  const list=el("pointageEmployeeList");
  const activeHost=el("pointageActiveList");
  if(!list||!activeHost)return;
  const bounds=pointageWeekBounds();
  const endLabel=new Date(bounds.end.getTime()-1);
  const formatDate=date=>date.toLocaleDateString("fr-FR",{day:"2-digit",month:"2-digit"});
  if(el("pointageWeekLabel"))el("pointageWeekLabel").textContent=formatDate(bounds.start)+" – "+formatDate(endLabel);
  list.innerHTML="";
  const people=employeesData.slice().sort((a,b)=>pointageEmployeeName(a).localeCompare(pointageEmployeeName(b),"fr"));
  if(!people.length){list.textContent="Aucun employé enregistré."; }
  people.forEach(employee=>{
    const row=document.createElement("article");
    row.className="pointage-employee-row";
    const identity=document.createElement("div");
    identity.className="pointage-employee-identity";
    const name=document.createElement("strong");
    name.textContent=pointageEmployeeName(employee);
    const role=document.createElement("small");
    role.textContent=employee.role||"Équipe";
    identity.append(name,role);
    const theoretical=employeeScheduleWeekMinutes(employeeSchedulesData[employee.id]);
    const actual=pointageMinutesForEmployee(employee.id,bounds);
    const stats=document.createElement("div");
    stats.className="pointage-employee-stats";
    const planned=document.createElement("span");
    planned.innerHTML="<small>Prévu</small><strong>"+formatPointageDuration(theoretical)+"</strong>";
    const worked=document.createElement("span");
    worked.innerHTML="<small>Pointé</small><strong>"+formatPointageDuration(actual)+"</strong>";
    const difference=document.createElement("span");
    difference.className="pointage-difference "+(actual>=theoretical?"is-positive":"is-negative");
    const delta=actual-theoretical;
    difference.textContent=(delta>0?"+":delta<0?"−":"")+formatPointageDuration(Math.abs(delta));
    stats.append(planned,worked,difference);
    const exportControls=document.createElement("div");
    exportControls.className="pointage-export-controls";
    const periodSelect=document.createElement("select");
    periodSelect.className="pointage-period-select";
    periodSelect.setAttribute("aria-label","Période PDF de "+pointageEmployeeName(employee));
    populatePointagePeriodSelect(periodSelect);
    const exportButton=document.createElement("button");
    exportButton.type="button";
    exportButton.className="small-button pointage-pdf-button";
    exportButton.textContent="Télécharger";
    exportButton.addEventListener("click",()=>downloadPointagePdf(employee.id,periodSelect.value));
    exportControls.append(periodSelect,exportButton);
    row.append(identity,stats,exportControls);
    list.appendChild(row);
  });
  const exportAllPeriod=el("pointageExportAllPeriod");
  if(exportAllPeriod)populatePointagePeriodSelect(exportAllPeriod);
  const exportAll=el("pointageExportAll");
  if(exportAll)exportAll.onclick=()=>downloadPointagePdf(null,exportAllPeriod?.value||"current");
  const resetButton=el("pointageReset");
  if(resetButton)resetButton.onclick=resetPointagePeriod;
  activeHost.innerHTML="";
  const active=(employeeTimeEntriesData||[]).filter(entry=>entry&&!entry.endedAt);
  if(!active.length){activeHost.textContent="Aucun collaborateur actuellement pointé.";return;}
  active.forEach(entry=>{
    const employee=people.find(person=>String(person.id)===String(entry.employeeId));
    const row=document.createElement("div");
    row.className="pointage-active-row";
    const identity=document.createElement("div");
    const name=document.createElement("strong");
    name.textContent=pointageEmployeeName(employee);
    const since=document.createElement("small");
    since.textContent="Arrivée à "+new Date(entry.startedAt).toLocaleTimeString("fr-FR",{hour:"2-digit",minute:"2-digit"});
    identity.append(name,since);
    const timer=document.createElement("strong");
    timer.className="pointage-live-timer";
    timer.textContent=formatPointageElapsed(entry.startedAt);
    row.append(identity,timer);
    activeHost.appendChild(row);
  });
}
function pointageEntryMinutes(entry,now=Date.now()){
  const start=new Date(entry?.startedAt||"").getTime(),end=entry?.endedAt?new Date(entry.endedAt).getTime():now;
  return Number.isFinite(start)&&Number.isFinite(end)&&end>start?Math.floor((end-start)/60000):0;
}
function pointageCurrentPeriodLabel(){
  const start=employeeTimePeriodStartedAtData||(employeeTimeEntriesData[0]?.startedAt)||new Date().toISOString();
  return "Actuelle · depuis le "+new Date(start).toLocaleDateString("fr-FR");
}
function getPointagePeriod(periodId){
  if(!periodId||periodId==="current")return {id:"current",label:pointageCurrentPeriodLabel(),entries:employeeTimeEntriesData||[]};
  return (employeeTimePeriodsData||[]).find(period=>String(period.id)===String(periodId))||null;
}
function populatePointagePeriodSelect(select){
  if(!select)return;const previous=select.value||"current";select.innerHTML="";
  const current=document.createElement("option");current.value="current";current.textContent=pointageCurrentPeriodLabel();select.appendChild(current);
  (employeeTimePeriodsData||[]).slice().reverse().forEach(period=>{const option=document.createElement("option");option.value=String(period.id);option.textContent=period.label||"Période clôturée";select.appendChild(option);});
  select.value=[...select.options].some(option=>option.value===previous)?previous:"current";
}
function resetPointagePeriod(){
  const activeEntries=(employeeTimeEntriesData||[]).filter(entry=>entry&&!entry.endedAt);
  if(activeEntries.length){alert("Impossible de clôturer la période : au moins un employé est encore pointé. Enregistre d'abord tous les départs.");return;}
  if(!confirm("Clôturer la période actuelle et remettre les compteurs à zéro ? Les anciens pointages seront conservés dans les périodes archivées."))return;
  const now=new Date().toISOString(),entries=JSON.parse(JSON.stringify(employeeTimeEntriesData||[]));
  const periodStart=employeeTimePeriodStartedAtData||(entries[0]?.startedAt)||now;
  employeeTimePeriodsData=Array.isArray(employeeTimePeriodsData)?employeeTimePeriodsData:[];
  employeeTimePeriodsData.push({id:"pointage-period-"+makeId(),startedAt:periodStart,endedAt:now,label:new Date(periodStart).toLocaleDateString("fr-FR")+" au "+new Date(now).toLocaleDateString("fr-FR"),entries});
  employeeTimeEntriesData=[];employeeTimePeriodStartedAtData=now;saveData();renderPointage();
  const status=el("pointageStatus");if(status)status.textContent="Période clôturée. Les compteurs sont repartis à zéro et l'ancien relevé est archivé.";
}
function downloadPointagePdf(employeeId=null,periodId="current"){
  const JsPDF=window.jspdf?.jsPDF;if(!JsPDF){alert("Le générateur PDF n'est pas encore chargé. Vérifie ta connexion puis réessaie.");return;}
  const period=getPointagePeriod(periodId);if(!period){alert("Cette période n'existe plus.");return;}
  const people=employeesData.filter(employee=>!employeeId||String(employee.id)===String(employeeId)).sort((a,b)=>pointageEmployeeName(a).localeCompare(pointageEmployeeName(b),"fr"));
  if(!people.length){alert("Aucun employé à exporter.");return;}
  const doc=new JsPDF({orientation:"portrait",unit:"mm",format:"a4"}),pageWidth=doc.internal.pageSize.getWidth(),pageHeight=doc.internal.pageSize.getHeight(),margin=14,usable=pageWidth-margin*2,now=Date.now();
  const fmtDate=value=>new Date(value).toLocaleDateString("fr-FR",{weekday:"long",day:"2-digit",month:"2-digit",year:"2-digit"});
  const fmtTime=value=>new Date(value).toLocaleTimeString("fr-FR",{hour:"2-digit",minute:"2-digit"});
  let y=18;doc.setFont("helvetica","bold");doc.setFontSize(18);doc.text(employeeId?"Rapport de pointage":"Pointage - tout le personnel",margin,y);
  y+=8;doc.setFont("helvetica","normal");doc.setFontSize(10);doc.text(period.label||"Période actuelle",margin,y);y+=6;doc.setFontSize(9);doc.text("Généré le "+new Date(now).toLocaleString("fr-FR"),margin,y);y+=10;
  const columns=[margin,margin+42,margin+80,margin+118],headers=["Jour / date","Arrivée","Départ","Durée"];
  const drawHeader=()=>{doc.setFillColor(238,242,246);doc.rect(margin,y-5,usable,8,"F");doc.setFont("helvetica","bold");doc.setFontSize(9);headers.forEach((v,i)=>doc.text(v,columns[i]+2,y));y+=8;doc.setFont("helvetica","normal");};
  const ensureSpace=height=>{if(y+height>pageHeight-17){doc.addPage();y=18;return true;}return false;};
  let grandTotal=0;
  people.forEach((employee,index)=>{
    const entries=(period.entries||[]).filter(entry=>entry&&String(entry.employeeId)===String(employee.id)).sort((a,b)=>new Date(a.startedAt)-new Date(b.startedAt));
    const total=entries.reduce((sum,entry)=>sum+pointageEntryMinutes(entry,now),0);grandTotal+=total;ensureSpace(25);if(index>0&&y>20)y+=7;
    doc.setFont("helvetica","bold");doc.setFontSize(13);doc.text(pointageEmployeeName(employee),margin,y);y+=5;doc.setFont("helvetica","normal");doc.setFontSize(9);doc.text((employee.role||"Équipe")+" - "+entries.length+" session(s)",margin,y);y+=7;drawHeader();
    if(!entries.length){doc.setFontSize(9);doc.text("Aucun pointage enregistré",margin+2,y);y+=8;}
    else entries.forEach(entry=>{if(ensureSpace(10))drawHeader();const values=[fmtDate(entry.startedAt),fmtTime(entry.startedAt),entry.endedAt?fmtTime(entry.endedAt):"En cours",formatPointageDuration(pointageEntryMinutes(entry,now))];doc.setFontSize(9);values.forEach((value,i)=>doc.text(String(value),columns[i]+2,y));doc.setDrawColor(220,225,230);doc.line(margin,y+2,pageWidth-margin,y+2);y+=8;});
    ensureSpace(12);doc.setFont("helvetica","bold");doc.setFontSize(10);doc.text("Total effectué : "+formatPointageDuration(total),pageWidth-margin,y,{align:"right"});y+=9;
  });
  if(people.length>1){ensureSpace(14);doc.setFont("helvetica","bold");doc.setFontSize(12);doc.text("Total cumulé du personnel : "+formatPointageDuration(grandTotal),pageWidth-margin,y,{align:"right"});}
  const clean=value=>String(value||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/[^a-zA-Z0-9_-]+/g,"_").replace(/^_+|_+$/g,"");
  doc.save("pointage_"+(employeeId?(clean(pointageEmployeeName(people[0]))||"employe"):"tout_le_personnel")+"_"+(period.id==="current"?"actuel":clean(period.label)||"archive")+".pdf");
}

async function copyKdsLink(station){
  if(!productionScreensData.some(screen=>String(screen.id)===String(station)))return;
  const screen=productionScreensData.find(item=>String(item.id)===String(station));
  const link=new URL("kds.html?station="+encodeURIComponent(station),window.location.href).href;
  try{
    if(navigator.clipboard&&window.isSecureContext) await navigator.clipboard.writeText(link);
    else {
      const field=document.createElement("textarea");field.value=link;field.style.position="fixed";field.style.opacity="0";
      document.body.appendChild(field);field.select();const copied=document.execCommand("copy");field.remove();
      if(!copied)throw new Error("copy unavailable");
    }
    alert("Lien de l’écran "+screen.name+" copié.");
  }catch(error){window.prompt("Copie ce lien pour l’écran "+screen.name+" :",link);}
}

async function copyPointageKioskLink(){
  const restaurantId=String(window.AtlasCloud?.getContext?.()?.restaurantId||"");
  if(!restaurantId){alert("Impossible de récupérer le restaurant connecté. Actualise Atlas puis réessaie.");return;}
  const linkUrl=new URL("pointeuse.html",window.location.href);
  linkUrl.searchParams.set("build","3");
  linkUrl.searchParams.set("restaurant",restaurantId);
  const link=linkUrl.href;
  try{
    if(navigator.clipboard&&window.isSecureContext) await navigator.clipboard.writeText(link);
    else {
      const field=document.createElement("textarea");field.value=link;field.style.position="fixed";field.style.opacity="0";
      document.body.appendChild(field);field.select();const copied=document.execCommand("copy");field.remove();
      if(!copied)throw new Error("copy unavailable");
    }
    alert("Lien de la pointeuse autonome copié. Tu peux l'ouvrir sur la tablette.");
  }catch(error){window.prompt("Copie ce lien pour la tablette :",link);}
}

async function hashPointagePin(pin){
  const bytes=new TextEncoder().encode(pin);
  if(window.crypto?.subtle){
    const digest=await window.crypto.subtle.digest("SHA-256",bytes);
    return Array.from(new Uint8Array(digest)).map(value=>value.toString(16).padStart(2,"0")).join("");
  }
  let hash=2166136261;
  for(let i=0;i<pin.length;i++){hash^=pin.charCodeAt(i);hash=Math.imul(hash,16777619);}
  return "demo-"+(hash>>>0).toString(16);
}
async function refreshPointageKioskStatus(){
  const params=new URLSearchParams(window.location.search);
  const restaurantId=String(params.get("restaurant")||"");
  const status=el("pointageStatus");
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(restaurantId)){
    if(status)status.textContent="Lien de pointeuse invalide. Demande un nouveau lien à l'administration.";
    return false;
  }
  try{
    const response=await fetch("https://tlvnwsttxpqevxuhjtlm.supabase.co/functions/v1/employee-pad-sync",{
      method:"POST",
      headers:{"Content-Type":"application/json","apikey":"sb_publishable_eOtXEoW3qa0M0wniO_wkHg_cKiJjDPV"},
      body:JSON.stringify({action:"pointage-status",restaurantId})
    });
    const result=await response.json().catch(()=>({}));
    if(!response.ok||result.ok!==true)throw new Error(result.error||"Impossible de charger les pointages.");
    employeesData=Array.isArray(result.employees)?result.employees:[];
    employeeTimeEntriesData=Array.isArray(result.entries)?result.entries:[];
    employeeTimePeriodStartedAtData=String(result.periodStartedAt||"");
    renderPointage();
    return true;
  }catch(error){
    console.error("Chargement de la pointeuse impossible :",error);
    if(status)status.textContent=error.message||"Connexion au cloud impossible.";
    return false;
  }
}

async function submitPointage(action){
  if(pointageProcessing)return;
  pointageProcessing=true;
  const buttons=[...document.querySelectorAll(".pointage-actions button")];
  const input=el("pointagePin");
  const status=el("pointageStatus");
  buttons.forEach(button=>button.disabled=true);
  try{
    const pin=String(input?.value||"").trim();
    if(!/^\d{4}$/.test(pin)){
      if(status)status.textContent="Saisis un code personnel à 4 chiffres.";
      return;
    }
    const restaurantId=String(new URLSearchParams(window.location.search).get("restaurant")||window.AtlasCloud?.getContext?.()?.restaurantId||"");
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(restaurantId)){
      if(status)status.textContent="Lien de pointeuse invalide. Recopie le lien depuis Atlas Admin.";
      return;
    }
    const response=await fetch("https://tlvnwsttxpqevxuhjtlm.supabase.co/functions/v1/employee-pad-sync",{
      method:"POST",
      headers:{
        "Content-Type":"application/json",
        "apikey":"sb_publishable_eOtXEoW3qa0M0wniO_wkHg_cKiJjDPV"
      },
      body:JSON.stringify({action:"record-pointage",pin,direction:action,restaurantId})
    });
    const result=await response.json().catch(()=>({}));
    if(!response.ok||result.ok!==true){
      if(status)status.textContent=result.error||"Impossible d'enregistrer le pointage. Réessaie.";
      if(input)input.value="";
      return;
    }
    if(input)input.value="";
    if(status)status.textContent=action==="arrival"
      ?"Arrivée enregistrée pour "+result.employeeName+". Synchronisée dans le cloud."
      :"Départ enregistré pour "+result.employeeName+". Synchronisé dans le cloud.";
    if(new URLSearchParams(window.location.search).has("pointeuse")){
      await refreshPointageKioskStatus();
    }else{
      if(window.AtlasCloud?.isReady())await window.AtlasCloud.flush();
      loadData();
      renderEmployees();
      renderPointage();
    }
  }catch(error){
    console.error("Erreur de pointage cloud :",error);
    if(status)status.textContent="Connexion au cloud impossible. Vérifie Internet puis réessaie.";
  }finally{
    pointageProcessing=false;
    buttons.forEach(button=>button.disabled=false);
  }
}

function requestAdminPinForReset() {
  return new Promise(resolve => {
    const modal = el("adminPinResetModal");
    const input = el("adminPinResetInput");
    const error = el("adminPinResetError");
    const confirmButton = el("adminPinResetConfirm");
    const cancelButton = el("adminPinResetCancel");
    if (!modal || !input || !confirmButton || !cancelButton) {
      resolve(null);
      return;
    }
    input.value = "";
    error.textContent = "";
    modal.hidden = false;
    const finish = value => {
      modal.hidden = true;
      input.value = "";
      confirmButton.removeEventListener("click", onConfirm);
      cancelButton.removeEventListener("click", onCancel);
      input.removeEventListener("keydown", onKeyDown);
      resolve(value);
    };
    const onCancel = () => finish(null);
    const onConfirm = () => {
      const pin = input.value.trim();
      if (!/^\d{6}$/.test(pin)) {
        error.textContent = "Le code administrateur doit contenir exactement 6 chiffres.";
        input.focus();
        return;
      }
      finish(pin);
    };
    const onKeyDown = event => {
      if (event.key === "Enter") { event.preventDefault(); onConfirm(); }
      if (event.key === "Escape") { event.preventDefault(); onCancel(); }
    };
    confirmButton.addEventListener("click", onConfirm);
    cancelButton.addEventListener("click", onCancel);
    input.addEventListener("keydown", onKeyDown);
    requestAnimationFrame(() => { input.focus(); input.click(); });
  });
}

async function resetEmployeePin(inviteId) {
  const employee = employeesData.find(item => item.id === inviteId);
  if (!employee || employee.mode !== "cloud") return;
  if (!confirm("Réinitialiser le PIN de " + employee.firstName + " " + employee.lastName + " ?\\n\\nSon ancien PIN sera invalidé. Son compte, sa photo, son planning et son lien PAD seront conservés.")) return;
  const adminPin = await requestAdminPinForReset();
  if (adminPin === null) return;
  try {
    const cloud = window.AtlasCloud;
    if (!cloud) throw new Error("Le service cloud Atlas est indisponible.");
    const connection = cloud.isReady() ? {ready:true} : await cloud.initialize();
    if (!connection?.ready) throw new Error("Connecte-toi à Atlas Admin puis réessaie.");
    const adminPinHash = await hashManagerPin(adminPin);
    if (!adminPinHash) throw new Error("Impossible de sécuriser le code administrateur.");
    await cloud.requestEmployeePinReset(inviteId, adminPinHash);
    delete employeePinHashesData[inviteId];
    try {
      const local = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
      if (local.employeePinHashes) delete local.employeePinHashes[inviteId];
      localStorage.setItem(STORAGE_KEY, JSON.stringify(local));
    } catch (storageError) { console.warn("Nettoyage du PIN local impossible :", storageError); }
    alert("PIN réinitialisé. " + employee.firstName + " retrouvera l’écran de création d’un nouveau PIN à sa prochaine synchronisation. Toutes ses autres données sont conservées.");
    renderEmployees();
  } catch (error) {
    alert(error.message || "La réinitialisation du PIN a échoué.");
  }
}

function renderEmployees() {
  const host = el("employeeList");
  if (!host) return;
  Object.entries(employeeInvitationsData || {}).forEach(([inviteId, invitation]) => {
    if (!employeesData.some(item => item.id === inviteId) && invitation?.employee) {
      employeesData.push({
        id: inviteId,
        firstName: invitation.employee.firstName || "",
        lastName: invitation.employee.lastName || "",
        role: invitation.employee.role || "équipe",
        email: invitation.employee.email || "",
        restaurantName: invitation.restaurantName || "Le restaurant",
        createdAt: invitation.createdAt || "",
        mode: "cloud",
        accessEnabled: invitation.accessEnabled !== false,
        emailStatus: invitation.employee.email ? "pending" : "not_requested",
        emailSentAt: null,
        emailError: ""
      });
    }
  });
  host.innerHTML = "";
  if (!employeesData.length) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = "Aucun employé enregistré pour le moment.";
    host.appendChild(empty);
    return;
  }

  const table = document.createElement("table");
  table.className = "employee-table";
  const head = document.createElement("thead");
  const headRow = document.createElement("tr");
  ["Prénom et nom", "Poste", "E-mail", "Accès", "Heures / semaine", "Actions"].forEach(label => {
    const cell = document.createElement("th");
    cell.scope = "col";
    cell.textContent = label;
    headRow.appendChild(cell);
  });
  head.appendChild(headRow);
  table.appendChild(head);

  const body = document.createElement("tbody");
  employeesData.forEach(employee => {
    const row = document.createElement("tr");
    const nameCell = document.createElement("td");
    const name = document.createElement("strong");
    name.textContent = [employee.firstName, employee.lastName].filter(Boolean).join(" ");
    nameCell.appendChild(name);

    const roleCell = document.createElement("td");
    roleCell.textContent = employee.role || "—";
    const emailCell = document.createElement("td");
    emailCell.textContent = employee.email || "—";
    if (employee.email) {
      const emailStatus = document.createElement("small");
      emailStatus.className = "employee-email-status";
      if (employee.emailStatus === "sent") {
        emailStatus.textContent = "Invitation envoyée";
      } else if (employee.emailStatus === "sending") {
        emailStatus.textContent = "Envoi en cours…";
      } else if (employee.emailStatus === "failed") {
        emailStatus.textContent = "Échec de l’envoi";
      } else {
        emailStatus.textContent = "E-mail non envoyé";
      }
      emailCell.appendChild(document.createElement("br"));
      emailCell.appendChild(emailStatus);
    }

    const invitation = employeeInvitationsData[employee.id];
    const enabled = invitation
      ? invitation.accessEnabled !== false
      : employee.accessEnabled !== false;
    const accessCell = document.createElement("td");
    const accessStatus = document.createElement("span");
    accessStatus.className = "employee-access-status " + (enabled ? "is-enabled" : "is-disabled");
    accessStatus.textContent = enabled ? "Autorisé" : "Désactivé";
    accessCell.appendChild(accessStatus);

    const weeklyTotalCell = document.createElement("td");
    weeklyTotalCell.className = "employee-schedule-total-cell";
    weeklyTotalCell.textContent = formatEmployeeScheduleDuration(employeeScheduleWeekMinutes(employeeSchedulesData[employee.id]));

    const actionCell = document.createElement("td");
    const scheduleButton = document.createElement("button");
    scheduleButton.type = "button";
    scheduleButton.className = "secondary-button employee-schedule-toggle";
    const scheduleIsOpen = employeeScheduleExpandedId === employee.id;
    scheduleButton.textContent = scheduleIsOpen ? "Fermer planning" : "Planning";
    scheduleButton.setAttribute("aria-expanded", scheduleIsOpen ? "true" : "false");
    scheduleButton.addEventListener("click", () => {
      employeeScheduleExpandedId = scheduleIsOpen ? null : employee.id;
      renderEmployees();
    });
    actionCell.appendChild(scheduleButton);

    const linkButton = document.createElement("button");
    linkButton.type = "button";
    linkButton.className = "secondary-button employee-access-button employee-copy-pad-link";
    const employeeHasPin=Boolean(employeePinHashesData?.[employee.id]);
    linkButton.textContent = employeeHasPin ? "Copier le lien commun PAD" : "Copier le lien de création PIN";
    linkButton.title = employeeHasPin ? "Copier le lien unique utilisé par toute l'équipe pour ouvrir les PAD" : "Copier le lien personnel permettant à cet employé de créer son PIN";
    linkButton.addEventListener("click", () => copySavedEmployeePadLink(employee.id));
    actionCell.appendChild(linkButton);

    if (employee.mode === "cloud") {
      const pinResetButton = document.createElement("button");
      pinResetButton.type = "button";
      pinResetButton.className = "secondary-button employee-access-button";
      pinResetButton.textContent = "PIN oublié";
      pinResetButton.title = "Réinitialiser le PIN après validation du code administrateur";
      pinResetButton.addEventListener("click", () => resetEmployeePin(employee.id));
      actionCell.appendChild(pinResetButton);
    }

    const actionButton = document.createElement("button");
    actionButton.type = "button";
    actionButton.className = enabled ? "secondary-button employee-access-button" : "primary employee-access-button";
    actionButton.textContent = enabled ? "Désactiver" : "Réactiver";
    actionButton.addEventListener("click", () => toggleEmployeeAccess(employee.id));
    actionCell.appendChild(actionButton);
    if (employee.mode === "cloud" && employee.email && employee.emailStatus !== "sent" && employee.emailStatus !== "sending") {
      const resendButton = document.createElement("button");
      resendButton.type = "button";
      resendButton.className = "secondary-button employee-access-button";
      resendButton.textContent = employee.emailStatus === "failed" ? "Réessayer l’e-mail" : "Envoyer l’e-mail";
      resendButton.addEventListener("click", async () => {
        const result = await sendEmployeeInviteEmail(employee.id);
        const status = el("employeeInviteStatus");
        if (status) {
          status.textContent = result.sent
            ? "Invitation envoyée à " + employee.email + "."
            : "Envoi non abouti : " + result.error;
        }
        renderEmployees();
      });
      actionCell.appendChild(resendButton);
    }

    const deleteButton = document.createElement("button");
    deleteButton.type = "button";
    deleteButton.className = "secondary-button employee-delete-button";
    deleteButton.textContent = "Supprimer";
    deleteButton.addEventListener("click", () => deleteEmployeeInvite(employee.id));
    actionCell.appendChild(deleteButton);

    row.append(nameCell, roleCell, emailCell, accessCell, weeklyTotalCell, actionCell);
    body.appendChild(row);
    if (scheduleIsOpen) body.appendChild(createEmployeeScheduleEditor(employee));
  });
  table.appendChild(body);
  host.appendChild(table);
}

// ==========================================
// REINITIALISATION
// ==========================================

async function resetService() {
  const confirmed=confirm(
    "REMETTRE TOUT LE SERVICE À ZÉRO ?\n\n"+
    "Cette opération va supprimer définitivement :\n"+
    "• Toutes les tables ouvertes et leurs brouillons.\n"+
    "• Tous les tickets envoyés au bar et à la cuisine, en attente ou terminés.\n"+
    "• Toutes les commandes, paiements, règlements, pourboires et historiques de service.\n"+
    "• Toutes les sessions et archives de tables des PAD.\n"+
    "• Tous les verrous de tables pour permettre de repartir immédiatement.\n\n"+
    "Les tables redeviendront libres et le chiffre d’affaires du service repartira de zéro.\n\n"+
    "Les réservations, le plan de salle, les capacités, les stocks, les produits, les employés, les plannings et les paramètres seront conservés.\n\n"+
    "ACTION IRRÉVERSIBLE. Continuer ?"
  );
  if(!confirmed)return;
  const cloud=window.AtlasCloud;
  try{
    if(!cloud)throw new Error("Le service cloud Atlas est indisponible.");
    const connection=cloud.isReady()?{ready:true}:await cloud.initialize();
    if(!connection?.ready)throw new Error("Connexion cloud obligatoire : connecte-toi à Atlas Admin puis réessaie.");
  }catch(error){
    alert(error?.message||"Impossible de vérifier la connexion cloud. Aucune réinitialisation effectuée.");
    return;
  }

  const now=new Date().toISOString();
  // Libère les tables sans toucher à leur configuration ni au plan de salle.
  tablesData=tablesData.map(()=>false);
  floorPlanTableStatesData=Object.fromEntries(Object.keys(floorPlanTableStatesData||{}).map(id=>[id,false]));
  getEffectiveTables().forEach(table=>{
    if(floorPlanConfiguredData)floorPlanTableStatesData[table.id]=false;
    else if(Number.isInteger(table.legacyIndex))tablesData[table.legacyIndex]=false;
  });

  // Efface toutes les sources de commandes : tickets KDS, paiements et brouillons.
  ordersData=[];
  serviceOrdersData=[];
  serviceOrderDraftItems=[];

  // Vide les sessions agrégées et celles de chaque employé, sans supprimer les comptes.
  employeePadSessionsData={
    employee:employeePadSessionsData?.employee||null,
    activeTables:[],
    completedOrders:[],
    updatedAt:now
  };
  let shared={};
  try{shared=JSON.parse(localStorage.getItem(STORAGE_KEY)||"{}")||{};}catch(error){}
  shared.employeePadSessionsByEmployee={};
  shared.activeTableLocks={};
  shared.serviceOrders=[];
  shared.orders=[];
  shared.employeePadSessions=employeePadSessionsData;
  shared.tables=tablesData;
  shared.floorPlanTableStates=floorPlanTableStatesData;
  // Invalide les instantanés PAD antérieurs : ils ne doivent jamais ressusciter des tables/tickets après une remise à zéro.
  shared.serviceResetAt=now;
  shared.updatedAt=now;
  try{localStorage.setItem(STORAGE_KEY,JSON.stringify(shared));}
  catch(error){alert("Impossible de préparer la remise à zéro : "+(error?.message||"stockage indisponible"));return;}

  // Enregistre puis attend la confirmation du cloud avant d'annoncer le succès.
  saveData();
  try{
    const saved=await cloud.flush();
    if(!saved)throw new Error("Le cloud n'a pas confirmé l'enregistrement. Recharge Atlas et vérifie l'état du service avant de recommencer.");
  }catch(error){
    alert("La remise à zéro est faite sur cet appareil, mais la synchronisation cloud n'a pas été confirmée : "+(error?.message||"erreur inconnue")+". Ne relance pas l'opération avant d'avoir vérifié la connexion.");
    return;
  }

  renderOrders();
  renderEmployeePadSessions();
  renderTableCapacities();
  initializeTables();
  renderFloorPlanOverview();
  updateAllTableSelects();
  updateDashboard();
  alert("Service remis à zéro et synchronisé : tous les tickets bar/cuisine, commandes, paiements, sessions et verrous ont été supprimés. Le restaurant est prêt pour un nouveau service.");
}

function resetAtlas() {
  if (!confirm("ATTENTION : toutes les commandes, réservations, demandes, plans de salle, tables, stocks, catégories et produits, notifications et messages seront supprimés. Continuer ?")) return;

  ordersData = [];
  serviceOrdersData = [];
  employeePadSessionsData = { activeTables: [], completedOrders: [], employee: null, updatedAt: "" };
  try{
    const shared=JSON.parse(localStorage.getItem(STORAGE_KEY)||"{}")||{};
    shared.employeePadSessionsByEmployee={};
    localStorage.setItem(STORAGE_KEY,JSON.stringify(shared));
  }catch(error){}
  serviceOrderDraftItems = [];
  tablesData = Array(20).fill(false);
  tableCapacitiesData = Array(20).fill(4);
  reservationsData = [];
  reservationRequests = [];
  weeklyData = defaultWeek();
  exceptionsData = {};
  notificationsData = [];
  messagesData = [];
  employeesData = [];
  stockCategoriesData = defaultStockCategories();
  stockProductsData = [];
  editingStockProductId = null;
  floorPlansData = { interior: [], terrace: [] };
  floorPlanRoomsData = [
    { id: "interior", name: "Intérieur", kind: "interior" },
    { id: "terrace", name: "Terrasse", kind: "terrace" }
  ];
  floorPlanConfiguredData = false;
  floorPlanTableStatesData = {};
  floorPlanWorkingTableStatesData = null;
  floorPlanSelectedItemId = null;
  floorPlanPendingTable = null;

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
  renderEmployees();
  renderPointage();
  window.setInterval(renderPointage,10000);
  renderStock();
  renderFloorPlanOverview();
  updateDashboard();
  alert("Atlas a été réinitialisé.");
}

// ==========================================
// DEMARRAGE
// ==========================================

document.addEventListener("DOMContentLoaded", function() {
  const pointageStandalone=new URLSearchParams(window.location.search).get("pointeuse")==="1";
  if(pointageStandalone){
    document.body.classList.add("pointage-standalone");
    document.querySelectorAll(".section").forEach(section=>section.classList.toggle("active",section.id==="pointageSection"));
    const pointage=el("pointageSection");
    if(pointage){
      const exportPanel=el("pointageExportAll")?.closest(".panel-card");
      const resetPanel=el("pointageReset")?.closest(".panel-card");
      if(exportPanel)exportPanel.hidden=true;
      if(resetPanel)resetPanel.hidden=true;
      const linkButton=pointage.querySelector(".page-heading button");
      if(linkButton)linkButton.hidden=true;
    }
  }
  initializeAtlasTheme();
  loadData();

  initializeTables();
  renderTableCapacities();
  renderOrders();
  renderEmployeePadSessions();
  renderReservations();
  renderRequests();
  renderWeeklyPlanning();
  renderExceptionList();
  renderExceptionServices();
  renderNotifications();
  renderMessages();
  renderEmployees();
  if(pointageStandalone){
    refreshPointageKioskStatus();
    window.setInterval(renderPointage,1000);
    window.setInterval(refreshPointageKioskStatus,10000);
  }
  renderStock();
  renderFloorPlanOverview();
  updateDashboard();
  window.setInterval(updateDashboardPreparationTimers, 1000);

  if (el("staffReservationGuests")) {
    el("staffReservationGuests").addEventListener("input", updateAllTableSelects);
  }
  if (el("staffReservationDate")) {
    el("staffReservationDate").addEventListener("change", updateAllTableSelects);
  }
  if (el("editReservationGuests")) {
    el("editReservationGuests").addEventListener("input", updateAllTableSelects);
  }
  if (el("editReservationDate")) {
    el("editReservationDate").addEventListener("change", updateAllTableSelects);
  }
  if (el("exceptionType")) {
    el("exceptionType").addEventListener("change", renderExceptionServices);
  }

  if (el("restaurantPhone")) {
    el("restaurantPhone").value = restaurantPhoneData;
    el("restaurantPhone").addEventListener("change", saveRestaurantPhone);
  }
  if (el("managerPinStatus")) {
    el("managerPinStatus").textContent = managerPinHashData
      ? "Un code administrateur est déjà configuré. Vous pouvez le remplacer ci-dessus."
      : "Aucun code administrateur configuré pour le moment.";
  }
  window.addEventListener("storage", event => {
    if (event.key !== STORAGE_KEY) return;
    loadData();
    renderOrders();
    renderProductionScreens();
    renderEmployeePadSessions();
    if(el("tablesSection")?.classList.contains("active")){
      renderAdminLiveTables();
    }
    renderReservations();
    renderRequests();
    renderTableCapacities();
    initializeTables();
    renderStock();
    renderFloorPlanOverview();
    updateAllTableSelects();
    updateDashboard();
    if (el("restaurantPhone") && document.activeElement !== el("restaurantPhone")) {
      el("restaurantPhone").value = restaurantPhoneData;
    }
    if (el("managerPinStatus")) {
      el("managerPinStatus").textContent = managerPinHashData
        ? "Un code administrateur est déjà configuré."
        : "Aucun code administrateur configuré pour le moment.";
    }
  });
  if(!pointageStandalone&&window.AtlasCloud){
    window.AtlasCloud.initialize().then(result=>{
      if(!result?.ready)return;
      if(typeof result.managerPinHash==="string"&&result.managerPinHash){
        managerPinHashData=result.managerPinHash;
        try{
          const stored=JSON.parse(localStorage.getItem(STORAGE_KEY)||"{}")||{};
          stored.managerPinHash=result.managerPinHash;
          localStorage.setItem(STORAGE_KEY,JSON.stringify(stored));
        }catch(error){}
      }
      const refreshFromCloud=()=>{
        loadData();
        initializeTables();
        if(el("tablesSection")?.classList.contains("active")){
          renderAdminLiveTables();
        }
        renderTableCapacities();
        renderOrders();
        renderProductionScreens();
        renderEmployeePadSessions();
        renderReservations();
        renderRequests();
        renderWeeklyPlanning();
        renderExceptionList();
        renderExceptionServices();
        renderNotifications();
        renderMessages();
        renderEmployees();
        renderPointage();
        renderStock();
        renderFloorPlanOverview();
        updateAllTableSelects();
        updateDashboard();
        if(el("restaurantPhone")&&document.activeElement!==el("restaurantPhone"))el("restaurantPhone").value=restaurantPhoneData;
        if(el("managerPinStatus"))el("managerPinStatus").textContent=managerPinHashData
          ?"Un code administrateur est déjà configuré."
          :"Aucun code administrateur configuré pour le moment.";
      };
      refreshFromCloud();
      window.AtlasCloud.onState(()=>refreshFromCloud());
      window.AtlasCloud.onConflict(detail=>{
        console.warn("Conflit de synchronisation Atlas :",detail);
        alert(detail?.message||"Atlas a détecté une modification simultanée. Les données du cloud ont été rechargées.");
      });
      window.addEventListener("atlascloud:error",event=>{
        console.error("Atlas Cloud :",event.detail?.message||"Erreur");
      });
    }).catch(error=>{
      console.error("Connexion Atlas Cloud impossible :",error);
      alert("Connexion cloud Atlas impossible : "+(error.message||"Erreur inconnue")+". Réactualise la page.");
    });
  }

});
