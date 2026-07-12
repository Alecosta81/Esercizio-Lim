// Funzione globale per aggiornare la disponibilità cassa
// Fallback: garantiamo che `computeProductionEstimate` esista per evitare ReferenceError
if (typeof window.computeProductionEstimate !== 'function') {
  window.computeProductionEstimate = function(prodotti) {
    try {
      return {
        totalMinutes: 1,
        perProduct: Array.isArray(prodotti) ? prodotti.map(function(p){ return { product: p, phases: [] }; }) : [],
        missingConfig: { count: 0 }
      };
    } catch (e) {
      return { totalMinutes: 1, perProduct: [], missingConfig: { count: 0 } };
    }
  };
  try { if (typeof computeProductionEstimate === 'undefined') computeProductionEstimate = window.computeProductionEstimate; } catch(e) {}
}

// Mappa globale delle combinazioni id-nome valide da list_disponibilita_cassa
window.disponibilitaCassaMap = {};
function aggiornaDisponibilitaCassaMap() {
  $.get('/pages/produzione_api.php?action=list_disponibilita_cassa', function(data) {
      if (Array.isArray(data)) {
        window.disponibilitaCassaMap = {};
        data.forEach(function(item) {
          window.disponibilitaCassaMap[item.id] = item.nome;
        });
      }
    }, 'json');
}
aggiornaDisponibilitaCassaMap();
$(document).on('click', '#btn-disponibilita', aggiornaDisponibilitaCassaMap);

window.aggiornaDisponibilitaCassa = function(prod, delta, source) {
  console.log('[aggiornaDisponibilitaCassa] called:', { id: prod.id_rif, nome: prod.nome, delta: delta, source: source });
  var id = prod.id_rif || null;
  if (!id) {
    try {
      function resolveCategoriaIdLocal(p) {
        var cid = p && p.categoria !== undefined ? p.categoria : null;
        if (cid === null || cid === undefined || cid === '' || isNaN(cid)) {
          if (window.categorieProdotto && Array.isArray(window.categorieProdotto)) {
            var found = window.categorieProdotto.find(function(c){
              return String(c.id) === String(p.categoria) || String(c.categoria) === String(p.categoria) || String(c.categoria) === String(p.categoria_nome);
            });
            if (found) cid = found.id;
          }
        }
        return cid;
      }
      var realCat = resolveCategoriaIdLocal(prod) || prod.categoria;
      if (prod.sottocategoria) id = 'cat_' + realCat + '_sottocat_' + prod.sottocategoria;
      else if (prod.impasto && String(prod.impasto).toLowerCase() !== 'normale') id = 'cat_' + realCat + '_impasto_' + prod.impasto;
      else if (prod.sottocategoria) id = 'cat_' + realCat + '_sottocat_' + prod.sottocategoria;
      else if (window.disponibilitaCassaMap) {
        var pref = 'cat_' + realCat + '_sottocat_';
        for (var k in window.disponibilitaCassaMap) { if (!window.disponibilitaCassaMap.hasOwnProperty(k)) continue; if (k.indexOf(pref) === 0) { id = k; break; } }
        if (!id) { pref = 'cat_' + realCat + '_impasto_'; for (var k2 in window.disponibilitaCassaMap) { if (!window.disponibilitaCassaMap.hasOwnProperty(k2)) continue; if (k2.indexOf(pref) === 0) { id = k2; break; } } }
      }
    } catch(e) { /* ignore */ }
  }
  var nome = id && window.disponibilitaCassaMap[id] ? window.disponibilitaCassaMap[id] : '';
  if (!id) return;

  $.get('/pages/produzione_api.php?action=list_disponibilita_cassa', function(data) {
    var arr = Array.isArray(data) ? data : (data && typeof data === 'string' ? JSON.parse(data) : []);
    var found = false;
    var disponibilita = arr.map(function(item){
      if (item.id === id) {
        var qta = parseFloat(item.qta) || 0;
        var qta_c = parseFloat(item.qta_c) || 0;
        var step = parseFloat(prod.mis_cat);
        if (isNaN(step) || step <= 0) step = parseFloat(prod.step_cat);
        if (isNaN(step) || step <= 0) step = 1;
        var decimals = (step % 1 !== 0) ? 1 : 0;
        var updated = qta_c + delta;
        if (decimals === 1) item.qta_c = Math.round(updated * 10) / 10; else item.qta_c = Math.round(updated);
        found = true;
      }
      return item;
    });
    if (!found) {
      var step = parseFloat(prod.mis_cat);
      if (isNaN(step) || step <= 0) step = parseFloat(prod.step_cat);
      if (isNaN(step) || step <= 0) step = 1;
      var qta_c_init = step;
      disponibilita.push({ id: id, nome: nome, qta: 0, qta_c: qta_c_init });
    }
    var payload = disponibilita.map(function(item){
      var qtaNum = parseFloat(item.qta) || 0;
      var qtaCNum = parseFloat(item.qta_c) || 0;
      var step = null;
      try {
        if (window.categorieProdotto && Array.isArray(window.categorieProdotto)) {
          var parts = (item.id || '').split('_');
          var catId = parts[1];
          var catObj = window.categorieProdotto.find(function(c){ return String(c.id) === String(catId); });
          if (catObj) step = parseFloat(catObj.step_cat) || parseFloat(catObj.mis_cat) || null;
        }
      } catch(e){}
      if (step !== null && step % 1 !== 0) {
        qtaNum = Math.round(qtaNum * 10) / 10;
        qtaCNum = Math.round(qtaCNum * 10) / 10;
      } else {
        qtaNum = Math.round(qtaNum);
        qtaCNum = Math.round(qtaCNum);
      }
      return { id: item.id, nome: item.nome, qta: qtaNum, qta_c: qtaCNum };
    });
    $.post('/pages/produzione_api.php?action=save_disponibilita_cassa', { data: JSON.stringify(disponibilita) }, function(resp){
      if (resp && resp.success) {
        if (window.caricaDisponibilitaCard) window.caricaDisponibilitaCard();
      }
    }, 'json');
  }, 'json');
};

