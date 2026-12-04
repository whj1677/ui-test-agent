export function createRecordPoller(read, {signal, isCurrent = () => true, onError} = {}) {
  let timer, controller, failures = 0, confirmed = false, disposed = false;
  function dispose() {
    disposed = true;
    clearTimeout(timer);
    controller?.abort();
    signal?.removeEventListener('abort', dispose);
  }
  signal?.addEventListener('abort', dispose, {once:true});

  async function refresh() {
    if (disposed || signal?.aborted || !isCurrent()) return;
    clearTimeout(timer);
    controller?.abort();
    const current = controller = new AbortController();
    let next = 0;
    try {
      const active = await read(current.signal);
      if (current.signal.aborted || !isCurrent()) return;
      failures = 0;
      confirmed = true;
      if (active) next = 2500;
    } catch (error) {
      if (current.signal.aborted || !isCurrent()) return;
      next = [4000, 8000, 15000][Math.min(failures++, 2)];
      if (!confirmed && !onError && failures === 1) throw error;
      onError?.(error, confirmed);
    } finally {
      if (next && !current.signal.aborted && isCurrent()) timer = setTimeout(refresh, next);
    }
  }
  return {refresh, dispose};
}
