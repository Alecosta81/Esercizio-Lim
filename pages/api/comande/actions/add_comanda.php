<?php
// pages/api/comande/actions/add_comanda.php
// FIX: Gestione completa consegne con orario_ritiro (forno) + orario_consegna (cliente)
/** @var PDO $pdo */
require_once __DIR__ . '/../../../../db.php';
require_once __DIR__ . '/../../../../lib/produzione_orari_impl.php';

if (!function_exists('debug_log')) {
  function debug_log($message) {
    try {
      if (is_resource($message) || is_callable($message)) {
        // avoid trying to json-encode resources/callables
        error_log('[debug_log] (non-serializable message)');
        return;
      }
      $out = is_string($message) ? $message : json_encode($message, JSON_UNESCAPED_UNICODE);
      if ($out === false) $out = '[debug_log] (json encode error)';
      error_log('[debug_log] ' . $out);
    } catch (Throwable $_) {
      // tolerate any logging failures
    }
  }
}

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
      // Fallback: (n_zone - 1) * stagger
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

$raw = $_POST['data'] ?? '';
debug_log(['add_payload'=>is_string($raw)?substr($raw,0,2000):null]);
$data = json_decode($raw, true);
if (!is_array($data)) { echo json_encode(['success'=>false,'error'=>'Dati non validi']); exit; }

// Normalizza tipo
$data['tipo'] = (($data['tipo'] ?? 'ritiro') === 'consegna') ? 'consegna' : 'ritiro';
$tipo = $data['tipo'];

// Sanitizzazione - FIX: rimosso 'meta' dalla lista forbidden
$forbidden = ['forno_meta','production_reg','production_meta','durata_min','stima_produzione_min','saved_forno_end','_last_recalc_forno_end','production_state'];
foreach ($forbidden as $k) if (isset($data[$k])) unset($data[$k]);

// Salva meta per includerlo nella risposta (NON nel DB)
$metaResponse = null;
if (isset($data['meta']) && is_array($data['meta']) && !empty($data['meta'])) {
  $metaResponse = $data['meta'];
}

// ================================================================
// FIX CRITICO: Gestione orari per ritiro e consegna
// ================================================================
// orario_ritiro = SEMPRE uscita forno (per calcolo produzione)
// orario_consegna = SOLO per consegne, orario consegna al cliente
//
// Per consegna: orario_ritiro (forno_end) + orario_consegna (cliente)
// Per ritiro:   orario_ritiro (forno_end) + orario_consegna = null
// ================================================================

$userSet = !empty($data['user_set_time']);

$orR = !empty($data['orario_ritiro']) ? $data['orario_ritiro'] : null;
$orC = !empty($data['orario_consegna']) ? $data['orario_consegna'] : null;

if ($tipo === 'consegna') {
  // Per consegna: entrambi gli orari devono essere presenti
  // orario_ritiro = uscita forno (calcolato o selezionato)
  // orario_consegna = orario consegna al cliente
  if (empty($orR)) {
    // Se non c'è orario_ritiro, usa orario_consegna come fallback (forno_end = consegna)
    $orR = $orC;
  }
} else {
  // Per ritiro: solo orario_ritiro
  $orC = null;
}

// Focaccia splittata su più zone: usa lo slot dell'ultima zona come orario_ritiro
$orR = cassa_apply_zone_split_ritiro($orR, $metaResponse);

$data['orario_ritiro'] = $orR;
$data['orario_consegna'] = $orC;

// Validazione: almeno un prodotto richiesto
$prodotti = $data['prodotti'] ?? [];
if (empty($prodotti) || !is_array($prodotti) || count($prodotti) === 0) {
    echo json_encode(['success'=>false,'error'=>'Aggiungi almeno un prodotto alla comanda']);
    exit;
}

$prodottiJson = json_encode($data['prodotti'] ?? [], JSON_UNESCAPED_UNICODE);
if ($prodottiJson === false) {
  echo json_encode(['success'=>false,'error'=>'Prodotti non validi']);
  exit;
}

