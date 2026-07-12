<?php
// pages/api/comande/actions/update_comanda.php
require_once __DIR__ . '/../../../../db.php';
require_once __DIR__ . '/produzione_db.php';

if (!function_exists('cassa_apply_zone_split_ritiro')) {
  /**
   * Quando la focacceria è splittata su più zone forno, l'orario_ritiro
   * effettivo è lo slot dell'ULTIMA zona allocata (lo slot selezionato più il
   * distacco fra la prima e l'ultima zona). NON viene aggiunto il cook_time:
   * lo slot selezionato/splittato è definitivo.
   */
  function cassa_apply_zone_split_ritiro(?string $orarioRitiro, $meta): ?string {
    if (empty($orarioRitiro) || !is_array($meta)) return $orarioRitiro;
    $foc = $meta['foc'] ?? $meta['focacceria'] ?? null;
    if (!is_array($foc)) return $orarioRitiro;

    $zi = (isset($foc['forno_zone_info']) && is_array($foc['forno_zone_info'])) ? $foc['forno_zone_info'] : [];
    $zoneSlots = (isset($zi['zone_slots']) && is_array($zi['zone_slots'])) ? $zi['zone_slots'] : [];

    // Delta reale fra la prima e l'ultima zona allocata (gestisce anche eventuali salti)
    $minStart = null; $maxStart = null;
    foreach ($zoneSlots as $zs) {
      if (!is_array($zs) || empty($zs['start'])) continue;
      try { $s = new DateTime((string)$zs['start']); } catch (Throwable $_) { continue; }
      if ($minStart === null || $s < $minStart) $minStart = $s;
      if ($maxStart === null || $s > $maxStart) $maxStart = $s;
    }

    $shiftMin = null;
    if ($minStart && $maxStart) {
      $shiftMin = (int) round(($maxStart->getTimestamp() - $minStart->getTimestamp()) / 60);
    } else {
      $nZones = count($zoneSlots);
      if ($nZones < 1) $nZones = (int) ($foc['req_zones'] ?? 0);
      $stagger = (int) ($zi['zone_stagger_min'] ?? 1);
      if ($stagger <= 0) $stagger = 1;
      if ($nZones > 1) $shiftMin = ($nZones - 1) * $stagger;
    }

    if (!$shiftMin || $shiftMin <= 0) return $orarioRitiro;
    try {
      $dt = new DateTime($orarioRitiro);
      $dt->modify('+' . $shiftMin . ' minutes');
      return $dt->format('Y-m-d H:i:s');
    } catch (Throwable $_) {
      return $orarioRitiro;
    }
  }
}

function generaNoteModifica(array $vecchiProdotti, array $nuoviProdotti, ?array $vecchioRow, array $nuoviDati): string {
    $noteMod = [];
    $vecchiById = []; $nuoviById = [];
    foreach ($vecchiProdotti as $p) { $k = $p['id'] ?? null; if ($k) $vecchiById[$k] = $p; }
    foreach ($nuoviProdotti as $p) { $k = $p['id'] ?? null; if ($k) $nuoviById[$k] = $p; }
    foreach ($nuoviById as $k => $p) {
        if (!isset($vecchiById[$k])) {
            $noteMod[] = "MOD Aggiunta " . ($p['nome'] ?? 'Prodotto') . (($p['count'] ?? 1) > 1 ? " (x" . ($p['count'] ?? 1) . ")" : "");
        } elseif (($p['count'] ?? 1) > ($vecchiById[$k]['count'] ?? 1)) {
            $diff = ($p['count'] ?? 1) - ($vecchiById[$k]['count'] ?? 1);
            $noteMod[] = "MOD Aggiunta " . ($p['nome'] ?? 'Prodotto') . " (x$diff)";
        }
    }
    foreach ($vecchiById as $k => $p) {
        if (!isset($nuoviById[$k])) {
            $noteMod[] = "MOD Eliminata " . ($p['nome'] ?? 'Prodotto');
        } elseif (($p['count'] ?? 1) > ($nuoviById[$k]['count'] ?? 1)) {
            $diff = ($p['count'] ?? 1) - ($nuoviById[$k]['count'] ?? 1);
            $noteMod[] = "MOD Rimossa " . ($p['nome'] ?? 'Prodotto') . " (x$diff)";
        }
    }
    return implode(", ", $noteMod);
}

