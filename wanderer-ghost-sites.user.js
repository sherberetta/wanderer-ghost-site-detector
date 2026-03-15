// ==UserScript==
// @name         Wanderer Ghost Site Detector
// @namespace    https://github.com/sherberetta/wanderer-ghost-site-detector
// @version      1.1.0
// @description  Scans all systems on your Wanderer map and highlights any with Ghost Sites (Covert Research Facilities)
// @author       sherberetta
// @match        https://wanderer.ltd/*
// @match        https://*.wanderer.ltd/*
// @match        https://wanderer.riot-formation.com/*
// @grant        none
// @run-at       document-start
// ==/UserScript==

(function () {
  "use strict";

  // ─── Config ────────────────────────────────────────────────────────────────
  // TEST MODE: change to 'covert research facility' for production use.
  const GHOST_KEYWORD = "covert research facility";

  // ─── State ─────────────────────────────────────────────────────────────────
  /** @type {Map<string, boolean>} systemId → hasGhostSite */
  const ghostCache = new Map();

  // ─── Ghost site detection ───────────────────────────────────────────────────
  function isGhostSig(sig) {
    const haystack = [sig.type, sig.name]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return haystack.includes(GHOST_KEYWORD);
  }

  /** Update cache and DOM for a single system. */
  function updateSystem(systemId, signatures) {
    const id = String(systemId);
    const prev = ghostCache.get(id);
    const has = (signatures || []).some(isGhostSig);
    ghostCache.set(id, has);
    if (prev !== has) {
      if (has) {
        const matched = signatures
          .filter(isGhostSig)
          .map((s) => s.name || s.type);
        console.log(`[WGSD] 👻 Ghost site detected in system ${id}:`, matched);
      } else if (prev === true) {
        console.log(`[WGSD] System ${id} ghost site cleared.`);
      }
      applyIcon(id, has);
    }
  }

  // ─── Map event handling ─────────────────────────────────────────────────────
  function onMapEvent({ type, body }) {
    if (!type) return;

    if (type === "init" && Array.isArray(body?.systems)) {
      body.systems.forEach((sys) => pushGetSignatures(String(sys.id)));
    }

    if (type === "add_systems" && Array.isArray(body)) {
      body.forEach((sys) => pushGetSignatures(String(sys.id)));
    }

    if (type === "signatures_updated") {
      pushGetSignatures(String(body));
    }

    if (type === "remove_systems" && Array.isArray(body)) {
      body.forEach((sysId) => {
        ghostCache.delete(String(sysId));
        removeIcon(String(sysId));
      });
    }

    updatePanel();
  }

  // ─── WebSocket interception ─────────────────────────────────────────────────
  const OrigWebSocket = window.WebSocket;

  function InterceptedWS(url, ...rest) {
    const ws = rest.length
      ? new OrigWebSocket(url, ...rest)
      : new OrigWebSocket(url);

    if (typeof url === "string" && url.includes("/live")) {
      // ── Intercept incoming messages ──
      ws.addEventListener("message", (event) => {
        if (typeof event.data !== "string") return;
        try {
          const msg = JSON.parse(event.data);
          if (!Array.isArray(msg)) return;
          const [, , , msgEvent, payload] = msg;
          // Phoenix LiveView push_event data arrives inside diff.e
          if (msgEvent === "diff" && Array.isArray(payload?.e)) {
            for (const [evName, evPayload] of payload.e) {
              if (evName === "map_event") onMapEvent(evPayload);
            }
          }
        } catch (_) {}
      });
    }

    return ws;
  }

  // Wire up prototype so instanceof checks still work
  InterceptedWS.prototype = OrigWebSocket.prototype;
  Object.setPrototypeOf(InterceptedWS, OrigWebSocket);
  window.WebSocket = InterceptedWS;

  // ─── Send get_signatures via liveSocket channel ─────────────────────────────
  function getMapperChannel() {
    if (!window.liveSocket) return null;
    const mapperEl = document.getElementById("mapper");
    if (!mapperEl) return null;

    // #mapper is a hook – its view is the nearest ancestor with data-phx-session
    const viewEl =
      mapperEl.closest("[data-phx-session]") ||
      document.querySelector("[data-phx-session]");
    const view = viewEl ? window.liveSocket.getViewByEl(viewEl) : null;
    return view?.channel ?? null;
  }

  function pushGetSignatures(sysId, attempt = 0) {
    const channel = getMapperChannel();
    if (!channel) {
      if (attempt < 5) {
        setTimeout(() => pushGetSignatures(sysId, attempt + 1), 300);
      } else {
        console.warn(`[WGSD] could not get channel for ${sysId} after retries`);
      }
      return;
    }

    channel
      .push(
        "event",
        {
          type: "hook",
          event: "get_signatures",
          value: { system_id: sysId },
          cid: null,
          uploads: {},
          ref: null,
        },
        10000,
      )
      .receive("ok", (resp) => {
        // PLV 1.0: {:reply, data, socket} lands in diff.r
        const sigs =
          resp?.diff?.r?.signatures ??
          resp?.reply?.signatures ??
          resp?.signatures;
        if (Array.isArray(sigs)) {
          updateSystem(sysId, sigs);
        }
        updatePanel();
      })
      .receive("error", (err) =>
        console.warn(`[WGSD] error fetching sigs for ${sysId}:`, err),
      );
  }

  // ─── DOM: icon overlay on ReactFlow nodes ───────────────────────────────────
  const ICON_CLASS = "wgsd-ghost-icon";

  const iconStyle = `
    position: absolute;
    top: -10px;
    right: -10px;
    width: 18px;
    height: 18px;
    background: rgba(255, 100, 0, 0.92);
    border: 1.5px solid #fff;
    border-radius: 50%;
    z-index: 9999;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 11px;
    line-height: 1;
    cursor: help;
    pointer-events: auto;
    box-shadow: 0 0 6px rgba(255,100,0,0.8);
  `;

  function applyIcon(sysId, hasGhost) {
    const node = document.querySelector(
      `.react-flow__node[data-id="${sysId}"]`,
    );
    if (!node) return;
    const existing = node.querySelector(`.${ICON_CLASS}`);
    if (hasGhost && !existing) {
      const icon = document.createElement("div");
      icon.className = ICON_CLASS;
      icon.title = "Ghost Site (Covert Research Facility) detected!";
      icon.style.cssText = iconStyle;
      icon.textContent = "👻";
      node.appendChild(icon);
    } else if (!hasGhost && existing) {
      existing.remove();
    }
  }

  function removeIcon(sysId) {
    const node = document.querySelector(
      `.react-flow__node[data-id="${sysId}"]`,
    );
    node?.querySelector(`.${ICON_CLASS}`)?.remove();
  }

  /** Re-apply all cached icons after DOM changes. */
  function refreshIcons() {
    ghostCache.forEach((hasGhost, sysId) => applyIcon(sysId, hasGhost));
  }

  // ─── Status panel ───────────────────────────────────────────────────────────
  let panelEl = null;

  function ensurePanel() {
    if (panelEl && document.body.contains(panelEl)) return;
    panelEl = document.createElement("div");
    panelEl.id = "wgsd-panel";
    panelEl.style.cssText = `
      position: fixed;
      bottom: 12px;
      right: 12px;
      z-index: 100000;
      background: rgba(20, 20, 30, 0.92);
      color: #e0e0e0;
      font: 12px/1.4 monospace;
      padding: 6px 10px;
      border-radius: 6px;
      border: 1px solid rgba(255,100,0,0.6);
      pointer-events: none;
      user-select: none;
      min-width: 140px;
    `;
    document.body.appendChild(panelEl);
  }

  function updatePanel() {
    ensurePanel();
    const total = ghostCache.size;
    const ghosts = [...ghostCache.values()].filter(Boolean).length;
    panelEl.innerHTML =
      ghosts > 0
        ? `👻 <span style="color:#ff6600;font-weight:bold">${ghosts}</span> ghost site${ghosts > 1 ? "s" : ""} / ${total} sys`
        : `👻 No ghost sites (${total} sys)`;
  }

  // ─── MutationObserver: re-apply icons after map DOM changes ─────────────────
  const nodeObserver = new MutationObserver(refreshIcons);

  function attachNodeObserver() {
    const nodesContainer = document.querySelector(".react-flow__nodes");
    if (nodesContainer) {
      nodeObserver.observe(nodesContainer, { childList: true, subtree: false });
    }
  }

  // Watch for the ReactFlow container to appear
  const bodyObserver = new MutationObserver(() => {
    if (document.querySelector(".react-flow__nodes")) {
      bodyObserver.disconnect();
      attachNodeObserver();
      refreshIcons();
      updatePanel();
    }
  });

  document.addEventListener("DOMContentLoaded", () => {
    bodyObserver.observe(document.body, { childList: true, subtree: true });
    // Panel is cosmetic – create it early so it shows "waiting" state
    ensurePanel();
    panelEl.textContent = "👻 Waiting for map…";
  });
})();
