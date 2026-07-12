// ============================================================
// cassa_comanda.js — VERSIONE PULITA (NO Bootstrap classes)
// ============================================================

window.getStradaMin = window.getStradaMin || function(resp){
  try {
    var strada = 0;
    if (resp && resp.strada_min != null) { var v = Number(resp.strada_min); if (!isNaN(v)) strada = v; }
    if ((!strada) && window.comandaCliente && window.comandaCliente.tempo_percorrenza != null) {
      var cv = Number(window.comandaCliente.tempo_percorrenza); if (!isNaN(cv)) strada = cv;
    }
    var buf = 0;
    if (resp && resp.buffer_logistico != null) buf = Number(resp.buffer_logistico);
    else if (window.prodConfig && window.prodConfig.buffer_logistico != null) buf = Number(window.prodConfig.buffer_logistico);
    if (buf > 0) strada = Math.max(0, strada + Math.ceil(buf));
    return strada;
  } catch(e){ return 0; }
};

window.prodottiSelezionati = window.prodottiSelezionati || [];
var prodottiSelezionati = window.prodottiSelezionati;

if (typeof window.cassaPreviewEnabled === 'undefined') window.cassaPreviewEnabled = true;
window._lastProdChangeMs = null;

// Preview reason modal
$(function(){
  if (!$('#cassa-preview-reason-modal').length) {
    var $el = $('<div id="cassa-preview-reason-modal" style="display:none;color:#c68a00;font-size:0.85rem;margin-top:6px;"></div>');
    var container = $('#sezione-nuova-comanda');
    if (container && container.length) container.append($el);
    else $('body').append($el);
  }
  setInterval(function(){
    try {
      var txt = $('#cassa-preview-reason').length ? $('#cassa-preview-reason').text() : '';
      if (txt) { $('#cassa-preview-reason-modal').text(txt).show(); }
      else { $('#cassa-preview-reason-modal').hide().text(''); }
    } catch(e){}
  }, 500);
});

// CATEGORIE UDM
var categorieUdmMap = {};

function ensureCategorieUdmMap() {
  if (Object.keys(categorieUdmMap).length > 0) return;
  try {
    if (window.categorieProdotto && Array.isArray(window.categorieProdotto)) {
      window.categorieProdotto.forEach(function(c) {
        if (c && c.id != null) {
          categorieUdmMap[String(c.id)] = {
            id: c.id,
            cat_udm: c.cat_udm || c.udm || '',
            step_cat: c.step_cat || c.step || 1,
            mis_cat: c.mis_cat || c.mis || 1,
            categoria: c.categoria || c.nome || ''
          };
        }
      });
    }
  } catch(e) {}
}

$.get('/pages/categorie_api.php?action=list_udm', function(data) {
  if (Array.isArray(data)) {
    data.forEach(function(cat) {
      if (cat && cat.id != null) categorieUdmMap[String(cat.id)] = cat;
    });
  } else if (typeof data === 'string') {
    try {
      var arr = JSON.parse(data);
      arr.forEach(function(cat) {
        if (cat && cat.id != null) categorieUdmMap[String(cat.id)] = cat;
      });
    } catch(e) {}
  }
});

// INGREDIENTI PRELOAD
window.ingredientiCategoriaPrezziMap = window.ingredientiCategoriaPrezziMap || {};
window.ingredientiByName = window.ingredientiByName || {};
window._ingredientiCache = window._ingredientiCache || null;

fetch('/pages/ingredienti_api.php?action=list')
  .then(r => r.json())
  .then(list => {
    if (!Array.isArray(list)) return;
    window._ingredientiCache = list;
    list.forEach(function(ing){
      var id = ing.id_i || ing.id || '';
      var name = String(ing.ingrediente || ing.nome || '').toLowerCase().trim();
      if (name) window.ingredientiByName[name] = ing;
      if (id && ing.categoria_prezzi) {
        try {
          var decoded = (typeof ing.categoria_prezzi === 'string') ? JSON.parse(ing.categoria_prezzi) : ing.categoria_prezzi;
          var map = {};
          if (Array.isArray(decoded)) {
            decoded.forEach(function(r){ if (r && r.id_categoria) map[parseInt(r.id_categoria)] = parseFloat(r.prezzo) || 0; });
          }
          window.ingredientiCategoriaPrezziMap[id] = map;
        } catch(e) {}
      }
    });
  }).catch(function(){});

function resolveCategoriaId(prod) {
  var cid = prod && prod.categoria !== undefined ? prod.categoria : null;
  if (cid === null || cid === undefined || cid === '' || isNaN(cid)) {
    if (window.categorieProdotto && Array.isArray(window.categorieProdotto)) {
      var found = window.categorieProdotto.find(function(c){
        return String(c.id) === String(prod.categoria) || String(c.categoria) === String(prod.categoria) || String(c.categoria) === String(prod.categoria_nome);
      });
      if (found) cid = found.id;
    }
  }
  return cid;
}

// CHIAVE PRODOTTO
function normalizeArray(arr){
  return Array.isArray(arr) ? arr.slice().map(String).map(function(s){return s.trim();}).filter(Boolean).sort() : [];
}

function productKey(p){
  var id = p.id || '';
  var imp = (p.impasto || 'normale');
  try {
    var impStr = String(imp);
    if (impStr.toLowerCase() === 'normale') imp = 'normale';
    else if (window.impastiPerCategoria && window.impastiPerCategoria[p.categoria]) {
      var impArr = window.impastiPerCategoria[p.categoria];
      var foundImp = impArr.find(function(i){ return String(i.id) === impStr; });
      if (foundImp) {
        if (String(foundImp.nome).toLowerCase() === 'normale') imp = 'normale';
        else imp = impStr;
      }
    }
  } catch(e){}
  var note = (p.note || '').trim();
  var ingr = p.modificato ? normalizeArray(p.ingredienti_nomi).join('|') : '';
  var ingrCr = p.modificato ? normalizeArray(p.ing_acrudo_nomi).join('|') : '';
  var mod = p.modificato ? '1' : '0';
  return [id, imp, note, ingr, ingrCr, mod].join('||');
}