// Preload gestione_consegne (rider) config
(function preloadGestioneConsegneCfg(){
  try {
  $.get('/pages/comande_api.php?action=get_consegne_cfg', function(resp){
      if (resp && resp.config) {
        window._gestioneConsegneCfg = resp.config;
        try { $(document).trigger('gestione_consegne:loaded'); } catch(e){}
      }
    }, 'json');
  } catch(e){}
})();

// Mostra la sezione nuova comanda
$(document).on('click', '#btn-nuova-comanda', function() {
  console.log('[cassa.js] CLICK #btn-nuova-comanda');
  try { clearTimeout(_autosaveTimer); window._comandaAutoSaveSuppressed = true; } catch(e){}
  $('#sezione-nuova-comanda').show();
  try {
    // NON fare rollback qui: i prodotti della comanda precedente sono già salvati nel DB
    // e qta_c rappresenta il consumo totale delle comande salvate.
    // Se la comanda precedente era in modifica e NON è stata salvata,
    // il rollback viene gestito in btn-annulla-comanda.
    if (Array.isArray(window.prodottiSelezionati) && window.prodottiSelezionati.length) {
      window.prodottiSelezionati = [];
    }
  } catch(_){}
  try {
    var formEl = document.getElementById('form-nuova-comanda');
    if (formEl && typeof formEl.reset === 'function') formEl.reset();
  } catch(e) {}
  try {
    var $sel = $('#comanda-cliente');
    if ($sel.length) {
      if (typeof $sel.select2 === 'function' && $sel.data('select2')) { $sel.val(null).trigger('change'); }
      else { $sel.val(''); $sel.trigger('change'); }
    }
    window.comandaCliente = null;
  } catch(e){}
  try {
    $('#comanda-tipo').val('ritiro');
    var $btn = $('#btn-toggle-tipo');
    $btn.attr('data-tipo','ritiro').html('🏠').removeClass('btn-success').addClass('btn-outline-secondary');
    $('#tipo-label').text('Ritiro');
    $('#group-orario-consegna').hide();
  } catch(e){}
  try {
    try { window._comandaDraftId = null; window._creatingDraft = true; } catch(e){}
    var tipoDraft = $('#comanda-tipo').val() || 'ritiro';
    var _pc_url = '/data/prod_config.json?_=' + Date.now();
    fetch(_pc_url).then(function(r){ if (!r.ok) throw new Error('prod_config fetch status ' + r.status); return r.json(); }).then(function(cfg){
      try { window.prodConfig = cfg || {}; } catch(e){}
      $.post('/pages/comande_api.php?action=create_draft_comanda', { tipo: tipoDraft }, function(resp){
        try {
          if (resp && resp.success && resp.id) {
            window._comandaDraftId = resp.id;
            try { $(document).trigger('comande:refresh'); } catch(_){ }
          } else {
            console.error('[create_draft_comanda] errore', resp);
          }
        } catch(_){ }
      }, 'json').always(function(){ try{ window._creatingDraft = false; }catch(e){} });
    }).catch(function(err){
      try { console.warn('[prodConfig] reload failed, creating draft anyway', err); } catch(e){}
      $.post('/pages/comande_api.php?action=create_draft_comanda', { tipo: tipoDraft }, function(resp){
        try {
          if (resp && resp.success && resp.id) {
            window._comandaDraftId = resp.id; try { $(document).trigger('comande:refresh'); } catch(_){ }
          } else { console.error('[create_draft_comanda] errore', resp); }
        } catch(_){ }
      }, 'json').always(function(){ try{ window._creatingDraft = false; }catch(e){} });
    });
  } catch(e) { try{ window._creatingDraft = false; }catch(_){} }
  try { window._originalComandaForEdit = null; } catch(e){}
  try { window.CASSA_DRAFT_MODE = false; } catch(e){}
  try { if (typeof removeDraftPlaceholder === 'function') removeDraftPlaceholder(); } catch(e){}
  try {
    try { window._userEditedDateTime = false; } catch(e){}
    var nowBase = new Date();
    var prodottiInit = Array.isArray(window.prodottiSelezionati) ? window.prodottiSelezionati : [];
    var estInit = null; try { if (typeof computeProductionEstimate==='function') estInit = computeProductionEstimate(prodottiInit); } catch(e){ estInit = null; }
    var totalMin = estInit && estInit.totalMinutes ? Math.ceil(estInit.totalMinutes) : 0;
    var fornoOnlyMin = 0;
    try {
      if (estInit && Array.isArray(estInit.perProduct)) {
        estInit.perProduct.forEach(function(pe){ (pe.phases||[]).forEach(function(ph){ if (ph && ph.fornoAdjusted!=null){ var v=Number(ph.fornoAdjusted); if(!isNaN(v) && v>0) fornoOnlyMin += v; } }); });
      }
    } catch(_){}
    fornoOnlyMin = Math.ceil(fornoOnlyMin||0);
    var focOnly = false;
    try {
      if (estInit && Array.isArray(estInit.perProduct)) {
        var hasFoc=false, hasPiz=false;
        estInit.perProduct.forEach(function(pe){ (pe.phases||[]).forEach(function(ph){ var s=String(ph.settore||ph.fase_nome||'').toLowerCase(); var isBake=(s.indexOf('forno')>=0||s.indexOf('cott')>=0); if(isBake && s.indexOf('focac')>=0) hasFoc=true; if(isBake && (s.indexOf('pizzer')>=0||s.indexOf('pizza')>=0)) hasPiz=true; }); });
        focOnly = hasFoc && !hasPiz;
      }
    } catch(_){}
    var prepMin = focOnly ? Math.max(0, totalMin - fornoOnlyMin) : 0;
    var marginMin = 0;
    if (focOnly) {
      marginMin = prepMin + Math.max(1, fornoOnlyMin);
    } else {
      marginMin = totalMin > 0 ? totalMin : 1;
    }
    if (marginMin < 1) marginMin = 1;
    var baseEnd = new Date(nowBase.getTime() + marginMin*60000);
    baseEnd.setSeconds(0,0);
    var yyyy = baseEnd.getFullYear(); var mm = pad2(baseEnd.getMonth()+1); var dd = pad2(baseEnd.getDate());
    var time = pad2(baseEnd.getHours()) + ':' + pad2(baseEnd.getMinutes());
    $('#comanda-data').val(yyyy + '-' + mm + '-' + dd);
    // NON impostare l'orario: lascia vuoto per obbligare la selezione dalla griglia
    // $('#comanda-orario').val(time);
    try { window._initialSuggestedMarginMin = marginMin; } catch(e){}
  } catch(e) {}
  try{ showDraftPlaceholder(); }catch(e){}
  if (typeof renderProdottiSelezionati === 'function') {
    renderProdottiSelezionati();
  }
  try {
    if (typeof window.prodottiSelezionati !== 'undefined') {
      try { window._cassaOrariContext = { source: 'cassa_form_init', comandaId: (window._comandaDraftId || null) }; } catch(e){}
      var estObj = computeProductionEstimate(window.prodottiSelezionati || []);
      try { window._cassaOrariContext = null; } catch(e){}
      var est = Math.ceil(estObj.totalMinutes || 0);
      if ($('#cassa-production-summary').length) {
        $('#cassa-production-summary').text('Stima produzione: '+(est||0)+' min');
      }
    }
  } catch(e) {}
  if (window.caricaProdotti) window.caricaProdotti();
  try { setTimeout(function(){ window._comandaAutoSaveSuppressed = false; }, 300); } catch(e){}
});

