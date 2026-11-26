import { redact } from './transcript.mjs';

function redactUrlPath(url) {
  let hideNext = false;
  url.pathname = url.pathname.split('/').map(segment => {
    let decoded = segment;
    try { decoded = decodeURIComponent(segment); } catch { /* Preserve an invalid segment for normal redaction. */ }
    const followsSensitiveName = hideNext;
    hideNext = /^(?:session|sessions|token|tokens|secret|secrets|password|passwd|authorization|api[-_]?key|access[-_]?token|refresh[-_]?token|reset[-_]?token)$/i.test(decoded);
    const randomLike = /^[a-f0-9]{24,}$/i.test(decoded) ||
      (decoded.length >= 24 && /^[A-Za-z0-9_-]+$/.test(decoded) && /[A-Za-z]/.test(decoded) && /\d/.test(decoded));
    return segment && (followsSensitiveName || randomLike) ? 'redacted' : segment;
  }).join('/');
}

// Display facts only: never add these fields to the identity used by execution gates.
export function freezeEnvironmentSnapshot(projectId, identity, environment) {
  if (!identity || environment?.id !== identity.environment_id ||
      (environment.project_id && environment.project_id !== projectId)) return null;
  let baseUrl = null;
  try {
    const url = new URL(environment.normal_url);
    if (['http:', 'https:'].includes(url.protocol)) {
      url.username = ''; url.password = ''; url.search = ''; url.hash = '';
      redactUrlPath(url);
      baseUrl = redact(url.href);
    }
  } catch { /* Unknown URLs stay unknown. */ }
  return { project_id: projectId, environment_id: identity.environment_id,
    configuration_sha256: identity.configuration_sha256,
    name: typeof environment.name === 'string' ? redact(environment.name).slice(0, 300) : null,
    base_url: baseUrl };
}

export function frozenEnvironmentBinding(projectId, task, run) {
  const identity = run.environment_identity || task.environment_identity || null;
  const snapshot = task.environment_snapshot;
  if (!identity || task.project_id !== projectId || snapshot?.project_id !== projectId ||
      snapshot.environment_id !== identity.environment_id || snapshot.configuration_sha256 !== identity.configuration_sha256) return identity;
  // Allowlist even persisted snapshots; do not spread arbitrary configuration or secrets.
  return { ...identity, name: snapshot.name ?? null, base_url: snapshot.base_url ?? null };
}