// ============================================================
// AGGIUNGI PRODOTTO A COMANDA
// ============================================================
function aggiungiProdottoAComanda(prod) {
  var resolvedCatId = resolveCategoriaId(prod) || prod.categoria;
  prod.categoria = resolvedCatId;

  ensureCategorieUdmMap();
  var catInfo = categorieUdmMap[String(resolvedCatId)];
  if (!catInfo) {
    catInfo = { step_cat: 1, mis_cat: 1, cat_udm: '' };
  }

  prod.step_cat = parseFloat(catInfo.step_cat) || 1;
  if (!isFinite(prod.step_cat) || prod.step_cat <= 0) prod.step_cat = 1;
  prod.mis_cat = parseFloat(catInfo.mis_cat) || 1;
  if (!isFinite(prod.mis_cat) || prod.mis_cat <= 0) prod.mis_cat = 1;
  prod.cat_udm = catInfo.cat_udm || '';

  prod.note = prod.note || '';
  prod.impasto = prod.impasto || 'normale';
  prod.modificato = !!prod.modificato;
  prod.ingredienti_nomi = Array.isArray(prod.ingredienti_nomi) ? prod.ingredienti_nomi : (prod.ingredienti_nomi ? String(prod.ingredienti_nomi).split(',').map(function(s){return s.trim();}).filter(Boolean) : []);
  prod.ing_acrudo_nomi = Array.isArray(prod.ing_acrudo_nomi) ? prod.ing_acrudo_nomi : (prod.ing_acrudo_nomi ? String(prod.ing_acrudo_nomi).split(',').map(function(s){return s.trim();}).filter(Boolean) : []);
  prod.ingredienti_base = Array.isArray(prod.ingredienti_base) ? prod.ingredienti_base : [];
  prod.ingredienti_crudo_base = Array.isArray(prod.ingredienti_crudo_base) ? prod.ingredienti_crudo_base : [];

  if (!prod.id_rif) {
    try {
      var catId = resolveCategoriaId(prod) || prod.categoria;
      prod.categoria = catId;
      var impastiList = [];
      try { if (window.impastiPerCategoria) { if (window.impastiPerCategoria[catId]) impastiList = window.impastiPerCategoria[catId]; } } catch(e){ impastiList = []; }
      var prodottoImpasto = prod.impasto || null;
      var impastoIdToUse = null;
      if (prodottoImpasto && String(prodottoImpasto).match(/^\d+$/)) impastoIdToUse = prodottoImpasto;
      else if (prodottoImpasto && String(prodottoImpasto).toLowerCase() !== 'normale') {
        try { var byName = impastiList.find(function(i){ return i && i.nome && String(i.nome).toLowerCase() === String(prodottoImpasto).toLowerCase(); }); if (byName && (byName.id !== undefined && byName.id !== null)) impastoIdToUse = byName.id; } catch(e){}
      }
      if (!impastoIdToUse) {
        try { var normaleObj = impastiList.find(function(i){ return i && i.nome && String(i.nome).toLowerCase() === 'normale'; }); if (normaleObj && (normaleObj.id !== undefined && normaleObj.id !== null)) impastoIdToUse = normaleObj.id; } catch(e){}
      }
      if (impastoIdToUse) prod.id_rif = 'cat_' + catId + '_impasto_' + impastoIdToUse;
      else if (prod.sottocategoria) prod.id_rif = 'cat_' + catId + '_sottocat_' + prod.sottocategoria;
      else if (window.disponibilitaCassaMap) {
        var pref = 'cat_' + catId + '_sottocat_';
        for (var k in window.disponibilitaCassaMap) { if (!window.disponibilitaCassaMap.hasOwnProperty(k)) continue; if (k.indexOf(pref) === 0) { prod.id_rif = k; break; } }
        if (!prod.id_rif) { pref = 'cat_' + catId + '_impasto_'; for (var k2 in window.disponibilitaCassaMap) { if (!window.disponibilitaCassaMap.hasOwnProperty(k2)) continue; if (k2.indexOf(pref) === 0) { prod.id_rif = k2; break; } } }
      }
    } catch(e){}
  }

  if (!Array.isArray(prodottiSelezionati)) {
    prodottiSelezionati = [];
    window.prodottiSelezionati = prodottiSelezionati;
  }

  var key = productKey(prod);
  var idx = prodottiSelezionati.findIndex(function(p){ return productKey(p) === key; });
  var wasEmpty = prodottiSelezionati.length === 0;

  if (idx >= 0) {
    var existing = prodottiSelezionati[idx];
    var useMisCat = !!(prod.add_from_card || existing.add_from_card);
    var step = useMisCat ? (parseFloat(prod.mis_cat || existing.mis_cat) || 1) : (parseFloat(prod.step_cat) || 1);
    if (!isFinite(step) || step <= 0) step = 1;
    var cur = parseFloat(existing.count);
    if (!isFinite(cur) || cur <= 0) cur = parseFloat(existing.mis_cat) || 1;
    existing.count = cur + step;
    existing.add_from_card = !!(existing.add_from_card || prod.add_from_card);
    try { if (window.aggiornaDisponibilitaCassa) window.aggiornaDisponibilitaCassa(existing, step, 'aggiungi-merge'); } catch(e){}
  } else {
    prod.count = parseFloat(prod.mis_cat) || 1;

    if (prod.modificato) {
      prod.ingredienti_base = Array.isArray(prod.ingredienti_base) ? prod.ingredienti_base : [];
      prod.ingredienti_crudo_base = Array.isArray(prod.ingredienti_crudo_base) ? prod.ingredienti_crudo_base : [];
      prod.ingredienti_rimossi = prod.ingredienti_base.filter(function(i){ return prod.ingredienti_nomi.indexOf(i) === -1; });
      prod.ingredienti_aggiunti = prod.ingredienti_nomi.filter(function(i){ return prod.ingredienti_base.indexOf(i) === -1; });
      prod.ingredienti_crudo_rimossi = prod.ingredienti_crudo_base.filter(function(i){ return prod.ing_acrudo_nomi.indexOf(i) === -1; });
      prod.ingredienti_crudo_aggiunti = prod.ing_acrudo_nomi.filter(function(i){ return prod.ingredienti_crudo_base.indexOf(i) === -1; });

      try {
        var extraSum = 0;
        var catIdForPrice = resolveCategoriaId(prod) || prod.categoria;
        (prod.ingredienti_aggiunti || []).forEach(function(ingName){
          var found = null;
          if (window._ingredientiCache && Array.isArray(window._ingredientiCache)) {
            found = window._ingredientiCache.find(function(x){ var n = String(x.ingrediente || x.nome || '').toLowerCase(); return n === String(ingName).toLowerCase(); });
          }
          if (!found && window.ingredientiByName) found = window.ingredientiByName[String(ingName).toLowerCase()];
          if (!found) return;
          var fid = found.id_i || found.id || '';
          var priceForCat = 0;
          if (fid && window.ingredientiCategoriaPrezziMap && window.ingredientiCategoriaPrezziMap[fid]) {
            var map = window.ingredientiCategoriaPrezziMap[fid];
            if (map && typeof map === 'object' && map[catIdForPrice] !== undefined) priceForCat = parseFloat(map[catIdForPrice]) || 0;
          }
          extraSum += priceForCat;
        });
        prod.prezzo_extra = extraSum;
      } catch(e){ prod.prezzo_extra = prod.prezzo_extra || 0; }
    }

    prodottiSelezionati.push(prod);
    try { if (window.aggiornaDisponibilitaCassa) window.aggiornaDisponibilitaCassa(prod, (parseFloat(prod.count)||1), 'aggiungi-nuovo'); } catch(e){}
    if (wasEmpty && typeof window.updateDraftNow === 'function') {
      try {
        window.updateDraftNow({ prodotti: window.prodottiSelezionati || [] });
      } catch(err) {
        console.error('[updateDraftNow] error:', err);
      }
    }
  }

  renderProdottiSelezionati();

  try {
    window._lastProdChangeMs = Date.now();
  } catch(e){}
}

