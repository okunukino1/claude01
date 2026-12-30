<?php
// Keep old clients inert without opening config, the driver portal, or the sheet.
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');
echo json_encode(['ok' => true, 'skipped' => true, 'reason' => 'ecohai_retired']);
