// Show the planet once: lock panning to the world and stop zoom-out at repeats.
var worldBounds = L.latLngBounds([[-90, -180], [90, 180]]);

var map = L.map('map', {
    maxBounds: worldBounds,
    maxBoundsViscosity: 1.0,
    worldCopyJump: false
});

L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    noWrap: true
}).addTo(map);

// Stop zoom-out at the level where the world just fits, following window resize.
function fitWorld() {
    map.setMinZoom(map.getBoundsZoom(worldBounds));
}
fitWorld();
map.fitBounds(worldBounds);
map.on("resize", fitWorld);

// Pin position [lat, lng] for each ADR-0004 region.
// global and multi-region have no place, so they sit in the Atlantic.
var COORDS = {
    "north-america": [45, -100],
    "south-america": [-15, -60],
    "africa": [0, 20],
    "north-asia": [60, 95],
    "east-asia": [35, 105],
    "europe": [53, 20],
    "oceania": [-20, 165],
    "middle-east": [28, 45],
    "sahel-west-africa": [14, 0],
    "horn-east-africa": [7, 42],
    "southern-africa": [-22, 24],
    "mediterranean-southern-europe": [39, 10],
    "mena": [27, 28],
    "central-asia": [43, 65],
    "south-east-asia": [8, 110],
    "australia": [-25, 134],
    "americas-drylands": [23, -102],
    "global": [10, -35],
    "multi-region": [-30, -15]
};

// Leaf regions that roll up into each parent. Mirrors PARENTS in
// eval/taxonomy.py, so filtered pin counts match the server's /api/regions.
var PARENTS = {
    "north-america": ["americas-drylands"],
    "south-america": ["americas-drylands"],
    "africa": ["sahel-west-africa", "horn-east-africa", "southern-africa", "mena"],
    "north-asia": ["central-asia"],
    "east-asia": ["south-east-asia"],
    "europe": ["mediterranean-southern-europe"],
    "oceania": ["australia"],
    "middle-east": ["mena"]
};

// Server caps /api/events at this many rows (MAX_LIMIT in app.py); ask for the
// full page so filtered counts are accurate for the current dataset.
var MAX_EVENTS = 200;

// Active filters. An empty string means "all", matching the "All" option.
var filters = {topic: "", signal_type: ""};

// Query fragment for the active filters, appended to /api/events requests.
function filterQuery() {
    return Object.entries(filters)
        .filter(([, value]) => value)
        .map(([name, value]) => "&" + name + "=" + encodeURIComponent(value))
        .join("");
}

var info = document.getElementById("info-body");

// Escape feed text before putting it in innerHTML
function esc(text) {
    var div = document.createElement("div");
    div.textContent = text;
    return div.innerHTML;
}

// Pin radius grows with the square root of the count, muted pins are small
function radius(count, max) {
    return count ? 6 + 14 * Math.sqrt(count / max) : 5;
}

var hovered;

// Show the latest event for a region. Parents include their leaves.
function showLatest(region) {
    hovered = region;
    fetch("/api/events?limit=1&region=" + region + filterQuery())
    .then(response => {
        if (!response.ok) throw new Error(response.status);
        return response.json();
    })
    .then(events => {
        if (hovered !== region) return;
        var data = events[0];
        info.innerHTML = data
            ? "<b>" + esc(data.title) + "</b><br>" +
              esc(data.summary) + "<br><i>" +
              esc(data.signal_type) + "</i>"
            : "No events";
    })
    .catch(() => {
        if (hovered === region) info.textContent = "Could not load events";
    });
}

var panel = document.getElementById("panel");
var panelTitle = document.getElementById("panel-title");
var panelCount = document.getElementById("panel-count");
var panelBody = document.getElementById("panel-body");
var EVENT_LIMIT = 20;

// Create an element. Text goes in as textContent, so feed text is safe.
function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
}

// Only http(s) links, so a feed cannot inject a javascript: URL
function safeUrl(url) {
    try {
        var parsed = new URL(url);
        return /^https?:$/.test(parsed.protocol) ? parsed.href : null;
    } catch (e) {
        return null;
    }
}

// Published date, falling back to ingested. Null if neither parses.
function eventDate(event) {
    for (const raw of [event.published_at, event.ingested_at]) {
        var date = raw ? new Date(raw) : null;
        if (date && !isNaN(date)) return date;
    }
    return null;
}

function countText(shown, total) {
    var noun = total === 1 ? " event" : " events";
    return shown < total ? "Latest " + shown + " of " + total + noun : total + noun;
}