// ============================================================
// RENDER PRODOTTI SELEZIONATI — NO Bootstrap classes
// ============================================================
function renderProdottiSelezionati() {
  try { window.prodottiSelezionati = prodottiSelezionati; } catch(e){}
  var html = '';
  var prezzoTotale = 0;
  var groups = {};
  (prodottiSelezionati || []).forEach(function(p){
    var catId = resolveCategoriaId(p) || p.categoria;
    var impName = '';
    try {
      var catStr = String(catId);
      var impasti = (window.impastiPerCategoria && window.impastiPerCategoria[catStr]) ? window.impastiPerCategoria[catStr] : [];
      var udmType = (categorieUdmMap[catStr] && categorieUdmMap[catStr].cat_udm) ? String(categorieUdmMap[catStr].cat_udm).toLowerCase() : '';
      if (udmType.indexOf('kg') < 0 && Array.isArray(impasti) && impasti.length > 0) {
        var impVal = (p.impasto != null ? String(p.impasto) : 'normale');
        var resolved = null;
        if (/^\d+$/.test(impVal)) {
          var found = impasti.find(function(i){ return String(i.id) === impVal; });
          if (found && found.nome) resolved = found.nome;
        } else {
          resolved = impVal;
        }
        if (resolved && resolved.toLowerCase() !== 'normale') impName = resolved;
      }
    } catch(e){}
    var key = String(catId) + '||' + String(impName||'');
    if (!groups[key]) groups[key] = { catId: String(catId), impastoName: impName, items: [] };
    groups[key].items.push(p);
  });

  function getCategoryUdm(catId){
    var info = categorieUdmMap[catId];
    return info && info.cat_udm ? String(info.cat_udm).toLowerCase() : '';
  }
  function formatNumberWithComma(n, decimals){
    var d = isFinite(decimals) ? decimals : 2;
    var str = (Number(n)||0).toFixed(d);
    return str.replace('.', ',');
  }
  function formatQtaForCat(catId, value){
    var udm = getCategoryUdm(catId);
    var v = Number(value)||0;
    if (udm.indexOf('kg')>=0) {
      return formatNumberWithComma(v, 2);
    }
    return (Math.floor(v)===v) ? String(Math.floor(v)) : formatNumberWithComma(v, 2);
  }
  function categoriaLabel(catId, group) {
    var name = '';
    try {
      if (Array.isArray(window.categorieProdotto)) {
        var f = window.categorieProdotto.find(function(c){
          return String(c.id) === String(catId) || String(c.categoria) === String(catId) || String(c.categoria_nome) === String(catId) || String(c.nome) === String(catId);
        });
        if (f) name = f.categoria || f.nome || f.categoria_nome || f.label || '';
      }
      if (!name && window.categorieMap && window.categorieMap[catId]) {
        name = window.categorieMap[catId];
      }
      if (!name && categorieUdmMap && categorieUdmMap[catId]) {
        var ci = categorieUdmMap[catId];
        name = ci.categoria || ci.categoria_nome || ci.nome || '';
      }
      if (!name) name = 'Categoria';
    } catch(e){}

    var catInfo = categorieUdmMap[catId];
    var udmType = (catInfo && catInfo.cat_udm) ? String(catInfo.cat_udm).toLowerCase() : '';
    if (udmType.indexOf('kg')>=0) {
      var totKg = 0;
      try { (group && group.items || []).forEach(function(p){ var v = parseFloat(p.count)||0; if (isFinite(v)) totKg += v; }); } catch(e){}
      var kgStr = formatQtaForCat(catId, totKg);
      return (name ? name : 'Categoria') + ' ' + kgStr;
    }
    var totPezzi = 0;
    try { (group && group.items || []).forEach(function(p){ var v = parseFloat(p.count)||0; if (isFinite(v)) totPezzi += v; }); } catch(e){}
    var pezziStr = String(Math.round(totPezzi));
    var impPiece = (group && group.impastoName) ? (' ' + group.impastoName) : '';
    var displayName = name || ('Categoria ' + String(catId));
    return displayName + impPiece + ' ' + pezziStr;
  }

  Object.keys(groups).forEach(function(k){
    var g = groups[k];
    // Badge categoria con stile custom (NO Bootstrap)
    html += '<div style="margin-bottom:8px;"><span style="display:inline-block;background:#ff9800;color:#fff;font-size:0.78rem;padding:3px 10px;border-radius:8px;font-weight:600;">'+categoriaLabel(g.catId, g)+'</span>';
    g.items.forEach(function(p, idxInGroup){
      var idx = prodottiSelezionati.indexOf(p);
      var qta = parseFloat(p.count) || 1;
      var base = parseFloat(p.prezzo) || 0;
      var extra = parseFloat(p.prezzo_extra) || 0;
      var unit = base + extra;
      var tot = unit * qta;
      prezzoTotale += tot;
      var nome = (p.nome || 'Prodotto');
      var qtaStr = formatQtaForCat(g.catId, qta);
      function _esc(s){ try { return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); } catch(e){ return String(s); } }
      var modiHtml = '';
      try {
        if (p.modificato) {
          var add = Array.isArray(p.ingredienti_aggiunti) ? p.ingredienti_aggiunti : [];
          var rim = Array.isArray(p.ingredienti_rimossi) ? p.ingredienti_rimossi : [];
          var addCr = Array.isArray(p.ingredienti_crudo_aggiunti) ? p.ingredienti_crudo_aggiunti : [];
          var rimCr = Array.isArray(p.ingredienti_crudo_rimossi) ? p.ingredienti_crudo_rimossi : [];
          if (add.length) modiHtml += '<div style="font-size:0.78rem;color:#1976d2;margin-top:2px;">+ Aggiunte: ' + add.map(_esc).join(', ') + '</div>';
          if (addCr.length) modiHtml += '<div style="font-size:0.78rem;color:#1976d2;">+ A crudo: ' + addCr.map(_esc).join(', ') + '</div>';
          if (rim.length) modiHtml += '<div style="font-size:0.78rem;color:#e74c3c;">- Rimosse: ' + rim.map(_esc).join(', ') + '</div>';
          if (rimCr.length) modiHtml += '<div style="font-size:0.78rem;color:#e74c3c;">- A crudo: ' + rimCr.map(_esc).join(', ') + '</div>';
        }
      } catch(e){}

      // Riga prodotto con stile custom inline (NO Bootstrap)
      html += '<div style="display:flex;align-items:center;justify-content:space-between;padding:8px 0;border-bottom:1px solid #eee;">'
        + '<div style="flex:1;min-width:0;">'
        + (function(){
          var displayNome = nome;
          var modParts = [];
          try {
            if (p.modificato) {
              var rim = Array.isArray(p.ingredienti_rimossi) ? p.ingredienti_rimossi : [];
              var rimCr = Array.isArray(p.ingredienti_crudo_rimossi) ? p.ingredienti_crudo_rimossi : [];
              var add = Array.isArray(p.ingredienti_aggiunti) ? p.ingredienti_aggiunti : [];
              var addCr = Array.isArray(p.ingredienti_crudo_aggiunti) ? p.ingredienti_crudo_aggiunti : [];
              if (rim.length) modParts.push('-' + rim.map(_esc).join(', '));
              if (rimCr.length) modParts.push('-' + rimCr.map(_esc).join(', '));
              if (add.length) modParts.push('+' + add.map(_esc).join(', '));
              if (addCr.length) modParts.push('+' + addCr.map(_esc).join(', '));
            }
          } catch(e){}
          if (modParts.length) displayNome += ' [' + modParts.join(', ') + ']';
          return '<div style="font-weight:600;font-size:0.88rem;"><span style="color:#888;">' + qtaStr + 'x</span> ' + _esc(displayNome) + '</div>';
        })()
        + '<input type="text" style="width:100%;border:none;border-bottom:1px solid #ddd;padding:4px 0;font-size:0.85rem;background:transparent;margin-top:4px;" placeholder="Note" data-idx="'+idx+'" class="prod-note-input" value="'+(p.note||'')+'">'
        
        + '</div>'
        + '<div style="display:flex;align-items:center;gap:6px;flex-shrink:0;margin-left:10px;">'
          + '<div style="display:flex;gap:2px;">'
            + '<button type="button" style="width:26px;height:26px;border-radius:50%;border:1px solid #ddd;background:#fff;cursor:pointer;font-size:0.8rem;font-weight:700;" class="btn-qty-minus" data-idx="'+idx+'" title="Meno">−</button>'
            + '<button type="button" style="width:26px;height:26px;border-radius:50%;border:1px solid #ddd;background:#fff;cursor:pointer;font-size:0.8rem;font-weight:700;" class="btn-qty-plus" data-idx="'+idx+'" title="Più">+</button>'
          + '</div>'
          + '<span style="display:inline-block;background:#f5f5f5;color:#333;padding:3px 8px;border-radius:6px;font-size:0.8rem;font-weight:600;">€ '+formatNumberWithComma(tot, 2)+'</span>'
          + '<button type="button" style="padding:4px 8px;border-radius:6px;border:1px solid #ffcdd2;background:#ffebee;color:#e74c3c;cursor:pointer;font-size:0.75rem;" class="btn-rimuovi-prodotto" data-idx="'+idx+'" title="Rimuovi">🗑</button>'
        + '</div>'
      + '</div>';
    });
    html += '</div>';
  });

  $('#comanda-prezzo-totale').val('€' + formatNumberWithComma(prezzoTotale, 2));
  $('#comanda-prodotti-selezionati').html(html || '<p style="color:#888;text-align:center;padding:20px;">Clicca un prodotto dalla sidebar per aggiungerlo</p>');
  try { $(document).trigger('comanda:changed'); } catch(e){}
}