function ricalcolaMetaModifica(array $metaVecchio, array $prodotti, string $orarioRitiro): array {
    if (empty($metaVecchio) || !is_array($metaVecchio)) return $metaVecchio;
    $totalQta = 0;
    foreach ($prodotti as $p) { $totalQta += (int)($p['count'] ?? $p['qta'] ?? 1); }
    if ($totalQta === 0) return $metaVecchio;
    $prepMin = $totalQta;
    $cookMin = max(1, (int)ceil($totalQta / 3));
    if (!empty($metaVecchio['piz']) && is_array($metaVecchio['piz'])) {
        $metaVecchio['piz']['quantita_totale'] = $totalQta;
        $metaVecchio['piz']['prod_count'] = $totalQta;
        $metaVecchio['piz']['prep_min'] = $prepMin;
        $metaVecchio['piz']['cook_min'] = $cookMin;
        $metaVecchio['piz']['modificata'] = true;
        $metaVecchio['piz']['prep_slots'] = $prepMin;
        $metaVecchio['piz']['cook_slots'] = $cookMin;
        $metaVecchio['piz']['total_slots'] = $prepMin + $cookMin;
        $fornoEndStr = $metaVecchio['piz']['forno_end'] ?? $orarioRitiro;
        if ($fornoEndStr) {
            try {
                $dt = new DateTime($fornoEndStr);
                $fornoStart = clone $dt;
                if ($cookMin > 1) $fornoStart->modify('-' . ($cookMin - 1) . ' minutes');
                $condEnd = clone $fornoStart;
                $condStart = clone $condEnd;
                if ($prepMin > 1) $condStart->modify('-' . ($prepMin - 1) . ' minutes');
                $condSlots = [];
                $cs = new DateTime($condStart->format('Y-m-d H:i:s'));
                for ($i = 0; $i < $prepMin; $i++) {
                    $slot = clone $cs;
                    $slot->modify('+' . $i . ' minutes');
                    $condSlots[] = $slot->format('H:i');
                }
                $metaVecchio['piz']['condimento_slots'] = $condSlots;
                $metaVecchio['piz']['forno_slot'] = $fornoStart->format('H:i');
                $metaVecchio['piz']['ritiro_slot'] = $metaVecchio['piz']['forno_slot'];
                $metaVecchio['piz']['forno_start'] = $fornoStart->format('Y-m-d H:i:s');
                $metaVecchio['piz']['condimento_end'] = $condEnd->format('Y-m-d H:i:s');
                $metaVecchio['piz']['condimento_start'] = $condStart->format('Y-m-d H:i:s');
            } catch (Throwable $ePiz) {}
        }
    }
    if (!empty($metaVecchio['foc']) && is_array($metaVecchio['foc'])) {
        $metaVecchio['foc']['quantita_totale'] = $totalQta;
        $metaVecchio['foc']['prod_count'] = $totalQta;
        $metaVecchio['foc']['modificata'] = true;
    }
    return $metaVecchio;
}

$id = (int)($_POST['id'] ?? 0);
$data = json_decode($_POST['data'] ?? '', true);
error_log("UPDATE_COMANDA_START: id=$id, data_keys=" . implode(',', array_keys($data)));

if ($id <= 0 || !is_array($data)) { 
    echo json_encode(['success'=>false,'error'=>'Dati non validi']); 
    exit; 
}

$data['tipo'] = (($data['tipo'] ?? 'ritiro') === 'consegna') ? 'consegna' : 'ritiro';
$tipo = $data['tipo'];

$forbidden = ['forno_meta','production_reg','production_meta','durata_min','stima_produzione_min','saved_forno_end','_last_recalc_forno_end','production_state'];
foreach ($forbidden as $k) if (isset($data[$k])) unset($data[$k]);

$metaResponse = null;
if (isset($data['meta']) && is_array($data['meta']) && !empty($data['meta'])) {
  $metaResponse = $data['meta'];
}

