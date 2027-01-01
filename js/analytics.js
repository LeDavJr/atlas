(() => {
  "use strict";

  const REPORTS = [
    { id: "overview", title: "Synthèse globale", category: "Vue d'ensemble", description: "Synthèse globale de tous les chiffres.", permission: "analytics.overview", icon: "◫" },
    { id: "overview_simple", title: "Synthèse simple", category: "Vue d'ensemble", description: "Les indicateurs essentiels en un coup d'œil.", permission: "analytics.overview", icon: "▤" },
    { id: "revenue_summary", title: "Chiffre d'affaires - Synthèse", category: "CA distribution", description: "Synthèse du chiffre d'affaires réellement encaissé.", permission: "analytics.cash", icon: "€" },
    { id: "orders_trend", title: "Évolution des commandes", category: "Ventes", description: "Volume quotidien et valeur des articles commandés.", permission: "analytics.sales", icon: "↗" },
    { id: "products", title: "Ventes par produit", category: "Ventes", description: "Quantités et valeur des articles par produit et catégorie.", permission: "analytics.sales", icon: "▦" },
    { id: "employee_sales", title: "Ventes par employé", category: "Équipe", description: "Commandes et valeur des articles attribuées à chaque employé.", permission: "analytics.sales.employee", icon: "♙" },
    { id: "stock_movements", title: "Mouvements de stock", category: "Stocks", description: "Mouvements nets et motifs enregistrés pour chaque produit.", permission: "analytics.stock", icon: "▤" },
    { id: "reservations", title: "Réservations", category: "Réservations", description: "Réservations et couverts attendus sur la période.", permission: "analytics.reservations", icon: "▣" },
    { id: "cash_report", title: "Règlements - Synthèse", category: "Encaissements", description: "Transactions réellement enregistrées par la caisse et pourboires.", permission: "analytics.cash", icon: "€" },
    { id: "payments_employee", title: "Règlements - Par vendeur", category: "Encaissements", description: "Encaissements et pourboires répartis par employé.", permission: "analytics.cash", icon: "♙" },
    { id: "tax_report", title: "Historique de TVA", category: "Finance", description: "TVA calculée à partir des taux conservés au moment de la vente.", permission: "analytics.tax", icon: "%" },
    { id: "product_sales_summary", title: "Ventes produits - Synthèse", category: "Ventes", description: "Synthèse et détail des ventes produits.", permission: "analytics.sales", icon: "▦" },
    { id: "product_sales_employee", title: "Ventes produits - Par vendeur", category: "Ventes", description: "Ventes de produits réparties par employé.", permission: "analytics.sales.employee", icon: "♙" },
    { id: "options_sales_summary", title: "Ventes options - Synthèse", category: "Ventes", description: "Synthèse des options et suppléments vendus.", permission: "analytics.sales", icon: "▦" },
    { id: "options_sales_employee", title: "Ventes options - Par vendeur", category: "Ventes", description: "Options et suppléments répartis par employé.", permission: "analytics.sales.employee", icon: "♙" },
    { id: "payment_cancellations", title: "Annulations paiements - Synthèse", category: "Annulations", description: "Historique des paiements annulés explicitement.", permission: "analytics.cash", icon: "€" },
    { id: "product_cancellations", title: "Annulations produits - Synthèse", category: "Annulations", description: "Articles retirés ou quantités diminuées après envoi.", permission: "analytics.sales", icon: "×" },
    { id: "order_cancellations", title: "Annulations commandes", category: "Annulations", description: "Commandes annulées explicitement.", permission: "analytics.sales", icon: "×" },
    { id: "discounts_summary", title: "Remises et offres - Synthèse", category: "Remises & offres", description: "Remises enregistrées sur les lignes de commande.", permission: "analytics.sales", icon: "%" },
    { id: "discounts_external", title: "Remises et offres - Externe", category: "Remises & offres", description: "Avantages identifiés comme externes ou partenaires.", permission: "analytics.sales", icon: "%" },
    { id: "discounts_internal", title: "Remises et offres - Interne", category: "Remises & offres", description: "Remises et offres internes au restaurant.", permission: "analytics.sales", icon: "%" },
    { id: "offers_summary", title: "Articles offerts", category: "Remises & offres", description: "Articles explicitement marqués comme offerts.", permission: "analytics.sales", icon: "★" },
    { id: "losses", title: "Pertes", category: "Stocks", description: "Pertes, casse et gaspillage enregistrés dans le stock.", permission: "analytics.stock", icon: "−" },
    { id: "production_time", title: "Temps de production - Synthèse", category: "Production", description: "Temps entre réception et fin de préparation par poste.", permission: "analytics.sales", icon: "◷" }
  ];
  const ACCESS = [
    ["analytics.access", "Accéder au module Analyse"],
    ["analytics.overview", "Voir la synthèse générale"],
    ["analytics.sales", "Voir les rapports de ventes"],
    ["analytics.sales.employee", "Voir les ventes par employé"],
    ["analytics.stock", "Voir les mouvements de stock"],
    ["analytics.reservations", "Voir les réservations"],
    ["analytics.export", "Exporter les rapports"],
    ["analytics.cash", "Voir les encaissements réels"],
    ["analytics.tax", "Voir l'historique de TVA"],
    ["analytics.custom_reports", "Créer et gérer ses rapports personnalisés"]
  ];
  const $ = id => document.getElementById(id);
  const esc = value => String(value ?? "").replace(/[&<>"']/g, char => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[char]));
  const euro = value => Number(value || 0).toLocaleString("fr-FR", { style:"currency", currency:"EUR" });
  let currentReport = "overview";
  let preferences = { hidden_reports: [], favorite_reports: [], report_order: [] };
  let members = [];
  let activeMember = "";
  let currentPermissions = new Set();
  let isRestaurantOwner = false;
  let restaurantTimezone = "Europe/Paris";
  let lastResult = null;
  let initialized = false;

  function cloud() { return window.AtlasCloud?.isReady() ? window.AtlasCloud : null; }
  function context() { return cloud()?.getContext() || null; }
  function client() { return cloud()?.getClient() || null; }
  function zonedMidnight(dateText) {
    const [year,month,day] = dateText.split("-").map(Number);
    const guess = Date.UTC(year,month-1,day,0,0,0);
    const formatter = new Intl.DateTimeFormat("en-GB",{timeZone:restaurantTimezone,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
    const parts = Object.fromEntries(formatter.formatToParts(new Date(guess)).map(part => [part.type,part.value]));
    const represented = Date.UTC(Number(parts.year),Number(parts.month)-1,Number(parts.day),Number(parts.hour),Number(parts.minute),Number(parts.second));
    return new Date(guess - (represented - guess));
  }
  function period() {
    const from = $("analyticsFrom")?.value;
    const to = $("analyticsTo")?.value;
    if (!from || !to) throw new Error("Choisis une date de début et une date de fin.");
    const start = zonedMidnight(from);
    const endDate = new Date(to + "T00:00:00Z");
    endDate.setUTCDate(endDate.getUTCDate() + 1);
    const endText = [endDate.getUTCFullYear(),String(endDate.getUTCMonth()+1).padStart(2,"0"),String(endDate.getUTCDate()).padStart(2,"0")].join("-");
    const end = zonedMidnight(endText);
    if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end <= start) throw new Error("La période sélectionnée est invalide.");
    if (end - start > 731 * 86400000) throw new Error("La période ne peut pas dépasser deux ans.");
    return { start: start.toISOString(), end: end.toISOString() };
  }
  function setDefaultDates() {
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB",{timeZone:restaurantTimezone,year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date()).map(part => [part.type,part.value]));
    const today = [parts.year,parts.month,parts.day].join("-");
    const first = [parts.year,parts.month,"01"].join("-");
    if ($("analyticsFrom") && !$("analyticsFrom").value) $("analyticsFrom").value = first;
    if ($("analyticsTo") && !$("analyticsTo").value) $("analyticsTo").value = today;
  }
  function status(message, error = false) {
    const node = $("analyticsStatus");
    if (!node) return;
    node.textContent = message || "";
    node.classList.toggle("is-error", Boolean(error));
    node.hidden = !message;
  }
  function reportById(id) { return REPORTS.find(report => report.id === id); }
  function visibleReports() {
    const hidden = new Set(preferences.hidden_reports || []);
    const order = preferences.report_order || [];
    return REPORTS.filter(report => !hidden.has(report.id) && (isRestaurantOwner || (currentPermissions.has("analytics.access") && currentPermissions.has(report.permission)))).sort((a,b) => {
      const ai = order.indexOf(a.id), bi = order.indexOf(b.id);
      return (ai < 0 ? 999 : ai) - (bi < 0 ? 999 : bi);
    });
  }
  function updateFilterVisibility(reportId = currentReport) {
    const support = {
      overview: ["analyticsEmployeeFilter","analyticsProductFilter","analyticsServiceFilter"],
      overview_simple: [],
      orders_trend: ["analyticsEmployeeFilter","analyticsProductFilter","analyticsServiceFilter"],
      products: ["analyticsEmployeeFilter","analyticsProductFilter","analyticsServiceFilter"],
      employee_sales: ["analyticsEmployeeFilter","analyticsProductFilter","analyticsServiceFilter"],
      stock_movements: ["analyticsProductFilter"],
      reservations: ["analyticsServiceFilter"],
      cash_report: [], revenue_summary: [], payments_employee: [],
      tax_report: [],
      product_sales_summary: [], product_sales_employee: [], options_sales_summary: [], options_sales_employee: [],
      payment_cancellations: [], product_cancellations: [], order_cancellations: [], discounts_summary: [],
      discounts_external: [], discounts_internal: [], offers_summary: [], losses: [], production_time: []
    };
    const active = new Set(support[reportId] || []);
    ["analyticsEmployeeFilter","analyticsProductFilter","analyticsServiceFilter"].forEach(id => {
      const field = $(id);
      if (!field) return;
      const label = field.closest("label");
      if (label) label.hidden = !active.has(id);
      if (!active.has(id)) field.value = "";
    });
  }
  function ensureReportModal() {
    let modal = $("analyticsReportModal");
    if (modal) return modal;
    const host = $("analyticsReportResult");
    if (!host) return null;
    modal = document.createElement("div");
    modal.id = "analyticsReportModal";
    modal.className = "analytics-modal-overlay";
    modal.hidden = true;
    modal.innerHTML = `
      <section class="analytics-modal-panel" role="dialog" aria-modal="true" aria-labelledby="analyticsModalTitle">
        <header class="analytics-modal-header">
          <button type="button" class="analytics-modal-close" id="analyticsModalClose" aria-label="Fermer le rapport">×</button>
          <div><span class="eyebrow">RAPPORT DÉTAILLÉ</span><h2 id="analyticsModalTitle">Rapport</h2></div>
        </header>
        <div class="analytics-modal-content" id="analyticsModalContent"></div>
      </section>`;
    document.body.appendChild(modal);
    $("analyticsModalContent").appendChild(host);
    $("analyticsModalClose").addEventListener("click", closeReportModal);
    modal.addEventListener("click", event => { if (event.target === modal) closeReportModal(); });
    return modal;
  }
  function openReportModal() {
    const modal = ensureReportModal();
    if (!modal) return;
    $("analyticsModalTitle").textContent = reportById(currentReport)?.title || "Rapport";
    modal.hidden = false;
    document.body.classList.add("analytics-modal-open");
    $("analyticsModalClose")?.focus();
  }
  function closeReportModal() {
    const modal = $("analyticsReportModal");
    if (!modal) return;
    modal.hidden = true;
    document.body.classList.remove("analytics-modal-open");
  }
  function renderCatalog() {
    const host = $("analyticsReportCatalog");
    if (!host) return;
    const favorites = new Set(preferences.favorite_reports || []);
    const grouped = new Map();
    visibleReports().forEach(report => {
      if (!grouped.has(report.category)) grouped.set(report.category, []);
      grouped.get(report.category).push(report);
    });
    host.innerHTML = [...grouped.entries()].map(([category,reports]) => `
      <section class="analytics-report-group">
        <h3>${esc(category)}</h3>
        <div class="analytics-report-grid">${reports.map(report => `
          <button type="button" class="analytics-report-card ${currentReport === report.id ? "is-selected" : ""}" data-report="${esc(report.id)}">
            <span class="analytics-report-icon">${report.icon}</span>
            <span class="analytics-report-copy"><strong>${esc(report.title)}</strong><span>${esc(report.description)}</span></span>
            <span class="analytics-report-favorite" aria-label="${favorites.has(report.id) ? "Favori" : "Non favori"}">${favorites.has(report.id) ? "★" : "☆"}</span>
          </button>`).join("")}</div>
      </section>`).join("") || '<p class="analytics-empty">Aucun rapport visible. Modifie tes préférences.</p>';
    updateFilterVisibility();
    host.querySelectorAll("[data-report]").forEach(button => button.addEventListener("click", () => {
      currentReport = button.dataset.report;
      updateFilterVisibility();
      renderCatalog();
      openReportModal();
      loadReport();
    }));
    host.querySelectorAll(".analytics-report-favorite").forEach(star => star.addEventListener("click", event => {
      event.stopPropagation();
      const id = star.closest("[data-report]")?.dataset.report;
      if (id) toggleFavorite(id);
    }));
  }
  function renderRows(rows, reportId) {
    if (!Array.isArray(rows) || !rows.length) return '<div class="analytics-empty">Aucune donnée disponible pour cette période.</div>';
    const columns = Object.keys(rows[0]);
    const labels = {
      day: "Date", orders_count: "Commandes", ordered_items_amount: "Articles commandés",
      product_name: "Produit", product_id: "ID produit", category_name: "Catégorie", quantity: "Quantité", unit: "Unité",
      employee_name: "Employé", server_user_id: "ID employé", movement_count: "Mouvements", reason: "Motif", quantity_change: "Variation", created_at: "Date du mouvement",
      net_quantity_change: "Variation nette", booking_day: "Date", status: "Statut",
      reservations_count: "Réservations", guests_count: "Couverts",
      transaction_id: "Transaction", paid_at: "Date d'encaissement", table_name: "Table",
      payment_method: "Moyen de paiement", amount_cents: "Montant",
      tip_cents: "Pourboire (centimes)", net_sales_cents: "Ventes réglées (centimes)", gross_collected_cents: "Total encaissé (centimes)",
      vat_rate_snapshot: "Taux TVA (%)", amount_including_tax: "Montant TTC", vat_amount: "TVA",
      line_count: "Lignes de vente", option_name: "Option", option_id: "ID option", group_name: "Groupe",
      amount_cents: "Montant", event_type: "Événement", reason: "Motif", average_seconds: "Temps moyen (s)",
      total_seconds: "Temps total (s)", station_id: "Poste", station_name: "Poste", event_count: "Événements",
      total_quantity: "Quantité totale", total_amount_cents: "Montant total (centimes)", table_name: "Table",
      metadata: "Détails", payment_count: "Paiements", payment_method: "Moyen de paiement", net_sales_cents: "Ventes nettes", tip_cents: "Pourboires"
    };
    return '<div class="analytics-table-wrap"><table class="analytics-table"><thead><tr>' +
      columns.map(key => '<th>' + esc(labels[key] || key) + '</th>').join("") +
      '</tr></thead><tbody>' + rows.map(row => '<tr>' + columns.map(key => {
        let value = row[key];
        if (key === "ordered_items_amount" || key === "amount_including_tax" || key === "vat_amount") value = euro(value);
        else if (key === "amount_cents" && value == null) value = "Non renseigné";
        else if (key === "amount_cents" || key === "tip_cents" || key === "net_sales_cents" || key === "gross_collected_cents" || key === "total_amount_cents") value = euro(Number(value || 0) / 100);
        else if (key === "paid_at" || key === "created_at" || key === "happened_at") value = new Date(value).toLocaleString("fr-FR");
        else if (key === "quantity_change") value = (Number(value)>0?"+":"") + Number(value||0).toLocaleString("fr-FR",{maximumFractionDigits:3});
        else if (key === "reason") value = ({livraison:"Livraison",ajustement:"Ajustement",consommation_commande:"Consommation sur commande",retour_commande:"Retour de commande","perte:casse":"Perte · Casse","perte:peremption":"Perte · Produit périmé","perte:produit_endommage":"Perte · Produit abîmé","perte:erreur_preparation":"Perte · Erreur de préparation","perte:perte_disparition":"Perte · Disparition","perte:gaspillage":"Perte · Gaspillage","perte:autre":"Perte · Autre"})[String(value)] || value;
        else if (key === "day" || key === "booking_day") value = new Date(value + "T00:00:00").toLocaleDateString("fr-FR");
        else if (key === "metadata" && value && typeof value === "object") value = JSON.stringify(value);
        else if (typeof value === "number") value = Number(value).toLocaleString("fr-FR", { maximumFractionDigits: 2 });
        return '<td>' + esc(value ?? "—") + '</td>';
      }).join("") + '</tr>').join("") + '</tbody></table></div>';
  }

  function renderBars(rows, labelKey, valueKey) {
    if (!Array.isArray(rows) || !rows.length) return "";
    const max = Math.max(1, ...rows.map(row => Number(row[valueKey]) || 0));
    return '<div class="analytics-bars">' + rows.slice(0,10).map(row => {
      const value = Number(row[valueKey]) || 0;
      const width = Math.max(0, Math.min(100, value / max * 100));
      return '<div class="analytics-bar-row"><div class="analytics-bar-label"><span>' + esc(row[labelKey] ?? "—") + '</span><strong>' + esc(valueKey === "ordered_items_amount" || valueKey === "amount_cents" ? euro(valueKey === "amount_cents" ? value/100 : value) : value.toLocaleString("fr-FR")) + '</strong></div><div class="analytics-bar-track"><span style="width:' + width + '%"></span></div></div>';
    }).join("") + '</div>';
  }
  function renderReport(data) {
    lastResult = data;
    const host = $("analyticsReportResult");
    if (!host) return;
    const title = reportById(currentReport)?.title || "Rapport";
    if (currentReport === "overview" || currentReport === "overview_simple") {
      if (currentReport === "overview_simple") {
        host.innerHTML = `<div class="analytics-result-heading"><div><span class="eyebrow">VUE D'ENSEMBLE</span><h2>${esc(title)}</h2></div></div>
          <div class="analytics-kpis"><article><small>Commandes</small><strong>${Number(data.orders_count||0).toLocaleString("fr-FR")}</strong></article>
          <article><small>Valeur commandée</small><strong>${euro(data.ordered_items_amount)}</strong></article>
          <article><small>Articles</small><strong>${Number(data.items_count||0).toLocaleString("fr-FR",{maximumFractionDigits:2})}</strong></article></div>`;
        return;
      }
      host.innerHTML = `
        <div class="analytics-result-heading"><div><span class="eyebrow">RAPPORT</span><h2>${esc(title)}</h2></div><span class="analytics-period-label">${new Date(data.period_start).toLocaleDateString("fr-FR")} – ${new Date(new Date(data.period_end).getTime()-1).toLocaleDateString("fr-FR")}</span></div>
        <div class="analytics-kpis">
          <article><small>Commandes</small><strong>${Number(data.orders_count || 0).toLocaleString("fr-FR")}</strong></article>
          <article><small>Valeur des articles commandés</small><strong>${euro(data.ordered_items_amount)}</strong></article>
          <article><small>Quantités commandées</small><strong>${Number(data.items_count || 0).toLocaleString("fr-FR", { maximumFractionDigits: 2 })}</strong></article>
          <article><small>Employés mobilisés</small><strong>${Number(data.employees_count || 0).toLocaleString("fr-FR")}</strong></article>
        </div>
        <p class="analytics-disclaimer">La valeur des articles commandés n'est pas le total des paiements encaissés. Les paiements et clôtures restent dans le système de caisse actuel.</p>`;
      return;
    }
    if (currentReport === "cash_report" || currentReport === "revenue_summary") {
      const amount = cents => euro(Number(cents || 0) / 100);
      host.innerHTML = `<div class="analytics-result-heading"><div><span class="eyebrow">FINANCE</span><h2>${esc(title)}</h2></div><span class="analytics-row-count">${Number(data.payment_count || 0)} paiement(s)</span></div>
        <div class="analytics-kpis"><article><small>Total encaissé, pourboires compris</small><strong>${amount(data.gross_collected_cents)}</strong></article><article><small>Ventes réglées</small><strong>${amount(data.net_sales_cents)}</strong></article><article><small>Pourboires CB</small><strong>${amount(data.tips_cents)}</strong></article><article><small>Transactions</small><strong>${Number(data.payment_count || 0)}</strong></article></div>
        <h3>Répartition par moyen de paiement</h3>${renderRows(data.by_method || [],currentReport)}<h3>Dernières transactions</h3>${renderRows(data.rows || [],currentReport)}
        <p class="analytics-disclaimer">Transactions de caisse et règlements des sessions Pad, dédupliqués par identifiant. Les pourboires identifiés sont isolés des ventes nettes. La caisse d'origine reste inchangée.</p>`;
      return;
    }
    if (currentReport === "tax_report") {
      host.innerHTML = `<div class="analytics-result-heading"><div><span class="eyebrow">FINANCE</span><h2>${esc(title)}</h2></div></div>
        <div class="analytics-kpis"><article><small>Lignes avec taux conservé</small><strong>${Number(data.known_lines || 0)}</strong></article><article><small>Lignes sans taux historique</small><strong>${Number(data.unknown_lines || 0)}</strong></article></div>
        ${data.vat_notice ? '<p class="analytics-disclaimer">'+esc(data.vat_notice)+'</p>' : ''}${renderRows(data.rows || [],currentReport)}<p class="analytics-disclaimer">La TVA n'est calculée que sur les lignes dont le taux historique est enregistré. Les anciennes lignes sans taux ne sont pas reconstituées à partir du taux actuel.</p>`;
      return;
    }
    if (currentReport === "reservations") {
      const rows = data.rows || [];
      host.innerHTML = `<div class="analytics-result-heading"><div><span class="eyebrow">RÉSERVATIONS</span><h2>${esc(title)}</h2></div><span class="analytics-row-count">${Number(data.reservations_count||0)} réservation(s) active(s)</span></div>
        <div class="analytics-kpis"><article><small>Réservations actives</small><strong>${Number(data.reservations_count||0)}</strong></article><article><small>Couverts actifs</small><strong>${Number(data.guests_count||0)}</strong></article><article><small>Réservations annulées</small><strong>${Number(data.cancelled_reservations_count||0)}</strong></article><article><small>Couverts annulés</small><strong>${Number(data.cancelled_guests_count||0)}</strong></article></div>
        ${renderRows(rows,currentReport)}<p class="analytics-disclaimer">Les réservations annulées restent visibles dans le détail, mais ne sont pas incluses dans les totaux actifs.</p>`;
      return;
    }
    const rows = data.rows || [];
    let chart = "";
    if (currentReport === "orders_trend") chart = renderBars(rows,"day","ordered_items_amount");
    if (currentReport === "products") chart = renderBars(rows,"product_name","ordered_items_amount");
    if (currentReport === "employee_sales") chart = renderBars(rows,"employee_name","ordered_items_amount");
    if (["product_sales_summary","product_sales_employee"].includes(currentReport)) chart = renderBars(rows,"product_name","amount_cents");
    if (["options_sales_summary","options_sales_employee"].includes(currentReport)) chart = renderBars(rows,"option_name","amount_cents");
    if (currentReport === "payments_employee") chart = renderBars(rows,"employee_name","amount_cents");

    const eventNotice = ["payment_cancellations","product_cancellations","order_cancellations","discounts_summary","discounts_external","discounts_internal","offers_summary","losses","payment_cancellations"].includes(currentReport)
      ? '<p class="analytics-disclaimer">Historique enregistré à partir de l’activation du suivi. Les événements antérieurs ne peuvent pas être reconstitués. Les rapports sans ligne indiquent qu’aucun événement correspondant n’a encore été capturé.</p>' : "";
    const eventStats = data.event_count != null ? `<div class="analytics-kpis"><article><small>Événements</small><strong>${Number(data.event_count||0).toLocaleString("fr-FR")}</strong></article><article><small>Quantité concernée</small><strong>${Number(data.total_quantity||0).toLocaleString("fr-FR",{maximumFractionDigits:3})}</strong></article><article><small>Montant concerné</small><strong>${data.cost_known_count != null && Number(data.event_count||0)>0 && Number(data.cost_known_count)===0 ? "Non renseigné" : euro(Number(data.total_amount_cents||0)/100)}</strong></article></div>` : "";
    host.innerHTML = `<div class="analytics-result-heading"><div><span class="eyebrow">${esc(reportById(currentReport)?.category || "RAPPORT")}</span><h2>${esc(title)}</h2></div><span class="analytics-row-count">${rows.length} ligne(s)</span></div>${eventStats}${data.amount_semantics ? '<p class="analytics-disclaimer">Les montants correspondent à la valeur des articles commandés, et non aux encaissements.</p>' : ''}${data.notice ? '<p class="analytics-disclaimer">'+esc(data.notice)+'</p>' : ''}${eventNotice}${chart}${renderRows(rows,currentReport)}`;
  }
  async function loadReport() {
    const api = client(), ctx = context(), report = reportById(currentReport);
    if (!$("analyticsReportModal") || $("analyticsReportModal").hidden) openReportModal();
    if ($("analyticsModalTitle")) $("analyticsModalTitle").textContent = report?.title || "Rapport";
    if (!api || !ctx?.restaurantId) return status("Connexion cloud indisponible.", true);
    if (!report) return status("Rapport introuvable.", true);
    if (!isRestaurantOwner && (!currentPermissions.has("analytics.access") || !currentPermissions.has(report.permission))) {
      $("analyticsReportResult").innerHTML = '<div class="analytics-empty">Tu ne disposes pas des autorisations nécessaires pour consulter ce rapport.</div>';
      return status("Accès non autorisé à ce rapport.", true);
    }
    status("Calcul du rapport…");
    $("analyticsReportResult").innerHTML = '<div class="analytics-loading">Chargement des données…</div>';
    try {
      const dates = period();
      let data, error;
      if (currentReport === "cash_report" || currentReport === "revenue_summary") {
        const synced = await api.rpc("atlas_analytics_sync_cash_snapshot", { p_restaurant_id: ctx.restaurantId });
        if (synced.error) throw synced.error;
        ({ data, error } = await api.rpc("atlas_analytics_get_cash_report", { p_restaurant_id: ctx.restaurantId, p_period_start: dates.start, p_period_end: dates.end }));
      } else if (currentReport === "tax_report") {
        ({ data, error } = await api.rpc("atlas_analytics_get_tax_report", { p_restaurant_id: ctx.restaurantId, p_period_start: dates.start, p_period_end: dates.end }));
      } else if (["product_sales_summary","product_sales_employee","options_sales_summary","options_sales_employee","payment_cancellations","product_cancellations","order_cancellations","discounts_summary","discounts_external","discounts_internal","offers_summary","losses","production_time"].includes(currentReport)) {
        ({ data, error } = await api.rpc("atlas_analytics_get_extended_report", { p_restaurant_id: ctx.restaurantId, p_report_id: currentReport, p_period_start: dates.start, p_period_end: dates.end, p_limit: 500 }));
      } else if (currentReport === "payments_employee") {
        ({ data, error } = await api.rpc("atlas_analytics_get_payments_by_employee", { p_restaurant_id: ctx.restaurantId, p_period_start: dates.start, p_period_end: dates.end, p_limit: 500 }));
      } else {
        ({ data, error } = await api.rpc("atlas_analytics_get_filtered_report", {
          p_restaurant_id: ctx.restaurantId, p_report_id: currentReport === "overview_simple" ? "overview" : report.id, p_period_start: dates.start, p_period_end: dates.end, p_limit: 100,
          p_employee_id: $("analyticsEmployeeFilter")?.value || null,
          p_product_id: $("analyticsProductFilter")?.value || null,
          p_service: $("analyticsServiceFilter")?.value || null
        }));
      }
      if (error) throw error;
      renderReport(data || {});
      status("");
    } catch (error) {
      $("analyticsReportResult").innerHTML = '<div class="analytics-empty">' + esc(error.message || "Impossible de charger ce rapport.") + '</div>';
      status(error.message || "Erreur de chargement.", true);
    }
  }
  async function loadPreferences() {
    const api = client(), ctx = context();
    if (!api || !ctx?.restaurantId || !ctx.userId) return;
    const { data, error } = await api.from("restaurant_analytics_preferences").select("*")
      .eq("restaurant_id",ctx.restaurantId).eq("user_id",ctx.userId).maybeSingle();
    if (error) throw error;
    if (data) preferences = data;
    const { data: membership, error: membershipError } = await api.from("restaurant_members").select("roles")
      .eq("restaurant_id",ctx.restaurantId).eq("user_id",ctx.userId).maybeSingle();
    if (membershipError) throw membershipError;
    isRestaurantOwner = (membership?.roles || []).includes("owner");
    const { data: grants, error: grantsError } = await api.from("restaurant_user_permissions").select("permissions")
      .eq("restaurant_id",ctx.restaurantId).eq("user_id",ctx.userId).maybeSingle();
    if (grantsError) throw grantsError;
    currentPermissions = new Set(grants?.permissions || []);
    const { data: restaurant, error: restaurantError } = await api.from("restaurants").select("timezone").eq("id",ctx.restaurantId).maybeSingle();
    if (restaurantError) throw restaurantError;
    restaurantTimezone = restaurant?.timezone || "Europe/Paris";
  }
  async function savePreferences() {
    const api = client(), ctx = context();
    const payload = {
      restaurant_id: ctx.restaurantId, user_id: ctx.userId,
      hidden_reports: preferences.hidden_reports || [],
      favorite_reports: preferences.favorite_reports || [],
      report_order: preferences.report_order || [],
      updated_at: new Date().toISOString()
    };
    const { error } = await api.from("restaurant_analytics_preferences").upsert(payload,{onConflict:"restaurant_id,user_id"});
    if (error) throw error;
    renderCatalog();
  }
  async function toggleFavorite(id) {
    const values = new Set(preferences.favorite_reports || []);
    values.has(id) ? values.delete(id) : values.add(id);
    preferences.favorite_reports = [...values];
    try { await savePreferences(); } catch (error) { status(error.message,true); }
  }
  async function loadAccessManager() {
    const api = client(), ctx = context(), panel = $("analyticsAccessPanel");
    if (!api || !ctx?.restaurantId || !panel) return;
    const { data: ownPermissions, error: ownError } = await api.from("restaurant_user_permissions").select("permissions")
      .eq("restaurant_id",ctx.restaurantId).eq("user_id",ctx.userId).maybeSingle();
    if (ownError) return;
    const canManage = isRestaurantOwner;
    if (!canManage) { panel.hidden = true; return; }
    panel.hidden = false;
    const { data, error } = await api.from("restaurant_members").select("id,user_id,roles,status")
      .eq("restaurant_id",ctx.restaurantId).eq("status","active");
    if (error) throw error;
    members = data || [];
    if (!members.length) { $("analyticsMemberSelect").innerHTML = ""; return; }
    if (!activeMember || !members.some(member => member.user_id === activeMember)) activeMember = members[0].user_id;
    $("analyticsMemberSelect").innerHTML = members.map(member =>
      '<option value="' + esc(member.user_id) + '">' + esc(member.roles.join(", ")) + ' · ' + esc(member.user_id.slice(0,8)) + '</option>'
    ).join("");
    $("analyticsMemberSelect").value = activeMember;
    await renderMemberPermissions();
  }
  async function renderMemberPermissions() {
    const api = client(), ctx = context();
    const { data, error } = await api.from("restaurant_user_permissions").select("permissions")
      .eq("restaurant_id",ctx.restaurantId).eq("user_id",activeMember).maybeSingle();
    if (error) throw error;
    const granted = new Set(data?.permissions || []);
    $("analyticsPermissionList").innerHTML = ACCESS.map(([key,label]) =>
      '<label class="analytics-permission-row"><span>' + esc(label) + '<small>' + esc(key) + '</small></span><input type="checkbox" value="' + esc(key) + '" ' + (granted.has(key) ? "checked" : "") + '></label>'
    ).join("");
  }
  async function saveMemberPermissions() {
    const api = client(), ctx = context();
    const permissions = [...$("analyticsPermissionList").querySelectorAll('input[type="checkbox"]:checked')].map(input => input.value);
    const payload = { restaurant_id:ctx.restaurantId, user_id:activeMember, permissions, updated_by:ctx.userId, updated_at:new Date().toISOString() };
    const { error } = await api.from("restaurant_user_permissions").upsert(payload,{onConflict:"restaurant_id,user_id"});
    if (error) throw error;
    status("Autorisations enregistrées.");
    await loadAccessManager();
  }
  async function loadFilterOptions() {
    const api=client(),ctx=context(); if(!api||!ctx?.restaurantId)return;
    const {data:state,error}=await api.from("restaurant_app_state").select("payload")
      .eq("restaurant_id",ctx.restaurantId).maybeSingle();
    if(error)throw error;
    const payload=state?.payload||{};
    const employeeRows=Array.isArray(payload.employees)?payload.employees:[];
    const productRows=Array.isArray(payload.stockProducts)?payload.stockProducts:[];
    const employees=[...new Map(employeeRows.filter(x=>x?.id).map(x=>[String(x.id),x])).values()];
    $("analyticsEmployeeFilter").innerHTML='<option value="">Tous les employés</option>'+employees.map(x=>{
      const name=[x.firstName,x.lastName].filter(Boolean).join(" ").trim()||"Employé";
      return '<option value="'+esc(x.id)+'">'+esc(name)+'</option>';
    }).join("");
    $("analyticsProductFilter").innerHTML='<option value="">Tous les produits</option>'+productRows.filter(x=>x?.id).map(x=>
      '<option value="'+esc(x.id)+'">'+esc(x.name||"Produit sans nom")+'</option>'
    ).join("");
  }
  async function loadCustomReports() {
    const api=client(),ctx=context(),select=$("analyticsSavedReports");if(!api||!ctx?.restaurantId||!select)return;
    const {data,error}=await api.from("restaurant_analytics_custom_reports").select("id,name,definition,updated_at").eq("restaurant_id",ctx.restaurantId).eq("user_id",ctx.userId).order("updated_at",{ascending:false});
    if(error)throw error;
    select.innerHTML='<option value="">Choisir un rapport enregistré…</option>'+(data||[]).map(x=>'<option value="'+esc(x.id)+'">'+esc(x.name)+'</option>').join("");select._reports=data||[];
  }
  async function saveCustomReport() {
    const api=client(),ctx=context(),name=$("analyticsCustomName")?.value.trim();
    if(!name||name.length<2)throw new Error("Donne un nom de deux caractères minimum au rapport.");
    const selectedReport=$("analyticsCustomReport")?.value||currentReport;
    const support={overview:["analyticsEmployeeFilter","analyticsProductFilter","analyticsServiceFilter"],overview_simple:[],orders_trend:["analyticsEmployeeFilter","analyticsProductFilter","analyticsServiceFilter"],products:["analyticsEmployeeFilter","analyticsProductFilter","analyticsServiceFilter"],employee_sales:["analyticsEmployeeFilter","analyticsProductFilter","analyticsServiceFilter"],stock_movements:["analyticsProductFilter"],reservations:["analyticsServiceFilter"],cash_report:[],revenue_summary:[],payments_employee:[],tax_report:[],product_sales_summary:[],product_sales_employee:[],options_sales_summary:[],options_sales_employee:[],payment_cancellations:[],product_cancellations:[],order_cancellations:[],discounts_summary:[],discounts_external:[],discounts_internal:[],offers_summary:[],losses:[],production_time:[]};
    const active=new Set(support[selectedReport]||[]);
    const definition={report_id:selectedReport,employee_id:active.has("analyticsEmployeeFilter")?($("analyticsEmployeeFilter")?.value||null):null,product_id:active.has("analyticsProductFilter")?($("analyticsProductFilter")?.value||null):null,service:active.has("analyticsServiceFilter")?($("analyticsServiceFilter")?.value||null):null,date_from:$("analyticsFrom")?.value||null,date_to:$("analyticsTo")?.value||null};
    const {error}=await api.from("restaurant_analytics_custom_reports").insert({restaurant_id:ctx.restaurantId,user_id:ctx.userId,name,definition});
    if(error)throw error;$("analyticsCustomName").value="";await loadCustomReports();status("Rapport personnalisé enregistré.");
  }
  async function loadSavedCustomReport() {
    const item=($("analyticsSavedReports")?._reports||[]).find(x=>x.id===$("analyticsSavedReports").value);if(!item)return;
    const d=item.definition||{};currentReport=reportById(d.report_id)?d.report_id:"overview";
    updateFilterVisibility();
    if($("analyticsEmployeeFilter"))$("analyticsEmployeeFilter").value=d.employee_id||"";
    if($("analyticsProductFilter"))$("analyticsProductFilter").value=d.product_id||"";
    if($("analyticsServiceFilter"))$("analyticsServiceFilter").value=d.service||"";
    if(d.date_from)$("analyticsFrom").value=d.date_from;if(d.date_to)$("analyticsTo").value=d.date_to;
    renderCatalog();openReportModal();await loadReport();
  }
  function exportRows() {
    if(!lastResult)throw new Error("Charge d'abord un rapport.");
    if(!isRestaurantOwner&&!currentPermissions.has("analytics.export"))throw new Error("Export non autorisé.");
    return ["overview","overview_simple"].includes(currentReport)?[Object.fromEntries(Object.entries(lastResult).filter(([k])=>!["rows","report_id","period_start","period_end"].includes(k)))]:lastResult.rows||[];
  }
  async function authorizeExport() {
    const api=client(),ctx=context(),dates=period();
    const {error}=await api.rpc("atlas_analytics_log_export",{p_restaurant_id:ctx.restaurantId,p_report_id:currentReport,p_period_start:dates.start,p_period_end:dates.end});
    if(error)throw error;
  }
  function spreadsheetSafe(value) {
    if (typeof value !== "string") return value ?? "";
    return /^\\s*[=+\\-@]/.test(value) ? "'" + value : value;
  }
  async function exportXlsx() {
    const rows=exportRows();if(!rows.length)throw new Error("Aucune donnée à exporter.");await authorizeExport();
    if(!window.XLSX)throw new Error("Le moteur Excel n'est pas chargé. Recharge la page.");
    const keys=[...new Set(rows.flatMap(row=>Object.keys(row)))],sheet=window.XLSX.utils.aoa_to_sheet([keys.map(spreadsheetSafe),...rows.map(row=>keys.map(k=>spreadsheetSafe(row[k])))]);
    const book=window.XLSX.utils.book_new();window.XLSX.utils.book_append_sheet(book,sheet,"ATLAS Analytics");
    const dates=period();window.XLSX.writeFile(book,"atlas-"+currentReport+"-"+dates.start.slice(0,10)+".xlsx");status("Fichier Excel généré.");
  }
  async function exportPdf() {
    const rows=exportRows();if(!rows.length)throw new Error("Aucune donnée à exporter.");await authorizeExport();
    const JsPDF=window.jspdf?.jsPDF;if(!JsPDF)throw new Error("Le moteur PDF n'est pas chargé. Recharge la page.");
    const doc=new JsPDF({orientation:"landscape",unit:"mm",format:"a4"}),dates=period(),title=reportById(currentReport)?.title||"Rapport";
    doc.setFontSize(18);doc.text("ATLAS — "+title,14,16);doc.setFontSize(9);doc.text("Période : "+dates.start.slice(0,10)+" au "+dates.end.slice(0,10),14,23);
    const keys=[...new Set(rows.flatMap(row=>Object.keys(row)))].slice(0,8),width=260/Math.max(1,keys.length);let y=33;
    const draw=(vals,bold=false)=>{doc.setFont("helvetica",bold?"bold":"normal");vals.forEach((v,i)=>doc.text(doc.splitTextToSize(String(v??"—"),width-3)[0]||"",14+i*width,y));y+=7;if(y>190){doc.addPage();y=18;}};
    draw(keys,true);rows.forEach(row=>draw(keys.map(k=>row[k])));doc.save("atlas-"+currentReport+"-"+dates.start.slice(0,10)+".pdf");status("PDF généré.");
  }
  async function exportCsv() {
    const api = client(), ctx = context(), report = reportById(currentReport);
    if (!lastResult || !report) return;
    if (!isRestaurantOwner && !currentPermissions.has("analytics.export")) throw new Error("Export non autorisé.");
    const dates = period();
    const { error } = await api.rpc("atlas_analytics_log_export", {
      p_restaurant_id:ctx.restaurantId,
      p_report_id:report.id,
      p_period_start:dates.start,
      p_period_end:dates.end
    });
    if (error) throw error;
    const rows = currentReport === "overview" ? [lastResult] : (lastResult.rows || []);
    if (!rows.length) throw new Error("Aucune donnée à exporter.");
    const keys = [...new Set(rows.flatMap(row => Object.keys(row)))];
    const csv = [keys, ...rows.map(row => keys.map(key => row[key] ?? ""))]
      .map(row => row.map(value => '"' + String(spreadsheetSafe(value)).replace(/"/g,'""') + '"').join(";")).join("\r\n");
    const blob = new Blob(["\ufeff" + csv],{type:"text/csv;charset=utf-8"});
    const url = URL.createObjectURL(blob), anchor = document.createElement("a");
    anchor.href = url; anchor.download = "atlas-" + currentReport + "-" + dates.start.slice(0,10) + ".csv";
    anchor.click(); URL.revokeObjectURL(url);
    status("Export CSV généré.");
  }
  async function initialize() {
    if (initialized) return;
    if (!cloud() || !context()?.restaurantId) return;
    initialized = true;
    try {
      await loadPreferences();
      setDefaultDates();
      await loadFilterOptions();
      await loadCustomReports();
      if ($("analyticsCustomBuilder")) $("analyticsCustomBuilder").hidden = !isRestaurantOwner && !currentPermissions.has("analytics.custom_reports");
      renderCatalog();
      $("analyticsExport").disabled = !isRestaurantOwner && !currentPermissions.has("analytics.export");
      const available = visibleReports();
      if (available.length && !available.some(report => report.id === currentReport)) currentReport = available[0].id;
      await loadAccessManager();
      ensureReportModal();
      if (available.length) $("analyticsReportResult").innerHTML = '<div class="analytics-empty">Sélectionne un rapport pour afficher ses informations dans cette fenêtre.</div>';
      else {
        $("analyticsReportResult").innerHTML = '<div class="analytics-empty">Aucun rapport disponible. Demande au propriétaire de configurer tes autorisations ou réactive un rapport dans tes préférences.</div>';
        status("Aucun rapport accessible.",true);
      }
    } catch (error) {
      status(error.message || "Impossible d'initialiser l'analyse.",true);
    }
  }
  function bind() {
    $("analyticsRefresh")?.addEventListener("click",() => { openReportModal(); loadReport(); });
    window.addEventListener("keydown", event => { if (event.key === "Escape" && !$("analyticsReportModal")?.hidden) closeReportModal(); });
    ["analyticsEmployeeFilter","analyticsProductFilter","analyticsServiceFilter"].forEach(id => $(id)?.addEventListener("change",() => {
      if (!$("analyticsReportModal")?.hidden) loadReport();
    }));
    $("analyticsSaveCustom")?.addEventListener("click",()=>saveCustomReport().catch(error=>status(error.message,true)));
    $("analyticsLoadCustom")?.addEventListener("click",()=>loadSavedCustomReport().catch(error=>status(error.message,true)));
    $("analyticsCustomReport")?.addEventListener("change",event=>updateFilterVisibility(event.target.value));
    $("analyticsExportXlsx")?.addEventListener("click",()=>exportXlsx().catch(error=>status(error.message,true)));
    $("analyticsExportPdf")?.addEventListener("click",()=>exportPdf().catch(error=>status(error.message,true)));
    $("analyticsExport")?.addEventListener("click",() => exportCsv().catch(error => status(error.message,true)));
    $("analyticsMemberSelect")?.addEventListener("change",async event => { activeMember = event.target.value; try { await renderMemberPermissions(); } catch(error) { status(error.message,true); }});
    $("analyticsSavePermissions")?.addEventListener("click",() => saveMemberPermissions().catch(error => status(error.message,true)));
    $("analyticsSettings")?.addEventListener("click",async () => {
      const panel = $("analyticsPreferencesPanel");
      panel.hidden = !panel.hidden;
      if (!panel.hidden) {
        const hidden = new Set(preferences.hidden_reports || []);
        $("analyticsVisibilityList").innerHTML = REPORTS.map(report =>
          '<label class="analytics-permission-row"><span>' + esc(report.title) + '<small>' + esc(report.category) + '</small></span><input type="checkbox" data-visible="' + esc(report.id) + '" ' + (!hidden.has(report.id) ? "checked" : "") + '></label>'
        ).join("");
      }
    });
    $("analyticsSavePreferences")?.addEventListener("click",async () => {
      preferences.hidden_reports = [...$("analyticsVisibilityList").querySelectorAll("[data-visible]:not(:checked)")].map(input => input.dataset.visible);
      try {
        await savePreferences();
        $("analyticsPreferencesPanel").hidden = true;
        const available = visibleReports();
        if (available.length && !available.some(report => report.id === currentReport)) { currentReport = available[0].id; renderCatalog(); if (!$("analyticsReportModal")?.hidden) await loadReport(); }
        else if (!available.length) $("analyticsReportResult").innerHTML = '<div class="analytics-empty">Aucun rapport visible. Réactive au moins un rapport.</div>';
        status("Préférences enregistrées.");
      } catch(error) { status(error.message,true); }
    });
    $("analyticsReportCatalog")?.addEventListener("contextmenu",event => {
      const card = event.target.closest("[data-report]");
      if (!card) return;
      event.preventDefault();
      toggleFavorite(card.dataset.report);
    });
    $("analyticsFavoriteCurrent")?.addEventListener("click",() => toggleFavorite(currentReport));
    window.addEventListener("atlasadmin:section-changed",event => {
      if (event.detail?.id === "analyticsSection") initialize();
      else closeReportModal();
    });
    window.addEventListener("atlascloud:state",() => {
      if ($("analyticsSection")?.classList.contains("active") && $("analyticsReportModal") && !$("analyticsReportModal").hidden) loadReport();
    });
  }
  document.addEventListener("DOMContentLoaded",() => { bind(); initialize(); });
  window.AtlasAnalytics = { initialize, loadReport, reports: REPORTS, exportXlsx, exportPdf };
})();