// ============================================================
// LISTENER comanda:edit — POPOLA PRODOTTI IN MODIFICA
// ============================================================
$(document).off('comanda:edit').on('comanda:edit', function(e, id, prodotti, comanda){
  console.log('[cassa_comanda] comanda:edit ricevuto', {id: id, prodottiCount: prodotti ? prodotti.length : 0});

  // Abilita draft mode SOLO in modifica comanda esistente
  window.CASSA_DRAFT_MODE = true;
  window._comandaDraftId = null; // Non è un draft, è una comanda esistente

  if (Array.isArray(window.prodottiSelezionati)) {
    window.prodottiSelezionati.length = 0;
  } else {
    window.prodottiSelezionati = [];
  }

  if (prodotti && prodotti.length > 0) {
    prodotti.forEach(function(p) {
      window.prodottiSelezionati.push({
        id: p.id,
        nome: p.nome || 'Prodotto',
        prezzo: parseFloat(p.prezzo) || 0,
        categoria: p.categoria,
        categoria_nome: p.categoria_nome || '',
        count: parseFloat(p.count || p.qta || p.quantita || 1) || 1,
        note: p.note || '',
        impasto: p.impasto || 'normale',
        modificato: !!p.modificato,
        ingredienti_nomi: Array.isArray(p.ingredienti_nomi) ? p.ingredienti_nomi : [],
        ingredienti_base: Array.isArray(p.ingredienti_base) ? p.ingredienti_base : [],
        ing_acrudo_nomi: Array.isArray(p.ing_acrudo_nomi) ? p.ing_acrudo_nomi : [],
        ingredienti_crudo_base: Array.isArray(p.ingredienti_crudo_base) ? p.ingredienti_crudo_base : [],
        sottocategoria: p.sottocategoria || null,
        step_cat: parseFloat(p.step_cat) || 1,
        mis_cat: parseFloat(p.mis_cat) || 1,
        cat_udm: p.cat_udm || '',
        id_rif: p.id_rif || null,
        prezzo_extra: parseFloat(p.prezzo_extra) || 0,
        ingredienti_aggiunti: Array.isArray(p.ingredienti_aggiunti) ? p.ingredienti_aggiunti : [],
        ingredienti_rimossi: Array.isArray(p.ingredienti_rimossi) ? p.ingredienti_rimossi : [],
        ingredienti_crudo_aggiunti: Array.isArray(p.ingredienti_crudo_aggiunti) ? p.ingredienti_crudo_aggiunti : [],
        ingredienti_crudo_rimossi: Array.isArray(p.ingredienti_crudo_rimossi) ? p.ingredienti_crudo_rimossi : []
      });
    });
    console.log('[cassa_comanda] Prodotti caricati in modifica:', prodotti.length);
  }

  if (typeof renderProdottiSelezionati === 'function') {
    renderProdottiSelezionati();
  }

  // Popola il form completo (cliente, orario, note, tipo, etc.)
  if (typeof window.populateComandaForEdit === 'function' && comanda) {
    window.populateComandaForEdit(comanda, prodotti);
  }
});

// HANDLER QUANTITÀ E RIMOZIONE
$(document).off('click.qty-minus').on('click.qty-minus', '.btn-qty-minus', function(){
  try {
    var idx = $(this).data('idx');
    var prod = window.prodottiSelezionati ? window.prodottiSelezionati[idx] : null;
    if (!prod) return;
    var step = parseFloat(prod.step_cat);
    if (!isFinite(step) || step <= 0) step = 1;
    var current = parseFloat(prod.count);
    if (!isFinite(current)) current = step;
    prod.count = Math.max(current - step, 0);
    if (window.aggiornaDisponibilitaCassa) window.aggiornaDisponibilitaCassa(prod, -step, 'qty-minus');
    if (prod.count === 0) window.prodottiSelezionati.splice(idx, 1);
    renderProdottiSelezionati();
    try { window._lastProdChangeMs = Date.now(); } catch(e){}
  } catch(e) {}
});