$vecchiProdotti = [];
$vecchioMeta = [];
$vecchiaRowNote = null;
$orarioVecchioPrima = null;

try {
  $stmtOld = $pdo->prepare('SELECT prodotti, tipo, orario_ritiro, orario_consegna, note_comanda FROM comande WHERE id = ?');
  $stmtOld->execute([$id]);
  $oldRow = $stmtOld->fetch(PDO::FETCH_ASSOC);
  
  if ($oldRow) {
    $vecchiProdotti = json_decode($oldRow['prodotti'] ?? '[]', true) ?: [];
    $vecchiaRowNote = $oldRow;
    $orarioVecchioPrima = $oldRow['orario_ritiro'] ?? $oldRow['orario_consegna'] ?? null;
    error_log("UPDATE_COMANDA: letto OK - vecchiProdotti=" . count($vecchiProdotti));
    
    // Leggi meta dal DB
    if (!empty($orarioVecchioPrima)) {
      try {
        list($day, $slotKey) = _prodDb_getGiornoSlot($orarioVecchioPrima);
        $entries = prodDb_getByGiornoSlot($day, $slotKey, $pdo);
        foreach ($entries as $entry) {
          if ($entry['id'] == $id) {
            $vecchioMeta = $entry['meta'];
            break;
          }
        }
      } catch (Throwable $eJson) {}
    }
  }
} catch (Throwable $eOld) {}

$userSet = !empty($data['user_set_time']);
$orR = $data['orario_ritiro'] ?? null;
$orC = $data['orario_consegna'] ?? null;
if ($userSet) {
  if ($tipo === 'ritiro') $orC = null;
  else $orR = null;
} else {
  $orR = ($tipo === 'ritiro') ? ($orR ?: null) : null;
  $orC = ($tipo === 'consegna') ? ($orC ?: null) : null;
}
// Focaccia splittata su più zone: usa lo slot dell'ultima zona come orario_ritiro
if ($orR !== null) $orR = cassa_apply_zone_split_ritiro($orR, $metaResponse);

$data['orario_ritiro'] = $orR;
$data['orario_consegna'] = $orC;

$prodottiJson = json_encode($data['prodotti'] ?? [], JSON_UNESCAPED_UNICODE);
if ($prodottiJson === false) {
  echo json_encode(['success'=>false,'error'=>'Prodotti non validi']);
  exit;
}

$prodottiNuovi = $data['prodotti'] ?? [];
function _prodottiKey(array $prodotti): string {
    $parts = [];
    foreach ($prodotti as $p) {
        $parts[] = ($p['id'] ?? '?') . ':' . ($p['count'] ?? 1) . ':' . ($p['nome'] ?? '');
    }
    sort($parts);
    return implode(',', $parts);
}
$prodottiCambiati = _prodottiKey($vecchiProdotti) !== _prodottiKey($prodottiNuovi);
error_log("UPDATE_COMANDA: prodottiCambiati=" . ($prodottiCambiati ? 'SI' : 'NO'));

$data['is_modifica'] = true;

$noteDalDb = trim($vecchiaRowNote['note_comanda'] ?? '');
$noteDalForm = trim($data['note_comanda'] ?? '');
$noteEsistente = $noteDalForm ?: $noteDalDb;
$noteAggiuntive = '';

