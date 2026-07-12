<?php
// pages/api/comande/actions/suggest_pizzeria_slot.php

require_once __DIR__ . '/../../../../lib/produzione_utils.php';
require_once __DIR__ . '/../../../../db.php';

$raw = $_POST['data'] ?? $_GET['data'] ?? null;
$req = $raw ? json_decode($raw, true) : [];
if (!is_array($req)) $req = [];

try {
  $tipo = ($req['tipo'] ?? 'consegna') === 'consegna' ? 'consegna' : 'ritiro';

  $day = null;
  if (!empty($req['day']) && preg_match('/^\d{4}-\d{2}-\d{2}$/', (string)$req['day'])) {
    $day = (string)$req['day'];
  } else {
    $when0 = $req['orario_consegna'] ?? $req['orario_ritiro'] ?? date('Y-m-d H:i:s');
    try { $day = (new DateTime($when0))->format('Y-m-d'); } catch (Throwable $_) { $day = date('Y-m-d'); }
  }

  $when = $req['orario_consegna'] ?? $req['orario_ritiro'] ?? ($day.' 00:00:00');
  try { $whenDt = new DateTime($when); } catch (Throwable $_) { $whenDt = new DateTime($day.' 00:00:00'); }

  // Registro produzione: ora salvato nel DB (tabella production_pizzeria).
  // Il vecchio file production_pizzeria_$day.json resta solo come fallback legacy.
  $production_reg = [];
  try {
    global $pdo;
    if (isset($pdo) && $pdo instanceof PDO) {
      $stmt = $pdo->prepare('SELECT * FROM production_pizzeria WHERE giorno = ? ORDER BY slot_key, comanda_id');
      $stmt->execute([$day]);
      foreach ($stmt->fetchAll(PDO::FETCH_ASSOC) as $dbRow) {
        $slot = $dbRow['slot_key'];
        if (!isset($production_reg[$slot])) $production_reg[$slot] = [];
        $production_reg[$slot][] = [
          'id' => (int)$dbRow['comanda_id'],
          'meta' => json_decode($dbRow['meta'] ?? '{}', true) ?: [],
          'prodotti' => json_decode($dbRow['prodotti'] ?? '[]', true) ?: [],
          'tipo' => $dbRow['tipo'],
        ];
      }
    }
  } catch (Throwable $e) {
    error_log('suggest_pizzeria_slot: DB read ERROR: ' . $e->getMessage());
  }

  // Fallback al file JSON legacy se il DB è vuoto/non disponibile
  if (empty($production_reg)) {
    if (!defined('PIZZERIA_DATA')) {
      // path: .../Pizzeria/data relative to this file (pages/api/comande/actions)
      define('PIZZERIA_DATA', realpath(__DIR__ . '/../../../../data') ?: (__DIR__ . '/../../../../data'));
    }
    $fileProd = PIZZERIA_DATA . '/production_pizzeria_' . $day . '.json';
    $production_reg = is_file($fileProd) ? (loadJsonLenient($fileProd) ?: []) : [];
    if (!is_array($production_reg)) $production_reg = [];
  }

  // build reg excluding current id
  $reg = [];
  $currId = isset($req['id']) ? (int)$req['id'] : 0;
  foreach ($production_reg as $slot => $ents) {
    if ($slot === '_last_recalc_forno_end') continue;
    if (!is_array($ents)) continue;
    $tmp = [];
    foreach ($ents as $e) {
      if (!is_array($e)) continue;
      if ($currId > 0 && ((int)($e['id'] ?? 0) === $currId)) continue;
      $tmp[] = $e;
    }
    if (!empty($tmp)) $reg[$slot] = $tmp;
  }

  if ($tipo === 'ritiro') {
    if (empty($req['orario_ritiro'])) $req['orario_ritiro'] = $whenDt->format('Y-m-d H:i:s');
    $req['orario_consegna'] = null;
  } else {
    if (empty($req['orario_consegna'])) $req['orario_consegna'] = $whenDt->format('Y-m-d H:i:s');
    $req['orario_ritiro'] = null;
  }

  $out = prod_suggest_pizzeria_slot($req, null, $reg);
  echo json_encode($out ?: ['success'=>false,'error'=>'suggest_failed']);
  exit;
} catch (Throwable $e) {
  echo json_encode(['success'=>false,'error'=>$e->getMessage()]);
  exit;
}
