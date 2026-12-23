window.BASE_PATH = window.location.pathname.replace(/\/[^\/]*$/, "");

// Every /api call goes through here: adds the base path and the login token
window.apiFetch = function(path, options = {}) {
    const headers = { ...options.headers };
    if (token) headers['Authorization'] = 'Bearer ' + token;
    return fetch(window.BASE_PATH + path, { ...options, headers });
};

let map;
let geojsonLayer;
let currentParcelId = null;
let token = localStorage.getItem('token') || null;
let currentUser = localStorage.getItem('username') || null;

// Initialization array for offline Notes
let offlineNotesQueue = JSON.parse(localStorage.getItem('offlineNotes') || '[]');
let offlineRatingsQueue = JSON.parse(localStorage.getItem('offlineRatings') || '[]');

let layersControl;

// Draw Mode Variables
let isDrawMode = false;
let currentLineCoords = [];
let redoStack = [];
let currentLineLayer = null;
let currentDrawColor = 'red';
let currentDrawType = 'Électricité';
let drawnLayers = {}; // Store layers by ID
let editingLineData = null;

// Legend management Data
let linesByData = []; // Array of { layer: featureGroup, data: { id, type, ... } }

// Parse URL for share link first, else localStorage
let urlParams = new URLSearchParams(window.location.search);
let hiddenCategories = new Set();
let isParcelsHidden = false;

if (urlParams.has('hidden')) {
    let hiddenParam = urlParams.get('hidden');
    if (hiddenParam) {
        hiddenParam.split(',').forEach(c => hiddenCategories.add(decodeURIComponent(c)));
    }
    isParcelsHidden = urlParams.get('parcels') === '1';
    
    // Save to localStorage immediately
    localStorage.setItem('hiddenCategories', JSON.stringify(Array.from(hiddenCategories)));
    localStorage.setItem('isParcelsHidden', isParcelsHidden ? '1' : '0');
    
    // Clean URL
    window.history.replaceState({}, document.title, window.location.pathname);
} else {
    try {
        let stored = JSON.parse(localStorage.getItem('hiddenCategories'));
        if (Array.isArray(stored)) {
            stored.forEach(c => hiddenCategories.add(c));
        }
    } catch(e) {}
    isParcelsHidden = localStorage.getItem('isParcelsHidden') === '1';
}

// Parcelles en violet : commune d'Aigurande (36001), 15 parcelles, 124 490 m² soit 12,45 ha.
// Identifiants complets : les mêmes numéros existent aussi à Crozon (36061), à 6 km.
const highlightedParcelIds = new Set(['C0516', 'C0519', 'C0517', 'C0533', 'C0713', 'C0714', 'C0722', 'C0720', 'C0725', 'C0958', 'C0959', 'C0960', 'C0961', 'C0727', 'C0732'].map(n => '360010000' + n));

function isHighlightedParcelId(parcelId) {
    if (!parcelId) return false;
    return highlightedParcelIds.has(String(parcelId));
}

function formatTime(dateStr) {
    if (!dateStr) return '';
    // Gestion robuste si c'est un objet Date
    if (typeof dateStr === 'object' || typeof dateStr === 'number') {
        return new Date(dateStr).toLocaleTimeString('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit' });
    }
    const d = dateStr.endsWith('Z') ? new Date(dateStr) : new Date(dateStr + 'Z');
    return d.toLocaleTimeString('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit' });
}

function formatCommentDate(dateStr) {
    if (!dateStr) return '';
    const d = (typeof dateStr === 'object' || typeof dateStr === 'number')
        ? new Date(dateStr)
        : (String(dateStr).endsWith('Z') ? new Date(dateStr) : new Date(dateStr + 'Z'));

    const dayKeyFormatter = new Intl.DateTimeFormat('fr-CA', {
        timeZone: 'Europe/Paris',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    });

    const todayKey = dayKeyFormatter.format(new Date());
    const targetKey = dayKeyFormatter.format(d);

    const toUtcDay = (key) => {
        const [year, month, day] = key.split('-').map(Number);
        return Date.UTC(year, month - 1, day);
    };

    const diffDays = Math.round((toUtcDay(todayKey) - toUtcDay(targetKey)) / 86400000);
    if (diffDays === 0) return `${formatTime(d)}`;
    if (diffDays === 1) return `hier à ${formatTime(d)}`;

    const dateLabel = d.toLocaleDateString('fr-FR', {
        timeZone: 'Europe/Paris',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    });
    return `${dateLabel} ${formatTime(d)}`;
}