if ($vecchiaRowNote) {
    $oldOrarioFull = $vecchiaRowNote['orario_ritiro'] ?? $vecchiaRowNote['orario_consegna'] ?? 'NULL';
    $newOrarioFull = $data['orario_ritiro'] ?? $data['orario_consegna'] ?? 'NULL';
    
    if ($prodottiCambiati) {
        $noteProd = generaNoteModifica($vecchiProdotti, $prodottiNuovi, $vecchiaRowNote, $data);
        if ($noteProd && strpos($noteEsistente, $noteProd) === false) {
            $noteAggiuntive .= ($noteAggiuntive ? " | " : "") . $noteProd;
        }
    }
    
    if ($oldOrarioFull && $newOrarioFull && $oldOrarioFull !== $newOrarioFull) {
        $oldHHMM = preg_match('/\d{2}:\d{2}/', $oldOrarioFull, $m) ? $m[0] : $oldOrarioFull;
        $newHHMM = preg_match('/\d{2}:\d{2}/', $newOrarioFull, $m) ? $m[0] : $newOrarioFull;
        $notaOrario = "MOD Orario $oldHHMM->$newHHMM";
        if (strpos($noteEsistente, $notaOrario) === false) {
            $noteAggiuntive .= ($noteAggiuntive ? " | " : "") . $notaOrario;
        }
    }
    
    if ($noteAggiuntive) {
        if ($noteEsistente) {
            $data['note_comanda'] = $noteEsistente . " | " . $noteAggiuntive;
        } else {
            $data['note_comanda'] = $noteAggiuntive;
        }
    } else {
        if ($noteEsistente && empty($noteDalForm)) {
            $data['note_comanda'] = $noteEsistente;
        }
    }
}

$prezzoTotale = isset($data['prezzo_totale']) ? floatval($data['prezzo_totale']) : 0;

try {
  $sql = 'UPDATE comande SET orario_ritiro=?,orario_consegna=?,tipo=?,cliente_id=?,cliente_nome=?,cliente_cognome=?,cliente_telefono=?,prodotti=?,note_comanda=?,stato=?,totale=? WHERE id=?';
  $stmt = $pdo->prepare($sql);
  $ok = $stmt->execute([
    $orR, $orC, $tipo,
    $data['cliente_id'] ?? null,
    $data['cliente_nome'] ?? null,
    $data['cliente_cognome'] ?? null,
    $data['cliente_telefono'] ?? null,
    $prodottiJson,
    $data['note_comanda'] ?? '',
    $data['stato'] ?? 'attesa',
    $prezzoTotale,
    $id
  ]);
} catch (Throwable $e) {
  error_log("UPDATE_COMANDA: ERRORE DB UPDATE: " . $e->getMessage());
  echo json_encode(['success'=>false,'error'=>'Update fallita']);
  exit;
}

if (empty($ok)) {
  echo json_encode(['success'=>false,'error'=>'Update fallita']);
  exit;
}

error_log("UPDATE_COMANDA: DB UPDATE OK id=$id");

$stmt2 = $pdo->prepare('SELECT * FROM comande WHERE id = ?');
$stmt2->execute([$id]);
$row = $stmt2->fetch(PDO::FETCH_ASSOC) ?: null;

// ================================================================
// POST-SYNC: aggiorna DB production_pizzeria
// ================================================================
error_log("UPDATE_COMANDA: post-sync check - prodottiCambiati=" . ($prodottiCambiati ? 'SI' : 'NO'));

if ($prodottiCambiati) {
    // >>> CORREZIONE: usa meta dal frontend se presente <<<
    $metaToSave = null;
    if (!empty($metaResponse) && is_array($metaResponse)) {
        $metaToSave = $metaResponse;
        if (!isset($metaToSave['piz']) && isset($metaToSave['pizzeria'])) {
            $metaToSave['piz'] = $metaToSave['pizzeria'];
        }
        if (!isset($metaToSave['foc']) && isset($metaToSave['focacceria'])) {
            $metaToSave['foc'] = $metaToSave['focacceria'];
        }
        // Aggiorna quantità se prodotti cambiati
        $totalQta = 0;
        foreach ($prodottiNuovi as $p) {
            $totalQta += (int)($p['count'] ?? $p['qta'] ?? 1);
        }
        if (isset($metaToSave['piz']) && is_array($metaToSave['piz'])) {
            $metaToSave['piz']['quantita_totale'] = $totalQta;
            $metaToSave['piz']['prod_count'] = $totalQta;
            $metaToSave['piz']['modificata'] = true;
        }
        if (isset($metaToSave['foc']) && is_array($metaToSave['foc'])) {
            $metaToSave['foc']['modificata'] = true;
        }
        error_log("UPDATE_COMANDA: uso meta frontend, hasPiz=" . (isset($metaToSave['piz'])?'SI':'NO') . ", hasFoc=" . (isset($metaToSave['foc'])?'SI':'NO'));
    }
    
    if (!empty($metaToSave)) {
        try {
            list($day, $slotKey) = _prodDb_getGiornoSlot($row['orario_ritiro'] ?? date('Y-m-d'));
            prodDb_save($day, $slotKey, $id, $metaToSave, $prodottiNuovi, $tipo, $pdo);
            error_log("UPDATE_COMANDA: meta salvato da frontend");
        } catch (Throwable $e) {
            error_log("UPDATE_COMANDA: ERRORE salvataggio meta frontend: " . $e->getMessage());
            _prod_update_for_comanda($pdo, $row);
        }
    } else {
        _prod_update_for_comanda($pdo, $row);
    }
    // <<< FINE CORREZIONE <<<
    
    // Leggi il meta aggiornato per la risposta
    try {
        list($day, $slotKey) = _prodDb_getGiornoSlot($row['orario_ritiro'] ?? date('Y-m-d'));
        $entries = prodDb_getByGiornoSlot($day, $slotKey, $pdo);
        foreach ($entries as $entry) {
            if ($entry['id'] == $id) {
                $row['forno_meta'] = json_encode($entry['meta']);
                break;
            }
        }
    } catch (Throwable $e) {
        error_log("UPDATE_COMANDA: ERRORE lettura meta aggiornato: " . $e->getMessage());
    }
}

