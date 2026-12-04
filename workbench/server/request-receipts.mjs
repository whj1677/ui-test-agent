// Both managers serialize admissions. A queued retry keeps the same receipt
// pending until the last operation for that project and request settles.
export class StartingRequests {
  pending = new Map();
  key(projectId, requestId) { return JSON.stringify([projectId, requestId]); }
  has(projectId, requestId) { return this.pending.has(this.key(projectId, requestId)); }
  track(projectId, requestId, operation) {
    const key = this.key(projectId, requestId);
    this.pending.set(key, operation);
    return operation.finally(() => {
      if (this.pending.get(key) === operation) this.pending.delete(key);
    });
  }
}
