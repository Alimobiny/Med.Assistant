// Shared plumbing of the patients route package (see index.js): the clinical
// upload directory and the patient-file list serialization are used by BOTH
// the demographics detail payload (fullPatient embeds filesFor) and the file
// routes' own responses — one definition in a sibling non-router module, per
// the same no-route-to-route-import pattern serialize.js follows.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import db from '../../db/index.js';
import { dataDir } from '../../utils/dataDir.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const patientFilesDir = path.join(dataDir, 'uploads', 'patient-files');
fs.mkdirSync(patientFilesDir, { recursive: true });

function serializeFile(r) {
  return {
    id: r.id,
    name: r.name,
    fileType: r.file_type,
    icon: r.icon,
    createdAt: r.created_at,
    mime: r.mime || null,
    // SEC-004: clinical files are fetched through the permission-checked
    // content route below, not from a static directory.
    url: r.file_path ? `/api/patients/${r.patient_id}/files/${r.id}/content` : null,
    isImage: !!r.mime && r.mime.startsWith('image/'),
  };
}

function filesFor(patientId) {
  return db
    .prepare('SELECT id, patient_id, name, file_type, icon, created_at, file_path, mime FROM patient_files WHERE patient_id = ? ORDER BY created_at DESC')
    .all(patientId)
    .map(serializeFile);
}

export { patientFilesDir, filesFor };
