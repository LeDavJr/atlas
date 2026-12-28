(() => {
  "use strict";

  const REPORTS = [
    { id: "overview", title: "Synthèse générale", category: "Activité", description: "Commandes, montant des articles commandés et équipe mobilisée.", permission: "analytics.overview", icon: "◫" },
    { id: "orders_trend", title: "Évolution des commandes", category: "Ventes", description: "Volume quotidien et valeur des articles commandés.", permission: "analytics.sales", icon: "↗" },
    { id: "products", title: "Ventes par produit", category: "Ventes", description: "Quantités et valeur des articles par produit et catégorie.", permission: "analytics.sales", icon: "▦" },
    { id: "employee_sales", title: "Ventes par employé", category: "Équipe", description: "Commandes et valeur des articles attribuées à chaque employé.", permission: "analytics.sales.employee", icon: "♙" },
    { id: "stock_movements", title: "Mouvements de stock", category: "Stocks", description: "Mouvements nets et motifs enregistrés pour chaque produit.", permission: "analytics.stock", icon: "▤" },
    { id: "reservations", title: "Réservations", category: "Réservations", description: "Réservations et couverts attendus sur la période.", permission: "analytics.reservations", icon: "▣" }
  ];
  const ACCESS = [
    ["analytics.access", "Accéder au module Analyse"],
    ["analytics.overview", "Voir la synthèse générale"],
    ["analytics.sales", "Voir les rapports de ventes"],
    ["analytics.sales.employee", "Voir les ventes par employé"],
    ["analytics.stock", "Voir les mouvements de stock"],
    ["analytics.reservations", "Voir les réservations"],
    ["analytics.export", "Exporter les rapports"]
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
  function renderCatalog() {
    const host = $("analyticsReportCatalog");
    if (!host) return;
    const favorites = new Set(preferences.favorite_reports || []);
    host.innerHTML = visibleReports().map(report => `
      <button type="button" class="analytics-report-card ${currentReport === report.id ? "is-selected" : ""}" data-report="${esc(report.id)}">
        <span class="analytics-report-icon">${report.icon}</span>
        <span class="analytics-report-copy"><small>${esc(report.category)}</small><strong>${esc(report.title)}</strong><span>${esc(report.description)}</span></span>
        <span class="analytics-report-favorite" aria-label="${favorites.has(report.id) ? "Favori" : "Non favori"}">${favorites.has(report.id) ? "★" : "☆"}</span>
      </button>`).join("") || '<p class="analytics-empty">Aucun rapport visible. Modifie tes préférences.</p>';
    host.querySelectorAll("[data-report]").forEach(button => button.addEventListener("click", () => {
      currentReport = button.dataset.report;
      renderCatalog();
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
      product_name: "Produit", category_name: "Catégorie", quantity: "Quantité",
      employee_name: "Employé", movement_count: "Mouvements", reason: "Motif",
      net_quantity_change: "Variation nette", booking_day: "Date", status: "Statut",
      reservations_count: "Réservations", guests_count: "Couverts"
    };
    return '<div class="analytics-table-wrap"><table class="analytics-table"><thead><tr>' +
      columns.map(key => '<th>' + esc(labels[key] || key) + '</th>').join("") +
      '</tr></thead><tbody>' + rows.map(row => '<tr>' + columns.map(key => {
        let value = row[key];
        if (key === "ordered_items_amount") value = euro(value);
        else if (key === "day" || key === "booking_day") value = new Date(value + "T00:00:00").toLocaleDateString("fr-FR");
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
      return '<div class="analytics-bar-row"><div class="analytics-bar-label"><span>' + esc(row[labelKey] ?? "—") + '</span><strong>' + esc(valueKey === "ordered_items_amount" ? euro(value) : value.toLocaleString("fr-FR")) + '</strong></div><div class="analytics-bar-track"><span style="width:' + width + '%"></span></div></div>';
    }).join("") + '</div>';
  }
  function renderReport(data) {
    lastResult = data;
    const host = $("analyticsReportResult");
    if (!host) return;
    const title = reportById(currentReport)?.title || "Rapport";
    if (currentReport === "overview") {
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
    const rows = data.rows || [];
    let chart = "";
    if (currentReport === "orders_trend") chart = renderBars(rows,"day","ordered_items_amount");
    if (currentReport === "products") chart = renderBars(rows,"product_name","ordered_items_amount");
    if (currentReport === "employee_sales") chart = renderBars(rows,"employee_name","ordered_items_amount");
    if (currentReport === "stock_movements") chart = renderBars(rows,"product_name","movement_count");
    host.innerHTML = `<div class="analytics-result-heading"><div><span class="eyebrow">${esc(reportById(currentReport)?.category || "RAPPORT")}</span><h2>${esc(title)}</h2></div><span class="analytics-row-count">${rows.length} ligne(s)</span></div>${data.amount_semantics ? '<p class="analytics-disclaimer">Les montants correspondent à la valeur des articles commandés, et non aux encaissements.</p>' : ''}${chart}${renderRows(rows,currentReport)}`;
  }
  async function loadReport() {
    const api = client(), ctx = context(), report = reportById(currentReport);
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
      const { data, error } = await api.rpc("atlas_analytics_get_report", {
        p_restaurant_id: ctx.restaurantId,
        p_report_id: report.id,
        p_period_start: dates.start,
        p_period_end: dates.end,
        p_limit: 50
      });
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
      .map(row => row.map(value => '"' + String(value).replace(/"/g,'""') + '"').join(";")).join("\r\n");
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
      renderCatalog();
      $("analyticsExport").disabled = !isRestaurantOwner && !currentPermissions.has("analytics.export");
      const available = visibleReports();
      if (available.length && !available.some(report => report.id === currentReport)) currentReport = available[0].id;
      await loadAccessManager();
      if (available.length) await loadReport();
      else {
        $("analyticsReportResult").innerHTML = '<div class="analytics-empty">Aucun rapport disponible. Demande au propriétaire de configurer tes autorisations ou réactive un rapport dans tes préférences.</div>';
        status("Aucun rapport accessible.",true);
      }
    } catch (error) {
      status(error.message || "Impossible d'initialiser l'analyse.",true);
    }
  }
  function bind() {
    $("analyticsRefresh")?.addEventListener("click",loadReport);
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
        if (available.length && !available.some(report => report.id === currentReport)) { currentReport = available[0].id; await loadReport(); }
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
    });
    window.addEventListener("atlascloud:state",() => {
      if ($("analyticsSection")?.classList.contains("active")) loadReport();
    });
  }
  document.addEventListener("DOMContentLoaded",() => { bind(); initialize(); });
  window.AtlasAnalytics = { initialize, loadReport, reports: REPORTS };
})();