$(document).off('click.qty-plus').on('click.qty-plus', '.btn-qty-plus', function(){
  try {
    var idx = $(this).data('idx');
    var prod = window.prodottiSelezionati ? window.prodottiSelezionati[idx] : null;
    if (!prod) return;
    var step = parseFloat(prod.step_cat);
    if (!isFinite(step) || step <= 0) step = 1;
    var current = parseFloat(prod.count) || 0;
    prod.count = current + step;
    if (window.aggiornaDisponibilitaCassa) window.aggiornaDisponibilitaCassa(prod, step, 'qty-plus');
    renderProdottiSelezionati();
    try { window._lastProdChangeMs = Date.now(); } catch(e){}
  } catch(e) {}
});

$(document).off('click.rimuovi-prodotto').on('click.rimuovi-prodotto', '.btn-rimuovi-prodotto', function(){
  try {
    var idx = $(this).data('idx');
    var prod = window.prodottiSelezionati ? window.prodottiSelezionati[idx] : null;
    if (!prod) return;
    var delta = - (parseFloat(prod.count) || 0);
    if (window.aggiornaDisponibilitaCassa) window.aggiornaDisponibilitaCassa(prod, delta, 'rimuovi-prodotto');
    window.prodottiSelezionati.splice(idx, 1);
    renderProdottiSelezionati();
    try { window._lastProdChangeMs = Date.now(); } catch(e){}
  } catch(e) {}
});

function debounce(fn, wait) {
  var t = null;
  return function() {
    var args = arguments; var ctx = this;
    clearTimeout(t);
    t = setTimeout(function(){ fn.apply(ctx, args); }, wait || 200);
  };
}

window._cassaSuggestVersion = window._cassaSuggestVersion || 0;
window._cassaSuggestAppliedVersion = window._cassaSuggestAppliedVersion || 0;
window._lastSuggestionAppliedMs = window._lastSuggestionAppliedMs || 0;

$(document).off('input.prod-note').on('input.prod-note', '.prod-note-input', debounce(function(e){
  try {
    var idx = $(this).data('idx');
    var val = $(this).val() || '';
    if (window.prodottiSelezionati && window.prodottiSelezionati[idx]) {
      window.prodottiSelezionati[idx].note = String(val).trim();
    }
  } catch(err) {}
}, 250));

function buildDateTime(dateStr, timeStr){
  try {
    function pad(n){ return (n < 10 ? '0' + n : String(n)); }
    var d = dateStr;
    var t = timeStr;
    if (d instanceof Date) {
      var yyyy = d.getFullYear();
      var mm = pad(d.getMonth()+1);
      var dd = pad(d.getDate());
      d = yyyy + '-' + mm + '-' + dd;
    } else {
      d = (d||'').toString().trim();
    }
    if (!d) return null;
    if (!t) t = '00:00';
    if (t instanceof Date) {
      t = pad(t.getHours()) + ':' + pad(t.getMinutes()) + ':00';
    } else {
      t = (t||'').toString().trim();
      if (t.length === 5) t = t + ':00';
      var m = t.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
      if (m) {
        var hh = pad(parseInt(m[1],10));
        var mi = pad(parseInt(m[2],10));
        var ss = m[3] ? pad(parseInt(m[3],10)) : '00';
        t = hh + ':' + mi + ':' + ss;
      } else {
        var tryDt = new Date('1970-01-01T' + t);
        if (!isNaN(tryDt.getTime())) {
          t = pad(tryDt.getHours()) + ':' + pad(tryDt.getMinutes()) + ':00';
        }
      }
    }
    return d + ' ' + t;
  } catch(e) { return null; }
}