// Annulla nuova comanda
$(document).on('click', '#btn-annulla-comanda, #btn-annulla-comanda-2', function(){
  $('#sezione-nuova-comanda').hide();
  try {
    console.log('[cassa.js] Refresh pagina dopo annulla');
    setTimeout(function() {
      window.location.reload();
    }, 300);
  } catch(e) {}
  try { clearTimeout(_autosaveTimer); window._comandaAutoSaveSuppressed = true; setTimeout(function(){ window._comandaAutoSaveSuppressed = false; }, 1200); } catch(e){}
  // Rollback: se c'era una comanda in modifica e non è stata salvata,
  // ripristina le disponibilità (solo se NON è una comanda salvata)
  try {
    if (window._originalComandaForEdit && window._originalComandaForEdit.id && 
        typeof window.aggiornaDisponibilitaCassa === 'function' && 
        Array.isArray(window.prodottiSelezionati)) {
      // Comanda in modifica non salvata: rollback dei prodotti aggiunti durante la modifica
      window.prodottiSelezionati.forEach(function(p){
        var delta = - (parseFloat(p.count)||0);
        if (delta) { try { window.aggiornaDisponibilitaCassa(p, delta, 'annulla-rollback'); } catch(_){} }
      });
    }
  } catch(_){}
  try {
    if (typeof window.resetFormNuovaComanda === 'function') {
      window.resetFormNuovaComanda();
      return;
    }
  } catch(_e){}

  try {
    try { $('#comanda-id').val(''); } catch(_){}
    try { $('#comanda-cliente').val(null).trigger('change'); } catch(_){}
    try { $('#comanda-data').val(''); } catch(_){}
    try { $('#comanda-orario').val(''); } catch(_){}
    try { $('#comanda-note').val(''); } catch(_){}
    try { window._originalComandaForEdit = null; } catch(_){}
    try { window._comandaDraftId = null; } catch(_){}
    try { window._userEditedDateTime = false; } catch(_){}
    try { window.comandaCliente = null; } catch(_){}
    try { window.prodottiSelezionati = []; } catch(_){}
    try { if (typeof renderProdottiSelezionati === 'function') renderProdottiSelezionati(); } catch(_){}
    try { if (typeof window.caricaProdotti === 'function') window.caricaProdotti(); } catch(_){}
    try {
      var m = document.getElementById('cassa-timepicker-modal');
      if (m) { m.classList.remove('active'); }
    } catch(_){}
  } catch(e) {
    console.warn('[cassa] reset fallback failed', e);
  }
});

