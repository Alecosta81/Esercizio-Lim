(function(window){
    'use strict';

    function _log(label, data) {
      try { console.log('[cassa_orari.controller] ' + label, data || ''); } catch(e) {}
    }

    window._tempiProduzione = window._tempiProduzione || null;
    window._fornoConfig = window._fornoConfig || null;
    window._prodConfig = window._prodConfig || null;
    window._consegneFornoMap = window._consegneFornoMap || null;
    window._consegneFornoResponse = window._consegneFornoResponse || null;

    function _loadProductionData() {
        if (window._tempiProduzione && window._fornoConfig && window._prodConfig) return Promise.resolve();
        return Promise.all([
            fetch('/pages/produzione_api.php?action=list_tempi').then(r => r.json()).catch(() => null),
            fetch('/data/forno_config.json').then(r => r.json()).catch(() => null),
            fetch('/data/prod_config.json').then(r => r.json()).catch(() => null)
        ]).then(([tempi, forno, prod]) => {
            if (tempi) {
                if (tempi.data && typeof tempi.data === 'object') {
                    window._tempiProduzione = tempi.data;
                } else if (Array.isArray(tempi)) {
                    var tempiMap = {};
                    tempi.forEach(function(row) {
                        var catId = String(row.categoria_id || row.categoria);
                        if (!catId) return;
                        if (!tempiMap[catId]) {
                            tempiMap[catId] = {
                                categoria: {
                                    id: row.categoria_id,
                                    categoria: row.categoria,
                                    cat_udm: row.cat_udm,
                                    mis_cat: row.mis_cat || '1',
                                    step_cat: row.step_cat || '1',
                                    settori: '[' + (row.settore_id || '2') + ']'
                                },
                                tempi: []
                            };
                        }
                        tempiMap[catId].tempi.push({
                            id: row.id,
                            settore: row.settore_id,
                            settore_nome: row.settore,
                            fase: row.fase_id,
                            fase_nome: row.nome_fase,
                            tempo_minuti: parseInt(row.tempo_minuti) || 0,
                            batch_size: parseFloat(row.batch_size) || 1,
                            intervallo_batch: parseInt(row.intervallo_batch) || 0
                        });
                    });
                    window._tempiProduzione = tempiMap;
                }
            }
            if (forno) window._fornoConfig = forno;
            if (prod) window._prodConfig = prod;
        }).catch(err => {
            try { console.error('[cassa_orari.controller] errore caricamento tempi', err); } catch(e) {}
        });
    }

    function _calculateKgEquivalent(prodotti, equivalenze) {
        try {
            var totaleKg = 0;
            var byName = equivalenze && equivalenze.by_name ? equivalenze.by_name : {};
            prodotti.forEach(function(p) {
                var nome = String(p.categoria_nome || p.nome || '').trim();
                var count = parseFloat(p.count || p.quantita || 1) || 1;
                var kg = 0;
                var found = false;
                Object.keys(byName).forEach(function(eqName) {
                    if (found) return;
                    if (nome.toLowerCase().indexOf(eqName.toLowerCase()) >= 0 || 
                        eqName.toLowerCase().indexOf(nome.toLowerCase()) >= 0) {
                        var eq = byName[eqName];
                        if (eq.kg_only) { kg = count; }
                        else if (eq.kg_per_pezzo) { kg = count * parseFloat(eq.kg_per_pezzo); }
                        else if (eq.pezzi_per_kg) { kg = count / parseFloat(eq.pezzi_per_kg); }
                        found = true;
                    }
                });
                if (!found) {
                    var catNome = String(p.categoria_nome || '').toLowerCase();
                    if (catNome.indexOf('focaccia') >= 0) { 
                      // >>> CORREZIONE: focaccia usa quantita (kg) non count (pezzi) <<<
                      kg = parseFloat(p.quantita || p.count || 1) || 1; 
                    }
                    else if (catNome.indexOf('panpizza') >= 0 || catNome.indexOf('pan pizza') >= 0) { kg = count * 0.2; }
                    else if (catNome.indexOf('schiacciata') >= 0) { kg = count * 0.5; }
                }
                totaleKg += kg;
            });
            return totaleKg;
        } catch(e) { return 0; }
    }

    function _calculateFornoZones(kgTotali, fornoConfig) {
        try {
            var zones = fornoConfig && fornoConfig.forno_zones ? fornoConfig.forno_zones : {};
            var zoneCapacity = zones.zone_capacity_kg || 3;
            var nZone = zones.n_zone || 4;
            var staggerMin = zones.zone_stagger_min || 1;
            var zoneNecessarie = Math.ceil(kgTotali / zoneCapacity);
            zoneNecessarie = Math.min(zoneNecessarie, nZone);
            var staggerTotale = 0;
            if (zoneNecessarie > 1) { staggerTotale = (zoneNecessarie - 1) * staggerMin; }
            return { kgTotali: kgTotali, zoneCapacity: zoneCapacity, zoneNecessarie: zoneNecessarie, staggerTotale: staggerTotale, nZone: nZone };
        } catch(e) { return { kgTotali: kgTotali, zoneCapacity: 3, zoneNecessarie: 1, staggerTotale: 0, nZone: 4 }; }
    }

    // Copia di _calcolaKgTotali da cassa_orari.ui.js (per buildRiderSlots)
    function _calcolaKgTotali(prodotti) {
      var kgTot = 0;
      if (!Array.isArray(prodotti)) return 0;
      prodotti.forEach(function(p) {
        var count = parseFloat(p.count || p.quantita || 1) || 1;
        var catNome = String(p.categoria_nome || '').toLowerCase();
        var nome = String(p.nome || '').toLowerCase();
        if (catNome.indexOf('focaccia') >= 0) {
          // >>> CORREZIONE: focaccia usa quantita (kg) non count (pezzi) <<<
          kgTot += parseFloat(p.quantita || p.count || 1) || 1;
        } else if (catNome.indexOf('panpizza') >= 0 || nome.indexOf('panpizza') >= 0) {
          kgTot += count * 0.2;
        } else if (catNome.indexOf('schiacciata') >= 0) {
          kgTot += count * 0.5;
        } else if (p.cat_udm === 'kg') {
          kgTot += count;
        }
      });
      return kgTot;
    }

    function _calculateRealProductionTimes(prodotti, comp) {
        try {
            if (!window._tempiProduzione || !Array.isArray(prodotti)) return null;
            var tempi = window._tempiProduzione;
            var config = window._prodConfig || {};
            var fornoConfig = window._fornoConfig || {};
            var equivalenze = fornoConfig.forno_zones && fornoConfig.forno_zones.equivalenze ? fornoConfig.forno_zones.equivalenze : {};
            var condimentoMin = 0, cotturaMin = 0, zoneInfo = null;
            var byCat = {};
            prodotti.forEach(function(p) {
                var catId = String(p.categoria || p.id_categoria || '');
                if (!catId) return;
                if (!byCat[catId]) byCat[catId] = { count: 0, prodotti: [], isFocacceria: false };
                byCat[catId].count += Math.round(parseFloat(p.count || p.quantita || 1) || 1);
                byCat[catId].prodotti.push(p);
            });
            Object.keys(byCat).forEach(function(catId) {
                var catData = tempi[catId];
                if (!catData || !catData.tempi) return;
                var count = byCat[catId].count;
                var catInfo = catData.categoria || {};
                var isPizzeria = (catInfo.settori || '').indexOf('2') >= 0;
                var isFocacceria = (catInfo.settori || '').indexOf('3') >= 0;
                var catUdm = (catInfo.cat_udm || '').toLowerCase();
                var isKg = catUdm.indexOf('kg') >= 0;
                var steps = 1, kgTotali = 0;
                if (isFocacceria && isKg) {
                    kgTotali = _calculateKgEquivalent(byCat[catId].prodotti, equivalenze);
                    zoneInfo = _calculateFornoZones(kgTotali, fornoConfig);
                    var stepKg = config.focacceria_step_kg || 0.5;
                    steps = Math.ceil(kgTotali / stepKg);
                } else if (isPizzeria) {
                    var batchSize = config.pizzeria_batch_size || 3;
                    steps = Math.ceil(count / batchSize);
                }
                catData.tempi.forEach(function(t) {
                    var fase = parseInt(t.fase, 10);
                    var tempo = parseFloat(t.tempo_minuti) || 0;
                    var batchSize = parseInt(t.batch_size, 10) || 1;
                    var intervallo = parseFloat(t.intervallo_batch) || 0;
                    if (tempo <= 0) return;
                    var faseTotale = 0;
                    if (isPizzeria) {
                        if (fase === 1 || fase === 2) { faseTotale = tempo * count; }
                        else if (fase === 4) { var batches = Math.ceil(count / batchSize); faseTotale = (tempo * batches) + (intervallo * Math.max(0, batches - 1)); }
                    } else if (isFocacceria) {
                        if (fase === 1 || fase === 2) { faseTotale = (tempo * steps) + (intervallo * Math.max(0, steps - 1)); }
                        else if (fase === 4) { var cotturaBase = (tempo * steps) + (intervallo * Math.max(0, steps - 1)); if (zoneInfo && zoneInfo.staggerTotale > 0) { cotturaBase += zoneInfo.staggerTotale; } faseTotale = cotturaBase; }
                    }
                    if (fase === 1 || fase === 2) { condimentoMin += faseTotale; }
                    else if (fase === 4) { cotturaMin += faseTotale; }
                });
            });
            var totaleMin = condimentoMin + cotturaMin;
            var buffer = parseFloat(config.buffer_logistico) || 0;
            if (buffer > 0) totaleMin += buffer;
            return { condimento_min: condimentoMin, cottura_min: cotturaMin, totale_min: totaleMin, buffer: buffer, steps: steps, zone_info: zoneInfo };
        } catch(e) { return null; }
    }

    // Sposta un orario "HH:mm" (o "HH:mm:ss") di N minuti, mantenendo il formato HH:mm.
    function _shiftHhmm(hhmm, minutes){
      try {
        var m = String(hhmm || '').match(/(\d{1,2}):(\d{2})/);
        if (!m) return hhmm;
        var tot = (parseInt(m[1],10) * 60 + parseInt(m[2],10)) + (parseInt(minutes,10) || 0);
        tot = ((tot % 1440) + 1440) % 1440;
        var hh = Math.floor(tot / 60), mm = tot % 60;
        return (hh < 10 ? '0'+hh : ''+hh) + ':' + (mm < 10 ? '0'+mm : ''+mm);
      } catch(e) { return hhmm; }
    }

    // Focaccia splittata su piu' zone: l'orario di ritiro effettivo e' lo slot
    // dell'ULTIMA zona occupata = orario_zona + (zone_necessarie - 1) minuti.
    // Nessun cook_time aggiunto: lo slot selezionato/splittato e' definitivo.
    function _focRitiroFromZoneSplit(info){
      var base = info && info.orario_zona;
      if (!base) return base;
      var zoneNec = parseInt(info.zone_necessarie, 10);
      if (!isFinite(zoneNec) || zoneNec <= 1) return base;
      return _shiftHhmm(base, zoneNec - 1);
    }

    function _normalizeComp(comp){
      comp = String(comp || '').toLowerCase().trim();
      if (comp === 'focacceria') return 'focacceria';
      return 'pizzeria';
    }

    function _getFormContext(){
      var day = document.getElementById('comanda-data') ? document.getElementById('comanda-data').value : null;
      var tipo = document.getElementById('comanda-tipo') ? (document.getElementById('comanda-tipo').value || 'ritiro') : 'ritiro';
      var prodotti = [];
      try {
        if (Array.isArray(window.prodottiSelezionati) && window.prodottiSelezionati.length) prodotti = window.prodottiSelezionati;
        else if (Array.isArray(window.comandaProdottiSelezionati) && window.comandaProdottiSelezionati.length) prodotti = window.comandaProdottiSelezionati;
        else if (typeof window.getProdottiSelezionati === 'function') prodotti = window.getProdottiSelezionati() || [];
      } catch(e) {}
      var qta = null;
      try {
        if (typeof window.getQuantitaTotale === 'function') qta = window.getQuantitaTotale();
        else if (typeof window.quantita_totale !== 'undefined') qta = window.quantita_totale;
      } catch(e) {}
      return { day: day, tipo: tipo, prodotti: prodotti, quantita_totale: qta };
    }

    function _mapToUiFormat(map){
      if (!map || typeof map !== 'object') return {};
      var out = {};
      Object.keys(map).forEach(function(k){
        var v = map[k];
        if (!v || typeof v !== 'object') { out[k] = { available: false }; return; }
        if (typeof v.available === 'boolean') { out[k] = Object.assign({}, v); return; }
        if (typeof v.free === 'boolean' || typeof v.pickable === 'boolean') { out[k] = Object.assign({}, v, { available: !!(v.pickable ?? v.free) }); return; }
        var isFull = false;
        try {
          if (v.full === true || v.busy === true || v.blocked === true) isFull = true;
          var st = String(v.state || '').toLowerCase();
          if (st === 'busy' || st === 'full' || st === 'blocked' || st === 'occupied') isFull = true;
        } catch(e) {}
        out[k] = Object.assign({}, v, { available: !isFull });
      });
      return out;
    }

    function _ensureMinStima(ctx, res){
      try {
        if (ctx && (ctx.prodotti && ctx.prodotti.length)) return;
        var nm = res && res.need_minutes != null ? Number(res.need_minutes) : 1;
        if (!isFinite(nm) || nm < 1) nm = 1;
        ctx.stima_produzione_min = nm;
      } catch(e) {}
    }

    function _saveMetaToComanda(res, comp){
      try {
        if (!res || typeof res !== 'object') return;
        comp = _normalizeComp(comp);
        if (!window._comandaMeta) window._comandaMeta = {};
        if (comp === 'pizzeria' && res.metaPiz) { window._comandaMeta.pizzeria = res.metaPiz; }
        if (comp === 'focacceria' && res.metaFoc) { window._comandaMeta.focacceria = res.metaFoc; }
        if (res.composition) window._comandaMeta.composition = res.composition;
        if (res.need_minutes != null) window._comandaMeta.need_minutes = res.need_minutes;
        if (res.day) window._comandaMeta.day = res.day;
        if (res.forno_open) window._comandaMeta.forno_open = res.forno_open;
      } catch(e) {}
    }

    function _detectSector(prodotti) {
      prodotti = prodotti || [];
      if (!Array.isArray(prodotti) || prodotti.length === 0) { return 'pizzeria'; }
      var hasFocacceria = false, hasPizzeria = false;
      prodotti.forEach(function(p) {
        var catNome = String(p.categoria_nome || p.nome || '').toLowerCase();
        var udm = String(p.udm || p.unita_misura || '').toLowerCase();
        if (catNome.indexOf('focaccia') >= 0 || catNome.indexOf('schiacciata') >= 0 || catNome.indexOf('panpizza') >= 0 || catNome.indexOf('pan pizza') >= 0 || udm.indexOf('kg') >= 0) { hasFocacceria = true; }
        else if (catNome.indexOf('pizza') >= 0 || catNome.indexOf('calzone') >= 0 || udm.indexOf('pz') >= 0 || udm.indexOf('pezzo') >= 0) { hasPizzeria = true; }
      });
      if (hasFocacceria && hasPizzeria) return 'combined';
      if (hasFocacceria) return 'focacceria';
      if (hasPizzeria) return 'pizzeria';
      return 'pizzeria';
    }

    function _getNeedMinutes(prodotti, comp) {
      try {
        var realTimes = _calculateRealProductionTimes(prodotti, comp);
        if (realTimes && realTimes.totale_min > 0) {
          return realTimes.totale_min;
        }
        if (comp === 'focacceria') {
          var kgTot = 0;
          prodotti.forEach(function(p) {
            var count = Math.round(parseFloat(p.count || p.quantita || 1) || 1); // ARROTONDA
            var catNome = String(p.categoria_nome || '').toLowerCase();
            if (catNome.indexOf('focaccia') >= 0) kgTot += count;
            else if (catNome.indexOf('panpizza') >= 0 || catNome.indexOf('pan pizza') >= 0) kgTot += count * 0.2;
            else if (catNome.indexOf('schiacciata') >= 0) kgTot += count * 0.5;
          });
          var stepKg = 0.5;
          var steps = Math.ceil(kgTot / stepKg);
          return steps * 1 + 10;
        } else {
          // >>> CORREZIONE: arrotonda il numero di pizze
          var numPizze = Math.round(prodotti.reduce(function(acc, p) { 
            return acc + (parseFloat(p.count || p.quantita || 1) || 1); 
          }, 0));
          return Math.max(1, numPizze) + Math.max(1, Math.ceil(numPizze / 3)) + 1;
        }
      } catch(e) { return 5; }
    }

    async function openPicker(comp){
      comp = _normalizeComp(comp);
      await _loadProductionData();
      try { console.log('[cassa_orari.controller] openPicker start', { comp: comp, tipo: _getFormContext().tipo }); } catch(e) {}

      var ctx = _getFormContext();

      if (ctx.tipo !== 'consegna') {
        if (!window.cassaOrariApi || typeof window.cassaOrariApi.getAvailabilityMap !== 'function') { 
          try { alert('Modulo orari non caricato (API mancante).'); } catch(e) {} 
          return; 
        }
        if (!window.cassaOrariUi || typeof window.cassaOrariUi.showModal !== 'function' || typeof window.cassaOrariUi.renderGrid !== 'function') { 
          try { alert('Modulo orari non caricato (UI mancante).'); } catch(e) {} 
          return; 
        }
        try { ctx.sector = comp; } catch(e) {}
        if (!ctx.day) { 
          try { var d = new Date(); ctx.day = d.toISOString().slice(0,10); var el = document.getElementById('comanda-data'); if (el) el.value = ctx.day; } catch(e) {} 
        }
        try { 
          if ((!ctx.stima_produzione_min || !isFinite(Number(ctx.stima_produzione_min))) && typeof window.computeMixedSync === 'function') { 
            var mix = window.computeMixedSync(ctx.prodotti || []); 
            if (mix && mix.totalMinutes != null && isFinite(Number(mix.totalMinutes))) { 
              ctx.stima_produzione_min = Math.max(1, Math.ceil(Number(mix.totalMinutes))); 
            } 
          } 
        } catch(_e) {}
        var res = null;
        try {
          res = await window.cassaOrariApi.getAvailabilityMap({ 
            day: ctx.day, 
            tipo: ctx.tipo, 
            prodotti: ctx.prodotti, 
            include_request: true, 
            stima_produzione_min: ctx.stima_produzione_min || null, 
            quantita_totale: ctx.quantita_totale, 
            sector: comp 
          });
        } catch(err) { 
          console.error('[cassa_orari.controller] getAvailabilityMap failed', err); 
          try { alert('Errore nel caricare la mappa orari.'); } catch(e) {} 
          return; 
        }
        _saveMetaToComanda(res, comp);
        _ensureMinStima(ctx, res);
        try {
          var title = comp === 'focacceria' ? 'Orari Focacceria' : 'Orari Pizzeria';
          window.cassaOrariUi.showModal(title, ctx.day);
          var map = null;
          if (comp === 'focacceria') { 
            map = res && (res.availability_foc_map || res.availability_map_normalized); 
          }
          else { 
            map = res && (res.availability_map_normalized || res.availability_map || res.availability_map_with_request); 
          }
          _ensureMinStima(ctx, res);
          map = _mapToUiFormat(map);
          if (!map || typeof map !== 'object') { 
            console.warn('[cassa_orari.controller] mappa vuota/invalid', { comp: comp, res: res }); 
            try { alert('Mappa orari non disponibile.'); } catch(e) {} 
            return; 
          }
          window.cassaOrariUi.renderGrid(map, { 
            readonly: false, 
            sector: comp, 
            request: res && (res.request || res._request) ? (res.request || res._request) : ctx, 
            onPick: function(hhmm, info){
              // >>> CORREZIONE: blocca click su slot occupati <<<
              if (info && (info.available === false || info.state === 'occupied' || info.state === 'busy' || info.state === 'blocked')) {
                try { alert('Slot occupato, seleziona un altro orario.'); } catch(e) {}
                return;
              }
              // <<< FINE CORREZIONE <<<
              var timeEl = document.getElementById('comanda-orario');
              if (timeEl) { 
                if (comp === 'focacceria' && info && info.orario_zona) { 
                  timeEl.value = _focRitiroFromZoneSplit(info); 
                } else { 
                  timeEl.value = hhmm; 
                } 
              }
              if (comp === 'focacceria') { 
                var z = info && (info.zona || info.zone); 
                var zoneEl = document.getElementById('comanda-zona'); 
                if (zoneEl && z !== undefined && z !== null && z !== '') { 
                  zoneEl.value = String(z); 
                } 
              }
              try {
                if (!window._comandaMeta) window._comandaMeta = {};
                if (comp === 'pizzeria') {
                  if (!window._comandaMeta.pizzeria) window._comandaMeta.pizzeria = {};
                  if (res && res.metaPiz && typeof res.metaPiz === 'object') { 
                    window._comandaMeta.pizzeria = Object.assign({}, res.metaPiz); 
                  }
                  window._comandaMeta.pizzeria.orario_selezionato = hhmm;
                  window._comandaMeta.pizzeria.orario_selezionato_tipo = 'forno_end';
                  window._comandaMeta.pizzeria.tipo = ctx.tipo || 'ritiro';
                  window._comandaMeta.pizzeria.settore = 'pizzeria';
                  window._comandaMeta.pizzeria.stato = 'attesa';

                  // >>> CORREZIONE: calcola condimento_slots a ritroso dal forno_end (slot discreti) <<<
                  var day = ctx.day || new Date().toISOString().slice(0,10);
                  var selectedFornoEnd = day + ' ' + hhmm + ':00';
                  var feDt = new Date(selectedFornoEnd);
                  var fornoEndMin = (feDt.getHours() * 60) + feDt.getMinutes();

                  var prepMin = parseInt(window._comandaMeta.pizzeria.prep_min) || parseInt(window._comandaMeta.pizzeria.prep_slots) || Math.max(1, (parseInt(window._comandaMeta.need_minutes) || 2) - 1) || 1;
                  var cookMin = parseInt(window._comandaMeta.pizzeria.cook_min) || parseInt(window._comandaMeta.pizzeria.cook_slots) || 1;

                  // Slot discreti: forno_end è l'ULTIMO slot di cottura
                  var fsMin = fornoEndMin - cookMin + 1;   // forno_start (primo slot di cottura)
                  var ceMin = fsMin - 1;                    // condimento_end (ultimo slot di condimento)
                  var csMin = ceMin - prepMin + 1;          // condimento_start (primo slot di condimento)

                  var fmtMin = function(m) {
                    var h = Math.floor(m / 60);
                    var mi = m % 60;
                    return String(h).padStart(2,'0') + ':' + String(mi).padStart(2,'0') + ':00';
                  };

                  window._comandaMeta.pizzeria.forno_end = selectedFornoEnd;
                  window._comandaMeta.pizzeria.forno_start = day + ' ' + fmtMin(fsMin);
                  window._comandaMeta.pizzeria.condimento_end = day + ' ' + fmtMin(ceMin);
                  window._comandaMeta.pizzeria.condimento_start = day + ' ' + fmtMin(csMin);

                  var condSlots = [];
                  for (var m = csMin; m <= ceMin; m++) {  // <= inclusivo
                    var h = Math.floor(m / 60);
                    var mi = m % 60;
                    condSlots.push(String(h).padStart(2,'0') + ':' + String(mi).padStart(2,'0'));
                  }
                  window._comandaMeta.pizzeria.condimento_slots = condSlots;
                  window._comandaMeta.piz = window._comandaMeta.pizzeria;
                  // <<< FINE CORREZIONE <<<
                } else {
                  if (!window._comandaMeta.focacceria) window._comandaMeta.focacceria = {};
                  if (res && res.metaFoc && typeof res.metaFoc === 'object') { 
                    window._comandaMeta.focacceria = Object.assign({}, res.metaFoc); 
                  }
                  window._comandaMeta.focacceria.orario_selezionato = hhmm;
                  window._comandaMeta.focacceria.orario_selezionato_tipo = 'forno_end';
                  if (info && info.zona) { 
                    window._comandaMeta.focacceria.zona_selezionata = info.zona; 
                    window._comandaMeta.focacceria.orario_zona = info.orario_zona; 
                    window._comandaMeta.focacceria.orario_base = info.orario_base; 
                  }
                  window._comandaMeta.focacceria.tipo = ctx.tipo || 'ritiro';
                  window._comandaMeta.focacceria.settore = 'focacceria';
                  window._comandaMeta.focacceria.stato = 'attesa';

                  // >>> Calcolo zone focacceria con disponibilita' reale <<<
                  var focMapRaw = {};
                  if (res && res.availability_foc_map) {
                    try {
                      focMapRaw = (typeof res.availability_foc_map === 'string') 
                        ? JSON.parse(res.availability_foc_map) 
                        : res.availability_foc_map;
                    } catch(e) {}
                  }
                  var selectedZone = (info && info.zona) ? parseInt(info.zona) : 1;

                  // Calcola kg totali dai prodotti
                  var kgTotale = 0;
                  var prodCount = 0;
                  var equiv = (window._fornoConfig && window._fornoConfig.forno_zones && window._fornoConfig.forno_zones.equivalenze) ? window._fornoConfig.forno_zones.equivalenze : {};
                  var ctxProd = _getFormContext();
                  var prodFoc = [];
                  if (ctxProd.prodotti && Array.isArray(ctxProd.prodotti)) {
                    ctxProd.prodotti.forEach(function(p) {
                      var catNome = String(p.categoria_nome || p.nome || '').toLowerCase();
                      var udm = String(p.cat_udm || p.udm || '').toLowerCase();
                      if (catNome.indexOf('focaccia') >= 0 || catNome.indexOf('schiacciata') >= 0 || 
                          catNome.indexOf('panpizza') >= 0 || catNome.indexOf('pan pizza') >= 0 ||
                          udm.indexOf('kg') >= 0) {
                        prodFoc.push(p);
                      }
                    });
                  }
                  prodFoc.forEach(function(p) {
                    var count = parseFloat(p.count || p.quantita || 1) || 1;
                    var nome = String(p.categoria_nome || p.nome || '').trim();
                    var kg = 0;
                    var found = false;
                    if (equiv.by_name) {
                      Object.keys(equiv.by_name).forEach(function(eqName) {
                        if (found) return;
                        if (nome.toLowerCase().indexOf(eqName.toLowerCase()) >= 0 || 
                            eqName.toLowerCase().indexOf(nome.toLowerCase()) >= 0) {
                          var eq = equiv.by_name[eqName];
                          if (eq.kg_only) { kg = count; }
                          else if (eq.kg_per_pezzo) { kg = count * parseFloat(eq.kg_per_pezzo); }
                          else if (eq.pezzi_per_kg) { kg = count / parseFloat(eq.pezzi_per_kg); }
                          found = true;
                        }
                      });
                    }
                    if (!found) {
                      var catNome = String(p.categoria_nome || '').toLowerCase();
                      if (catNome.indexOf('focaccia') >= 0) {
                        kg = parseFloat(p.quantita || p.count || 1) || 1;
                      } else if (catNome.indexOf('panpizza') >= 0 || catNome.indexOf('pan pizza') >= 0) {
                        kg = count * 0.2;
                      } else if (catNome.indexOf('schiacciata') >= 0) {
                        kg = count * 0.5;
                      }
                    }
                    kgTotale += kg;
                    prodCount += count;
                  });

                  var zoneCapacity = 3.0;
                  try {
                    if (window._fornoConfig && window._fornoConfig.forno_zones && window._fornoConfig.forno_zones.zone_capacity_kg) {
                      zoneCapacity = parseFloat(window._fornoConfig.forno_zones.zone_capacity_kg);
                    }
                  } catch(e) {}
                  var nZone = 4;
                  try {
                    if (window._fornoConfig && window._fornoConfig.forno_zones && window._fornoConfig.forno_zones.n_zone) {
                      nZone = parseInt(window._fornoConfig.forno_zones.n_zone) || 4;
                    }
                  } catch(e) {}

                  var zoneSlots = [];
                  var kgRimanente = kgTotale;
                  var baseSlotTime = hhmm;
                  var day = ctx.day || new Date().toISOString().slice(0,10);

                  // Trova l'orario effettivo della zona selezionata dal server
                  var selectedZoneTime = hhmm;
                  Object.keys(focMapRaw).forEach(function(timeKey) {
                    var slot = focMapRaw[timeKey];
                    if (slot && slot.zone == selectedZone) {
                      selectedZoneTime = timeKey;
                    }
                  });

                  var baseDate = new Date(day + 'T' + selectedZoneTime + ':00');
                  var currentZone = selectedZone;

                  // Costruisci mappa zone -> kg_free dai dati del server
                  var zoneKgFree = {};
                  var zoneLastTime = {};
                  Object.keys(focMapRaw).forEach(function(timeKey) {
                    var slot = focMapRaw[timeKey];
                    if (slot && slot.zone) {
                      var z = parseInt(slot.zone);
                      // Prendi l'ULTIMO slot per ogni zona (orario piu' recente)
                      var kf = parseFloat(slot.kg_free) || 0;
                      if (zoneLastTime[z] === undefined || timeKey > zoneLastTime[z]) {
                        zoneLastTime[z] = timeKey;
                        zoneKgFree[z] = kf;
                      }
                    }
                  });

                  while (kgRimanente > 0.001 && currentZone <= nZone) {
                    // Calcola orario effettivo per questa zona (stagger)
                    var slotDate = new Date(baseDate.getTime() + (currentZone - selectedZone) * 60000);
                    var slotH = String(slotDate.getHours()).padStart(2,'0');
                    var slotM = String(slotDate.getMinutes()).padStart(2,'0');
                    var slotTime = slotH + ':' + slotM;
                    var slotKey = day + ' ' + slotTime + ':00';

                    // Leggi disponibilita' dalla mappa per zona
                    var kgFree = zoneCapacity;
                    if (zoneKgFree[currentZone] !== undefined) {
                      kgFree = zoneKgFree[currentZone];
                    }
                    // Se zona non presente nella mappa, assume libera (kgFree = zoneCapacity)

                    var kgThisZone = Math.min(kgFree, kgRimanente);
                    if (kgThisZone > 0.001) {
                      zoneSlots.push({
                        zone: currentZone,
                        kg: Math.round(kgThisZone * 100) / 100,
                        start: slotKey,
                        end: slotKey,
                        batch: 1
                      });
                      kgRimanente -= kgThisZone;
                    }
                    currentZone++;
                  }

                  // Aggiorna meta con dati di produzione
                  window._comandaMeta.focacceria.quantita_totale = Math.round(kgTotale * 100) / 100;
                  window._comandaMeta.focacceria.prod_count = Math.round(prodCount * 100) / 100;
                  window._comandaMeta.focacceria.kg_totali = Math.round(kgTotale * 100) / 100;
                  window._comandaMeta.focacceria.zone_necessarie = zoneSlots.length;
                  window._comandaMeta.focacceria.prep_min = Math.ceil(kgTotale / 0.5) * 1;
                  window._comandaMeta.focacceria.cook_min = 10;
                  window._comandaMeta.focacceria.durata_min = window._comandaMeta.focacceria.prep_min + 10;
                  window._comandaMeta.focacceria.forno_zone_info = {
                    zone_capacity_kg: zoneCapacity,
                    n_zone: nZone,
                    slot_minuto: 1,
                    zone_stagger_min: 1,
                    batch_interval_min: 10,
                    total_batches: 1,
                    zone_slots: zoneSlots
                  };
                  if (zoneSlots.length > 0) {
                    window._comandaMeta.focacceria.forno_end = zoneSlots[zoneSlots.length - 1].end;
                    window._comandaMeta.focacceria.forno_start = zoneSlots[0].start;
                    window._comandaMeta.focacceria.ritiro_slot = (new Date(zoneSlots[zoneSlots.length - 1].end)).toTimeString().slice(0,5);
                  }
                  window._comandaMeta.foc = window._comandaMeta.focacceria;
                  // <<< FINE Calcolo zone focacceria <<<

                }
                try { 
                  console.log('[cassa_orari.controller] meta salvati', { comp: comp, hhmm: hhmm, info: info, meta: window._comandaMeta }); 
                } catch(e) {}
              } catch(e) { 
                try { console.error('[cassa_orari.controller] errore salvataggio meta', e); } catch(_){} 
              }
              window.cassaOrariUi.hideModal();
            }
          });
        } catch(err2) { 
          console.error('[cassa_orari.controller] show/render failed', err2); 
          try { alert('Errore apertura mappa orari.'); } catch(e) {} 
        }
        return;
      }

      _consegnePhase1.openRiderTimePicker(comp);
    }

        async function openPickerCombined(){
      _log('openPickerCombined START');
      await _loadProductionData();
      
      var ctx = _getFormContext();
      if (!ctx.day) { 
        try { var d = new Date(); ctx.day = d.toISOString().slice(0,10); var el = document.getElementById('comanda-data'); if (el) el.value = ctx.day; } catch(e) {} 
      }
      
      // Carica entrambe le mappe in parallelo
      var resPiz = null, resFoc = null;
      try {
        resPiz = await window.cassaOrariApi.getAvailabilityMap({ 
          day: ctx.day, 
          tipo: ctx.tipo, 
          prodotti: ctx.prodotti, 
          include_request: true, 
          stima_produzione_min: ctx.stima_produzione_min || null, 
          quantita_totale: ctx.quantita_totale, 
          sector: 'pizzeria' 
        });
        _log('resPiz caricato', { hasMetaPiz: !!(resPiz && resPiz.metaPiz) });
      } catch(e) { console.error('getAvailabilityMap pizzeria failed', e); }
      
      try {
        resFoc = await window.cassaOrariApi.getAvailabilityMap({ 
          day: ctx.day, 
          tipo: ctx.tipo, 
          prodotti: ctx.prodotti, 
          include_request: true, 
          stima_produzione_min: ctx.stima_produzione_min || null, 
          quantita_totale: ctx.quantita_totale, 
          sector: 'focacceria' 
        });
        _log('resFoc caricato', { hasMetaFoc: !!(resFoc && resFoc.metaFoc) });
      } catch(e) { console.error('getAvailabilityMap focacceria failed', e); }
      
      // Salva meta separati
      if (resPiz) _saveMetaToComanda(resPiz, 'pizzeria');
      if (resFoc) _saveMetaToComanda(resFoc, 'focacceria');
      
      // Salva le mappe originali
      window._lastResPiz = resPiz;
      window._lastResFoc = resFoc;
      
            // >>> CORREZIONE: costruisci meta lato client se API non li restituisce <<<
      function buildMetaFromContext(res, comp) {
        var ctx = _getFormContext();
        var prodotti = ctx.prodotti || [];
        var needMin = res && res.need_minutes ? res.need_minutes : _getNeedMinutes(prodotti, comp);
        var day = ctx.day || new Date().toISOString().slice(0,10);
        
        // Calcola tempi reali
        var realTimes = _calculateRealProductionTimes(prodotti, comp);
        var prepMin = 1, cookMin = 1, prodCount = 0, qtaTot = 0;
        
        if (realTimes) {
          prepMin = realTimes.condimento_min || 1;
          cookMin = realTimes.cottura_min || 1;
        } else if (comp === 'pizzeria') {
          var numPizze = Math.round(prodotti.reduce(function(acc, p) { 
            return acc + (parseFloat(p.count || p.quantita || 1) || 1); 
          }, 0));
          prepMin = Math.max(1, numPizze);
          cookMin = Math.max(1, Math.ceil(numPizze / 3));
          prodCount = numPizze;
          qtaTot = numPizze;
        } else {
          var kgTot = 0;
          prodotti.forEach(function(p) {
            var count = Math.round(parseFloat(p.count || p.quantita || 1) || 1);
            var catNome = String(p.categoria_nome || '').toLowerCase();
            if (catNome.indexOf('focaccia') >= 0) kgTot += count;
            else if (catNome.indexOf('panpizza') >= 0 || catNome.indexOf('pan pizza') >= 0) kgTot += count * 0.2;
            else if (catNome.indexOf('schiacciata') >= 0) kgTot += count * 0.5;
          });
          var steps = Math.ceil(kgTot / 0.5);
          prepMin = steps * 1;
          cookMin = 10;
          prodCount = prodotti.length;
          qtaTot = kgTot;
        }
        
        var meta = {
          tipo: ctx.tipo || 'ritiro',
          settore: comp,
          stato: 'attesa',
          condita: false,
          cottura: false,
          prep_slots: prepMin,
          cook_slots: cookMin,
          total_slots: prepMin + cookMin,
          req_zones: 1,
          quantita_totale: qtaTot,
          prod_count: prodCount,
          prep_min: prepMin,
          cook_min: cookMin,
          durata_min: prepMin + cookMin,
          focacceria_condita: false,
          orario_selezionato: null
        };
        
        if (comp === 'pizzeria') {
          meta.condimento_slots = [];
          meta.forno_slot = null;
          meta.ritiro_slot = null;
          meta.forno_end = null;
          meta.forno_start = null;
          meta.condimento_end = null;
          meta.condimento_start = null;
        } else {
          meta.condimento_start = null;
          meta.condimento_end = null;
          meta.forno_start = null;
          meta.forno_end = null;
          meta.forno_zone_info = {
            zone_capacity_kg: 3,
            n_zone: 4,
            slot_minuto: 1,
            zone_stagger_min: 1,
            batch_interval_min: 10,
            total_batches: 1,
            zone_slots: []
          };
          meta.forno_slot = null;
          meta.ritiro_slot = null;
        }
        
        return meta;
      }

      // Estrai meta dalla risposta API o costruiscili
      var metaPiz = null;
      if (resPiz) {
        if (resPiz.metaPiz) metaPiz = JSON.parse(JSON.stringify(resPiz.metaPiz));
        else if (resPiz.suggest && resPiz.suggest.metaPiz) metaPiz = JSON.parse(JSON.stringify(resPiz.suggest.metaPiz));
        else metaPiz = buildMetaFromContext(resPiz, 'pizzeria');
      }
      
      var metaFoc = null;
      if (resFoc) {
        if (resFoc.metaFoc) metaFoc = JSON.parse(JSON.stringify(resFoc.metaFoc));
        else if (resFoc.suggest && resFoc.suggest.metaFoc) metaFoc = JSON.parse(JSON.stringify(resFoc.suggest.metaFoc));
        else metaFoc = buildMetaFromContext(resFoc, 'focacceria');
      }
      
      if (!window._comandaMeta) window._comandaMeta = {};
      window._comandaMeta.piz = metaPiz;
      window._comandaMeta.foc = metaFoc;
      window._comandaMeta.pizzeria = metaPiz;
      window._comandaMeta.focacceria = metaFoc;
      window._comandaMeta.need_minutes = Math.max(
        (metaPiz ? metaPiz.durata_min : 0),
        (metaFoc ? metaFoc.durata_min : 0)
      );
      // <<< FINE CORREZIONE <<<<

      // Recupera mappe
      var pizMapRaw = resPiz ? (resPiz.availability_map_normalized || resPiz.availability_map || {}) : {};
      var focMapRaw = resFoc ? (resFoc.availability_foc_map || resFoc.availability_map_normalized || resFoc.availability_map || {}) : {};
      
      // Calcola prepMin pizzeria
      var prepMinPiz = 1;
      try {
        if (metaPiz && metaPiz.prep_min) prepMinPiz = parseInt(metaPiz.prep_min) || 1;
        else if (metaPiz && metaPiz.prep_slots) prepMinPiz = parseInt(metaPiz.prep_slots) || 1;
      } catch(e) {}
      
            // ========== COSTRUISCI GRIGLIA FOCACCERIA (OGNI 10 MIN) + SEMAFORO PIZZERIA ==========
      var combinedMap = {};
      
      // Slot focacceria SOLO ogni 10 min
      var focKeys = Object.keys(focMapRaw).filter(function(k) {
        if (!/^\d{2}:\d{2}$/.test(k)) return false;
        var min = parseInt(k.split(':')[1]);
        return min % 10 === 0;
      }).sort();
      
      focKeys.forEach(function(focSlot) {
        var focInfo = focMapRaw[focSlot] || {};
        var focMin = (parseInt(focSlot.split(':')[0]) * 60) + parseInt(focSlot.split(':')[1]);
        
        // Controlla pizzeria nei 10 min precedenti
        var windowStart = focMin - 10;
        
        var pizFreeCount = 0;
        var pizOccupiedCount = 0;
        var pizTotalCount = 0;
        var pizSlotsDetail = []; // >>> CORREZIONE: dettaglio slot per visualizzazione <<<
        
        for (var m = windowStart; m < focMin; m++) {
          if (m < 0) continue;
          var h = Math.floor(m / 60);
          var mi = m % 60;
          var pizSlot = String(h).padStart(2,'0') + ':' + String(mi).padStart(2,'0');
          var pizInfo = pizMapRaw[pizSlot];
          
          if (pizInfo) {
            pizTotalCount++;
            var isFree = pizInfo.available === true || pizInfo.state === 'free';
            var isOcc = pizInfo.state === 'occupied' || pizInfo.state === 'busy' || !pizInfo.available;
            
            if (isFree) {
              pizFreeCount++;
            } else if (isOcc) {
              pizOccupiedCount++;
            }
            
            // Salva dettaglio per visualizzazione
            pizSlotsDetail.push({
              slot: pizSlot,
              free: isFree,
              occupied: isOcc
            });
          }
        }
        
        // Semaforo
        var semaforo = 'green';
        if (pizOccupiedCount >= 10) {
          semaforo = 'red';
        } else if (pizOccupiedCount > 0) {
          semaforo = 'yellow';
        }
        
        // >>> CORREZIONE: pickable se c'è disponibilità in ENTRAMBI i settori <<<
        // Le zone focacceria sono nei minuti consecutivi: slot, slot+1, slot+2, slot+3
        var zoneCapacity = 3.0;
        try {
          if (window._fornoConfig && window._fornoConfig.forno_zones && window._fornoConfig.forno_zones.zone_capacity_kg) {
            zoneCapacity = parseFloat(window._fornoConfig.forno_zones.zone_capacity_kg);
          }
        } catch(e) {}
        
        var focMin = (parseInt(focSlot.split(':')[0]) * 60) + parseInt(focSlot.split(':')[1]);
        var hasAnyFreeZone = false;
        var totalKgFree = 0;
        
        for (var zi = 0; zi < 4; zi++) {
          var zMin = focMin + zi;
          var zH = Math.floor(zMin / 60);
          var zMi = zMin % 60;
          var zKey = String(zH).padStart(2,'0') + ':' + String(zMi).padStart(2,'0');
          var zInfo = focMapRaw[zKey] || {};
        
          var zKgFree = zInfo.kg_free || (zInfo.kg_capacity || zoneCapacity) - (zInfo.kg_used || 0);
          var zIsOccupied = zInfo.state === 'occupied' || zInfo.state === 'busy' || zInfo.available === false;
        
          if (!zIsOccupied && zKgFree > 0.001) {
            hasAnyFreeZone = true;
          }
          totalKgFree += Math.max(0, zKgFree);
        }
        
        // Focacceria disponibile se c'è ALMENO UNA zona libera
        var isFocAvailable = hasAnyFreeZone;
        
        // Pizzeria disponibile se semaforo non rosso
        var isPizAvailable = semaforo !== 'red';
        
        // Pickable se entrambi disponibili
        var pickable = isFocAvailable && isPizAvailable;
        
        // Stato: occupied solo se TUTTE le zone sono occupate
        var allZonesOccupied = true;
        for (var zi = 0; zi < 4; zi++) {
          var zMin = focMin + zi;
          var zH = Math.floor(zMin / 60);
          var zMi = zMin % 60;
          var zKey = String(zH).padStart(2,'0') + ':' + String(zMi).padStart(2,'0');
          var zInfo = focMapRaw[zKey] || {};
          var zIsOccupied = zInfo.state === 'occupied' || zInfo.state === 'busy' || zInfo.available === false;
          if (!zIsOccupied) {
            allZonesOccupied = false;
            break;
          }
        }
        
        var isFocOcc = allZonesOccupied;
        // <<< FINE CORREZIONE <<<
        
        combinedMap[focSlot] = {
          available: pickable,
          state: isFocOcc ? 'occupied' : (semaforo === 'red' ? 'piz_busy' : 'free'),
          reason: focInfo.reason || '',
          pickable: pickable,
          semaforo_piz: semaforo,
          foc: focInfo,
          piz_free: pizFreeCount,
          piz_occupied: pizOccupiedCount,
          piz_total: pizTotalCount,
          piz_slots_detail: pizSlotsDetail,
          prepMinPiz: prepMinPiz,
          total_kg_free: totalKgFree
        };
      });
      
      // Mostra modale con griglia focacceria + semaforo
      window.cassaOrariUi.showModal('Orari Combinati - Focacceria + Semaforo Pizzeria', ctx.day);
      window.cassaOrariUi.renderGridFocSemaforo(combinedMap, {
        readonly: false,
        sector: 'foc_semaforo',
        request: ctx,
        prepMinPiz: prepMinPiz,
        focMapRaw: focMapRaw, // Passa la mappa completa per le zone
        onPick: function(hhmm, info){
          _log('Slot selezionato', { hhmm: hhmm, semaforo: info.semaforo_piz });
          
          var day = ctx.day;
          var selectedFornoEnd = day + ' ' + hhmm + ':00';
          
          // ========== PIZZERIA ==========
          if (metaPiz) {
            var cookMinPiz = parseInt(metaPiz.cook_min) || parseInt(metaPiz.cook_slots) || 1;
            var prepMinPizCalc = parseInt(metaPiz.prep_min) || parseInt(metaPiz.prep_slots) || Math.max(1, (parseInt(window._comandaMeta.need_minutes) || 2) - 1) || 1;
            var feDtPiz = new Date(selectedFornoEnd);
            var fornoEndMinPiz = (feDtPiz.getHours() * 60) + feDtPiz.getMinutes();
          
            // >>> CORREZIONE: cerca slot liberi nei 10 min precedenti al forno_end (slot discreti) <<<
            var windowStart = fornoEndMinPiz - 10;
          
            // Raccogli tutti gli slot pizzeria ordinati nel range
            var pizKeys = Object.keys(pizMapRaw).filter(function(k) {
              if (!/^\d{2}:\d{2}$/.test(k)) return false;
              var m = parseInt(k.split(':')[0]) * 60 + parseInt(k.split(':')[1]);
              return m >= windowStart && m < fornoEndMinPiz;
            }).sort();
          
            // Cerca un blocco di prepMinPizCalc slot LIBERI consecutivi
            var foundCondStart = null;
            for (var wi = 0; wi <= pizKeys.length - prepMinPizCalc; wi++) {
              var allFree = true;
              for (var cj = 0; cj < prepMinPizCalc; cj++) {
                var ck = pizKeys[wi + cj];
                var cInfo = pizMapRaw[ck] || {};
                var isOccupied = cInfo.state === 'occupied' || cInfo.state === 'busy' || cInfo.available === false;
                if (isOccupied) {
                  allFree = false;
                  break;
                }
              }
              if (allFree) {
                foundCondStart = parseInt(pizKeys[wi].split(':')[0]) * 60 + parseInt(pizKeys[wi].split(':')[1]);
                break;
              }
            }
          
            // Calcolo slot discreti a ritroso dal forno_end
            var fsMinPiz, ceMinPiz, csMinPiz;
            if (foundCondStart !== null) {
              // Slot liberi trovati: usa quelli
              csMinPiz = foundCondStart;
              ceMinPiz = foundCondStart + prepMinPizCalc - 1;
              fsMinPiz = ceMinPiz + 1;
            } else {
              // Fallback: calcolo a ritroso dal forno_end
              fsMinPiz = fornoEndMinPiz - cookMinPiz + 1;
              ceMinPiz = fsMinPiz - 1;
              csMinPiz = ceMinPiz - prepMinPizCalc + 1;
            }
          
            var fmtMin = function(m) {
              var h = Math.floor(m / 60);
              var mi = m % 60;
              return String(h).padStart(2,'0') + ':' + String(mi).padStart(2,'0') + ':00';
            };
          
            window._comandaMeta.piz = JSON.parse(JSON.stringify(metaPiz));
            window._comandaMeta.piz.forno_end = selectedFornoEnd;
            window._comandaMeta.piz.forno_start = day + ' ' + fmtMin(fsMinPiz);
            window._comandaMeta.piz.condimento_end = day + ' ' + fmtMin(ceMinPiz);
            window._comandaMeta.piz.condimento_start = day + ' ' + fmtMin(csMinPiz);
            window._comandaMeta.piz.orario_selezionato = hhmm;
            window._comandaMeta.piz.ritiro_slot = hhmm;
            window._comandaMeta.piz.forno_slot = hhmm;
          
            // condimento_slots: slot effettivamente usati (inclusivo)
            var condSlots = [];
            for (var m = csMinPiz; m <= ceMinPiz; m++) {
              condSlots.push(fmtMin(m).substring(0, 5));
            }
            window._comandaMeta.piz.condimento_slots = condSlots;
            window._comandaMeta.pizzeria = window._comandaMeta.piz;
            // <<< FINE CORREZIONE <<<
          }
          
          // ========== FOCACCERIA ==========
          if (metaFoc) {
            var kgTotale = parseFloat(metaFoc.quantita_totale) || 0;
            var zoneCapacity = 3.0;
            try {
              if (metaFoc.forno_zone_info && metaFoc.forno_zone_info.zone_capacity_kg) {
                zoneCapacity = parseFloat(metaFoc.forno_zone_info.zone_capacity_kg);
              }
            } catch(e) {}
            
            // Calcola zone con slittamento da availability_foc_map
            var zoneSlots = [];
            var kgRimanente = kgTotale;
            var baseSlotTime = hhmm;

            // Trova l'orario effettivo della zona selezionata dal server
            var selectedZoneTime = hhmm;
            Object.keys(focMapRaw).forEach(function(timeKey) {
              var slot = focMapRaw[timeKey];
              if (slot && slot.zone == startZone) {
                selectedZoneTime = timeKey;
              }
            });

            var baseDate = new Date(day + 'T' + selectedZoneTime + ':00');


            // Zona selezionata dall'utente (da click sulla griglia)
            var startZone = (info && info.zona) ? parseInt(info.zona) : 1;
            var currentZone = startZone;
            var maxZone = 4;
            try {
              if (metaFoc.forno_zone_info && metaFoc.forno_zone_info.n_zone) {
                maxZone = parseInt(metaFoc.forno_zone_info.n_zone) || 4;
              }
            } catch(e) {}

            // Costruisci mappa zone -> kg_free dai dati del server
            var zoneKgFree = {};
            var zoneLastTime = {};
            Object.keys(focMapRaw).forEach(function(timeKey) {
              var slot = focMapRaw[timeKey];
              if (slot && slot.zone) {
                var z = parseInt(slot.zone);
                // Prendi l'ULTIMO slot per ogni zona (orario piu' recente)
                var kf = parseFloat(slot.kg_free) || 0;
                if (zoneLastTime[z] === undefined || timeKey > zoneLastTime[z]) {
                  zoneLastTime[z] = timeKey;
                  zoneKgFree[z] = kf;
                }
              }
            });

            while (kgRimanente > 0.001 && currentZone <= maxZone) {
              // Calcola orario effettivo per questa zona: slot base + (zona - 1) min
              var slotMin = (parseInt(hhmm.split(':')[0]) * 60) + parseInt(hhmm.split(':')[1]);
              var zonaMin = slotMin + (currentZone - 1);
              var slotH = String(Math.floor(zonaMin / 60)).padStart(2,'0');
              var slotM = String(zonaMin % 60).padStart(2,'0');
              var slotTime = slotH + ':' + slotM;
              var slotKey = day + ' ' + slotTime + ':00';

              // Leggi disponibilita' direttamente da focMapRaw per questo orario
              var slotInfo = focMapRaw[slotTime];
              var kgFree = zoneCapacity;
              if (slotInfo && typeof slotInfo.kg_free !== 'undefined') {
                kgFree = parseFloat(slotInfo.kg_free) || zoneCapacity;
              }
              // Se slot non presente nella mappa, assume libera (kgFree = zoneCapacity)

              var kgThisZone = Math.min(kgFree, kgRimanente);
              if (kgThisZone > 0.001) {
                zoneSlots.push({
                  zone: currentZone,
                  kg: Math.round(kgThisZone * 100) / 100,
                  start: slotKey,
                  end: slotKey,
                  batch: 1
                });
                kgRimanente -= kgThisZone;
              }
              currentZone++;
            }window._comandaMeta.foc = JSON.parse(JSON.stringify(metaFoc));
            // Calcola orario della zona cliccata (forno_end)
            var zonaCliccataMin = (parseInt(hhmm.split(':')[0]) * 60) + parseInt(hhmm.split(':')[1]) + (startZone - 1);
            var zonaCliccataH = String(Math.floor(zonaCliccataMin / 60)).padStart(2,'0');
            var zonaCliccataM = String(zonaCliccataMin % 60).padStart(2,'0');
            var fornoEndKey = day + ' ' + zonaCliccataH + ':' + zonaCliccataM + ':00';

            window._comandaMeta.foc = JSON.parse(JSON.stringify(metaFoc));
            window._comandaMeta.foc.forno_end = fornoEndKey;
            window._comandaMeta.foc.forno_start = zoneSlots.length > 0 ? zoneSlots[0].start : fornoEndKey;
            window._comandaMeta.foc.condimento_start = null;
            window._comandaMeta.foc.condimento_end = null;
            window._comandaMeta.foc.orario_selezionato = hhmm;
            window._comandaMeta.foc.forno_slot = hhmm;
            window._comandaMeta.foc.ritiro_slot = zonaCliccataH + ':' + zonaCliccataM;
            window._comandaMeta.foc.req_zones = zoneSlots.length;
            window._comandaMeta.foc.forno_zone_info = {
              zone_capacity_kg: zoneCapacity,
              n_zone: 4,
              slot_minuto: 1,
              zone_stagger_min: 1,
              batch_interval_min: 10,
              total_batches: 1,
              zone_slots: zoneSlots
            };
            window._comandaMeta.focacceria = window._comandaMeta.foc;
          }
          
          // Popola form
          var timeEl = document.getElementById('comanda-orario');
          if (timeEl) timeEl.value = hhmm;
          
          _log('Meta salvati', { piz: !!window._comandaMeta.piz, foc: !!window._comandaMeta.foc });
          window.cassaOrariUi.hideModal();
        }
      });
    }

    async function openReadOnly(comp){
      comp = _normalizeComp(comp);
      await _loadProductionData();
      try { console.log('[cassa_orari.controller] openReadOnly start', comp); } catch(e) {}
      if (!window.cassaOrariApi || typeof window.cassaOrariApi.getAvailabilityMap !== 'function') { 
        console.error('[cassa_orari.controller] API missing'); 
        return; 
      }
      if (!window.cassaOrariUi || typeof window.cassaOrariUi.showModal !== 'function' || typeof window.cassaOrariUi.renderGrid !== 'function') { 
        console.error('[cassa_orari.controller] UI missing'); 
        return; 
      }
      var ctx = _getFormContext();
      if (!ctx.day) { 
        try { ctx.day = new Date().toISOString().slice(0,10); } catch(e) {} 
      }
      var res;
      try { 
        res = await window.cassaOrariApi.getAvailabilityMap({ 
          day: ctx.day, 
          tipo: 'ritiro', 
          prodotti: ctx.prodotti, 
          quantita_totale: ctx.quantita_totale, 
          sector: comp 
        }); 
      }
      catch(err) { 
        console.error('[cassa_orari.controller] openReadOnly api failed', err); 
        return; 
      }
      _saveMetaToComanda(res, comp);
      var map = (comp === 'focacceria') ? 
        (res && (res.availability_foc_map || res.availability_map_normalized)) : 
        (res && (res.availability_map_normalized || res.availability_map));
      map = _mapToUiFormat(map);
      if (!map || typeof map !== 'object') { 
        console.warn('[cassa_orari.controller] openReadOnly map missing'); 
        return; 
      }
      try { 
        window.cassaOrariUi.showModal('Orari ' + (comp === 'focacceria' ? 'Focacceria' : 'Pizzeria'), ctx.day); 
      } catch(err2) { 
        console.error('[cassa_orari.controller] openReadOnly showModal failed', err2); 
        return; 
      }
      try { 
        window.cassaOrariUi.renderGrid(map, { readonly: true, sector: comp, request: ctx }); 
      } catch(err3) { 
        console.error('[cassa_orari.controller] openReadOnly renderGrid failed', err3); 
      }
    }

    // ============================================================
    // FASE 1: SCELTA ORARIO PARTENZA RIDER
    // Slot ogni 5 min da 18:35, forno end = rider - 2 min
    // ============================================================
    var _consegnePhase1 = (function() {
      var _log = function(label, data) {
        try { console.log('[cassa_orari.controller.consegne.p1] ' + label, data || ''); } catch(e) {}
      };

      // MARGINE: minuti tra forno end e partenza rider
      var MARGINE_MINUTI = 2;

      function pad2(n){ return (n<10?'0':'')+n; }
      function fmtDate(dt){ return dt.getFullYear()+'-'+pad2(dt.getMonth()+1)+'-'+pad2(dt.getDate()); }
      function getDay(){
        var d = ($('#comanda-data').val() || '').trim();
        if (d && /^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
        return fmtDate(new Date());
      }
      function parseHmToMinutes(hm){
        var p = String(hm||'').split(':');
        if (p.length < 2) return null;
        var h = parseInt(p[0],10), m = parseInt(p[1],10);
        if (!isFinite(h) || !isFinite(m)) return null;
        return h*60 + m;
      }
      function hmFromMinutes(min){
        min = (Number(min)||0);
        if (min < 0) min = 0;
        var h = Math.floor(min/60);
        var m = min % 60;
        return pad2(h)+':'+pad2(m);
      }
      function getClienteTravelMin(){
        var t = 0;
        if (window.comandaCliente && window.comandaCliente.tempo_percorrenza) {
          t = parseFloat(window.comandaCliente.tempo_percorrenza) || 0;
        }
        if (!t && typeof window.getStradaMin === 'function') {
          t = parseFloat(window.getStradaMin(null)) || 0;
        }
        if (!t && window.prodConfig && window.prodConfig.base_minuti) {
          t = parseFloat(window.prodConfig.base_minuti) || 0;
        }
        return Math.max(0, t || 10);
      }
      function getClienteZona(){
        var zona = '';
        try {
          if (window.comandaCliente && window.comandaCliente.zona) {
            zona = String(window.comandaCliente.zona).trim();
          }
        } catch(e){}
        if (!zona) {
          try {
            var zEl = document.getElementById('comanda-zona');
            if (zEl && zEl.value) zona = String(zEl.value).trim();
          } catch(e){}
        }
        return zona;
      }
      function getFornoWindow(){
        try {
          var cfg = window._fornoConfig || window.PROD_CFG || {};
          var o = cfg.forno_open_time || '18:30';
          var c = cfg.forno_close_time || '22:30';
          return {
            open: String(o).match(/\d{2}:\d{2}/) ? String(o).match(/\d{2}:\d{2}/)[0] : '18:30',
            close: String(c).match(/\d{2}:\d{2}/) ? String(c).match(/\d{2}:\d{2}/)[0] : '22:30'
          };
        } catch(e) { return { open: '18:30', close: '22:30' }; }
      }


      // ============================================================
      // CARICA CONSEGNE ESISTENTI
      // ============================================================
      function loadExistingConsegne(day, cb){
        try {
          $.getJSON('/pages/comande_api_slim.php?action=get_consegne_reg&day=' + encodeURIComponent(day), function(resp){
            _log('loadExistingConsegne', { hasData: !!(resp && resp.consegne_reg) });
            try { cb && cb(resp || null); } catch(e){}
          }).fail(function(){
            _log('loadExistingConsegne FAILED');
            try { cb && cb(null); } catch(e){}
          });
        } catch(e){
          try { cb && cb(null); } catch(_e){}
        }
      }

      // ============================================================
      // CALCOLO RIENTRO RIDER
      // ============================================================
            function computeRiderOccupancy(consegneReg, travelMin){
        // Restituisce: { rider_num: { slotKey: { type, zona, consegnaId } } }
        var riderOccupancy = {};
        if (!consegneReg || typeof consegneReg !== 'object') return riderOccupancy;

        Object.keys(consegneReg).forEach(function(id){
          var c = consegneReg[id];
          if (!c || !c.meta) return;

          var meta = c.meta;

          // Estrai orario partenza rider
          var riderPartenza = null;
          if (meta.rider_partenza) {
            riderPartenza = meta.rider_partenza;
          } else if (meta.uscita) {
            riderPartenza = meta.uscita;
          } else if (c.orario_ritiro) {
            riderPartenza = c.orario_ritiro;
          } else if (meta.orario_ritiro) {
            riderPartenza = meta.orario_ritiro;
          } else if (meta.forno_end) {
            riderPartenza = meta.forno_end;
          }

          // Estrai tempo di percorrenza
          var consegnaTravelMin = 10;
          if (meta.delivery_travel_min && parseInt(meta.delivery_travel_min) > 0) {
            consegnaTravelMin = parseInt(meta.delivery_travel_min);
          } else if (meta.tempo_percorrenza && parseInt(meta.tempo_percorrenza) > 0) {
            consegnaTravelMin = parseInt(meta.tempo_percorrenza);
          } else if (travelMin > 0) {
            consegnaTravelMin = travelMin;
          }

          // Estrai zona
          var zona = '';
          if (meta.zona) zona = String(meta.zona);
          else if (meta.cliente_zona) zona = String(meta.cliente_zona);
          else if (meta.consegna && meta.consegna.zona) zona = String(meta.consegna.zona);

          // Estrai rider ID (mappa rider_num -> rider_num)
          var rider_num = '1'; // default rider 1
          if (meta.rider_num) {
            rider_num = String(meta.rider_num);
          } else if (meta.rider_num) {
            var mapped = _rider_numMap[String(meta.rider_num)];
            rider_num = mapped || String(meta.rider_num);
          }

          if (!riderPartenza) {
            _log('computeRiderOccupancy: nessun orario partenza per consegna ' + id);
            return;
          }

          // Normalizza orario
          var partenzaHHMM = riderPartenza;
          if (partenzaHHMM.indexOf(' ') > 0) {
            partenzaHHMM = partenzaHHMM.split(' ')[1];
          }
          if (partenzaHHMM.length > 5) {
            partenzaHHMM = partenzaHHMM.substring(0, 5);
          }

          try {
            var partenzaMin = parseHmToMinutes(partenzaHHMM);
            if (partenzaMin == null) {
              _log('computeRiderOccupancy: parseHmToMinutes fallito per ' + partenzaHHMM);
              return;
            }

            // Rientro = partenza + (andata + consegna + ritorno)
            // andata = travelMin, consegna = 2 min, ritorno = travelMin
            var TEMPO_CONSEGNA_MIN = 2;
            var rientroMin = partenzaMin + (consegnaTravelMin * 2) + TEMPO_CONSEGNA_MIN;

            _log('computeRiderOccupancy: consegna ' + id + ' partenza=' + partenzaHHMM + ' rientro=' + hmFromMinutes(rientroMin) + ' zona=' + zona + ' rider=' + rider_num);

            // Inizializza rider se non esiste
            if (!riderOccupancy[rider_num]) {
              riderOccupancy[rider_num] = {};
            }

            // Marca slot come occupati per QUESTO rider
            for (var m = partenzaMin; m < rientroMin; m += 5) {
              var slotKey = hmFromMinutes(Math.floor(m/5)*5);
              if (!riderOccupancy[rider_num][slotKey]) {
                riderOccupancy[rider_num][slotKey] = { type: 'rientro', zona: zona, consegnaId: id };
              }
            }
          } catch(e) {
            _log('computeRiderOccupancy: errore per consegna ' + id, e);
          }
        });

        _log('computeRiderOccupancy: riders', Object.keys(riderOccupancy));
        return riderOccupancy;
      }

      // Slot rider ogni 5 min da 18:35
      // Per ogni rider, verifica quali slot sono disponibili
      // ============================================================
      // CARICA NOMI RIDER
      // ============================================================
      var _riderNames = {};
      var _rider_numMap = {};
      function loadRiderNames(cb){
        try {
          $.getJSON('/pages/comande_api_slim.php?action=list_rider_candidates', function(resp){
            if (resp && resp.candidates) {
              resp.candidates.forEach(function(r){
                var num = r.rider_num || r.id;
                _riderNames[String(num)] = (r.name || '') + ' ' + (r.surname || '');
              });
            }
            cb && cb();
          }).fail(function(){
            cb && cb();
          });
        } catch(e){
          cb && cb();
        }
      }
      function getRiderName(rider_num){
        return _riderNames[String(rider_num)] || ('Rider ' + rider_num);
      }

      // Coordinate pizzeria (da Google Maps link origin)
var PIZZERIA_LAT = 38.14037514756;
var PIZZERIA_LNG = 15.524473004263;

// Velocità media rider in km/h
var RIDER_SPEED_KMH = 30;

// Tempo fisso per consegna al cliente (minuti)
var TEMPO_CONSEGNA_MIN = 2;

// Distanza minima per considerare due punti diversi (km)
var MIN_DISTANCE_KM = 0.05;

/**
 * Calcola distanza tra due punti (formula Haversine) in km
 */
function calcDistance(lat1, lng1, lat2, lng2) {
  var R = 6371; // Raggio Terra in km
  var dLat = (lat2 - lat1) * Math.PI / 180;
  var dLng = (lng2 - lng1) * Math.PI / 180;
  var a = Math.sin(dLat/2) * Math.sin(dLat/2) +
          Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
          Math.sin(dLng/2) * Math.sin(dLng/2);
  var c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
  return R * c;
}

/**
 * Calcola tempo di percorrenza in minuti
 * Usa tempo salvato se disponibile, altrimenti stima con distanza/velocità
 */
function calcTravelTime(lat1, lng1, lat2, lng2, savedTimeMin) {
  if (savedTimeMin && savedTimeMin > 0) {
    return parseFloat(savedTimeMin);
  }
  var dist = calcDistance(lat1, lng1, lat2, lng2);
  if (dist < MIN_DISTANCE_KM) {
    return 1; // Minimo 1 minuto
  }
  return Math.ceil((dist / RIDER_SPEED_KMH) * 60);
}

/**
 * Carica dati consegne dal JSON gestione_consegne
 */
function loadConsegneData() {
  var day = _selectedDate || new Date().toISOString().slice(0,10);
  var file = '/data/gestione_consegne_' + day + '.json';

  // Prova a caricare da cache
  if (window._consegneData && window._consegneData.day === day) {
    return window._consegneData.data;
  }

  // Per ora restituisce oggetto vuoto, verrà popolato async
  window._consegneData = { day: day, data: {} };
  return window._consegneData.data;
}

/**
 * Calcola quando il rider rientra considerando TUTTE le sue consegne
 * 
 * @param {string} riderNum - Numero rider
 * @param {string} newSlotTime - Orario slot nuovo (HH:MM)
 * @param {object} riderOcc - Occupancy attuale del rider
 * @returns {number} - Minuto di rientro (dal inizio giornata)
 */
function calcRiderReturnTime(riderNum, newSlotTime, riderOcc) {
  var consegne = [];

  // Raccogli tutte le consegne del rider
  if (riderOcc && typeof riderOcc === 'object') {
    Object.keys(riderOcc).forEach(function(time) {
      var occ = riderOcc[time];
      if (occ && occ.zona) {
        consegne.push({
          partenza: time,
          partenzaMin: parseHmToMinutes(time),
          zona: occ.zona,
          lat: occ.lat,
          lng: occ.lng,
          travelMin: occ.travelMin || 5
        });
      }
    });
  }

  // Se non ci sono consegne, rientro immediato
  if (consegne.length === 0) {
    return parseHmToMinutes(newSlotTime);
  }

  // Ordina per orario di partenza
  consegne.sort(function(a, b) { return a.partenzaMin - b.partenzaMin; });

  // Trova la consegna più vicina al nuovo slot
  var newSlotMin = parseHmToMinutes(newSlotTime);
  var insertIndex = consegne.length;
  for (var i = 0; i < consegne.length; i++) {
    if (consegne[i].partenzaMin > newSlotMin) {
      insertIndex = i;
      break;
    }
  }

  // Inserisci nuova consegna (temporanea) per calcolo
  var newConsegna = {
    partenza: newSlotTime,
    partenzaMin: newSlotMin,
    zona: getClienteZona(),
    lat: window._clienteLat || PIZZERIA_LAT,
    lng: window._clienteLng || PIZZERIA_LNG,
    travelMin: getClienteTravelMin() || 5
  };
  consegne.splice(insertIndex, 0, newConsegna);

  // Calcola percorso completo
  var totalTime = 0;
  var currentLat = PIZZERIA_LAT;
  var currentLng = PIZZERIA_LNG;

  // Pizzeria → Cliente 1
  var t1 = calcTravelTime(currentLat, currentLng, consegne[0].lat, consegne[0].lng, consegne[0].travelMin);
  totalTime += t1 + TEMPO_CONSEGNA_MIN;
  currentLat = consegne[0].lat;
  currentLng = consegne[0].lng;

  // Cliente 1 → Cliente 2 → ...
  for (var i = 1; i < consegne.length; i++) {
    var t = calcTravelTime(currentLat, currentLng, consegne[i].lat, consegne[i].lng, consegne[i].travelMin);
    totalTime += t + TEMPO_CONSEGNA_MIN;
    currentLat = consegne[i].lat;
    currentLng = consegne[i].lng;
  }

  // Ultimo cliente → Pizzeria
  var tReturn = calcTravelTime(currentLat, currentLng, PIZZERIA_LAT, PIZZERIA_LNG, consegne[consegne.length-1].travelMin);
  totalTime += tReturn;

  // Rientro = partenza prima consegna + tempo totale
  return consegne[0].partenzaMin + totalTime;
}

function buildRiderSlots(fornoMap, riderOccupancy, comp, needMinutes, prodotti){
        var win = getFornoWindow();
        var startMin = parseHmToMinutes(win.open);
        var endMin = parseHmToMinutes(win.close);
        var firstRider = startMin + 15;
        var clienteZona = getClienteZona();
        var travelMin = getClienteTravelMin();
        comp = String(comp || 'pizzeria').toLowerCase();
        needMinutes = Math.max(1, parseInt(needMinutes) || 1);

        // Calcola kg totali per focacceria
        var kgTotali = 0;
        if (comp === 'focacceria' && Array.isArray(prodotti)) {
          kgTotali = _calcolaKgTotali(prodotti);
        }

        // Numero di rider: usa i nomi caricati o default 3
        var numRiders = Object.keys(_riderNames).length || 3;
        if (numRiders < 1) numRiders = 3;

        // Crea slot per ogni rider (usa rider_num)
        var riderSlots = {};
        var rider_nums = Object.keys(_riderNames).length > 0 ? Object.keys(_riderNames).sort(function(a,b){return parseInt(a)-parseInt(b);}) : ['1','2','3'];
        rider_nums.forEach(function(rid){
          riderSlots[rid] = [];
        });

        for (var m = firstRider; m <= endMin; m += 10) {
          var riderTime = hmFromMinutes(m);
          var fornoEndMin = m - MARGINE_MINUTI;
          var fornoEndMax = hmFromMinutes(fornoEndMin);

          // Verifica forno libero con spazio sufficiente per la comanda
          var hasFreeSlot = false;
          var fornoHasSpace = false;
          var freeSlots = [];

          if (fornoMap && typeof fornoMap === 'object') {
            // Raccogli tutti gli slot del forno ordinati
            var fornoKeys = Object.keys(fornoMap).filter(function(k){
              return /^\d{2}:\d{2}$/.test(k);
            }).sort();

            if (comp === 'pizzeria') {
              // Per pizzeria: controlla se ci sono needMinutes slot LIBERI consecutivi
              // prima di fornoEndMin (nei 15 min precedenti alla partenza rider)
              var windowStart = fornoEndMin - 15;
              fornoHasSpace = false;

              for (var wi = 0; wi < fornoKeys.length && !fornoHasSpace; wi++) {
                var checkMin = parseHmToMinutes(fornoKeys[wi]);
                if (checkMin === null || checkMin < windowStart || checkMin > fornoEndMin) continue;

                // Conta slot liberi consecutivi a partire da questo
                var consecutiveFree = 0;
                for (var cj = 0; cj < needMinutes && (wi + cj) < fornoKeys.length; cj++) {
                  var ck = fornoKeys[wi + cj];
                  var cMin = parseHmToMinutes(ck);
                  if (cMin === null || cMin > fornoEndMin) break;
                  var cInfo = fornoMap[ck] || {};
                  if (cInfo.available === true) {
                    consecutiveFree++;
                  } else {
                    break;
                  }
                }
                if (consecutiveFree >= needMinutes) {
                  fornoHasSpace = true;
                }
              }

              // hasFreeSlot: almeno 1 slot libero
              fornoKeys.forEach(function(k){
                var slotMin = parseHmToMinutes(k);
                if (slotMin !== null && slotMin <= fornoEndMin) {
                  var info = fornoMap[k] || {};
                  if (info.available === true) {
                    hasFreeSlot = true;
                    freeSlots.push(k);
                  }
                }
              });

            } else {
              // Per focacceria: controlla cap kg nelle zone del batch
              var batchBase = Math.floor(fornoEndMin / 10) * 10;
              var capKg = 3;
              var zonesNeeded = Math.ceil(kgTotali / capKg);
              if (zonesNeeded < 1) zonesNeeded = 1;
              var zonesAvailable = 0;
              var maxKgFree = 0;

              for (var zi = 0; zi < 4; zi++) {
                var zKey = hmFromMinutes(batchBase + zi);
                var zInfo = fornoMap[zKey] || {};
                var zKgFree = zInfo.kg_free || (zInfo.kg_capacity || capKg) - (zInfo.kg_used || 0);
                if (zKgFree > maxKgFree) maxKgFree = zKgFree;

                var kgNeededForThisZone = Math.min(capKg, Math.max(0.1, kgTotali - (zonesAvailable * capKg)));
                if (zInfo.available === true && zKgFree >= kgNeededForThisZone - 0.001) {
                  zonesAvailable++;
                  hasFreeSlot = true;
                  freeSlots.push(zKey);
                }
              }
              fornoHasSpace = zonesAvailable >= zonesNeeded;
            }
          }

          // Slot rider scaduto?
          var nowMinRider = parseHmToMinutes(new Date().toTimeString().slice(0, 5));
          var isSlotScaduto = m < nowMinRider;

          // Per ogni rider, verifica se lo slot è disponibile
          rider_nums.forEach(function(r){
            var rider_num = String(r);
            var riderOcc = (riderOccupancy[rider_num] && riderOccupancy[rider_num][riderTime]) || null;
            var hasConsegna = !!riderOcc;
            var occZona = (riderOcc && riderOcc.zona) ? String(riderOcc.zona).trim().toLowerCase() : '';
            var cliZona = String(clienteZona || '').trim().toLowerCase();
            var sameZone = occZona && cliZona && occZona === cliZona;

            // Determina stato slot per questo rider
            var slotStatus = 'free';
            if (isSlotScaduto) {
              slotStatus = 'scaduto';
            } else if (sameZone) {
              slotStatus = 'occupied';
            } else if (hasConsegna) {
              slotStatus = 'busy';
            } else if (!fornoHasSpace) {
              slotStatus = 'forno_full';
            }

            riderSlots[r].push({
              riderTime: riderTime,
              fornoEndMax: fornoEndMax,
              fornoEndMin: fornoEndMin,
              minutes: m,
              hasFreeSlot: hasFreeSlot,
              fornoHasSpace: fornoHasSpace,
              freeSlots: freeSlots,
              status: slotStatus,
              occ: riderOcc,
              rider_num: rider_num,
              kgTotali: kgTotali
            });
          });
        }
        return riderSlots;
      }

      function destroyModal(){
        var el = document.getElementById('cassa-consegne-phase1');
        if (el) el.parentNode && el.parentNode.removeChild(el);
        $(document).off('click.cassaConsegneP1Close');
        $(document).off('mousedown.cassaConsegneP1Backdrop');
        $(document).off('keydown.cassaConsegneP1Esc');
        $(document).off('click.cassaConsegneP1Pick');
      }

      function ensureModal(comp, needMinutes){
        destroyModal();

        var modalId = 'cassa-consegne-phase1';
        var title = 'Seleziona orario partenza rider (' + (comp === 'focacceria' ? 'Focacceria' : 'Pizzeria') + ')';

        var html = ''
          + '<div id="' + modalId + '" style="display:none;position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,.65);">'
          + '  <div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:20px;">'
          + '    <div style="background:#fff;width:100%;max-width:900px;max-height:90vh;overflow:auto;border-radius:8px;box-shadow:0 8px 32px rgba(0,0,0,0.5);">'
          + '      <div style="position:sticky;top:0;background:#fff;border-bottom:2px solid #007bff;padding:16px 20px;display:flex;align-items:center;justify-content:space-between;z-index:1;">'
          + '        <div>'
          + '          <div style="font-weight:600;font-size:1.1rem;color:#333;">' + title + '</div>'
          + '          <div style="font-size:0.85rem;color:#666;margin-top:4px;">Tempo preparazione: ' + needMinutes + ' min. Margine forno→rider: ' + MARGINE_MINUTI + ' min.</div>'
          + '          <div style="font-size:0.8rem;color:#666;margin-top:2px;">Verde: libero | Giallo: consegna assegnata | Rosso: stessa zona o rider non rientrato | 🚫 Forno pieno | ⏰ Scaduto</div>'
          + '        </div>'
          + '        <button type="button" id="cassa-consegne-p1-close" style="background:#f8f9fa;border:1px solid #dee2e6;padding:6px 14px;border-radius:4px;cursor:pointer;font-size:0.9rem;">Chiudi</button>'
          + '      </div>'
          + '      <div style="padding:20px;">'
          + '        <div id="cassa-consegne-p1-grid" style="display:flex;flex-wrap:wrap;gap:10px;justify-content:center;"></div>'
          + '        <div id="cassa-consegne-p1-hint" style="margin-top:16px;font-size:0.85rem;color:#666;text-align:center;"></div>'
          + '      </div>'
          + '    </div>'
          + '  </div>'
          + '</div>';

        $('body').append($(html));

        $(document).off('click.cassaConsegneP1Close').on('click.cassaConsegneP1Close', '#cassa-consegne-p1-close', function(){
          $('#' + modalId).hide();
          document.body.style.overflow = '';
        });
        $(document).off('mousedown.cassaConsegneP1Backdrop').on('mousedown.cassaConsegneP1Backdrop', '#' + modalId, function(e){
          if (e.target.id === modalId) { $('#' + modalId).hide(); document.body.style.overflow = ''; }
        });
        $(document).off('keydown.cassaConsegneP1Esc').on('keydown.cassaConsegneP1Esc', function(e){
          if (e.key === 'Escape' && $('#' + modalId).is(':visible')) {
            e.preventDefault(); $('#' + modalId).hide(); document.body.style.overflow = '';
          }
        });
      }

      function levelStyle(level){
        if (level === 'free') return 'background:#e8f5e9;border:1px solid #81c784;color:#1b5e20;';
        if (level === 'busy') return 'background:#ffebee;border:1px solid #e57373;color:#b71c1c;';
        if (level === 'same_zone') return 'background:#ffebee;border:2px solid #d32f2f;color:#b71c1c;box-shadow:0 0 0 3px rgba(211,47,47,0.3);';
        if (level === 'occupied') return 'background:#fff3e0;border:1px solid #ffb74d;color:#e65100;';
        if (level === 'forno_full') return 'background:#ffebee;border:2px solid #b71c1c;color:#b71c1c;box-shadow:0 0 0 3px rgba(183,28,28,0.3);';
        if (level === 'scaduto') return 'background:#e0e0e0;border:1px solid #bdbdbd;color:#9e9e9e;cursor:not-allowed;opacity:0.5;';
        return 'background:#fff8e1;border:1px solid #ffb74d;color:#8a6d00;';
      }

      

      function computeClienteHHMM(riderHHMM){
        try {
          var day = getDay();
          var base = new Date(day + 'T' + String(riderHHMM).trim() + ':00');
          if (isNaN(base.getTime())) return '';
          var addMin = getClienteTravelMin();
          var out = new Date(base.getTime() + addMin*60000);
          return pad2(out.getHours()) + ':' + pad2(out.getMinutes());
        } catch(e){ return ''; }
      }

      async function openRiderTimePicker(comp){
        var ctx = _getFormContext();
        var prodotti = ctx.prodotti || [];
        var needMinutes = _getNeedMinutes(prodotti, comp);
        var day = getDay();

        _log('openRiderTimePicker', { comp: comp, needMinutes: needMinutes, prodottiCount: prodotti.length, margine: MARGINE_MINUTI, day: day });

        // Carica sia mappa forno che consegne esistenti
        var fornoMapLoaded = false;
        var consegneLoaded = false;
        var fornoMap = null;
        var consegneReg = null;
        var res = null;

              function renderGrid(riderSlots, comp, needMinutes, fornoMap){
          var $grid = $('#cassa-consegne-p1-grid');
          $grid.empty();

          var travelMin = getClienteTravelMin();
          var clienteZona = getClienteZona();
          var shownCount = 0;
          var hiddenCount = 0;
          var sameZoneCount = 0;
          var busyCount = 0;

          // Numero di rider
          var numRiders = Object.keys(riderSlots).length || 3;

          // Container a colonne
          var $container = $('<div style="display:flex;gap:16px;justify-content:center;align-items:flex-start;"></div>');

          Object.keys(riderSlots).forEach(function(riderNum){
            var slots = riderSlots[riderNum];
            if (!slots || slots.length === 0) return;

            var $col = $('<div style="flex:1;min-width:0;max-width:280px;display:flex;flex-direction:column;gap:8px;"></div>');

            // Header colonna: Rider N
            $col.append('<div style="font-weight:600;font-size:0.9rem;color:#555;text-align:center;padding:6px;background:#f5f5f5;border-radius:4px;border:1px solid #ddd;">' + getRiderName(riderNum) + '</div>');

            slots.forEach(function(slot){
              var riderHHMM = slot.riderTime;
              var clienteHHMM = computeClienteHHMM(riderHHMM);
              var status = slot.status;

              // Nascondi solo se non c'e alcun slot libero (forno completamente occupato)
              // Slot scaduti (passati) li mostriamo grigiati, non nascosti
              if (status === 'scaduto') {
                // mostra ma grigiato
              } else if (!slot.hasFreeSlot && status !== 'forno_full') {
                hiddenCount++;
                return;
              }

              shownCount++;
              if (status === 'same_zone') sameZoneCount++;
              if (status === 'busy') busyCount++;
              if (status === 'forno_full') busyCount++;

              // === SEMAFORO FORNO: calcola stato nei 10 min precedenti ===
              var fornoStatus = 'green';
              var fornoEndMin = slot.fornoEndMin;
              var fornoStartMin = fornoEndMin - 10;
              
              var fornoFreeCount = 0;
              var fornoTotalCount = 0;
              
              if (fornoMap && typeof fornoMap === 'object') {
                Object.keys(fornoMap).forEach(function(k){
                  var slotMin = parseHmToMinutes(k);
                  if (slotMin !== null && slotMin >= fornoStartMin && slotMin <= fornoEndMin) {
                    fornoTotalCount++;
                    var info = fornoMap[k] || {};
                    if (info.available === true) {
                      fornoFreeCount++;
                    }
                  }
                });
              }
              
              if (fornoTotalCount > 0 && fornoFreeCount === 0) {
                fornoStatus = 'red';
              } else if (fornoTotalCount > 0 && fornoFreeCount < fornoTotalCount) {
                fornoStatus = 'yellow';
              }
              
              var dotColor = {
                'green': '#4caf50',
                'yellow': '#ff9800',
                'red': '#f44336'
              }[fornoStatus] || '#4caf50';
              
              var dotHtml = '<span class="forno-dot" style="display:inline-block;width:8px;height:8px;border-radius:50%;background:' + dotColor + ';margin-left:6px;vertical-align:middle;box-shadow:0 0 2px rgba(0,0,0,0.3);"></span>';

              // Zona display: mostra SOLO zona delle consegne ESISTENTI
              var zonaDisplay = '';
              if (slot.occ && slot.occ.zona) {
                zonaDisplay = '<div style="font-size:0.7rem;opacity:.9;color:#d32f2f;font-weight:600;margin-top:2px;">📍 ' + slot.occ.zona + '</div>';
              }

              // Title tooltip
              var title = '';
              if (status === 'free') {
                title = 'Libero\nPartenza: ' + riderHHMM + '\nCliente: ' + clienteHHMM;
                if (fornoStatus === 'red') title += '\n⚠️ Forno PIENO!';
                else if (fornoStatus === 'yellow') title += '\n⚠️ Forno parzialmente occupato';
                else title += '\n✅ Forno libero';
              } else if (status === 'busy') {
                title = 'Rider occupato (rientro previsto)\nConsegna #' + (slot.occ.consegnaId || '?') + ' zona ' + (slot.occ.zona || 'N/D');
              } else if (status === 'same_zone') {
                title = 'NON UTILIZZABILE\nStessa zona ' + (slot.occ.zona || 'N/D') + ' già assegnata a questo rider';
              } else if (status === 'forno_full') {
                title = 'FORNO PIENO\nNon c\'è abbastanza spazio nei ' + (comp === 'focacceria' ? 'forni' : 'forno') + ' per questa comanda';
                if (comp === 'focacceria' && slot.kgTotali > 0) title += '\nComanda: ' + slot.kgTotali.toFixed(1) + 'kg';
              } else if (status === 'scaduto') {
                title = 'ORARIO SCADUTO\nSlot precedente all\'orario attuale';
              }

              var style = levelStyle(status);
              var label = riderHHMM;
              if (status === 'busy') label += ' 🔒';
              if (status === 'same_zone') label += ' ❌';
              if (status === 'forno_full') label += ' 🚫';
              if (status === 'scaduto') label += ' ⏰';

              var $btn = $('<button type="button" style="width:100%;padding:10px 12px;border-radius:6px;cursor:pointer;font-size:0.9rem;' + style + '" data-rider="' + riderHHMM + '" data-forno-max="' + slot.fornoEndMax + '" data-rider-id="' + riderNum + '" data-status="' + status + '" title="' + String(title).replace(/"/g,'&quot;') + '">'
                + '<div style="font-weight:600;font-size:1.1rem;">' + label + dotHtml + '</div>'
                + '<div style="font-size:0.75rem;opacity:.9;margin-top:2px;">Cliente ' + clienteHHMM + '</div>'
                + zonaDisplay
                + '</button>');

              // Disabilita click per busy, forno_full e scaduto
              if (status === 'busy' || status === 'forno_full' || status === 'scaduto') {
                $btn.prop('disabled', true);
                $btn.css('cursor', 'not-allowed');
              }
              if (status === 'same_zone' || status === 'occupied') {
                $btn.css('cursor', 'pointer');
              }

              $col.append($btn);
            });

            $container.append($col);
          });

          $grid.append($container);

          var hint = document.getElementById('cassa-consegne-p1-hint');
          if (hint) {
            var msg = 'Percorrenza: ' + travelMin + ' min. | Tempo preparazione: ' + needMinutes + ' min. | Margine: ' + MARGINE_MINUTI + ' min.<br>';
            if (shownCount === 0) {
              msg += '<span style="color:#dc3545;font-weight:600;">⚠️ NESSUNO SLOT DISPONIBILE!</span>';
            } else {
              msg += 'Mostrati ' + shownCount + ' slot | ';
              msg += 'Nascosti: ' + hiddenCount + ' forno occupato, ' + sameZoneCount + ' stessa zona, ' + busyCount + ' rider occupati.<br>';
              msg += '<b>Legenda:</b> 🟢 Libero | 🔴 Rider non rientrato | ❌ Stessa zona<br>';
              msg += '<b>Forno:</b> <span style="color:#4caf50;">●</span> Libero <span style="color:#ff9800;">●</span> Parziale <span style="color:#f44336;">●</span> Pieno<br>';
              if (clienteZona) {
                msg += '<span style="color:#1565c0;font-weight:600;">📍 Stai compilando consegna per zona: ' + clienteZona + '</span>';
              }
            }
            hint.innerHTML = msg;
          }

          return shownCount;
        }

        function tryRender(){
          if (fornoMapLoaded && consegneLoaded) {
            var riderOccupancy = computeRiderOccupancy(consegneReg, getClienteTravelMin());
            var riderSlots = buildRiderSlots(fornoMap, riderOccupancy, comp, needMinutes, ctx.prodotti || []);

            var totalSlots = 0;
            var shownSlots = 0;
            Object.keys(riderSlots).forEach(function(r){
              totalSlots += riderSlots[r].length;
              riderSlots[r].forEach(function(s){
                if (s.status === 'free' || s.status === 'occupied') shownSlots++;
              });
            });

            _log('slots generati per rider', { riders: Object.keys(riderSlots).length, totalSlots: totalSlots, shownSlots: shownSlots });

            loadRiderNames(function(){
              ensureModal(comp, needMinutes);
              var shownCount = renderGrid(riderSlots, comp, needMinutes, fornoMap);

              if (shownCount === 0) {
                _log('NESSUNO SLOT RIDER DISPONIBILE');
              }

              $('#cassa-consegne-phase1').show();
              document.body.style.overflow = 'hidden';

              $(document).off('click.cassaConsegneP1Pick').on('click.cassaConsegneP1Pick', '#cassa-consegne-p1-grid button[data-rider]', function(){
                try {
                  var riderTime = $(this).attr('data-rider');
                  var fornoMax = $(this).attr('data-forno-max');
                  var rider_num = $(this).attr('data-rider-id') || '1';
                  var status = $(this).attr('data-status');
                  var slotZona = $(this).attr('data-zona') || '';
                  if (!riderTime) return;

                  if (status === 'busy') {
                    alert('Rider non rientrato, slot non utilizzabile.');
                    return;
                  }
                  if (status === 'forno_full') {
                    alert('Forno pieno, non c\'è abbastanza spazio per questa comanda.');
                    return;
                  }
                  if (status === 'scaduto') {
                    alert('Orario scaduto, seleziona uno slot futuro.');
                    return;
                  }

                  _log('Slot rider selezionato', { riderTime: riderTime, fornoMax: fornoMax, rider_num: rider_num, slotZona: slotZona, comp: comp, status: status });

                  try {
                    if (!window._comandaMeta) window._comandaMeta = {};
                    if (!window._comandaMeta.consegna) window._comandaMeta.consegna = {};
                    window._comandaMeta.consegna.rider_num = rider_num;
                    window._comandaMeta.consegna.rider_partenza = riderTime;
                    if (slotZona) window._comandaMeta.consegna.zona = slotZona;
                  } catch(e) {}

                  $('#comanda-orario').val(riderTime);
                  var cliente = computeClienteHHMM(riderTime);
                  $('#comanda-orario-cliente').val(cliente || '');

                  $('#cassa-consegne-phase1').hide();
                  document.body.style.overflow = '';

                  _consegnePhase2.openFornoMap(comp, riderTime, fornoMax, needMinutes, rider_num);

                } catch(e){ console.error('Errore click slot rider', e); }
              });
            });
            document.body.style.overflow = 'hidden';

            $(document).off('click.cassaConsegneP1Pick').on('click.cassaConsegneP1Pick', '#cassa-consegne-p1-grid button[data-rider]', function(){
              try {
                var riderTime = $(this).attr('data-rider');
                var fornoMax = $(this).attr('data-forno-max');
                var rider_num = $(this).attr('data-rider-id') || '1';
                var status = $(this).attr('data-status');
                var slotZona = $(this).attr('data-zona') || '';
                if (!riderTime) return;

                // Non permettere click su slot non utilizzabili
        if (status === 'busy') {
          alert('Rider non rientrato, slot non utilizzabile.');
                  return;
                }

                _log('Slot rider selezionato', { riderTime: riderTime, fornoMax: fornoMax, rider_num: rider_num, slotZona: slotZona, comp: comp, status: status });

                // Salva rider e zona selezionati nei meta
                try {
                  if (!window._comandaMeta) window._comandaMeta = {};
                  if (!window._comandaMeta.consegna) window._comandaMeta.consegna = {};
                  window._comandaMeta.consegna.rider_num = rider_num;
                  window._comandaMeta.consegna.rider_partenza = riderTime;
                  if (slotZona) window._comandaMeta.consegna.zona = slotZona;
                } catch(e) {}

                $('#comanda-orario').val(riderTime);
                var cliente = computeClienteHHMM(riderTime);
                $('#comanda-orario-cliente').val(cliente || '');

                $('#cassa-consegne-phase1').hide();
                document.body.style.overflow = '';

                _consegnePhase2.openFornoMap(comp, riderTime, fornoMax, needMinutes, rider_num);

              } catch(e){ console.error('Errore click slot rider', e); }
            });
          }
        }

        // Carica mappa forno
        _log('Caricamento mappa forno...');
        try {
          if (!ctx.day) ctx.day = new Date().toISOString().slice(0,10);
          res = await window.cassaOrariApi.getAvailabilityMap({ 
            day: ctx.day, 
            tipo: ctx.tipo || 'ritiro', 
            prodotti: prodotti, 
            include_request: true,
            stima_produzione_min: needMinutes,
            quantita_totale: ctx.quantita_totale, 
            sector: comp 
          });

          fornoMap = null;
          if (comp === 'focacceria') { 
            fornoMap = res && (res.availability_foc_map || res.availability_map_normalized); 
          } else { 
            fornoMap = res && (res.availability_map_normalized || res.availability_map || res.availability_map_with_request); 
          }
          fornoMap = _mapToUiFormat(fornoMap);

          window._consegneFornoMap = fornoMap;
          window._consegneFornoResponse = res;

          // Salva consegne_reg per uso da cassa_consegne.js
          if (res && res.consegne_reg) {
            window._lastConsegneReg = res.consegne_reg;
            _log('consegne_reg salvata in cache', { count: Object.keys(res.consegne_reg).length });
          }

          _log('Mappa forno caricata', { 
            keys: Object.keys(fornoMap || {}).length,
            freeSlots: Object.keys(fornoMap || {}).filter(function(k){ return (fornoMap[k]||{}).available; }).length
          });
          fornoMapLoaded = true;
          tryRender();
        } catch(err) {
          console.error('Errore caricamento mappa forno', err);
          window._consegneFornoMap = {};
          window._consegneFornoResponse = null;
          fornoMap = {};
          fornoMapLoaded = true;
          tryRender();
        }

        // Usa consegne_reg dalla risposta getAvailabilityMap (già caricata!)
        _log('Estrazione consegne da risposta API...');
        try {
          if (res && res.consegne_reg && typeof res.consegne_reg === 'object') {
            consegneReg = res.consegne_reg;
          } else if (res && res.availability_consegne_map) {
            // Fallback: costruisci da availability_consegne_map
            consegneReg = {};
            var acm = res.availability_consegne_map;
            Object.keys(acm).forEach(function(slot){
              var info = acm[slot];
              if (info && info.consegne && info.consegne.length > 0) {
                info.consegne.forEach(function(c){
                  if (c.id) {
                    consegneReg[c.id] = {
                      id: c.id,
                      orario_ritiro: slot + ':00',
                      orario_consegna: slot + ':00',
                      meta: {
                        zona: c.zona || '',
                        rider_num: c.rider || '',
                        rider_partenza: slot
                      }
                    };
                  }
                });
              }
            });
          }
        } catch(e) {
          _log('Errore estrazione consegne', e);
          consegneReg = null;
        }
        _log('Consegne estratte', { count: consegneReg ? Object.keys(consegneReg).length : 0 });
        consegneLoaded = true;
        tryRender();
      }

      return {
        openRiderTimePicker: openRiderTimePicker
      };
      
    // ============================================================
      // MODALITÀ SOLO VISUALIZZAZIONE - SENZA COMANDA
      // ============================================================

    

      async function openRiderTimePickerReadOnly(comp){
        comp = comp || 'pizzeria';
        var needMinutes = 1;
        var day = getDay();

        _log('openRiderTimePickerReadOnly', { comp: comp, day: day });

        var fornoMapLoaded = false;
        var consegneLoaded = false;
        var fornoMap = null;
        var consegneReg = null;

        function tryRender(){
          if (fornoMapLoaded && consegneLoaded) {
            var riderOccupancy = computeRiderOccupancy(consegneReg, 10);
            var riderSlots = buildRiderSlots(fornoMap, riderOccupancy, comp, needMinutes, ctx.prodotti || []);

            loadRiderNames(function(){
              ensureModal(comp, needMinutes);
              
              // Modifica titolo per modalità read-only
              var $title = $('#cassa-consegne-phase1').find('div').first().find('div').first();
              if ($title.length) {
                $title.html('<div style="font-weight:600;font-size:1.1rem;color:#333;">Orari Rider - Visualizzazione</div>' +
                  '<div style="font-size:0.85rem;color:#666;margin-top:4px;">Solo controllo slot liberi/occupati</div>');
              }

              renderGridReadOnly(riderSlots, comp, needMinutes);

              $('#cassa-consegne-phase1').show();
              document.body.style.overflow = 'hidden';
            });
          }
        }

        function renderGridReadOnly(riderSlots, comp, needMinutes){
          var $grid = $('#cassa-consegne-p1-grid');
          $grid.empty();

          var travelMin = 10;
          var shownCount = 0;
          var hiddenCount = 0;
          var busyCount = 0;
          var sameZoneCount = 0;

          var $container = $('<div style="display:flex;gap:16px;justify-content:center;align-items:flex-start;"></div>');

          Object.keys(riderSlots).forEach(function(riderNum){
            var slots = riderSlots[riderNum];
            if (!slots || slots.length === 0) return;

            var $col = $('<div style="flex:1;min-width:0;max-width:280px;display:flex;flex-direction:column;gap:8px;"></div>');
            $col.append('<div style="font-weight:600;font-size:0.9rem;color:#555;text-align:center;padding:6px;background:#f5f5f5;border-radius:4px;border:1px solid #ddd;">' + getRiderName(riderNum) + '</div>');

            slots.forEach(function(slot){
              var riderHHMM = slot.riderTime;
              var status = slot.status;

              if (!slot.hasFreeSlot) {
                hiddenCount++;
                return;
              }

              shownCount++;
              if (status === 'busy') busyCount++;
              if (status === 'same_zone') sameZoneCount++;

              // Semaforo forno
              var fornoStatus = 'green';
              var fornoEndMin = slot.fornoEndMin;
              var fornoStartMin = fornoEndMin - 10;
              var fornoFreeCount = 0;
              var fornoTotalCount = 0;

              if (fornoMap && typeof fornoMap === 'object') {
                Object.keys(fornoMap).forEach(function(k){
                  var slotMin = parseHmToMinutes(k);
                  if (slotMin !== null && slotMin >= fornoStartMin && slotMin <= fornoEndMin) {
                    fornoTotalCount++;
                    var info = fornoMap[k] || {};
                    if (info.available === true) fornoFreeCount++;
                  }
                });
              }

              if (fornoTotalCount > 0 && fornoFreeCount === 0) fornoStatus = 'red';
              else if (fornoTotalCount > 0 && fornoFreeCount < fornoTotalCount) fornoStatus = 'yellow';

              var dotColor = { 'green': '#4caf50', 'yellow': '#ff9800', 'red': '#f44336' }[fornoStatus] || '#4caf50';
              var dotHtml = '<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:' + dotColor + ';margin-left:6px;vertical-align:middle;box-shadow:0 0 2px rgba(0,0,0,0.3);"></span>';

              var style = levelStyle(status);
              var label = riderHHMM;
              if (status === 'busy') label += ' 🔒';
              if (status === 'same_zone') label += ' ❌';
              if (status === 'forno_full') label += ' 🚫';

              // Div non cliccabile invece di button
              var statusText = status === 'free' ? 'Libero' : (status === 'busy' ? 'Rider occupato' : 'Stessa zona');
              var $div = $('<div style="width:100%;padding:10px 12px;border-radius:6px;font-size:0.9rem;' + style + '">'
                + '<div style="font-weight:600;font-size:1.1rem;">' + label + dotHtml + '</div>'
                + '<div style="font-size:0.75rem;opacity:.9;margin-top:2px;">' + statusText + '</div>'
                + '</div>');

              $col.append($div);
            });

            $container.append($col);
          });

          $grid.append($container);

          var hint = document.getElementById('cassa-consegne-p1-hint');
          if (hint) {
            var msg = '<b>Modalità visualizzazione</b> - Nessuna comanda selezionata<br>';
            msg += 'Mostrati ' + shownCount + ' slot | ';
            msg += 'Nascosti: ' + hiddenCount + ' forno occupato, ' + sameZoneCount + ' stessa zona, ' + busyCount + ' rider occupati<br>';
            msg += '<b>Legenda:</b> 🟢 Libero | 🔴 Rider non rientrato | ❌ Stessa zona<br>';
            msg += '<b>Forno:</b> <span style="color:#4caf50;">●</span> Libero <span style="color:#ff9800;">●</span> Parziale <span style="color:#f44336;">●</span> Pieno';
            hint.innerHTML = msg;
          }
        }

        // Carica mappa forno
        try {
          if (!window.cassaOrariApi || typeof window.cassaOrariApi.getAvailabilityMap !== 'function') {
            alert('Modulo orari non caricato');
            return;
          }
          
          var res = await window.cassaOrariApi.getAvailabilityMap({ 
            day: day, 
            tipo: 'consegna', 
            prodotti: [], 
            include_request: false,
            stima_produzione_min: needMinutes,
            sector: comp 
          });

          fornoMap = res && (res.availability_map_normalized || res.availability_map || res.availability_map_with_request);
          fornoMap = _mapToUiFormat(fornoMap);
          window._consegneFornoMap = fornoMap;
          fornoMapLoaded = true;
          tryRender();
        } catch(err) {
          console.error('Errore caricamento mappa forno', err);
          fornoMap = {};
          fornoMapLoaded = true;
          tryRender();
        }

        // Carica consegne esistenti
        loadExistingConsegne(day, function(resp){
          consegneReg = (resp && resp.consegne_reg) ? resp.consegne_reg : null;
          consegneLoaded = true;
          tryRender();
        });
      }

      return {
        openRiderTimePicker: openRiderTimePicker,
        openRiderTimePickerReadOnly: openRiderTimePickerReadOnly
      };
    })();
    // ============================================================
    // FASE 2: MAPPA FORNO (usa mappa globale)
    // ============================================================
    var _consegnePhase2 = (function() {
      var _log = function(label, data) {
        try { console.log('[cassa_orari.controller.consegne.p2] ' + label, data || ''); } catch(e) {}
      };

      function openFornoMap(comp, riderTime, fornoMax, needMinutes, rider_num){
        rider_num = rider_num || '1';
        _log('openFornoMap', { comp: comp, riderTime: riderTime, fornoMax: fornoMax, needMinutes: needMinutes, rider_num: rider_num });

        var ctx = _getFormContext();
        if (!ctx.day) { 
          try { ctx.day = new Date().toISOString().slice(0,10); } catch(e) {} 
        }

        var map = window._consegneFornoMap;
        var sharedResponse = window._consegneFornoResponse;

        if (!map || typeof map !== 'object') {
          _log('ERRORE: window._consegneFornoMap non disponibile');
          alert('Errore: mappa forno non disponibile. Ricarica la pagina.');
          return;
        }

        _log('Mappa globale trovata', { keys: Object.keys(map).length });

        // FILTRA: mostra solo slot <= fornoMax
        var filteredMap = {};
        var fornoMaxMin = parseHmToMinutes(fornoMax);
        // Mostra sempre solo 10 minuti precedenti al fornoMax
        var minSlotMin = Math.max(0, fornoMaxMin - 10);
        Object.keys(map).forEach(function(k){
          var slotMin = parseHmToMinutes(k);
          if (slotMin !== null && slotMin <= fornoMaxMin && slotMin >= minSlotMin) {
            filteredMap[k] = map[k];
          }
        });

        _log('Mappa filtrata', { 
          originalKeys: Object.keys(map).length, 
          filteredKeys: Object.keys(filteredMap).length,
          fornoMax: fornoMax,
          freeInFiltered: Object.keys(filteredMap).filter(function(k){ return (filteredMap[k]||{}).available; }).length
        });

        if (Object.keys(filteredMap).length === 0) {
          alert('Nessuno slot forno disponibile entro ' + fornoMax + '.');
          _consegnePhase1.openRiderTimePicker(comp);
          return;
        }

        var title = 'Scegli forno end (' + (comp === 'focacceria' ? 'Focacceria' : 'Pizzeria') + ') — Rider parte: ' + riderTime;
        window.cassaOrariUi.showModal(title, ctx.day);

        window.cassaOrariUi.renderGrid(filteredMap, { 
          readonly: false, 
          sector: comp, 
          request: ctx, 
          onPick: function(hhmm, info){
            _log('Forno end selezionato', { fornoEnd: hhmm, riderTime: riderTime, info: info });

            var timeEl = document.getElementById('comanda-orario');
            if (timeEl) { 
              if (comp === 'focacceria' && info && info.orario_zona) { 
                timeEl.value = _focRitiroFromZoneSplit(info); 
              } else { 
                timeEl.value = hhmm; 
              } 
            }
            if (comp === 'focacceria') { 
              var z = info && (info.zona || info.zone); 
              var zoneEl = document.getElementById('comanda-zona'); 
              if (zoneEl && z !== undefined && z !== null && z !== '') { 
                zoneEl.value = String(z); 
              } 
            }

            try {
              if (!window._comandaMeta) window._comandaMeta = {};
              if (!window._comandaMeta.consegna) window._comandaMeta.consegna = {};
              window._comandaMeta.consegna.rider_num = rider_num;
              window._comandaMeta.consegna.rider_partenza = riderTime;
              window._comandaMeta.consegna.forno_end = hhmm;
              window._comandaMeta.consegna.tipo = 'consegna';

              // Helper per formattare date
              var day = (function(){
                var d = ($('#comanda-data').val() || '').trim();
                if (d && /^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
                var now = new Date();
                return now.getFullYear() + '-' + String(now.getMonth()+1).padStart(2,'0') + '-' + String(now.getDate()).padStart(2,'0');
              })();

              var fmtTime = function(dt) {
                return String(dt.getHours()).padStart(2,'0') + ':' + 
                       String(dt.getMinutes()).padStart(2,'0') + ':00';
              };

              if (comp === 'pizzeria') {
                if (!window._comandaMeta.pizzeria) window._comandaMeta.pizzeria = {};

                // Calcola i tempi in base al forno_end selezionato (hhmm)
                // Logica corretta: forno_end è il momento in cui la pizza ESCE dal forno
                // quindi: forno_start = forno_end - cookMin
                //         condimento_end = forno_start (inizia cottura quando finisce condimento)
                //         condimento_start = condimento_end - prepMin
                var cookMin = 1; // default pizzeria: 1 min cottura
                var prepMin = 1; // default pizzeria: 1 min condimento per pizza

                // Se abbiamo i tempi dalla risposta API, usali
                if (sharedResponse && sharedResponse.metaPiz && typeof sharedResponse.metaPiz === 'object') {
                  cookMin = parseInt(sharedResponse.metaPiz.cook_min) || 1;
                  prepMin = parseInt(sharedResponse.metaPiz.prep_min) || 1;
                } else if (sharedResponse && sharedResponse.need_minutes) {
                  // Fallback: deduci da need_minutes
                  var nm = parseInt(sharedResponse.need_minutes) || 2;
                  cookMin = 1;
                  prepMin = Math.max(1, nm - cookMin);
                }

                // Calcola le date dal forno_end selezionato (hhmm = forno_end)
                var fornoEndDt = new Date(day + 'T' + hhmm + ':00');
                // forno_start = quando la pizza ENTRA nel forno = forno_end - cookMin
                var fornoStartDt = new Date(fornoEndDt.getTime() - cookMin * 60000);
                // condimento finisce quando inizia la cottura = forno_start
                var condEndDt = new Date(fornoStartDt.getTime());
                // condimento inizia = fine condimento - prepMin
                var condStartDt = new Date(condEndDt.getTime() - prepMin * 60000);

                // Salva i tempi calcolati dal forno_end selezionato
                window._comandaMeta.pizzeria.forno_end = day + ' ' + fmtTime(fornoEndDt);
                window._comandaMeta.pizzeria.forno_start = day + ' ' + fmtTime(fornoStartDt);
                window._comandaMeta.pizzeria.condimento_end = day + ' ' + fmtTime(condEndDt);
                window._comandaMeta.pizzeria.condimento_start = day + ' ' + fmtTime(condStartDt);

                window._comandaMeta.pizzeria.orario_selezionato = hhmm;
                window._comandaMeta.pizzeria.orario_selezionato_tipo = 'forno_end';
                window._comandaMeta.pizzeria.tipo = 'consegna';
                window._comandaMeta.pizzeria.settore = 'pizzeria';
                window._comandaMeta.pizzeria.stato = 'attesa';
                window._comandaMeta.pizzeria.rider_num = rider_num;
                window._comandaMeta.pizzeria.rider_partenza = riderTime;
                window._comandaMeta.pizzeria.cook_min = cookMin;
                window._comandaMeta.pizzeria.prep_min = prepMin;
                window._comandaMeta.pizzeria.durata_min = prepMin + cookMin;
                window._comandaMeta.pizzeria.quantita_totale = sharedResponse && sharedResponse.metaPiz ? (sharedResponse.metaPiz.quantita_totale || 0) : 0;
                window._comandaMeta.pizzeria.prod_count = sharedResponse && sharedResponse.metaPiz ? (sharedResponse.metaPiz.prod_count || 0) : 0;

              } else {
                if (!window._comandaMeta.focacceria) window._comandaMeta.focacceria = {};

                // Stesso calcolo per focacceria
                var cookMin = 10; // default focacceria: 10 min cottura
                var prepMin = 1;  // default focacceria: 1 min condimento per 0.5kg

                if (sharedResponse && sharedResponse.metaFoc && typeof sharedResponse.metaFoc === 'object') {
                  cookMin = parseInt(sharedResponse.metaFoc.cook_min) || 10;
                  prepMin = parseInt(sharedResponse.metaFoc.prep_min) || 1;
                } else if (sharedResponse && sharedResponse.need_minutes) {
                  var nm = parseInt(sharedResponse.need_minutes) || 11;
                  cookMin = 10;
                  prepMin = Math.max(1, nm - cookMin);
                }

                var fornoEndDt = new Date(day + 'T' + hhmm + ':00');
                var fornoStartDt = new Date(fornoEndDt.getTime() - cookMin * 60000);
                var condEndDt = new Date(fornoStartDt.getTime());
                var condStartDt = new Date(condEndDt.getTime() - prepMin * 60000);

                window._comandaMeta.focacceria.forno_end = day + ' ' + fmtTime(fornoEndDt);
                window._comandaMeta.focacceria.forno_start = day + ' ' + fmtTime(fornoStartDt);
                window._comandaMeta.focacceria.condimento_end = day + ' ' + fmtTime(condEndDt);
                window._comandaMeta.focacceria.condimento_start = day + ' ' + fmtTime(condStartDt);

                window._comandaMeta.focacceria.orario_selezionato = hhmm;
                window._comandaMeta.focacceria.orario_selezionato_tipo = 'forno_end';
                if (info && info.zona) { 
                  window._comandaMeta.focacceria.zona_selezionata = info.zona; 
                  window._comandaMeta.focacceria.orario_zona = info.orario_zona; 
                  window._comandaMeta.focacceria.orario_base = info.orario_base; 
                }
                window._comandaMeta.focacceria.tipo = 'consegna';
                window._comandaMeta.focacceria.settore = 'focacceria';
                window._comandaMeta.focacceria.stato = 'attesa';
                window._comandaMeta.focacceria.rider_num = rider_num;
                window._comandaMeta.focacceria.rider_partenza = riderTime;
                window._comandaMeta.focacceria.cook_min = cookMin;
                window._comandaMeta.focacceria.prep_min = prepMin;
                window._comandaMeta.focacceria.durata_min = prepMin + cookMin;
                window._comandaMeta.focacceria.quantita_totale = sharedResponse && sharedResponse.metaFoc ? (sharedResponse.metaFoc.quantita_totale || 0) : 0;
                window._comandaMeta.focacceria.prod_count = sharedResponse && sharedResponse.metaFoc ? (sharedResponse.metaFoc.prod_count || 0) : 0;
              }

              _log('Meta salvati', window._comandaMeta);
            } catch(e) { 
              console.error('Errore salvataggio meta', e); 
            }

            window.cassaOrariUi.hideModal();
          }
        });
      }

      function parseHmToMinutes(hm){
        var p = String(hm||'').split(':');
        if (p.length < 2) return null;
        var h = parseInt(p[0],10), m = parseInt(p[1],10);
        if (!isFinite(h) || !isFinite(m)) return null;
        return h*60 + m;
      }

      return {
        openFornoMap: openFornoMap
      };
    })();

    // ============================================================
    // GESTIONE CLICK BOTTONE ORARIO
    // ============================================================
      function _handleOrarioBtnClick(e){
      try {
        e.preventDefault();
        var tipo = ($('#comanda-tipo').val() || 'ritiro');
        _log('>>> CLICK #comanda-orario-btn', { tipo: tipo, timestamp: Date.now() });

        if (String(tipo) === 'consegna') {
          _log('Tipo = CONSEGNA, avvio fase 1: scelta orario rider...');
          var ctx = _getFormContext();
          var comp = _detectSector(ctx.prodotti);
          if (comp === 'combined') comp = 'pizzeria';
          _consegnePhase1.openRiderTimePicker(comp);
          return;
        }

        _log('Tipo = RITIRO, rilevo settore...');
        var ctx = _getFormContext();
        var comp = _detectSector(ctx.prodotti);
        _log('Settore rilevato', { comp: comp, prodotti: ctx.prodotti });
        
        if (comp === 'combined') {
          _log('Apro picker combinato pizzeria+focacceria');
          openPickerCombined();
        } else {
          window.cassaOpenOrariPicker(comp);
        }

      } catch(err) {
        console.error('[cassa_orari.controller] ERRORE in _handleOrarioBtnClick:', err);
      }
    }

    function bind(){
      if (!window.jQuery) { 
        _log('ERRORE: jQuery non disponibile!'); 
        return; 
      }
      var $ = window.jQuery;
      _log('bind() chiamato, jQuery disponibile');

      window.cassaOpenOrariReadOnly = function(comp){ 
        comp = _normalizeComp(comp); 
        return openReadOnly(comp); 
      };
      window.cassaOpenOrariPicker = function(comp){ 
        comp = _normalizeComp(comp); 
        return openPicker(comp); 
      };

      $(document).off('click.cassaOrariBtnPiz').on('click.cassaOrariBtnPiz', '#btn-lista-orari-pizzeria', function(e){ 
        try { e.preventDefault(); } catch(_) {} 
        window.cassaOpenOrariReadOnly('pizzeria'); 
      });
      $(document).off('click.cassaOrariBtnFoc').on('click.cassaOrariBtnFoc', '#btn-lista-orari-focacceria', function(e){ 
        try { e.preventDefault(); } catch(_) {} 
        window.cassaOpenOrariReadOnly('focacceria'); 
      });
      // Bottone mappa rider readonly
      $(document).off('click.cassaOrariBtnRider').on('click.cassaOrariBtnRider', '#btn-orari-rider', function(e){ 
        try { e.preventDefault(); } catch(_) {} 
        try {
          if (window.cassaOrariReadOnly && typeof window.cassaOrariReadOnly.open === 'function') {
            window.cassaOrariReadOnly.open('pizzeria');
          } else if (window.cassaOrariController && window.cassaOrariController.consegnePhase1 && typeof window.cassaOrariController.consegnePhase1.openRiderTimePickerReadOnly === 'function') {
            window.cassaOrariController.consegnePhase1.openRiderTimePickerReadOnly('pizzeria');
          } else {
            console.error('[cassa_orari.controller] Nessun modulo rider readonly disponibile');
          }
        } catch(err) { console.error('[cassa_orari.controller] Errore apertura rider readonly', err); }
      });

      _log('Registrazione handler unificato #comanda-orario-btn...');
      $(document).off('click.cassaOrariPick');
      $(document).off('click.cassaConsegneOpen');
      $(document).on('click.cassaOrariUnified', '#comanda-orario-btn', _handleOrarioBtnClick);
      _log('Handler unificato registrato con namespace click.cassaOrariUnified');
    }

    window.cassaOrariController = window.cassaOrariController || {};
    window.cassaOrariController.openReadOnly = openReadOnly;
    window.cassaOrariController.openPicker = openPicker;
    window.cassaOrariController.openPickerCombined = openPickerCombined;
    window.cassaOrariController._detectSector = _detectSector;
    window.cassaOrariController.handleOrarioBtnClick = _handleOrarioBtnClick;
    window.cassaOrariController.consegnePhase1 = _consegnePhase1;
    window.cassaOrariController.consegnePhase2 = _consegnePhase2;

    try {
      if (window.jQuery) { 
        _log('jQuery presente, avvio bind...'); 
        window.jQuery(bind); 
      }
      else if (document.readyState === 'loading') { 
        _log('Document loading, aspetto DOMContentLoaded...'); 
        document.addEventListener('DOMContentLoaded', bind); 
      }
      else { 
        _log('Document ready, bind diretto'); 
        bind(); 
      }
    } catch(e) { 
      _log('ERRORE inizializzazione:', e); 
    }

    try { 
      console.log('[cassa_orari.controller] loaded v8 - slot ogni 5min, fornoEnd = rider - 2min'); 
    } catch(e) {}

})(window);