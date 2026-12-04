const settledByMap = new WeakMap();

export function trackCompletion(map, key, promise, maxSettled = 64) {
  let settled = settledByMap.get(map);
  if (!settled) settledByMap.set(map, settled = new Map());
  settled.delete(key);
  map.set(key, promise);
  promise.finally(() => {
    if (map.get(key) !== promise) return;
    settled.set(key, promise);
    if (settled.size > maxSettled) {
      const [oldKey, oldPromise] = settled.entries().next().value;
      settled.delete(oldKey);
      if (map.get(oldKey) === oldPromise) map.delete(oldKey);
    }
  }).catch(() => {});
}