// Toggle ritiro/consegna
$(document).off('click.toggleTipoCassa').on('click.toggleTipoCassa', '#btn-toggle-tipo', function(){
  try {
    var $btn = $(this);
    var cur = String($btn.attr('data-tipo') || 'ritiro');
    var next = (cur === 'ritiro') ? 'consegna' : 'ritiro';
    console.log('[cassa.js] TOGGLE TIPO: ' + cur + ' -> ' + next);
    $btn.attr('data-tipo', next);
    if (next === 'consegna') {
      $btn.html('🚚');
      $('#tipo-label').text('Consegna');
      $('#group-orario-consegna').show();
    } else {
      $btn.html('🏠');
      $('#tipo-label').text('Ritiro');
      $('#group-orario-consegna').hide();
    }
    $('#comanda-tipo').val(next).trigger('change');
    try { window._userEditedDateTime = false; } catch(e){}
    try { window.recomputeSuggestion({ reason: 'toggle_tipo' }); } catch(e){}
  } catch(e){
    console.error('[cassa.js] ERRORE toggle tipo:', e);
  }
});

// Modale cliente
$(document).off('click.cassaEditCliente').on('click.cassaEditCliente', '#btn-edit-cliente', function(e){
  e.preventDefault();
  e.stopPropagation();
  console.log('[cassa.js] btn-edit-cliente CLICKED');

  var cliente = window.comandaCliente;

  if (cliente && (cliente.clientId || cliente.id)) {
    window.editClienteModal(cliente, function(dati, res){
      console.log('[cassa.js] Cliente salvato:', dati);
      window.comandaCliente = dati;
      var $sel = $('#comanda-cliente');
      if ($sel.length && typeof $sel.select2 === 'function') {
        var label = (dati.nome || '') + ' ' + (dati.cognome || '');
        var opt = new Option(label, dati.clientId || dati.id, true, true);
        $sel.append(opt).trigger('change');
      }
      $(document).trigger('cassa:clienteSelected', [dati]);
    });
  } else {
    window.newClienteModal(function(dati, res){
      console.log('[cassa.js] Nuovo cliente salvato:', dati);
      window.comandaCliente = dati;
      var $sel = $('#comanda-cliente');
      if ($sel.length && typeof $sel.select2 === 'function') {
        var label = (dati.nome || '') + ' ' + (dati.cognome || '');
        var opt = new Option(label, dati.clientId || dati.id, true, true);
        $sel.append(opt).trigger('change');
      }
      $(document).trigger('cassa:clienteSelected', [dati]);
    });
  }
});

