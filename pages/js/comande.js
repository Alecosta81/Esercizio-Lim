$(function(){

  var _comandeLoading = false;
  var _comandeAutoRefreshTimer = null;

  function showPopup(msg){
    try {
      console.log('[notify] ' + msg);
      // Toast custom (se presente elemento)
      var toast = document.getElementById('toast');
      if (toast) {
        toast.querySelector('.toast-body').textContent = msg;
        toast.style.display = 'block';
        setTimeout(function(){ toast.style.display = 'none'; }, 3000);
      }
    } catch(e) {}
  }

  function _fmtNumComma(n, decimals){
    try { var d = isFinite(decimals) ? decimals : 2; return (Number(n)||0).toFixed(d).replace('.', ','); } catch(e){ return String(n); }
  }

  function _getCurrentFilters(){
    try {
      return {
        stato: $('#filtro-stato').val(),
        tipo: $('#filtro-tipo').val(),
        cliente: $('#filtro-cliente').val()
      };
    } catch(e) { return {}; }
  }

  window.ORARI_PIZ = window.ORARI_PIZ || { cfg: {}, tempi: {}, categorieMap: {}, categorieUdmMap: {} };
  window.ORARI_FOC = window.ORARI_FOC || { cfg: {}, tempi: {}, categorieMap: {}, categorieUdmMap: {} };
  window.getOrariCtx = window.getOrariCtx || function(sector){
    var s = String(sector||'').toLowerCase();
    if (s === 'focacceria') return window.ORARI_FOC;
    return window.ORARI_PIZ;
  };

  var _pizCtx = window.getOrariCtx('pizzeria');
  _pizCtx.cfg = _pizCtx.cfg || {};
  $.get('/pages/comande_api.php?action=get_prod_cfg').done(function(resp){
    try {
      if (typeof resp === 'string') resp = JSON.parse(resp);
      if (resp && resp.success && resp.config) {
        _pizCtx.cfg = resp.config || {};
        _pizCtx.cfg._raw = resp.raw || {};
      }
    } catch(e) { }
  }).fail(function(){});


  function caricaComande(filtri) {
    if (_comandeLoading) return;
    _comandeLoading = true;
    filtri = filtri || {};
    var TODAY = (function(){ var d=new Date(); return d.getFullYear()+'-'+('0'+(d.getMonth()+1)).slice(-2)+'-'+('0'+d.getDate()).slice(-2); })();
    var reqComande = $.get('/pages/comande_api_slim.php?action=list_comande', filtri);
    var reqCassaState = $.get('/pages/settori_state_api.php?action=get&sector=cassa&date='+encodeURIComponent(TODAY));
    var reqFocState = $.get('/pages/settori_state_api.php?action=get&sector=focacceria_prep&date='+encodeURIComponent(TODAY));

    $.when(reqComande, reqCassaState, reqFocState).done(function(cr, srC, srF){
      var data = cr[0];
      var cassaState = {}; var focState = {};
      try { cassaState = (srC[0] || {}); } catch(e){}
      try { focState = (srF[0] || {}); } catch(e){}
      try { window._settoriState = window._settoriState || {}; window._settoriState.cassa = cassaState; window._settoriState.focacceria_prep = focState; } catch(e){}

      var arr = [];
      try {
        if (typeof data === 'string') data = JSON.parse(data);
        if (data && typeof data === 'object' && Array.isArray(data.rows)) {
          arr = data.rows;
        } else if (Array.isArray(data)) {
          arr = data;
        } else {
          arr = [];
        }
      } catch(e) { arr = []; }

      function parseUscitaDate(cc){
        try {
          var raw = cc.orario_ritiro || cc.orario_consegna || cc.predicted_delivery_at || '';
          if (!raw || String(raw).indexOf('0000-00-00')===0) return null;
          var parts = String(raw).split(' ');
          var datePart = parts[0]; var timePart = (parts[1]||'00:00:00').substr(0,8);
          var dParts = datePart.split('-'); if (dParts.length < 3) return null;
          var dt = new Date(Number(dParts[0]), Number(dParts[1])-1, Number(dParts[2]), Number(timePart.substr(0,2)), Number(timePart.substr(3,2)), 0);
          var today = new Date(); var todayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate());
          var diffDays = Math.floor((dt - todayStart)/(24*60*60*1000));
          return { dateObj: dt, diffDays: diffDays, timePart: timePart.substr(0,5) };
        } catch(e){ return null; }
      }

      var todayList = [];
      for (var i=0; i<arr.length; i++) {
        var c = arr[i];
        try {
          var _st = String(c.stato || c.state || '').toLowerCase();
          if (_st === 'annullata' || _st === 'cancellata' || _st === 'chiusa') continue;
        } catch(e) {}
        var p = parseUscitaDate(c);
        if (!p) continue;
        if (p.diffDays < 0) continue;
        if (p.diffDays === 0) todayList.push({comanda:c, date:p.dateObj});
        else continue;
      }

      function sortByUscita(list){
        list.sort(function(a,b){
          var dt = (a.date && b.date) ? (a.date - b.date) : 0; if (dt !== 0) return dt;
          var aDelivered = String(a.comanda && a.comanda.stato || '').toLowerCase() === 'consegnata';
          var bDelivered = String(b.comanda && b.comanda.stato || '').toLowerCase() === 'consegnata';
          if (aDelivered !== bDelivered) return aDelivered ? 1 : -1;
          var ida = parseInt(a.comanda && a.comanda.id, 10) || 0;
          var idb = parseInt(b.comanda && b.comanda.id, 10) || 0;
          return ida - idb;
        });
      }
      sortByUscita(todayList);
      var ordered = todayList.map(function(x){ return x.comanda; });

      var recalculatedMap = {};
      try {
        var lastEndSim = null;
        for (var ri=0; ri<ordered.length; ri++) {
          var cSim = ordered[ri];
          if (!cSim || !cSim.id) continue;
          var raw = cSim.orario_ritiro || cSim.orario_consegna || '';
          var dtAss = null;
          if (raw && raw.indexOf('0000-00-00') !== 0) {
            var p = String(raw).split(' ');
            var dp = p[0]; var tp = (p[1]||'00:00:00').substr(0,8);
            var dps = dp.split('-');
            if (dps.length>=3) {
              dtAss = new Date(Number(dps[0]), Number(dps[1])-1, Number(dps[2]), Number(tp.substr(0,2)), Number(tp.substr(3,2)), 0);
            }
          }

          var prodottiSim = [];
          try {
            if (typeof cSim.prodotti === 'string') prodottiSim = JSON.parse(cSim.prodotti||'[]');
            else if (Array.isArray(cSim.prodotti)) prodottiSim = cSim.prodotti;
            else if (cSim.prodotti && typeof cSim.prodotti === 'object') prodottiSim = cSim.prodotti;
          } catch(e){ prodottiSim = []; }

          var minSim = null;
          try {
            if (cSim.durata_min != null && isFinite(Number(cSim.durata_min))) minSim = Number(cSim.durata_min);
          } catch(e){ minSim = null; }
          if (minSim == null) {
            try {
              if (cSim.stima_produzione_min != null && isFinite(Number(cSim.stima_produzione_min))) minSim = Number(cSim.stima_produzione_min);
            } catch(e){ minSim = null; }
          }
          if (minSim == null) {
            try {
              if (typeof window.computeProductionEstimate === 'function') {
                var estSim = window.computeProductionEstimate(prodottiSim||[]);
                if (estSim && estSim.totalMinutes != null && isFinite(Number(estSim.totalMinutes))) minSim = Math.ceil(Number(estSim.totalMinutes));
              }
            } catch(e){ minSim = null; }
          }
          if (minSim == null || !isFinite(minSim)) minSim = 0;

          if (!dtAss) continue;
          var desiredEnd = dtAss;
          var startSim;
          if (!lastEndSim || (desiredEnd.getTime() - minSim*60000) >= lastEndSim.getTime()) {
            startSim = new Date(desiredEnd.getTime() - minSim*60000);
          } else {
            startSim = new Date(lastEndSim.getTime());
          }
          var endSim = new Date(startSim.getTime() + minSim*60000);
          lastEndSim = endSim;
          var hh = ('0'+endSim.getHours()).slice(-2);
          var mm = ('0'+endSim.getMinutes()).slice(-2);
          var rec = hh+':'+mm;
          try {
            var mu = String(raw).match(/\d{2}:\d{2}/);
            var assHHMM = mu && mu[0] ? mu[0] : null;
            if (assHHMM && assHHMM !== rec) recalculatedMap[String(cSim.id)] = rec;
          } catch(e){}
        }
      } catch(e){}

      // ============ CONFLITTI REALI (gate per "Slitta") ============
      // "Slitta" va mostrato SOLO se c'e' un conflitto effettivo:
      //  - Pizzeria: due comande condividono uno stesso condimento_slot (1 postazione).
      //  - Focacceria: la capienza forno (n_zone) viene superata da comande sovrapposte.
      var slittaConflictIds = {};
      try {
        var _metaOf = function(c){
          try { return (typeof c.forno_meta === 'string') ? JSON.parse(c.forno_meta || '{}') : (c.forno_meta || {}); }
          catch(e){ return {}; }
        };
        var _hhmm = function(v){ var m = String(v||'').match(/\d{2}:\d{2}/); return m ? m[0] : null; };
        var _toMin = function(hhmm){ if(!hhmm) return null; var p = hhmm.split(':'); return parseInt(p[0],10)*60 + parseInt(p[1],10); };

        // --- Pizzeria: sovrapposizione condimento_slots (prima assegnazione vince) ---
        var condOwner = {};
        for (var ci=0; ci<ordered.length; ci++) {
          var cc = ordered[ci]; if (!cc || !cc.id) continue;
          var mPiz = _metaOf(cc); var piz = mPiz.piz || mPiz.pizzeria;
          if (!piz || !Array.isArray(piz.condimento_slots) || !piz.condimento_slots.length) continue;
          var overlap = false;
          for (var si=0; si<piz.condimento_slots.length; si++) {
            var hh = _hhmm(piz.condimento_slots[si]); if (!hh) continue;
            if (condOwner[hh] != null && condOwner[hh] !== cc.id) { overlap = true; }
          }
          for (var si2=0; si2<piz.condimento_slots.length; si2++) {
            var hh2 = _hhmm(piz.condimento_slots[si2]); if (hh2 && condOwner[hh2] == null) condOwner[hh2] = cc.id;
          }
          if (overlap) slittaConflictIds[String(cc.id)] = true;
        }

        // --- Focacceria: capienza forno (n_zone) superata su minuti sovrapposti ---
        var zoneUse = {};
        for (var fi=0; fi<ordered.length; fi++) {
          var fc = ordered[fi]; if (!fc || !fc.id) continue;
          var mFoc = _metaOf(fc); var foc = mFoc.foc || mFoc.focacceria;
          if (!foc) continue;
          var zi = foc.forno_zone_info || {};
          var nZone = parseInt(zi.n_zone, 10); if (!isFinite(nZone) || nZone <= 0) nZone = 4;
          var zCap = parseFloat(zi.zone_capacity_kg); if (!isFinite(zCap) || zCap <= 0) zCap = 3;

          var zoneSlots = Array.isArray(zi.zone_slots) ? zi.zone_slots : [];
          var zonesUsed = zoneSlots.length;
          if (zonesUsed <= 0) {
            var kg = parseFloat(foc.quantita_totale || foc.prod_count || 0) || 0;
            zonesUsed = Math.max(1, Math.ceil(kg / zCap));
          }
          zonesUsed = Math.min(zonesUsed, nZone);

          var startM = _toMin(_hhmm(foc.forno_start));
          var endM = _toMin(_hhmm(foc.forno_end));
          if (startM == null) continue;
          if (endM == null || endM <= startM) endM = startM + 1;

          var exceeded = false;
          for (var mm = startM; mm < endM; mm++) {
            if ((zoneUse[mm] || 0) + zonesUsed > nZone) { exceeded = true; break; }
          }
          for (var mm2 = startM; mm2 < endM; mm2++) { zoneUse[mm2] = (zoneUse[mm2] || 0) + zonesUsed; }
          if (exceeded) slittaConflictIds[String(fc.id)] = true;
        }
      } catch(e){}

      // ============ RENDER COMPATTO ORIZZONTALE ============
      var cards = [];
      for (var idx=0; idx<ordered.length; idx++) {
        var comanda = ordered[idx];
        if (!comanda || !comanda.id) continue;

        var prodotti = [];
        try {
          if (typeof comanda.prodotti === 'string') prodotti = JSON.parse(comanda.prodotti || '[]');
          else if (Array.isArray(comanda.prodotti)) prodotti = comanda.prodotti;
          else if (comanda.prodotti && typeof comanda.prodotti === 'object') prodotti = comanda.prodotti;
          else prodotti = [];
        } catch(e) { prodotti = []; }

        // Stima rimossa - non serve mostrarla
        var stimaBadgeHtml = '';
        var ritardoCodaBadgeHtml = '';

        // Ritardo: calcolato dal forno_end reale (meta) vs orario selezionato
        // Mostrato solo se la comanda slitta a causa di forno occupato
        try {
          var _meta = (typeof comanda.forno_meta === 'string') ? JSON.parse(comanda.forno_meta || '{}') : (comanda.forno_meta || {});
          var _settore = _meta.piz || _meta.foc || _meta.pizzeria || _meta.focacceria || null;

          if (_settore && _settore.forno_end && (comanda.orario_ritiro || comanda.orario_consegna)) {
            var _fornoEndHHMM = String(_settore.forno_end).match(/\d{2}:\d{2}/);
            _fornoEndHHMM = _fornoEndHHMM ? _fornoEndHHMM[0] : null;

            var _assRaw = comanda.orario_ritiro || comanda.orario_consegna || '';
            var _assHHMM = String(_assRaw).match(/\d{2}:\d{2}/);
            _assHHMM = _assHHMM ? _assHHMM[0] : null;

            if (_fornoEndHHMM && _assHHMM && _fornoEndHHMM !== _assHHMM) {
              var _fH = parseInt(_fornoEndHHMM.split(':')[0],10), _fM = parseInt(_fornoEndHHMM.split(':')[1],10);
              var _aH = parseInt(_assHHMM.split(':')[0],10), _aM = parseInt(_assHHMM.split(':')[1],10);
              if (isFinite(_fH)&&isFinite(_fM)&&isFinite(_aH)&&isFinite(_aM)) {
                var _delta = (_fH*60+_fM) - (_aH*60+_aM);
                // Mostra "Slitta" solo se:
                // 1. La comanda e' stata modificata (modifiche.contatore > 0)
                // 2. Il ritardo e' > 3 min (non e' solo stagger zone normale)
                // Mostra "Slitta" solo se la comanda e' stata modificata (modificata=true)
                // e il ritardo e' > 3 min (non e' solo stagger zone normale)
                var _isModificata = ((_settore && _settore.modificata === true) || false);
                if (_delta > 3 && _isModificata) {
                  ritardoCodaBadgeHtml = '<span style="display:inline-block;padding:2px 8px;border-radius:10px;font-size:0.7rem;font-weight:600;background:#ffebee;color:#c62828;">Slitta: +'+_delta+' min (pronta '+_fornoEndHHMM+')</span>';
                }
              }
            }
          }
        } catch(e){}

        // ============ CARD COMPATTA ORIZZONTALE ============
        var parts = [];
        parts.push('<div class="comanda-row-compact" data-id="'+comanda.id+'">');

        // SEZIONE 1: ID + Tipo
        parts.push('<div class="comanda-col-id">');
        parts.push('<div class="comanda-id-num">#'+comanda.id+'</div>');
        parts.push('<span class="badge-tipo '+comanda.tipo+'">'+comanda.tipo+'</span>');
        // Badge MODIFICATA (controlla sia piz che foc)
        try {
          var _metaBadge = (typeof comanda.forno_meta === 'string') ? JSON.parse(comanda.forno_meta || '{}') : (comanda.forno_meta || {});
          var _isMod = false;
          if (_metaBadge.piz && _metaBadge.piz.modificata === true) _isMod = true;
          if (_metaBadge.foc && _metaBadge.foc.modificata === true) _isMod = true;
          if (_isMod) {
            parts.push('<span style="display:inline-block;padding:1px 5px;border-radius:6px;font-size:0.6rem;font-weight:700;background:#ff9800;color:#fff;margin-left:4px;cursor:help;" title="Comanda modificata">MOD</span>');
          }
        } catch(e){}
        parts.push('</div>');

        // SEZIONE 2: Orari
        parts.push('<div class="comanda-col-orari">');
        var uscitaStr = '';
        var cliTime = '';
        try {
          var rawUscita = comanda.orario_ritiro ? String(comanda.orario_ritiro) : null;
          if (rawUscita) {
            var mu = rawUscita.match(/\d{2}:\d{2}/);
            uscitaStr = mu && mu[0] ? mu[0] : rawUscita;
          }
          if (comanda.tipo === 'consegna') {
            var rawCliente = comanda.orario_consegna || comanda.predicted_delivery_at || null;
            if (rawCliente) {
              var mc = String(rawCliente).match(/\d{2}:\d{2}/);
              cliTime = mc && mc[0] ? mc[0] : rawCliente;
            }
          }
        } catch(e) {}

        if (uscitaStr) parts.push('<div class="orario-line"><span class="orario-label">Uscita</span><span class="orario-val">'+uscitaStr+'</span></div>');
        if (cliTime) parts.push('<div class="orario-line"><span class="orario-label">Cliente</span><span class="orario-val">'+cliTime+'</span></div>');
        // Mostra "Slitta" SOLO se c'e' un conflitto reale (condimento pizzeria o capienza forno focacceria)
        var recHHMM = (slittaConflictIds[String(comanda.id)] ? recalculatedMap[String(comanda.id)] : null) || null;
        if (recHHMM) parts.push('<div class="orario-line"><span class="orario-label">Slitta</span><span class="orario-val orario-slitta">'+recHHMM+'</span></div>');
        parts.push('</div>');

        // SEZIONE 3: Cliente
        parts.push('<div class="comanda-col-cliente">');
        var clienteNome = (comanda.cliente_nome || '') + ' ' + (comanda.cliente_cognome || '');
        parts.push('<div class="cliente-nome">'+(clienteNome.trim() || '<span style="color:#888;">Anonimo</span>')+'</div>');
        try {
          if (String(comanda.tipo||'') === 'consegna') {
            var zona = comanda.cliente_zona || '';
            var tel = comanda.cliente_cellulare || comanda.cliente_telefono || '';
            if (zona || tel) {
              parts.push('<div class="cliente-meta">');
              if (zona) parts.push('<span>📍 '+zona+'</span>');
              if (tel) parts.push('<span>📞 '+tel+'</span>');
              parts.push('</div>');
            }
          } else {
            var tel2 = comanda.cliente_telefono || comanda.cliente_cellulare || '';
            if (tel2) parts.push('<div class="cliente-meta"><span>📞 '+tel2+'</span></div>');
          }
        } catch(e){}
        parts.push('</div>');

        // SEZIONE 4: Prodotti
        parts.push('<div class="comanda-col-prodotti">');
        try {
          var groups = {};
          prodotti.forEach(function(p){
            var cat = p.categoria_nome || '';
            if (!cat) {
              var catId = p.categoria_id || p.categoria || '';
              if (catId && window.categorieMap && window.categorieMap[String(catId)]) {
                cat = window.categorieMap[String(catId)];
              } else {
                cat = String(catId) || '-';
              }
            }
            var q = Number(p.count || p.qta || p.quantita || p.quantity || 1) || 0;
            if (!groups[cat]) groups[cat] = { qty: 0, items: [] };
            groups[cat].qty += q;
            groups[cat].items.push(p);
          });

          Object.keys(groups).forEach(function(cat){
            var g = groups[cat];
            var catId = null;
            try {
              var first = (g.items && g.items[0]) || null;
              var cid = (first && (first.categoria_id != null ? first.categoria_id : first.categoria));
              if (cid != null && /^\d+$/.test(String(cid))) catId = String(cid);
            } catch(e){}
            var isKg = false;
            try { var info = (catId && window.categorieUdmMap) ? window.categorieUdmMap[catId] : null; var u = info && info.cat_udm ? String(info.cat_udm).toLowerCase() : ''; isKg = (u.indexOf('kg') >= 0); } catch(e){ isKg = false; }
            var displayQty;
            if (isKg) displayQty = _fmtNumComma(g.qty, 2);
            else displayQty = (Math.round(g.qty) == g.qty) ? String(Math.round(g.qty)) : _fmtNumComma(g.qty, 2);
            var payload = encodeURIComponent(JSON.stringify(g.items));
            parts.push('<span class="categoria-tag" data-prodotti="'+payload+'" data-cat="'+cat.replace(/"/g,'&quot;')+'">'+cat+' '+displayQty+'</span>');
          });
        } catch(e) { parts.push('-'); }

        if (stimaBadgeHtml) parts.push(stimaBadgeHtml);
        if (ritardoCodaBadgeHtml) parts.push(ritardoCodaBadgeHtml);
        parts.push('</div>');

        var totale = parseFloat(comanda.totale || comanda.prezzo_totale || 0);
        parts.push('<div class="comanda-totale">💰 € ' + totale.toFixed(2) + '</div>');

        // SEZIONE 5: Stato + Azioni
        parts.push('<div class="comanda-col-azioni">');
        var statoBadge = comanda.stato || comanda.state || 'attesa';
        var color = statoColor(statoBadge);
        parts.push('<span class="badge-stato '+color+'">'+statoBadge+'</span>');

        var rank = function(s){ var m={'aperta':0,'attesa':1,'presa':1,'condimento':2,'condita':3,'cottura':4,'pronta':5,'uscita':5,'consegnata':6}; var k=String(s||'').toLowerCase(); return (m[k]!=null?m[k]:-1); };
        var canDeliver = (rank(statoBadge) >= 5 && rank(statoBadge) < 6);
        var showAffida = false;
        if (String(comanda.tipo||'') === 'consegna') {
          var statoLower = String(statoBadge||'').toLowerCase();
          var noRider = !comanda.rider_num;
          if ((canDeliver && statoLower !== 'consegnata') || (noRider && statoLower !== 'consegnata')) showAffida = true;
        }

        parts.push('<div class="azione-btns" style="display:flex;gap:8px;flex-wrap:wrap;">');
        parts.push('<button class="btn btn-md btn-secondary modifica-comanda" data-id="'+comanda.id+'" title="Modifica" style="font-size:1.2rem;padding:8px 12px;">✏️</button>');
        var stampaIcon = (comanda.stampata == 1) ? '✅' : '🖨️';
        parts.push('<button class="btn btn-md btn-secondary btn-comanda-stampa" data-id="'+comanda.id+'" title="Stampa" style="font-size:1.2rem;padding:8px 12px;">'+stampaIcon+'</button>');
        parts.push('<button class="btn btn-md btn-secondary forza-orario" title="Forza ora" data-id="'+comanda.id+'" style="font-size:1.2rem;padding:8px 12px;">⏰</button>');
        if (showAffida) {
          parts.push('<button class="btn btn-md btn-success affida-rider" data-id="'+comanda.id+'" data-stato="in consegna" title="Affida al rider (In consegna)" style="font-size:1.2rem;padding:8px 12px;">🚴</button>');
        } else if (canDeliver) {
          parts.push('<button class="btn btn-md btn-success segna-consegnata" data-id="'+comanda.id+'" data-stato="consegnata" title="Consegnata" style="font-size:1.2rem;padding:8px 12px;">✓</button>');
        } else if (String(comanda.tipo||'') === 'ritiro') {
          parts.push('<button class="btn btn-md btn-success btn-comanda-ritirato" data-id="'+comanda.id+'" data-stato="ritirata" title="Ritirato" style="font-size:1.2rem;padding:8px 12px;">✓</button>');
        }
        parts.push('<button class="btn btn-md btn-outline-danger btn-comanda-annulla" data-id="'+comanda.id+'" title="Annulla" style="font-size:1.2rem;padding:8px 12px;">✕</button>');
        parts.push('</div>');

        if (String(comanda.tipo||'') === 'consegna' && comanda.rider_nome) {
          parts.push('<div class="rider-name">🚴 '+comanda.rider_nome+'</div>');
        }
        parts.push('</div>');

        parts.push('</div>');

        cards.push(parts.join(''));
      }

      var html = cards.join('');
      try {
        html = String(html || '');
        var firstTag = html.indexOf('<');
        if (firstTag > 0) html = html.slice(firstTag);
      } catch(e){}

      try {
        var $ct = $('#comande-table');
        var prevScroll = $ct.scrollTop();
        $ct.html(html);
        try { $ct.scrollTop(prevScroll); } catch(e){}
        try {
          $ct.find('.comanda-draft-highlight').removeClass('comanda-draft-highlight');
          if (window._comandaDraftId) {
            var $card = $ct.find('.comanda-row-compact[data-id="'+window._comandaDraftId+'"]').first();
            if ($card && $card.length) $card.addClass('comanda-draft-highlight');
          }
        } catch(e) {}
      } catch (e) {
        $('#comande-table').html(html);
      }
    }).always(function(){ _comandeLoading = false; });
  }

  function statoColor(stato) {
    var s = String(stato||'').toLowerCase();
    switch(s) {
      case 'aperta': return 'attesa';
      case 'attesa': return 'attesa';
      case 'presa': return 'preparazione';
      case 'condimento': return 'preparazione';
      case 'condita': return 'condita';
      case 'cottura': return 'cottura';
      case 'pronta': return 'pronta';
      case 'in consegna': return 'consegna';
      case 'consegnata': return 'consegnata';
      default: return 'attesa';
    }
  }

  try { window.caricaComande = caricaComande; } catch(e) {}
  caricaComande();

  try { if (_comandeAutoRefreshTimer) clearInterval(_comandeAutoRefreshTimer); } catch(e){}
  _comandeAutoRefreshTimer = setInterval(function(){
    try { caricaComande(_getCurrentFilters()); } catch(e){}
  }, 12000);

  $(window).on('beforeunload', function(){ try { clearInterval(_comandeAutoRefreshTimer); } catch(e){} });
  $(document).one('spa:navigate', function(){ try { clearInterval(_comandeAutoRefreshTimer); } catch(e){} });

  $(document).on('comande:refresh', function(){ caricaComande(); });

  var _comandeDataRefreshTimer = null;
  $(document).on('produzioneTempi:loaded fornoConfig:loaded prodConfig:loaded', function(){
    clearTimeout(_comandeDataRefreshTimer);
    _comandeDataRefreshTimer = setTimeout(function(){ try { caricaComande(); } catch(e) {} }, 120);
  });
  $(document).on('categorie:loaded', function(){ try { caricaComande(); } catch(e) {} });

  $(document).on('click', '.categoria-tag', function(e){
    var $el = $(this);
    var prodotti = [];
    try { prodotti = JSON.parse(decodeURIComponent($el.data('prodotti'))); } catch(e){ prodotti = []; }
    var cat = $el.data('cat') || '';
    var html = '<div style="min-width:220px;">';
    prodotti.forEach(function(p){
      var nome = p.nome || p.displayName || 'Prodotto';
      var q = Number(p.count || p.qta || p.quantita || p.quantity || 1) || 0;
      var mods = [];
      if (p.ingredienti_aggiunti && p.ingredienti_aggiunti.length) mods.push('+'+p.ingredienti_aggiunti.join(', '));
      if (p.ingredienti_rimossi && p.ingredienti_rimossi.length) mods.push('-'+p.ingredienti_rimossi.join(', '));
      html += '<div style="padding:6px 0;border-bottom:1px solid #eee;">';
      html += '<div><strong>'+nome+'</strong> <small style="color:#888;">x'+q+'</small></div>';
      if (mods.length) html += '<div style="color:#888;font-size:0.8rem;">'+mods.join(' ')+'</div>';
      html += '</div>';
    });
    html += '</div>';

    // Fallback popover custom
    try { $('.comande-popover-fallback').remove(); } catch(e) {}
    var rect = $el[0].getBoundingClientRect();
    var $fb = $('<div class="comande-popover-fallback" style="position:absolute;z-index:1060;background:#fff;border:1px solid #ddd;border-radius:8px;padding:12px;box-shadow:0 4px 12px rgba(0,0,0,0.15);max-width:320px;">'+html+'</div>');
    $('body').append($fb);
    $fb.css({ top: (rect.bottom + window.scrollY + 6)+'px', left: (rect.left + window.scrollX)+'px' });
    setTimeout(function(){ $fb.remove(); }, 6000);
  });

  $(document).off('click.modificaComanda').on('click.modificaComanda', '.modifica-comanda', function(){
    var id = $(this).data('id');
    if (!id) return;
    $.get('/pages/comande_api.php?action=get_comanda&id='+id, function(resp){
      var c = resp;
      if (resp && resp.success && resp.comanda) c = resp.comanda;
      if (!c || !c.id) { console.error('Comanda non trovata'); return; }

      $('#sezione-nuova-comanda').show()[0].scrollIntoView({behavior:'smooth'});
      if (c.orario_ritiro) {
        $('#comanda-data').val(c.orario_ritiro.substr(0,10));
        $('#comanda-orario').val(c.orario_ritiro.substr(11,5));
      }
      if (c.orario_consegna) $('#comanda-orario-cliente').val(c.orario_consegna.substr(11,5));

      var tipo = c.tipo || 'ritiro';
      $('#comanda-tipo').val(tipo);
      var $btnTipo = $('#btn-toggle-tipo');
      if (tipo === 'consegna') {
        $btnTipo.attr('data-tipo', 'consegna').html('🚚').attr('title', 'Consegna');
        $('#group-orario-consegna').show();
      } else {
        $btnTipo.attr('data-tipo', 'ritiro').html('🏠').attr('title', 'Ritiro');
        $('#group-orario-consegna').hide();
      }
      $('#comanda-tipo').trigger('change');

      if (c.cliente_id) {
        var clienteText = (c.cliente_nome || '') + ' ' + (c.cliente_cognome || '');
        var $select = $('#comanda-cliente');
        $select.empty();
        var option = new Option(clienteText.trim(), c.cliente_id, true, true);
        $select.append(option);
        if (c.cliente_telefono) $('#comanda-cliente-phone').text(c.cliente_telefono);
        window.comandaCliente = {
          id: c.cliente_id, nome: c.cliente_nome || '', cognome: c.cliente_cognome || '',
          telefono: c.cliente_telefono || '', indirizzo: c.indirizzo || '', zona: c.zona || '',
          latitudine: c.latitudine || '', longitudine: c.longitudine || ''
        };
      }
      $('#comanda-note').val(c.note_comanda || '');
      $('#form-nuova-comanda').data('id', c.id).attr('data-id', c.id);
      $('#form-title').text('Modifica Comanda #' + c.id);

      var prodotti = [];
      try { if (typeof c.prodotti === 'string') prodotti = JSON.parse(c.prodotti || '[]'); else if (Array.isArray(c.prodotti)) prodotti = c.prodotti; } catch(e) {}
      if (typeof window.caricaProdotti === 'function') window.caricaProdotti();
      $(document).trigger('comanda:edit', [c.id, prodotti, c]);
      if (typeof window.populateComandaForEdit === 'function') {
        window.populateComandaForEdit(c, prodotti);
      } else {
        console.error('[comande.js] populateComandaForEdit non disponibile');
      }
    }, 'json');
  });

  $(document).off('click.comandeConsegnata').on('click.comandeConsegnata', '.segna-consegnata', function(){
    var id = $(this).data('id');
    if (!id) return;
    var $btn = $(this);
    $btn.prop('disabled', true);
    $.post('/pages/comande_api_slim.php?action=update_stato', { id: id, stato: 'consegnata' }, function(resp){
      try { if (resp && resp.success) showPopup('Comanda consegnata'); else showPopup('Errore: ' + (resp.error || 'Fallita')); } catch(e){}
      try { $(document).trigger('comande:refresh'); } catch(e){}
    }, 'json').always(function(){ $btn.prop('disabled', false); });
  });

  $(document).off('click.affidaRider').on('click.affidaRider', '.affida-rider', function(){
    var id = $(this).data('id');
    if (!id) return;
    showPopup('Assegno rider...');
    $.post('/pages/comande_api_slim.php?action=update_stato', { id: id, stato: 'in consegna' }, function(resp){
      try { if (resp && resp.success) showPopup('Comanda in consegna'); else showPopup('Errore: ' + (resp.error || 'Fallita')); } catch(e){}
      try { $(document).trigger('comande:refresh'); } catch(e){}
    }, 'json');
  });

  $(document).off('click.forzaOrario').on('click.forzaOrario', '.forza-orario', function(){
    var id = $(this).data('id');
    var $btn = $(this);
    if (!id) return;
    $btn.prop('disabled', true);
    $.get('/pages/comande_api.php?action=get_comanda&id='+id, function(c){
      var prodotti = [];
      try { if (typeof c.prodotti==='string') prodotti = JSON.parse(c.prodotti||'[]'); else if (Array.isArray(c.prodotti)) prodotti = c.prodotti; else if (c.prodotti && typeof c.prodotti==='object') prodotti = c.prodotti; } catch(e){ prodotti = []; }
      var stima = 0;
      try {
        var persisted = (c && c.stima_produzione_min != null) ? Number(c.stima_produzione_min) : 0;
        var recomputed = 0;
        if (typeof window.computeProductionEstimate === 'function') {
          var est = window.computeProductionEstimate(prodotti||[]);
          recomputed = Math.ceil((est && est.totalMinutes) ? est.totalMinutes : 0);
        }
        stima = Math.max(Number(persisted)||0, Number(recomputed)||0);
      } catch(e) { stima = 0; }
      if (!stima || stima < 1) stima = 1;

      $.post('/pages/comande_api.php?action=force_now_schedule', { id: id, stima: stima }, function(resp){
        try { $(document).trigger('comande:refresh'); } catch(e){}
        try { if (resp && resp.new_end) alert('Comanda #' + id + ' forzata. Nuovo fine: ' + resp.new_end); } catch(e){}
      }, 'json').fail(function(){ alert('Errore nel forzare la comanda.'); }).always(function(){ $btn.prop('disabled', false); });
    }, 'json').fail(function(){ $btn.prop('disabled', false); });
  });

  $('#filtro-stato, #filtro-tipo').on('change', function(){
    caricaComande({ stato: $('#filtro-stato').val(), tipo: $('#filtro-tipo').val(), cliente: $('#filtro-cliente').val() });
  });
  var filtroTimeout;
  $('#filtro-cliente').on('input', function(){
    clearTimeout(filtroTimeout);
    filtroTimeout = setTimeout(function(){
      caricaComande({ stato: $('#filtro-stato').val(), tipo: $('#filtro-tipo').val(), cliente: $('#filtro-cliente').val() });
    }, 300);
  });

  $(document).off('change.riderSelect').on('change.riderSelect', '.rider-select', function(){
    var id = $(this).data('id');
    var riderUserId = $(this).val();
    if (!id) return;
    $.post('/pages/comande_api.php?action=assign_rider', { id: id, rider_num: riderUserId }, function(resp){
      try { $(document).trigger('comande:refresh'); } catch(e){}
    }, 'json');
  });
});

(function(){
  function getSelectedConsegneIds(){
    var ids = [];
    $('.comanda-row-compact .select-comanda:checked').each(function(){ var id=$(this).closest('.comanda-row-compact').data('id'); if(id) ids.push(id); });
    return ids;
  }
  $(document).on('comande:rendered', function(){
    var bar = $('#comande-bulk-bar');
    if (!bar.length) {
      $('#comande-list').before('<div id="comande-bulk-bar" style="margin-bottom:8px;"><button class="btn btn-sm btn-secondary" id="btn-pair-same-zone">🔗 Accoppia stessa zona</button></div>');
    }
  });
  $(document).off('click.pairSameZone').on('click.pairSameZone', '#btn-pair-same-zone', function(){
    var ids = getSelectedConsegneIds();
    if (ids.length!==2) { showPopup('Seleziona esattamente 2 consegne'); return; }
    $.post('/pages/comande_api.php?action=pair_same_zone', { id1: ids[0], id2: ids[1] }, function(resp){
      if (resp && resp.success) { showPopup('Accoppiate nella zona '+(resp.zone||'')); $(document).trigger('comande:refresh'); }
      else { showPopup('Pairing fallito'); }
    }, 'json');
  });

    // Stampa comanda — invio diretto a stampante termica (no anteprima, no iframe)
  $(document).on('click', '.btn-comanda-stampa', function(e){
    e.preventDefault();
    var $btn = $(this);
    var id = $btn.data('id');

    // Disabilita bottone durante la stampa
    $btn.prop('disabled', true).html('⏳');

    // 1. Segna come stampata
    $.post('/pages/stampa_comanda.php?action=segna_stampata', { id: id }, function(resp){
      console.log('[stampa] segna_stampata:', resp);

      // 2. Stampa diretta sulla termica
      $.post('/pages/stampa_comanda.php?action=stampa_termica', { 
        id: id, 
        printer: 'cassa'  // o 'cucina', 'focacceria'
      }, function(resp2){
        console.log('[stampa] termica:', resp2);
        
        if (resp2 && resp2.success) {
          $btn.html('✅').attr('title', 'Stampata').prop('disabled', false);
          showPopup('Stampata su ' + (resp2.printer || 'stampante'));
        } else {
          $btn.html('❌').attr('title', 'Errore stampa').prop('disabled', false);
          showPopup('Errore stampa: ' + (resp2.error || 'Sconosciuto'));
          // Fallback: apri anteprima se la stampante fallisce
          apriAnteprimaStampa(id);
        }
      }, 'json').fail(function(xhr, status, err){
        console.error('[stampa] Errore termica:', status, err);
        $btn.html('❌').prop('disabled', false);
        showPopup('Stampante non raggiungibile');
        apriAnteprimaStampa(id);
      });

    }, 'json').fail(function(){
      $btn.html('🖨️').prop('disabled', false);
      showPopup('Errore rete');
    });
  });

  // Fallback anteprima (se la stampante termica fallisce)
  function apriAnteprimaStampa(id) {
    $.post('/pages/stampa_comanda.php?action=get_comanda_stampa', { id: id }, function(resp){
      if (!resp || !resp.success || !resp.comanda) {
        showPopup('Errore caricamento anteprima');
        return;
      }
      var c = resp.comanda;
      
      var iframe = document.getElementById('printFrameThermal');
      if (!iframe) {
        iframe = document.createElement('iframe');
        iframe.id = 'printFrameThermal';
        iframe.style.cssText = 'position:fixed;left:-10000px;top:-10000px;width:1px;height:1px;opacity:0;pointer-events:none;z-index:-1;';
        document.body.appendChild(iframe);
      }
      
      var doc = iframe.contentWindow.document;
      doc.open(); doc.close();
      
      setTimeout(function(){
        doc.open();
        var html = '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Comanda #' + c.id + '</title>';
        html += '<style>';
        html += '@media print { @page { margin: 0; size: 80mm auto; } body { margin: 0; padding: 0; } }';
        html += '* { box-sizing: border-box; }';
        html += 'body { font-family: "Courier New", "Consolas", monospace; width: 320px; margin: 0; padding: 6px 8px; font-size: 13px; line-height: 1.35; color: #000; background: #fff; }';
        html += '.header-line { font-size: 15px; font-weight: bold; margin: 0 0 4px 0; }';
        html += '.prod-line { margin: 1px 0; padding-left: 8px; }';
        html += '.sep { border-top: 1px dashed #000; margin: 6px 0; }';
        html += '.cliente { font-size: 14px; font-weight: bold; margin: 4px 0; }';
        html += '.tipo { font-size: 13px; font-weight: bold; margin: 2px 0; }';
        html += '.info-line { margin: 1px 0; }';
        html += '.totale { font-size: 15px; font-weight: bold; margin-top: 8px; border-top: 2px solid #000; padding-top: 4px; text-align: right; }';
        html += '</style></head><body>';
        
        html += '<div class="header-line">' + (c.header || 'Comanda') + '</div>';
        if (Array.isArray(c.prodotti)) {
          c.prodotti.forEach(function(p){
            var line = '- ' + (p.quantita || 1) + ' ' + (p.nome || 'Prodotto');
            if (p.varianti && p.varianti.length) line += ' (' + p.varianti.join(', ') + ')';
            if (p.note) line += ' [' + p.note + ']';
            html += '<div class="prod-line">' + line + '</div>';
          });
        }
        html += '<div class="sep"></div>';
        html += '<div class="cliente">' + (c.cliente_nome || '') + '</div>';
        html += '<div class="tipo">' + (c.tipo || 'RITIRO') + '</div>';
        if (c.orario_formattato) html += '<div class="info-line">USCITA: ' + c.orario_formattato + '</div>';
        if (c.telefono) html += '<div class="info-line">tel. ' + c.telefono + '</div>';
        if (c.indirizzo) html += '<div class="info-line">' + c.indirizzo + '</div>';
        if (c.note) html += '<div class="info-line" style="font-style:italic;margin-top:4px;">Note: ' + c.note + '</div>';
        html += '<div class="totale">TOTALE: € ' + (parseFloat(c.totale) || 0).toFixed(2) + '</div>';
        html += '</body></html>';
        
        doc.write(html);
        doc.close();
        setTimeout(function(){
          try {
            iframe.contentWindow.focus();
            iframe.contentWindow.print();
          } catch(err) {
            console.error('[stampa fallback] Errore:', err);
          }
        }, 300);
      }, 50);
    }, 'json');
  }

  // Handler unificato per TUTTI i cambi stato (ritirata, in consegna, consegnata, annullata)
  $(document).off('click', '.btn-comanda-annulla').off('click', '[data-stato]')
    .on('click', '[data-stato], .btn-comanda-annulla', function(e){
      e.preventDefault();
      e.stopImmediatePropagation();

      var $btn = $(this);
      var id = $btn.data('id');
      if (!id) return;

      var stato = $btn.data('stato') || ($btn.hasClass('btn-comanda-annulla') ? 'annullata' : null);
      if (!stato) return;

      if (stato === 'annullata') {
        showPopup('Annullamento comanda #' + id);
      }

      $.post('/pages/comande_api_slim.php?action=update_stato', { id: id, stato: stato }, function(resp){
        if (resp && resp.success) {
          showPopup('Comanda #' + id + ' → ' + stato);
          if (stato === 'annullata') {
            $btn.closest('.comanda-row-compact').fadeOut(300, function(){ $(this).remove(); });
          } else {
            $btn.remove();
            if (stato === 'in consegna') {
              $btn.closest('.comanda-row-compact').find('.rider-name').remove();
            }
          }
        } else {
          showPopup('Errore: ' + (resp.error || 'Fallita'));
        }
      }, 'json').fail(function(){
        showPopup('Errore di rete');
      });
    });
})();