// ============================================================
// SUBMIT COMANDA
// ============================================================
$(document).off('submit.cassaComanda').on('submit.cassaComanda', '#form-nuova-comanda', function(e){
  console.log('[cassa_comanda.js] === SUBMIT CLICKED ===');
  e.preventDefault();
  console.log('[cassa_comanda.js] preventDefault fatto, _submitInProgress:', window._submitInProgress);
  if (window._submitInProgress) {
    console.log('[cassa_comanda.js] SUBMIT BLOCCATO - _submitInProgress=true');
    return;
  }
  var $form = $(this);
  var $btn = $form.find('button[type="submit"]');
  var prevHtml = $btn.html();
  $btn.prop('disabled', true).html('Salvo...');

  try {
    var formEl = $form && $form.get ? $form.get(0) : null;
    var ds = formEl && formEl.getAttribute ? formEl.getAttribute('data-submitting') : null;
    if (ds && window._submitInProgress) { console.warn('submit prevented: already submitting'); return; }
    if (ds && !window._submitInProgress) { try { if (formEl && formEl.removeAttribute) formEl.removeAttribute('data-submitting'); } catch(_){} }
    window._lastSubmitTs = Date.now();
    if (formEl && formEl.setAttribute) formEl.setAttribute('data-submitting','1');
    window._submitInProgress = true;
  } catch(e){}

  function doneAlways(){
    try { $btn.prop('disabled', false).html(prevHtml); } catch(e){}
    try { window._submitInProgress = false; } catch(e){}
    try { var fe = $form && $form.get ? $form.get(0) : null; if (fe) fe.removeAttribute('data-submitting'); } catch(e){}
    try { window._lastSubmitTs = 0; } catch(e){}
  }

  var _postOnceCalled = false;
  function _singlePost(urlToPost, bodyToPost){
    if (_postOnceCalled) return;
    _postOnceCalled = true;

    $.post(urlToPost, bodyToPost, function(resp){
      try {
        var returnedId = null;
        try { returnedId = resp && (resp.id || (resp.comanda && resp.comanda.id)) ? (resp.id || resp.comanda.id) : null; } catch(e){}
        var ok = !!(resp && resp.success && returnedId);
        if (!ok) { console.error('[comanda_post] raw resp:', resp); var errMsg = (resp && resp.error) ? resp.error : 'Errore nel salvataggio'; alert(errMsg); return; }

        var scheduled = '';
        try {
          scheduled = resp.scheduled_end || (resp.comanda && (resp.comanda.orario_ritiro_effective || resp.comanda.orario_consegna_effective || resp.comanda.orario_ritiro || resp.comanda.orario_consegna || resp.comanda.scheduled_end)) || (bodyToPost && bodyToPost.data ? JSON.parse(bodyToPost.data).orario_ritiro : '') || '';
        } catch(e) { scheduled = ''; }

        var msg = 'Comanda #' + returnedId + ' salvata. Orario: ' + (scheduled || 'n/d');
        console.log('[comanda] ' + msg);

        try {
          $(document).trigger('comande:refresh');
          $('#sezione-nuova-comanda').hide();
          $(document).trigger('hide.cassaForm');
          try {
            console.log('[cassa_comanda.js] Refresh pagina dopo submit');
            setTimeout(function() {
              window.location.reload();
            }, 500); // 500ms per far vedere il messaggio di successo
          } catch(e) {}
          if (typeof resetFormNuovaComanda === 'function') resetFormNuovaComanda('Attesa');
        } catch(_e){}

      } catch(e) { console.error(e); }
    }, 'json')
    .fail(function(jq){ try { alert('Errore nel salvataggio della comanda (' + jq.status + ').'); } catch(_){ } })
    .always(doneAlways);
  }

  try {
    if (window._creatingDraft) { doneAlways(); return; }
  } catch(_e){}

  try {
    var tipo = ($('#comanda-tipo').val() || 'ritiro');
    var d = ($('#comanda-data').val() || '').trim();
    var t = ($('#comanda-orario').val() || '').trim();
    console.log('[cassa_comanda.js] SUBMIT PREP:', { tipo: tipo, d: d, t: t, draftId: window._comandaDraftId });
    var when = (d && t) ? buildDateTime(d, t) : null;

    var editingId = null;
    console.log('[cassa_comanda.js] SUBMIT - inizio calcolo editingId');
    console.log('[cassa_comanda.js] SUBMIT - _originalComandaForEdit:', window._originalComandaForEdit);
    try{
      if (window._originalComandaForEdit && window._originalComandaForEdit.id) {
        editingId = window._originalComandaForEdit.id;
        console.log('[cassa_comanda.js] SUBMIT - editingId da _originalComandaForEdit:', editingId);
      } else {
        var hid = document.getElementById('comanda-id');
        if (hid && hid.value) {
          editingId = hid.value;
          console.log('[cassa_comanda.js] SUBMIT - editingId da comanda-id input:', editingId);
        }
      }
    } catch(e) { 
      editingId = null; 
      console.log('[cassa_comanda.js] SUBMIT - errore lettura editingId:', e);
    }

    if (!editingId) {
      try {
        var formId = $('#form-nuova-comanda').attr('data-id');
        if (formId) {
          editingId = formId;
          console.log('[cassa_comanda.js] SUBMIT - editingId da attr data-id:', editingId);
        }
      } catch(e) { console.log('[cassa_comanda.js] SUBMIT - errore attr data-id:', e); }
    }
    if (!editingId) {
      try {
        var formDataId = $('#form-nuova-comanda').data('id');
        if (formDataId) {
          editingId = formDataId;
          console.log('[cassa_comanda.js] SUBMIT - editingId da data():', editingId);
        }
      } catch(e) { console.log('[cassa_comanda.js] SUBMIT - errore data():', e); }
    }

    console.log('[cassa_comanda.js] SUBMIT - editingId FINALE:', editingId);
    console.log('[cassa_comanda.js] SUBMIT - form data-id attr:', $('#form-nuova-comanda').attr('data-id'));
    console.log('[cassa_comanda.js] SUBMIT - form data-id jQuery:', $('#form-nuova-comanda').data('id'));
    console.log('[cassa_comanda.js] SUBMIT - prodotti count:', window.prodottiSelezionati ? window.prodottiSelezionati.length : 0);

    // isEdit: true solo se stiamo modificando una comanda esistente (editingId)
    // Il draftId NON deve determinare isEdit - altrimenti nuove comande usano update invece di add
    var isEdit = !!editingId;
    var idForUpdate = isEdit ? String(editingId) : null;
    console.log('[cassa_comanda.js] SUBMIT - isEdit:', isEdit, 'idForUpdate:', idForUpdate);

    var cliente = window.comandaCliente || null;
    var $sel = $('#comanda-cliente');
    var cliente_id = cliente && cliente.clientId ? cliente.clientId : ($sel.val() || null);
    var cliente_nome = cliente ? (cliente.nome||'') : '';
    var cliente_cognome = cliente ? (cliente.cognome||'') : '';
    var cliente_telefono = cliente ? (cliente.cellulare||cliente.telefono||'') : '';

    var prodotti = Array.isArray(window.prodottiSelezionati) ? window.prodottiSelezionati : [];

    var stima = 1;
    try {
      if (typeof window.computeProductionEstimate === 'function') {
        var est = window.computeProductionEstimate(prodotti||[]);
        var v = Math.max(0, Math.ceil((est && est.totalMinutes) ? est.totalMinutes : 0));
        if (v > 0) stima = v;
      }
    } catch(e){ stima = 1; }

    // Validazione orario obbligatorio
    var orarioVal = ($('#comanda-orario').val() || '').trim();
    if (!orarioVal || orarioVal === '') {
      alert('Devi selezionare un orario dalla griglia.');
      doneAlways();
      return;
    }

    // Validazione consegna: obbligo di selezionare orario forno dopo rider
    if (tipo === 'consegna') {
      var hasFornoEnd = false;
      try {
        if (window._comandaMeta && window._comandaMeta.consegna && window._comandaMeta.consegna.forno_end) {
          hasFornoEnd = true;
        }
        // Controlla anche meta pizzeria/focacceria
        if (window._comandaMeta && (window._comandaMeta.pizzeria || window._comandaMeta.focacceria)) {
          var metaPiz = window._comandaMeta.pizzeria;
          var metaFoc = window._comandaMeta.focacceria;
          if ((metaPiz && metaPiz.forno_end) || (metaFoc && metaFoc.forno_end)) {
            hasFornoEnd = true;
          }
        }
      } catch(e) {}

      if (!hasFornoEnd) {
        alert('Per le consegne devi selezionare anche l\'orario del forno (pizzeria o focacceria).');
        doneAlways();
        return;
      }
    }

    if (!when) { alert('Seleziona data e orario.'); doneAlways(); return; }

    var zonaSelezionata = null;
    try {
      var elZona = document.getElementById('comanda-zona');
      if (elZona && elZona.value) zonaSelezionata = parseInt(elZona.value, 10);
    } catch(e) {}

    var metaPayload = {};
    try {
      if (window._comandaMeta && typeof window._comandaMeta === 'object') {
        metaPayload = JSON.parse(JSON.stringify(window._comandaMeta));

        // >>> PULIZIA: rimuovi chiavi ridondanti, mantieni solo piz e foc <<<
        if (metaPayload.piz && metaPayload.pizzeria) {
          delete metaPayload.pizzeria;
        }
        if (metaPayload.foc && metaPayload.focacceria) {
          delete metaPayload.focacceria;
        }
        // Se c'e' pizzeria ma non piz, copia e rimuovi
        if (!metaPayload.piz && metaPayload.pizzeria) {
          metaPayload.piz = metaPayload.pizzeria;
          delete metaPayload.pizzeria;
        }
        if (!metaPayload.foc && metaPayload.focacceria) {
          metaPayload.foc = metaPayload.focacceria;
          delete metaPayload.focacceria;
        }
        // <<< FINE PULIZIA <<<
      }
    } catch(e) {}

    var consegnaExtra = {};
    if (tipo === 'consegna' && window.comandaCliente) {
      var cc = window.comandaCliente;
      consegnaExtra.cliente_indirizzo = cc.indirizzo || null;
      consegnaExtra.cliente_zona = cc.zona || null;
      consegnaExtra.cliente_latitudine = cc.latitudine || cc.lat || null;
      consegnaExtra.cliente_longitudine = cc.longitudine || cc.lng || null;
      consegnaExtra.delivery_travel_min = cc.tempo_percorrenza || null;
      consegnaExtra.delivery_distance_km = cc.distanza_km || null;
      consegnaExtra.gmaps_route = cc.gmaps_route || null;
      var realTravelMin = 0;
      if (cc.tempo_percorrenza) realTravelMin = parseFloat(cc.tempo_percorrenza) || 0;
      else if (typeof window.getStradaMin === 'function') realTravelMin = window.getStradaMin(null) || 0;
      else realTravelMin = 10;
      consegnaExtra.delivery_travel_min = realTravelMin;
    }
    if (tipo === 'consegna' && !consegnaExtra.cliente_zona && zonaSelezionata) {
      consegnaExtra.cliente_zona = String(zonaSelezionata);
    }

    var orarioConsegnaValue = null;
    if (tipo === 'consegna') {
      orarioConsegnaValue = computeOrarioConsegna(when);
      if (!orarioConsegnaValue || orarioConsegnaValue === '00:00:00') {
        var travelMin = consegnaExtra.delivery_travel_min || 10;
        var whenParts = when.split(' ');
        if (whenParts.length === 2) {
          var dPart = whenParts[0];
          var tPart = whenParts[1].substring(0, 5);
          var baseDate = new Date(dPart + 'T' + tPart + ':00');
          if (!isNaN(baseDate.getTime())) {
            var cliDate = new Date(baseDate.getTime() + travelMin * 60000);
            var hh = String(cliDate.getHours()).padStart(2, '0');
            var mm = String(cliDate.getMinutes()).padStart(2, '0');
            orarioConsegnaValue = hh + ':' + mm + ':00';
          }
        }
      }
    }

    // Leggi il totale dal campo
    var prezzoTotaleText = $('#comanda-prezzo-totale').val().replace('€', '').replace(',', '.').trim();
    var prezzoTotale = parseFloat(prezzoTotaleText) || 0;

    var payload = {
      prodotti: prodotti,
      tipo: tipo,
      orario_ritiro: when,
      orario_consegna: orarioConsegnaValue,
      stima_produzione_min: stima,
      autoschedule: false,
      id: isEdit ? String(idForUpdate) : undefined,
      cliente_id: cliente_id || null,
      cliente_nome: cliente_nome || null,
      cliente_cognome: cliente_cognome || null,
      cliente_telefono: cliente_telefono || null,
      user_set_time: true,
      stato: 'attesa',
      zona: zonaSelezionata,
      prezzo_totale: prezzoTotale,
      meta: metaPayload
    };

    if (tipo === 'consegna') {
      Object.keys(consegnaExtra).forEach(function(k){
        if (consegnaExtra[k] != null) payload[k] = consegnaExtra[k];
      });
    }

    var payloadDebug = JSON.parse(JSON.stringify(payload));
    try { payloadDebug.prodotti = '(omesso, count=' + (payload.prodotti || []).length + ')'; } catch(e){}
    console.log('[cassa_comanda.js] PAYLOAD PRE-SEND:', payloadDebug);

    var url = isEdit ? '/pages/comande_api.php?action=update_comanda' : '/pages/comande_api.php?action=add_comanda';
    var body = isEdit ? { id: idForUpdate, data: JSON.stringify(payload) } : { data: JSON.stringify(payload) };
    console.log('[cassa_comanda.js] SUBMIT - URL:', url);
    console.log('[cassa_comanda.js] SUBMIT - body:', JSON.stringify(body).substring(0, 500));
    console.log('[cassa_comanda.js] BODY PRE-SEND:', { url: url, isEdit: isEdit, idForUpdate: idForUpdate });
    _singlePost(url, body);
  } catch(err) {
    try { console.error(err); } catch(_e){}
    doneAlways();
  }
});

