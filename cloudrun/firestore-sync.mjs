import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

// Files that should never be synced to Firestore (ephemeral/locks/redundant backups).
const SKIP_BASENAMES = new Set(['admin.sock', 'audit.log', '.gc.json']);
const SKIP_SUFFIXES = ['.tmp', '.bak'];
const MAX_COMPRESSED_BYTES = 900 * 1024; // Stay safely under Firestore's 1 MiB document limit
const GZIP_THRESHOLD_BYTES = 64 * 1024;

function shouldSkip(relPath) {
  const parts = relPath.split('/');
  if (parts.some(p => p === '.tmp')) return true;
  const base = parts[parts.length - 1];
  if (SKIP_BASENAMES.has(base)) return true;
  if (SKIP_SUFFIXES.some(s => base.endsWith(s))) return true;
  if (base.includes('.unreadable-')) return true;
  return false;
}

function docIdFor(relPath) {
  // Firestore document IDs cannot contain '/' and should avoid leading/trailing '__'
  return 'f_' + Buffer.from(relPath, 'utf8').toString('base64url');
}

function listFilesRecursive(rootDir, prefix = '') {
  const out = new Map();
  if (!fs.existsSync(rootDir)) return out;
  const entries = fs.readdirSync(rootDir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(rootDir, entry.name);
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (entry.name === '.tmp') continue;
      for (const [k, v] of listFilesRecursive(full, rel)) out.set(k, v);
    } else if (entry.isFile()) {
      if (shouldSkip(rel)) continue;
      try {
        const st = fs.statSync(full);
        out.set(rel, { full, mtimeMs: st.mtimeMs, size: st.size });
      } catch {
        // File vanished mid-walk
      }
    }
  }
  return out;
}

export async function createFirestoreSync(dataDir) {
  const explicit = process.env.FIRESTORE_ENABLED;
  const enabled =
    explicit != null
      ? /^(1|true|yes|on)$/i.test(explicit)
      : Boolean(process.env.K_SERVICE || process.env.FIRESTORE_DATABASE_ID);

  if (!enabled) {
    console.log('[cloudrun] Firestore sync disabled (local mode; using local DATA_DIR only)');
    return {
      enabled: false,
      async hydrate() {},
      async flush() {},
    };
  }

  const { Firestore } = await import('@google-cloud/firestore');
  const opts = {};
  if (process.env.FIRESTORE_DATABASE_ID) {
    opts.databaseId = process.env.FIRESTORE_DATABASE_ID;
  }
  if (process.env.GOOGLE_CLOUD_PROJECT || process.env.GCLOUD_PROJECT) {
    opts.projectId = process.env.GOOGLE_CLOUD_PROJECT || process.env.GCLOUD_PROJECT;
  }

  const firestore = new Firestore(opts);
  const collectionName = process.env.FIRESTORE_COLLECTION || 'opengym_files';
  const col = firestore.collection(collectionName);

  // Track last-synced mtime+size per relative path
  const synced = new Map();
  let inFlight = null;
  let dirtyAgain = false;

  async function hydrate() {
    fs.mkdirSync(dataDir, { recursive: true });
    console.log(
      `[cloudrun] Hydrating ${dataDir} from Firestore collection "${collectionName}"` +
        (opts.databaseId ? ` (database: ${opts.databaseId})` : ' (default database)')
    );
    const snap = await col.get();
    let count = 0;
    for (const doc of snap.docs) {
      const data = doc.data();
      if (!data || typeof data.relPath !== 'string' || typeof data.content !== 'string') continue;
      if (data.relPath.includes('..') || path.isAbsolute(data.relPath)) continue;
      const target = path.join(dataDir, ...data.relPath.split('/'));
      fs.mkdirSync(path.dirname(target), { recursive: true });
      let buf;
      if (data.encoding === 'gzip-base64') {
        buf = zlib.gunzipSync(Buffer.from(data.content, 'base64'));
      } else if (data.encoding === 'base64') {
        buf = Buffer.from(data.content, 'base64');
      } else {
        buf = Buffer.from(data.content, 'utf8');
      }
      fs.writeFileSync(target, buf, { mode: 0o600 });
      const st = fs.statSync(target);
      synced.set(data.relPath, { mtimeMs: st.mtimeMs, size: st.size });
      count++;
    }
    console.log(`[cloudrun] Hydrated ${count} file(s) from Firestore`);
  }

  async function doFlush() {
    const current = listFilesRecursive(dataDir);
    const ops = [];

    for (const [rel, meta] of current) {
      const prev = synced.get(rel);
      if (prev && prev.mtimeMs === meta.mtimeMs && prev.size === meta.size) continue;

      let buf;
      try {
        buf = fs.readFileSync(meta.full);
      } catch {
        continue;
      }

      let encoding = 'base64';
      let payloadBuf = buf;
      if (buf.length >= GZIP_THRESHOLD_BYTES) {
        payloadBuf = zlib.gzipSync(buf, { level: 6 });
        encoding = 'gzip-base64';
      }

      if (payloadBuf.length > MAX_COMPRESSED_BYTES) {
        console.warn(
          `[cloudrun] Skipping "${rel}" (${payloadBuf.length} bytes compressed > ${MAX_COMPRESSED_BYTES} Firestore doc limit)`
        );
        synced.set(rel, { mtimeMs: meta.mtimeMs, size: meta.size });
        continue;
      }

      const id = docIdFor(rel);
      ops.push(
        col
          .doc(id)
          .set({
            relPath: rel,
            encoding,
            content: payloadBuf.toString('base64'),
            size: buf.length,
            updatedAt: Date.now(),
          })
          .then(() => {
            synced.set(rel, { mtimeMs: meta.mtimeMs, size: meta.size });
          })
      );
    }

    for (const rel of [...synced.keys()]) {
      if (!current.has(rel)) {
        const id = docIdFor(rel);
        ops.push(
          col
            .doc(id)
            .delete()
            .then(() => {
              synced.delete(rel);
            })
        );
      }
    }

    if (ops.length > 0) {
      await Promise.all(ops);
    }
  }

  async function flush() {
    if (inFlight) {
      dirtyAgain = true;
      await inFlight;
      if (!dirtyAgain) return;
    }
    do {
      dirtyAgain = false;
      inFlight = doFlush().catch(err => {
        console.error('[cloudrun] Firestore sync error:', err.message);
      });
      await inFlight;
      inFlight = null;
    } while (dirtyAgain);
  }

  return { enabled: true, hydrate, flush };
}