// Add a simple client-side logger
function clientLog(msg) {
    console.log(`${new Date().toLocaleTimeString('fr-FR', { timeZone: 'Europe/Paris' })} - ${msg}`);
}

// Initialize the Map
function initMap() {
    clientLog('Initializing Map');
    // 46°27'10.2"N 1°51'36.4"E -> 46.4528333, 1.8601111

    const osm = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 21, maxNativeZoom: 19, attribution: '© OpenStreetMap contributors' });
    const ign = L.tileLayer('https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=GEOGRAPHICALGRIDSYSTEMS.PLANIGNV2&STYLE=normal&FORMAT=image/png&TILEMATRIXSET=PM&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}', { maxZoom: 21, maxNativeZoom: 19, attribution: '© IGN' });
    const sat1 = L.tileLayer('https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=ORTHOIMAGERY.ORTHOPHOTOS&STYLE=normal&FORMAT=image/jpeg&TILEMATRIXSET=PM&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}', { maxZoom: 21, maxNativeZoom: 19, attribution: '© IGN' });
    const sat2 = L.tileLayer('https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 21, maxNativeZoom: 19, attribution: 'Tiles © Esri' });

    map = L.map('map', {
        zoomControl: false,
        attributionControl: false,
        maxZoom: 21,
        layers: [osm] // Couche par défaut
    }).setView([46.4528333, 1.8601111], 15);

    function updateZoomScale(e) {
        if (!map) return;
        let zoom = (e && e.zoom !== undefined) ? e.zoom : map.getZoom();
        let scale = Math.pow(2, zoom - 16);
        // Limiter la taille maximale pour que le texte ne devienne pas énorme
        scale = Math.min(scale, 2.5);
        document.documentElement.style.setProperty('--map-zoom-scale', scale);
    }
    map.on('zoom', updateZoomScale);
    map.on('zoomanim', updateZoomScale);
    updateZoomScale();

    // Contrôle des calques
    const baseMaps = {
        "Plan OpenStreetMap": osm,
        "Plan IGN": ign,
        "Satellite 1": sat1,
        "Satellite 2": sat2
    };

    const savedLayerName = localStorage.getItem('selectedBaseLayer');
    if (savedLayerName && baseMaps[savedLayerName]) {
        map.removeLayer(osm);
        baseMaps[savedLayerName].addTo(map);
    }

    map.on('baselayerchange', function (e) {
        localStorage.setItem('selectedBaseLayer', e.name);
    });

    const isMobileViewport = window.innerWidth <= 768;
    layersControl = L.control.layers(baseMaps, null, { position: 'bottomleft' }).addTo(map);
    if (isMobileViewport && layersControl && layersControl.getContainer) {
        layersControl.getContainer().classList.add('layers-control-mobile');
    }

    // Fermeture croisée Légende / Layers
    layersControl.getContainer().addEventListener('mouseenter', () => {
        if (typeof isLegendOpen !== 'undefined' && isLegendOpen) window.toggleLegend();
    });
    layersControl.getContainer().addEventListener('click', () => {
        if (typeof isLegendOpen !== 'undefined' && isLegendOpen) window.toggleLegend();
    });

    // Custom Legend Control Button
    const LegendControl = L.Control.extend({
        options: { position: 'bottomleft' },
        onAdd: function() {
            let container = L.DomUtil.create('div', 'leaflet-bar leaflet-control');
            container.innerHTML = '<a href="#" title="Légende" onclick="toggleLegend(event); return false;" style="font-size:24px; width:44px; height:44px; display:flex; align-items:center; justify-content:center; background:#fff; text-decoration:none; color:#333;">📋</a>';
            return container;
        }
    });
    map.addControl(new LegendControl());

    // Scale control
    L.control.scale({ imperial: false }).addTo(map);

    // Add Center Marker
    L.marker([46.4528333, 1.8601111]).addTo(map)
        .bindPopup("Grange");

    // Zoom control top left
    L.control.zoom({ position: 'topleft' }).addTo(map);

    // Load GeoJSON
    fetch(window.BASE_PATH + '/assets/merged_crozon_aigurande_pdb.json') //Data downloaded and compiled from https://cadastre.data.gouv.fr/bundler/cadastre-etalab/communes/26249/geojson/parcelles
        .then(response => response.json())
        .then(data => {
            geojsonLayer = L.geoJSON(data, {
                style: function (feature) {
                    const isHighlighted = isHighlightedParcelId(feature?.id || feature?.properties?.id);
                    return {
                        color: isHighlighted ? '#a46cff' : '#3388ff',
                        weight: isHighlighted ? 2 : 1,
                        opacity: 1,
                        fillColor: isHighlighted ? '#dcc8ff' : '#3388ff',
                        fillOpacity: isHighlighted ? 0.2 : 0.1
                    };
                },
                onEachFeature: onEachFeature
            }).addTo(map);

            // Load saved lines
            loadSavedLines();
        })
        .catch(err => console.error("Error loading GeoJSON: ", err));

    // Map click for drawing
    map.on('click', onMapClick);
}

