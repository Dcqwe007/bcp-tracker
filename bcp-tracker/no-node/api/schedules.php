<?php
declare(strict_types=1);

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

require_once __DIR__ . '/database.php';
require_once __DIR__ . '/session.php';
requireBcpAuthentication();

function respond(int $status, array $body): void
{
    http_response_code($status);
    echo json_encode($body, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

function readEntryText(array $payload, string $key, int $maxLength, bool $required = false): string
{
    $value = $payload[$key] ?? '';
    if (!is_string($value) && !is_numeric($value)) {
        throw new InvalidArgumentException("Invalid value for {$key}.");
    }

    $value = trim((string) $value);
    if (strlen($value) > $maxLength) {
        throw new InvalidArgumentException("Value for {$key} is too long.");
    }
    if ($required && $value === '') {
        throw new InvalidArgumentException("Value for {$key} is required.");
    }

    return $value;
}

function normalizeEntry(array $payload): array
{
    $entry = [
        'id' => readEntryText($payload, 'id', 80, true),
        'scheduledDate' => readEntryText($payload, 'scheduledDate', 10, true),
        'title' => readEntryText($payload, 'title', 255, true),
        'location' => readEntryText($payload, 'location', 255),
        'category' => readEntryText($payload, 'category', 50, true),
        'crq' => readEntryText($payload, 'crq', 255),
        'status' => readEntryText($payload, 'status', 20, true),
        'notes' => readEntryText($payload, 'notes', 5000),
    ];

    $date = DateTimeImmutable::createFromFormat('!Y-m-d', $entry['scheduledDate']);
    $dateErrors = DateTimeImmutable::getLastErrors();
    if (
        $date === false
        || ($dateErrors !== false && ($dateErrors['warning_count'] > 0 || $dateErrors['error_count'] > 0))
        || $date->format('Y-m-d') !== $entry['scheduledDate']
    ) {
        throw new InvalidArgumentException('Choose a valid schedule date.');
    }

    if (!in_array($entry['category'], ['CRQ Monitoring', 'Network BCP', 'Server BCP', 'General Monitoring', 'Other'], true)) {
        throw new InvalidArgumentException('Choose a valid monitoring category.');
    }
    if (!in_array($entry['status'], ['Planned', 'In Progress', 'Completed'], true)) {
        throw new InvalidArgumentException('Choose a valid monitoring status.');
    }

    return $entry;
}

function entryFromRow(array $row): array
{
    return [
        'id' => $row['id'],
        'scheduledDate' => $row['scheduled_date'],
        'title' => $row['title'],
        'location' => $row['location'],
        'category' => $row['category'],
        'crq' => $row['crq'],
        'status' => $row['status'],
        'notes' => $row['notes'],
    ];
}

try {
    $pdo = connectBcpDatabase();
    $pdo->exec(
        'CREATE TABLE IF NOT EXISTS bcp_monitoring_entries (
            id VARCHAR(80) NOT NULL,
            scheduled_date DATE NOT NULL,
            title VARCHAR(255) NOT NULL,
            location VARCHAR(255) NOT NULL DEFAULT \'\',
            category VARCHAR(50) NOT NULL,
            crq VARCHAR(255) NOT NULL DEFAULT \'\',
            status VARCHAR(20) NOT NULL,
            notes TEXT NULL,
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            PRIMARY KEY (id),
            KEY idx_monitoring_scheduled_date (scheduled_date)
         ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci'
    );
} catch (PDOException $error) {
    error_log('BCP monitoring database setup failed: ' . $error->getMessage());
    respond(503, [
        'ok' => false,
        'error' => 'Cannot prepare CRQ and monitoring storage. Check MySQL permissions and import api/schema.sql.',
    ]);
}

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

if ($method === 'GET') {
    try {
        $rows = $pdo->query(
            'SELECT id, scheduled_date, title, location, category, crq, status, notes
             FROM bcp_monitoring_entries
             ORDER BY scheduled_date ASC, created_at ASC, id ASC'
        )->fetchAll();
        respond(200, ['ok' => true, 'entries' => array_map('entryFromRow', $rows)]);
    } catch (Throwable $error) {
        error_log('BCP monitoring items could not be loaded: ' . $error->getMessage());
        respond(500, ['ok' => false, 'error' => 'Could not load CRQ and monitoring items.']);
    }
}

if (!in_array($method, ['POST', 'PUT', 'DELETE'], true)) {
    header('Allow: GET, POST, PUT, DELETE');
    respond(405, ['ok' => false, 'error' => 'Use GET, POST, PUT, or DELETE for monitoring items.']);
}

try {
    $payload = json_decode((string) file_get_contents('php://input'), true, 512, JSON_THROW_ON_ERROR);
    if (!is_array($payload)) {
        throw new InvalidArgumentException('The request must contain a monitoring item.');
    }

    if ($method === 'DELETE') {
        $id = readEntryText($payload, 'id', 80, true);
        $statement = $pdo->prepare('DELETE FROM bcp_monitoring_entries WHERE id = ?');
        $statement->execute([$id]);
        if ($statement->rowCount() === 0) {
            respond(404, ['ok' => false, 'error' => 'Monitoring item was not found.']);
        }
        respond(200, ['ok' => true, 'deleted' => true]);
    }

    $entry = normalizeEntry($payload);
    if ($method === 'POST') {
        $statement = $pdo->prepare(
            'INSERT INTO bcp_monitoring_entries
                (id, scheduled_date, title, location, category, crq, status, notes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
        );
        $statement->execute([
            $entry['id'],
            $entry['scheduledDate'],
            $entry['title'],
            $entry['location'],
            $entry['category'],
            $entry['crq'],
            $entry['status'],
            $entry['notes'],
        ]);
        respond(201, ['ok' => true, 'entry' => $entry]);
    }

    $statement = $pdo->prepare(
        'UPDATE bcp_monitoring_entries
         SET scheduled_date = ?, title = ?, location = ?, category = ?, crq = ?, status = ?, notes = ?
         WHERE id = ?'
    );
    $statement->execute([
        $entry['scheduledDate'],
        $entry['title'],
        $entry['location'],
        $entry['category'],
        $entry['crq'],
        $entry['status'],
        $entry['notes'],
        $entry['id'],
    ]);
    $check = $pdo->prepare('SELECT id FROM bcp_monitoring_entries WHERE id = ?');
    $check->execute([$entry['id']]);
    if (!$check->fetch()) {
        respond(404, ['ok' => false, 'error' => 'Monitoring item was not found.']);
    }
    respond(200, ['ok' => true, 'entry' => $entry]);
} catch (JsonException | InvalidArgumentException $error) {
    respond(400, ['ok' => false, 'error' => $error->getMessage()]);
} catch (Throwable $error) {
    error_log('BCP monitoring item could not be saved: ' . $error->getMessage());
    respond(500, ['ok' => false, 'error' => 'Could not save CRQ or monitoring item.']);
}