$stato = $data['stato'] ?? 'attesa';

try {
  $sched = function_exists('schedule_comanda_server') ? schedule_comanda_server($pdo, $data) : [];
  if (!isset($data['forno_meta']) || !is_array($data['forno_meta'])) $data['forno_meta'] = [];
  foreach (['condimento_start','condimento_end','forno_start','forno_end'] as $k) {
    if (!empty($sched['forno_meta'][$k])) $data['forno_meta'][$k] = $sched['forno_meta'][$k];
  }

  // INSERT con fallback se la colonna user_set_time non esiste
  $hasUserSetCol = false;
  try {
    if ($pdo instanceof PDO) {
      // Use a direct metadata query to avoid relying on db_has_column signature
      $stmt = $pdo->prepare("SHOW COLUMNS FROM comande LIKE ?");
      $stmt->execute(['user_set_time']);
      $hasUserSetCol = ($stmt->fetch(PDO::FETCH_ASSOC) !== false);
    } else {
      $hasUserSetCol = false;
    }
  } catch (Throwable $_) {
    $hasUserSetCol = false;
  }

  $prezzoTotale = isset($data['prezzo_totale']) ? floatval($data['prezzo_totale']) : 0;
error_log('[add_comanda] prezzo_totale ricevuto: ' . ($data['prezzo_totale'] ?? 'NON PRESENTE') . ' | Valore: ' . $prezzoTotale);

  if ($hasUserSetCol) {
    $sql='INSERT INTO comande (orario_ritiro,orario_consegna,tipo,cliente_id,cliente_nome,cliente_cognome,cliente_telefono,prodotti,note_comanda,stato,user_set_time,totale) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)';
    $stmt=$pdo->prepare($sql);
    $ok=$stmt->execute([$orR,$orC,$tipo,$data['cliente_id']??null,$data['cliente_nome']??null,$data['cliente_cognome']??null,$data['cliente_telefono']??null,$prodottiJson,$data['note_comanda']??'',$stato,$userSet?1:0,$prezzoTotale]);
  } else {
    $sql='INSERT INTO comande (orario_ritiro,orario_consegna,tipo,cliente_id,cliente_nome,cliente_cognome,cliente_telefono,prodotti,note_comanda,stato,totale) VALUES (?,?,?,?,?,?,?,?,?,?,?)';
    $stmt=$pdo->prepare($sql);
    $ok=$stmt->execute([$orR,$orC,$tipo,$data['cliente_id']??null,$data['cliente_nome']??null,$data['cliente_cognome']??null,$data['cliente_telefono']??null,$prodottiJson,$data['note_comanda']??'',$stato,$prezzoTotale]);
  }

  if (empty($ok)) {
    debug_log(['insert_fail'=>$stmt->errorInfo(),'payload'=>$data]);
    echo json_encode(['success'=>false,'error'=>'Insert fallita']);
    exit;
  }

  $id=(int)$pdo->lastInsertId();
  $stmt2=$pdo->prepare('SELECT * FROM comande WHERE id = ?');
  $stmt2->execute([$id]);
  $row=$stmt2->fetch(PDO::FETCH_ASSOC)?:null;

  // Sync produzione (best-effort)
  // I meta metaPiz/metaFoc arrivano dal frontend e vengono letti direttamente da sync_production_for_comanda
  $res = null;
  if (function_exists('sync_production_for_comanda')) {
    $res = sync_production_for_comanda($pdo, $id, $data, $row);
  }

  if (!$res || empty($res['success'])) {
    $resp = ['success'=>true,'id'=>$id,'comanda'=>$row,'suggest'=>null,'saved_forno_end'=>null,'server_debug'=>['sync'=>'skipped_or_failed']];
    if ($metaResponse) $resp['meta'] = $metaResponse;
    echo json_encode($resp);
    exit;
  }

  $row = $res['row'] ?? $row;
  $saved = $res['saved_forno_end'] ?? null;
  $suggest = $res['suggest'] ?? null;

  $resp = ['success'=>true,'id'=>$id,'comanda'=>$row,'suggest'=>$suggest,'saved_forno_end'=>$saved,'server_debug'=>['suggest'=>$suggest,'saved'=>$saved]];
  if ($metaResponse) $resp['meta'] = $metaResponse;

  // Salva meta in DB production_pizzeria
  try {
    require_once __DIR__ . '/produzione_db.php';
    
    // >>> CORREZIONE: usa il meta dal frontend se presente (contiene piz e foc completi) <<<
    $meta = null;
    if (!empty($metaResponse) && is_array($metaResponse)) {
      $meta = $metaResponse;
      // Normalizza chiavi per retrocompatibilità
      if (!isset($meta['piz']) && isset($meta['pizzeria'])) {
        $meta['piz'] = $meta['pizzeria'];
      }
      if (!isset($meta['foc']) && isset($meta['focacceria'])) {
        $meta['foc'] = $meta['focacceria'];
      }
      // Assicurati che forno_end sia aggiornato con l'orario effettivo
      if (!empty($orR)) {
        if (isset($meta['piz']) && is_array($meta['piz'])) {
          $meta['piz']['forno_end'] = $orR;
        }
        if (isset($meta['foc']) && is_array($meta['foc'])) {
          $meta['foc']['forno_end'] = $orR;
        }
      }
      error_log("ADD_COMANDA: uso meta dal frontend, hasPiz=" . (isset($meta['piz'])?'SI':'NO') . ", hasFoc=" . (isset($meta['foc'])?'SI':'NO'));
    }
    // <<< FINE CORREZIONE <<<
    
    // Fallback: ricostruisci meta se non arrivato dal frontend
    if (empty($meta) || !is_array($meta)) {
      $totalQta = 0;
      foreach ($prodotti as $p) {
        $totalQta += (int)($p['count'] ?? $p['qta'] ?? 1);
      }
      $prepMin = $totalQta;
      $cookMin = max(1, (int)ceil($totalQta / 3));
      $meta = [
        'piz' => [
          'quantita_totale' => $totalQta,
          'prod_count' => $totalQta,
          'prep_min' => $prepMin,
          'cook_min' => $cookMin,
          'modificata' => false,
          'forno_end' => $orR,
          'prep_slots' => $prepMin,
          'cook_slots' => $cookMin,
          'total_slots' => $prepMin + $cookMin,
        ]
      ];
      if (!empty($orR)) {
        try {
          $fornoEnd = new DateTime($orR);
          $fornoStart = clone $fornoEnd;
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
          $meta['piz']['condimento_slots'] = $condSlots;
          $meta['piz']['forno_slot'] = $fornoStart->format('H:i');
          $meta['piz']['ritiro_slot'] = $meta['piz']['forno_slot'];
          $meta['piz']['forno_start'] = $fornoStart->format('Y-m-d H:i:s');
          $meta['piz']['condimento_end'] = $condEnd->format('Y-m-d H:i:s');
          $meta['piz']['condimento_start'] = $condStart->format('Y-m-d H:i:s');
        } catch (Throwable $e) {}
      }
      error_log("ADD_COMANDA: meta ricostruito (fallback), hasPiz=SI, hasFoc=NO");
    }
    
    list($day, $slotKey) = _prodDb_getGiornoSlot($orR ?? date('Y-m-d'));
    prodDb_save($day, $slotKey, $id, $meta, $prodotti, $tipo, $pdo);
    error_log("ADD_COMANDA: meta salvato in DB per comanda=$id, keys=" . implode(',', array_keys($meta)));
  } catch (Throwable $eMeta) {
    error_log("ADD_COMANDA: ERRORE salvataggio meta DB: " . $eMeta->getMessage());
  }

  echo json_encode($resp);
} catch (Throwable $e) {
  debug_log(['add_exception'=>$e->getMessage(),'trace'=>$e->getTraceAsString()]);
  echo json_encode(['success'=>false,'error'=>'Errore server','debug'=>$e->getMessage()]);
}
exit;