function onEachFeature(feature, layer) {
    layer.on('click', function(e) {
        if (isDrawMode || isLieuMode || (typeof isSurfaceMode !== 'undefined' && isSurfaceMode)) {
            if (typeof onMapClick === 'function') onMapClick({latlng: e.latlng});
            return;
        }

        // Highlight
        if (geojsonLayer) geojsonLayer.resetStyle();
        layer.setStyle({ weight: 3, color: '#ff0000', fillOpacity: 0.3 });

        // Open panel
        openPanel(feature);
    })
}

function openPanel(feature) {
    if (!token) { openLogin(); return; }
    currentParcelId = feature.id;
    const shortId = currentParcelId.replace(/^360(?:61|01)000/, '');
    document.getElementById('panel-title').innerText = `Parcelle ${shortId}`;

    // Display properties
    const createdRaw = feature.properties.created;
    const created = createdRaw ? formatCommentDate(createdRaw) : 'N/A';
    const updatedRaw = feature.properties.updated;
    const updated = updatedRaw ? formatCommentDate(updatedRaw) : 'N/A';
    const contenance = Number(feature.properties.contenance);
    const hasSurface = Number.isFinite(contenance);
    const surfaceM2 = hasSurface ? `${contenance.toLocaleString('fr-FR')} m²` : 'N/A';
    const surfaceHa = hasSurface ? `${(contenance / 10000).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ha` : 'N/A';

    feature.properties.id = currentParcelId;
    const extraPropsHTML = Object.keys(feature.properties)
        .filter(k => k !== 'created' && k !== 'updated' && k !== 'contenance')
        .map(key => `<li><strong>${key}:</strong> ${feature.properties[key]}</li>`)
        .join('');

    const otherPropsHTML = `
        <li><strong>Créé :</strong> ${created}</li>
        <li><strong>MàJ :</strong> ${updated}</li>
        ${extraPropsHTML}
    `;

    document.getElementById('parcel-data').innerHTML = `
        <div class="parcel-main-info" style="display:flex; justify-content:space-between; align-items:center;">
            <div>
                <span><strong>Surface :</strong> ${surfaceM2} (${surfaceHa})</span>
                <button class="btn btn-small" onclick="toggleMoreInfo()" id="toggle-info-btn">Voir plus ↓</button>
            </div>
            <button class="btn icon-btn" style="padding:0px; margin:0; width:30px; height:30px; display:flex; align-items:center; justify-content:center;" onclick="copyShareLink('parcel', '${currentParcelId}', this)" title="Copier le lien">🔗</button>
        </div>
        <ul id="parcel-more-info" style="display:none; margin-top:10px; padding-left: 20px; font-size:14px;">${otherPropsHTML}</ul>
        <div id="parcel-rating-container" style="display:flex; align-items:center; gap:5px;">
            <strong style="font-size:14px;">Évaluation Globale :</strong>
            <span id="parcel-stars"></span>
        </div>
    `;

    // Load notes
    loadNotes(currentParcelId);
    loadGlobalRating('parcel:' + currentParcelId, 'parcel-stars');

    document.getElementById('panel').classList.add('open');
    updateAuthUI();
}