// DRAFT MODE: default UNICO = false, abilitato solo in modifica comanda esistente.
// Non sovrascrive un valore gia' impostato: evita che l'ordine di caricamento
// tra cassa.js e cassa_comanda.js cambi il comportamento (creazione bozze vuote).
if (typeof window.CASSA_DRAFT_MODE === 'undefined') window.CASSA_DRAFT_MODE = false;

try {
  var k = 'pizzeria_draft_token';
  var t = sessionStorage.getItem(k);
  if (!t) {
    t = 'dt_' + Date.now() + '_' + Math.random().toString(16).slice(2);
    sessionStorage.setItem(k, t);
  }
  window.CASSA_DRAFT_TOKEN = t;
} catch(e) {
  window.CASSA_DRAFT_TOKEN = null;
}

try { if (window.jQuery) window.jQuery(document).off('click.cassaDraftNew'); } catch(e) {}

function _draftHasMeaningfulData(){
  try {
    var prodotti = Array.isArray(window.prodottiSelezionati) ? window.prodottiSelezionati : [];
    if (prodotti && prodotti.length) return true;
    var d = (window.jQuery ? (window.jQuery('#comanda-data').val()||'') : '');
    var t = (window.jQuery ? (window.jQuery('#comanda-orario').val()||'') : '');
    if (String(d).trim() && String(t).trim()) return true;
  } catch(e) {}
  return false;
}

window.jQuery(document).on('click.cassaDraftNew', '#btn-nuova-comanda', async function(){
  try {
    if (!window.CASSA_DRAFT_MODE) return;
    var now = Date.now();
    if (now - (window._comandaDraftLastCreateAt||0) < 800) return;
    window._comandaDraftLastCreateAt = now;
    var tipo = window.jQuery('#comanda-tipo').val() || 'ritiro';
    await ensureDraftComanda(tipo);
  } catch(e) {}
});

window.salvaComandaDraft = function(){
  try {
    if (!window.CASSA_DRAFT_MODE) return;
    if (!window._comandaDraftId) return;
    if (typeof _draftHasMeaningfulData === 'function' && !_draftHasMeaningfulData()) return;

    var tipo = (window.jQuery('#comanda-tipo').val() || 'ritiro');
    var d = (window.jQuery('#comanda-data').val() || '').trim();
    var t = (window.jQuery('#comanda-orario').val() || '').trim();
    var when = (d && t) ? buildDateTime(d, t) : null;

    var cliente = window.comandaCliente || null;
    var $sel = window.jQuery('#comanda-cliente');
    var cliente_id = cliente && cliente.clientId ? cliente.clientId : ($sel.val() || null);
    var cliente_nome = cliente ? (cliente.nome||'') : '';
    var cliente_cognome = cliente ? (cliente.cognome||'') : '';
    var cliente_telefono = cliente ? (cliente.cellulare||cliente.telefono||'') : '';

    var prodotti = Array.isArray(window.prodottiSelezionati) ? window.prodottiSelezionati : [];

    var stima = 1;
    try {
      if (typeof window.computeProductionEstimate === 'function') {
        var est = window.computeProductionEstimate(prodotti||[]);
        var v = Math.max(0, Math.ceil((est && est.totalMinutes) ? est.totalMinutes : 0));
        if (v > 0) stima = v;
      }
    } catch(e){ stima = 1; }

    var zonaSelezionata = null;
    try {
      var elZona = document.getElementById('comanda-zona');
      if (elZona && elZona.value) zonaSelezionata = parseInt(elZona.value, 10);
    } catch(e) {}

    var metaPayload = {};
    try {
      if (window._comandaMeta && typeof window._comandaMeta === 'object') {
        metaPayload = JSON.parse(JSON.stringify(window._comandaMeta));
      }
    } catch(e) {}

    var payload = {
      prodotti: prodotti,
      tipo: tipo,
      orario_ritiro: when,
      orario_consegna: (tipo === 'consegna') ? when : null,
      stima_produzione_min: stima,
      autoschedule: false,
      id: String(window._comandaDraftId),
      cliente_id: cliente_id || null,
      cliente_nome: cliente_nome || null,
      cliente_cognome: cliente_cognome || null,
      cliente_telefono: cliente_telefono || null,
      user_set_time: true,
      stato: 'attesa',
      zona: zonaSelezionata,
      meta: metaPayload
    };

    window.jQuery.post('/pages/comande_api.php?action=update_comanda', { id: String(window._comandaDraftId), data: JSON.stringify(payload) });
  } catch(e) {}
};

