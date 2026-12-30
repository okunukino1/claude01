<?php
// Do not return the former provider's last cached list as current work.
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');
echo json_encode(['retired' => true, 'date' => '', 'updated_at' => '', 'count' => 0, 'items' => []]);