// Prevent duplicate submit
(function(){
  try{
    document.addEventListener('submit', function(e){
      try{
        var form = e.target;
        if (!form || form.id !== 'form-nuova-comanda') return;
        var ds = form.getAttribute && form.getAttribute('data-submitting');
        if (ds && window._submitInProgress) {
          e.preventDefault();
          e.stopImmediatePropagation();
          console.warn('Prevented duplicate submit for form-nuova-comanda');
          return false;
        }
        if (ds && !window._submitInProgress) {
          try { if (form && form.removeAttribute) form.removeAttribute('data-submitting'); } catch(_){}
        }
        if (form.setAttribute) form.setAttribute('data-submitting','1');
        setTimeout(function(){ try{ if (form && form.removeAttribute) form.removeAttribute('data-submitting'); }catch(_){} }, 15000);
      }catch(e){}
    }, true);
  }catch(e){}
})();

// Suggest hint
(function(){
  if (!window.jQuery) return;

  function _setHint(text){
    try { var el = document.getElementById('suggest_hint'); if (el) el.textContent = text || ''; } catch(e){}
  }

  function _fmt(dtStr){
    try {
      if (!dtStr) return '';
      var d = new Date(String(dtStr).replace(' ', 'T'));
      if (isNaN(d.getTime())) return String(dtStr);
      var hh = ('0'+d.getHours()).slice(-2);
      var mm = ('0'+d.getMinutes()).slice(-2);
      return hh+':'+mm;
    } catch(e) { return String(dtStr||''); }
  }

  $(document).on('cassaSuggestion:changed', function(ev, info){
    try {
      if (!info) return;
      var resp = info.schedulerResp || info.primary || info;
      var requested = info.requested || (info.request && (info.request.orario_ritiro || info.request.orario_consegna)) || null;
      var prodEnd = info.production_end || (resp && (resp.forno_end || resp.production_end)) || null;
      if (!requested || !prodEnd) { _setHint(''); return; }
      var reqD = new Date(String(requested).replace(' ', 'T'));
      var endD = new Date(String(prodEnd).replace(' ', 'T'));
      var slipMin = 0;
      if (!isNaN(reqD.getTime()) && !isNaN(endD.getTime())) {
        slipMin = Math.round((endD.getTime() - reqD.getTime())/60000);
      }
      if (slipMin > 0) {
        _setHint('Possibile slittamento: +' + slipMin + ' min\nUscita stimata: ' + _fmt(prodEnd));
      } else {
        _setHint('Uscita stimata: ' + _fmt(prodEnd));
      }
    } catch(e){ _setHint(''); }
  });

  function requestWithPreview(){
    try {
      if (!window.cassaOrari || typeof window.cassaOrari.requestSuggest !== 'function') return;
      window.cassaOrari.requestSuggest({ for_grid_include_request: true }, function(resp, payload){
        try {
          if (resp && resp.primary && (resp.primary.forno_end || resp.primary.production_end)) {
            var prodEnd = resp.primary.forno_end || resp.primary.production_end;
            var requested = payload && (payload.orario_ritiro || payload.orario_consegna) ? (payload.orario_ritiro || payload.orario_consegna) : null;
            if (requested) {
              var reqD = new Date(String(requested).replace(' ', 'T'));
              var endD = new Date(String(prodEnd).replace(' ', 'T'));
              if (!isNaN(reqD.getTime()) && !isNaN(endD.getTime())) {
                var slipMin = Math.round((endD.getTime() - reqD.getTime())/60000);
                if (slipMin > 0) _setHint('Possibile slittamento: +' + slipMin + ' min\nUscita stimata: ' + _fmt(prodEnd));
                else _setHint('Uscita stimata: ' + _fmt(prodEnd));
              }
            }
          }
        } catch(e){}
      });
    } catch(e){}
  }

  $(document).on('prodotti:changed', function(){ requestWithPreview(); });
  $(document).on('change', '#comanda-data, #comanda-orario, #comanda-tipo', function(){ requestWithPreview(); });
})();

