(() => {
  const DATA = window.TRIP_DATA;
  const JP_HOTEL_ADDRESS = "〒557-0041 大阪府大阪市西成区岸里2丁目5-1 メゾン岸里";

  const LEGACY_CHECKLIST_ZH = {
    kaiyukan: "官網預訂 1/12（二）10:00「大阪海遊館」最便宜 ¥2,700 門票 × 3",
    abeno_ticket: "提前 1 天以上線上預購 1/13「阿倍野 HARUKAS 300 展望台」門票 × 3（9 折省錢！）",
    kobe_combo: "1/10（日）神戶日於阪神大阪難波站買「阪神＋Port Liner＋神戶動物王國」全包套票 ¥3,000 × 3（或三宮買 ¥2,400 套票）",
    icoca: "備妥 3 人份 ICOCA / Suica（Apple Wallet 或關西機場購買儲值）",
    vjw: "出發前填寫 Visit Japan Web（入境審查＋海關申報 QR）",
    cash: "備妥適量日幣現金（OS Drug 僅收現金、寺社香油錢、扭蛋）",
    winter: "1 月保暖穿搭（3–10°C：防風外套、圍巾、好走止滑鞋）",
    esim: "備妥日本上網 eSIM / 漫遊（導航＆查車次必備）"
  };

  function loadDismissedChecklistIds() {
    try {
      const raw = JSON.parse(localStorage.getItem("kansai2027_dismissed_check_ids") || "[]");
      if (Array.isArray(raw)) return raw;
    } catch {}
    return [];
  }

  function mergeDefaultChecklist(existingItems, dismissedIds) {
    const dismissed = new Set(dismissedIds || []);
    const items = Array.isArray(existingItems) ? existingItems.map((it) => ({ ...it })) : [];
    const byId = new Map(items.map((it) => [it.id, it]));
    let changed = false;

    DATA.checklist.forEach((def) => {
      if (dismissed.has(def.id)) return;
      const found = byId.get(def.id);
      if (!found) {
        items.push({ id: def.id, zh: def.zh, en: def.en, done: false });
        changed = true;
      } else if (LEGACY_CHECKLIST_ZH[def.id] && found.zh === LEGACY_CHECKLIST_ZH[def.id]) {
        found.zh = def.zh;
        found.en = def.en;
        changed = true;
      }
    });

    return { items, changed };
  }

  function loadChecklistItems() {
    const dismissed = loadDismissedChecklistIds();
    const saved = localStorage.getItem("kansai2027_checklist_items_v2");
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          return mergeDefaultChecklist(parsed, dismissed).items;
        }
      } catch {}
    }
    return DATA.checklist.map((item) => ({
      id: item.id,
      zh: item.zh,
      en: item.en,
      done: false
    }));
  }

  const state = {
    lang: localStorage.getItem("kansai2027_lang") || "zh",
    activeTab: "itinerary",
    singleDayMode: true,
    selectedDayId: 1,
    activeShopMode: "konbini",
    activeStore: "All",
    activeCategory: "all",
    hideEaten: false,
    hideDoneChecklist: false,
    activeMapFilter: "all",
    fxDirection: "JPY_TO_TWD",
    fxRate: 0.205,
    weatherData: null,
    editingCheckId: null,
    openMaps: {},
    dismissedCheckIds: loadDismissedChecklistIds(),
    checklistItems: loadChecklistItems(),
    stopChecklists: JSON.parse(localStorage.getItem("kansai2027_stop_checklists") || "{}"),
    notes: JSON.parse(localStorage.getItem("kansai2027_notes") || "[]"),
    customKonbini: JSON.parse(localStorage.getItem("kansai2027_custom_konbini") || "[]"),
    eatenItems: JSON.parse(localStorage.getItem("kansai2027_eaten_items") || "[]")
  };

  const leafletMaps = {};
  const CLIENT_ID = `dev_${Math.random().toString(36).slice(2, 10)}`;
  let currentOpenStop = null;

  const syncRuntime = {
    status: "local", // local | connecting | connected | offline | error
    errorMsg: "",
    lastSyncAt: null,
    dbRef: null,
    connRef: null,
    valueHandler: null,
    connHandler: null,
    pushTimer: null,
    activeUrl: "",
    activeRoom: ""
  };

  const $ = (id) => document.getElementById(id);

  function saveState(opts = {}) {
    localStorage.setItem("kansai2027_lang", state.lang);
    localStorage.setItem("kansai2027_dismissed_check_ids", JSON.stringify(state.dismissedCheckIds || []));
    localStorage.setItem("kansai2027_checklist_items_v2", JSON.stringify(state.checklistItems));
    localStorage.setItem("kansai2027_stop_checklists", JSON.stringify(state.stopChecklists));
    localStorage.setItem("kansai2027_notes", JSON.stringify(state.notes));
    localStorage.setItem("kansai2027_custom_konbini", JSON.stringify(state.customKonbini));
    localStorage.setItem("kansai2027_eaten_items", JSON.stringify(state.eatenItems || []));
    if (!opts.skipCloud && !opts.langOnly && syncRuntime.dbRef) {
      scheduleCloudPush();
    }
  }

  function mapUrl(query) {
    return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function categoryLabel(catKey) {
    const t = DATA.meta[state.lang];
    const map = {
      hot: t.catHot,
      rice: t.catRice,
      sweet: t.catSweet,
      drink: t.catDrink,
      snack: t.catSnack,
      other: t.catOther
    };
    return map[catKey] || t.catOther;
  }

  function getAllKonbiniItems() {
    return [...state.customKonbini, ...DATA.konbini, ...(DATA.supermarket || [])];
  }

  function openModal(html, opts = {}) {
    $("modal-sheet").classList.toggle("modal-wide", Boolean(opts.wide));
    $("modal-body").innerHTML = html;
    $("detail-modal").classList.add("open");
    $("detail-modal").setAttribute("aria-hidden", "false");
    document.body.classList.add("modal-open");
  }

  function closeModal() {
    currentOpenStop = null;
    $("detail-modal").classList.remove("open");
    $("detail-modal").setAttribute("aria-hidden", "true");
    $("modal-sheet").classList.remove("modal-wide");
    document.body.classList.remove("modal-open");
  }

  function openStopModal(dayId, stopIdx) {
    currentOpenStop = { dayId, stopIdx };
    const t = DATA.meta[state.lang];
    const day = DATA.days.find((d) => d.id === dayId);
    if (!day) return;
    const stop = day.stops[stopIdx];
    if (!stop) return;

    const flowSteps = stop.flowSteps && stop.flowSteps[state.lang];
    const flowHtml = flowSteps && flowSteps.length
      ? `<ol class="modal-flow-list">
           ${flowSteps
             .map(
               (stepText, i) => `
               <li class="modal-flow-item">
                 <span class="modal-flow-num">${i + 1}</span>
                 <span class="modal-flow-text">${escapeHtml(stepText)}</span>
               </li>`
             )
             .join("")}
         </ol>`
      : "";

    const descHtml = stop.desc && stop.desc[state.lang]
      ? `<p class="modal-desc">${escapeHtml(stop.desc[state.lang])}</p>`
      : "";

    const stopChecklistHtml = stop.checklist
      ? `<div class="modal-checklist-box" id="modal-stop-checklist"></div>`
      : "";

    const spotListHtml = stop.spotList
      ? `<div class="modal-checklist-box" id="modal-spot-list"></div>`
      : "";

    const menuHtml = stop.menu
      ? `<div class="modal-menu-box">
           <div class="mcl-header">
             <span class="mcl-title">🍽️ ${escapeHtml(stop.menu.title[state.lang])}</span>
           </div>
           ${stop.menu.sections
             .map(
               (sec) => `
               <div class="modal-menu-sec">
                 <div class="modal-menu-sec-title">${escapeHtml(sec.heading[state.lang])}</div>
                 <div class="modal-menu-items">
                   ${sec.items
                     .map(
                       (mi) => `
                       <div class="modal-menu-row ${mi.warn ? "is-warn" : ""}">
                         <div class="modal-menu-left">
                           <div class="modal-menu-name">
                             ${escapeHtml(mi.name[state.lang])}
                             ${mi.badge ? `<span class="modal-menu-badge ${mi.warn ? "warn" : ""}">${escapeHtml(mi.badge[state.lang])}</span>` : ""}
                           </div>
                           <div class="modal-menu-jp">${escapeHtml(mi.jp)}</div>
                         </div>
                         <span class="modal-menu-price">${escapeHtml(mi.price)}</span>
                       </div>`
                     )
                     .join("")}
                 </div>
               </div>`
             )
             .join("")}
           ${stop.menu.note ? `<p class="modal-menu-note">${escapeHtml(stop.menu.note[state.lang])}</p>` : ""}
           ${
             stop.menu.officialUrl
               ? `<a class="btn-secondary modal-menu-link" href="${escapeHtml(stop.menu.officialUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(stop.menu.officialLabel[state.lang])}</a>`
               : ""
           }
         </div>`
      : "";

    const infoRows = [];
    if (stop.hours && stop.hours[state.lang]) {
      const hLabel = (stop.hoursLabel && stop.hoursLabel[state.lang]) || t.hoursLabel;
      infoRows.push(
        `<div class="modal-info-row">
           <span class="modal-info-label">⏰ ${escapeHtml(hLabel)}</span>
           <span class="modal-info-val">${escapeHtml(stop.hours[state.lang])}</span>
         </div>`
      );
    }

    if (stop.ticket && stop.ticket.price && stop.ticket.price[state.lang]) {
      infoRows.push(
        `<div class="modal-info-row is-ticket">
           <span class="modal-info-label">🎫 ${escapeHtml(t.ticketLabel)}</span>
           <div class="modal-info-val">
             <span class="modal-ticket-price">${escapeHtml(stop.ticket.price[state.lang])}</span>
             ${
               stop.ticket.note && stop.ticket.note[state.lang]
                 ? `<div class="modal-ticket-note">${escapeHtml(stop.ticket.note[state.lang])}</div>`
                 : ""
             }
           </div>
         </div>`
      );
    }

    if (stop.diet) {
      infoRows.push(
        `<div class="modal-info-row ${stop.diet.type === "warn" ? "is-warn" : ""}">
           <span class="modal-info-label">${stop.diet.type === "warn" ? "⚠️" : "🍽️"} ${escapeHtml(t.dietLabel)}</span>
           <span class="modal-info-val">${escapeHtml(stop.diet.detail[state.lang])}</span>
         </div>`
      );
    }

    if (stop.tip) {
      infoRows.push(
        `<div class="modal-info-row">
           <span class="modal-info-label">💡 ${escapeHtml(t.tipLabel)}</span>
           <span class="modal-info-val">${escapeHtml(stop.tip[state.lang])}</span>
         </div>`
      );
    }

    const infoListHtml = infoRows.length
      ? `<div class="modal-info-list">${infoRows.join("")}</div>`
      : "";

    const actionLinkBtn = stop.actionLink
      ? `<button type="button" class="btn-super-jump modal-footer-btn" id="modal-action-jump">${escapeHtml(stop.actionLink.label[state.lang])}</button>`
      : "";

    const externalLinkBtn = stop.externalLink
      ? `<a class="btn-super-jump modal-footer-btn" href="${escapeHtml(
          typeof stop.externalLink.url === "string"
            ? stop.externalLink.url
            : stop.externalLink.url[state.lang]
        )}" target="_blank" rel="noopener noreferrer">${escapeHtml(stop.externalLink.label[state.lang])}</a>`
      : "";

    let mapFooterHtml = stop.hideDefaultMapBtn
      ? ""
      : `
      <a class="btn-primary modal-footer-btn" href="${mapUrl(stop.mapQuery)}" target="_blank" rel="noopener noreferrer">
        📍 ${escapeHtml(t.openMapsFull)}
      </a>
    `;

    if (stop.mapListSource && DATA.hotelSections && DATA.hotelSections[stop.mapListSource]) {
      const places = DATA.hotelSections[stop.mapListSource][state.lang] || [];
      const listTitle = state.lang === "zh"
        ? `📍 周邊全部超市 Google 地圖（共 ${places.length} 間）`
        : `📍 All ${places.length} Nearby Supermarkets on Google Maps`;
      mapFooterHtml = `
        <div class="modal-map-list-box">
          <div class="modal-map-list-title">${escapeHtml(listTitle)}</div>
          <div class="modal-map-list">
            ${places
              .map(
                (p) => `
                <a class="modal-map-row" href="${mapUrl(p.mapQuery)}" target="_blank" rel="noopener noreferrer">
                  <div class="modal-map-row-info">
                    <div class="modal-map-row-name">${escapeHtml(p.name)}</div>
                    <div class="modal-map-row-meta">${escapeHtml(p.meta)}</div>
                    ${p.discount ? `<div class="modal-map-row-tip">🏷️ ${escapeHtml(p.discount)}</div>` : ""}
                  </div>
                  <span class="modal-map-row-go">📍 ${escapeHtml(t.openMaps)}</span>
                </a>`
              )
              .join("")}
          </div>
        </div>
      `;
    }

    openModal(`
      <span class="modal-time">Day ${day.id} (${day.date}) · ${escapeHtml(stop.time)}</span>
      <h3 class="modal-title">${escapeHtml(stop.name[state.lang])}</h3>
      <div class="modal-jp">${escapeHtml(stop.jpName)}</div>
      ${flowHtml}
      ${descHtml}
      ${stopChecklistHtml}
      ${spotListHtml}
      ${menuHtml}
      ${infoListHtml}
      ${actionLinkBtn}
      ${externalLinkBtn}
      ${mapFooterHtml}
    `);

    if (stop.spotList) {
      const slCfg = stop.spotList;
      if (!state.stopChecklists[slCfg.key]) {
        state.stopChecklists[slCfg.key] = { doneIds: [] };
      }

      const groups = slCfg.groups
        ? slCfg.groups
        : [{ heading: null, items: slCfg.items || [] }];
      const hasMultiGroups = groups.length > 1;
      let activeGroupFilter = groups.length >= 3 ? "0" : "all";

      const renderSpotList = () => {
        const doneSet = new Set(state.stopChecklists[slCfg.key].doneIds || []);
        const allItems = groups.flatMap((g) => g.items);
        const doneCount = allItems.filter((it) => doneSet.has(it.id)).length;

        const visibleGroups =
          !hasMultiGroups || activeGroupFilter === "all"
            ? groups
            : [groups[Number(activeGroupFilter)]].filter(Boolean);

        const renderRow = (it) => {
          const checked = doneSet.has(it.id);
          return `
            <div class="modal-spot-row ${checked ? "done" : ""}">
              <label class="modal-spot-check">
                <input type="checkbox" data-msl-id="${escapeHtml(it.id)}" ${checked ? "checked" : ""} />
                <div class="modal-map-row-info">
                  <div class="modal-map-row-name">${escapeHtml(it.name[state.lang])}</div>
                  <div class="modal-map-row-meta">${escapeHtml(it.meta[state.lang])}</div>
                </div>
              </label>
              <a class="modal-map-row-go" href="${mapUrl(it.mapQuery)}" target="_blank" rel="noopener noreferrer">📍 ${escapeHtml(t.openMaps)}</a>
            </div>
          `;
        };

        const tabsHtml = hasMultiGroups
          ? `<div class="modal-spot-tabs" role="tablist">
              ${groups
                .map(
                  (g, idx) => `
                  <button type="button" class="modal-spot-tab ${activeGroupFilter === String(idx) ? "active" : ""}" data-msl-tab="${idx}">
                    ${escapeHtml(g.heading ? g.heading[state.lang] : `#${idx + 1}`)} <span class="modal-spot-tab-cnt">${g.items.length}</span>
                  </button>`
                )
                .join("")}
              <button type="button" class="modal-spot-tab ${activeGroupFilter === "all" ? "active" : ""}" data-msl-tab="all">
                ${state.lang === "zh" ? "全部" : "All"} <span class="modal-spot-tab-cnt">${allItems.length}</span>
              </button>
            </div>`
          : "";

        $("modal-spot-list").innerHTML = `
          <div class="mcl-header">
            <span class="mcl-title">📍 ${escapeHtml(slCfg.title[state.lang])}</span>
            <span class="mcl-count">${doneCount} / ${allItems.length}</span>
          </div>
          ${tabsHtml}
          ${visibleGroups
            .map(
              (g) => `
              <div class="modal-menu-sec">
                ${g.heading && activeGroupFilter === "all" ? `<div class="modal-menu-sec-title">${escapeHtml(g.heading[state.lang])}</div>` : ""}
                <div class="modal-map-list">${g.items.map(renderRow).join("")}</div>
              </div>`
            )
            .join("")}
        `;

        $("modal-spot-list").querySelectorAll("[data-msl-tab]").forEach((btn) => {
          btn.addEventListener("click", () => {
            activeGroupFilter = btn.dataset.mslTab;
            renderSpotList();
          });
        });

        $("modal-spot-list").querySelectorAll("input[data-msl-id]").forEach((cb) => {
          cb.addEventListener("change", () => {
            const id = cb.dataset.mslId;
            const set = new Set(state.stopChecklists[slCfg.key].doneIds || []);
            if (cb.checked) set.add(id);
            else set.delete(id);
            state.stopChecklists[slCfg.key].doneIds = Array.from(set);
            saveState();
            renderSpotList();
          });
        });
      };

      renderSpotList();
    }

    if (stop.checklist) {
      const clCfg = stop.checklist;
      if (!state.stopChecklists[clCfg.key]) {
        state.stopChecklists[clCfg.key] = { doneIds: [], customItems: [] };
      }

      const renderStopChecklist = () => {
        const saved = state.stopChecklists[clCfg.key];
        const combined = [...clCfg.items, ...(saved.customItems || [])];
        const doneSet = new Set(saved.doneIds || []);
        const doneCount = combined.filter((it) => doneSet.has(it.id)).length;

        $("modal-stop-checklist").innerHTML = `
          <div class="mcl-header">
            <span class="mcl-title">📝 ${escapeHtml(clCfg.title[state.lang])}</span>
            <span class="mcl-count">${doneCount} / ${combined.length}</span>
          </div>
          <ul class="mcl-list">
            ${combined
              .map((it) => {
                const checked = doneSet.has(it.id);
                return `
                  <li class="mcl-item ${checked ? "done" : ""}">
                    <label class="mcl-label">
                      <input type="checkbox" data-mcl-id="${escapeHtml(it.id)}" ${checked ? "checked" : ""} />
                      <span>${escapeHtml(it[state.lang] || it.zh)}</span>
                    </label>
                    ${it.isCustom ? `<button type="button" class="mcl-del" data-mcl-del="${escapeHtml(it.id)}" aria-label="Delete">✕</button>` : ""}
                  </li>
                `;
              })
              .join("")}
          </ul>
          <form class="mcl-add-form" id="mcl-add-form">
            <input type="text" id="mcl-add-input" autocomplete="off" placeholder="${escapeHtml(clCfg.addPlaceholder[state.lang])}" />
            <button type="submit" class="mcl-add-btn">＋</button>
          </form>
        `;

        $("modal-stop-checklist").querySelectorAll("input[data-mcl-id]").forEach((cb) => {
          cb.addEventListener("change", () => {
            const id = cb.dataset.mclId;
            const list = new Set(state.stopChecklists[clCfg.key].doneIds || []);
            if (cb.checked) list.add(id);
            else list.delete(id);
            state.stopChecklists[clCfg.key].doneIds = Array.from(list);
            saveState();
            renderStopChecklist();
          });
        });

        $("modal-stop-checklist").querySelectorAll("[data-mcl-del]").forEach((btn) => {
          btn.addEventListener("click", () => {
            const id = btn.dataset.mclDel;
            state.stopChecklists[clCfg.key].customItems = (state.stopChecklists[clCfg.key].customItems || []).filter((x) => x.id !== id);
            state.stopChecklists[clCfg.key].doneIds = (state.stopChecklists[clCfg.key].doneIds || []).filter((x) => x !== id);
            saveState();
            renderStopChecklist();
          });
        });

        $("mcl-add-form").addEventListener("submit", (e) => {
          e.preventDefault();
          const inp = $("mcl-add-input");
          const val = inp.value.trim();
          if (!val) return;
          state.stopChecklists[clCfg.key].customItems = state.stopChecklists[clCfg.key].customItems || [];
          state.stopChecklists[clCfg.key].customItems.push({
            id: `scl_${Date.now()}`,
            isCustom: true,
            zh: val,
            en: val
          });
          saveState();
          renderStopChecklist();
        });
      };

      renderStopChecklist();
    }

    if (stop.actionLink) {
      $("modal-action-jump").addEventListener("click", () => {
        closeModal();
        if (stop.actionLink.type === "supermarketList") {
          state.activeShopMode = "supermarket";
          state.activeCategory = "all";
          document.querySelectorAll(".cat-btn").forEach((b) => b.classList.toggle("active", b.dataset.cat === "all"));
          switchTab("konbini");
          renderKonbini();
        }
      });
    }
  }

  function isEatenItem(itemId) {
    return Array.isArray(state.eatenItems) && state.eatenItems.includes(itemId);
  }

  function toggleEatenItem(itemId) {
    const set = new Set(state.eatenItems || []);
    if (set.has(itemId)) set.delete(itemId);
    else set.add(itemId);
    state.eatenItems = Array.from(set);
    saveState();
    renderKonbini();
  }

  function openKonbiniModal(itemId) {
    const t = DATA.meta[state.lang];
    const item = getAllKonbiniItems().find((k) => k.id === itemId);
    if (!item) return;

    const eaten = isEatenItem(item.id);
    const storeLabel = item.store === "All"
      ? (state.lang === "zh" ? "三大超商皆有" : "7-Eleven / FamilyMart / Lawson")
      : item.store === "Supermarket"
      ? (state.lang === "zh" ? "日本超市（Izumiya / LIFE / 玉出）" : "Supermarket (Izumiya / LIFE / Tamade)")
      : item.store;
    const itemName = typeof item.name === "string" ? item.name : item.name[state.lang];
    const itemDesc = typeof item.desc === "string" ? item.desc : (item.desc ? item.desc[state.lang] : "");
    const itemTag = item.tag ? item.tag[state.lang] : categoryLabel(item.category);

    const imgHtml = item.image
      ? `<img class="modal-img" src="${escapeHtml(item.image)}" alt="${escapeHtml(itemName)}" referrerpolicy="no-referrer" />`
      : "";

    const eatenBtnLabel = eaten
      ? (state.lang === "zh" ? "✓ 已吃過（點擊取消標記）" : "✓ Marked as Tried (Tap to undo)")
      : (state.lang === "zh" ? "🍴 標記為已吃過" : "🍴 Mark as Tried");

    const eatenBtn = `<button type="button" class="btn-eaten-modal modal-footer-btn ${eaten ? "is-eaten" : ""}" id="modal-toggle-eaten-btn">${escapeHtml(eatenBtnLabel)}</button>`;

    const officialBtn = item.officialUrl
      ? `<a class="btn-primary modal-footer-btn" href="${escapeHtml(item.officialUrl)}" target="_blank" rel="noopener noreferrer">
           🔗 ${escapeHtml(t.officialPage)}
         </a>`
      : "";

    const deleteBtn = item.isCustom
      ? `<button type="button" class="btn-danger" id="delete-custom-konbini-btn">🗑️ ${escapeHtml(t.deleteCustomItem)}</button>`
      : "";

    openModal(`
      ${imgHtml}
      <span class="modal-time">${escapeHtml(storeLabel)} · ${escapeHtml(item.price)}</span>
      <h3 class="modal-title">${escapeHtml(itemName)}</h3>
      <div class="modal-jp">${escapeHtml(item.jpName || "")} ${item.jpName ? "· " : ""}${escapeHtml(itemTag)}</div>
      ${itemDesc ? `<p class="modal-desc">${escapeHtml(itemDesc)}</p>` : ""}
      ${eatenBtn}
      ${officialBtn}
      ${deleteBtn}
    `);

    $("modal-toggle-eaten-btn").addEventListener("click", () => {
      toggleEatenItem(item.id);
      openKonbiniModal(item.id);
    });

    if (item.isCustom) {
      $("delete-custom-konbini-btn").addEventListener("click", () => {
        state.customKonbini = state.customKonbini.filter((k) => k.id !== item.id);
        state.eatenItems = (state.eatenItems || []).filter((id) => id !== item.id);
        saveState();
        closeModal();
        renderKonbini();
      });
    }
  }

  function compressImageFile(file, maxSize = 480) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          const canvas = document.createElement("canvas");
          let { width, height } = img;
          if (width > maxSize || height > maxSize) {
            if (width >= height) {
              height = Math.round((height * maxSize) / width);
              width = maxSize;
            } else {
              width = Math.round((width * maxSize) / height);
              height = maxSize;
            }
          }
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext("2d");
          ctx.fillStyle = "#FFFFFF";
          ctx.fillRect(0, 0, width, height);
          ctx.drawImage(img, 0, 0, width, height);
          resolve(canvas.toDataURL("image/jpeg", 0.82));
        };
        img.onerror = reject;
        img.src = reader.result;
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  function openAddKonbiniModal() {
    const t = DATA.meta[state.lang];
    let uploadedDataUrl = "";

    openModal(`
      <h3 class="modal-title">${escapeHtml(t.addFormTitle)}</h3>
      <form class="form-grid" id="add-konbini-form">
        <div class="form-field">
          <label for="ak-name">${escapeHtml(t.fNameLabel)}</label>
          <input id="ak-name" type="text" required placeholder="${escapeHtml(t.fNamePh)}" />
        </div>

        <div class="form-field">
          <label for="ak-jp">${escapeHtml(t.fJpLabel)}</label>
          <input id="ak-jp" type="text" placeholder="${escapeHtml(t.fJpPh)}" />
        </div>

        <div class="form-row-2">
          <div class="form-field">
            <label for="ak-store">${escapeHtml(t.fStoreLabel)}</label>
            <select id="ak-store">
              <option value="7-Eleven">7-Eleven</option>
              <option value="FamilyMart">FamilyMart</option>
              <option value="Lawson">Lawson</option>
              <option value="All">${state.lang === "zh" ? "三大超商皆有" : "All Chains"}</option>
              <option value="Supermarket" ${state.activeShopMode === "supermarket" ? "selected" : ""}>${state.lang === "zh" ? "日本超市（Izumiya / LIFE / 玉出）" : "Japanese Supermarket"}</option>
            </select>
          </div>
          <div class="form-field">
            <label for="ak-cat">${escapeHtml(t.fCatLabel)}</label>
            <select id="ak-cat">
              <option value="hot">${escapeHtml(t.catHot)}</option>
              <option value="rice">${escapeHtml(t.catRice)}</option>
              <option value="sweet">${escapeHtml(t.catSweet)}</option>
              <option value="drink">${escapeHtml(t.catDrink)}</option>
              <option value="snack">${escapeHtml(t.catSnack)}</option>
              <option value="other">${escapeHtml(t.catOther)}</option>
            </select>
          </div>
        </div>

        <div class="form-field">
          <label for="ak-price">${escapeHtml(t.fPriceLabel)}</label>
          <input id="ak-price" type="text" required placeholder="${escapeHtml(t.fPricePh)}" />
        </div>

        <div class="form-field">
          <label for="ak-img-url">${escapeHtml(t.fImgUrlLabel)}</label>
          <input id="ak-img-url" type="url" placeholder="${escapeHtml(t.fImgUrlPh)}" />
        </div>

        <div class="form-field">
          <label for="ak-img-file">${escapeHtml(t.fImgFileLabel)}</label>
          <input id="ak-img-file" type="file" accept="image/*" />
          <div id="ak-preview-wrap"></div>
        </div>

        <div class="form-field">
          <label for="ak-desc">${escapeHtml(t.fDescLabel)}</label>
          <textarea id="ak-desc" rows="2" placeholder="${escapeHtml(t.fDescPh)}"></textarea>
        </div>

        <div class="form-actions">
          <button type="button" class="btn-secondary" id="ak-cancel">${escapeHtml(t.fCancelBtn)}</button>
          <button type="submit" class="btn-primary">${escapeHtml(t.fSubmitBtn)}</button>
        </div>
      </form>
    `);

    $("ak-cancel").addEventListener("click", closeModal);

    $("ak-img-file").addEventListener("change", async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      try {
        uploadedDataUrl = await compressImageFile(file);
        $("ak-preview-wrap").innerHTML = `<img class="form-preview-img" src="${uploadedDataUrl}" alt="preview" />`;
      } catch {
        uploadedDataUrl = "";
      }
    });

    $("ak-img-url").addEventListener("input", (e) => {
      const val = e.target.value.trim();
      if (val && !uploadedDataUrl) {
        $("ak-preview-wrap").innerHTML = `<img class="form-preview-img" src="${escapeHtml(val)}" alt="preview" referrerpolicy="no-referrer" />`;
      }
    });

    $("add-konbini-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const nameVal = $("ak-name").value.trim();
      const priceVal = $("ak-price").value.trim();
      if (!nameVal || !priceVal) return;

      const normalizedPrice = /^[0-9]/.test(priceVal) ? `¥${priceVal}` : priceVal;
      const imageVal = uploadedDataUrl || $("ak-img-url").value.trim();
      const descVal = $("ak-desc").value.trim();

      const newItem = {
        id: `custom_${Date.now()}`,
        isCustom: true,
        store: $("ak-store").value,
        category: $("ak-cat").value,
        price: normalizedPrice,
        image: imageVal,
        name: { zh: nameVal, en: nameVal },
        jpName: $("ak-jp").value.trim(),
        desc: descVal ? { zh: descVal, en: descVal } : null
      };

      state.customKonbini.unshift(newItem);
      state.activeShopMode = newItem.store === "Supermarket" ? "supermarket" : "konbini";
      saveState();
      closeModal();
      renderKonbini();
    });
  }

  function renderStaticText() {
    const t = DATA.meta[state.lang];
    document.documentElement.lang = state.lang === "zh" ? "zh-Hant" : "en";
    document.title = t.siteTitle;

    $("brand-title").textContent = t.siteTitle;
    $("brand-sub").textContent = "2027/01/07 – 01/15";
    $("lang-toggle-label").textContent = t.langBtn;

    $("nav-itinerary").textContent = t.navItinerary;
    $("nav-konbini").textContent = t.navKonbini;
    $("nav-transit").textContent = t.navTransit;
    $("nav-maps").textContent = t.navMaps;
    $("nav-hotel").textContent = t.navHotel;
    $("nav-checklist").textContent = t.navChecklist;

    $("mnav-itinerary").textContent = t.navItinerary;
    $("mnav-konbini").textContent = t.mnavKonbini || t.navKonbini;
    $("mnav-transit").textContent = t.navTransit;
    $("mnav-maps").textContent = t.mnavMaps || t.navMaps;
    $("mnav-hotel").textContent = t.navHotel;
    $("mnav-checklist").textContent = t.navChecklist;

    $("hero-title").textContent = t.siteTitle;
    $("hero-subtitle").textContent = t.siteSubtitle;

    $("card-flights-title").textContent = t.flightsTitle;
    $("txt-outbound-short").textContent = t.outboundShort;
    $("txt-inbound-short").textContent = t.inboundShort;

    $("card-fx-title").textContent = t.fxTitle;
    $("fx-swap-btn").title = t.fxSwapTitle;
    $("card-wx-title").textContent = t.wxTitle;
    $("wx-more-btn").textContent = t.wxMoreBtn;
    renderFxConverter();
    renderWeatherCard();

    $("view-mode-btn").textContent = state.singleDayMode ? t.viewAllDays : t.viewSingleDay;

    $("konbini-title").textContent = t.konbiniTitle;
    $("konbini-sub").textContent = t.konbiniSub;
    $("open-add-konbini-btn").textContent = t.konbiniAddBtn;
    $("store-all").textContent = t.konbiniAll;
    $("cat-all").textContent = t.catAll;
    $("cat-hot").textContent = t.catHot;
    $("cat-rice").textContent = t.catRice;
    $("cat-sweet").textContent = t.catSweet;
    $("cat-drink").textContent = t.catDrink;
    $("cat-snack").textContent = t.catSnack;
    $("cat-other").textContent = t.catOther;

    $("maps-title").textContent = t.mapsTitle;
    $("maps-sub").textContent = t.mapsSub;
    $("mapcat-all").textContent = t.mapCatAll;
    $("mapcat-metro").textContent = t.mapCatMetro;
    $("mapcat-train").textContent = t.mapCatTrain;
    $("mapcat-wide").textContent = t.mapCatWide;

    $("hotel-panel-name").textContent = t.hotelName;
    $("hotel-panel-addr").textContent = t.hotelAddr;
    $("copy-addr-label-2").textContent = t.copyAddr;
    $("hotel-map-label-2").textContent = t.openMaps;
    $("hotel-sec-transit").textContent = t.hotelSecTransit;
    $("hotel-sec-konbini").textContent = t.hotelSecKonbini;
    $("hotel-sec-super").textContent = t.hotelSecSuper;

    $("checklist-heading").textContent = t.checklistHeading;
    $("checklist-add-input").placeholder = t.checklistAddPh;
    $("checklist-add-btn").textContent = t.checklistAddBtn;
    $("scratchpad-title").textContent = t.scratchpadTitle;
    $("scratchpad-desc").textContent = t.scratchpadDesc;
    $("scratchpad-input").placeholder = t.scratchpadPlaceholder;
    $("scratchpad-add-btn").textContent = t.addNoteBtn;

    $("footer-note").textContent = t.footerNote;
  }

  function renderDaySelector() {
    const container = $("day-selector");
    container.innerHTML = DATA.days
      .map((day) => {
        const isActive = state.singleDayMode && state.selectedDayId === day.id;
        const cityMini = day.cityTag
          ? `<span class="day-pill-city city-${day.cityTag.type}">${escapeHtml(day.cityTag[state.lang])}</span>`
          : "";
        return `
          <button type="button" class="day-pill ${isActive ? "active" : ""}" data-day-id="${day.id}" role="tab" aria-selected="${isActive}">
            <span class="day-pill-num">Day ${day.id}</span>
            <span class="day-pill-date">${day.date}</span>
            <span class="day-pill-week">${day.weekday[state.lang]}</span>
            ${cityMini}
          </button>
        `;
      })
      .join("");

    container.querySelectorAll(".day-pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        const dayId = Number(btn.dataset.dayId);
        state.selectedDayId = dayId;
        if (state.singleDayMode) {
          renderDaySelector();
          renderItinerary();
        } else {
          const target = document.getElementById(`day-card-${dayId}`);
          if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      });
    });
  }

  function renderTransitRow(transit) {
    if (!transit || !transit.steps || transit.steps.length === 0) return "";
    const stepsHtml = transit.steps
      .map((s) => `<span class="transit-chip ${s.mode}">${escapeHtml(s[state.lang])}</span>`)
      .join(`<span class="transit-arrow">›</span>`);
    return `
      <div class="transit-row">
        <div class="transit-content">
          <span class="transit-time-col">${escapeHtml(transit.time)}</span>
          <div class="transit-steps">${stepsHtml}</div>
        </div>
      </div>
    `;
  }

  function fullDayGmapsUrl(day) {
    const waypoints = [];
    if (day.routeStartAtHotel) waypoints.push(JP_HOTEL_ADDRESS);
    day.stops.forEach((s) => waypoints.push(s.mapQuery));
    if (day.returnTransit || day.routeEndAtHotel) waypoints.push(JP_HOTEL_ADDRESS);
    return `https://www.google.com/maps/dir/${waypoints.map((w) => encodeURIComponent(w)).join("/")}`;
  }

  function destroyLeafletMaps() {
    Object.keys(leafletMaps).forEach((k) => {
      try {
        leafletMaps[k].remove();
      } catch {}
      delete leafletMaps[k];
    });
  }

  function initDayLeafletMap(day) {
    const elId = `route-map-canvas-${day.id}`;
    const el = $(elId);
    if (!el || typeof window.L === "undefined") return;

    if (leafletMaps[day.id]) {
      setTimeout(() => leafletMaps[day.id].invalidateSize(), 60);
      return;
    }

    const t = DATA.meta[state.lang];
    const map = window.L.map(elId, { scrollWheelZoom: false });
    if (state.lang === "en") {
      window.L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}", {
        attribution: "Tiles &copy; Esri",
        maxZoom: 18
      }).addTo(map);
    } else {
      window.L.tileLayer("https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png", {
        attribution: "&copy; 国土地理院 (GSI Japan)",
        maxZoom: 18
      }).addTo(map);
    }

    const routeCoords = [];
    const boundsPoints = [];
    const markersByKey = {};
    const endsAtHotel = Boolean(day.returnTransit || day.routeEndAtHotel);

    if (day.routeStartAtHotel && DATA.hotelCoords && !day.focusStopsOnly) {
      routeCoords.push(DATA.hotelCoords);
      boundsPoints.push(DATA.hotelCoords);
    }

    if ((day.routeStartAtHotel || endsAtHotel) && DATA.hotelCoords) {
      const hotelIcon = window.L.divIcon({
        className: "",
        html: `<div class="map-pin-hotel">🏠</div>`,
        iconSize: [30, 30],
        iconAnchor: [15, 15]
      });
      markersByKey.hotel = window.L.marker(DATA.hotelCoords, { icon: hotelIcon })
        .addTo(map)
        .bindPopup(`<strong>${escapeHtml(t.hotelPinLabel)}</strong>`);
    }

    day.stops.forEach((stop, idx) => {
      if (!stop.coords) return;
      routeCoords.push(stop.coords);
      boundsPoints.push(stop.coords);

      const numIcon = window.L.divIcon({
        className: "",
        html: `<div class="map-pin-num${stop.meal ? " is-meal" : ""}">${idx + 1}</div>`,
        iconSize: [28, 28],
        iconAnchor: [14, 14]
      });
      markersByKey[`stop_${idx}`] = window.L.marker(stop.coords, { icon: numIcon })
        .addTo(map)
        .bindPopup(`<strong>${idx + 1}. ${escapeHtml(stop.name[state.lang])}</strong><br/>${escapeHtml(stop.time)}`);
    });

    if (endsAtHotel && DATA.hotelCoords && !day.focusStopsOnly) {
      routeCoords.push(DATA.hotelCoords);
    }

    if (routeCoords.length > 1) {
      window.L.polyline(routeCoords, {
        color: "#1B365D",
        weight: 3.5,
        opacity: 0.85,
        dashArray: "7, 7"
      }).addTo(map);
    }

    const fitMap = () => {
      map.invalidateSize();
      if (boundsPoints.length === 1) {
        map.setView(boundsPoints[0], 14);
      } else if (boundsPoints.length > 1) {
        map.fitBounds(boundsPoints, { padding: [40, 40], maxZoom: 15 });
      }
    };

    fitMap();
    map._markersByKey = markersByKey;
    leafletMaps[day.id] = map;
    setTimeout(fitMap, 150);
  }

  function renderItinerary() {
    destroyLeafletMaps();
    const t = DATA.meta[state.lang];
    const daysToRender = state.singleDayMode
      ? DATA.days.filter((d) => d.id === state.selectedDayId)
      : DATA.days;

    $("days-container").innerHTML = daysToRender
      .map((day) => {
        const isMapOpen = Boolean(state.openMaps[day.id]);
        const badgesHtml = (day.badges || [])
          .map((b) => `<span class="day-status-badge ${b.type}">${escapeHtml(b[state.lang])}</span>`)
          .join("");

        const routeNodes = [];
        if (day.routeStartAtHotel) {
          routeNodes.push(`<button type="button" class="route-node hotel-node" data-fly-day="${day.id}" data-fly-key="hotel">🏠 ${escapeHtml(t.hotelTitle)}</button>`);
        }
        day.stops.forEach((s, idx) => {
          const mealCls = s.meal ? ` is-meal-${s.meal}` : "";
          routeNodes.push(
            `<button type="button" class="route-node${mealCls}" data-fly-day="${day.id}" data-fly-key="stop_${idx}"><span class="route-node-num">${idx + 1}</span>${escapeHtml(s.name[state.lang])}</button>`
          );
        });
        if (day.returnTransit || day.routeEndAtHotel) {
          routeNodes.push(`<button type="button" class="route-node hotel-node" data-fly-day="${day.id}" data-fly-key="hotel">🏠 ${escapeHtml(t.hotelTitle)}</button>`);
        }

        const stopsHtml = day.stops
          .map((stop, idx) => {
            const mealType = stop.meal || "";
            const mealClass = mealType ? ` is-meal-${mealType}` : "";
            const mealPill =
              mealType === "lunch"
                ? `<span class="stop-meal-pill lunch">${state.lang === "zh" ? "🍽️ 午餐" : "🍽️ Lunch"}</span>`
                : mealType === "dinner"
                ? `<span class="stop-meal-pill dinner">${state.lang === "zh" ? "🍽️ 晚餐" : "🍽️ Dinner"}</span>`
                : "";
            return `
              ${renderTransitRow(stop.transitBefore)}
              <div class="stop-row${mealClass}" data-day="${day.id}" data-stop="${idx}" role="button" tabindex="0">
                <span class="stop-num-dot">${idx + 1}</span>
                <div class="stop-row-main">
                  <div class="stop-meta-line">
                    <span class="stop-time-col">${escapeHtml(stop.time)}</span>
                    ${mealPill}
                  </div>
                  <div class="stop-title-line">${escapeHtml(stop.name[state.lang])}</div>
                </div>
                <div class="stop-row-actions">
                  <a class="row-map-link" href="${mapUrl(stop.mapQuery)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(t.openMapsFull)}" onclick="event.stopPropagation()">📍</a>
                  <span class="row-chevron" aria-hidden="true">›</span>
                </div>
              </div>
            `;
          })
          .join("") + renderTransitRow(day.returnTransit);

        return `
          <section class="day-card" id="day-card-${day.id}">
            <div class="day-header">
              <div class="day-header-meta">
                <span class="day-badge-main">DAY ${day.id} · ${day.date} (${day.weekday[state.lang]})</span>
                <span class="day-area-tag">· ${escapeHtml(day.area[state.lang])}</span>
                ${badgesHtml}
              </div>
              <div class="day-title-row">
                <h2 class="day-title">${escapeHtml(day.title[state.lang])}</h2>
                <button type="button" class="route-map-toggle ${isMapOpen ? "active" : ""}" data-toggle-map="${day.id}">
                  ${isMapOpen ? escapeHtml(t.routeMapHide) : escapeHtml(t.routeMapBtn)}
                </button>
              </div>
            </div>
            <div class="day-map-panel ${isMapOpen ? "open" : ""}" id="day-map-panel-${day.id}">
              <div class="route-flow-strip">${routeNodes.join(`<span class="transit-arrow">→</span>`)}</div>
              <div class="route-leaflet-box" id="route-map-canvas-${day.id}"></div>
              <div class="route-map-footer">
                <a class="mini-btn" href="${fullDayGmapsUrl(day)}" target="_blank" rel="noopener noreferrer">
                  📍 ${escapeHtml(t.openFullGmaps)}
                </a>
              </div>
            </div>
            <div class="stops-list">${stopsHtml}</div>
          </section>
        `;
      })
      .join("");

    if (state.singleDayMode) {
      const idx = DATA.days.findIndex((d) => d.id === state.selectedDayId);
      const prevDay = idx > 0 ? DATA.days[idx - 1] : null;
      const nextDay = idx >= 0 && idx < DATA.days.length - 1 ? DATA.days[idx + 1] : null;
      const pagerHtml = `
        <div class="day-pager">
          ${
            prevDay
              ? `<button type="button" class="day-pager-btn" data-jump-day="${prevDay.id}">← Day ${prevDay.id} (${prevDay.date})</button>`
              : `<span class="day-pager-spacer"></span>`
          }
          ${
            nextDay
              ? `<button type="button" class="day-pager-btn" data-jump-day="${nextDay.id}">Day ${nextDay.id} (${nextDay.date}) →</button>`
              : `<span class="day-pager-spacer"></span>`
          }
        </div>
      `;
      $("days-container").insertAdjacentHTML("beforeend", pagerHtml);
      $("days-container").querySelectorAll("[data-jump-day]").forEach((btn) => {
        btn.addEventListener("click", () => {
          state.selectedDayId = Number(btn.dataset.jumpDay);
          renderDaySelector();
          renderItinerary();
          window.scrollTo({ top: 0, behavior: "smooth" });
        });
      });
    }

    $("days-container").querySelectorAll(".route-map-toggle").forEach((btn) => {
      btn.addEventListener("click", () => {
        const dayId = Number(btn.dataset.toggleMap);
        state.openMaps[dayId] = !state.openMaps[dayId];
        const panel = $(`day-map-panel-${dayId}`);
        const isOpen = state.openMaps[dayId];
        panel.classList.toggle("open", isOpen);
        btn.classList.toggle("active", isOpen);
        btn.textContent = isOpen ? t.routeMapHide : t.routeMapBtn;
        if (isOpen) {
          const day = DATA.days.find((d) => d.id === dayId);
          if (day) initDayLeafletMap(day);
        }
      });
    });

    daysToRender.forEach((day) => {
      if (state.openMaps[day.id]) initDayLeafletMap(day);
    });

    $("days-container").querySelectorAll("[data-fly-day]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const dayId = Number(btn.dataset.flyDay);
        const key = btn.dataset.flyKey;
        const map = leafletMaps[dayId];
        if (!map || !map._markersByKey || !map._markersByKey[key]) return;
        const marker = map._markersByKey[key];
        map.flyTo(marker.getLatLng(), 15, { duration: 0.45 });
        marker.openPopup();
      });
    });

    $("days-container").querySelectorAll(".stop-row").forEach((row) => {
      const open = () => openStopModal(Number(row.dataset.day), Number(row.dataset.stop));
      row.addEventListener("click", open);
      row.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          open();
        }
      });
    });
  }

  function storeClass(store) {
    if (store === "7-Eleven") return "s-711";
    if (store === "FamilyMart") return "s-fm";
    if (store === "Lawson") return "s-lw";
    if (store === "Supermarket") return "s-super";
    return "s-all";
  }

  function renderKonbini() {
    const t = DATA.meta[state.lang];
    const allItems = getAllKonbiniItems();
    const konbiniCount = allItems.filter((i) => i.store !== "Supermarket").length;
    const superCount = allItems.filter((i) => i.store === "Supermarket").length;

    const isSuper = state.activeShopMode === "supermarket";
    $("mode-konbini").textContent = `${t.modeKonbini} (${konbiniCount})`;
    $("mode-supermarket").textContent = `${t.modeSupermarket} (${superCount})`;
    $("mode-konbini").classList.toggle("active", !isSuper);
    $("mode-supermarket").classList.toggle("active", isSuper);
    $("mode-konbini").setAttribute("aria-selected", String(!isSuper));
    $("mode-supermarket").setAttribute("aria-selected", String(isSuper));

    $("store-filters").style.display = isSuper ? "none" : "flex";

    const modeItems = allItems.filter((item) => (isSuper ? item.store === "Supermarket" : item.store !== "Supermarket"));
    const modeEatenCount = modeItems.filter((item) => isEatenItem(item.id)).length;
    const hideEatenBtn = $("toggle-hide-eaten-btn");
    if (hideEatenBtn) {
      hideEatenBtn.classList.toggle("active", state.hideEaten);
      hideEatenBtn.textContent = state.hideEaten
        ? (state.lang === "zh" ? `👁️ 顯示全部（已吃 ${modeEatenCount}）` : `👁️ Show All (${modeEatenCount} tried)`)
        : (state.lang === "zh" ? `🙈 隱藏已吃（${modeEatenCount}）` : `🙈 Hide Tried (${modeEatenCount})`);
    }

    const filtered = allItems.filter((item) => {
      if (isSuper) {
        if (item.store !== "Supermarket") return false;
      } else {
        if (item.store === "Supermarket") return false;
        const matchStore = state.activeStore === "All" || item.store === state.activeStore || item.store === "All";
        if (!matchStore) return false;
      }
      if (state.hideEaten && isEatenItem(item.id)) return false;
      const matchCat = state.activeCategory === "all" || item.category === state.activeCategory;
      return matchCat;
    });

    if (filtered.length === 0) {
      $("konbini-container").innerHTML = `<div class="empty-state" style="grid-column:1/-1;">${
        state.hideEaten && modeEatenCount > 0
          ? (state.lang === "zh" ? "🎉 這區商品都標記已吃過囉！點上方「顯示全部」即可再次瀏覽。" : "🎉 Everything here is marked as tried! Tap 'Show All' above to view again.")
          : (state.lang === "zh" ? "此分類暫無商品，可以點右上角「＋ 新增商品」自己加入！" : "No items in this category yet—click '+ Add Item' above to add your own!")
      }</div>`;
      return;
    }

    $("konbini-container").innerHTML = filtered
      .map((item) => {
        const eaten = isEatenItem(item.id);
        const storeLabel = item.store === "All"
          ? (state.lang === "zh" ? "三大超商" : "All Chains")
          : item.store === "Supermarket"
          ? t.supermarketStoreLabel
          : item.store;
        const itemName = typeof item.name === "string" ? item.name : item.name[state.lang];
        const tagLabel = item.tag ? item.tag[state.lang] : categoryLabel(item.category);
        const imgInner = item.image
          ? `<img src="${escapeHtml(item.image)}" alt="${escapeHtml(itemName)}" loading="lazy" referrerpolicy="no-referrer" />`
          : `<span class="konbini-placeholder">🏪</span>`;
        const eatenPillText = eaten
          ? (state.lang === "zh" ? "✓ 已吃" : "✓ Tried")
          : (state.lang === "zh" ? "○ 已吃" : "○ Tried");

        return `
          <article class="konbini-card ${eaten ? "is-eaten" : ""}" data-konbini-id="${escapeHtml(item.id)}" role="button" tabindex="0">
            <div class="konbini-img-wrap">
              ${imgInner}
              <span class="store-pill ${storeClass(item.store)}">${escapeHtml(storeLabel)}</span>
              <button type="button" class="eaten-toggle-btn ${eaten ? "is-eaten" : ""}" data-eaten-id="${escapeHtml(item.id)}" aria-pressed="${eaten}">${eatenPillText}</button>
            </div>
            <div class="konbini-body">
              <div class="konbini-top">
                <span class="konbini-tag">${escapeHtml(tagLabel)}</span>
                <span class="konbini-price">${escapeHtml(item.price)}</span>
              </div>
              <h3 class="konbini-name">${escapeHtml(itemName)}</h3>
              ${item.jpName ? `<div class="konbini-jp">${escapeHtml(item.jpName)}</div>` : ""}
            </div>
          </article>
        `;
      })
      .join("");

    $("konbini-container").querySelectorAll("[data-eaten-id]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        toggleEatenItem(btn.dataset.eatenId);
      });
    });

    $("konbini-container").querySelectorAll(".konbini-card").forEach((card) => {
      const open = () => openKonbiniModal(card.dataset.konbiniId);
      card.addEventListener("click", open);
      card.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          open();
        }
      });
    });
  }

  function renderTransit() {
    const t = DATA.meta[state.lang];
    const cards = DATA.transitCards[state.lang];

    $("transit-container").innerHTML = cards
      .map(
        (card, idx) => `
        <article class="pass-card" data-pass-idx="${idx}">
          <div class="pass-card-top">
            <span class="pass-badge ${card.badgeType}">${escapeHtml(card.badge)}</span>
            <span class="pass-price">${escapeHtml(card.price)}</span>
          </div>
          <h3>${escapeHtml(card.title)}</h3>
          <p class="pass-summary">${escapeHtml(card.summary)}</p>
          <button type="button" class="pass-expand-btn">${escapeHtml(t.expandDetails)} ▾</button>
          <div class="pass-details">
            <ul>
              ${card.points.map((p) => `<li>${escapeHtml(p)}</li>`).join("")}
            </ul>
          </div>
        </article>
      `
      )
      .join("");

    $("transit-container").querySelectorAll(".pass-expand-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const card = btn.closest(".pass-card");
        const expanded = card.classList.toggle("expanded");
        btn.textContent = expanded ? `${t.collapseDetails} ▴` : `${t.expandDetails} ▾`;
      });
    });
  }

  function openMapZoomModal(mapId) {
    const t = DATA.meta[state.lang];
    const item = (DATA.transitMaps || []).find((m) => m.id === mapId);
    if (!item) return;

    const imgUrl = item.image[state.lang] || item.image.zh;
    const pdfUrl = item.pdf ? (item.pdf[state.lang] || item.pdf.zh) : null;
    const zoomLevels = [100, 150, 200, 275, 350];
    let zoomIdx = 0;

    openModal(
      `
        <span class="modal-time">${escapeHtml(item.typeBadge[state.lang])} · ${escapeHtml(item.usageBadge[state.lang])}</span>
        <h3 class="modal-title">${escapeHtml(item.title[state.lang])}</h3>
        <div class="modal-jp">${escapeHtml(item.operator[state.lang])}</div>

        <div class="map-lightbox-toolbar">
          <div class="map-zoom-controls">
            <button type="button" class="map-zoom-btn" id="mz-out">${escapeHtml(t.mapZoomOut)}</button>
            <span class="map-zoom-level" id="mz-level">100%</span>
            <button type="button" class="map-zoom-btn" id="mz-in">${escapeHtml(t.mapZoomIn)}</button>
            <button type="button" class="map-zoom-btn" id="mz-reset">${escapeHtml(t.mapZoomReset)}</button>
          </div>
          <div class="map-zoom-controls">
            ${pdfUrl ? `<a class="btn-primary" href="${escapeHtml(pdfUrl)}" target="_blank" rel="noopener noreferrer" style="padding:6px 12px;font-size:0.82rem;">${escapeHtml(t.mapPdfBtn)}</a>` : ""}
            <a class="btn-secondary" href="${escapeHtml(imgUrl)}" target="_blank" rel="noopener noreferrer" style="padding:6px 12px;font-size:0.82rem;">${escapeHtml(t.mapOrigBtn)}</a>
          </div>
        </div>

        <div class="map-lightbox-viewport" id="mz-viewport">
          <div class="map-lightbox-stage">
            <img class="map-lightbox-img" id="mz-img" src="${escapeHtml(imgUrl)}" alt="${escapeHtml(item.title[state.lang])}" referrerpolicy="no-referrer" />
          </div>
        </div>

        <p class="map-drag-hint">${escapeHtml(t.mapDragHint)}</p>
      `,
      { wide: true }
    );

    const imgEl = $("mz-img");
    const levelEl = $("mz-level");
    const viewport = $("mz-viewport");

    function applyZoom(newIdx) {
      zoomIdx = Math.max(0, Math.min(zoomLevels.length - 1, newIdx));
      const pct = zoomLevels[zoomIdx];
      imgEl.style.width = `${pct}%`;
      levelEl.textContent = `${pct}%`;
    }

    $("mz-in").addEventListener("click", () => applyZoom(zoomIdx + 1));
    $("mz-out").addEventListener("click", () => applyZoom(zoomIdx - 1));
    $("mz-reset").addEventListener("click", () => {
      applyZoom(0);
      viewport.scrollTo({ top: 0, left: 0, behavior: "smooth" });
    });

    // Click-and-drag pan inside zoomed viewport
    let isDragging = false;
    let startX = 0;
    let startY = 0;
    let scrollLeft = 0;
    let scrollTop = 0;

    viewport.addEventListener("mousedown", (e) => {
      isDragging = true;
      viewport.classList.add("dragging");
      startX = e.pageX - viewport.offsetLeft;
      startY = e.pageY - viewport.offsetTop;
      scrollLeft = viewport.scrollLeft;
      scrollTop = viewport.scrollTop;
    });
    viewport.addEventListener("mouseleave", () => {
      isDragging = false;
      viewport.classList.remove("dragging");
    });
    viewport.addEventListener("mouseup", () => {
      isDragging = false;
      viewport.classList.remove("dragging");
    });
    viewport.addEventListener("mousemove", (e) => {
      if (!isDragging) return;
      e.preventDefault();
      const x = e.pageX - viewport.offsetLeft;
      const y = e.pageY - viewport.offsetTop;
      viewport.scrollLeft = scrollLeft - (x - startX);
      viewport.scrollTop = scrollTop - (y - startY);
    });
  }

  function renderTransitMaps() {
    const t = DATA.meta[state.lang];
    const allMaps = DATA.transitMaps || [];
    const filtered = allMaps.filter(
      (m) => state.activeMapFilter === "all" || m.category === state.activeMapFilter
    );

    $("maps-container").innerHTML = filtered
      .map((m) => {
        const imgUrl = m.image[state.lang] || m.image.zh;
        const pdfUrl = m.pdf ? (m.pdf[state.lang] || m.pdf.zh) : null;
        const stations = (m.keyStations && m.keyStations[state.lang]) || [];

        return `
          <article class="transit-map-card">
            <div class="tmap-head">
              <div class="tmap-badges">
                <span class="tmap-type-pill cat-${escapeHtml(m.category)}">${escapeHtml(m.typeBadge[state.lang])}</span>
                <span class="tmap-usage-pill">${escapeHtml(m.usageBadge[state.lang])}</span>
              </div>
              <h3 class="tmap-title">${escapeHtml(m.title[state.lang])}</h3>
              <div class="tmap-operator">${escapeHtml(m.operator[state.lang])}</div>
            </div>

            <div class="tmap-preview-wrap" data-map-id="${escapeHtml(m.id)}" role="button" tabindex="0">
              <img src="${escapeHtml(imgUrl)}" alt="${escapeHtml(m.title[state.lang])}" loading="lazy" referrerpolicy="no-referrer" />
              <span class="tmap-zoom-badge">${escapeHtml(t.mapZoomCue)}</span>
            </div>

            <div class="tmap-body">
              <p class="tmap-note">${escapeHtml(m.note[state.lang])}</p>
              ${
                stations.length
                  ? `<div class="tmap-stations-box">
                       <div class="tmap-stations-label">📍 ${escapeHtml(t.mapKeyStationsLabel)}</div>
                       <div class="tmap-stations-chips">
                         ${stations.map((s) => `<span class="tmap-station-chip">${escapeHtml(s)}</span>`).join("")}
                       </div>
                     </div>`
                  : ""
              }
              <div class="tmap-actions">
                <button type="button" class="btn-primary tmap-zoom-trigger" data-map-id="${escapeHtml(m.id)}">${escapeHtml(t.mapZoomBtn)}</button>
                ${
                  pdfUrl
                    ? `<a class="btn-secondary" href="${escapeHtml(pdfUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(t.mapPdfBtn)}</a>`
                    : `<a class="btn-secondary" href="${escapeHtml(imgUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(t.mapOrigBtn)}</a>`
                }
              </div>
            </div>
          </article>
        `;
      })
      .join("");

    $("maps-container").querySelectorAll(".tmap-preview-wrap, .tmap-zoom-trigger").forEach((el) => {
      const open = () => openMapZoomModal(el.dataset.mapId);
      el.addEventListener("click", open);
      if (el.classList.contains("tmap-preview-wrap")) {
        el.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            open();
          }
        });
      }
    });
  }

  function openPlaceModal(item) {
    const t = DATA.meta[state.lang];
    const infoRows = [];
    if (item.discount) {
      infoRows.push(
        `<div class="modal-info-row">
           <span class="modal-info-label">🏷️ ${state.lang === "zh" ? "打折／特價時段" : "Discount & Markdown Hours"}</span>
           <span class="modal-info-val">${escapeHtml(item.discount)}</span>
         </div>`
      );
    }
    if (item.tip) {
      infoRows.push(
        `<div class="modal-info-row">
           <span class="modal-info-label">💡 ${state.lang === "zh" ? "付款＆採買提醒" : "Payment & Shopping Tip"}</span>
           <span class="modal-info-val">${escapeHtml(item.tip)}</span>
         </div>`
      );
    }

    openModal(`
      <span class="modal-time">${escapeHtml(item.meta)}</span>
      <h3 class="modal-title">${escapeHtml(item.name)}</h3>
      <p class="modal-desc">${escapeHtml(item.desc)}</p>
      ${infoRows.length ? `<div class="modal-info-list">${infoRows.join("")}</div>` : ""}
      <a class="btn-primary modal-footer-btn" href="${mapUrl(item.mapQuery)}" target="_blank" rel="noopener noreferrer">
        📍 ${escapeHtml(t.openMapsFull)}
      </a>
    `);
  }

  function renderHotelList(containerId, items, enableModal = false) {
    const t = DATA.meta[state.lang];
    $(containerId).innerHTML = items
      .map((item, idx) => {
        const typePills = item.stationTypes
          ? `<div class="station-type-row">${item.stationTypes
              .map((st) => `<span class="station-pill ${st.type}">${escapeHtml(st.label)}</span>`)
              .join("")}</div>`
          : "";
        const brandPill = item.brand
          ? `<span class="brand-badge ${storeClass(item.brand)}">${escapeHtml(item.brand)}</span>`
          : "";
        const cueHtml = enableModal
          ? `<div class="nearby-detail-cue">${state.lang === "zh" ? "🏷️ 點看打折時段＆提醒 ›" : "🏷️ Tap for discount hours & tips ›"}</div>`
          : "";
        return `
        <article class="nearby-card ${enableModal ? "clickable" : ""}" ${enableModal ? `data-place-idx="${idx}" role="button" tabindex="0"` : ""}>
          <div class="nearby-top">
            <div>
              ${brandPill}
              <h4>${escapeHtml(item.name)}</h4>
            </div>
            <a class="row-map-link" href="${mapUrl(item.mapQuery)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(t.openMapsFull)}" onclick="event.stopPropagation()">📍</a>
          </div>
          ${typePills}
          <span class="nearby-meta">${escapeHtml(item.meta)}</span>
          <p>${escapeHtml(item.desc)}</p>
          ${cueHtml}
        </article>
      `;
      })
      .join("");

    if (enableModal) {
      $(containerId).querySelectorAll(".nearby-card.clickable").forEach((card) => {
        const open = () => openPlaceModal(items[Number(card.dataset.placeIdx)]);
        card.addEventListener("click", open);
        card.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            open();
          }
        });
      });
    }
  }

  function renderHotel() {
    renderHotelList("hotel-transit-list", DATA.hotelSections.transit[state.lang]);
    renderHotelList("hotel-konbini-list", DATA.hotelSections.konbini[state.lang]);
    renderHotelList("hotel-super-list", DATA.hotelSections.supermarkets[state.lang], true);
  }

  function renderChecklist() {
    const t = DATA.meta[state.lang];
    const list = $("checklist-container");
    const doneCount = state.checklistItems.filter((item) => item.done).length;
    const hideBtn = $("toggle-hide-done-btn");
    if (hideBtn) {
      hideBtn.classList.toggle("active", state.hideDoneChecklist);
      hideBtn.textContent = state.hideDoneChecklist
        ? (state.lang === "zh" ? "👁️ 顯示全部" : "👁️ Show All")
        : (state.lang === "zh" ? "🙈 隱藏已完成" : "🙈 Hide Done");
    }

    const visibleItems = state.hideDoneChecklist
      ? state.checklistItems.filter((item) => !item.done || state.editingCheckId === item.id)
      : state.checklistItems;

    if (visibleItems.length === 0 && state.checklistItems.length > 0) {
      list.innerHTML = `<li class="empty-state">${
        state.lang === "zh"
          ? "🎉 全部行前待辦都已完成！點右上角「顯示全部」即可重新檢視。"
          : "🎉 All pre-trip tasks completed! Tap 'Show All' to review."
      }</li>`;
      $("checklist-progress").textContent = `${doneCount} / ${state.checklistItems.length}`;
      return;
    }

    list.innerHTML = visibleItems
      .map((item) => {
        const labelText = item[state.lang] || item.zh || item.en || "";

        if (state.editingCheckId === item.id) {
          return `
            <li class="check-item">
              <div class="check-edit-row">
                <input type="text" class="check-edit-input" id="check-edit-field" value="${escapeHtml(labelText)}" />
                <button type="button" class="btn-primary" data-save-check="${escapeHtml(item.id)}" style="padding:6px 10px;font-size:0.78rem;">${escapeHtml(t.saveBtn)}</button>
                <button type="button" class="check-action-btn" data-cancel-check="1">${escapeHtml(t.cancelBtn)}</button>
              </div>
            </li>
          `;
        }

        const formattedTextHtml = (() => {
          const m = labelText.match(/^(【[^】]+】|\[[^\]]+\])\s*(.*)$/);
          if (!m) return escapeHtml(labelText);
          const tag = m[1].replace(/^[【\[]|[】\]]$/g, "");
          return `<span class="check-cat-tag">${escapeHtml(tag)}</span>${escapeHtml(m[2])}`;
        })();

        return `
          <li class="check-item ${item.done ? "done" : ""}">
            <label class="check-item-main">
              <input type="checkbox" data-check-id="${escapeHtml(item.id)}" ${item.done ? "checked" : ""} />
              <span class="check-item-text">${formattedTextHtml}</span>
            </label>
            <div class="check-item-actions">
              <button type="button" class="check-action-btn" data-edit-check="${escapeHtml(item.id)}">✏️ ${escapeHtml(t.editBtn)}</button>
              <button type="button" class="check-action-btn del" data-del-check="${escapeHtml(item.id)}" aria-label="${escapeHtml(t.deleteBtn)}">✕</button>
            </div>
          </li>
        `;
      })
      .join("");

    $("checklist-progress").textContent = `${doneCount} / ${state.checklistItems.length}`;

    list.querySelectorAll("input[type='checkbox']").forEach((cb) => {
      cb.addEventListener("change", () => {
        const target = state.checklistItems.find((i) => i.id === cb.dataset.checkId);
        if (target) target.done = cb.checked;
        saveState();
        renderChecklist();
      });
    });

    list.querySelectorAll("[data-edit-check]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.editingCheckId = btn.dataset.editCheck;
        renderChecklist();
        const field = $("check-edit-field");
        if (field) {
          field.focus();
          field.select();
          field.addEventListener("keydown", (e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              saveEditedChecklistItem(state.editingCheckId, field.value);
            } else if (e.key === "Escape") {
              state.editingCheckId = null;
              renderChecklist();
            }
          });
        }
      });
    });

    list.querySelectorAll("[data-save-check]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const field = $("check-edit-field");
        saveEditedChecklistItem(btn.dataset.saveCheck, field ? field.value : "");
      });
    });

    list.querySelectorAll("[data-cancel-check]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.editingCheckId = null;
        renderChecklist();
      });
    });

    list.querySelectorAll("[data-del-check]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const delId = btn.dataset.delCheck;
        state.checklistItems = state.checklistItems.filter((i) => i.id !== delId);
        if (DATA.checklist.some((d) => d.id === delId) && !state.dismissedCheckIds.includes(delId)) {
          state.dismissedCheckIds.push(delId);
        }
        saveState();
        renderChecklist();
      });
    });
  }

  function saveEditedChecklistItem(id, newVal) {
    const trimmed = newVal.trim();
    if (!trimmed) return;
    const item = state.checklistItems.find((i) => i.id === id);
    if (item) {
      item[state.lang] = trimmed;
      if (item.isCustom) {
        item.zh = trimmed;
        item.en = trimmed;
      }
    }
    state.editingCheckId = null;
    saveState();
    renderChecklist();
  }

  function renderNotes() {
    const t = DATA.meta[state.lang];
    const list = $("scratchpad-list");

    if (state.notes.length === 0) {
      list.innerHTML = `<li class="empty-state">${escapeHtml(t.emptyNotes)}</li>`;
      return;
    }

    list.innerHTML = state.notes
      .map(
        (note, idx) => `
        <li class="note-item">
          <span>📌 ${escapeHtml(note)}</span>
          <button type="button" class="note-delete" data-note-idx="${idx}" aria-label="Delete">✕</button>
        </li>
      `
      )
      .join("");

    list.querySelectorAll(".note-delete").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.notes.splice(Number(btn.dataset.noteIdx), 1);
        saveState();
        renderNotes();
      });
    });
  }

  function switchTab(tabName) {
    state.activeTab = tabName;
    document.querySelectorAll(".nav-tab, .mobile-tab").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tab === tabName);
    });
    document.querySelectorAll(".tab-panel").forEach((panel) => {
      panel.classList.toggle("active", panel.id === `panel-${tabName}`);
    });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function bindCopyAddress(buttonId, labelId) {
    $(buttonId).addEventListener("click", async () => {
      const t = DATA.meta[state.lang];
      try {
        await navigator.clipboard.writeText(JP_HOTEL_ADDRESS);
      } catch {
        const ta = document.createElement("textarea");
        ta.value = JP_HOTEL_ADDRESS;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      $(labelId).textContent = t.copied;
      setTimeout(() => {
        $(labelId).textContent = DATA.meta[state.lang].copyAddr;
      }, 1800);
    });
  }

  // Live JPY <-> TWD Currency Converter & Kansai Weather Widget
  const KANSAI_CITIES = [
    { key: "osaka", zh: "大阪", en: "Osaka", lat: 34.6937, lon: 135.5023, query: "Osaka weather" },
    { key: "kyoto", zh: "京都", en: "Kyoto", lat: 35.0116, lon: 135.7681, query: "Kyoto weather" },
    { key: "kobe", zh: "神戶", en: "Kobe", lat: 34.6901, lon: 135.1955, query: "Kobe weather" }
  ];

  function wmoWeatherInfo(code) {
    if (code === 0) return { icon: "☀️", zh: "晴朗", en: "Clear" };
    if (code >= 1 && code <= 3) return { icon: "⛅", zh: "多雲", en: "Cloudy" };
    if (code === 45 || code === 48) return { icon: "🌫️", zh: "起霧", en: "Fog" };
    if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) return { icon: "🌧️", zh: "有雨", en: "Rain" };
    if ((code >= 71 && code <= 77) || code === 85 || code === 86) return { icon: "❄️", zh: "下雪", en: "Snow" };
    if (code >= 95) return { icon: "⛈️", zh: "雷雨", en: "Storm" };
    return { icon: "🌤️", zh: "晴時多雲", en: "Partly Cloudy" };
  }

  function renderFxConverter() {
    const rate = state.fxRate || 0.205;
    $("fx-rate-badge").textContent = `1¥ ≈ ${rate.toFixed(3)} TWD`;
    const isJpyToTwd = state.fxDirection === "JPY_TO_TWD";
    $("fx-from-unit").textContent = isJpyToTwd ? "¥" : "NT$";

    const raw = parseFloat($("fx-input").value);
    if (isNaN(raw) || raw < 0) {
      $("fx-result").textContent = isJpyToTwd ? "≈ NT$ 0" : "≈ ¥ 0";
      return;
    }
    if (isJpyToTwd) {
      const twd = Math.round(raw * rate);
      $("fx-result").textContent = `≈ NT$ ${twd.toLocaleString()}`;
    } else {
      const jpy = Math.round(raw / rate);
      $("fx-result").textContent = `≈ ¥ ${jpy.toLocaleString()}`;
    }
  }

  async function fetchLiveFxRate() {
    try {
      const cached = JSON.parse(localStorage.getItem("kansai2027_fx_cache") || "null");
      if (cached && cached.rate) {
        state.fxRate = cached.rate;
        renderFxConverter();
        if (Date.now() - cached.ts < 3 * 60 * 60 * 1000) return;
      }
    } catch {}
    try {
      const res = await fetch("https://open.er-api.com/v6/latest/JPY");
      const json = await res.json();
      if (json && json.rates && json.rates.TWD) {
        state.fxRate = Number(json.rates.TWD);
        localStorage.setItem("kansai2027_fx_cache", JSON.stringify({ rate: state.fxRate, ts: Date.now() }));
        renderFxConverter();
      }
    } catch {}
  }

  function formatShortDate(isoDate) {
    const d = new Date(`${isoDate}T00:00:00`);
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    const wkZh = ["日", "一", "二", "三", "四", "五", "六"];
    const wkEn = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    return state.lang === "zh" ? `${mm}/${dd} (${wkZh[d.getDay()]})` : `${mm}/${dd} (${wkEn[d.getDay()]})`;
  }

  function openWeatherModal(activeIdx = 0) {
    const t = DATA.meta[state.lang];
    let currentIdx = activeIdx;

    const renderModalBody = () => {
      const city = KANSAI_CITIES[currentIdx];
      const d = state.weatherData && state.weatherData[currentIdx];

      const tabsHtml = `
        <div class="wx-modal-tabs">
          ${KANSAI_CITIES.map(
            (c, i) => `<button type="button" class="wx-tab-btn ${i === currentIdx ? "active" : ""}" data-wx-tab="${i}">${escapeHtml(c[state.lang])}</button>`
          ).join("")}
        </div>
      `;

      let contentHtml = `<p class="modal-desc">${escapeHtml(t.wxOffline)}</p>`;
      if (d && d.current && d.daily) {
        const curInfo = wmoWeatherInfo(d.current.weather_code);
        const curTemp = Math.round(d.current.temperature_2m);
        const daysHtml = d.daily.time
          .map((dateStr, i) => {
            const info = wmoWeatherInfo(d.daily.weather_code[i]);
            const tMin = Math.round(d.daily.temperature_2m_min[i]);
            const tMax = Math.round(d.daily.temperature_2m_max[i]);
            const rain = d.daily.precipitation_probability_max ? (d.daily.precipitation_probability_max[i] ?? 0) : 0;
            return `
              <div class="wx-daily-row">
                <span class="wx-daily-date">${escapeHtml(formatShortDate(dateStr))}</span>
                <span class="wx-daily-cond">${info.icon} ${escapeHtml(info[state.lang])}</span>
                <span class="wx-daily-rain">💧 ${rain}%</span>
                <span class="wx-daily-temps">${tMin}° / ${tMax}°</span>
              </div>
            `;
          })
          .join("");

        contentHtml = `
          <div class="wx-current-banner">
            <div>
              <div class="wx-current-desc">${escapeHtml(city[state.lang])} · ${escapeHtml(curInfo[state.lang])}</div>
              <div class="wx-current-temp">${curInfo.icon} ${curTemp}°C</div>
            </div>
            <div class="wx-current-desc" style="text-align:right;">
              ${Math.round(d.daily.temperature_2m_min[0])}° – ${Math.round(d.daily.temperature_2m_max[0])}°C
            </div>
          </div>
          <div class="wx-daily-list">${daysHtml}</div>
        `;
      }

      openModal(`
        <h3 class="modal-title">🌤️ ${escapeHtml(t.wxModalTitle)}</h3>
        <div class="modal-jp">Open-Meteo · Asia/Tokyo</div>
        ${tabsHtml}
        ${contentHtml}
        <a class="btn-primary modal-footer-btn" href="https://www.google.com/search?q=${encodeURIComponent(city.query)}" target="_blank" rel="noopener noreferrer">
          🌐 ${escapeHtml(t.wxOpenExternal)}（${escapeHtml(city[state.lang])}）
        </a>
      `);

      $("modal-body").querySelectorAll("[data-wx-tab]").forEach((btn) => {
        btn.addEventListener("click", () => {
          currentIdx = Number(btn.dataset.wxTab);
          renderModalBody();
        });
      });
    };

    renderModalBody();
  }

  function renderWeatherCard() {
    const t = DATA.meta[state.lang];
    const row = $("wx-cities-row");
    if (!state.weatherData || !Array.isArray(state.weatherData)) {
      row.innerHTML = `<span class="wx-loading">${escapeHtml(t.wxLoading)}</span>`;
      return;
    }

    row.innerHTML = KANSAI_CITIES.map((city, i) => {
      const d = state.weatherData[i];
      if (!d || !d.current) return "";
      const info = wmoWeatherInfo(d.current.weather_code);
      const cur = Math.round(d.current.temperature_2m);
      const tMin = d.daily ? Math.round(d.daily.temperature_2m_min[0]) : cur;
      const tMax = d.daily ? Math.round(d.daily.temperature_2m_max[0]) : cur;
      return `
        <button type="button" class="wx-city-pill" data-wx-city="${i}">
          <span class="wx-city-name">${escapeHtml(city[state.lang])}</span>
          <span class="wx-city-temp">${info.icon} ${cur}°</span>
          <span class="wx-city-range">${tMin}°–${tMax}°</span>
        </button>
      `;
    }).join("");

    row.querySelectorAll("[data-wx-city]").forEach((btn) => {
      btn.addEventListener("click", () => openWeatherModal(Number(btn.dataset.wxCity)));
    });
  }

  async function fetchLiveWeather() {
    try {
      const cached = JSON.parse(localStorage.getItem("kansai2027_wx_cache") || "null");
      if (cached && Array.isArray(cached.data)) {
        state.weatherData = cached.data;
        renderWeatherCard();
        if (Date.now() - cached.ts < 30 * 60 * 1000) return;
      }
    } catch {}
    try {
      const lats = KANSAI_CITIES.map((c) => c.lat).join(",");
      const lons = KANSAI_CITIES.map((c) => c.lon).join(",");
      const url = `https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lons}&current=temperature_2m,weather_code&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=Asia%2FTokyo&forecast_days=7`;
      const res = await fetch(url);
      const json = await res.json();
      if (Array.isArray(json) && json.length === 3) {
        state.weatherData = json;
        localStorage.setItem("kansai2027_wx_cache", JSON.stringify({ data: json, ts: Date.now() }));
        renderWeatherCard();
      }
    } catch {
      if (!state.weatherData) {
        $("wx-cities-row").innerHTML = `<button type="button" class="mini-btn" style="grid-column:1/-1;justify-content:center;" id="wx-fallback-btn">${escapeHtml(DATA.meta[state.lang].wxOffline)}</button>`;
        const fb = $("wx-fallback-btn");
        if (fb) fb.addEventListener("click", () => openWeatherModal(0));
      }
    }
  }

  function getSyncConfig() {
    const fileCfg = window.SYNC_CONFIG || {};
    const params = new URLSearchParams(window.location.search);
    const paramUrl = (params.get("db") || "").trim();
    const localUrl = (localStorage.getItem("kansai2027_sync_db_url") || "").trim();
    const fileUrl = (fileCfg.databaseURL || "").trim();
    const rawUrl = fileUrl || paramUrl || localUrl;
    const databaseURL = rawUrl.replace(/\/+$/, "");
    const roomKey = (
      (fileCfg.roomKey || "").trim() ||
      (params.get("room") || "").trim() ||
      (localStorage.getItem("kansai2027_sync_room") || "").trim() ||
      "kansai2027_family_8k3m9p"
    ).replace(/[^a-zA-Z0-9_-]/g, "");
    return { databaseURL, roomKey, fromFile: Boolean(fileUrl) };
  }

  function updateSyncPill() {
    const btn = $("sync-status-btn");
    const lbl = $("sync-status-label");
    if (!btn || !lbl) return;
    btn.classList.remove("is-local", "is-connecting", "is-connected", "is-error");
    const zh = state.lang === "zh";
    if (syncRuntime.status === "connected") {
      btn.classList.add("is-connected");
      lbl.textContent = zh ? "即時同步中" : "Live Sync";
    } else if (syncRuntime.status === "connecting") {
      btn.classList.add("is-connecting");
      lbl.textContent = zh ? "連線中..." : "Syncing...";
    } else if (syncRuntime.status === "error") {
      btn.classList.add("is-error");
      lbl.textContent = zh ? "同步異常" : "Sync Error";
    } else if (syncRuntime.status === "offline") {
      btn.classList.add("is-local");
      lbl.textContent = zh ? "離線快取" : "Offline";
    } else {
      btn.classList.add("is-local");
      lbl.textContent = zh ? "雲端同步" : "Cloud Sync";
    }
  }

  function buildCloudPayload() {
    return JSON.parse(
      JSON.stringify({
        checklistItems: state.checklistItems || [],
        dismissedCheckIds: state.dismissedCheckIds || [],
        stopChecklists: state.stopChecklists || {},
        notes: state.notes || [],
        customKonbini: state.customKonbini || [],
        eatenItems: state.eatenItems || [],
        updatedBy: CLIENT_ID,
        updatedAt: Date.now()
      })
    );
  }

  function pushCloudNow() {
    if (!syncRuntime.dbRef) return Promise.resolve();
    const payload = buildCloudPayload();
    return syncRuntime.dbRef
      .set(payload)
      .then(() => {
        syncRuntime.lastSyncAt = Date.now();
        if (syncRuntime.status !== "connected") {
          syncRuntime.status = "connected";
          updateSyncPill();
        }
      })
      .catch((err) => {
        syncRuntime.status = "error";
        syncRuntime.errorMsg = (err && err.message) || String(err);
        updateSyncPill();
      });
  }

  function scheduleCloudPush() {
    if (syncRuntime.pushTimer) clearTimeout(syncRuntime.pushTimer);
    syncRuntime.pushTimer = setTimeout(() => {
      syncRuntime.pushTimer = null;
      pushCloudNow();
    }, 150);
  }

  function normalizeStopChecklists(raw) {
    if (!raw || typeof raw !== "object") return {};
    const out = {};
    Object.keys(raw).forEach((k) => {
      const entry = raw[k];
      if (!entry || typeof entry !== "object") return;
      out[k] = {
        doneIds: Array.isArray(entry.doneIds) ? entry.doneIds : [],
        customItems: Array.isArray(entry.customItems) ? entry.customItems : []
      };
    });
    return out;
  }

  function applyCloudSnapshot(val) {
    if (!val || typeof val !== "object") return;
    if (val.updatedBy === CLIENT_ID) {
      syncRuntime.lastSyncAt = val.updatedAt || Date.now();
      return;
    }

    if (Array.isArray(val.dismissedCheckIds)) {
      state.dismissedCheckIds = val.dismissedCheckIds;
    }
    let mergedNewDefaults = false;
    if (Array.isArray(val.checklistItems)) {
      const merged = mergeDefaultChecklist(val.checklistItems, state.dismissedCheckIds);
      state.checklistItems = merged.items;
      mergedNewDefaults = merged.changed;
    } else if ("checklistItems" in val && val.checklistItems === null) {
      state.checklistItems = [];
    }
    state.stopChecklists = normalizeStopChecklists(val.stopChecklists);
    state.notes = Array.isArray(val.notes) ? val.notes : [];
    state.customKonbini = Array.isArray(val.customKonbini) ? val.customKonbini : [];
    state.eatenItems = Array.isArray(val.eatenItems) ? val.eatenItems : [];
    syncRuntime.lastSyncAt = val.updatedAt || Date.now();

    saveState({ skipCloud: !mergedNewDefaults });
    renderChecklist();
    renderNotes();
    renderKonbini();

    if (currentOpenStop && $("detail-modal").classList.contains("open")) {
      const activeEl = document.activeElement;
      const isTypingInModal =
        activeEl &&
        $("modal-body").contains(activeEl) &&
        (activeEl.tagName === "INPUT" || activeEl.tagName === "TEXTAREA");
      if (!isTypingInModal) {
        openStopModal(currentOpenStop.dayId, currentOpenStop.stopIdx);
      }
    }
  }

  function detachCloudSync() {
    if (syncRuntime.dbRef && syncRuntime.valueHandler) {
      syncRuntime.dbRef.off("value", syncRuntime.valueHandler);
    }
    if (syncRuntime.connRef && syncRuntime.connHandler) {
      syncRuntime.connRef.off("value", syncRuntime.connHandler);
    }
    syncRuntime.dbRef = null;
    syncRuntime.connRef = null;
    syncRuntime.valueHandler = null;
    syncRuntime.connHandler = null;
  }

  function initCloudSync() {
    detachCloudSync();
    const cfg = getSyncConfig();
    syncRuntime.activeUrl = cfg.databaseURL;
    syncRuntime.activeRoom = cfg.roomKey;
    syncRuntime.errorMsg = "";

    if (!cfg.databaseURL) {
      syncRuntime.status = "local";
      updateSyncPill();
      return;
    }

    if (!/^https:\/\/[a-zA-Z0-9.-]+(firebaseio\.com|firebasedatabase\.app)$/i.test(cfg.databaseURL)) {
      syncRuntime.status = "error";
      syncRuntime.errorMsg =
        state.lang === "zh"
          ? "資料庫網址格式不正確（需為 https://...firebasedatabase.app 或 firebaseio.com）"
          : "Invalid Firebase Realtime Database URL.";
      updateSyncPill();
      return;
    }

    if (typeof window.firebase === "undefined" || !window.firebase.database) {
      syncRuntime.status = "offline";
      updateSyncPill();
      return;
    }

    try {
      syncRuntime.status = "connecting";
      updateSyncPill();

      const appName = `kansaiSync_${cfg.databaseURL}`;
      let fbApp = window.firebase.apps.find((a) => a.name === appName);
      if (!fbApp) {
        fbApp = window.firebase.initializeApp({ databaseURL: cfg.databaseURL }, appName);
      }
      const db = fbApp.database();
      const connRef = db.ref(".info/connected");
      const roomRef = db.ref(`rooms/${cfg.roomKey}`);

      syncRuntime.connRef = connRef;
      syncRuntime.dbRef = roomRef;

      syncRuntime.connHandler = connRef.on("value", (snap) => {
        if (snap.val() === true) {
          syncRuntime.status = "connected";
          syncRuntime.errorMsg = "";
        } else if (syncRuntime.status !== "error") {
          syncRuntime.status = "offline";
        }
        updateSyncPill();
      });

      syncRuntime.valueHandler = roomRef.on(
        "value",
        (snap) => {
          const val = snap.val();
          if (val === null) {
            pushCloudNow();
          } else {
            applyCloudSnapshot(val);
          }
          if (syncRuntime.status !== "connected") {
            syncRuntime.status = "connected";
            updateSyncPill();
          }
        },
        (err) => {
          syncRuntime.status = "error";
          syncRuntime.errorMsg = (err && err.message) || String(err);
          updateSyncPill();
        }
      );
    } catch (err) {
      syncRuntime.status = "error";
      syncRuntime.errorMsg = (err && err.message) || String(err);
      updateSyncPill();
    }
  }

  function openSyncModal() {
    const zh = state.lang === "zh";
    const cfg = getSyncConfig();
    const statusTextMap = {
      connected: zh ? "🟢 雲端即時同步中（電腦＆爸媽手機 1 秒內自動同步）" : "🟢 Connected — Live real-time sync active!",
      connecting: zh ? "🟡 正在連線至雲端資料庫..." : "🟡 Connecting to cloud database...",
      offline: zh ? "⚪ 目前為離線快取模式（連上網路後自動恢復同步）" : "⚪ Offline cache mode (auto-syncs when online)",
      error: zh ? `🔴 連線異常：${syncRuntime.errorMsg}` : `🔴 Connection error: ${syncRuntime.errorMsg}`,
      local: zh ? "⚪ 目前為本機模式（尚未填入 Firebase 資料庫網址）" : "⚪ Local-only mode (Firebase Database URL not set yet)"
    };
    const lastTimeStr = syncRuntime.lastSyncAt
      ? new Date(syncRuntime.lastSyncAt).toLocaleTimeString(zh ? "zh-TW" : "en-US", { hour12: false })
      : "—";

    openModal(`
      <span class="modal-time">☁️ ${zh ? "跨裝置即時同步" : "Real-Time Cloud Sync"}</span>
      <h3 class="modal-title">${zh ? "家族雲端同步設定" : "Family Live Sync Setup"}</h3>
      <div class="sync-status-box">
        <div class="sync-badge-inline">${escapeHtml(statusTextMap[syncRuntime.status] || statusTextMap.local)}</div>
        <div style="color:var(--ink-muted);font-size:0.8rem;">
          ${zh ? `同步範圍：行前待辦、新增筆記、景點打勾清單、超商已吃標記＆自訂商品 ｜ 最近同步：${lastTimeStr}` : `Synced: Checklist, Notes, Spot Checklists, Tried Items & Custom Store Items | Last sync: ${lastTimeStr}`}
        </div>
      </div>

      <form class="form-grid" id="sync-config-form">
        <div class="form-field">
          <label>${zh ? "Firebase Realtime Database 網址" : "Firebase Realtime Database URL"}</label>
          <input type="url" id="sync-url-input" placeholder="https://your-project-default-rtdb.asia-southeast1.firebasedatabase.app" value="${escapeHtml(cfg.databaseURL)}" />
        </div>
        <div class="form-field">
          <label>${zh ? "家族同步房號（家人需一致）" : "Family Room Key (Same for all devices)"}</label>
          <input type="text" id="sync-room-input" value="${escapeHtml(cfg.roomKey)}" />
        </div>
        <div class="form-actions">
          <button type="submit" class="btn-primary">${zh ? "💾 儲存並立即連線" : "💾 Save & Connect"}</button>
          ${
            syncRuntime.dbRef
              ? `<button type="button" class="btn-secondary" id="sync-force-push-btn">${zh ? "📤 上傳本機資料" : "📤 Push Local"}</button>`
              : ""
          }
        </div>
      </form>
      <p style="font-size:0.79rem;color:var(--ink-muted);margin-top:12px;line-height:1.55;">
        ${
          zh
            ? "💡 建議把 Firebase 資料庫網址也寫進網站資料夾的 <code>sync-config.js</code> 再發布到免費網址，爸媽手機一打開就會直接自動連線、完全不用手動貼網址！"
            : "💡 Put your Firebase URL inside <code>sync-config.js</code> before publishing so family phones auto-connect with zero setup!"
        }
      </p>
    `);

    $("sync-config-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const urlVal = $("sync-url-input").value.trim().replace(/\/+$/, "");
      const roomVal = $("sync-room-input").value.trim().replace(/[^a-zA-Z0-9_-]/g, "") || "kansai2027_family_8k3m9p";
      if (window.SYNC_CONFIG) {
        window.SYNC_CONFIG.databaseURL = urlVal;
        window.SYNC_CONFIG.roomKey = roomVal;
      }
      localStorage.setItem("kansai2027_sync_db_url", urlVal);
      localStorage.setItem("kansai2027_sync_room", roomVal);
      initCloudSync();
      closeModal();
    });

    const pushBtn = $("sync-force-push-btn");
    if (pushBtn) {
      pushBtn.addEventListener("click", () => {
        pushCloudNow().then(() => openSyncModal());
      });
    }
  }

  function renderAll() {
    renderStaticText();
    updateSyncPill();
    renderDaySelector();
    renderItinerary();
    renderKonbini();
    renderTransit();
    renderTransitMaps();
    renderHotel();
    renderChecklist();
    renderNotes();
  }

  function initEvents() {
    $("sync-status-btn").addEventListener("click", openSyncModal);

    $("lang-toggle").addEventListener("click", () => {
      state.lang = state.lang === "zh" ? "en" : "zh";
      saveState({ langOnly: true });
      renderAll();
    });

    document.querySelectorAll(".nav-tab, .mobile-tab").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

    $("view-mode-btn").addEventListener("click", () => {
      state.singleDayMode = !state.singleDayMode;
      renderStaticText();
      renderDaySelector();
      renderItinerary();
    });

    document.querySelectorAll(".shop-mode-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.activeShopMode = btn.dataset.mode;
        state.activeCategory = "all";
        document.querySelectorAll(".cat-btn").forEach((b) => b.classList.toggle("active", b.dataset.cat === "all"));
        renderKonbini();
      });
    });

    document.querySelectorAll(".store-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.activeStore = btn.dataset.store;
        document.querySelectorAll(".store-btn").forEach((b) => b.classList.toggle("active", b === btn));
        renderKonbini();
      });
    });

    document.querySelectorAll(".cat-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.activeCategory = btn.dataset.cat;
        document.querySelectorAll(".cat-btn").forEach((b) => b.classList.toggle("active", b === btn));
        renderKonbini();
      });
    });

    document.querySelectorAll(".map-filter-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.activeMapFilter = btn.dataset.mapcat;
        document.querySelectorAll(".map-filter-btn").forEach((b) => b.classList.toggle("active", b === btn));
        renderTransitMaps();
      });
    });

    $("open-add-konbini-btn").addEventListener("click", openAddKonbiniModal);

    if ($("toggle-hide-eaten-btn")) {
      $("toggle-hide-eaten-btn").addEventListener("click", () => {
        state.hideEaten = !state.hideEaten;
        renderKonbini();
      });
    }

    if ($("toggle-hide-done-btn")) {
      $("toggle-hide-done-btn").addEventListener("click", () => {
        state.hideDoneChecklist = !state.hideDoneChecklist;
        renderChecklist();
      });
    }

    $("modal-close").addEventListener("click", closeModal);
    $("detail-modal").addEventListener("click", (e) => {
      if (e.target === $("detail-modal")) closeModal();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") closeModal();
    });

    $("checklist-add-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const input = $("checklist-add-input");
      const val = input.value.trim();
      if (!val) return;
      state.checklistItems.unshift({
        id: `chk_${Date.now()}`,
        isCustom: true,
        zh: val,
        en: val,
        done: false
      });
      input.value = "";
      saveState();
      renderChecklist();
    });

    $("scratchpad-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const input = $("scratchpad-input");
      const val = input.value.trim();
      if (!val) return;
      state.notes.unshift(val);
      input.value = "";
      saveState();
      renderNotes();
    });

    $("fx-input").addEventListener("input", renderFxConverter);
    $("fx-swap-btn").addEventListener("click", () => {
      state.fxDirection = state.fxDirection === "JPY_TO_TWD" ? "TWD_TO_JPY" : "JPY_TO_TWD";
      renderFxConverter();
    });
    $("wx-more-btn").addEventListener("click", () => openWeatherModal(0));

    bindCopyAddress("copy-addr-btn-2", "copy-addr-label-2");
  }

  initEvents();
  renderAll();
  initCloudSync();
  fetchLiveFxRate();
  fetchLiveWeather();
})();