function closePanel() {
    document.getElementById('panel').classList.remove('open');
    if (geojsonLayer) geojsonLayer.resetStyle();
    currentParcelId = null;
    clientLog('Panel closed');
}

// Geolocation & Recenter Map
let userPosition = null;
let userMarker;
let userCircle;
let isPositionHidden = false;
const userPositionIcon = L.divIcon({
    className: 'user-position-icon',
    html: "<div style='width:16px;height:16px;border-radius:50%;background:#0b5fff;border:2px solid #fff;box-shadow:0 0 0 2px rgba(11,95,255,0.35);'></div>",
    iconSize: [16, 16],
    iconAnchor: [8, 8],
    popupAnchor: [0, -10]
});

window.onLocationFound = function(e) {
    var radius = e.accuracy / 2;

    if (userMarker) {
        map.removeLayer(userMarker);
    }
    if (userCircle) {
        map.removeLayer(userCircle);
    }

    userMarker = L.marker(e.latlng, { icon: userPositionIcon }).bindPopup("Vous êtes à " + radius + " mètres de ce point");
    userCircle = L.circle(e.latlng, radius, {
        color: 'blue',
        opacity: 0.5,
        fillColor: '#514ee6',
        fillOpacity: 0.15
    });

    if (!isPositionHidden) {
        userMarker.addTo(map);
        userCircle.addTo(map);
    }
}

window.togglePosition = function(isVisible) {
    isPositionHidden = !isVisible;
    if (typeof updateVisibility === 'function') {
        updateVisibility();
    }
}

let offlineLinesQueue = JSON.parse(localStorage.getItem('offlineLines') || '[]');

window.customPrompt = function(message, defaultValue, callback) {
    document.getElementById('prompt-title').innerText = message;
    document.getElementById('prompt-input').value = defaultValue || '';
    document.getElementById('prompt-modal').style.display = 'block';

    // Cleanup previous listeners by replacing the element
    let oldBtn = document.getElementById('prompt-ok-btn');
    let newBtn = oldBtn.cloneNode(true);
    oldBtn.parentNode.replaceChild(newBtn, oldBtn);

    newBtn.onclick = function() {
        document.getElementById('prompt-modal').style.display = 'none';
        callback(document.getElementById('prompt-input').value);
    };
}

window.customDualPrompt = function(message, defaultVal1, defaultVal2, callback) {
    document.getElementById('dual-prompt-title').innerText = message;
    document.getElementById('dual-prompt-input1').value = defaultVal1 || '';
    document.getElementById('dual-prompt-input2').value = defaultVal2 || '';
    document.getElementById('dual-prompt-modal').style.display = 'block';

    let oldBtn = document.getElementById('dual-prompt-ok-btn');
    let newBtn = oldBtn.cloneNode(true);
    oldBtn.parentNode.replaceChild(newBtn, oldBtn);

    newBtn.onclick = function() {
        document.getElementById('dual-prompt-modal').style.display = 'none';
        callback(
            document.getElementById('dual-prompt-input1').value,
            document.getElementById('dual-prompt-input2').value
        );
    };
}