// time helpers
function roundUpTo(minutes, date) {
  var d = new Date(date || new Date());
  var ms = 1000 * 60 * minutes;
  return new Date(Math.ceil(d.getTime() / ms) * ms);
}
function pad2(n){ return (n<10? '0':'') + n; }
function formatTimeForInput(date){ if(!date) return ''; return pad2(date.getHours()) + ':' + pad2(date.getMinutes()); }

function mostraFornoEndBozzaCorrente() { return; }

// Compatibility: legacy recomputeSuggestion hook
if (typeof window.recomputeSuggestion !== 'function') {
  window.recomputeSuggestion = function(opts){
    try {
      opts = opts || {};
      if (window.cassaOrari && typeof window.cassaOrari.requestSuggest === 'function') {
        window.cassaOrari.requestSuggest({ reason: opts.reason || 'legacy_recompute' });
        return;
      }
      try { $(document).trigger('prodotti:changed'); } catch(_e) {}
    } catch(e) {}
  };
}

// CASSA_DRAFT_MODE: default UNICO = false (nuova comanda -> nessuna bozza).
// Viene messo a true SOLO in modifica comanda esistente (listener comanda:edit / populateComandaForEdit).
// Non sovrascrive un valore gia' impostato, per evitare fragilita' da ordine di caricamento.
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

// FIX: evita doppia creazione draft
(function(){
  try {
    if (!window.jQuery) return;
    window.jQuery(document).off('click.cassa.openNewComandaDraft');
    window.jQuery(document).on('click.cassa.openNewComandaDraft', '#btn-nuova-comanda', function(){
      try {
        if (window.CASSA_DRAFT_MODE) return;
      } catch(e) {}
    });

    window.cassaCreateDraftIfNeeded = async function(tipo){
      try {
        if (window._comandaDraftId) return window._comandaDraftId;
        if (window._comandaDraftCreating) return window._comandaDraftId;
        if (typeof window.ensureDraftComanda === 'function') {
          return await window.ensureDraftComanda(tipo || 'ritiro');
        }
        var payload = { tipo: tipo || 'ritiro' };
        try { if (window.CASSA_DRAFT_TOKEN) payload.draft_token = window.CASSA_DRAFT_TOKEN; } catch(e) {}
        var resp = await window.jQuery.post('/pages/comande_api.php?action=create_draft_comanda', payload);
        if (resp && resp.success && resp.id) window._comandaDraftId = resp.id;
        return window._comandaDraftId;
      } catch(e) { return window._comandaDraftId || null; }
    };

  } catch(e) {}
})();

try {
  window.__CASSA_JS_DISABLE_DIRECT_DRAFT_POST = true;
} catch(e) {}

(function(){
  try {
    if (!window.jQuery || window.__CASSA_JS_POST_WRAPPED) return;
    window.__CASSA_JS_POST_WRAPPED = true;
    var $ = window.jQuery;
    var origPost = $.post;

    function _resolvedJq(xhrLike){
      try {
        var d = $.Deferred();
        d.resolve(xhrLike || { skipped:true });
        return d.promise();
      } catch(e) {
        return { always: function(fn){ try{ fn(); }catch(_){} return this; }, done: function(fn){ try{ fn(); }catch(_){} return this; }, fail: function(){ return this; } };
      }
    }

    $.post = function(url, data, success, dataType){
      try {
        var u = String(url||'');
        if (u.indexOf('/pages/comande_api.php?action=create_draft_comanda') >= 0) {
          if (window.CASSA_DRAFT_MODE) {
            try {
              if (typeof window.cassaCreateDraftIfNeeded === 'function') {
                window.cassaCreateDraftIfNeeded((data && data.tipo) ? data.tipo : 'ritiro');
              }
            } catch(e) {}
            try { if (typeof success === 'function') success({ success:true, skipped:true }); } catch(e) {}
            return _resolvedJq({ success:true, skipped:true });
          }
        }
      } catch(e) {}
      return origPost.apply(this, arguments);
    };
  } catch(e) {}
})();