error_log("UPDATE_COMANDA: orarioVecchioPrima=$orarioVecchioPrima, orarioRitiro=" . ($row['orario_ritiro'] ?? 'NULL'));

if ($orarioVecchioPrima && $row['orario_ritiro'] && $orarioVecchioPrima !== $row['orario_ritiro']) {
    error_log("UPDATE_COMANDA: CAMBIO ORARIO - da $orarioVecchioPrima a " . $row['orario_ritiro']);
    
    try {
        // Rimuovi da vecchio slot
        list($dayOld, $slotKeyOld) = _prodDb_getGiornoSlot($orarioVecchioPrima);
        prodDb_deleteBySlot($dayOld, $slotKeyOld, $id, $pdo);
        
        // >>> CORREZIONE: usa meta dal frontend per il nuovo slot <<<
        $metaToSave = null;
        if (!empty($metaResponse) && is_array($metaResponse)) {
            $metaToSave = $metaResponse;
            if (!isset($metaToSave['piz']) && isset($metaToSave['pizzeria'])) {
                $metaToSave['piz'] = $metaToSave['pizzeria'];
            }
            if (!isset($metaToSave['foc']) && isset($metaToSave['focacceria'])) {
                $metaToSave['foc'] = $metaToSave['focacceria'];
            }
            // Aggiorna forno_end con il nuovo orario
            $newOrario = $row['orario_ritiro'];
            if (isset($metaToSave['piz']) && is_array($metaToSave['piz'])) {
                $metaToSave['piz']['forno_end'] = $newOrario;
                $metaToSave['piz']['modificata'] = true;
            }
            if (isset($metaToSave['foc']) && is_array($metaToSave['foc'])) {
                $metaToSave['foc']['forno_end'] = $newOrario;
                $metaToSave['foc']['modificata'] = true;
            }
            error_log("UPDATE_COMANDA: meta spostato con piz+foc da frontend");
        }
        
        if (!empty($metaToSave)) {
            list($dayNew, $slotKeyNew) = _prodDb_getGiornoSlot($row['orario_ritiro']);
            prodDb_save($dayNew, $slotKeyNew, $id, $metaToSave, $prodottiNuovi, $tipo, $pdo);
        } else {
            _prod_update_for_comanda($pdo, $row);
        }
        // <<< FINE CORREZIONE <<<
        
        error_log("UPDATE_COMANDA: Meta ricreato per nuovo orario");
    } catch (Throwable $eSlot) {
        error_log("UPDATE_COMANDA: ERRORE gestione slot: " . $eSlot->getMessage());
    }
}

// Risposta
$resp = ['success'=>true,'comanda'=>$row,'suggest'=>null,'saved_forno_end'=>null];
if ($metaResponse) $resp['meta'] = $metaResponse;
echo json_encode($resp);
exit;