function eventCard(event) {
    var card = el("article", "event");
    card.appendChild(el("h3", "", event.title));

    // Fixture summaries equal the title, so skip the repeat
    if (event.summary && event.summary.trim() !== (event.title || "").trim()) {
        card.appendChild(el("p", "summary", event.summary));
    }

    var meta = el("div", "meta");
    if (event.signal_type) {
        var badge = el("span", "badge", event.signal_type);
        badge.dataset.signal = event.signal_type;
        meta.appendChild(badge);
    }
    if (event.topic) meta.appendChild(el("span", "topic", event.topic));

    var date = eventDate(event);
    if (date) {
        var time = el("time", "", date.toLocaleDateString(undefined,
            {year: "numeric", month: "short", day: "numeric"}));
        time.dateTime = date.toISOString();
        meta.appendChild(time);
    }

    var href = safeUrl(event.url);
    if (href) {
        var link = el("a", "", "Source");
        link.href = href;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        meta.appendChild(link);
    } else {
        meta.appendChild(el("span", "muted", "No source link"));
    }

    card.appendChild(meta);
    return card;
}

var opened;

// Latest pin counts for the active filters, region -> count. Keyed by region so
// the panel and pin labels read the filtered total without another request.
var currentCounts = {};

// Open the side panel with recent events for a region. Parents include their leaves.
function showPanel(region) {
    opened = region;
    panelTitle.textContent = region;
    panelCount.textContent = "";
    panelBody.replaceChildren(el("p", "state", "Loading events..."));
    panel.hidden = false;

    fetch("/api/events?limit=" + EVENT_LIMIT + "&region=" + region + filterQuery())
    .then(response => {
        if (!response.ok) throw new Error(response.status);
        return response.json();
    })
    .then(events => {
        if (opened !== region) return;
        var total = Math.max(currentCounts[region] || 0, events.length);
        panelCount.textContent = countText(events.length, total);
        panelBody.replaceChildren(...(events.length
            ? events.map(eventCard)
            : [el("p", "state", "No events for this region yet")]));
    })
    .catch(() => {
        if (opened !== region) return;
        panelBody.replaceChildren(el("p", "state error", "Could not load events"));
    });
}

// Make a pin reachable by keyboard: Tab to focus (shows hover info),
// Enter or Space to open the side panel, same as mouse hover and click.
function makeFocusable(marker, region, label) {
    var node = marker.getElement();
    if (!node) return;
    node.setAttribute("tabindex", "0");
    node.setAttribute("role", "button");
    node.setAttribute("aria-label", label);
    node.addEventListener("focus", () => showLatest(region));
    node.addEventListener("keydown", event => {
        if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            showPanel(region);
        }
    });
}

document.getElementById("panel-close").addEventListener("click", () => {
    opened = null;
    panel.hidden = true;
});

var markers = {};

function pinLabel(region, count) {
    return region + ": " + count + (count === 1 ? " event" : " events");
}

// Draw or restyle a pin per region, scaling radius to the biggest count.
function renderPins(counts) {
    currentCounts = counts;
    var max = Math.max(1, ...Object.values(counts));

    // Biggest first, so small pins stay on top and hoverable
    var regions = Object.keys(counts)
        .filter(region => COORDS[region])
        .sort((a, b) => counts[b] - counts[a]);

    for (const region of regions) {
        var count = counts[region];
        var style = {
            color: count ? "#8c3b00" : "#888",
            fillColor: count ? "#e8751a" : "#bbb",
            fillOpacity: count ? 0.7 : 0.3,
            weight: 2
        };

        var marker = markers[region];
        if (marker) {
            marker.setStyle(style);
            marker.setRadius(radius(count, max));
            marker.setTooltipContent(region + ": " + count);
            var node = marker.getElement();
            if (node) node.setAttribute("aria-label", pinLabel(region, count));
            continue;
        }

        style.radius = radius(count, max);
        marker = L.circleMarker(COORDS[region], style).addTo(map);
        marker.bindTooltip(region + ": " + count);
        marker.on("mouseover", () => showLatest(region));
        marker.on("click", () => showPanel(region));
        markers[region] = marker;

        // Keyboard access: make each pin a focusable button.
        // circleMarker renders as an SVG path once it is on the map.
        makeFocusable(marker, region, pinLabel(region, count));
    }
}

// Roll leaf-region event counts up to parents, matching count_by_region.
function countsFromEvents(events) {
    var byRegion = {};
    for (const event of events) {
        byRegion[event.region] = (byRegion[event.region] || 0) + 1;
    }
    var counts = {};
    for (const region of Object.keys(COORDS)) {
        var group = [region].concat(PARENTS[region] || []);
        counts[region] = group.reduce((n, leaf) => n + (byRegion[leaf] || 0), 0);
    }
    return counts;
}

// Load pin counts for the active filters, then refresh an open panel.
// No filters: use the server's /api/regions. Filtered: count /api/events.
function loadCounts() {
    var query = filterQuery();
    var url = query ? "/api/events?limit=" + MAX_EVENTS + query : "/api/regions";

    fetch(url)
    .then(response => {
        if (!response.ok) throw new Error(response.status);
        return response.json();
    })
    .then(data => {
        renderPins(query ? countsFromEvents(data) : data);
        if (opened) showPanel(opened);
    })
    .catch(() => {
        info.textContent = "Could not load regions";
    });
}

for (const select of document.querySelectorAll(".filter-select")) {
    select.addEventListener("change", event => {
        filters[event.target.name] = event.target.value;
        loadCounts();
    });
}

loadCounts();