try {
  window.jQuery(function(){
    var autoSaveFields = ['#comanda-cliente', '#comanda-tipo', '#comanda-data', '#comanda-orario'];
    autoSaveFields.forEach(function(sel){
      window.jQuery(document).off('change.autosave'+sel).on('change.autosave'+sel, sel, function(){
        if (!window._comandaDraftId) return;
        window.salvaComandaDraft();
      });
    });
  });
} catch(e) {}

var _oldAggiungiProdottoAComanda = aggiungiProdottoAComanda;
aggiungiProdottoAComanda = function(prod) {
  _oldAggiungiProdottoAComanda(prod);
  window.salvaComandaDraft();
};

window._comandaDraftId = window._comandaDraftId || null;
window._comandaDraftCreating = window._comandaDraftCreating || false;

async function ensureDraftComanda(tipo){
  try {
    if (window._comandaDraftId) return window._comandaDraftId;
    if (window._comandaDraftCreating) return window._comandaDraftId;
    window._comandaDraftCreating = true;

    var payload = { tipo: tipo || 'ritiro' };
    try { if (window.CASSA_DRAFT_TOKEN) payload.draft_token = window.CASSA_DRAFT_TOKEN; } catch(e) {}

    var resp = await window.jQuery.post('/pages/comande_api.php?action=create_draft_comanda', payload);
    if (typeof resp === 'string') resp = JSON.parse(resp);
    if (resp && resp.success && resp.id) {
      window._comandaDraftId = resp.id;
    }
  } catch(e) {
    console.error('[cassa_comanda] ensureDraftComanda failed', e);
  } finally {
    window._comandaDraftCreating = false;
  }
  return window._comandaDraftId || null;
}

window._comandaDraftLastCreateAt = window._comandaDraftLastCreateAt || 0;

window.jQuery(document).off('click.cassaDraftNew').on('click.cassaDraftNew', '#btn-nuova-comanda', async function(){
  try {
    // Crea la bozza SOLO in draft mode (modifica comanda esistente).
    // Per una nuova comanda il salvataggio usa add_comanda (nuova riga):
    // senza questo guard resterebbe una comanda vuota 'aperta' orfana.
    if (!window.CASSA_DRAFT_MODE) return;
    var now = Date.now();
    if (now - (window._comandaDraftLastCreateAt||0) < 600) return;
    window._comandaDraftLastCreateAt = now;
    var tipo = window.jQuery('#comanda-tipo').val() || 'ritiro';
    await ensureDraftComanda(tipo);
  } catch(e) {}
});

window.__CASSA_COMANDA_INIT_COUNT = (window.__CASSA_COMANDA_INIT_COUNT || 0) + 1;
try {
  if (window.__CASSA_COMANDA_INIT_COUNT > 1) {
    console.warn('[cassa_comanda] ATTENZIONE: script inizializzato più volte:', window.__CASSA_COMANDA_INIT_COUNT);
  }
} catch(e) {}

window.__CASSA_COMANDA_BINDINGS_DONE = window.__CASSA_COMANDA_BINDINGS_DONE || false;
if (!window.__CASSA_COMANDA_BINDINGS_DONE) {
  window.__CASSA_COMANDA_BINDINGS_DONE = true;
}

// ============================================================
// CALCOLO ORARIO CONSEGNA
// ============================================================
window.computeOrarioConsegna = function(uscitaHHMM) {
  try {
    var timeOnly = uscitaHHMM || '';
    var day = document.getElementById('comanda-data') ? document.getElementById('comanda-data').value : new Date().toISOString().slice(0,10);

    if (typeof timeOnly === 'string' && timeOnly.indexOf(' ') >= 0) {
      var parts = timeOnly.split(' ');
      day = parts[0];
      timeOnly = parts[1];
    }
    if (typeof timeOnly === 'string' && timeOnly.length > 5) {
      timeOnly = timeOnly.substring(0, 5);
    }
    if (!timeOnly) return day + ' 00:00:00';

    var clienteEl = document.getElementById('comanda-orario-cliente');
    if (clienteEl && clienteEl.value) {
      var cliVal = clienteEl.value;
      if (cliVal.indexOf(' ') < 0 && cliVal.indexOf(':') >= 0) {
        return day + ' ' + cliVal + ':00';
      }
      return cliVal;
    }

    var stradaMin = 0;
    if (window.comandaCliente && window.comandaCliente.tempo_percorrenza) {
      stradaMin = parseFloat(window.comandaCliente.tempo_percorrenza) || 0;
    }
    if (!stradaMin && typeof window.getStradaMin === 'function') {
      stradaMin = window.getStradaMin(null) || 0;
    }
    if (!stradaMin && window.prodConfig && window.prodConfig.base_minuti) {
      stradaMin = parseFloat(window.prodConfig.base_minuti) || 0;
    }
    if (!stradaMin || stradaMin <= 0) {
      stradaMin = 10;
    }

    var base = new Date(day + 'T' + timeOnly + ':00');
    if (isNaN(base.getTime())) return day + ' ' + timeOnly + ':00';

    var cliente = new Date(base.getTime() + stradaMin * 60000);
    var yyyy = cliente.getFullYear();
    var mo = String(cliente.getMonth() + 1).padStart(2, '0');
    var dd = String(cliente.getDate()).padStart(2, '0');
    var hh = String(cliente.getHours()).padStart(2, '0');
    var mm = String(cliente.getMinutes()).padStart(2, '0');
    var ss = String(cliente.getSeconds()).padStart(2, '0');

    return yyyy + '-' + mo + '-' + dd + ' ' + hh + ':' + mm + ':' + ss;
  } catch(e) {
    console.error('[computeOrarioConsegna] ERRORE:', e);
    var fallbackDay = document.getElementById('comanda-data') ? document.getElementById('comanda-data').value : new Date().toISOString().slice(0,10);
    return fallbackDay + ' ' + (typeof uscitaHHMM === 'string' ? uscitaHHMM.substring(0, 5) : '00:00') + ':00';
  }
};