try {
  if (window.CASSA_DRAFT_MODE) {
    window.__CASSA_SKIP_LEGACY_DRAFT_FLOW = true;
  }
} catch(e) {}

try {
  if (window.jQuery && !window.__CASSA_FIX_SKIPPED_LOG_INSTALLED) {
    window.__CASSA_FIX_SKIPPED_LOG_INSTALLED = true;
    var origError = console.error;
    console.error = function(){
      try {
        if (arguments && arguments.length >= 2) {
          var msg = String(arguments[0]||'');
          var obj = arguments[1];
          if (msg.indexOf('[create_draft_comanda]') >= 0 && obj && obj.skipped === true) {
            return;
          }
        }
      } catch(e) {}
      return origError.apply(console, arguments);
    };
  }
} catch(e) {}

// ============================================================
// POPOLA FORM COMANDA IN MODIFICA
// ============================================================
window.populateComandaForEdit = function(comanda, prodotti) {
  console.log('[cassa.js] populateComandaForEdit', comanda.id);

  // 1. Mostra sezione
  $('#sezione-nuova-comanda').show();

  // 2. Tipo
  var tipo = comanda.tipo || 'ritiro';
  $('#comanda-tipo').val(tipo);
  var $btnTipo = $('#btn-toggle-tipo');
  if (tipo === 'consegna') {
    $btnTipo.attr('data-tipo', 'consegna').html('🚚').attr('title', 'Consegna');
    $('#group-orario-consegna').show();
  } else {
    $btnTipo.attr('data-tipo', 'ritiro').html('🏠').attr('title', 'Ritiro');
    $('#group-orario-consegna').hide();
  }

  // 3. Data e orario
  if (comanda.orario_ritiro) {
    $('#comanda-data').val(comanda.orario_ritiro.substr(0, 10));
    $('#comanda-orario').val(comanda.orario_ritiro.substr(11, 5));
  }
  if (comanda.orario_consegna) {
    $('#comanda-orario-cliente').val(comanda.orario_consegna.substr(11, 5));
  }

  // 4. Cliente
  if (comanda.cliente_id) {
    var clienteText = (comanda.cliente_nome || '') + ' ' + (comanda.cliente_cognome || '');
    var $select = $('#comanda-cliente');
    $select.empty();
    var option = new Option(clienteText.trim(), comanda.cliente_id, true, true);
    $select.append(option);
    if (typeof $select.select2 === 'function') {
      $select.trigger('change');
    }
    if (comanda.cliente_telefono) {
      $('#comanda-cliente-phone').text(comanda.cliente_telefono);
    }
    window.comandaCliente = {
      id: comanda.cliente_id,
      nome: comanda.cliente_nome || '',
      cognome: comanda.cliente_cognome || '',
      telefono: comanda.cliente_telefono || '',
      indirizzo: comanda.indirizzo || '',
      zona: comanda.zona || '',
      latitudine: comanda.latitudine || '',
      longitudine: comanda.longitudine || ''
    };
  } else {
    $('#comanda-cliente').val(null).trigger('change');
    $('#comanda-cliente-phone').text('');
    window.comandaCliente = null;
  }

  // 5. Note
  $('#comanda-note').val(comanda.note_comanda || comanda.note || '');

  // 6. ID comanda nel form (CRITICO per il submit!)
  $('#form-nuova-comanda').data('id', comanda.id).attr('data-id', comanda.id);

  // 7. Memorizza comanda originale per rollback annulla
  window._originalComandaForEdit = JSON.parse(JSON.stringify(comanda));

  // 8. Titolo
  var $cardHeader = $('#sezione-nuova-comanda .card-header');
  if ($cardHeader.length) {
    $cardHeader.text('Modifica Comanda #' + comanda.id);
  }

  // 9. Scroll
  setTimeout(function() {
    document.getElementById('sezione-nuova-comanda').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, 100);

  // 10. Disabilita auto-save draft in modifica
  window.CASSA_DRAFT_MODE = true;
  window._comandaDraftId = null;

  console.log('[cassa.js] populateComandaForEdit completato');
};