import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The single writable-data root (db, WAL/SHM, uploads/avatars, patient-files,
// backup staging, jwt.secret). Development and Docker keep the repo's
// backend/data exactly as before; the desktop shell (Electron) points
// DENTCLINIC_DATA_DIR at its per-user persistent location (app.getPath
// ('userData')/data) so nothing inside the install directory is ever written
// to and app updates never touch clinic data.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const dataDir = process.env.DENTCLINIC_DATA_DIR
  ? path.resolve(process.env.DENTCLINIC_DATA_DIR)
  : path.join(__dirname, '..', '..', 'data');