window.customLieuPrompt = function(message, defaultTitle, defaultIcon, defaultDesc, callback) {
    document.getElementById('lieu-prompt-title').innerText = message;
    document.getElementById('lieu-prompt-title-input').value = defaultTitle || '';
    
    const iconSelect = document.getElementById('lieu-prompt-icon-input');
    const customIcon = document.getElementById('lieu-prompt-custom-icon');
    
    // Check if defaultIcon is among standard options
    let found = false;
    for (let opt of iconSelect.options) {
        if (opt.value === defaultIcon) {
            found = true;
            break;
        }
    }
    
    if (found || !defaultIcon) {
        iconSelect.value = defaultIcon || '📌';
        customIcon.style.display = 'none';
        customIcon.value = '';
    } else {
        iconSelect.value = 'custom';
        customIcon.style.display = 'block';
        customIcon.value = defaultIcon;
    }
    
    document.getElementById('lieu-prompt-desc-input').value = defaultDesc || '';
    document.getElementById('lieu-prompt-error').style.display = 'none';
    document.getElementById('lieu-prompt-modal').style.display = 'block';

    let oldBtn = document.getElementById('lieu-prompt-ok-btn');
    let newBtn = oldBtn.cloneNode(true);
    oldBtn.parentNode.replaceChild(newBtn, oldBtn);

    newBtn.onclick = function() {
        const titleVal = document.getElementById('lieu-prompt-title-input').value.trim();
        let iconVal = document.getElementById('lieu-prompt-icon-input').value.trim();
        if (iconVal === 'custom') {
            iconVal = document.getElementById('lieu-prompt-custom-icon').value.trim();
        }
        
        const errEl = document.getElementById('lieu-prompt-error');
        
        if (!titleVal) {
            errEl.innerText = "Le titre est obligatoire.";
            errEl.style.display = 'block';
            return;
        }
        if (!iconVal) {
            errEl.innerText = "L'émoji n'est pas là.";
            errEl.style.display = 'block';
            return;
        }

        document.getElementById('lieu-prompt-modal').style.display = 'none';
        callback(
            titleVal,
            iconVal,
            document.getElementById('lieu-prompt-desc-input').value
        );
    };
}

window.customConfirm = function(message, callback) {
    document.getElementById('confirm-title').innerText = "Confirmation";
    document.getElementById('confirm-message').innerText = message;
    document.getElementById('confirm-modal').style.display = 'block';

    // Cleanup previous listeners by replacing the element
    let oldBtn = document.getElementById('confirm-ok-btn');
    let newBtn = oldBtn.cloneNode(true);
    oldBtn.parentNode.replaceChild(newBtn, oldBtn);

    newBtn.onclick = function() {
        document.getElementById('confirm-modal').style.display = 'none';
        callback();
    };
}

let currentCommentsEntityRef = null;

window.makeEntityRef = function(entityType, id) {
    const prefix = entityType === 'lieu' ? 'lieu' : 'line';
    return `${prefix}:${id}`;
}

window.openCommentsModal = function(entityType, id, label) {
    if (String(id).startsWith('offline_')) {
        customConfirm('Les commentaires ne sont pas disponibles hors ligne.', () => {});
        return;
    }

    currentCommentsEntityRef = window.makeEntityRef(entityType, id);
    document.getElementById('comments-title').innerText = `Commentaires - ${label || currentCommentsEntityRef}`;
    document.getElementById('comments-input').value = '';
    document.getElementById('comments-modal').style.display = 'block';

    let oldBtn = document.getElementById('comments-send-btn');
    let newBtn = oldBtn.cloneNode(true);
    oldBtn.parentNode.replaceChild(newBtn, oldBtn);

    newBtn.onclick = function() {
        const content = document.getElementById('comments-input').value.trim();
        if (!content) return;
        if (!token) {
            customConfirm('Connectez-vous pour commenter.', () => {});
            return;
        }

        apiFetch(`/api/comments/${encodeURIComponent(currentCommentsEntityRef)}`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + token
            },
            body: JSON.stringify({ content })
        })
        .then(res => {
            if (!res.ok) throw new Error('Comment save failed');
            return res.json();
        })
        .then(() => {
            document.getElementById('comments-input').value = '';
            loadComments(currentCommentsEntityRef);
        })
        .catch(() => {
            customConfirm('Impossible d\'ajouter le commentaire.', () => {});
        });
    };

    loadComments(currentCommentsEntityRef);
}

window.closeCommentsModal = function() {
    document.getElementById('comments-modal').style.display = 'none';
    currentCommentsEntityRef = null;
}

