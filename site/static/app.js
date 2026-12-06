(() => {
  "use strict";

  const I18N = (window.SERAPH_I18N = window.SERAPH_I18N || { en: {} });
  const DATA_URL = "data/state.json";
  const REFRESH_MS = 60_000;
  const STORAGE = {
    lang: "seraph.lang.v1",
    region: "seraph.region.v1",
    favorites: "seraph.favorites.v1",
    collections: "seraph.collections.v1",
    activeCollection: "seraph.collection.v1",
    view: "seraph.view.v1",
    collapsed: "seraph.collapsed.v1",
    statuses: "seraph.statuses.v1",
    sort: "seraph.sort.v1",
    snoozed: "seraph.snoozed.v1",
  };
  const CATEGORY_ORDER = [
    "banking",
    "payments",
    "telecom",
    "messaging",
    "social",
    "ai",
    "cloud",
    "streaming",
    "gaming",
    "transport",
    "ecommerce",
    "gov",
  ];
  const STATUS_RANK = { major: 0, degraded: 1, unknown: 2, operational: 3 };
  const STATUS_FILTERS = new Set(["operational", "attention", "outage", "changed"]);
  const SORTS = new Set(["status", "name", "latency", "availability", "changed"]);
  const AVAILABILITY_WINDOW_MS = 24 * 60 * 60 * 1000;
  const MIN_AVAILABILITY_POINTS = 3;
  // Keep these targets aligned with internal/slo/slo.go and docs/SLO.md.
  const SLO_FRESHNESS_MS = 30 * 60 * 1000;
  const SLO_FRESHNESS_TARGET = 99;
  const SLO_COLLECTION_TARGET = 98;
  const SLO_AVAILABILITY_TARGET = 99.5;
  const SLO_WINDOW_DAYS = 30;
  const SLO_MIN_DAYS = 7;
  const STALE_AFTER_MS = 20 * 60 * 1000;
  const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
  const prefersReducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;

  const state = {
    lang: "en",
    region: "global",
    view: "all",
    query: "",
    favorites: new Set(),
    collections: [],
    activeCollection: "",
    refreshing: false,
    collapsed: new Set(),
    statusFilter: "",
    visibleCategories: [],
    snapshot: null,
    timer: null,
    baseline: {},
    changed: new Set(),
    lastStatuses: {},
    countdownTimer: null,
    nextRefreshAt: 0,
    pendingHash: false,
    selectedSlug: "",
    paletteOpen: false,
    paletteIndex: -1,
    paletteResults: [],
    sort: "status",
    snoozed: {},
    detailSlug: "",
    shortcutsOpen: false,
    sloOpen: false,
  };

  const els = {
    langToggle: document.getElementById("lang-toggle"),
    favicon: document.querySelector('link[rel="icon"]'),
    refresh: document.getElementById("refresh"),
    meta: document.getElementById("update-meta"),
    search: document.getElementById("search"),
    regions: document.getElementById("regions"),
    segmented: document.querySelector(".segmented"),
    summary: document.getElementById("summary"),
    overview: document.getElementById("overview"),
    slo: document.getElementById("slo"),
    sloGrid: document.getElementById("slo-grid"),
    sloOpen: document.getElementById("slo-open"),
    sloDialog: document.getElementById("slo-dialog"),
    sloDialogBody: document.getElementById("slo-dialog-body"),
    incidentsBanner: document.getElementById("incidents-banner"),
    countdown: document.getElementById("refresh-countdown"),
    statusLive: document.getElementById("status-live"),
    availability: document.getElementById("availability"),
    availabilityList: document.getElementById("availability-list"),
    updated: document.getElementById("updated"),
    banner: document.getElementById("banner"),
    bannerText: document.getElementById("banner-text"),
    retry: document.getElementById("retry"),
    groups: document.getElementById("groups"),
    empty: document.getElementById("empty"),
    backToTop: document.getElementById("back-to-top"),
    favoritesTools: document.getElementById("favorites-tools"),
    favoritesStatus: document.getElementById("favorites-status"),
    favoritesExport: document.getElementById("favorites-export"),
    favoritesImport: document.getElementById("favorites-import"),
    favoritesLink: document.getElementById("favorites-link"),
    favoritesFile: document.getElementById("favorites-file"),
    collectionSelect: document.getElementById("collection-select"),
    collectionNew: document.getElementById("collection-new"),
    collectionRename: document.getElementById("collection-rename"),
    collectionDelete: document.getElementById("collection-delete"),
    palette: document.getElementById("palette"),
    paletteInput: document.getElementById("palette-input"),
    paletteList: document.getElementById("palette-list"),
    paletteEmpty: document.getElementById("palette-empty"),
    statusFilters: document.getElementById("status-filters"),
    sortToggle: document.getElementById("sort-toggle"),
    sortMenu: document.getElementById("sort-menu"),
    sortCurrent: document.getElementById("sort-current"),
    shortcutsOpen: document.getElementById("shortcuts-open"),
    detail: document.getElementById("detail"),
    detailTitle: document.getElementById("detail-title"),
    detailBody: document.getElementById("detail-body"),
    shortcuts: document.getElementById("shortcuts"),
    shortcutsList: document.getElementById("shortcuts-list"),
  };

  function readStore(key) {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  function writeStore(key, value) {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      /* storage may be unavailable in private mode */
    }
  }

  const OVERLAY_CLOSE_MS = 220;

  function cancelOverlayClose(element) {
    if (!element) {
      return;
    }

    element.classList.remove("is-closing");

    if (element.closeTimer) {
      window.clearTimeout(element.closeTimer);
      element.closeTimer = null;
    }
  }

  function openOverlay(element) {
    if (!element) {
      return;
    }

    cancelOverlayClose(element);
    element.hidden = false;
  }

  function closeOverlay(element) {
    if (!element || element.hidden) {
      return;
    }

    if (prefersReducedMotion) {
      element.hidden = true;

      return;
    }

    element.classList.add("is-closing");

    if (element.closeTimer) {
      window.clearTimeout(element.closeTimer);
    }

    element.closeTimer = window.setTimeout(() => {
      element.classList.remove("is-closing");
      element.hidden = true;
      element.closeTimer = null;
    }, OVERLAY_CLOSE_MS);
  }

  function readViewState() {
    const params = new URLSearchParams(window.location.search);

    return {
      region: params.get("region"),
      view: params.get("view"),
      filter: params.get("filter"),
      query: params.get("q"),
      sort: params.get("sort"),
    };
  }

  function syncURL() {
    const params = new URLSearchParams();

    if (state.region && state.region !== "global") {
      params.set("region", state.region);
    }

    if (state.view === "favorites") {
      params.set("view", "favorites");
    }

    if (STATUS_FILTERS.has(state.statusFilter)) {
      params.set("filter", state.statusFilter);
    }

    if (SORTS.has(state.sort) && state.sort !== "status") {
      params.set("sort", state.sort);
    }

    if (state.query.trim()) {
      params.set("q", state.query.trim());
    }

    const search = params.toString();
    const url = `${window.location.pathname}${search ? `?${search}` : ""}${window.location.hash}`;

    try {
      window.history.replaceState(null, "", url);
    } catch {
      /* history may be unavailable in some embeddings */
    }
  }

  function applyURLState() {
    const urlState = readViewState();
    const region = urlState.region || "global";
    const view = urlState.view === "favorites" ? "favorites" : "all";
    const filter = STATUS_FILTERS.has(urlState.filter) ? urlState.filter : "";
    const query = urlState.query ?? "";
    const sort = SORTS.has(urlState.sort) ? urlState.sort : "status";

    if (region === state.region && view === state.view && filter === state.statusFilter && query === state.query && sort === state.sort) {
      return;
    }

    state.region = region;
    state.view = view;
    state.statusFilter = filter;
    state.query = query;
    state.sort = sort;
    els.search.value = state.query;

    renderWithTransition();
  }

  function collectionServices(items) {
    const slugs = new Set();

    for (const item of Array.isArray(items) ? items : []) {
      if (typeof item === "string" && SLUG_PATTERN.test(item)) {
        slugs.add(item);
      }
    }

    return [...slugs];
  }

  function normalizeCollection(entry, index) {
    if (!entry || typeof entry !== "object") {
      return null;
    }

    const id = typeof entry.id === "string" && entry.id.trim()
      ? entry.id.trim()
      : `collection-${index + 1}`;
    const name = typeof entry.name === "string" && entry.name.trim()
      ? entry.name.trim()
      : t("collectionDefaultName");

    return {
      id,
      name,
      services: collectionServices(entry.services),
    };
  }

  function loadCollections() {
    try {
      const raw = readStore(STORAGE.collections);

      if (raw) {
        const parsed = JSON.parse(raw);

        if (Array.isArray(parsed)) {
          const collections = parsed.map(normalizeCollection).filter(Boolean);

          if (collections.length > 0) {
            return collections;
          }
        }
      }
    } catch {
      // Fall through to the legacy favorites migration.
    }

    let legacy = [];

    try {
      const parsed = JSON.parse(readStore(STORAGE.favorites) || "[]");
      legacy = collectionServices(parsed);
    } catch {
      // Start with an empty default collection.
    }

    return [{ id: "default", name: t("favorites"), services: legacy }];
  }

  function activeCollection() {
    return state.collections.find((collection) => collection.id === state.activeCollection)
      || state.collections[0]
      || null;
  }

  function saveCollections() {
    writeStore(STORAGE.collections, JSON.stringify(state.collections));
  }

  function loadCollapsed() {
    try {
      const parsed = JSON.parse(readStore(STORAGE.collapsed) || "[]");
      return new Set(Array.isArray(parsed) ? parsed.filter((item) => typeof item === "string") : []);
    } catch {
      return new Set();
    }
  }

  function saveCollapsed() {
    writeStore(STORAGE.collapsed, JSON.stringify([...state.collapsed]));
  }

  function loadStatuses() {
    try {
      const parsed = JSON.parse(readStore(STORAGE.statuses) || "{}");
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return {};
      }

      const statuses = {};

      for (const [slug, status] of Object.entries(parsed)) {
        if (SLUG_PATTERN.test(slug) && typeof status === "string") {
          statuses[slug] = status;
        }
      }

      return statuses;
    } catch {
      return {};
    }
  }

  function saveStatuses(statuses) {
    writeStore(STORAGE.statuses, JSON.stringify(statuses));
  }

  function loadSnoozed() {
    try {
      const parsed = JSON.parse(readStore(STORAGE.snoozed) || "{}");
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return {};
      }

      const snoozed = {};

      for (const [slug, key] of Object.entries(parsed)) {
        if (SLUG_PATTERN.test(slug) && typeof key === "string") {
          snoozed[slug] = key;
        }
      }

      return snoozed;
    } catch {
      return {};
    }
  }

  function saveSnoozed() {
    writeStore(STORAGE.snoozed, JSON.stringify(state.snoozed));
  }

  function saveFavorites() {
    const active = activeCollection();

    if (active) {
      active.services = [...state.favorites].sort();
    }

    saveCollections();
    writeStore(STORAGE.favorites, JSON.stringify([...state.favorites]));
  }

  function favoriteSlugs(payload) {
    let items = [];

    if (Array.isArray(payload)) {
      items = payload;
    } else if (payload && Array.isArray(payload.services)) {
      items = payload.services;
    } else if (payload && Array.isArray(payload.favorites)) {
      items = payload.favorites;
    }

    const slugs = new Set();

    for (const item of items) {
      const slug = typeof item === "string" ? item : item?.slug;

      if (typeof slug === "string" && SLUG_PATTERN.test(slug)) {
        slugs.add(slug);
      }
    }

    return [...slugs];
  }

  function setFavoritesStatus(key, vars) {
    els.favoritesStatus.textContent = key ? t(key, vars) : "";
  }

  function renderFavoritesTools() {
    const active = state.view === "favorites";
    els.favoritesTools.hidden = !active;

    if (!active) {
      return;
    }

    const empty = state.favorites.size === 0;
    els.favoritesExport.disabled = empty;
    els.favoritesLink.disabled = empty;

    els.collectionSelect.replaceChildren(...state.collections.map((collection) => {
      const option = document.createElement("option");
      option.value = collection.id;
      option.textContent = collection.name;

      return option;
    }));
    els.collectionSelect.value = state.activeCollection;
    els.collectionDelete.disabled = state.collections.length < 2;
  }

  function setActiveCollection(id) {
    const collection = state.collections.find((item) => item.id === id);

    if (!collection) {
      return;
    }

    state.activeCollection = collection.id;
    state.favorites = new Set(collection.services);
    writeStore(STORAGE.activeCollection, state.activeCollection);
    render();
  }

  function createCollection() {
    const name = (window.prompt(t("collectionPromptNew"), t("collectionDefaultName")) || "").trim();

    if (!name) {
      return;
    }

    const id = crypto.randomUUID?.() || `collection-${Date.now()}`;

    state.collections.push({ id, name, services: [] });
    state.activeCollection = id;
    state.favorites = new Set();
    writeStore(STORAGE.activeCollection, state.activeCollection);
    saveFavorites();
    render();
    setFavoritesStatus("collectionCreated", { name });
  }

  function renameCollection() {
    const collection = activeCollection();

    if (!collection) {
      return;
    }

    const name = (window.prompt(t("collectionPromptRename"), collection.name) || "").trim();

    if (!name || name === collection.name) {
      return;
    }

    collection.name = name;
    saveCollections();
    render();
    setFavoritesStatus("collectionRenamed", { name });
  }

  function deleteCollection() {
    const collection = activeCollection();

    if (!collection) {
      return;
    }

    if (state.collections.length < 2) {
      setFavoritesStatus("collectionLast");

      return;
    }

    if (!window.confirm(t("collectionConfirmDelete", { name: collection.name }))) {
      return;
    }

    const name = collection.name;
    state.collections = state.collections.filter((item) => item.id !== collection.id);
    state.activeCollection = state.collections[0].id;
    state.favorites = new Set(state.collections[0].services);
    writeStore(STORAGE.activeCollection, state.activeCollection);
    saveFavorites();
    render();
    setFavoritesStatus("collectionDeleted", { name });
  }

  function exportFavorites() {
    if (state.favorites.size === 0) {
      setFavoritesStatus("favoritesNoFavorites");

      return;
    }

    const names = new Map((state.snapshot?.services || []).map((service) => [service.slug, service.name]));
    const services = [...state.favorites].sort().map((slug) => ({
      slug,
      name: names.get(slug) || slug,
    }));
    const payload = {
      version: 1,
      exported_at: new Date().toISOString(),
      collection: activeCollection()?.name || "",
      services,
    };
    const blob = new Blob([`${JSON.stringify(payload, null, 2)}\n`], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");

    link.href = url;
    link.download = `seraph-favorites-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
    setFavoritesStatus("favoritesExported", { count: services.length });
  }

  async function importFavoritesFile(file) {
    try {
      const payload = JSON.parse(await file.text());
      const slugs = favoriteSlugs(payload);

      if (slugs.length === 0) {
        setFavoritesStatus("favoritesImportEmpty");

        return;
      }

      const before = state.favorites.size;
      for (const slug of slugs) {
        state.favorites.add(slug);
      }

      saveFavorites();
      render();

      const added = state.favorites.size - before;
      setFavoritesStatus(
        added === 0 ? "favoritesImportedNone" : "favoritesImported",
        { count: added },
      );
    } catch {
      setFavoritesStatus("favoritesImportInvalid");
    }
  }

  async function copyFavoritesLink() {
    if (state.favorites.size === 0) {
      setFavoritesStatus("favoritesNoFavorites");

      return;
    }

    const url = new URL(window.location.href);
    url.hash = "";
    url.searchParams.set("services", [...state.favorites].sort().join(","));

    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error("clipboard unavailable");
      }

      await navigator.clipboard.writeText(url.toString());
      setFavoritesStatus("favoritesLinkCopied");
    } catch {
      window.prompt(t("favoritesLinkPrompt"), url.toString());
      setFavoritesStatus("favoritesLinkFailed");
    }
  }

  function applySharedFavorites() {
    const url = new URL(window.location.href);
    const raw = url.searchParams.get("services");

    if (!raw) {
      return;
    }

    const slugs = raw.split(",").map((slug) => slug.trim()).filter((slug) => SLUG_PATTERN.test(slug));
    url.searchParams.delete("services");
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);

    if (slugs.length === 0) {
      return;
    }

    for (const slug of slugs) {
      state.favorites.add(slug);
    }

    saveFavorites();
    state.view = "favorites";
    writeStore(STORAGE.view, state.view);
    setFavoritesStatus("favoritesImportedLink", { count: slugs.length });
  }

  function t(key, vars) {
    const dict = I18N[state.lang] || I18N.en || {};
    const fallback = I18N.en || {};
    let text = dict[key] ?? fallback[key] ?? key;

    if (vars) {
      for (const [name, value] of Object.entries(vars)) {
        text = text.replaceAll(`{${name}}`, String(value));
      }
    }

    return text;
  }

  function detectLanguage() {
    const saved = readStore(STORAGE.lang);
    if (saved === "en" || saved === "pt-br") {
      return saved;
    }

    return (navigator.language || "en").toLowerCase().startsWith("pt") ? "pt-br" : "en";
  }

  function regionLabel(code) {
    if (code === "global") {
      return t("regionGlobal");
    }

    if (code === "BR") {
      return t("regionBR");
    }

    try {
      const display = new Intl.DisplayNames([state.lang === "pt-br" ? "pt-BR" : "en"], { type: "region" });
      return display.of(code) || code;
    } catch {
      return code;
    }
  }

  function statusLabel(status) {
    const key = `status_${status}`;
    const dict = I18N[state.lang] || {};

    return dict[key] ? t(key) : t("status_unknown");
  }

  function categoryLabel(category) {
    return t(`category_${category}`);
  }

  function applyStaticTranslations() {
    document.documentElement.lang = state.lang;

    for (const node of document.querySelectorAll("[data-i18n]")) {
      node.textContent = t(node.dataset.i18n);
    }

    for (const node of document.querySelectorAll("[data-i18n-placeholder]")) {
      node.placeholder = t(node.dataset.i18nPlaceholder);
    }

    for (const node of document.querySelectorAll("[data-i18n-aria]")) {
      node.setAttribute("aria-label", t(node.dataset.i18nAria));
    }

    els.langToggle.setAttribute("aria-checked", String(state.lang === "pt-br"));
    els.langToggle.setAttribute("aria-label", t("language"));
    els.langToggle.dataset.lang = state.lang;
    els.bannerText.textContent = t("error");
    els.search.value = state.query;
  }

  function availableRegions() {
    const regions = new Set(["global"]);

    for (const service of state.snapshot?.services || []) {
      for (const region of service.regions || []) {
        regions.add(region);
      }
    }

    return [...regions].sort((a, b) => {
      if (a === "global") return -1;
      if (b === "global") return 1;
      return a.localeCompare(b);
    });
  }

  function renderRegions() {
    els.regions.replaceChildren();

    const regions = availableRegions();
    if (!regions.includes(state.region)) {
      state.region = "global";
    }

    els.regions.hidden = regions.length < 2;

    if (els.regions.hidden) {
      return;
    }

    for (const region of regions) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = regionLabel(region);
      button.dataset.region = region;
      button.setAttribute("aria-pressed", String(region === state.region));
      els.regions.append(button);
    }
  }

  function scopedServices() {
    return (state.snapshot?.services || []).filter((service) => {
      if (!(service.regions || []).includes(state.region)) {
        return false;
      }

      return state.view !== "favorites" || state.favorites.has(service.slug);
    });
  }

  function matchesStatus(service, filter) {
    if (filter === "changed") {
      return state.changed.has(service.slug);
    }

    if (filter === "operational") {
      return service.status === "operational";
    }

    if (filter === "attention") {
      return service.status === "degraded" || service.status === "unknown";
    }

    if (filter === "outage") {
      return service.status === "major";
    }

    return true;
  }

  function matchesFilters(service) {
    if (!(service.regions || []).includes(state.region)) {
      return false;
    }

    if (state.view === "favorites" && !state.favorites.has(service.slug)) {
      return false;
    }

    if (!matchesStatus(service, state.statusFilter)) {
      return false;
    }

    const query = state.query.trim().toLowerCase();
    if (!query) {
      return true;
    }

    const haystack = `${service.name} ${service.slug} ${categoryLabel(service.category)}`.toLowerCase();
    return haystack.includes(query);
  }

  function formatTime(value) {
    if (!value) {
      return t("never");
    }

    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      return t("never");
    }

    return new Intl.DateTimeFormat(state.lang === "pt-br" ? "pt-BR" : "en", {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(date);
  }

  function formatDate(value) {
    if (!value) {
      return t("never");
    }

    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      return t("never");
    }

    return new Intl.DateTimeFormat(state.lang === "pt-br" ? "pt-BR" : "en", {
      dateStyle: "medium",
    }).format(date);
  }

  function formatRelative(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      return "";
    }

    const diff = Math.max(0, Date.now() - date.getTime());
    if (diff < 60_000) {
      return t("justNow");
    }

    try {
      const formatter = new Intl.RelativeTimeFormat(
        state.lang === "pt-br" ? "pt-BR" : "en",
        { numeric: "auto" },
      );
      const minutes = Math.floor(diff / 60_000);

      if (minutes < 60) {
        return formatter.format(-minutes, "minute");
      }

      const hours = Math.floor(minutes / 60);
      if (hours < 24) {
        return formatter.format(-hours, "hour");
      }

      return formatter.format(-Math.floor(hours / 24), "day");
    } catch {
      return "";
    }
  }

  function formatDuration(value) {
    if (!value) {
      return "";
    }

    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      return "";
    }

    const minutes = Math.max(1, Math.floor((Date.now() - date.getTime()) / 60_000));
    if (minutes < 60) {
      return t("durationMinutes", { count: minutes });
    }

    const hours = Math.floor(minutes / 60);
    if (hours < 24) {
      return t("durationHours", { count: hours });
    }

    return t("durationDays", { count: Math.floor(hours / 24) });
  }

  function formatIncidentComponents(incident) {
    const names = Array.isArray(incident.components) ? incident.components : [];
    if (names.length === 0) {
      return "";
    }

    const limit = 3;
    const shown = names.slice(0, limit).join(", ");
    if (names.length <= limit) {
      return shown;
    }

    return `${shown} ${t("incidentMore", { count: names.length - limit })}`;
  }

  let incidentBubble = null;

  function incidentMetaText(incident) {
    const parts = [];

    const components = formatIncidentComponents(incident);
    if (components) {
      parts.push(t("incidentAffected", { components }));
    }

    const duration = formatDuration(incident.started_at);
    if (duration) {
      parts.push(t("incidentFor", { duration }));
    }

    if (incident.ends_at) {
      parts.push(t("incidentUntil", { time: formatTime(incident.ends_at) }));
    }

    return parts.join(" · ");
  }

  function incidentTooltip(incident) {
    if (!incidentBubble) {
      incidentBubble = document.createElement("div");
      incidentBubble.className = "incident-tooltip";
      incidentBubble.id = "incident-tooltip";
      incidentBubble.setAttribute("role", "tooltip");
      incidentBubble.hidden = true;
      document.body.append(incidentBubble);

      const hide = () => hideIncidentTooltip();
      window.addEventListener("scroll", hide, { passive: true });
      window.addEventListener("resize", hide);
    }

    incidentBubble.replaceChildren();

    if (incident.summary) {
      const summary = document.createElement("strong");
      summary.className = "incident-tooltip-summary";
      summary.textContent = incident.summary;
      incidentBubble.append(summary);
    }

    const meta = incidentMetaText(incident);
    if (meta) {
      const line = document.createElement("span");
      line.className = "incident-tooltip-meta";
      line.textContent = meta;
      incidentBubble.append(line);
    }

    return incidentBubble;
  }

  function showIncidentTooltip(anchor, incident) {
    const tooltip = incidentTooltip(incident);
    tooltip.hidden = false;

    const anchorRect = anchor.getBoundingClientRect();
    const rect = tooltip.getBoundingClientRect();
    const margin = 8;

    let left = anchorRect.left + anchorRect.width / 2 - rect.width / 2;
    left = Math.max(margin, Math.min(left, window.innerWidth - rect.width - margin));

    let top = anchorRect.top - rect.height - margin;
    if (top < margin) {
      top = anchorRect.bottom + margin;
    }

    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${top}px`;

    tooltip.getAnimations().forEach((animation) => animation.cancel());

    if (!prefersReducedMotion && typeof tooltip.animate === "function") {
      tooltip.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 140, easing: "ease-out" });
    }
  }

  function hideIncidentTooltip() {
    const tooltip = incidentBubble;
    if (!tooltip || tooltip.hidden) {
      return;
    }

    if (prefersReducedMotion || typeof tooltip.animate !== "function") {
      tooltip.hidden = true;

      return;
    }

    tooltip.getAnimations().forEach((animation) => animation.cancel());

    const animation = tooltip.animate(
      [{ opacity: 1 }, { opacity: 0 }],
      { duration: 120, easing: "ease-out" },
    );

    animation.onfinish = () => {
      tooltip.hidden = true;
    };
  }

  function impactLabel(impact) {
    const key = `impact_${impact || "unknown"}`;
    const dict = I18N[state.lang] || {};

    return dict[key] ? t(key) : impact || t("status_unknown");
  }

  function updateStatusLabel(status) {
    const key = `update_${status}`;
    const dict = I18N[state.lang] || {};

    return dict[key] ? t(key) : status;
  }

  function snoozeKey(incident) {
    if (!incident) {
      return "";
    }

    return incident.url || `${incident.started_at || ""}|${incident.summary || ""}`;
  }

  function isSnoozed(service) {
    return Boolean(service?.incident) && state.snoozed[service.slug] === snoozeKey(service.incident);
  }

  function toggleSnooze(service) {
    if (!service?.incident) {
      return;
    }

    const key = snoozeKey(service.incident);

    if (state.snoozed[service.slug] === key) {
      delete state.snoozed[service.slug];
      toast(t("unsnoozedToast", { name: service.name }));
    } else {
      state.snoozed[service.slug] = key;
      toast(t("snoozedToast", { name: service.name }));
    }

    saveSnoozed();
    render();
  }

  function latencyMetric(service) {
    return typeof service.latency_ms === "number" && service.latency_ms > 0
      ? service.latency_ms
      : -1;
  }

  function serviceSort(availability, a, b) {
    const rankA = STATUS_RANK[a.status] ?? 9;
    const rankB = STATUS_RANK[b.status] ?? 9;
    const changedA = state.changed.has(a.slug) ? 0 : 1;
    const changedB = state.changed.has(b.slug) ? 0 : 1;
    const snoozedA = isSnoozed(a) ? 1 : 0;
    const snoozedB = isSnoozed(b) ? 1 : 0;

    let primary = 0;

    switch (state.sort) {
      case "name":
        primary = a.name.localeCompare(b.name);
        break;
      case "latency":
        primary = latencyMetric(b) - latencyMetric(a);
        break;
      case "availability": {
        const statsA = availability.get(a.slug);
        const statsB = availability.get(b.slug);
        primary = (statsA ? statsA.availability : 101) - (statsB ? statsB.availability : 101);
        break;
      }
      case "changed":
        primary = changedA - changedB;
        break;
      default:
        primary = rankA - rankB;
        break;
    }

    if (primary !== 0) {
      return primary;
    }

    if (rankA !== rankB) {
      return rankA - rankB;
    }

    if (changedA !== changedB) {
      return changedA - changedB;
    }

    if (snoozedA !== snoozedB) {
      return snoozedA - snoozedB;
    }

    return a.name.localeCompare(b.name);
  }

  function sortOptionLabel(sort) {
    switch (sort) {
      case "name":
        return t("sortName");
      case "latency":
        return t("sortLatency");
      case "availability":
        return t("sortAvailability");
      case "changed":
        return t("sortChanged");
      default:
        return t("sortStatus");
    }
  }

  function renderStatusFilters() {
    if (!els.statusFilters) {
      return;
    }

    const filter = state.statusFilter || "";

    for (const button of els.statusFilters.querySelectorAll("button[data-filter]")) {
      button.setAttribute("aria-pressed", String((button.dataset.filter || "") === filter));
    }
  }

  function renderSortControl() {
    if (!els.sortToggle || !els.sortMenu) {
      return;
    }

    els.sortCurrent.textContent = `${t("sortLabel")}: ${sortOptionLabel(state.sort)}`;

    for (const option of els.sortMenu.querySelectorAll("[data-sort]")) {
      option.setAttribute("aria-selected", String(option.dataset.sort === state.sort));
    }
  }

  function openSortMenu() {
    els.sortMenu.hidden = false;
    els.sortToggle.setAttribute("aria-expanded", "true");
  }

  function closeSortMenu() {
    els.sortMenu.hidden = true;
    els.sortToggle.setAttribute("aria-expanded", "false");
  }

  function setSort(sort) {
    state.sort = SORTS.has(sort) ? sort : "status";
    writeStore(STORAGE.sort, state.sort);
    closeSortMenu();
    syncURL();
    renderWithTransition();
  }

  const faviconCanvas = document.createElement("canvas");
  faviconCanvas.width = 64;
  faviconCanvas.height = 64;

  let faviconImage = null;
  let faviconKey = "";

  function loadFavicon() {
    faviconImage = new Image();
    faviconImage.onload = () => {
      faviconKey = "";
      renderDocumentState();
    };
    faviconImage.src = "favicon.svg";
  }

  function statusColor(status) {
    switch (status) {
      case "major":
        return "#f87171";
      case "degraded":
        return "#fbbf24";
      default:
        return null;
    }
  }

  function paintFavicon(status) {
    const key = status || "none";
    if (key === faviconKey) {
      return;
    }

    faviconKey = key;

    if (!els.favicon) {
      return;
    }

    if (!faviconImage) {
      if (!status) {
        els.favicon.href = "favicon.svg";
      }

      return;
    }

    const context = faviconCanvas.getContext("2d");
    if (!context) {
      return;
    }

    context.clearRect(0, 0, 64, 64);
    context.drawImage(faviconImage, 0, 0, 64, 64);

    const color = statusColor(status);
    if (color) {
      context.beginPath();
      context.arc(49, 15, 12, 0, Math.PI * 2);
      context.fillStyle = color;
      context.fill();
      context.lineWidth = 4;
      context.strokeStyle = "#0b0f17";
      context.stroke();
    }

    els.favicon.href = faviconCanvas.toDataURL("image/png");
  }

  function renderDocumentState() {
    const services = scopedServices().filter((service) => !isSnoozed(service));
    const attention = services.filter(
      (service) => service.status === "major" || service.status === "degraded",
    ).length;
    const major = services.some((service) => service.status === "major");
    const degraded = services.some((service) => service.status === "degraded");

    document.title = attention > 0
      ? `(${attention}) seraph · status board`
      : "seraph · status board";

    paintFavicon(major ? "major" : degraded ? "degraded" : null);
  }

  let toastTimer = null;

  function toast(message) {
    let el = document.getElementById("toast");

    if (!el) {
      el = document.createElement("div");
      el.id = "toast";
      el.className = "toast";
      el.setAttribute("role", "status");
      el.setAttribute("aria-live", "polite");
      document.body.append(el);
    }

    el.textContent = message;
    el.classList.add("show");

    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => el.classList.remove("show"), 2200);
  }

  async function copyServiceLink(slug, name) {
    const url = `${window.location.origin}${window.location.pathname}#${slug}`;

    try {
      await navigator.clipboard.writeText(url);
      toast(t("linkCopied"));
    } catch {
      window.prompt(t("linkPrompt", { name }), url);
    }
  }

  function serviceBySlug(slug) {
    return (state.snapshot?.services || []).find((service) => service.slug === slug) || null;
  }

  function applyDeepLink() {
    const slug = decodeURIComponent((window.location.hash || "").replace(/^#/, "")).trim();
    if (!slug || !SLUG_PATTERN.test(slug)) {
      return false;
    }

    const service = serviceBySlug(slug);
    if (!service) {
      return false;
    }

    let needsRender = false;

    if (state.view === "favorites" && !state.favorites.has(slug)) {
      state.view = "all";
      writeStore(STORAGE.view, state.view);
      needsRender = true;
    }

    if (!(service.regions || []).includes(state.region)) {
      state.region = (service.regions || ["global"])[0];
      writeStore(STORAGE.region, state.region);
      needsRender = true;
    }

    if (state.statusFilter && !matchesStatus(service, state.statusFilter)) {
      state.statusFilter = "";
      needsRender = true;
    }

    if (needsRender) {
      syncURL();
      render();
    }

    const card = document.querySelector(`.card[data-slug="${CSS.escape(slug)}"]`);
    if (!card) {
      return false;
    }

    card.classList.add("card--focus");
    card.scrollIntoView({ behavior: prefersReducedMotion ? "auto" : "smooth", block: "center" });
    window.setTimeout(() => card.classList.remove("card--focus"), 2600);

    return true;
  }

  function requestDeepLink() {
    state.pendingHash = true;

    if (state.snapshot && applyDeepLink()) {
      state.pendingHash = false;
    }
  }

  function computeStatusChanges(snapshot) {
    const current = {};

    for (const service of snapshot.services || []) {
      if (typeof service.slug === "string") {
        current[service.slug] = service.status;
      }
    }

    const changed = new Set();

    for (const [slug, status] of Object.entries(current)) {
      if (state.baseline[slug] && state.baseline[slug] !== status) {
        changed.add(slug);
      }
    }

    state.changed = changed;

    const announcements = [];

    if (Object.keys(state.lastStatuses).length > 0) {
      for (const [slug, status] of Object.entries(current)) {
        if (state.lastStatuses[slug] && state.lastStatuses[slug] !== status) {
          const service = serviceBySlug(slug);
          announcements.push(service ? service.name : slug);
        }
      }
    }

    state.lastStatuses = current;
    saveStatuses(current);

    if (announcements.length > 0 && els.statusLive) {
      const names = announcements.slice(0, 3).join(", ");
      const suffix = announcements.length > 3 ? ` +${announcements.length - 3}` : "";
      els.statusLive.textContent = t("statusChanged", {
        count: announcements.length,
        names: `${names}${suffix}`,
      });
    }
  }

  function updateCountdown() {
    if (!els.countdown) {
      return;
    }

    if (document.hidden) {
      els.countdown.textContent = t("refreshPaused");

      return;
    }

    const remaining = Math.max(0, Math.round((state.nextRefreshAt - Date.now()) / 1000));
    els.countdown.textContent = remaining <= 0
      ? t("refreshNow")
      : t("refreshIn", { seconds: remaining });
  }

  function startCountdown() {
    if (state.countdownTimer) {
      window.clearInterval(state.countdownTimer);
    }

    state.countdownTimer = window.setInterval(updateCountdown, 1000);
    updateCountdown();
  }

  function allServices() {
    return state.snapshot?.services || [];
  }

  function paletteItem(service, index) {
    const item = document.createElement("li");
    item.className = "palette-item";
    item.id = `palette-option-${index}`;
    item.setAttribute("role", "option");
    item.setAttribute("aria-selected", "false");
    item.dataset.slug = service.slug;

    const dot = document.createElement("span");
    dot.className = `palette-dot palette-dot--${service.status || "unknown"}`;
    dot.setAttribute("aria-hidden", "true");

    const name = document.createElement("span");
    name.className = "palette-name";
    name.textContent = service.name;

    const meta = document.createElement("span");
    meta.className = "palette-meta";
    meta.textContent = `${categoryLabel(service.category)} · ${statusLabel(service.status)}`;

    item.append(dot, name, meta);
    item.addEventListener("click", () => selectPalette(index));

    return item;
  }

  function renderPalette(query) {
    const term = query.trim().toLowerCase();
    const results = allServices()
      .filter((service) => {
        if (!term) {
          return true;
        }

        return `${service.name} ${service.slug} ${categoryLabel(service.category)}`
          .toLowerCase()
          .includes(term);
      })
      .slice(0, 8);

    state.paletteResults = results;
    state.paletteIndex = results.length > 0 ? 0 : -1;

    els.paletteList.replaceChildren(...results.map((service, index) => paletteItem(service, index)));
    els.paletteEmpty.hidden = results.length > 0;
    updatePaletteActive();
  }

  function updatePaletteActive() {
    const items = [...els.paletteList.children];

    items.forEach((item, index) => {
      const active = index === state.paletteIndex;
      item.setAttribute("aria-selected", String(active));
      item.classList.toggle("is-active", active);
    });

    const active = items[state.paletteIndex];
    if (active) {
      els.paletteInput.setAttribute("aria-activedescendant", active.id);
      active.scrollIntoView({ block: "nearest" });
    } else {
      els.paletteInput.removeAttribute("aria-activedescendant");
    }
  }

  function movePalette(delta) {
    const count = state.paletteResults.length;
    if (count === 0) {
      return;
    }

    state.paletteIndex = (state.paletteIndex + delta + count) % count;
    updatePaletteActive();
  }

  function selectPalette(index) {
    const service = state.paletteResults[index];
    if (!service) {
      return;
    }

    closePalette();
    window.location.hash = service.slug;

    if (!applyDeepLink()) {
      state.selectedSlug = service.slug;
      applySelection(true);
    }
  }

  function openPalette() {
    if (!state.snapshot || !els.palette) {
      return;
    }

    closeShortcuts();
    closeDetail();
    closeSLODialog();
    state.paletteOpen = true;
    openOverlay(els.palette);
    els.paletteInput.value = "";
    renderPalette("");
    els.paletteInput.focus();
  }

  function closePalette() {
    if (!state.paletteOpen) {
      return;
    }

    state.paletteOpen = false;
    closeOverlay(els.palette);
    els.paletteInput.value = "";
    els.paletteInput.removeAttribute("aria-activedescendant");
  }

  function handlePaletteKey(event) {
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        event.stopPropagation();
        movePalette(1);
        break;
      case "ArrowUp":
        event.preventDefault();
        event.stopPropagation();
        movePalette(-1);
        break;
      case "Enter":
        event.preventDefault();
        event.stopPropagation();
        selectPalette(state.paletteIndex);
        break;
      case "Escape":
        event.preventDefault();
        event.stopPropagation();
        closePalette();
        break;
      case "Tab":
        event.preventDefault();
        event.stopPropagation();
        break;
      default:
        break;
    }
  }

  function visibleCards() {
    return [...els.groups.querySelectorAll(".card[data-slug]")]
      .filter((card) => card.offsetParent !== null);
  }

  function applySelection(scroll) {
    for (const card of els.groups.querySelectorAll(".card--selected")) {
      card.classList.remove("card--selected");
    }

    if (!state.selectedSlug) {
      return;
    }

    const card = document.querySelector(`.card[data-slug="${CSS.escape(state.selectedSlug)}"]`);
    if (!card) {
      state.selectedSlug = "";
      return;
    }

    card.classList.add("card--selected");

    if (scroll) {
      card.scrollIntoView({ behavior: prefersReducedMotion ? "auto" : "smooth", block: "nearest" });
    }
  }

  function moveSelection(delta) {
    const cards = visibleCards();
    if (cards.length === 0) {
      return;
    }

    const slugs = cards.map((card) => card.dataset.slug);
    const current = slugs.indexOf(state.selectedSlug);
    const next = current < 0
      ? (delta > 0 ? 0 : slugs.length - 1)
      : (current + delta + slugs.length) % slugs.length;

    state.selectedSlug = slugs[next];
    applySelection(true);
  }

  function selectedCard() {
    if (!state.selectedSlug) {
      return null;
    }

    return document.querySelector(`.card[data-slug="${CSS.escape(state.selectedSlug)}"]`);
  }

  function openSelected() {
    const link = selectedCard()?.querySelector(".card-link");
    if (link) {
      window.open(link.href, "_blank", "noopener");
    }
  }

  function toggleSelectedFavorite() {
    selectedCard()?.querySelector(".star")?.click();
  }

  function detailStatusLine(service) {
    const line = document.createElement("p");
    line.className = "detail-status";
    line.dataset.status = service.status || "unknown";

    const dot = document.createElement("span");
    dot.className = "dot";
    dot.setAttribute("aria-hidden", "true");

    line.append(dot, document.createTextNode(statusLabel(service.status)));

    return line;
  }

  function detailTags(service) {
    const tags = document.createElement("div");
    tags.className = "tags";

    const category = document.createElement("span");
    category.className = "tag";
    category.textContent = categoryLabel(service.category);
    tags.append(category);

    for (const region of service.regions || []) {
      const tag = document.createElement("span");
      tag.className = "tag tag--region";
      tag.textContent = regionLabel(region);
      tags.append(tag);
    }

    if (service.source) {
      const source = document.createElement("span");
      source.className = "tag tag--source";
      source.textContent = t("sourceLabel", { source: service.source });
      tags.append(source);
    }

    if (isSnoozed(service)) {
      const snoozed = document.createElement("span");
      snoozed.className = "tag tag--snoozed";
      snoozed.textContent = t("snoozedBadge");
      tags.append(snoozed);
    }

    return tags;
  }

  function detailHistory(service) {
    const stats = availabilityFor(service, snapshotNow());
    const section = document.createElement("section");
    section.className = "detail-section";

    const heading = document.createElement("h3");
    heading.textContent = t("detailAvailability");
    section.append(heading);

    const meta = document.createElement("p");
    meta.className = "detail-meta";
    meta.textContent = stats
      ? t("availability24h", { percent: formatAvailability(stats.availability) })
      : t("detailNotEnoughHistory");
    section.append(meta);

    if (stats) {
      const history = document.createElement("div");
      history.className = "history detail-history";
      history.setAttribute("aria-hidden", "true");

      for (const point of stats.pointsData.slice(-30)) {
        const cell = document.createElement("span");
        cell.dataset.status = point.status || "unknown";
        history.append(cell);
      }

      section.append(history);
    }

    return section;
  }

  function detailUpcoming(service) {
    const upcoming = service.upcoming_maintenance || [];
    if (upcoming.length === 0) {
      return null;
    }

    const section = document.createElement("section");
    section.className = "detail-section";

    const heading = document.createElement("h3");
    heading.textContent = t("detailUpcoming");
    section.append(heading);

    const list = document.createElement("ul");
    list.className = "detail-list";

    for (const window of upcoming) {
      const item = document.createElement("li");

      const label = document.createElement("span");
      label.textContent = window.summary || t("incidentMaintenance");

      const when = document.createElement("span");
      when.className = "detail-meta";

      const start = window.starts_at ? formatTime(window.starts_at) : "";
      const end = window.ends_at ? formatTime(window.ends_at) : "";
      when.textContent = end ? `${start} → ${end}` : start;

      item.append(label, when);

      if (window.url) {
        const link = document.createElement("a");
        link.href = window.url;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.className = "detail-link";
        link.textContent = t("openIncident");
        item.append(link);
      }

      list.append(item);
    }

    section.append(list);

    return section;
  }

  function detailFacts(service) {
    const section = document.createElement("section");
    section.className = "detail-section";

    const heading = document.createElement("h3");
    heading.textContent = t("detailFacts");
    section.append(heading);

    const list = document.createElement("dl");
    list.className = "detail-facts";

    const facts = [
      [t("latency"), typeof service.latency_ms === "number" && service.latency_ms > 0 ? `${service.latency_ms} ms` : "—"],
      [t("checked"), formatTime(service.observed_at)],
      [t("source"), service.source || "—"],
    ];

    for (const [label, value] of facts) {
      const term = document.createElement("dt");
      term.textContent = label;
      const description = document.createElement("dd");
      description.textContent = value;
      list.append(term, description);
    }

    section.append(list);

    const links = document.createElement("p");
    links.className = "detail-links";

    if (service.status_url) {
      const link = document.createElement("a");
      link.href = service.status_url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = t("openStatus", { name: service.name });
      links.append(link);
    }

    if (service.official_url) {
      const link = document.createElement("a");
      link.href = service.official_url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = t("openOfficial", { name: service.name });
      links.append(link);
    }

    if (links.childElementCount > 0) {
      section.append(links);
    }

    return section;
  }

  function openDetail(slug, focus = true) {
    const service = serviceBySlug(slug);
    if (!service || !els.detail) {
      if (state.detailSlug === slug) {
        closeDetail();
      }

      return;
    }

    state.detailSlug = slug;
    els.detailTitle.textContent = service.name;

    const body = els.detailBody;
    body.replaceChildren(detailStatusLine(service), detailTags(service));

    if (service.incident) {
      const section = document.createElement("section");
      section.className = "detail-section";

      const heading = document.createElement("h3");
      heading.textContent = t("detailIncident");
      section.append(heading, ...incidentContent(service));

      body.append(section);
    }

    const upcoming = detailUpcoming(service);
    if (upcoming) {
      body.append(upcoming);
    }

    body.append(detailHistory(service), detailFacts(service));

    openOverlay(els.detail);

    if (focus) {
      els.detail.querySelector("[data-detail-close]")?.focus?.();
    }
  }

  function closeDetail() {
    state.detailSlug = "";
    closeOverlay(els.detail);
  }

  function shortcutRows() {
    return [
      ["/", t("shortcutSearch")],
      ["Ctrl/Cmd+K", t("shortcutPalette")],
      ["j / k", t("shortcutNavigate")],
      ["s", t("shortcutFavorite")],
      ["Enter", t("shortcutOpen")],
      ["d", t("shortcutDetails")],
      ["?", t("shortcutHelp")],
      ["Esc", t("shortcutClose")],
    ];
  }

  function renderShortcuts() {
    els.shortcutsList.replaceChildren();

    for (const [key, label] of shortcutRows()) {
      const term = document.createElement("dt");
      const kbd = document.createElement("kbd");
      kbd.textContent = key;
      term.append(kbd);

      const description = document.createElement("dd");
      description.textContent = label;

      els.shortcutsList.append(term, description);
    }
  }

  function openShortcuts() {
    if (!els.shortcuts) {
      return;
    }

    closePalette();
    closeDetail();
    closeSLODialog();
    renderShortcuts();
    state.shortcutsOpen = true;
    openOverlay(els.shortcuts);
    els.shortcuts.querySelector("[data-shortcuts-close]")?.focus?.();
  }

  function closeShortcuts() {
    state.shortcutsOpen = false;
    closeOverlay(els.shortcuts);
  }

  function handleShortcut(event) {
    if (event.defaultPrevented) {
      return;
    }

    if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "k") {
      event.preventDefault();

      if (state.paletteOpen) {
        closePalette();
      } else {
        openPalette();
      }

      return;
    }

    if (event.metaKey || event.ctrlKey || event.altKey) {
      return;
    }

    if (state.paletteOpen) {
      if (event.key === "Escape") {
        event.preventDefault();
        closePalette();
      }

      return;
    }

    if (state.shortcutsOpen) {
      if (event.key === "Escape") {
        event.preventDefault();
        closeShortcuts();
      }

      return;
    }

    if (state.sloOpen) {
      if (event.key === "Escape") {
        event.preventDefault();
        closeSLODialog();
      }

      return;
    }

    if (state.detailSlug) {
      if (event.key === "Escape") {
        event.preventDefault();
        closeDetail();
      }

      return;
    }

    const target = event.target;
    const typing = target instanceof HTMLElement && (
      target.tagName === "INPUT"
      || target.tagName === "TEXTAREA"
      || target.tagName === "SELECT"
      || target.isContentEditable
    );

    if (event.key === "/" && !typing) {
      event.preventDefault();
      els.search.focus();
      els.search.select?.();

      return;
    }

    if (event.key === "Escape") {
      hideIncidentTooltip();
      closeSortMenu();

      if (state.selectedSlug) {
        state.selectedSlug = "";
        applySelection(false);
      }

      if (els.search.value) {
        els.search.value = "";
        state.query = "";
        syncURL();
        renderGroups();
      }

      if (target === els.search) {
        els.search.blur();
      }

      return;
    }

    if (typing) {
      return;
    }

    if (event.key === "?") {
      event.preventDefault();
      openShortcuts();

      return;
    }

    if (event.key === "j" || (event.key === "ArrowDown" && state.selectedSlug)) {
      event.preventDefault();
      moveSelection(1);

      return;
    }

    if (event.key === "k" || (event.key === "ArrowUp" && state.selectedSlug)) {
      event.preventDefault();
      moveSelection(-1);

      return;
    }

    if (!state.selectedSlug) {
      return;
    }

    if (event.key === "Enter" && (target === document.body || target === document.documentElement)) {
      event.preventDefault();
      openSelected();

      return;
    }

    if (event.key === "d") {
      event.preventDefault();
      openDetail(state.selectedSlug);

      return;
    }

    if (event.key === "s") {
      event.preventDefault();
      toggleSelectedFavorite();
    }
  }

  function renderIncidents() {
    if (!els.incidentsBanner) {
      return;
    }

    const services = scopedServices();
    const incidents = services.filter((service) => service.incident && !isSnoozed(service));
    const upcoming = services.filter(
      (service) => (service.upcoming_maintenance || []).length > 0,
    );
    const changed = services.filter((service) => state.changed.has(service.slug));
    const maintenance = incidents.filter(
      (service) => service.incident.kind === "maintenance",
    ).length;
    const active = incidents.length - maintenance;

    els.incidentsBanner.replaceChildren();

    if (incidents.length === 0 && upcoming.length === 0 && changed.length === 0) {
      els.incidentsBanner.hidden = true;

      return;
    }

    els.incidentsBanner.hidden = false;

    const head = document.createElement("div");
    head.className = "incidents-head";

    const title = document.createElement("h2");
    title.className = "incidents-title";

    const parts = [];
    if (active > 0) {
      parts.push(t("incidentsActive", { count: active }));
    }
    if (maintenance > 0) {
      parts.push(t("incidentsMaintenance", { count: maintenance }));
    }
    if (upcoming.length > 0) {
      parts.push(t("incidentsUpcoming", { count: upcoming.length }));
    }
    title.textContent = parts.length > 0 ? parts.join(" · ") : t("incidentsNone");
    head.append(title);

    const filter = document.createElement("button");
    filter.type = "button";
    filter.className = "ghost incidents-filter";
    filter.textContent = state.statusFilter === "attention"
      ? t("overviewClearFilter")
      : t("incidentsFilter");
    filter.addEventListener("click", () => toggleStatusFilter("attention"));
    head.append(filter);

    if (changed.length > 0) {
      const changedButton = document.createElement("button");
      changedButton.type = "button";
      changedButton.className = "ghost incidents-filter";
      changedButton.textContent = state.statusFilter === "changed"
        ? t("overviewClearFilter")
        : t("changedFilter", { count: changed.length });
      changedButton.addEventListener("click", () => toggleStatusFilter("changed"));
      head.append(changedButton);
    }

    els.incidentsBanner.append(head);

    const chips = incidents.map((service) => ({
      service,
      kind: service.incident.kind === "maintenance" ? "maintenance" : "incident",
      label: service.incident.kind === "maintenance"
        ? t("incidentMaintenance")
        : impactLabel(service.incident.impact),
    }));

    for (const service of upcoming) {
      const next = service.upcoming_maintenance[0];
      chips.push({
        service,
        kind: "upcoming",
        label: formatDate(next.starts_at),
      });
    }

    if (chips.length > 0) {
      const list = document.createElement("ul");
      list.className = "incidents-list";

      for (const entry of chips.slice(0, 10)) {
        const item = document.createElement("li");

        const button = document.createElement("button");
        button.type = "button";
        button.className = "incident-chip-btn";
        button.dataset.slug = entry.service.slug;
        button.dataset.status = entry.service.status;
        button.dataset.kind = entry.kind;

        const name = document.createElement("span");
        name.className = "incident-chip-name";
        name.textContent = entry.service.name;

        const kind = document.createElement("span");
        kind.className = "incident-chip-kind";
        kind.textContent = entry.label;

        button.append(name, kind);
        button.addEventListener("click", () => {
          openDetail(entry.service.slug);
        });
        item.append(button);
        list.append(item);
      }

      els.incidentsBanner.append(list);
    }
  }

  function snoozeButton(service) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "incident-snooze";

    const snoozed = isSnoozed(service);
    button.setAttribute("aria-pressed", String(snoozed));
    button.textContent = snoozed ? t("unsnooze") : t("snooze");
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      toggleSnooze(service);
    });

    return button;
  }

  function incidentContent(service) {
    const incident = service.incident;
    const nodes = [];

    const chips = document.createElement("div");
    chips.className = "incident-chips";

    const impact = document.createElement("span");
    impact.className = `incident-chip incident-chip--${incident.impact || "unknown"}`;
    impact.textContent = impactLabel(incident.impact);
    chips.append(impact);

    if (incident.kind === "maintenance") {
      const maintenance = document.createElement("span");
      maintenance.className = "incident-chip incident-chip--maintenance";
      maintenance.textContent = t("incidentMaintenance");
      chips.append(maintenance);
    }

    if (isSnoozed(service)) {
      const snoozed = document.createElement("span");
      snoozed.className = "incident-chip incident-chip--snoozed";
      snoozed.textContent = t("snoozedBadge");
      chips.append(snoozed);
    }

    nodes.push(chips);

    const summary = document.createElement(incident.url ? "a" : "p");
    summary.className = "incident-summary";
    summary.textContent = incident.summary || impactLabel(incident.impact);

    if (incident.url) {
      summary.href = incident.url;
      summary.target = "_blank";
      summary.rel = "noopener noreferrer";
    }

    nodes.push(summary);

    const meta = incidentMetaText(incident);
    if (meta) {
      const line = document.createElement("p");
      line.className = "incident-meta";
      line.textContent = meta;
      nodes.push(line);
    }

    if (Array.isArray(incident.updates) && incident.updates.length > 0) {
      const updates = document.createElement("ol");
      updates.className = "incident-updates";

      for (const update of incident.updates) {
        const item = document.createElement("li");
        item.className = "incident-update";

        const stamp = document.createElement(incident.url ? "a" : "span");
        stamp.className = "incident-update-meta";

        if (incident.url) {
          stamp.href = incident.url;
          stamp.target = "_blank";
          stamp.rel = "noopener noreferrer";
        }

        const bits = [];
        if (update.at) {
          bits.push(formatTime(update.at));
        }
        if (update.status) {
          bits.push(updateStatusLabel(update.status));
        }
        stamp.textContent = bits.join(" · ");

        item.append(stamp);

        if (update.body) {
          const body = document.createElement("p");
          body.className = "incident-update-body";
          body.textContent = update.body;
          item.append(body);
        }

        updates.append(item);
      }

      nodes.push(updates);
    }

    const actions = document.createElement("div");
    actions.className = "incident-actions";
    actions.append(snoozeButton(service));
    nodes.push(actions);

    return nodes;
  }

  function buildIncident(service) {
    const incident = service.incident;

    const control = document.createElement("span");
    control.className = "incident-control";

    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "incident-toggle";
    toggle.setAttribute("aria-label", t("incidentDetails", { name: service.name }));

    const icon =
      service.status === "major"
        ? '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6 6 18"/></svg>'
        : '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" focusable="false"><rect x="10.1" y="6" width="3.8" height="6.5" rx="1.9" fill="currentColor"/><circle cx="12" cy="16.5" r="2.2" fill="currentColor"/></svg>';
    toggle.innerHTML = icon;

    toggle.addEventListener("mouseenter", () => showIncidentTooltip(toggle, incident));
    toggle.addEventListener("focus", () => showIncidentTooltip(toggle, incident));
    toggle.addEventListener("mouseleave", hideIncidentTooltip);
    toggle.addEventListener("blur", hideIncidentTooltip);

    toggle.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      hideIncidentTooltip();
      openDetail(service.slug);
    });

    control.append(toggle);

    return control;
  }

  function buildCard(service) {
    const article = document.createElement("article");
    article.className = "card";
    article.dataset.status = service.status || "unknown";
    article.dataset.slug = service.slug;

    const targetURL = service.status_url || service.official_url;

    if (targetURL) {
      article.classList.add("card--linked");

      const link = document.createElement("a");
      link.className = "card-link";
      link.href = targetURL;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.setAttribute(
        "aria-label",
        t(service.status_url ? "openStatus" : "openOfficial", { name: service.name }),
      );
      article.append(link);
    }

    const header = document.createElement("header");

    const title = document.createElement("h3");
    title.textContent = service.name;

    const star = document.createElement("button");
    star.type = "button";
    star.className = "star";
    star.dataset.slug = service.slug;
    const favorite = state.favorites.has(service.slug);
    star.setAttribute("aria-pressed", String(favorite));
    star.setAttribute("aria-label", t(favorite ? "removeFavorite" : "addFavorite", { name: service.name }));
    star.textContent = favorite ? "★" : "☆";

    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "card-copy";
    copy.dataset.slug = service.slug;
    copy.setAttribute("aria-label", t("copyLink", { name: service.name }));
    copy.innerHTML = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M10 13a5 5 0 0 0 7.07 0l2.12-2.12a5 5 0 0 0-7.07-7.07L11 5"/><path d="M14 11a5 5 0 0 0-7.07 0L4.81 13.12a5 5 0 0 0 7.07 7.07L13 19"/></svg>';

    const detailsButton = document.createElement("button");
    detailsButton.type = "button";
    detailsButton.className = "card-details";
    detailsButton.dataset.slug = service.slug;
    detailsButton.setAttribute("aria-label", t("openDetails", { name: service.name }));
    detailsButton.innerHTML = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><circle cx="12" cy="8" r="0.6" fill="currentColor" stroke="none"/></svg>';

    const actions = document.createElement("div");
    actions.className = "card-actions";

    if (!service.incident) {
      actions.append(detailsButton);
    }

    actions.append(copy, star);

    header.append(title, actions);

    const status = document.createElement("p");
    status.className = "status";
    const dot = document.createElement("span");
    dot.className = "dot";
    dot.setAttribute("aria-hidden", "true");
    status.append(dot, document.createTextNode(statusLabel(service.status)));

    if (service.incident) {
      status.append(buildIncident(service));
    }

    const details = document.createElement("p");
    details.className = "details";

    const parts = [];
    if (typeof service.latency_ms === "number" && service.latency_ms > 0) {
      parts.push(`${t("latency")}: ${service.latency_ms} ms`);
    }

    const availability = availabilityFor(service, snapshotNow());
    if (availability) {
      parts.push(t("availability24h", { percent: formatAvailability(availability.availability) }));
    }

    parts.push(`${t("checked")}: ${formatTime(service.observed_at)}`);
    details.textContent = parts.join(" · ");

    const tags = document.createElement("div");
    tags.className = "tags";

    if (state.changed.has(service.slug)) {
      const changedTag = document.createElement("span");
      changedTag.className = "tag tag--changed";
      changedTag.textContent = t("changedBadge");
      tags.append(changedTag);
    }

    if (isSnoozed(service)) {
      const snoozedTag = document.createElement("span");
      snoozedTag.className = "tag tag--snoozed";
      snoozedTag.textContent = t("snoozedBadge");
      tags.append(snoozedTag);
    }

    const nextMaintenance = (service.upcoming_maintenance || [])[0];
    if (nextMaintenance) {
      const maintenanceTag = document.createElement("span");
      maintenanceTag.className = "tag tag--maintenance";
      maintenanceTag.textContent = t("maintenanceOn", { date: formatDate(nextMaintenance.starts_at) });
      tags.append(maintenanceTag);
    }

    const categoryTag = document.createElement("span");
    categoryTag.className = "tag";
    categoryTag.textContent = categoryLabel(service.category);
    tags.append(categoryTag);

    for (const region of service.regions || []) {
      const regionTag = document.createElement("span");
      regionTag.className = "tag tag--region";
      regionTag.textContent = regionLabel(region);
      tags.append(regionTag);
    }

    article.append(header, tags, status, details);

    if (service.error) {
      const error = document.createElement("p");
      error.className = "note";
      error.textContent = service.error;
      article.append(error);
    }

    if (Array.isArray(service.points) && service.points.length > 0) {
      const history = document.createElement("div");
      history.className = "history";
      history.setAttribute("aria-hidden", "true");

      for (const point of service.points.slice(-30)) {
        const cell = document.createElement("span");
        cell.dataset.status = point.status || "unknown";
        history.append(cell);
      }

      article.append(history);
    }

    return article;
  }

  function renderGroups() {
    els.groups.replaceChildren();

    const services = (state.snapshot?.services || []).filter(matchesFilters);
    const grouped = new Map();

    for (const service of services) {
      const key = service.category || "other";

      if (!grouped.has(key)) {
        grouped.set(key, []);
      }

      grouped.get(key).push(service);
    }

    const order = [...CATEGORY_ORDER.filter((category) => grouped.has(category))];
    for (const category of grouped.keys()) {
      if (!order.includes(category)) {
        order.push(category);
      }
    }

    state.visibleCategories = order;

    const availabilityNow = snapshotNow();

    for (const category of order) {
      const availability = new Map(
        grouped.get(category).map((service) => [service.slug, availabilityFor(service, availabilityNow)]),
      );
      const items = grouped.get(category).sort((a, b) => serviceSort(availability, a, b));
      const attentionCount = items.filter((service) => service.status !== "operational").length;
      const attentionByStatus = { major: 0, degraded: 0, unknown: 0 };

      for (const service of items) {
        if (service.status in attentionByStatus) {
          attentionByStatus[service.status]++;
        }
      }

      const label = categoryLabel(category);
      const collapsed = state.collapsed.has(category);
      const bodyId = `group-body-${category}`;

      const section = document.createElement("section");
      section.className = "group";
      section.dataset.category = category;

      if (collapsed) {
        section.classList.add("collapsed");
      }

      const head = document.createElement("button");
      head.type = "button";
      head.className = "group-head";
      head.setAttribute("aria-controls", bodyId);
      head.setAttribute("aria-expanded", String(!collapsed));
      head.setAttribute("aria-label", categoryAriaLabel(label, items.length, collapsed, attentionCount));

      const title = document.createElement("span");
      title.className = "group-title";
      title.textContent = label;

      const count = document.createElement("span");
      count.className = "count";
      count.textContent = String(items.length);

      head.append(title, count);

      for (const status of ["major", "degraded", "unknown"]) {
        const count = attentionByStatus[status];

        if (count === 0) {
          continue;
        }

        const alert = document.createElement("span");
        alert.className = `group-alert group-alert--${status}`;
        alert.textContent = String(count);
        alert.setAttribute("aria-label", t("attentionStatusCount", {
          count,
          status: statusLabel(status),
        }));
        head.append(alert);
      }

      const toggle = document.createElement("span");
      toggle.className = "group-toggle";
      toggle.setAttribute("aria-hidden", "true");
      toggle.innerHTML = '<span class="chevron"></span>';
      head.append(toggle);

      const body = document.createElement("div");
      body.className = "group-body";
      body.id = bodyId;
      body.setAttribute("aria-hidden", String(collapsed));

      const inner = document.createElement("div");
      inner.className = "group-body-inner";

      const grid = document.createElement("div");
      grid.className = "grid";

      for (const service of items) {
        grid.append(buildCard(service));
      }

      inner.append(grid);
      body.append(inner);

      head.addEventListener("click", () => {
        const isCollapsed = !section.classList.contains("collapsed");
        setGroupCollapsed(section, isCollapsed);

        if (isCollapsed) {
          state.collapsed.add(category);
        } else {
          state.collapsed.delete(category);
        }

        saveCollapsed();
        renderOverview();
      });

      section.append(head, body);
      els.groups.append(section);
    }

    updateSummary(services.length);
    renderOverview();
  }

  function setGroupCollapsed(section, collapsed) {
    const head = section.querySelector(".group-head");
    const body = section.querySelector(".group-body");
    const title = section.querySelector(".group-title");
    const count = section.querySelector(".count");
    const label = title?.textContent || section.dataset.category || "";
    const total = Number(count?.textContent || 0);
    const attention = [...section.querySelectorAll(".group-alert")]
      .reduce((sum, alert) => sum + Number(alert.textContent || 0), 0);

    section.classList.toggle("collapsed", collapsed);
    head?.setAttribute("aria-expanded", String(!collapsed));
    head?.setAttribute("aria-label", categoryAriaLabel(label, total, collapsed, attention));
    body?.setAttribute("aria-hidden", String(collapsed));
  }

  function categoryAriaLabel(label, count, collapsed, attention) {
    let text = t(collapsed ? "expandCategory" : "collapseCategory", { name: label, count });

    if (attention > 0) {
      text += ` · ${t("attentionCount", { count: attention })}`;
    }

    return text;
  }

  function overviewCard(label, value, meta, tone, onClick, pressed) {
    const card = document.createElement(onClick ? "button" : "article");
    card.className = `overview-card${tone ? ` overview-card--${tone}` : ""}`;

    if (onClick) {
      card.type = "button";
      card.classList.add("overview-card--action");
      card.setAttribute("aria-label", `${label}: ${value} · ${meta}`);
      card.addEventListener("click", onClick);

      if (typeof pressed === "boolean") {
        card.setAttribute("aria-pressed", String(pressed));

        if (pressed) {
          card.classList.add("overview-card--active");
        }
      }
    }

    const labelEl = document.createElement("span");
    labelEl.className = "overview-label";
    labelEl.textContent = label;

    const valueEl = document.createElement("strong");
    valueEl.className = "overview-value";
    valueEl.textContent = value;

    const metaEl = document.createElement("span");
    metaEl.className = "overview-meta";
    metaEl.textContent = meta;

    card.append(labelEl, valueEl, metaEl);

    return card;
  }

  function renderOverview() {
    const services = scopedServices();
    const total = services.length;
    const operational = services.filter((service) => service.status === "operational").length;
    const attention = services.filter(
      (service) => service.status === "degraded" || service.status === "unknown",
    ).length;
    const outage = services.filter((service) => service.status === "major").length;
    const categories = new Set(services.map((service) => service.category || "other")).size;
    const percent = total > 0 ? Math.round((operational / total) * 100) : 0;

    const allCollapsed = state.visibleCategories.length > 0
      && state.visibleCategories.every((category) => state.collapsed.has(category));
    const actionLabel = state.visibleCategories.length > 0
      ? t(allCollapsed ? "overviewExpandAll" : "overviewCollapseAll")
      : t("overviewNoGroups");

    const operationalMeta = total === 0
      ? t("overviewNoServices")
      : t("overviewPercent", { percent });
    const attentionMeta = total === 0
      ? t("overviewNoServices")
      : attention === 0
        ? t("overviewAllGood")
        : t("overviewNeedsAttention");
    const outageMeta = total === 0
      ? t("overviewNoServices")
      : outage === 0
        ? t("overviewNoOutages")
        : t("overviewNeedsAttention");

    els.overview.replaceChildren(
      overviewCard(
        t("overviewServices"),
        String(total),
        regionLabel(state.region),
        "",
      ),
      overviewCard(
        t("overviewOperational"),
        String(operational),
        operationalMeta,
        "ok",
      ),
      overviewCard(
        t("overviewAttention"),
        String(attention),
        attentionMeta,
        attention > 0 ? "attention" : "ok",
      ),
      overviewCard(
        t("overviewOutage"),
        String(outage),
        outageMeta,
        outage > 0 ? "outage" : "ok",
      ),
      overviewCard(
        t("overviewCategories"),
        String(categories),
        actionLabel,
        state.visibleCategories.length > 0 ? "action" : "",
        state.visibleCategories.length > 0 ? toggleAllCategories : null,
      ),
    );
  }

  function toggleStatusFilter(filter) {
    state.statusFilter = state.statusFilter === filter ? "" : filter;

    if (state.statusFilter) {
      const categories = new Set(
        scopedServices()
          .filter((service) => matchesStatus(service, state.statusFilter))
          .map((service) => service.category || "other"),
      );

      for (const category of categories) {
        state.collapsed.delete(category);
      }

      saveCollapsed();
    }

    syncURL();
    renderWithTransition();
  }

  function clearStatusFilter() {
    if (!state.statusFilter) {
      return;
    }

    state.statusFilter = "";
    syncURL();
    renderWithTransition();
  }

  function renderWithTransition() {
    if (prefersReducedMotion || typeof document.startViewTransition !== "function") {
      render();
      return;
    }

    document.startViewTransition(render);
  }

  function snapshotNow() {
    const generated = Date.parse(state.snapshot?.generated_at || "");

    return Number.isNaN(generated) ? Date.now() : generated;
  }

  function availabilityFor(service, now) {
    const cutoff = now - AVAILABILITY_WINDOW_MS;
    const points = (service.points || []).filter((point) => {
      const at = Date.parse(point.at);
      return !Number.isNaN(at) && at >= cutoff && at <= now + 60_000;
    });

    if (points.length < MIN_AVAILABILITY_POINTS) {
      return null;
    }

    const operational = points.filter((point) => point.status === "operational").length;

    return {
      points: points.length,
      pointsData: points,
      availability: (operational / points.length) * 100,
    };
  }

  function formatAvailability(value) {
    return value >= 100 ? "100" : value.toFixed(1);
  }

  function renderAvailability() {
    const now = snapshotNow();

    const ranked = scopedServices()
      .map((service) => {
        const stats = availabilityFor(service, now);

        if (!stats) {
          return null;
        }

        return {
          service,
          points: stats.points,
          pointsData: stats.pointsData,
          availability: stats.availability,
        };
      })
      .filter(Boolean)
      .sort((left, right) => (
        right.availability - left.availability
        || right.points - left.points
        || left.service.name.localeCompare(right.service.name)
      ))
      .slice(0, 3);

    if (ranked.length === 0) {
      els.availability.hidden = true;
      els.availabilityList.replaceChildren();

      return;
    }

    els.availability.hidden = false;
    els.availabilityList.replaceChildren(...ranked.map((item, index) => availabilityRow(item, index)));
  }

  function availabilityRow(item, index) {
    const row = document.createElement("li");
    row.className = "availability-item";

    const rank = document.createElement("span");
    rank.className = "availability-rank";
    rank.textContent = String(index + 1);

    const info = document.createElement("span");
    info.className = "availability-info";

    const name = document.createElement("strong");
    name.className = "availability-name";
    name.textContent = item.service.name;

    const meta = document.createElement("span");
    meta.className = "availability-meta";
    meta.textContent = t("availabilitySamples", { count: item.points });

    info.append(name, meta);

    const history = document.createElement("div");
    history.className = "history availability-history";
    history.setAttribute("aria-hidden", "true");

    for (const point of item.pointsData.slice(-30)) {
      const cell = document.createElement("span");
      cell.dataset.status = point.status || "unknown";
      history.append(cell);
    }

    const availability = Math.max(0, Math.min(100, item.availability));

    const value = document.createElement("strong");
    value.className = "availability-value";
    value.textContent = `${formatAvailability(availability)}%`;

    row.append(rank, info, history, value);

    return row;
  }

  function formatSloPercent(value) {
    const safe = Number.isFinite(value) ? value : 0;

    return new Intl.NumberFormat(state.lang === "pt-br" ? "pt-BR" : "en", {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    }).format(safe);
  }

  function formatDay(value) {
    const date = new Date(`${value}T00:00:00Z`);
    if (Number.isNaN(date.getTime())) {
      return "";
    }

    return new Intl.DateTimeFormat(state.lang === "pt-br" ? "pt-BR" : "en", {
      dateStyle: "medium",
      timeZone: "UTC",
    }).format(date);
  }

  function formatAge(value) {
    const minutes = Math.max(0, Math.floor(value / 60_000));
    if (minutes < 1) {
      return t("justNow");
    }

    if (minutes < 60) {
      return t("durationMinutes", { count: minutes });
    }

    const hours = Math.floor(minutes / 60);
    if (hours < 24) {
      return t("durationHours", { count: hours });
    }

    return t("durationDays", { count: Math.floor(hours / 24) });
  }

  function sloHistoryDays() {
    const raw = Array.isArray(state.snapshot?.slo_history) ? state.snapshot.slo_history : [];

    return raw
      .filter((day) => day && typeof day.date === "string")
      .map((day) => ({
        date: day.date,
        freshnessSeconds: Number(day.freshness_seconds) || 0,
        freshnessPassSeconds: Number(day.freshness_pass_seconds) || 0,
        sourcesOK: Number(day.sources_ok) || 0,
        sourcesFailed: Number(day.sources_failed) || 0,
        runs: Number(day.runs) || 0,
      }))
      .sort((a, b) => a.date.localeCompare(b.date))
      .slice(-SLO_WINDOW_DAYS);
  }

  function sloSeries(days) {
    return days
      .map((day) => {
        const total = day.sourcesOK + day.sourcesFailed;

        return {
          date: day.date,
          freshness: day.freshnessSeconds > 0
            ? (day.freshnessPassSeconds / day.freshnessSeconds) * 100
            : null,
          collection: total > 0 ? (day.sourcesOK / total) * 100 : null,
        };
      })
      .filter((day) => day.freshness !== null || day.collection !== null);
  }

  function sloAttainment(days) {
    let freshSeconds = 0;
    let freshPass = 0;
    let sourcesOK = 0;
    let sourcesFailed = 0;
    let dataDays = 0;

    for (const day of days) {
      freshSeconds += day.freshnessSeconds;
      freshPass += day.freshnessPassSeconds;
      sourcesOK += day.sourcesOK;
      sourcesFailed += day.sourcesFailed;

      if (day.sourcesOK + day.sourcesFailed > 0) {
        dataDays++;
      }
    }

    const freshness = freshSeconds > 0 ? (freshPass / freshSeconds) * 100 : 0;
    const collection = (sourcesOK + sourcesFailed) > 0
      ? (sourcesOK / (sourcesOK + sourcesFailed)) * 100
      : 0;
    const enough = dataDays >= SLO_MIN_DAYS;

    return {
      freshness,
      collection,
      dataDays,
      enough,
      freshnessMet: enough && freshness >= SLO_FRESHNESS_TARGET,
      collectionMet: enough && collection >= SLO_COLLECTION_TARGET,
    };
  }

  function sloCurrent() {
    const snapshot = state.snapshot;
    const generated = Date.parse(snapshot?.generated_at || "");
    const age = Number.isNaN(generated) ? 0 : Math.max(0, Date.now() - generated);
    const ok = Number(snapshot?.sources?.ok) || 0;
    const failed = Number(snapshot?.sources?.failed) || 0;
    const total = ok + failed;
    const collection = total > 0 ? (ok / total) * 100 : 0;

    return {
      age,
      freshnessPass: !Number.isNaN(generated) && age <= SLO_FRESHNESS_MS,
      ok,
      failed,
      total,
      collection,
      collectionPass: total > 0 && collection >= SLO_COLLECTION_TARGET,
    };
  }

  function sloAvailability() {
    const now = snapshotNow();
    let count = 0;
    let sum = 0;
    let min = Infinity;
    let below = 0;

    for (const service of state.snapshot?.services || []) {
      const stats = availabilityFor(service, now);
      if (!stats) {
        continue;
      }

      count++;
      sum += stats.availability;
      min = Math.min(min, stats.availability);

      if (stats.availability < SLO_AVAILABILITY_TARGET) {
        below++;
      }
    }

    if (count === 0) {
      return null;
    }

    return { count, average: sum / count, min, below };
  }

  function sloStatus(kind, label) {
    const status = document.createElement("span");
    status.className = "status slo-status";
    status.dataset.status = kind;

    const dot = document.createElement("span");
    dot.className = "dot";
    dot.setAttribute("aria-hidden", "true");

    status.append(dot, document.createTextNode(label));

    return status;
  }

  function sloTag(label) {
    const tag = document.createElement("span");
    tag.className = "tag";
    tag.textContent = label;

    return tag;
  }

  function sloHistoryStatus(met, enough) {
    if (!enough) {
      return sloStatus("unknown", t("sloCollectingShort"));
    }

    return sloStatus(met ? "operational" : "major", met ? t("sloPass") : t("sloFail"));
  }

  function shiftDate(date, days) {
    const value = new Date(`${date}T00:00:00Z`);
    value.setUTCDate(value.getUTCDate() + days);

    return value.toISOString().slice(0, 10);
  }

  function sloHistoryStrip(series, key, target, label) {
    const strip = document.createElement("div");
    strip.className = "history slo-history";
    strip.setAttribute("role", "img");
    strip.setAttribute("aria-label", label);

    if (series.length === 0) {
      strip.classList.add("slo-history--empty");
      strip.textContent = t("sloNoHistory");

      return strip;
    }

    const end = series[series.length - 1].date;
    const byDate = new Map(series.map((day) => [day.date, day]));

    for (let offset = SLO_WINDOW_DAYS - 1; offset >= 0; offset--) {
      const date = shiftDate(end, -offset);
      const day = byDate.get(date);
      const value = day ? day[key] : null;
      const cell = document.createElement("span");

      if (value === null || value === undefined) {
        cell.dataset.status = "unknown";
        cell.title = `${formatDay(date)} · ${t("sloNoData")}`;
      } else {
        cell.dataset.status = value >= target ? "operational" : "degraded";
        cell.title = `${formatDay(date)} · ${formatSloPercent(value)}%`;
      }

      strip.append(cell);
    }

    return strip;
  }

  function sloBadge(met, enough, days) {
    const badge = document.createElement("span");

    if (!enough) {
      badge.className = "slo-badge slo-badge--collecting";
      badge.textContent = t("sloCollecting", { days, min: SLO_MIN_DAYS });

      return badge;
    }

    if (met) {
      badge.className = "slo-badge slo-badge--met";
      badge.textContent = t("sloMet");

      return badge;
    }

    badge.className = "slo-badge slo-badge--below";
    badge.textContent = t("sloBelow");

    return badge;
  }

  function sloCard({ label, value, meta, tone, pill, spark, footer }) {
    const card = document.createElement("article");
    card.className = `overview-card slo-card${tone ? ` overview-card--${tone}` : ""}`;

    const head = document.createElement("div");
    head.className = "slo-card-head";

    const labelEl = document.createElement("span");
    labelEl.className = "overview-label";
    labelEl.textContent = label;

    head.append(labelEl);

    if (pill) {
      head.append(pill);
    }

    const valueEl = document.createElement("strong");
    valueEl.className = "overview-value";
    valueEl.textContent = value;

    const metaEl = document.createElement("span");
    metaEl.className = "overview-meta";
    metaEl.textContent = meta;

    card.append(head, valueEl, metaEl);

    if (spark) {
      card.append(spark);
    }

    if (footer) {
      card.append(footer);
    }

    return card;
  }

  function sloFooter(percent, met, enough, days) {
    const foot = document.createElement("div");
    foot.className = "slo-foot";

    const windowEl = document.createElement("span");
    windowEl.className = "slo-window";
    windowEl.textContent = days > 0
      ? t("sloWindow", { percent: formatSloPercent(percent) })
      : t("sloWindowEmpty");

    foot.append(windowEl, sloBadge(met, enough, days));

    return foot;
  }

  function renderSLO() {
    if (!els.slo) {
      return;
    }

    if (!state.snapshot || !Array.isArray(state.snapshot.services)) {
      els.slo.hidden = true;

      return;
    }

    const current = sloCurrent();
    const days = sloHistoryDays();
    const series = sloSeries(days);
    const attainment = sloAttainment(days);
    const availability = sloAvailability();

    const freshnessCard = sloCard({
      label: t("sloFreshness"),
      value: formatAge(current.age),
      meta: t("sloTargetFreshness"),
      tone: current.freshnessPass ? "ok" : "outage",
      pill: sloStatus(
        current.freshnessPass ? "operational" : "major",
        current.freshnessPass ? t("sloPass") : t("sloFail"),
      ),
      spark: sloHistoryStrip(series, "freshness", SLO_FRESHNESS_TARGET, t("sloChartFreshness")),
      footer: sloFooter(
        attainment.freshness,
        attainment.freshnessMet,
        attainment.enough,
        attainment.dataDays,
      ),
    });

    const collectionCard = sloCard({
      label: t("sloCollection"),
      value: `${formatSloPercent(current.collection)}%`,
      meta: t("sloSources", { ok: current.ok, total: current.total }),
      tone: current.collectionPass ? "ok" : "outage",
      pill: sloStatus(
        current.collectionPass ? "operational" : "major",
        current.collectionPass ? t("sloPass") : t("sloFail"),
      ),
      spark: sloHistoryStrip(series, "collection", SLO_COLLECTION_TARGET, t("sloChartCollection")),
      footer: sloFooter(
        attainment.collection,
        attainment.collectionMet,
        attainment.enough,
        attainment.dataDays,
      ),
    });

    const note = document.createElement("p");
    note.className = "slo-note";
    note.textContent = t("sloInformational");

    const availabilityCard = sloCard({
      label: t("sloServices24h"),
      value: availability ? `${formatSloPercent(availability.average)}%` : "—",
      meta: availability
        ? t("sloServices24hMeta", {
          min: formatSloPercent(availability.min),
          count: availability.count,
        })
        : t("sloNoSamples"),
      tone: "",
      pill: sloTag(t("sloInfo")),
      spark: null,
      footer: note,
    });

    els.sloGrid.replaceChildren(freshnessCard, collectionCard, availabilityCard);
    els.slo.hidden = false;
  }

  function renderSLODialog() {
    if (!els.sloDialogBody) {
      return;
    }

    const current = sloCurrent();
    const days = sloHistoryDays();
    const series = sloSeries(days);
    const attainment = sloAttainment(days);
    const availability = sloAvailability();

    const body = els.sloDialogBody;
    body.replaceChildren();

    const tableSection = document.createElement("section");
    tableSection.className = "slo-dialog-section";

    const table = document.createElement("table");
    table.className = "slo-table";

    const thead = document.createElement("thead");
    const headRow = document.createElement("tr");

    for (const key of [
      "sloTableSli",
      "sloTableCurrent",
      "sloTableWindow",
      "sloTableTarget",
      "sloTableStatus",
    ]) {
      const th = document.createElement("th");
      th.scope = "col";
      th.textContent = t(key);
      headRow.append(th);
    }

    thead.append(headRow);

    const tbody = document.createElement("tbody");
    const rows = [
      {
        label: t("sloFreshness"),
        current: formatAge(current.age),
        window: attainment.dataDays > 0 ? `${formatSloPercent(attainment.freshness)}%` : "—",
        target: t("sloTargetFreshnessLong"),
        status: sloHistoryStatus(attainment.freshnessMet, attainment.enough),
      },
      {
        label: t("sloCollection"),
        current: `${formatSloPercent(current.collection)}%`,
        window: attainment.dataDays > 0 ? `${formatSloPercent(attainment.collection)}%` : "—",
        target: t("sloTargetCollection"),
        status: sloHistoryStatus(attainment.collectionMet, attainment.enough),
      },
      {
        label: t("sloServices24h"),
        current: availability ? `${formatSloPercent(availability.average)}%` : "—",
        window: "—",
        target: t("sloInformational"),
        status: sloTag(t("sloInfo")),
      },
      {
        label: t("sloAvailability"),
        current: "—",
        window: "—",
        target: t("sloTargetAvailability"),
        status: sloTag(t("sloExternal")),
      },
    ];

    for (const row of rows) {
      const tr = document.createElement("tr");

      for (const value of [row.label, row.current, row.window, row.target]) {
        const td = document.createElement("td");
        td.textContent = value;
        tr.append(td);
      }

      const statusCell = document.createElement("td");
      statusCell.append(row.status);
      tr.append(statusCell);
      tbody.append(tr);
    }

    table.append(thead, tbody);
    tableSection.append(table);
    body.append(tableSection);

    const chartSection = document.createElement("section");
    chartSection.className = "slo-dialog-section";

    const chartTitle = document.createElement("h3");
    chartTitle.textContent = t("sloChartTitle");
    chartSection.append(chartTitle);

    if (series.length === 0) {
      const empty = document.createElement("p");
      empty.className = "slo-note-block";
      empty.textContent = t("sloNoHistory");
      chartSection.append(empty);
    } else {
      for (const [key, target, label, percent] of [
        ["freshness", SLO_FRESHNESS_TARGET, t("sloChartFreshness"), attainment.freshness],
        ["collection", SLO_COLLECTION_TARGET, t("sloChartCollection"), attainment.collection],
      ]) {
        const head = document.createElement("div");
        head.className = "slo-chart-head";

        const name = document.createElement("span");
        name.textContent = key === "freshness" ? t("sloFreshness") : t("sloCollection");

        const value = document.createElement("span");
        value.className = "slo-window";
        value.textContent = attainment.dataDays > 0
          ? t("sloWindow", { percent: formatSloPercent(percent) })
          : t("sloWindowEmpty");

        head.append(name, value);

        const strip = sloHistoryStrip(series, key, target, label);
        strip.classList.add("slo-history--modal");
        chartSection.append(head, strip);
      }

      const range = document.createElement("p");
      range.className = "slo-chart-range";
      const end = series[series.length - 1].date;
      range.textContent = t("sloRange", {
        first: formatDay(shiftDate(end, -(SLO_WINDOW_DAYS - 1))),
        last: formatDay(end),
      });
      chartSection.append(range);
    }

    body.append(chartSection);

    const budgetSection = document.createElement("section");
    budgetSection.className = "slo-dialog-section";

    const budgetTitle = document.createElement("h3");
    budgetTitle.textContent = t("sloErrorBudgetTitle");

    const budget = document.createElement("ul");
    budget.className = "slo-budget";

    for (const key of ["sloErrorBudgetFreshness", "sloErrorBudgetCollection"]) {
      const li = document.createElement("li");
      li.textContent = t(key);
      budget.append(li);
    }

    const policyTitle = document.createElement("h3");
    policyTitle.textContent = t("sloPolicyTitle");

    const policy = document.createElement("ul");
    policy.className = "slo-policy";

    for (const key of ["sloPolicyBurn", "sloPolicyExhausted"]) {
      const li = document.createElement("li");
      li.textContent = t(key);
      policy.append(li);
    }

    budgetSection.append(budgetTitle, budget, policyTitle, policy);
    body.append(budgetSection);

    const notes = document.createElement("section");
    notes.className = "slo-dialog-section";

    for (const key of ["sloHistoryNote", "sloAvailabilityNote"]) {
      const paragraph = document.createElement("p");
      paragraph.className = "slo-note-block";
      paragraph.textContent = t(key);
      notes.append(paragraph);
    }

    const docs = document.createElement("p");
    docs.className = "slo-docs";

    const link = document.createElement("a");
    link.href = t("sloDocs");
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = t("sloDocsLabel");
    docs.append(link);
    notes.append(docs);
    body.append(notes);
  }

  function openSLODialog() {
    if (!els.sloDialog) {
      return;
    }

    closePalette();
    closeDetail();
    closeShortcuts();
    state.sloOpen = true;
    renderSLODialog();
    openOverlay(els.sloDialog);
    els.sloDialog.querySelector("[data-slo-close]")?.focus?.();
  }

  function closeSLODialog() {
    state.sloOpen = false;
    closeOverlay(els.sloDialog);
  }

  function toggleAllCategories() {
    if (state.visibleCategories.length === 0) {
      return;
    }

    const allCollapsed = state.visibleCategories.every(
      (category) => state.collapsed.has(category),
    );
    const nextCollapsed = !allCollapsed;
    const sections = new Map(
      [...els.groups.querySelectorAll(".group")].map((section) => [section.dataset.category, section]),
    );

    for (const category of state.visibleCategories) {
      if (nextCollapsed) {
        state.collapsed.add(category);
      } else {
        state.collapsed.delete(category);
      }

      const section = sections.get(category);
      if (section) {
        setGroupCollapsed(section, nextCollapsed);
      }
    }

    saveCollapsed();
    renderOverview();
  }

  function updateSummary(shown) {
    const inRegion = scopedServices();

    const total = state.view === "favorites"
      ? inRegion.filter((service) => state.favorites.has(service.slug)).length
      : inRegion.length;

    const regions = availableRegions();
    const key = regions.length > 1 ? "summary" : "summarySingle";
    const vars = { count: shown, total };

    if (key === "summary") {
      vars.region = regionLabel(state.region);
    }

    els.summary.textContent = t(key, vars);

    els.empty.hidden = shown > 0;
    if (shown === 0) {
      if (state.statusFilter === "attention") {
        els.empty.textContent = t("emptyAttention");
      } else if (state.statusFilter === "operational") {
        els.empty.textContent = t("emptyOperational");
      } else if (state.statusFilter === "outage") {
        els.empty.textContent = t("emptyOutage");
      } else if (state.statusFilter === "changed") {
        els.empty.textContent = t("emptyChanged");
      } else {
        els.empty.textContent = state.view === "favorites" && state.snapshot
          ? t("emptyFavorites")
          : t("empty");
      }
    }
  }

  function render() {
    renderRegions();
    renderGroups();
    applySelection(false);
    renderIncidents();
    renderAvailability();
    renderSLO();
    renderFavoritesTools();
    renderStatusFilters();
    renderSortControl();
    renderDocumentState();

    if (state.detailSlug) {
      openDetail(state.detailSlug, false);
    }

    if (state.sloOpen) {
      renderSLODialog();
    }

    const generated = state.snapshot?.generated_at;
    const absolute = formatTime(generated);
    const relative = generated ? formatRelative(generated) : "";
    const parsed = generated ? Date.parse(generated) : Number.NaN;
    const stale = !Number.isNaN(parsed) && Date.now() - parsed > STALE_AFTER_MS;

    els.updated.textContent = relative
      ? `${absolute} · ${relative}${stale ? ` · ${t("stale")}` : ""}`
      : absolute;
    els.updated.dateTime = generated || "";
    els.updated.title = absolute;
    els.meta.classList.toggle("is-stale", stale);
    els.segmented.dataset.view = state.view;

    for (const button of els.segmented.querySelectorAll("button[data-view]")) {
      button.setAttribute("aria-pressed", String(button.dataset.view === state.view));
    }
  }

  function showError(visible) {
    els.banner.hidden = !visible;
  }

  async function refresh() {
    if (state.refreshing) {
      return;
    }

    state.refreshing = true;
    els.refresh.disabled = true;
    els.refresh.setAttribute("aria-busy", "true");

    try {
      const response = await fetch(`${DATA_URL}?t=${Date.now()}`, { cache: "no-store" });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const snapshot = await response.json();
      if (!snapshot || !Array.isArray(snapshot.services)) {
        throw new Error("invalid snapshot");
      }

      state.snapshot = snapshot;
      computeStatusChanges(snapshot);
      showError(false);
      render();

      if (state.pendingHash && applyDeepLink()) {
        state.pendingHash = false;
      }
    } catch {
      showError(true);
      render();
    } finally {
      state.refreshing = false;
      els.refresh.disabled = false;
      els.refresh.removeAttribute("aria-busy");
      state.nextRefreshAt = Date.now() + REFRESH_MS;
      updateCountdown();
    }
  }

  function toggleFavorite(slug, name) {
    if (state.favorites.has(slug)) {
      state.favorites.delete(slug);
    } else {
      state.favorites.add(slug);
    }

    saveFavorites();

    const star = document.querySelector(`.star[data-slug="${CSS.escape(slug)}"]`);
    if (star) {
      const favorite = state.favorites.has(slug);
      star.setAttribute("aria-pressed", String(favorite));
      star.setAttribute("aria-label", t(favorite ? "removeFavorite" : "addFavorite", { name }));
      star.textContent = favorite ? "★" : "☆";
    }

    renderFavoritesTools();

    if (state.view === "favorites") {
      renderGroups();
    }
  }

  function setLanguage(lang) {
    state.lang = lang === "pt-br" ? "pt-br" : "en";
    writeStore(STORAGE.lang, state.lang);
    applyStaticTranslations();
    render();
  }

  function bind() {
    els.langToggle.addEventListener("click", () => {
      setLanguage(state.lang === "en" ? "pt-br" : "en");
    });

    els.search.addEventListener("input", (event) => {
      state.query = event.target.value;
      syncURL();
      renderGroups();
    });

    els.retry.addEventListener("click", () => {
      refresh();
    });

    els.refresh.addEventListener("click", () => {
      refresh();
    });

    els.favoritesExport.addEventListener("click", exportFavorites);
    els.favoritesImport.addEventListener("click", () => {
      els.favoritesFile.click();
    });
    els.favoritesFile.addEventListener("change", async (event) => {
      const file = event.target.files?.[0];
      event.target.value = "";

      if (file) {
        await importFavoritesFile(file);
      }
    });
    els.favoritesLink.addEventListener("click", copyFavoritesLink);
    els.collectionSelect.addEventListener("change", (event) => {
      setActiveCollection(event.target.value);
    });
    els.collectionNew.addEventListener("click", createCollection);
    els.collectionRename.addEventListener("click", renameCollection);
    els.collectionDelete.addEventListener("click", deleteCollection);

    els.paletteInput.addEventListener("input", (event) => {
      renderPalette(event.target.value);
    });
    els.paletteInput.addEventListener("keydown", handlePaletteKey);
    els.palette.addEventListener("click", (event) => {
      if (event.target.closest("[data-palette-close]")) {
        closePalette();
      }
    });

    els.statusFilters.addEventListener("click", (event) => {
      const button = event.target.closest("button[data-filter]");
      if (!button) {
        return;
      }

      const filter = button.dataset.filter || "";
      if (filter === state.statusFilter) {
        return;
      }

      if (filter) {
        toggleStatusFilter(filter);
      } else {
        clearStatusFilter();
      }
    });

    els.sortToggle.addEventListener("click", () => {
      if (els.sortMenu.hidden) {
        openSortMenu();
      } else {
        closeSortMenu();
      }
    });

    els.sortMenu.addEventListener("click", (event) => {
      const option = event.target.closest("[data-sort]");
      if (option) {
        setSort(option.dataset.sort);
      }
    });

    document.addEventListener("click", (event) => {
      if (!event.target.closest(".sort-control")) {
        closeSortMenu();
      }
    });
    els.shortcutsOpen.addEventListener("click", openShortcuts);
    els.sloOpen?.addEventListener("click", openSLODialog);
    els.sloDialog?.addEventListener("click", (event) => {
      if (event.target.closest("[data-slo-close]")) {
        closeSLODialog();
      }
    });
    els.detail.addEventListener("click", (event) => {
      if (event.target.closest("[data-detail-close]")) {
        closeDetail();
      }
    });
    els.shortcuts.addEventListener("click", (event) => {
      if (event.target.closest("[data-shortcuts-close]")) {
        closeShortcuts();
      }
    });

    const updateBackToTop = () => {
      const visible = window.scrollY > 480;
      els.backToTop.classList.toggle("show", visible);
      els.backToTop.tabIndex = visible ? 0 : -1;
    };

    window.addEventListener("scroll", updateBackToTop, { passive: true });
    els.backToTop.addEventListener("click", () => {
      window.scrollTo({ top: 0, behavior: prefersReducedMotion ? "auto" : "smooth" });
    });
    updateBackToTop();

    els.regions.addEventListener("click", (event) => {
      const button = event.target.closest("button[data-region]");
      if (!button) return;

      state.region = button.dataset.region;
      writeStore(STORAGE.region, state.region);
      syncURL();
      render();
    });

    document.querySelector(".segmented").addEventListener("click", (event) => {
      const button = event.target.closest("button[data-view]");
      if (!button) return;

      state.view = button.dataset.view;
      writeStore(STORAGE.view, state.view);
      syncURL();
      render();
    });

    els.groups.addEventListener("click", (event) => {
      const star = event.target.closest(".star[data-slug]");
      if (star) {
        const card = star.closest(".card");
        const name = card ? card.querySelector("h3").textContent : star.dataset.slug;
        toggleFavorite(star.dataset.slug, name);

        return;
      }

      const copy = event.target.closest(".card-copy[data-slug]");
      if (copy) {
        const card = copy.closest(".card");
        const name = card ? card.querySelector("h3").textContent : copy.dataset.slug;
        copyServiceLink(copy.dataset.slug, name);

        return;
      }

      const detail = event.target.closest(".card-details[data-slug]");
      if (detail) {
        openDetail(detail.dataset.slug);
      }
    });

    document.addEventListener("keydown", handleShortcut);
    window.addEventListener("hashchange", requestDeepLink);
    window.addEventListener("popstate", applyURLState);

    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) {
        updateCountdown();
        refresh();
      }
    });
  }

  function init() {
    const urlState = readViewState();

    state.lang = detectLanguage();
    state.region = urlState.region || readStore(STORAGE.region) || "global";
    state.view = urlState.view === "favorites"
      ? "favorites"
      : urlState.view === "all"
        ? "all"
        : (readStore(STORAGE.view) === "favorites" ? "favorites" : "all");
    state.statusFilter = STATUS_FILTERS.has(urlState.filter) ? urlState.filter : "";
    state.query = urlState.query ?? "";
    state.sort = SORTS.has(urlState.sort)
      ? urlState.sort
      : (SORTS.has(readStore(STORAGE.sort)) ? readStore(STORAGE.sort) : "status");
    state.snoozed = loadSnoozed();
    state.collections = loadCollections();
    state.activeCollection = readStore(STORAGE.activeCollection) || state.collections[0].id;
    if (!state.collections.some((collection) => collection.id === state.activeCollection)) {
      state.activeCollection = state.collections[0].id;
    }
    state.favorites = new Set(activeCollection().services);
    state.collapsed = loadCollapsed();
    state.baseline = loadStatuses();
    state.pendingHash = Boolean(window.location.hash);
    saveFavorites();

    bind();
    applyStaticTranslations();
    applySharedFavorites();
    state.nextRefreshAt = Date.now() + REFRESH_MS;
    startCountdown();
    loadFavicon();
    render();
    refresh();

    state.timer = window.setInterval(() => {
      if (!document.hidden) {
        refresh();
      }
    }, REFRESH_MS);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  if ("serviceWorker" in navigator) {
    const hadController = Boolean(navigator.serviceWorker.controller);
    let refreshing = false;

    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!hadController || refreshing) {
        return;
      }

      refreshing = true;
      window.location.reload();
    });

    window.addEventListener("load", () => {
      navigator.serviceWorker.register("sw.js").catch(() => {
        // PWA support is optional; the dashboard still works without it.
      });
    });
  }
})();