window.deleteComment = function(commentId) {
    if (!token) return;
    apiFetch(`/api/comments/${commentId}`, {
        method: 'DELETE',
        headers: { 'Authorization': 'Bearer ' + token }
    })
    .then(res => {
        if (res.ok && currentCommentsEntityRef) {
            loadComments(currentCommentsEntityRef);
        }
    });
}

window.editComment = function(commentId, currentContent) {
    if (!token) return;
    customPrompt('Modifier le commentaire', currentContent || '', (newContent) => {
        const content = String(newContent || '').trim();
        if (!content) return;

        apiFetch(`/api/comments/${commentId}`, {
            method: 'PUT',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + token
            },
            body: JSON.stringify({ content })
        })
        .then(res => {
            if (res.ok && currentCommentsEntityRef) {
                loadComments(currentCommentsEntityRef);
            }
        });
    });
}

function loadComments(entityRef) {
    apiFetch(`/api/comments/${encodeURIComponent(entityRef)}`)
        .then(res => {
            if (!res.ok) throw new Error('Comment load failed');
            return res.json();
        })
        .then(comments => {
            const list = document.getElementById('comments-list');
            const escapeHtml = (value) => String(value || '')
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
                .replace(/'/g, '&#39;');

            if (!comments || comments.length === 0) {
                list.innerHTML = '<p style="margin:0; color:#666; font-size:13px;">Aucun commentaire.</p>';
                return;
            }

            let html = '';
            comments.forEach(item => {
                const renderedContent = escapeHtml(item.content).replace(/\r?\n/g, '<br>');
                html += `<div style="background:#fff; border:1px solid #eee; border-radius:6px; padding:8px; margin-bottom:6px;">`;
                html += `<div style="font-size:13px; margin-bottom:4px;">${renderedContent}</div>`;
                html += `<div style="display:flex; justify-content:space-between; align-items:center; font-size:11px; color:#666;">`;
                html += `<span>${item.username || 'Inconnu'} - ${formatCommentDate(item.created_at)}</span>`;
                if (token && (currentUser === 'admin' || currentUser === item.username)) {
                    const safeContent = String(item.content || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n');
                    html += `<div style="display:flex; gap:4px;">`;
                    html += `<button class="btn btn-small" onclick="editComment('${item.id}','${safeContent}')">✏️</button>`;
                    html += `<button class="btn btn-small" style="color:#b40000;" onclick="deleteComment('${item.id}')">🗑️</button>`;
                    html += `</div>`;
                }
                html += `</div></div>`;
            });
            list.innerHTML = html;
        })
        .catch(() => {
            document.getElementById('comments-list').innerHTML = '<p style="margin:0; color:#b40000; font-size:13px;">Erreur de chargement des commentaires.</p>';
        });
}

// Panel Resize via Handle
let isResizing = false;
let startY = 0;
let startTime = 0;
const panelElement = document.getElementById('panel');
const handleElement = document.getElementById('panel-handle');

function startResize(e) {
    isResizing = true;
    startY = e.touches ? e.touches[0].clientY : e.clientY;
    startTime = Date.now();
    document.body.classList.add('no-select'); // Empêche la sélection de texte
    clientLog('Started resizing panel');
}
function stopResize() {
    isResizing = false;
    document.body.classList.remove('no-select'); // Restaure la sélection de texte
}

function resizePanel(clientY) {
    if (!isResizing) return;
    const newHeight = window.innerHeight - clientY;

    // Pour fermer, il faut vraiment descendre le panneau très bas (moins de 30% de l'écran)
    if (newHeight < window.innerHeight * 0.3) {
        isResizing = false;
        closePanel();
        return;
    }

    const maxHeight = window.innerHeight - 50;
    panelElement.style.height = `${Math.min(maxHeight, newHeight)}px`;
}

handleElement.addEventListener('mousedown', startResize);
window.addEventListener('mouseup', stopResize);
window.addEventListener('mousemove', (e) => resizePanel(e.clientY));

handleElement.addEventListener('touchstart', startResize);
window.addEventListener('touchend', stopResize);
window.addEventListener('touchmove', (e) => resizePanel(e.touches[0].clientY));

// Map events
window.onload = () => {
    initMap();
    updateAuthUI();
    if (token) checkSession(); else openLogin();
    syncOfflineNotes(); // Force synchronisation au chargement de la page

    map.on('locationfound', onLocationFound);
    map.on('locationerror', (e) => {
        console.warn("Géolocalisation refusée ou impossible: " + e.message);
    });

    // Démarre le suivi GPS en temps réel
    map.locate({watch: true, enableHighAccuracy: true});

    // Gérer les liens de partage
    handleShareLink();
};

window.copyShareLink = function(type, id, btnElement) {
    const url = new URL(window.location.href);
    url.searchParams.set('shareType', type);
    url.searchParams.set('shareId', id);
    navigator.clipboard.writeText(url.toString()).then(() => {
        if (btnElement) {
            const originalHTML = btnElement.innerHTML;
            btnElement.innerHTML = '✅';
            setTimeout(() => {
                if (btnElement) btnElement.innerHTML = originalHTML;
            }, 2000);
        } else {
            customConfirm("Lien copié dans le presse-papiers !", () => {});
        }
    }).catch(err => {
        console.error('Erreur:', err);
        customPrompt("Copiez ce lien :", url.toString(), () => {});
    });
};

window.handleShareLink = function() {
    const urlParams = new URLSearchParams(window.location.search);
    const type = urlParams.get('shareType');
    const id = urlParams.get('shareId');

    if (!type || !id) return;

    let attempts = 0;
    const interval = setInterval(() => {
        attempts++;
        let found = false;

        if (type === 'parcel' && typeof geojsonLayer !== 'undefined' && geojsonLayer) {
            geojsonLayer.eachLayer(layer => {
                // Certaines GeoJSON utilisent feature.id alors que d'autres ont l'ID dans feature.properties.id
                const feat = layer.feature;
                const featId = feat && (feat.id || (feat.properties && feat.properties.id));
                if (featId === id) {
                    found = true;
                    if (layer.getBounds) {
                        map.fitBounds(layer.getBounds(), { maxZoom: 18 });
                        setTimeout(() => layer.fire('click', { latlng: layer.getBounds().getCenter() }), 500);
                    }
                }
            });
        } else if (type === 'line' && typeof drawnLayers !== 'undefined' && drawnLayers[id]) {
            found = true;
            const layer = drawnLayers[id];
            if (layer.getBounds) {
                map.fitBounds(layer.getBounds(), { maxZoom: 18 });
                setTimeout(() => layer.fire('click', { latlng: layer.getBounds().getCenter() }), 500);
            }
        } else if (type === 'lieu' && typeof lieuxDitsLayers !== 'undefined' && lieuxDitsLayers[id]) {
            found = true;
            const marker = lieuxDitsLayers[id];
            if (marker.getLatLng) {
                map.flyTo(marker.getLatLng(), 18, { duration: 0.5 });
                setTimeout(() => marker.fire('click', { latlng: marker.getLatLng() }), 500);
            }
        } else if (type === 'zone' && typeof drawnSurfaces !== 'undefined' && drawnSurfaces[id]) {
            found = true;
            const group = drawnSurfaces[id];
            if (group.getBounds) {
                map.fitBounds(group.getBounds(), { maxZoom: 18 });
                setTimeout(() => {
                    const layers = group.getLayers();
                    if (layers.length > 0) layers[0].fire('click', { latlng: group.getBounds().getCenter() });
                }, 500);
            }
        }

        if (found || attempts > 40) { // Max 20 seconds
            clearInterval(interval);
        }
    }, 500);
};

window.addEventListener('online', () => {
    syncOfflineNotes();
    syncOfflineRatings();
    if (typeof syncOfflineLines === 'function') syncOfflineLines();
    if (typeof syncOfflineSurfaces === 'function') syncOfflineSurfaces();
    clientLog("System is online. Syncing offline data...");
});

window.locateUser = function(e) {
    if (e) e.preventDefault();
    if (userMarker) {
        // Si on a déjà la position, on se centre dessus en douceur
        map.flyTo(userMarker.getLatLng(), 18, {duration: 0.5});
    } else {
        // Sinon on force la localisation
        map.locate({setView: true, maxZoom: 18});
    }
}

window.recenterMap = function(e) {
    if (e) e.preventDefault();
    map.setView([46.4528333, 1.8601111], 15);
}

// Ratings logic
window.loadGlobalRating = function(entityRef, containerId) {
    const container = document.getElementById(containerId);
    if (!container) return;
    
    // Check locally first
    const offlineRating = offlineRatingsQueue.find(r => r.entityRef === entityRef);
    if (offlineRating) {
        container.innerHTML = generateStarsHTML(offlineRating.rating, entityRef);
        return;
    }
    
    container.innerHTML = generateStarsHTML(0, entityRef);
    
    apiFetch(`/api/ratings/${encodeURIComponent(entityRef)}`)
        .then(res => res.json())
        .then(data => {
            const rating = data.rating || 0;
            container.innerHTML = generateStarsHTML(rating, entityRef);
        })
        .catch(() => {
            // failed, leave default 0 text
        });
}

window.generateStarsHTML = function(rating, entityRef) {
    let html = '';
    for (let i = 1; i <= 5; i++) {
        const starChar = i <= rating ? '★' : '☆';
        const color = i <= rating ? '#ffca28' : '#ccc';
        html += `<span style="cursor:pointer; font-size:20px; color:${color}; transition:0.2s;" 
                    onclick="event.stopPropagation(); submitGlobalRating('${entityRef}', ${i})"
                    onmouseover="this.style.transform='scale(1.2)'"
                    onmouseout="this.style.transform='scale(1)'">${starChar}</span>`;
    }
    return html;
}

window.submitGlobalRating = function(entityRef, rating) {
    if (!token) {
        customConfirm("Vous devez être connecté pour évaluer.", () => {});
        return;
    }
    
    // Optimistic UI Update
    const refreshUI = () => {
        const parcelContainer = document.getElementById('parcel-stars');
        if (parcelContainer && currentParcelId && entityRef === 'parcel:' + currentParcelId) {
            parcelContainer.innerHTML = generateStarsHTML(rating, entityRef);
        }
        const popupWrapper = document.getElementById(`rating-container-${entityRef.replace(':','-')}`);
        if (popupWrapper) {
            popupWrapper.innerHTML = generateStarsHTML(rating, entityRef);
        }
    };
    refreshUI();

    if (!navigator.onLine) {
        offlineRatingsQueue = offlineRatingsQueue.filter(r => r.entityRef !== entityRef);
        offlineRatingsQueue.push({ entityRef, rating });
        localStorage.setItem('offlineRatings', JSON.stringify(offlineRatingsQueue));
        return;
    }

    apiFetch(`/api/ratings/${encodeURIComponent(entityRef)}`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + token
        },
        body: JSON.stringify({ rating })
    })
    .then(res => res.json())
    .then(data => {
        if (!data.success) {
            customConfirm("Erreur lors de l'évaluation: " + (data.error || 'inconnue'), () => {});
        }
    })
    .catch(() => {
        offlineRatingsQueue = offlineRatingsQueue.filter(r => r.entityRef !== entityRef);
        offlineRatingsQueue.push({ entityRef, rating });
        localStorage.setItem('offlineRatings', JSON.stringify(offlineRatingsQueue));
    });
}

window.syncOfflineRatings = async function() {
    if(offlineRatingsQueue.length === 0 || !token) return;
    const queue = [...offlineRatingsQueue];
    offlineRatingsQueue = [];
    localStorage.removeItem('offlineRatings');

    for (let item of queue) {
        try {
            let res = await apiFetch(`/api/ratings/${encodeURIComponent(item.entityRef)}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
                body: JSON.stringify({ rating: item.rating })
            });
            if (!res.ok) {
                offlineRatingsQueue.push(item);
            }
        } catch(e) {
            offlineRatingsQueue.push(item);
        }
    }
    if (offlineRatingsQueue.length > 0) {
        localStorage.setItem('offlineRatings', JSON.stringify(offlineRatingsQueue));
    }
}
